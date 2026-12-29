"""Shared Node / Element / 1D Line group extraction helpers for VTK, XDMF, PVD, and ADIOS2 datasets."""

from __future__ import annotations

import re
from typing import Any

import numpy as np

from .surface import _LINE_VTK_TYPES

_VOL_VTK_TYPES = frozenset((10, 11, 12, 13, 14, 24, 25, 26, 27, 29, 31, 32, 33, 42, 64, 65, 66, 67, 71, 72, 73, 74, 78, 79, 80, 81))
_0D_VTK_TYPES = frozenset((1, 2))

_CONTINUOUS_PHYSICS_RE = re.compile(
    r"(?:depl|disp|^u$|sigm|stress|strain|cauchy|sigma|^le$|^pe$|eps|sieq|mises|vari|temp|press|^rf$|^cf$|mode|quality_|normals|vectors|vtkghosttype|vtkoriginal)",
    re.IGNORECASE,
)

_EXPLICIT_GROUP_FIELD_RE = re.compile(
    r"(?:^elset[_:\s]|^nset[_:\s]|^group[_:\s]|^set[_:\s]|^mask[_:\s]|entityid|physical|geometrical|material|subdomain|region|part|facettag|celltag|nodetag|marker|family|domain|boundary)",
    re.IGNORECASE,
)

_MASK_PREFIX_RE = re.compile(r"^(?:elset|nset|group|set|mask|boundary)[_:\s]+", re.IGNORECASE)


def _count_vtk_cells(arr: list[int] | np.ndarray) -> int:
    """Count cells in flat VTK `[nv, v0..v_{nv-1}, ...]` representation."""
    cnt = 0
    idx = 0
    n_len = len(arr)
    while idx < n_len:
        nv = int(arr[idx])
        if nv <= 0 or idx + 1 + nv > n_len:
            break
        cnt += 1
        idx += 1 + nv
    return cnt


def extract_feature_edges_from_polys(
    points: np.ndarray,
    polys: np.ndarray,
    cos_threshold: float = 0.88,
    max_edges: int = 25000,
) -> tuple[list[int], list[int]]:
    """Vectorized extraction of sharp feature & free boundary edges from VTK polys."""
    if len(points) == 0 or len(polys) == 0:
        return [], []

    pts = np.asarray(points, dtype=np.float64)
    arr = np.asarray(polys, dtype=np.int64)
    n_pts = len(pts)

    # Fast vectorized path when polygons have uniform vertex count (all triangles or all quads)
    edges_a_parts: list[np.ndarray] = []
    edges_b_parts: list[np.ndarray] = []
    edge_face_parts: list[np.ndarray] = []
    face_normals_arr: np.ndarray | None = None

    first_nv = int(arr[0])
    stride = first_nv + 1
    uniform = (
        first_nv in (3, 4)
        and (arr.size % stride == 0)
        and bool(np.all(arr[::stride] == first_nv))
    )

    if uniform:
        mat = arr.reshape(-1, stride)[:, 1:]
        n_faces = mat.shape[0]
        if n_faces == 0 or int(mat.max()) >= n_pts:
            return [], []
        v0 = pts[mat[:, 0]]
        v1 = pts[mat[:, 1]]
        v2 = pts[mat[:, 2]]
        normals = np.cross(v1 - v0, v2 - v0)
        norms = np.linalg.norm(normals, axis=1)
        safe = norms > 1e-18
        normals[safe] /= norms[safe][:, None]
        normals[~safe] = np.array([0.0, 0.0, 1.0])
        face_normals_arr = normals

        a_cols = [mat[:, k] for k in range(first_nv)]
        b_cols = [mat[:, (k + 1) % first_nv] for k in range(first_nv)]
        va = np.concatenate(a_cols)
        vb = np.concatenate(b_cols)
        valid_e = va != vb
        va = va[valid_e]
        vb = vb[valid_e]
        ef_all = np.tile(np.arange(n_faces, dtype=np.int64), first_nv)[valid_e]
        ea = np.minimum(va, vb).astype(np.uint64)
        eb = np.maximum(va, vb).astype(np.uint64)
    else:
        # Mixed triangles/quads/polygons fallback
        edges_a_l: list[int] = []
        edges_b_l: list[int] = []
        edge_face_l: list[int] = []
        tri_pts: list[tuple[int, int, int]] = []
        idx = 0
        fidx = 0
        while idx < len(arr):
            nv = int(arr[idx])
            if nv < 3 or idx + 1 + nv > len(arr):
                idx += max(1, 1 + nv)
                continue
            poly = arr[idx + 1 : idx + 1 + nv]
            idx += 1 + nv
            tri_pts.append((int(poly[0]), int(poly[1]), int(poly[2])))
            for k in range(nv):
                a_i = int(poly[k])
                b_i = int(poly[(k + 1) % nv])
                if a_i == b_i or a_i >= n_pts or b_i >= n_pts:
                    continue
                if a_i < b_i:
                    edges_a_l.append(a_i)
                    edges_b_l.append(b_i)
                else:
                    edges_a_l.append(b_i)
                    edges_b_l.append(a_i)
                edge_face_l.append(fidx)
            fidx += 1
        if not edges_a_l:
            return [], []
        tri_arr = np.asarray(tri_pts, dtype=np.int64)
        normals = np.cross(pts[tri_arr[:, 1]] - pts[tri_arr[:, 0]], pts[tri_arr[:, 2]] - pts[tri_arr[:, 0]])
        norms = np.linalg.norm(normals, axis=1)
        safe = norms > 1e-18
        normals[safe] /= norms[safe][:, None]
        normals[~safe] = np.array([0.0, 0.0, 1.0])
        face_normals_arr = normals
        ea = np.asarray(edges_a_l, dtype=np.uint64)
        eb = np.asarray(edges_b_l, dtype=np.uint64)
        ef_all = np.asarray(edge_face_l, dtype=np.int64)

    _ = (edges_a_parts, edges_b_parts, edge_face_parts)
    if ea.size == 0 or face_normals_arr is None:
        return [], []

    packed = (ea << np.uint64(32)) | eb
    order = np.argsort(packed, kind="mergesort")
    sp = packed[order]
    sf = ef_all[order]

    # Vectorized run-length grouping over sorted packed edge keys
    n_e = sp.size
    is_new = np.empty(n_e, dtype=bool)
    is_new[0] = True
    if n_e > 1:
        is_new[1:] = sp[1:] != sp[:-1]
    starts = np.flatnonzero(is_new)
    ends = np.empty_like(starts)
    ends[:-1] = starts[1:]
    ends[-1] = n_e
    mults = ends - starts

    keep = mults != 2
    pair_mask = mults == 2
    if np.any(pair_mask):
        ps = starts[pair_mask]
        f1 = sf[ps]
        f2 = sf[ps + 1]
        dots = np.abs(np.sum(face_normals_arr[f1] * face_normals_arr[f2], axis=1))
        keep[pair_mask] = dots < cos_threshold

    kept_keys = sp[starts[keep]]
    if kept_keys.size == 0 or kept_keys.size > max_edges:
        return [], []

    u_arr = (kept_keys >> np.uint64(32)).astype(np.int64)
    v_arr = (kept_keys & np.uint64(0xFFFFFFFF)).astype(np.int64)
    seg_mat = np.empty((kept_keys.size, 3), dtype=np.int64)
    seg_mat[:, 0] = 2
    seg_mat[:, 1] = u_arr
    seg_mat[:, 2] = v_arr
    line_segs = seg_mat.ravel().tolist()
    node_indices = np.unique(np.concatenate((u_arr, v_arr))).tolist()
    return line_segs, node_indices


def _is_discrete_group_array(name: str, arr: np.ndarray, *, max_unique: int = 64) -> tuple[bool, bool, np.ndarray]:
    """Return (is_group_candidate, is_binary_mask, rounded_int_1d_array)."""
    if arr.ndim > 1:
        if arr.ndim == 2 and arr.shape[1] == 1:
            arr = arr.reshape(-1)
        else:
            return False, False, np.zeros((0,), dtype=np.int64)
    if arr.size == 0:
        return False, False, np.zeros((0,), dtype=np.int64)
    if _CONTINUOUS_PHYSICS_RE.search(name):
        return False, False, np.zeros((0,), dtype=np.int64)

    is_int_dtype = np.issubdtype(arr.dtype, np.integer) or np.issubdtype(arr.dtype, np.bool_)
    explicit_name = bool(_EXPLICIT_GROUP_FIELD_RE.search(name))
    if not is_int_dtype and not explicit_name:
        return False, False, np.zeros((0,), dtype=np.int64)

    vals_f = np.asarray(arr, dtype=np.float64)
    finite_mask = np.isfinite(vals_f)
    if not np.any(finite_mask):
        return False, False, np.zeros((0,), dtype=np.int64)
    if not is_int_dtype:
        rounded = np.rint(vals_f[finite_mask])
        if np.max(np.abs(vals_f[finite_mask] - rounded)) > 1e-4:
            return False, False, np.zeros((0,), dtype=np.int64)

    int_arr = np.where(finite_mask, np.rint(vals_f), 0).astype(np.int64)
    uniq = np.unique(int_arr)
    non_zero = uniq[uniq != 0]
    if non_zero.size == 0:
        return False, False, int_arr

    is_binary_mask = (uniq.size <= 2) and np.all(np.isin(uniq, (0, 1))) and bool(_MASK_PREFIX_RE.match(name))
    if not is_binary_mask and non_zero.size > max_unique:
        return False, False, int_arr
    return True, is_binary_mask, int_arr


def _cells_to_lines_and_nodes(
    cell_indices: np.ndarray,
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray,
) -> tuple[list[int], list[int]]:
    line_segs: list[int] = []
    node_set: set[int] = set()
    for ci in cell_indices.tolist():
        en = int(offsets[ci])
        st = int(offsets[ci - 1]) if ci > 0 else 0
        nodes = conn[st:en]
        ct = int(types[ci])
        if ct in _LINE_VTK_TYPES and len(nodes) >= 2:
            if ct == 4 and len(nodes) > 2:
                for k in range(len(nodes) - 1):
                    a, b = int(nodes[k]), int(nodes[k + 1])
                    line_segs.extend((2, a, b))
                    node_set.update((a, b))
            else:
                a, b = int(nodes[0]), int(nodes[1])
                line_segs.extend((2, a, b))
                node_set.update((a, b))
        else:
            node_set.update(int(v) for v in nodes.tolist())
    return line_segs, sorted(node_set)


class _SurfLookup:
    """Lazy O(N_surf log N_surf) sorted map from volume cell index -> surface indices (zero O(N_vol) alloc)."""

    def __init__(self, surface_to_cell: np.ndarray) -> None:
        self.n_surf = len(surface_to_cell)
        if self.n_surf == 0:
            self.sorted_src = np.zeros((0,), dtype=np.int64)
            self.surf_idx = np.zeros((0,), dtype=np.int64)
        else:
            s2c = np.asarray(surface_to_cell, dtype=np.int64)
            order = np.argsort(s2c, kind="mergesort")
            self.sorted_src = s2c[order]
            self.surf_idx = order

    def lookup_cells(self, matched_cells: np.ndarray) -> list[int]:
        if self.n_surf == 0 or matched_cells.size == 0:
            return []
        left = np.searchsorted(self.sorted_src, matched_cells, side="left")
        right = np.searchsorted(self.sorted_src, matched_cells, side="right")
        counts = right - left
        total = int(np.sum(counts))
        if total == 0:
            return []
        # Fast contiguous slice collection when matched cells have surface matches
        nz = np.flatnonzero(counts)
        out: list[int] = []
        for k in nz.tolist():
            out.extend(self.surf_idx[int(left[k]) : int(right[k])].tolist())
        return out

    def lookup_range(self, start_cell: int, end_cell: int) -> list[int]:
        if self.n_surf == 0 or end_cell <= start_cell:
            return []
        lo = int(np.searchsorted(self.sorted_src, start_cell, side="left"))
        hi = int(np.searchsorted(self.sorted_src, end_cell, side="left"))
        return self.surf_idx[lo:hi].tolist()


def extract_vtk_style_groups(
    points: np.ndarray,
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray,
    surface_to_cell: np.ndarray,
    polys: np.ndarray,
    lines: np.ndarray,
    raw_point_fields: dict[str, np.ndarray],
    raw_cell_fields: dict[str, np.ndarray],
    *,
    field_name_labels: dict[tuple[str, int], str] | None = None,
    piece_cell_ranges: list[tuple[str, int, int]] | None = None,
) -> list[dict[str, Any]]:
    """Build unified Node + Element + 1D Line groups from discrete VTK/XDMF/BP tags and topology."""
    groups: list[dict[str, Any]] = []
    n_points = len(points)
    n_cells = int(len(offsets))

    # Pre-filter candidate CellData arrays before allocating surface reverse lookup
    cell_tag_candidates: list[tuple[str, bool, bool, np.ndarray]] = []
    for fname, raw_arr in raw_cell_fields.items():
        if len(raw_arr) != n_cells and len(raw_arr) != len(surface_to_cell):
            continue
        ok, is_mask, int_arr = _is_discrete_group_array(fname, raw_arr)
        if ok:
            matches_surface_only = len(raw_arr) != n_cells and len(raw_arr) == len(surface_to_cell)
            cell_tag_candidates.append((fname, is_mask, matches_surface_only, int_arr))

    has_pieces = bool(piece_cell_ranges and len(piece_cell_ranges) > 1)
    surf_lookup = (
        _SurfLookup(surface_to_cell)
        if (has_pieces or any(not m_surf for _, _, m_surf, _ in cell_tag_candidates))
        else None
    )

    # 1. Multi-piece / Multi-rank partitions
    if has_pieces and piece_cell_ranges and surf_lookup is not None:
        for pname, c_start, c_end in piece_cell_ranges:
            s_idx = surf_lookup.lookup_range(c_start, c_end)
            if s_idx:
                groups.append(
                    {
                        "category": "PART",
                        "name": pname,
                        "kind": "element",
                        "surfaceCellIndices": s_idx,
                        "count": len(s_idx),
                    }
                )

    # 2. Discrete CellData tag & binary mask fields
    for fname, is_mask, matches_surface_only, int_arr in cell_tag_candidates:
        if is_mask:
            clean_name = _MASK_PREFIX_RE.sub("", fname).strip() or fname
            matched = np.flatnonzero(int_arr != 0)
            if matches_surface_only:
                s_idx = matched.astype(int).tolist()
                if s_idx:
                    groups.append(
                        {
                            "category": "ELSET",
                            "name": clean_name,
                            "kind": "element",
                            "surfaceCellIndices": s_idx,
                            "count": len(s_idx),
                        }
                    )
            else:
                _append_cell_subset_group(
                    groups,
                    "ELSET",
                    clean_name,
                    fname,
                    None,
                    matched,
                    types,
                    conn,
                    offsets,
                    surf_lookup,
                )
            continue

        uniq_ids = np.unique(int_arr)
        cat = "PHYSICAL" if "physical" in fname.lower() else ("MATERIAL" if "mat" in fname.lower() else "TAG")
        for uid in uniq_ids.tolist():
            if uid == 0:
                continue
            matched = np.flatnonzero(int_arr == uid)
            custom_label = field_name_labels.get((fname, int(uid))) if field_name_labels else None
            gname = custom_label or f"{fname}_{int(uid)}"
            if matches_surface_only:
                s_idx = matched.astype(int).tolist()
                if s_idx:
                    groups.append(
                        {
                            "category": cat,
                            "name": gname,
                            "kind": "element",
                            "familyId": int(uid),
                            "fieldName": fname,
                            "surfaceCellIndices": s_idx,
                            "count": len(s_idx),
                        }
                    )
            else:
                _append_cell_subset_group(
                    groups,
                    cat,
                    gname,
                    fname,
                    int(uid),
                    matched,
                    types,
                    conn,
                    offsets,
                    surf_lookup,
                )

    # 3. Discrete PointData tag & NSET mask fields
    for fname, raw_arr in raw_point_fields.items():
        if len(raw_arr) != n_points:
            continue
        ok, is_mask, int_arr = _is_discrete_group_array(fname, raw_arr)
        if not ok:
            continue
        if is_mask:
            clean_name = _MASK_PREFIX_RE.sub("", fname).strip() or fname
            n_idx = np.flatnonzero(int_arr != 0).astype(int).tolist()
            if n_idx:
                groups.append(
                    {
                        "category": "NSET",
                        "name": clean_name,
                        "kind": "node",
                        "fieldName": None,
                        "nodeIndices": n_idx,
                        "count": len(n_idx),
                    }
                )
            continue

        uniq_ids = np.unique(int_arr)
        cat = "NSET" if "nset" in fname.lower() or "node" in fname.lower() else "PTAG"
        for uid in uniq_ids.tolist():
            if uid == 0:
                continue
            n_idx = np.flatnonzero(int_arr == uid).astype(int).tolist()
            if n_idx:
                custom_label = field_name_labels.get((fname, int(uid))) if field_name_labels else None
                groups.append(
                    {
                        "category": cat,
                        "name": custom_label or f"{fname}_{int(uid)}",
                        "kind": "node",
                        "familyId": int(uid),
                        "fieldName": fname,
                        "nodeIndices": n_idx,
                        "count": len(n_idx),
                    }
                )

    # 4. Mixed-dimension topological breakdown when >1 cell dimension exists
    if n_cells > 0 and len(types) == n_cells:
        u_types = set(int(t) for t in np.unique(types).tolist())
        has_1d = bool(u_types & _LINE_VTK_TYPES)
        has_0d = bool(u_types & _0D_VTK_TYPES)
        has_3d = bool(u_types & _VOL_VTK_TYPES)
        has_2d = bool(u_types - _LINE_VTK_TYPES - _0D_VTK_TYPES - _VOL_VTK_TYPES)
        if (int(has_3d) + int(has_2d) + int(has_1d) + int(has_0d)) > 1:
            existing_kinds = {g.get("kind") for g in groups}
            if has_1d and "line" not in existing_kinds:
                idx_1d = np.flatnonzero(np.isin(types, list(_LINE_VTK_TYPES)))
                l_segs, n_idx = _cells_to_lines_and_nodes(idx_1d, conn, offsets, types)
                if l_segs:
                    groups.append(
                        {
                            "category": "EDGE",
                            "name": "Lines_1D",
                            "kind": "line",
                            "lineSegments": l_segs,
                            "nodeIndices": n_idx,
                            "count": _count_vtk_cells(l_segs),
                        }
                    )
            if has_0d and "node" not in existing_kinds:
                idx_0d = np.flatnonzero(np.isin(types, list(_0D_VTK_TYPES)))
                _, n_idx = _cells_to_lines_and_nodes(idx_0d, conn, offsets, types)
                if n_idx:
                    groups.append(
                        {
                            "category": "NODE",
                            "name": "Vertices_0D",
                            "kind": "node",
                            "nodeIndices": n_idx,
                            "count": len(n_idx),
                        }
                    )

    # 5. Fast topological Feature Edges & Feature Nodes (zero redundant Exterior_Surface / Surface_Nodes bloat)
    existing_kinds = {g.get("kind") for g in groups}
    feat_lines: list[int] = []
    feat_nodes: list[int] = []
    if ("line" not in existing_kinds) or ("node" not in existing_kinds):
        if len(polys) > 0:
            feat_lines, feat_nodes = extract_feature_edges_from_polys(points, polys)
        elif len(lines) > 0:
            arr_l = np.asarray(lines, dtype=np.int64)
            nset_l: set[int] = set()
            idx_l = 0
            while idx_l < len(arr_l):
                nv = int(arr_l[idx_l])
                if nv <= 0 or idx_l + 1 + nv > len(arr_l):
                    break
                for k in range(1, nv + 1):
                    nset_l.add(int(arr_l[idx_l + k]))
                idx_l += 1 + nv
            if _count_vtk_cells(arr_l) <= 25000:
                feat_lines = arr_l.tolist()
                feat_nodes = sorted(nset_l)

    if "line" not in existing_kinds and feat_lines:
        groups.append(
            {
                "category": "EDGE",
                "name": "Feature_Edges",
                "kind": "line",
                "lineSegments": feat_lines,
                "nodeIndices": feat_nodes,
                "count": _count_vtk_cells(feat_lines),
            }
        )
    if "node" not in existing_kinds and feat_nodes:
        groups.append(
            {
                "category": "NODE",
                "name": "Feature_Nodes",
                "kind": "node",
                "nodeIndices": feat_nodes,
                "count": len(feat_nodes),
            }
        )

    return groups


def _append_cell_subset_group(
    groups: list[dict[str, Any]],
    category: str,
    name: str,
    field_name: str,
    family_id: int | None,
    matched_cells: np.ndarray,
    types: np.ndarray,
    conn: np.ndarray,
    offsets: np.ndarray,
    surf_lookup: _SurfLookup | None,
) -> None:
    if matched_cells.size == 0:
        return
    s_idx = surf_lookup.lookup_cells(matched_cells) if surf_lookup is not None else []

    matched_types = types[matched_cells] if len(types) == len(offsets) else np.zeros((0,), dtype=np.int32)
    is_pure_1d = matched_types.size > 0 and bool(np.all(np.isin(matched_types, list(_LINE_VTK_TYPES))))
    is_pure_0d = matched_types.size > 0 and bool(np.all(np.isin(matched_types, list(_0D_VTK_TYPES))))

    base: dict[str, Any] = {"category": category, "name": name}
    if family_id is not None:
        base["familyId"] = family_id
        base["fieldName"] = field_name

    if is_pure_1d:
        l_segs, n_idx = _cells_to_lines_and_nodes(matched_cells, conn, offsets, types)
        groups.append(
            {
                **base,
                "kind": "line",
                "lineSegments": l_segs,
                "nodeIndices": n_idx,
                "count": _count_vtk_cells(l_segs),
            }
        )
    elif is_pure_0d:
        _, n_idx = _cells_to_lines_and_nodes(matched_cells, conn, offsets, types)
        groups.append({**base, "kind": "node", "nodeIndices": n_idx, "count": len(n_idx)})
    else:
        entry: dict[str, Any] = {
            **base,
            "kind": "element",
            "surfaceCellIndices": s_idx,
            "count": len(s_idx) if s_idx else int(matched_cells.size),
        }
        if not s_idx:
            _, n_idx = _cells_to_lines_and_nodes(matched_cells, conn, offsets, types)
            if n_idx:
                entry["nodeIndices"] = n_idx
        groups.append(entry)


def merge_piece_groups(piece_datasets: list[Any], piece_labels: list[str] | None = None) -> list[dict[str, Any]]:
    """Merge & shift per-piece FemDataset groups across multi-rank partitions (.pvtu)."""
    merged_map: dict[tuple[str, str, str], dict[str, Any]] = {}
    pt_offset = 0
    surf_offset = 0

    for idx, sd in enumerate(piece_datasets):
        ts = sd.timesteps[0]
        rank_name = (piece_labels[idx] if piece_labels and idx < len(piece_labels) else "") or f"Rank_{idx}"
        if ts.num_surface_cells > 0:
            merged_map[("PART", rank_name, "element")] = {
                "category": "PART",
                "name": rank_name,
                "kind": "element",
                "surfaceCellIndices": list(range(surf_offset, surf_offset + ts.num_surface_cells)),
                "count": ts.num_surface_cells,
            }

        for g in getattr(sd, "groups", ()) or ():
            cat = str(g.get("category") or "TAG")
            name = str(g.get("name") or "")
            kind = str(g.get("kind") or "element")
            if cat == "PART":
                name = f"{rank_name}:{name}"
            mkey = (cat, name, kind)
            dst = merged_map.get(mkey)
            if dst is None:
                dst = {
                    "category": cat,
                    "name": name,
                    "kind": kind,
                }
                if "familyId" in g:
                    dst["familyId"] = g["familyId"]
                if "fieldName" in g:
                    dst["fieldName"] = g["fieldName"]
                if g.get("surfaceCellIndices") is not None:
                    dst["surfaceCellIndices"] = []
                if g.get("nodeIndices") is not None:
                    dst["nodeIndices"] = []
                if g.get("lineSegments") is not None:
                    dst["lineSegments"] = []
                dst["count"] = 0
                merged_map[mkey] = dst

            if g.get("surfaceCellIndices"):
                dst.setdefault("surfaceCellIndices", []).extend(
                    int(ci) + surf_offset for ci in g["surfaceCellIndices"]
                )
            if g.get("nodeIndices"):
                dst.setdefault("nodeIndices", []).extend(
                    int(ni) + pt_offset for ni in g["nodeIndices"]
                )
            if g.get("lineSegments"):
                raw_ls = g["lineSegments"]
                shifted_ls = dst.setdefault("lineSegments", [])
                lp = 0
                n_ls = len(raw_ls)
                while lp < n_ls:
                    nv = int(raw_ls[lp])
                    if nv <= 0 or lp + nv >= n_ls:
                        break
                    shifted_ls.append(nv)
                    for k in range(1, nv + 1):
                        shifted_ls.append(int(raw_ls[lp + k]) + pt_offset)
                    lp += 1 + nv

            if kind == "node":
                dst["count"] = len(dst.get("nodeIndices", []))
            elif kind == "line":
                dst["count"] = _count_vtk_cells(dst.get("lineSegments", []))
            else:
                s_len = len(dst.get("surfaceCellIndices", []))
                dst["count"] = s_len if s_len > 0 else int(dst.get("count", 0)) + int(g.get("count", 0))

        pt_offset += ts.num_points
        surf_offset += ts.num_surface_cells

    return list(merged_map.values())
