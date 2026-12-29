"""Code_Aster / Salome-Meca MED & RMED HDF5 reader."""

from __future__ import annotations

from pathlib import Path
from typing import Any, TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    import h5py

from ..derived import append_derived_von_mises, compute_von_mises
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import (
    extract_cell_group_extras,
    extract_surface_and_wireframe_with_partners,
)

# MED element type name -> VTK cell type ID
_MED_TO_VTK: dict[str, int] = {
    "PO1": 1,
    "SE2": 3,
    "SE3": 21,
    "SE4": 35,
    "TR3": 5,
    "TR6": 22,
    "TR7": 34,
    "QU4": 9,
    "QU8": 23,
    "QU9": 28,
    "TE4": 10,
    "T10": 24,
    "PE6": 13,
    "P15": 26,
    "P18": 32,
    "PY5": 14,
    "P13": 27,
    "HE8": 12,
    "H20": 25,
    "H27": 29,
    "POG": 7,
    "POE": 42,
}

# MED connectivity node count per element type
_MED_NODES_PER_ELEM: dict[str, int] = {
    "PO1": 1,
    "SE2": 2,
    "SE3": 3,
    "SE4": 4,
    "TR3": 3,
    "TR6": 6,
    "TR7": 7,
    "QU4": 4,
    "QU8": 8,
    "QU9": 9,
    "TE4": 4,
    "T10": 10,
    "PE6": 6,
    "P15": 15,
    "P18": 18,
    "PY5": 5,
    "P13": 13,
    "HE8": 8,
    "H20": 20,
    "H27": 27,
}


def _decode_med_names(raw: Any, width: int = 16) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, bytes):
        text = raw.decode("ascii", errors="replace")
        return [text[i : i + width].strip() for i in range(0, len(text), width) if text[i : i + width].strip()]
    if isinstance(raw, str):
        return [raw[i : i + width].strip() for i in range(0, len(raw), width) if raw[i : i + width].strip()]
    if isinstance(raw, np.ndarray):
        # libmed stores NOM arrays either as fixed-width strings/bytes or (N, 80) int8/uint8 byte tables
        if raw.dtype.kind in ("i", "u") and raw.ndim >= 1:
            rows = raw.reshape(-1, raw.shape[-1]) if raw.ndim > 1 else [raw]
            names: list[str] = []
            for row in rows:
                s = bytes(np.asarray(row, dtype=np.uint8).tolist()).decode("ascii", errors="replace").rstrip("\x00 ").strip()
                if s:
                    names.append(s)
            return names
        return [str(x.decode("ascii", errors="replace") if isinstance(x, (bytes, np.bytes_)) else x).strip() for x in raw]
    return [str(raw).strip()]


def _find_med_profile_co(container: h5py.Group) -> tuple[Any, Any] | None:
    """Resolve (profile_or_container_group, CO_dataset) for flat or MED_NO_PROFILE_INTERNAL layouts."""
    if "CO" in container:
        return container, container["CO"]
    pfl_raw = container.attrs.get("PFL")
    if isinstance(pfl_raw, (bytes, np.bytes_)):
        pfl_name = pfl_raw.decode("ascii", errors="replace").strip()
    elif isinstance(pfl_raw, str):
        pfl_name = pfl_raw.strip()
    else:
        pfl_name = ""
    if pfl_name and pfl_name in container and "CO" in container[pfl_name]:
        pg = container[pfl_name]
        return pg, pg["CO"]
    if "MED_NO_PROFILE_INTERNAL" in container and "CO" in container["MED_NO_PROFILE_INTERNAL"]:
        pg = container["MED_NO_PROFILE_INTERNAL"]
        return pg, pg["CO"]
    for k in sorted(container.keys()):
        child = container[k]
        if hasattr(child, "keys") and "CO" in child:
            return child, child["CO"]
    return None


def _reshape_med_array(raw: np.ndarray, num_items: int, num_comp: int, ilc: int = 1) -> np.ndarray:
    """MED stores multi-component arrays non-interlaced (ILC=1) or full-interlaced (ILC=0)."""
    arr = np.asarray(raw, dtype=np.float32)
    if arr.ndim == 2:
        if arr.shape == (num_items, num_comp):
            return arr
        if arr.shape == (num_comp, num_items):
            return arr.T
    flat = arr.reshape(-1)
    if num_comp == 1:
        return flat[:num_items]
    if flat.size == num_items * num_comp:
        if ilc == 0:
            return flat.reshape(num_items, num_comp)
        return flat.reshape(num_comp, num_items).T
    return flat.reshape(-1, num_comp)


def _elga_point_positions(
    pts: np.ndarray, cell_nids: np.ndarray, nga: int
) -> np.ndarray:
    """Compute representative interior Gauss point coordinates for a single element."""
    verts = pts[cell_nids]
    centroid = verts.mean(axis=0, dtype=np.float64)
    n_verts = len(verts)
    if nga == 1 or n_verts <= 1:
        return centroid.reshape(1, 3).astype(np.float32)
    # 4-point Gauss quadrature on TET4 uses alpha = 1 - 4*0.1381966 ≈ 0.4472; hexahedron/quad uses ~0.577
    alpha = 0.4472136 if (n_verts == 4 and nga == 4) else 0.5773503
    if nga == n_verts:
        return (centroid[None, :] + alpha * (verts.astype(np.float64) - centroid[None, :])).astype(np.float32)
    # General multi-point pattern distributed smoothly inside element interior
    out = np.zeros((nga, 3), dtype=np.float32)
    for k in range(nga):
        v0 = verts[k % n_verts].astype(np.float64)
        v1 = verts[(k + 1) % n_verts].astype(np.float64)
        scale = 0.35 + 0.35 * ((k // n_verts) % 2)
        target = 0.65 * v0 + 0.35 * v1
        out[k] = (centroid + scale * (target - centroid)).astype(np.float32)
    return out


def _read_med_mesh(
    mesh_grp: h5py.Group,
    root_fas_grp: h5py.Group | None = None,
) -> tuple[np.ndarray, list[tuple[int, np.ndarray]], dict[str, tuple[int, int]], list[dict[str, Any]], np.ndarray, np.ndarray]:
    """Read nodes, cells, element-type cell slices, and groups from a MED mesh group."""
    import h5py

    # Find latest mesh time-step group if present, else read directly
    if "NOE" not in mesh_grp:
        step_keys = sorted(k for k in mesh_grp.keys() if isinstance(mesh_grp[k], h5py.Group))
        if not step_keys:
            raise ValueError("No NOE node group found in MED mesh")
        mesh_grp = mesh_grp[step_keys[-1]]

    noe = mesh_grp["NOE"]
    coo_ds = noe["COO"]
    coo = np.asarray(coo_ds[:], dtype=np.float32)
    coo_ilc = int(coo_ds.attrs.get("ILC", 1))
    dim = int(mesh_grp.attrs.get("ESP", 0)) or int(coo_ds.attrs.get("NBR", 0) and (coo.size // int(coo_ds.attrs["NBR"])))
    if dim not in (2, 3):
        dim = 3 if coo.size % 3 == 0 else 2

    if coo.ndim == 2:
        pts = coo.T if coo.shape[0] in (2, 3) and coo.shape[1] != 3 else coo
    else:
        n_nodes = coo.size // dim
        pts = coo.reshape(n_nodes, dim) if coo_ilc == 0 else coo.reshape(dim, n_nodes).T

    if pts.shape[1] == 2:
        pts = np.column_stack([pts, np.zeros(pts.shape[0], dtype=np.float32)])

    all_cells: list[tuple[int, np.ndarray]] = []
    # Track (start_idx, count) per MED element type so MAI.<TYPE> fields align cleanly
    type_ranges: dict[str, tuple[int, int]] = {}
    cell_families_list: list[np.ndarray] = []
    poe_face_streams: list[tuple[int, list[int]]] = []
    if "MAI" in mesh_grp:
        mai = mesh_grp["MAI"]
        for mtype in sorted(mai.keys()):
            sub = mai[mtype]
            if "NOD" not in sub:
                continue
            nod_ds = sub["NOD"]
            nod = np.asarray(nod_ds[:], dtype=np.int64)

            if mtype == "POG" and "IND" in sub:
                ind = np.asarray(sub["IND"][:], dtype=np.int64).reshape(-1)
                nod_flat = nod.reshape(-1)
                if ind.size < 2:
                    continue
                nelems = int(ind.size - 1)
                start = len(all_cells)
                for e in range(nelems):
                    s0 = max(0, int(ind[e]) - 1)
                    s1 = min(int(nod_flat.size), int(ind[e + 1]) - 1)
                    all_cells.append((7, nod_flat[s0:s1] - 1))
                type_ranges[mtype] = (start, nelems)
                if "FAM" in sub:
                    fam = np.asarray(sub["FAM"][:], dtype=np.int32).reshape(-1)
                    cell_families_list.append(fam[:nelems])
                else:
                    cell_families_list.append(np.zeros(nelems, dtype=np.int32))
                continue

            if mtype == "POE" and "IND" in sub and "INF" in sub:
                ind = np.asarray(sub["IND"][:], dtype=np.int64).reshape(-1)
                inf = np.asarray(sub["INF"][:], dtype=np.int64).reshape(-1)
                nod_flat = nod.reshape(-1)
                if ind.size < 2 or inf.size < 2:
                    continue
                nelems = int(ind.size - 1)
                start = len(all_cells)
                for e in range(nelems):
                    f0 = max(0, int(ind[e]) - 1)
                    f1 = min(int(inf.size - 1), int(ind[e + 1]) - 1)
                    stream: list[int] = [max(0, f1 - f0)]
                    uniq_verts: list[int] = []
                    seen_v: set[int] = set()
                    for fi in range(f0, f1):
                        n0 = max(0, int(inf[fi]) - 1)
                        n1 = min(int(nod_flat.size), int(inf[fi + 1]) - 1)
                        fverts = [int(nod_flat[k]) - 1 for k in range(n0, n1)]
                        stream.append(len(fverts))
                        stream.extend(fverts)
                        for v in fverts:
                            if v not in seen_v:
                                seen_v.add(v)
                                uniq_verts.append(v)
                    poe_face_streams.append((start + e, stream))
                    all_cells.append((42, np.asarray(uniq_verts, dtype=np.int64)))
                type_ranges[mtype] = (start, nelems)
                if "FAM" in sub:
                    fam = np.asarray(sub["FAM"][:], dtype=np.int32).reshape(-1)
                    cell_families_list.append(fam[:nelems])
                else:
                    cell_families_list.append(np.zeros(nelems, dtype=np.int32))
                continue

            nod_ilc = int(nod_ds.attrs.get("ILC", 1))
            n_per_elem = _MED_NODES_PER_ELEM.get(mtype)
            if n_per_elem is None:
                n_per_elem = int(nod_ds.attrs.get("NNO", 0)) or 3
            if nod.ndim == 2:
                conn = nod.T if nod.shape[0] == n_per_elem else nod
            else:
                nelems = nod.size // n_per_elem
                conn = nod.reshape(nelems, n_per_elem) if nod_ilc == 0 else nod.reshape(n_per_elem, nelems).T
            # MED node indices are 1-based
            conn = conn - 1
            vtype = _MED_TO_VTK.get(mtype, 7)
            start = len(all_cells)
            for row in conn:
                all_cells.append((vtype, row))
            type_ranges[mtype] = (start, len(conn))
            if "FAM" in sub:
                fam = np.asarray(sub["FAM"][:], dtype=np.int32).reshape(-1)
                cell_families_list.append(fam[: len(conn)])
            else:
                cell_families_list.append(np.zeros(len(conn), dtype=np.int32))

    cell_families = (
        np.concatenate(cell_families_list) if cell_families_list else np.zeros((0,), dtype=np.int32)
    )
    node_families = (
        np.asarray(noe["FAM"][:], dtype=np.int32).reshape(-1)
        if "FAM" in noe
        else np.zeros((0,), dtype=np.int32)
    )

    groups: list[dict[str, Any]] = []
    fas_grp = root_fas_grp
    if fas_grp is None and hasattr(mesh_grp, "parent"):
        fas_grp = mesh_grp.parent.get("FAS")
    if fas_grp is None and "FAS" in mesh_grp:
        fas_grp = mesh_grp["FAS"]
    if fas_grp is not None:
        for cat in ("NOEUD", "ELEME"):
            if cat not in fas_grp:
                continue
            logical_fams: dict[str, list[int]] = {}
            for gname in sorted(fas_grp[cat].keys()):
                fg = fas_grp[cat][gname]
                fam_num = int(fg.attrs.get("NUM", 0)) if hasattr(fg, "attrs") else 0
                if fam_num == 0:
                    continue
                sub_names: list[str] = []
                if isinstance(fg, h5py.Group) and "GRO" in fg and "NOM" in fg["GRO"]:
                    sub_names = [s for s in _decode_med_names(fg["GRO"]["NOM"][:], width=80) if s]
                target_names = sub_names if sub_names else [gname]
                for lname in target_names:
                    logical_fams.setdefault(lname, []).append(fam_num)
            for lname in sorted(logical_fams.keys()):
                fams = sorted(set(logical_fams[lname]))
                groups.append(
                    {
                        "category": cat,
                        "name": lname,
                        "kind": "node" if cat == "NOEUD" else "element",
                        "familyId": fams[0],
                        "familyIds": fams,
                        "groupNames": [lname],
                        "fieldName": "MED_ElementFamily" if cat == "ELEME" else "MED_NodeFamily",
                    }
                )

    poly_faces: np.ndarray | None = None
    poly_face_offsets: np.ndarray | None = None
    if poe_face_streams:
        f_vals: list[int] = []
        f_offs = np.full((len(all_cells),), -1, dtype=np.int64)
        for ci, stream in poe_face_streams:
            f_vals.extend(stream)
            f_offs[ci] = len(f_vals)
        poly_faces = np.asarray(f_vals, dtype=np.int64)
        poly_face_offsets = f_offs

    return pts, all_cells, type_ranges, groups, cell_families, node_families, poly_faces, poly_face_offsets


def read_med_rmed(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read Code_Aster / Salome-Meca .med or .rmed HDF5 file."""
    try:
        import h5py
    except ImportError as exc:
        raise ImportError(
            "Reading .med/.rmed files requires 'h5py'. Install it with `pip install h5py`."
        ) from exc
    p = Path(path)
    warnings: list[str] = []

    with h5py.File(str(p), "r") as f:
        if "ENS_MAA" not in f:
            # Fallback to meshio if installed
            try:
                import meshio  # type: ignore
                from .vtk_reader import _from_meshio

                return _from_meshio(meshio.read(str(p)), p, p.suffix.lower().lstrip("."))
            except Exception as exc:
                raise ValueError(f"Missing ENS_MAA group in MED/RMED file {p}: {exc}") from exc

        mesh_names = sorted(f["ENS_MAA"].keys())
        if not mesh_names:
            raise ValueError(f"No meshes found under /ENS_MAA in {p}")
        mesh_name = mesh_names[0]
        if len(mesh_names) > 1:
            warnings.append(f"Multiple meshes in MED file {mesh_names}; loaded '{mesh_name}'.")

        root_fas_grp = f["FAS"].get(mesh_name) if "FAS" in f else None
        pts, all_cells, type_ranges, groups, cell_families, node_families, poly_faces, poly_face_offsets = _read_med_mesh(
            f["ENS_MAA"][mesh_name],
            root_fas_grp=root_fas_grp,
        )
        polys, lines, surf_to_cell, summary, num_vol, num_surf, surf_vol_partners = (
            extract_surface_and_wireframe_with_partners(
                all_cells,
                poly_faces=poly_faces,
                poly_face_offsets=poly_face_offsets,
            )
        )
        n_points = pts.shape[0]
        n_total_cells = len(all_cells)

        # Enrich logical MED groups with exact surface cells, 1D lines (crack fronts), and node indices
        for grp in groups:
            fams = [int(x) for x in (grp.get("familyIds") or ([grp["familyId"]] if grp.get("familyId") else []))]
            if not fams:
                continue
            fam_arr = np.asarray(fams, dtype=np.int32)
            if grp.get("category") == "NOEUD":
                if len(node_families) == n_points:
                    n_idx = np.flatnonzero(np.isin(node_families, fam_arr)).astype(int).tolist()
                    grp["kind"] = "node"
                    grp["nodeIndices"] = n_idx
                    grp["count"] = len(n_idx)
            elif len(cell_families) == n_total_cells:
                matched_cells = np.flatnonzero(np.isin(cell_families, fam_arr))
                extras = extract_cell_group_extras(all_cells, surf_to_cell, surf_vol_partners, matched_cells)
                grp.update(extras)
        if include_volume and all_cells:
            vol_conn: np.ndarray | None = np.concatenate([c[1] for c in all_cells]).astype(np.int64)
            vol_types: np.ndarray | None = np.asarray([c[0] for c in all_cells], dtype=np.int32)
            vol_offsets: np.ndarray | None = np.cumsum([len(c[1]) for c in all_cells], dtype=np.int64)
        elif include_volume:
            vol_conn = np.zeros((0,), dtype=np.int64)
            vol_types = np.zeros((0,), dtype=np.int32)
            vol_offsets = np.zeros((0,), dtype=np.int64)
        else:
            vol_conn = None
            vol_types = None
            vol_offsets = None
        raw_vol_fields_by_step: dict[tuple[int, float], dict[str, np.ndarray]] = {}

        # Collect fields per timestep from /CHA
        step_buckets: dict[tuple[int, float], dict[str, FemField]] = {}
        elga_clouds_by_step: dict[tuple[int, float], dict[str, dict[str, Any]]] = {}
        if "CHA" in f:
            cha = f["CHA"]
            for field_name in sorted(cha.keys()):
                fgrp = cha[field_name]
                n_comp = int(fgrp.attrs.get("NCO", 1))
                comp_names = _decode_med_names(fgrp.attrs.get("NOM"))
                comp_units = _decode_med_names(fgrp.attrs.get("UNI"))
                unit = comp_units[0] if comp_units else ""

                for step_key in sorted(fgrp.keys()):
                    sgrp = fgrp[step_key]
                    if not isinstance(sgrp, h5py.Group):
                        continue
                    ndt = int(sgrp.attrs.get("NDT", 0))
                    pdt = float(sgrp.attrs.get("PDT", float(ndt)))
                    bucket_key = (ndt, pdt)
                    bucket = step_buckets.setdefault(bucket_key, {})

                    # Nodal fields (NOE or NOE/<profile>/CO)
                    if "NOE" in sgrp:
                        noe_grp = sgrp["NOE"]
                        resolved_noe = _find_med_profile_co(noe_grp)
                        if resolved_noe is not None:
                            prof_grp, co_ds = resolved_noe
                            nbr = int(prof_grp.attrs.get("NBR", noe_grp.attrs.get("NBR", n_points)))
                            co_ilc = int(co_ds.attrs.get("ILC", prof_grp.attrs.get("ILC", 1)))
                            arr = _reshape_med_array(co_ds[:], nbr, n_comp, ilc=co_ilc)
                            bucket[field_name] = FemField(
                                name=field_name,
                                association="point",
                                data=arr,
                                component_names=comp_names[:n_comp],
                                unit=unit,
                                provenance="raw",
                                source_name=field_name,
                            )

                    # Element / ELNO / ELGA fields (MAI.<TYPE> or NOE.<TYPE>)
                    cell_full = None
                    elga_or_elno_kind: str | None = None
                    max_nga = 1
                    elno_node_sum: np.ndarray | None = None
                    elno_node_cnt: np.ndarray | None = None
                    gauss_pts_chunks: list[np.ndarray] = []
                    gauss_vals_chunks: list[np.ndarray] = []
                    total_gauss_collected = 0
                    for sub_key in sorted(sgrp.keys()):
                        if not (sub_key.startswith("MAI.") or sub_key.startswith("NOE.")):
                            continue
                        is_elno_grp = sub_key.startswith("NOE.") or ("ELNO" in field_name.upper())
                        mtype = sub_key.split(".", 1)[1]
                        if mtype not in type_ranges:
                            continue
                        start_c, count_c = type_ranges[mtype]
                        sub_grp = sgrp[sub_key]
                        resolved_sub = _find_med_profile_co(sub_grp)
                        if resolved_sub is None:
                            continue
                        prof_grp, co_ds = resolved_sub
                        nga = int(prof_grp.attrs.get("NGA", sub_grp.attrs.get("NGA", 1)))
                        nbr = int(prof_grp.attrs.get("NBR", sub_grp.attrs.get("NBR", count_c)))
                        max_nga = max(max_nga, nga)
                        raw_vals = np.asarray(co_ds[:], dtype=np.float32)
                        co_ilc = int(co_ds.attrs.get("ILC", prof_grp.attrs.get("ILC", 1)))

                        if nga > 1 or "ELGA" in field_name.upper():
                            # Flatten to (n_comp, nbr, nga) or (nbr, nga, n_comp) -> average across Gauss/ELNO points per element
                            total_pts = nbr * max(1, nga)
                            reshaped = _reshape_med_array(raw_vals, total_pts, n_comp, ilc=co_ilc).reshape(nbr, max(1, nga), n_comp)
                            elem_avg = reshaped.mean(axis=1)
                            if is_elno_grp:
                                elga_or_elno_kind = "elno"
                                # Scatter element-node corner values onto mesh nodes (exact ELNO -> NOEU smoothing)
                                expected_nno = len(all_cells[start_c][1]) if start_c < n_total_cells else 0
                                if expected_nno == nga and n_points > 0:
                                    if elno_node_sum is None:
                                        elno_node_sum = np.zeros((n_points, n_comp), dtype=np.float64)
                                        elno_node_cnt = np.zeros((n_points,), dtype=np.int32)
                                    for elem_i in range(min(nbr, n_total_cells - start_c)):
                                        cell_nids = all_cells[start_c + elem_i][1]
                                        if len(cell_nids) == nga:
                                            elno_node_sum[cell_nids] += reshaped[elem_i]
                                            elno_node_cnt[cell_nids] += 1
                            else:
                                elga_or_elno_kind = "gauss"
                                # Preserve Gauss point cloud (capped at 20,000 points per field)
                                elem_limit = min(nbr, n_total_cells - start_c)
                                eff_nga = max(1, nga)
                                if total_gauss_collected < 20000 and elem_limit > 0:
                                    keep_elems = min(elem_limit, max(1, (20000 - total_gauss_collected) // eff_nga))
                                    g_coords = [
                                        _elga_point_positions(pts, all_cells[start_c + ei][1], eff_nga)
                                        for ei in range(keep_elems)
                                    ]
                                    gauss_pts_chunks.append(np.vstack(g_coords))
                                    gauss_vals_chunks.append(reshaped[:keep_elems].reshape(keep_elems * eff_nga, n_comp))
                                    total_gauss_collected += keep_elems * eff_nga
                        else:
                            elem_avg = _reshape_med_array(raw_vals, nbr, n_comp, ilc=co_ilc)
                            if n_comp == 1:
                                elem_avg = elem_avg.reshape(nbr, 1)

                        if cell_full is None:
                            cell_full = np.full(
                                (n_total_cells, n_comp), np.nan, dtype=np.float32
                            )
                        end_c = min(start_c + nbr, n_total_cells)
                        cell_full[start_c:end_c] = elem_avg[: end_c - start_c]

                    if cell_full is not None:
                        raw_bucket = raw_vol_fields_by_step.setdefault(bucket_key, {})
                        raw_bucket[field_name] = (
                            cell_full.reshape(-1) if n_comp == 1 else cell_full
                        ).astype(np.float32)
                        if len(surf_to_cell) > 0:
                            mapped = cell_full[surf_to_cell].copy()
                            # Inherit parent 3D element field values on coincident 2D boundary faces when Code_Aster writes ELGA/ELNO only on 3D cells
                            if len(surf_vol_partners) == len(mapped):
                                fill_mask = np.any(np.isnan(mapped), axis=1) & (surf_vol_partners >= 0)
                                if np.any(fill_mask):
                                    mapped[fill_mask] = cell_full[surf_vol_partners[fill_mask]]
                        else:
                            mapped = cell_full
                        if n_comp == 1:
                            mapped = mapped.reshape(-1)
                        if elga_or_elno_kind == "gauss":
                            prov = "cell_averaged_from_elga"
                            assoc = "gauss"
                            warnings.append(
                                f"Field '{field_name}' contains Gauss-point (ELGA, NGA={max_nga}) values; averaged per element for surface rendering (exact Gauss point cloud also preserved)."
                            )
                        elif elga_or_elno_kind == "elno":
                            prov = "cell_averaged_from_elno"
                            assoc = "elno"
                            warnings.append(
                                f"Field '{field_name}' contains ELNO element-node values (NGA={max_nga}); averaged per element and extrapolated to <field>_NOEU."
                            )
                        else:
                            prov = "raw"
                            assoc = "cell"
                        bucket[field_name] = FemField(
                            name=field_name,
                            association=assoc,  # type: ignore[arg-type]
                            data=mapped,
                            component_names=comp_names[:n_comp],
                            unit=unit,
                            provenance=prov,  # type: ignore[arg-type]
                            source_name=field_name,
                            metadata={"nga": max_nga},
                        )

                        if elno_node_sum is not None and elno_node_cnt is not None and np.any(elno_node_cnt > 0):
                            valid_mask = elno_node_cnt > 0
                            extrap_arr = np.zeros((n_points, n_comp), dtype=np.float32)
                            extrap_arr[valid_mask] = (
                                elno_node_sum[valid_mask] / elno_node_cnt[valid_mask, None]
                            ).astype(np.float32)
                            noeu_name = f"{field_name}_NOEU"
                            bucket[noeu_name] = FemField(
                                name=noeu_name,
                                association="point",
                                data=extrap_arr.reshape(-1) if n_comp == 1 else extrap_arr,
                                component_names=comp_names[:n_comp],
                                unit=unit,
                                provenance="extrapolated",
                                source_name=field_name,
                                metadata={"nga": max_nga},
                            )

                        if gauss_pts_chunks and gauss_vals_chunks:
                            g_pts = np.vstack(gauss_pts_chunks)
                            g_raw = np.vstack(gauss_vals_chunks)
                            if comp_names and comp_names[0].upper() == "VMIS":
                                g_scalar = g_raw[:, 0]
                                scalar_label = f"{field_name} (Gauss VMIS)"
                            elif "sigm" in field_name.lower() and n_comp in (6, 9):
                                g_scalar = compute_von_mises(
                                    g_raw,
                                    component_names=comp_names[:n_comp],
                                    ordering="code_aster" if not comp_names else "auto",
                                )
                                scalar_label = f"{field_name} (Gauss VMIS)"
                            elif n_comp > 1:
                                g_scalar = np.linalg.norm(g_raw.astype(np.float64), axis=1).astype(np.float32)
                                scalar_label = f"{field_name} (Gauss |Mag|)"
                            else:
                                g_scalar = g_raw.reshape(-1)
                                scalar_label = field_name
                            cloud_bucket = elga_clouds_by_step.setdefault(bucket_key, {})
                            cloud_bucket[field_name] = {
                                "label": scalar_label,
                                "nga": max_nga,
                                "numPoints": int(g_pts.shape[0]),
                                "points": np.asarray(g_pts, dtype=np.float32).reshape(-1),
                                "values": np.asarray(g_scalar, dtype=np.float32).reshape(-1),
                            }

        timesteps: list[FemTimeStep] = []
        if not step_buckets:
            mesh_fields: dict[str, FemField] = {}
            if len(cell_families) == n_total_cells and np.any(cell_families != 0):
                mapped_fam = cell_families[surf_to_cell] if len(surf_to_cell) > 0 else cell_families
                mesh_fields["MED_ElementFamily"] = FemField(
                    name="MED_ElementFamily",
                    association="cell",
                    data=mapped_fam.astype(np.float32),
                    component_names=["FamilyID"],
                    provenance="raw",
                )
            if len(node_families) == n_points and np.any(node_families != 0):
                mesh_fields["MED_NodeFamily"] = FemField(
                    name="MED_NodeFamily",
                    association="point",
                    data=node_families.astype(np.float32),
                    component_names=["FamilyID"],
                    provenance="raw",
                )
            timesteps.append(
                FemTimeStep(
                    step_index=0,
                    time_value=0.0,
                    label="Mesh",
                    points=pts,
                    polys=polys,
                    lines=lines,
                    fields=mesh_fields,
                    num_volume_cells=num_vol,
                    num_surface_cells=num_surf,
                    cell_types_summary=summary,
                    volume_points=pts if include_volume else None,
                    volume_connectivity=vol_conn,
                    volume_cell_types=vol_types,
                    volume_offsets=vol_offsets,
                    surface_to_volume_cell=surf_to_cell,
                )
            )
        else:
            for idx, ((ndt, pdt), fields_dict) in enumerate(sorted(step_buckets.items())):
                raw_vol_fields = dict(raw_vol_fields_by_step.get((ndt, pdt), {}))
                if len(cell_families) == n_total_cells and np.any(cell_families != 0):
                    mapped_fam = cell_families[surf_to_cell] if len(surf_to_cell) > 0 else cell_families
                    fields_dict["MED_ElementFamily"] = FemField(
                        name="MED_ElementFamily",
                        association="cell",
                        data=mapped_fam.astype(np.float32),
                        component_names=["FamilyID"],
                        provenance="raw",
                    )
                    if include_volume:
                        raw_vol_fields["MED_ElementFamily"] = cell_families.astype(np.float32)
                if len(node_families) == n_points and np.any(node_families != 0):
                    fields_dict["MED_NodeFamily"] = FemField(
                        name="MED_NodeFamily",
                        association="point",
                        data=node_families.astype(np.float32),
                        component_names=["FamilyID"],
                        provenance="raw",
                    )

                # Auto-compute Von Mises for Code_Aster SIGM_* fields if SIEQ_* is not already present
                append_derived_von_mises(
                    fields_dict,
                    raw_vol_fields if include_volume else None,
                    warnings,
                    name_keywords=("sigm",),
                    skip_keywords=("sieq", "mises"),
                    suffix="_VMIS",
                    comp_label="VMIS",
                    default_code_aster_ordering=True,
                )

                step_clouds = elga_clouds_by_step.get((ndt, pdt), {})
                timesteps.append(
                    FemTimeStep(
                        step_index=idx,
                        time_value=pdt,
                        label=f"Step {ndt} (t={pdt:g})",
                        points=pts,
                        polys=polys,
                        lines=lines,
                        fields=fields_dict,
                        num_volume_cells=num_vol,
                        num_surface_cells=num_surf,
                        cell_types_summary=summary,
                        volume_points=pts if include_volume else None,
                        volume_connectivity=vol_conn,
                        volume_cell_types=vol_types,
                        volume_offsets=vol_offsets,
                        raw_volume_cell_fields=raw_vol_fields if include_volume else {},
                        surface_to_volume_cell=surf_to_cell,
                        metadata={"elgaClouds": step_clouds} if step_clouds else {},
                    )
                )

    # Deduplicate repeated warnings while preserving order
    dedup_warnings = list(dict.fromkeys(warnings))
    fmt = "rmed" if p.suffix.lower() == ".rmed" else "med"
    return FemDataset(
        source_path=str(p),
        format_name=fmt,
        solver_hint="code_aster",
        groups=groups,
        timesteps=timesteps,
        warnings=dedup_warnings,
    )
