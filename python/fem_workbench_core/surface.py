"""Surface extraction, VTK cell topology handling, and volumetric marching-tetrahedra slicing."""

from __future__ import annotations

from collections import defaultdict
from typing import Iterable

import numpy as np

from .schema import FemDataset, FemField, FemTimeStep

VTK_CELL_NAMES: dict[int, str] = {
    1: "VTK_VERTEX",
    2: "VTK_POLY_VERTEX",
    3: "VTK_LINE",
    4: "VTK_POLY_LINE",
    5: "VTK_TRIANGLE",
    6: "VTK_TRIANGLE_STRIP",
    7: "VTK_POLYGON",
    8: "VTK_PIXEL",
    9: "VTK_QUAD",
    10: "VTK_TETRA",
    11: "VTK_VOXEL",
    12: "VTK_HEXAHEDRON",
    13: "VTK_WEDGE",
    14: "VTK_PYRAMID",
    21: "VTK_QUADRATIC_EDGE",
    22: "VTK_QUADRATIC_TRIANGLE",
    23: "VTK_QUADRATIC_QUAD",
    24: "VTK_QUADRATIC_TETRA",
    25: "VTK_QUADRATIC_HEXAHEDRON",
    26: "VTK_QUADRATIC_WEDGE",
    27: "VTK_QUADRATIC_PYRAMID",
    28: "VTK_BIQUADRATIC_QUAD",
    29: "VTK_TRIQUADRATIC_HEXAHEDRON",
    30: "VTK_QUADRATIC_LINEAR_QUAD",
    31: "VTK_QUADRATIC_LINEAR_WEDGE",
    32: "VTK_BIQUADRATIC_QUADRATIC_WEDGE",
    33: "VTK_BIQUADRATIC_QUADRATIC_HEXAHEDRON",
    34: "VTK_BIQUADRATIC_TRIANGLE",
    35: "VTK_CUBIC_LINE",
    42: "VTK_POLYHEDRON",
    60: "VTK_HIGHER_ORDER_EDGE",
    61: "VTK_HIGHER_ORDER_TRIANGLE",
    62: "VTK_HIGHER_ORDER_QUAD",
    64: "VTK_HIGHER_ORDER_TETRAHEDRON",
    65: "VTK_HIGHER_ORDER_WEDGE",
    66: "VTK_HIGHER_ORDER_PYRAMID",
    67: "VTK_HIGHER_ORDER_HEXAHEDRON",
    68: "VTK_LAGRANGE_CURVE",
    69: "VTK_LAGRANGE_TRIANGLE",
    70: "VTK_LAGRANGE_QUADRILATERAL",
    71: "VTK_LAGRANGE_TETRAHEDRON",
    72: "VTK_LAGRANGE_HEXAHEDRON",
    73: "VTK_LAGRANGE_WEDGE",
    74: "VTK_LAGRANGE_PYRAMID",
    75: "VTK_BEZIER_CURVE",
    76: "VTK_BEZIER_TRIANGLE",
    77: "VTK_BEZIER_QUADRILATERAL",
    78: "VTK_BEZIER_TETRAHEDRON",
    79: "VTK_BEZIER_HEXAHEDRON",
    80: "VTK_BEZIER_WEDGE",
    81: "VTK_BEZIER_PYRAMID",
}

_VOLUME_CELL_FACES: dict[int, tuple[tuple[int, ...], ...]] = {
    10: ((0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)),
    11: (
        (0, 2, 3, 1),
        (4, 5, 7, 6),
        (0, 1, 5, 4),
        (2, 6, 7, 3),
        (0, 4, 6, 2),
        (1, 3, 7, 5),
    ),
    12: (
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (1, 2, 6, 5),
        (2, 3, 7, 6),
        (3, 0, 4, 7),
    ),
    13: (
        (0, 1, 2),
        (3, 5, 4),
        (0, 3, 4, 1),
        (1, 4, 5, 2),
        (2, 5, 3, 0),
    ),
    14: (
        (0, 3, 2, 1),
        (0, 1, 4),
        (1, 2, 4),
        (2, 3, 4),
        (3, 0, 4),
    ),
}

_QUADRATIC_TO_LINEAR_TYPE = {
    21: 3,
    22: 5,
    23: 9,
    24: 10,
    25: 12,
    26: 13,
    27: 14,
    28: 9,
    29: 12,
    30: 9,
    31: 13,
    32: 13,
    33: 12,
    34: 5,
    35: 3,
    60: 3,
    61: 5,
    62: 9,
    64: 10,
    65: 13,
    66: 14,
    67: 12,
    68: 3,
    69: 5,
    70: 9,
    71: 10,
    72: 12,
    73: 13,
    74: 14,
    75: 3,
    76: 5,
    77: 9,
    78: 10,
    79: 12,
    80: 13,
    81: 14,
}

_FACE_SENTINEL = np.uint32(0xFFFFFFFF)
_BASE_TYPE_LUT = np.arange(256, dtype=np.int32)
for _k, _v in _QUADRATIC_TO_LINEAR_TYPE.items():
    _BASE_TYPE_LUT[_k] = _v

_VOLUME_FACE_MATS: dict[int, tuple[int, np.ndarray]] = {
    10: (
        4,
        np.array(
            [
                [0, 2, 1, -1],
                [0, 1, 3, -1],
                [1, 2, 3, -1],
                [2, 0, 3, -1],
            ],
            dtype=np.int64,
        ),
    ),
    11: (
        8,
        np.array(
            [
                [0, 2, 3, 1],
                [4, 5, 7, 6],
                [0, 1, 5, 4],
                [2, 6, 7, 3],
                [0, 4, 6, 2],
                [1, 3, 7, 5],
            ],
            dtype=np.int64,
        ),
    ),
    12: (
        8,
        np.array(
            [
                [0, 3, 2, 1],
                [4, 5, 6, 7],
                [0, 1, 5, 4],
                [1, 2, 6, 5],
                [2, 3, 7, 6],
                [3, 0, 4, 7],
            ],
            dtype=np.int64,
        ),
    ),
    13: (
        6,
        np.array(
            [
                [0, 1, 2, -1],
                [3, 5, 4, -1],
                [0, 3, 4, 1],
                [1, 4, 5, 2],
                [2, 5, 3, 0],
            ],
            dtype=np.int64,
        ),
    ),
    14: (
        5,
        np.array(
            [
                [0, 3, 2, 1],
                [0, 1, 4, -1],
                [1, 2, 4, -1],
                [2, 3, 4, -1],
                [3, 0, 4, -1],
            ],
            dtype=np.int64,
        ),
    ),
}


_FACE_KEY_DTYPE = np.dtype([("a", "u4"), ("b", "u4"), ("c", "u4"), ("d", "u4")])


def _dedup_vol_against_direct(
    direct_face_rows: list[np.ndarray],
    surv_faces: np.ndarray,
    surv_src: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Return (keep_surv_mask, direct_vol_partner) deduplicating 3D outer faces matching direct 2D faces."""
    n_direct = sum(row.shape[0] for row in direct_face_rows)
    direct_partners = np.full((n_direct,), -1, dtype=np.int64)
    if n_direct == 0 or surv_faces.shape[0] == 0:
        return np.ones((surv_faces.shape[0],), dtype=bool), direct_partners

    d_mat = np.sort(
        np.vstack(direct_face_rows) if len(direct_face_rows) > 1 else direct_face_rows[0],
        axis=1,
    )
    v_mat = np.sort(surv_faces, axis=1)
    d_view = np.ascontiguousarray(d_mat, dtype=np.uint32).view(_FACE_KEY_DTYPE).ravel()
    v_view = np.ascontiguousarray(v_mat, dtype=np.uint32).view(_FACE_KEY_DTYPE).ravel()

    d_order = np.argsort(d_view)
    d_sorted = d_view[d_order]
    pos_in_d = np.searchsorted(d_sorted, v_view)
    clipped_d = np.minimum(pos_in_d, d_sorted.size - 1)
    dup_surv = (pos_in_d < d_sorted.size) & (d_sorted[clipped_d] == v_view)

    v_order = np.argsort(v_view)
    v_sorted = v_view[v_order]
    pos_in_v = np.searchsorted(v_sorted, d_view)
    clipped_v = np.minimum(pos_in_v, v_sorted.size - 1)
    match_d = (pos_in_v < v_sorted.size) & (v_sorted[clipped_v] == d_view)
    if np.any(match_d):
        direct_partners[match_d] = surv_src[v_order[pos_in_v[match_d]]].astype(np.int64)

    return ~dup_surv, direct_partners


def _extract_polyhedron_outer_faces(
    types: np.ndarray,
    poly_faces: np.ndarray,
    poly_face_offsets: np.ndarray,
) -> tuple[dict[tuple[int, ...], tuple[list[int], int] | None], int]:
    """Build face-dedup map for VTK_POLYHEDRON (42) cells."""
    face_map: dict[tuple[int, ...], tuple[list[int], int] | None] = {}
    prev_end = 0
    num_polyhedra = 0
    n_cells = int(types.size)
    n_foff = int(poly_face_offsets.size)
    pf = poly_faces.tolist()
    fo = poly_face_offsets.tolist()
    ty = types.tolist()
    for ci in range(n_cells):
        f_end = int(fo[ci]) if ci < n_foff else -1
        if int(ty[ci]) != 42 or f_end < 0 or f_end <= prev_end:
            continue
        num_polyhedra += 1
        p = prev_end
        n_faces = int(pf[p])
        p += 1
        for _ in range(n_faces):
            if p >= f_end:
                break
            nv = int(pf[p])
            p += 1
            if nv < 3 or p + nv > f_end:
                p += max(0, nv)
                continue
            verts = [int(pf[p + k]) for k in range(nv)]
            p += nv
            key = tuple(sorted(verts))
            if key not in face_map:
                face_map[key] = (verts, ci)
            else:
                face_map[key] = None
        prev_end = f_end
    return face_map, num_polyhedra


def _extract_surface_core(
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray,
    poly_faces: np.ndarray | None = None,
    poly_face_offsets: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int, np.ndarray]:
    """Core vectorized extractor returning surface geometry, cell mapping, and coincident volume partners."""
    offsets_arr = np.asarray(offsets, dtype=np.int64)
    types_arr = np.asarray(types, dtype=np.int32)
    conn_arr = np.asarray(conn, dtype=np.uint32)
    n_cells = int(offsets_arr.shape[0])
    if n_cells == 0:
        empty_u32 = np.zeros((0,), dtype=np.uint32)
        return empty_u32, empty_u32, empty_u32, {}, 0, 0, np.zeros((0,), dtype=np.int64)

    starts = np.empty(n_cells, dtype=np.int64)
    starts[0] = 0
    if n_cells > 1:
        starts[1:] = offsets_arr[:-1]
    lengths = offsets_arr - starts

    u_types, u_counts = np.unique(types_arr, return_counts=True)
    summary = {
        VTK_CELL_NAMES.get(int(t), f"VTK_TYPE_{int(t)}"): int(c)
        for t, c in zip(u_types, u_counts)
    }

    in_lut = (types_arr >= 0) & (types_arr < 256)
    base_types = np.where(in_lut, _BASE_TYPE_LUT[np.clip(types_arr, 0, 255)], types_arr)

    # 1. Wireframe lines (type 3 and 4)
    edge_parts: list[np.ndarray] = []
    idx3 = np.flatnonzero((base_types == 3) & (lengths >= 2))
    if idx3.size > 0:
        s3 = starts[idx3]
        edge_parts.append(np.column_stack((conn_arr[s3], conn_arr[s3 + 1])))

    idx4 = np.flatnonzero((base_types == 4) & (lengths >= 2))
    if idx4.size > 0:
        poly_edges: list[tuple[int, int]] = []
        for ci in idx4:
            st = int(starts[ci])
            en = int(offsets_arr[ci])
            seg = conn_arr[st:en]
            for k in range(len(seg) - 1):
                poly_edges.append((int(seg[k]), int(seg[k + 1])))
        if poly_edges:
            edge_parts.append(np.asarray(poly_edges, dtype=np.uint32))

    if edge_parts:
        raw_edges = np.vstack(edge_parts) if len(edge_parts) > 1 else edge_parts[0]
        lo = np.minimum(raw_edges[:, 0], raw_edges[:, 1])
        hi = np.maximum(raw_edges[:, 0], raw_edges[:, 1])
        packed_edges = (lo.astype(np.uint64) << np.uint64(32)) | hi.astype(np.uint64)
        uniq_edges = np.unique(packed_edges)
        u_lo = (uniq_edges >> np.uint64(32)).astype(np.uint32)
        u_hi = (uniq_edges & np.uint64(0xFFFFFFFF)).astype(np.uint32)
        line_mat = np.empty((uniq_edges.size, 3), dtype=np.uint32)
        line_mat[:, 0] = 2
        line_mat[:, 1] = u_lo
        line_mat[:, 2] = u_hi
        lines_out = line_mat.ravel()
    else:
        lines_out = np.zeros((0,), dtype=np.uint32)

    # 2. Direct surface polygons (types 5, 7, 8, 9) + canonical sorted face keys for 2D/3D dedup
    direct_poly_chunks: list[np.ndarray] = []
    direct_src_chunks: list[np.ndarray] = []
    direct_key_rows: list[np.ndarray] = []

    def _add_direct_tri(idx_arr: np.ndarray) -> None:
        s = starts[idx_arr]
        m = np.empty((idx_arr.size, 4), dtype=np.uint32)
        m[:, 0] = 3
        m[:, 1] = conn_arr[s]
        m[:, 2] = conn_arr[s + 1]
        m[:, 3] = conn_arr[s + 2]
        direct_poly_chunks.append(m.ravel())
        direct_src_chunks.append(idx_arr.astype(np.uint32))
        dk = np.empty((idx_arr.size, 4), dtype=np.uint32)
        dk[:, :3] = m[:, 1:]
        dk[:, 3] = _FACE_SENTINEL
        direct_key_rows.append(dk)

    def _add_direct_quad(idx_arr: np.ndarray, swap_last_two: bool) -> None:
        s = starts[idx_arr]
        m = np.empty((idx_arr.size, 5), dtype=np.uint32)
        m[:, 0] = 4
        m[:, 1] = conn_arr[s]
        m[:, 2] = conn_arr[s + 1]
        m[:, 3] = conn_arr[s + (3 if swap_last_two else 2)]
        m[:, 4] = conn_arr[s + (2 if swap_last_two else 3)]
        direct_poly_chunks.append(m.ravel())
        direct_src_chunks.append(idx_arr.astype(np.uint32))
        direct_key_rows.append(m[:, 1:].copy())

    idx5 = np.flatnonzero((base_types == 5) & (lengths >= 3))
    if idx5.size > 0:
        _add_direct_tri(idx5)

    idx6 = np.flatnonzero((base_types == 6) & (lengths >= 3))
    if idx6.size > 0:
        s_polys: list[int] = []
        s_src: list[int] = []
        s_keys: list[list[int]] = []
        for ci in idx6:
            st = int(starts[ci])
            ln = int(lengths[ci])
            for k in range(ln - 2):
                a = int(conn_arr[st + k])
                b = int(conn_arr[st + (k + 1 if k % 2 == 0 else k + 2)])
                c = int(conn_arr[st + (k + 2 if k % 2 == 0 else k + 1)])
                s_polys.extend((3, a, b, c))
                s_src.append(int(ci))
                s_keys.append([a, b, c, int(_FACE_SENTINEL)])
        if s_polys:
            direct_poly_chunks.append(np.asarray(s_polys, dtype=np.uint32))
            direct_src_chunks.append(np.asarray(s_src, dtype=np.uint32))
            direct_key_rows.append(np.asarray(s_keys, dtype=np.uint32))

    idx8 = np.flatnonzero((base_types == 8) & (lengths >= 4))
    if idx8.size > 0:
        _add_direct_quad(idx8, swap_last_two=True)

    idx9 = np.flatnonzero((base_types == 9) & (lengths >= 4))
    if idx9.size > 0:
        _add_direct_quad(idx9, swap_last_two=False)

    idx7 = np.flatnonzero((base_types == 7) & (lengths >= 3))
    if idx7.size > 0:
        l7 = lengths[idx7]
        if np.all(l7 == 3):
            _add_direct_tri(idx7)
        elif np.all(l7 == 4):
            _add_direct_quad(idx7, swap_last_two=False)
        else:
            p_buf: list[int] = []
            s_buf: list[int] = []
            dk_mat = np.full((idx7.size, 4), _FACE_SENTINEL, dtype=np.uint32)
            for row_i, ci in enumerate(idx7):
                st = int(starts[ci])
                en = int(offsets_arr[ci])
                seg = conn_arr[st:en]
                p_buf.append(en - st)
                p_buf.extend(seg.tolist())
                s_buf.append(int(ci))
                if len(seg) <= 4:
                    dk_mat[row_i, : len(seg)] = seg
            direct_poly_chunks.append(np.asarray(p_buf, dtype=np.uint32))
            direct_src_chunks.append(np.asarray(s_buf, dtype=np.uint32))
            direct_key_rows.append(dk_mat)

    # 3. 3D volume cells (types 10..14): extract candidate faces, cancel interior faces, and dedup vs direct 2D
    face_blocks: list[np.ndarray] = []
    face_src_blocks: list[np.ndarray] = []
    num_volume = 0

    for bt, (min_len, mat) in _VOLUME_FACE_MATS.items():
        mask = base_types == bt
        cnt = int(np.count_nonzero(mask))
        if cnt == 0:
            continue
        num_volume += cnt
        idx_bt = np.flatnonzero(mask & (lengths >= min_len))
        if idx_bt.size == 0:
            continue

        s_bt = starts[idx_bt]
        nodes_mat = conn_arr[s_bt[:, None] + np.arange(min_len, dtype=np.int64)[None, :]]
        padded = np.empty((nodes_mat.shape[0], min_len + 1), dtype=np.uint32)
        padded[:, :min_len] = nodes_mat
        padded[:, min_len] = _FACE_SENTINEL

        mat_idx = np.where(mat < 0, min_len, mat)
        n_faces_per_cell = mat.shape[0]
        faces_bt = padded[:, mat_idx].reshape(-1, 4)
        src_bt = np.repeat(idx_bt.astype(np.uint32), n_faces_per_cell)
        face_blocks.append(faces_bt)
        face_src_blocks.append(src_bt)

    vol_polys_chunks: list[np.ndarray] = []
    vol_src_chunks: list[np.ndarray] = []
    n_direct_total = sum(r.shape[0] for r in direct_key_rows)
    direct_partners = np.full((n_direct_total,), -1, dtype=np.int64)

    if face_blocks:
        all_faces = np.vstack(face_blocks) if len(face_blocks) > 1 else face_blocks[0]
        all_src = np.concatenate(face_src_blocks) if len(face_src_blocks) > 1 else face_src_blocks[0]
        sfaces = np.sort(all_faces, axis=1)
        s64 = sfaces.astype(np.uint64)
        h = (
            (s64[:, 0] * np.uint64(0x9E3779B97F4A7C15))
            ^ (s64[:, 1] * np.uint64(0xBF58476D1CE4E5B9))
            ^ (s64[:, 2] * np.uint64(0x94D049BB133111EB))
            ^ (s64[:, 3] * np.uint64(0xD6E8FEB86659FD93))
        )
        oh = np.argsort(h, kind="quicksort")
        hs = h[oh]
        same_h = hs[1:] == hs[:-1]
        has_hash_collision = bool(
            hs.size > 1 and np.any(same_h & np.any(sfaces[oh[:-1]] != sfaces[oh[1:]], axis=1))
        )
        if has_hash_collision:
            v = np.ascontiguousarray(sfaces).view(_FACE_KEY_DTYPE).ravel()
            _, uniq_idx, counts = np.unique(v, return_index=True, return_counts=True)
            keep_idx = uniq_idx[counts == 1]
        else:
            neq = ~same_h
            is_first = np.empty(hs.size, dtype=bool)
            is_first[0] = True
            if hs.size > 1:
                is_first[1:] = neq
            is_last = np.empty(hs.size, dtype=bool)
            is_last[-1] = True
            if hs.size > 1:
                is_last[:-1] = neq
            keep_idx = oh[is_first & is_last]

        if keep_idx.size > 0:
            surv_faces = all_faces[keep_idx]
            surv_src = all_src[keep_idx]
            if direct_key_rows:
                keep_surv_mask, direct_partners = _dedup_vol_against_direct(
                    direct_key_rows, surv_faces, surv_src
                )
                surv_faces = surv_faces[keep_surv_mask]
                surv_src = surv_src[keep_surv_mask]

            if surv_faces.shape[0] > 0:
                is_tri = surv_faces[:, 3] == _FACE_SENTINEL
                if np.all(is_tri):
                    out_t = np.empty((surv_faces.shape[0], 4), dtype=np.uint32)
                    out_t[:, 0] = 3
                    out_t[:, 1:] = surv_faces[:, :3]
                    vol_polys_chunks.append(out_t.ravel())
                    vol_src_chunks.append(surv_src)
                elif not np.any(is_tri):
                    out_q = np.empty((surv_faces.shape[0], 5), dtype=np.uint32)
                    out_q[:, 0] = 4
                    out_q[:, 1:] = surv_faces
                    vol_polys_chunks.append(out_q.ravel())
                    vol_src_chunks.append(surv_src)
                else:
                    tri_f = surv_faces[is_tri]
                    quad_f = surv_faces[~is_tri]
                    out_t = np.empty((tri_f.shape[0], 4), dtype=np.uint32)
                    out_t[:, 0] = 3
                    out_t[:, 1:] = tri_f[:, :3]
                    out_q = np.empty((quad_f.shape[0], 5), dtype=np.uint32)
                    out_q[:, 0] = 4
                    out_q[:, 1:] = quad_f
                    vol_polys_chunks.extend([out_t.ravel(), out_q.ravel()])
                    vol_src_chunks.extend([surv_src[is_tri], surv_src[~is_tri]])

    all_poly_chunks = direct_poly_chunks + vol_polys_chunks
    all_src_chunks = direct_src_chunks + vol_src_chunks
    if all_poly_chunks:
        polys_out = np.concatenate(all_poly_chunks) if len(all_poly_chunks) > 1 else all_poly_chunks[0]
        surf_map_out = np.concatenate(all_src_chunks) if len(all_src_chunks) > 1 else all_src_chunks[0]
        num_surf = int(surf_map_out.size)
        n_vol_out = num_surf - direct_partners.size
        vol_partner_out = (
            np.concatenate((direct_partners, np.full((n_vol_out,), -1, dtype=np.int64)))
            if n_vol_out > 0
            else direct_partners
        )
    else:
        polys_out = np.zeros((0,), dtype=np.uint32)
        surf_map_out = np.zeros((0,), dtype=np.uint32)
        num_surf = 0
        vol_partner_out = np.zeros((0,), dtype=np.int64)

    if poly_faces is not None and poly_face_offsets is not None and poly_faces.size > 0 and poly_face_offsets.size > 0:
        p_face_map, n_polyhedra = _extract_polyhedron_outer_faces(types, poly_faces, poly_face_offsets)
        if n_polyhedra > 0:
            num_volume += n_polyhedra
            # Cross-deduplicate standard 2D direct faces & 3D volume faces against polyhedron faces
            n_direct_std = int(direct_partners.size)
            if num_surf > 0 and p_face_map:
                keep_std = np.ones((num_surf,), dtype=bool)
                p_list = polys_out.tolist()
                sp = 0
                for si in range(num_surf):
                    nv = int(p_list[sp])
                    key = tuple(sorted(int(p_list[sp + 1 + k]) for k in range(nv)))
                    match = p_face_map.get(key)
                    if match is not None:
                        p_face_map[key] = None
                        if si < n_direct_std:
                            vol_partner_out[si] = match[1]
                        else:
                            keep_std[si] = False
                    sp += 1 + nv
                if not bool(keep_std.all()):
                    kept_polys: list[int] = []
                    sp = 0
                    for si in range(num_surf):
                        nv = int(p_list[sp])
                        if keep_std[si]:
                            kept_polys.extend(p_list[sp : sp + 1 + nv])
                        sp += 1 + nv
                    polys_out = np.asarray(kept_polys, dtype=np.uint32)
                    surf_map_out = surf_map_out[keep_std]
                    vol_partner_out = vol_partner_out[keep_std]
                    num_surf = int(surf_map_out.size)

            poly_buf: list[int] = []
            src_buf: list[int] = []
            edge_set: set[tuple[int, int]] = set()
            edge_buf: list[int] = []
            for val in p_face_map.values():
                if val is None:
                    continue
                verts, src_ci = val
                nv = len(verts)
                poly_buf.append(nv)
                poly_buf.extend(verts)
                src_buf.append(src_ci)
                for k in range(nv):
                    u = verts[k]
                    v = verts[(k + 1) % nv]
                    ek = (u, v) if u < v else (v, u)
                    if ek not in edge_set:
                        edge_set.add(ek)
                        edge_buf.extend((2, ek[0], ek[1]))
            if src_buf:
                p_polys = np.asarray(poly_buf, dtype=np.uint32)
                p_src = np.asarray(src_buf, dtype=np.uint32)
                polys_out = np.concatenate((polys_out, p_polys)) if polys_out.size > 0 else p_polys
                surf_map_out = np.concatenate((surf_map_out, p_src)) if surf_map_out.size > 0 else p_src
                vol_partner_out = np.concatenate((vol_partner_out, np.full((p_src.size,), -1, dtype=np.int64)))
                num_surf = int(surf_map_out.size)
            if edge_buf:
                p_edges = np.asarray(edge_buf, dtype=np.uint32)
                lines_out = np.concatenate((lines_out, p_edges)) if lines_out.size > 0 else p_edges

    return polys_out, lines_out, surf_map_out, summary, num_volume, num_surf, vol_partner_out


_QUAD_TET10_FACES: tuple[tuple[int, int, int, int, int, int], ...] = (
    (0, 2, 1, 6, 5, 4),
    (0, 1, 3, 4, 8, 7),
    (1, 2, 3, 5, 9, 8),
    (2, 0, 3, 6, 7, 9),
)

_QUAD_HEX20_FACES: tuple[tuple[int, int, int, int, int, int, int, int], ...] = (
    (0, 3, 2, 1, 11, 10, 9, 8),
    (4, 5, 6, 7, 12, 13, 14, 15),
    (0, 1, 5, 4, 8, 17, 12, 16),
    (1, 2, 6, 5, 9, 18, 13, 17),
    (2, 3, 7, 6, 10, 19, 14, 18),
    (3, 0, 4, 7, 11, 16, 15, 19),
)

_QUAD_WEDGE15_TRI_FACES: tuple[tuple[int, int, int, int, int, int], ...] = (
    (0, 1, 2, 6, 7, 8),
    (3, 5, 4, 11, 10, 9),
)

_QUAD_WEDGE15_QUAD_FACES: tuple[tuple[int, int, int, int, int, int, int, int], ...] = (
    (0, 3, 4, 1, 12, 9, 13, 6),
    (1, 4, 5, 2, 13, 10, 14, 7),
    (2, 5, 3, 0, 14, 11, 12, 8),
)

_QUAD_PYR13_QUAD_FACES: tuple[tuple[int, int, int, int, int, int, int, int], ...] = (
    (0, 3, 2, 1, 8, 7, 6, 5),
)

_QUAD_PYR13_TRI_FACES: tuple[tuple[int, int, int, int, int, int], ...] = (
    (0, 1, 4, 5, 10, 9),
    (1, 2, 4, 6, 11, 10),
    (2, 3, 4, 7, 12, 11),
    (3, 0, 4, 8, 9, 12),
)

_QUAD_HEX27_FACES: tuple[tuple[int, int, int, int, int, int, int, int, int], ...] = (
    (0, 3, 2, 1, 11, 10, 9, 8, 24),
    (4, 5, 6, 7, 12, 13, 14, 15, 25),
    (0, 1, 5, 4, 8, 17, 12, 16, 22),
    (1, 2, 6, 5, 9, 18, 13, 17, 21),
    (2, 3, 7, 6, 10, 19, 14, 18, 23),
    (3, 0, 4, 7, 11, 16, 15, 19, 20),
)


def subdivide_quadratic_surface_flat(
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray,
    polys: np.ndarray,
    surf_map: np.ndarray,
    vol_partner: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    """Subdivide exterior 2nd-order curved faces (TRIA6/QUAD8/QUAD9/TET10/HEX20/WEDGE15/PYR13/HEX27) using existing mid-edge/face nodes."""
    if types.size == 0 or surf_map.size == 0:
        return polys, surf_map, vol_partner, int(surf_map.size)
    if not np.any(np.isin(types, (22, 23, 24, 25, 26, 27, 28, 29))):
        return polys, surf_map, vol_partner, int(surf_map.size)

    out_polys: list[int] = []
    out_map: list[int] = []
    out_partner: list[int] = []
    n_cells = int(types.size)
    n_surf = int(surf_map.size)
    p = 0
    s_idx = 0

    def emit_tri(a: int, b: int, c: int, src: int, part: int) -> None:
        out_polys.extend((3, a, b, c))
        out_map.append(src)
        out_partner.append(part)

    def emit_quad(a: int, b: int, c: int, d: int, src: int, part: int) -> None:
        out_polys.extend((4, a, b, c, d))
        out_map.append(src)
        out_partner.append(part)

    def emit_tria6(n0: int, n1: int, n2: int, m01: int, m12: int, m20: int, src: int, part: int) -> None:
        emit_tri(n0, m01, m20, src, part)
        emit_tri(m01, n1, m12, src, part)
        emit_tri(m20, m12, n2, src, part)
        emit_tri(m01, m12, m20, src, part)

    def emit_quad8(
        n0: int, n1: int, n2: int, n3: int, m01: int, m12: int, m23: int, m30: int, src: int, part: int
    ) -> None:
        emit_tri(n0, m01, m30, src, part)
        emit_tri(m01, n1, m12, src, part)
        emit_tri(m12, n2, m23, src, part)
        emit_tri(m23, n3, m30, src, part)
        emit_quad(m01, m12, m23, m30, src, part)

    while p < polys.size and s_idx < n_surf:
        k = int(polys[p])
        src = int(surf_map[s_idx])
        part = int(vol_partner[s_idx]) if s_idx < vol_partner.size else -1
        raw_t = int(types[src]) if 0 <= src < n_cells else 0
        c_start = int(offsets[src - 1]) if src > 0 else 0
        c_end = int(offsets[src]) if 0 <= src < n_cells else c_start
        c_len = c_end - c_start
        done = False

        if raw_t == 22 and k == 3 and c_len >= 6:
            emit_tria6(
                int(conn[c_start]), int(conn[c_start + 1]), int(conn[c_start + 2]),
                int(conn[c_start + 3]), int(conn[c_start + 4]), int(conn[c_start + 5]),
                src, part,
            )
            done = True
        elif raw_t == 28 and k == 4 and c_len >= 9:
            n0, n1, n2, n3 = (int(conn[c_start + j]) for j in range(4))
            m01, m12, m23, m30 = (int(conn[c_start + 4 + j]) for j in range(4))
            ctr = int(conn[c_start + 8])
            emit_quad(n0, m01, ctr, m30, src, part)
            emit_quad(m01, n1, m12, ctr, src, part)
            emit_quad(ctr, m12, n2, m23, src, part)
            emit_quad(m30, ctr, m23, n3, src, part)
            done = True
        elif raw_t == 23 and k == 4 and c_len >= 8:
            emit_quad8(
                int(conn[c_start]), int(conn[c_start + 1]), int(conn[c_start + 2]), int(conn[c_start + 3]),
                int(conn[c_start + 4]), int(conn[c_start + 5]), int(conn[c_start + 6]), int(conn[c_start + 7]),
                src, part,
            )
            done = True
        elif raw_t == 24 and k == 3 and c_len >= 10:
            f0, f1, f2 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3])
            for tpl in _QUAD_TET10_FACES:
                a, b, c = int(conn[c_start + tpl[0]]), int(conn[c_start + tpl[1]]), int(conn[c_start + tpl[2]])
                if a == f0 and b == f1 and c == f2:
                    emit_tria6(
                        a, b, c,
                        int(conn[c_start + tpl[3]]), int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                        src, part,
                    )
                    done = True
                    break
        elif raw_t == 25 and k == 4 and c_len >= 20:
            f0, f1, f2, f3 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3]), int(polys[p + 4])
            for tpl in _QUAD_HEX20_FACES:
                a, b, c, d = (int(conn[c_start + tpl[j]]) for j in range(4))
                if a == f0 and b == f1 and c == f2 and d == f3:
                    emit_quad8(
                        a, b, c, d,
                        int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                        int(conn[c_start + tpl[6]]), int(conn[c_start + tpl[7]]),
                        src, part,
                    )
                    done = True
                    break
        elif raw_t == 26 and c_len >= 15:
            if k == 3:
                f0, f1, f2 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3])
                for tpl in _QUAD_WEDGE15_TRI_FACES:
                    a, b, c = int(conn[c_start + tpl[0]]), int(conn[c_start + tpl[1]]), int(conn[c_start + tpl[2]])
                    if a == f0 and b == f1 and c == f2:
                        emit_tria6(
                            a, b, c,
                            int(conn[c_start + tpl[3]]), int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                            src, part,
                        )
                        done = True
                        break
            elif k == 4:
                f0, f1, f2, f3 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3]), int(polys[p + 4])
                for tpl in _QUAD_WEDGE15_QUAD_FACES:
                    a, b, c, d = (int(conn[c_start + tpl[j]]) for j in range(4))
                    if a == f0 and b == f1 and c == f2 and d == f3:
                        emit_quad8(
                            a, b, c, d,
                            int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                            int(conn[c_start + tpl[6]]), int(conn[c_start + tpl[7]]),
                            src, part,
                        )
                        done = True
                        break
        elif raw_t == 27 and c_len >= 13:
            if k == 4:
                f0, f1, f2, f3 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3]), int(polys[p + 4])
                for tpl in _QUAD_PYR13_QUAD_FACES:
                    a, b, c, d = (int(conn[c_start + tpl[j]]) for j in range(4))
                    if a == f0 and b == f1 and c == f2 and d == f3:
                        emit_quad8(
                            a, b, c, d,
                            int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                            int(conn[c_start + tpl[6]]), int(conn[c_start + tpl[7]]),
                            src, part,
                        )
                        done = True
                        break
            elif k == 3:
                f0, f1, f2 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3])
                for tpl in _QUAD_PYR13_TRI_FACES:
                    a, b, c = int(conn[c_start + tpl[0]]), int(conn[c_start + tpl[1]]), int(conn[c_start + tpl[2]])
                    if a == f0 and b == f1 and c == f2:
                        emit_tria6(
                            a, b, c,
                            int(conn[c_start + tpl[3]]), int(conn[c_start + tpl[4]]), int(conn[c_start + tpl[5]]),
                            src, part,
                        )
                        done = True
                        break
        elif raw_t == 29 and k == 4 and c_len >= 27:
            f0, f1, f2, f3 = int(polys[p + 1]), int(polys[p + 2]), int(polys[p + 3]), int(polys[p + 4])
            for tpl in _QUAD_HEX27_FACES:
                a, b, c, d = (int(conn[c_start + tpl[j]]) for j in range(4))
                if a == f0 and b == f1 and c == f2 and d == f3:
                    m01, m12, m23, m30 = (int(conn[c_start + tpl[4 + j]]) for j in range(4))
                    ctr = int(conn[c_start + tpl[8]])
                    emit_quad(a, m01, ctr, m30, src, part)
                    emit_quad(m01, b, m12, ctr, src, part)
                    emit_quad(ctr, m12, c, m23, src, part)
                    emit_quad(m30, ctr, m23, d, src, part)
                    done = True
                    break

        if not done:
            out_polys.append(k)
            for j in range(1, k + 1):
                out_polys.append(int(polys[p + j]))
            out_map.append(src)
            out_partner.append(part)
        p += 1 + k
        s_idx += 1

    return (
        np.asarray(out_polys, dtype=np.uint32),
        np.asarray(out_map, dtype=np.uint32),
        np.asarray(out_partner, dtype=np.int64),
        len(out_map),
    )


def extract_surface_and_wireframe_flat(
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray,
    poly_faces: np.ndarray | None = None,
    poly_face_offsets: np.ndarray | None = None,
    subdivide_quadratic: bool | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int]:
    """Vectorized extraction of boundary polygons, wireframe lines, and cell maps from flat VTK arrays."""
    import os

    polys, lines, surf_map, summary, num_vol, num_surf, vol_partner = _extract_surface_core(
        conn, offsets, types, poly_faces=poly_faces, poly_face_offsets=poly_face_offsets
    )
    do_subdiv = (
        subdivide_quadratic
        if subdivide_quadratic is not None
        else (os.environ.get("FEM_SUBDIVIDE_QUADRATIC", "").strip() == "1")
    )
    if do_subdiv:
        polys, surf_map, _, num_surf = subdivide_quadratic_surface_flat(
            conn, offsets, types, polys, surf_map, vol_partner
        )
    return polys, lines, surf_map, summary, num_vol, num_surf


def _prepare_flat_cell_arrays(
    cells: list[tuple[int, np.ndarray]] | Iterable[tuple[int, list[int]]],
) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    seq = cells if isinstance(cells, (list, tuple)) else list(cells)
    if not seq:
        return None
    types_arr = np.fromiter((int(c[0]) for c in seq), dtype=np.int32, count=len(seq))
    lengths_arr = np.fromiter((len(c[1]) for c in seq), dtype=np.int64, count=len(seq))
    offsets_arr = np.cumsum(lengths_arr, dtype=np.int64)
    if lengths_arr.min() == lengths_arr.max() and len(seq) > 16:
        first = seq[0][1]
        if isinstance(first, np.ndarray):
            conn_arr = np.concatenate([c[1] for c in seq]).astype(np.uint32, copy=False)
        else:
            conn_arr = np.asarray([c[1] for c in seq], dtype=np.uint32).ravel()
    else:
        conn_arr = (
            np.concatenate([np.asarray(c[1], dtype=np.uint32) for c in seq])
            if offsets_arr[-1] > 0
            else np.zeros((0,), dtype=np.uint32)
        )
    return conn_arr, offsets_arr, types_arr


def extract_surface_and_wireframe(
    cells: list[tuple[int, np.ndarray]] | Iterable[tuple[int, list[int]]],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int]:
    """Extract outer boundary polygons, wireframe lines, and surface-to-volume cell indices."""
    prepared = _prepare_flat_cell_arrays(cells)
    if prepared is None:
        empty_u32 = np.zeros((0,), dtype=np.uint32)
        return empty_u32, empty_u32, empty_u32, {}, 0, 0
    return extract_surface_and_wireframe_flat(*prepared)


def extract_surface_and_wireframe_with_partners(
    cells: list[tuple[int, np.ndarray]] | Iterable[tuple[int, list[int]]],
    poly_faces: np.ndarray | None = None,
    poly_face_offsets: np.ndarray | None = None,
    subdivide_quadratic: bool | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int, np.ndarray]:
    """Extract surface/wireframe plus coincident 3D volume cell partners for 2D boundary faces."""
    import os

    prepared = _prepare_flat_cell_arrays(cells)
    if prepared is None:
        empty_u32 = np.zeros((0,), dtype=np.uint32)
        return empty_u32, empty_u32, empty_u32, {}, 0, 0, np.zeros((0,), dtype=np.int64)
    polys, lines, surf_map, summary, num_vol, num_surf, vol_partner = _extract_surface_core(
        *prepared, poly_faces=poly_faces, poly_face_offsets=poly_face_offsets
    )
    do_subdiv = (
        subdivide_quadratic
        if subdivide_quadratic is not None
        else (os.environ.get("FEM_SUBDIVIDE_QUADRATIC", "").strip() == "1")
    )
    if do_subdiv:
        polys, surf_map, vol_partner, num_surf = subdivide_quadratic_surface_flat(
            *prepared, polys, surf_map, vol_partner
        )
    return polys, lines, surf_map, summary, num_vol, num_surf, vol_partner


def _cell_to_tetrahedra(ctype: int, nodes: list[int]) -> list[tuple[int, int, int, int]]:
    """Decompose a linear or quadratic 3D volume cell into 4-node tetrahedra."""
    base = _QUADRATIC_TO_LINEAR_TYPE.get(ctype, ctype)
    if base == 10 and len(nodes) >= 4:
        return [(nodes[0], nodes[1], nodes[2], nodes[3])]
    if base == 11 and len(nodes) >= 8:
        h = [nodes[0], nodes[1], nodes[3], nodes[2], nodes[4], nodes[5], nodes[7], nodes[6]]
        return _cell_to_tetrahedra(12, h)
    if base == 12 and len(nodes) >= 8:
        n0, n1, n2, n3, n4, n5, n6, n7 = nodes[:8]
        return [
            (n0, n1, n3, n4),
            (n1, n2, n3, n6),
            (n1, n4, n5, n6),
            (n3, n4, n6, n7),
            (n1, n3, n4, n6),
        ]
    if base == 13 and len(nodes) >= 6:
        n0, n1, n2, n3, n4, n5 = nodes[:6]
        return [
            (n0, n1, n2, n3),
            (n1, n2, n3, n5),
            (n1, n3, n4, n5),
        ]
    if base == 14 and len(nodes) >= 5:
        n0, n1, n2, n3, n4 = nodes[:5]
        return [
            (n0, n1, n2, n4),
            (n0, n2, n3, n4),
        ]
    return []


def slice_volumetric_dataset(
    dataset: FemDataset,
    origin: tuple[float, float, float],
    normal: tuple[float, float, float],
    timestep_index: int = 0,
) -> FemDataset:
    """Perform a ParaView-style solid cross-section slice on a volumetric FemDataset."""
    if not dataset.timesteps:
        raise ValueError("Dataset contains no timesteps")
    if timestep_index < 0 or timestep_index >= len(dataset.timesteps):
        raise IndexError(f"timestep_index {timestep_index} out of range")

    ts = dataset.timesteps[timestep_index]
    n_vec = np.asarray(normal, dtype=np.float64)
    n_norm = float(np.linalg.norm(n_vec))
    if n_norm == 0.0:
        raise ValueError("Slice normal must be non-zero")
    n_vec /= n_norm
    orig = np.asarray(origin, dtype=np.float64)

    has_vol = (
        ts.volume_points is not None
        and ts.volume_connectivity is not None
        and ts.volume_cell_types is not None
        and len(ts.volume_cell_types) > 0
    )
    if not has_vol:
        cut_pts, cut_lines = slice_surface_or_volume_plane(ts.points, ts.polys, origin, normal)
        sliced_ts = FemTimeStep(
            step_index=0,
            time_value=ts.time_value,
            label=f"Slice ({ts.label})",
            points=cut_pts,
            polys=np.zeros((0,), dtype=np.uint32),
            lines=cut_lines,
            fields={},
            num_volume_cells=0,
            num_surface_cells=0,
            cell_types_summary={"VTK_LINE": len(cut_lines) // 3},
        )
        return FemDataset(
            source_path=dataset.source_path,
            format_name=dataset.format_name,
            solver_hint=dataset.solver_hint,
            warnings=["Dataset has surface geometry only; emitted surface contour lines."],
            timesteps=[sliced_ts],
        )

    vol_pts = np.asarray(ts.volume_points, dtype=np.float64)
    vol_conn = np.asarray(ts.volume_connectivity, dtype=np.int64)
    vol_types = np.asarray(ts.volume_cell_types, dtype=np.int32)
    vol_offsets = ts.volume_offsets
    slice_warnings = list(dataset.warnings)
    if len(vol_types) > 2_000_000:
        slice_warnings.append(
            f"Volumetric slicing {len(vol_types):,} cells on CPU; very large models (>5M cells) may require significant RAM."
        )

    dists = (vol_pts - orig) @ n_vec
    eps = 1e-12

    cells_nodes: list[tuple[int, int, list[int]]] = []
    if vol_offsets is not None:
        offsets_arr = np.asarray(vol_offsets, dtype=np.int64)
        n_vol_cells = int(offsets_arr.shape[0])
        if n_vol_cells > 0:
            starts = np.empty(n_vol_cells, dtype=np.int64)
            starts[0] = 0
            if n_vol_cells > 1:
                starts[1:] = offsets_arr[:-1]
            cell_lens = offsets_arr - starts
            is_contiguous = (
                offsets_arr[-1] <= vol_conn.size
                and np.all(cell_lens > 0)
            )
            if is_contiguous:
                pt_pos = (dists >= 0.0)[vol_conn].view(np.uint8).astype(np.int32)
                pos_cnt = np.add.reduceat(pt_pos, starts)
                crossing_idx = np.flatnonzero((pos_cnt > 0) & (pos_cnt < cell_lens))
                for ci in crossing_idx:
                    ci_i = int(ci)
                    st = int(starts[ci_i])
                    en = int(offsets_arr[ci_i])
                    cells_nodes.append((ci_i, int(vol_types[ci_i]), vol_conn[st:en].tolist()))
            else:
                start = 0
                for idx, end in enumerate(offsets_arr):
                    end_i = int(end)
                    nodes_sub = vol_conn[start:end_i]
                    if nodes_sub.size > 0:
                        d_sub = dists[nodes_sub]
                        if np.any(d_sub >= 0.0) and np.any(d_sub < 0.0):
                            cells_nodes.append((idx, int(vol_types[idx]), nodes_sub.tolist()))
                    start = end_i
    else:
        nodes_per_type = {
            1: 1, 3: 2, 5: 3, 8: 4, 9: 4, 10: 4, 11: 8, 12: 8, 13: 6, 14: 5,
            21: 3, 22: 6, 23: 8, 24: 10, 25: 20, 26: 15, 27: 13,
            68: 2, 69: 3, 70: 4, 71: 4, 72: 8, 73: 6, 74: 5,
            75: 2, 76: 3, 77: 4, 78: 4, 79: 8, 80: 6, 81: 5,
        }
        cell_lens = np.array([nodes_per_type.get(int(ct), 4) for ct in vol_types], dtype=np.int64)
        offsets_arr = np.cumsum(cell_lens, dtype=np.int64)
        if offsets_arr.size > 0 and offsets_arr[-1] <= vol_conn.size and np.all(cell_lens > 0):
            starts = offsets_arr - cell_lens
            pt_pos = (dists >= 0.0)[vol_conn].view(np.uint8).astype(np.int32)
            pos_cnt = np.add.reduceat(pt_pos, starts)
            crossing_idx = np.flatnonzero((pos_cnt > 0) & (pos_cnt < cell_lens))
            for ci in crossing_idx:
                ci_i = int(ci)
                st = int(starts[ci_i])
                en = int(offsets_arr[ci_i])
                cells_nodes.append((ci_i, int(vol_types[ci_i]), vol_conn[st:en].tolist()))
        else:
            cur = 0
            for idx, ct in enumerate(vol_types):
                cnt = nodes_per_type.get(int(ct), 4)
                nodes_sub = vol_conn[cur : cur + cnt]
                if nodes_sub.size > 0:
                    d_sub = dists[nodes_sub]
                    if np.any(d_sub >= 0.0) and np.any(d_sub < 0.0):
                        cells_nodes.append((idx, int(ct), nodes_sub.tolist()))
                cur += cnt

    out_points: list[np.ndarray] = []
    edge_vertex_cache: dict[tuple[int, int], int] = {}
    out_polys: list[int] = []
    parent_cell_indices: list[int] = []
    interp_edges: list[tuple[int, int, float]] = []

    def get_edge_vertex(a: int, b: int) -> int:
        key = (a, b) if a < b else (b, a)
        cached = edge_vertex_cache.get(key)
        if cached is not None:
            return cached
        da = dists[a]
        db = dists[b]
        denom = da - db
        t = 0.5 if abs(denom) < eps else float(np.clip(da / denom, 0.0, 1.0))
        pt = vol_pts[a] + t * (vol_pts[b] - vol_pts[a])
        idx = len(out_points)
        out_points.append(pt)
        interp_edges.append((a, b, t))
        edge_vertex_cache[key] = idx
        return idx

    for cell_idx, ct, nodes in cells_nodes:
        tets = _cell_to_tetrahedra(ct, nodes)
        for tet in tets:
            td = [dists[v] for v in tet]
            pos_v = [v for v, d in zip(tet, td) if d >= 0.0]
            neg_v = [v for v, d in zip(tet, td) if d < 0.0]
            if not pos_v or not neg_v:
                continue
            if len(pos_v) == 1 and len(neg_v) == 3:
                p = pos_v[0]
                v0 = get_edge_vertex(p, neg_v[0])
                v1 = get_edge_vertex(p, neg_v[1])
                v2 = get_edge_vertex(p, neg_v[2])
                out_polys.extend((3, v0, v1, v2))
                parent_cell_indices.append(cell_idx)
            elif len(neg_v) == 1 and len(pos_v) == 3:
                n = neg_v[0]
                v0 = get_edge_vertex(n, pos_v[0])
                v1 = get_edge_vertex(n, pos_v[1])
                v2 = get_edge_vertex(n, pos_v[2])
                out_polys.extend((3, v0, v2, v1))
                parent_cell_indices.append(cell_idx)
            elif len(pos_v) == 2 and len(neg_v) == 2:
                v0 = get_edge_vertex(pos_v[0], neg_v[0])
                v1 = get_edge_vertex(pos_v[0], neg_v[1])
                v2 = get_edge_vertex(pos_v[1], neg_v[1])
                v3 = get_edge_vertex(pos_v[1], neg_v[0])
                out_polys.extend((4, v0, v1, v2, v3))
                parent_cell_indices.append(cell_idx)

    pts_arr = (
        np.asarray(out_points, dtype=np.float32)
        if out_points
        else np.zeros((0, 3), dtype=np.float32)
    )
    polys_arr = np.asarray(out_polys, dtype=np.uint32)
    parent_arr = np.asarray(parent_cell_indices, dtype=np.int64)

    raw_vol_fields: dict[str, np.ndarray] = ts.raw_volume_cell_fields
    out_fields: dict[str, FemField] = {}

    if len(out_points) > 0:
        idx_a = np.array([e[0] for e in interp_edges], dtype=np.int64)
        idx_b = np.array([e[1] for e in interp_edges], dtype=np.int64)
        t_arr = np.array([e[2] for e in interp_edges], dtype=np.float32)

        for fname, fld in ts.fields.items():
            if fld.association == "point" and fld.num_tuples == vol_pts.shape[0]:
                arr = fld.data.astype(np.float32)
                if arr.ndim == 1:
                    interp = arr[idx_a] + t_arr * (arr[idx_b] - arr[idx_a])
                else:
                    interp = arr[idx_a] + t_arr[:, None] * (arr[idx_b] - arr[idx_a])
                out_fields[fname] = FemField(
                    name=fname,
                    association="point",
                    data=interp,
                    component_names=fld.component_names,
                    unit=fld.unit,
                    provenance=fld.provenance,
                    source_name=fld.source_name,
                )
            elif fname in raw_vol_fields and len(parent_arr) > 0:
                src = raw_vol_fields[fname]
                if len(src) == len(vol_types):
                    out_fields[fname] = FemField(
                        name=fname,
                        association=fld.association,
                        data=src[parent_arr],
                        component_names=fld.component_names,
                        unit=fld.unit,
                        provenance=fld.provenance,
                        source_name=fld.source_name,
                    )

    sliced_ts = FemTimeStep(
        step_index=0,
        time_value=ts.time_value,
        label=f"Slice ({ts.label})",
        points=pts_arr,
        polys=polys_arr,
        lines=np.zeros((0,), dtype=np.uint32),
        fields=out_fields,
        num_volume_cells=0,
        num_surface_cells=len(parent_cell_indices),
        cell_types_summary={"SLICE_POLYGON": len(parent_cell_indices)},
    )
    return FemDataset(
        source_path=dataset.source_path,
        format_name=dataset.format_name,
        solver_hint=dataset.solver_hint,
        groups=dataset.groups,
        warnings=list(dict.fromkeys(slice_warnings)),
        timesteps=[sliced_ts],
    )


def slice_surface_or_volume_plane(
    points: np.ndarray,
    polys: np.ndarray,
    origin: tuple[float, float, float],
    normal: tuple[float, float, float],
) -> tuple[np.ndarray, np.ndarray]:
    """Planar intersection returning cut line segments on a polydata surface."""
    n_vec = np.asarray(normal, dtype=np.float64)
    n_norm = np.linalg.norm(n_vec)
    if n_norm == 0:
        raise ValueError("Slice normal must be non-zero")
    n_vec /= n_norm
    orig = np.asarray(origin, dtype=np.float64)

    pts = np.asarray(points, dtype=np.float64)
    dists = (pts - orig) @ n_vec

    out_pts: list[np.ndarray] = []
    out_lines: list[int] = []
    idx = 0
    arr = np.asarray(polys, dtype=np.int64)
    while idx < len(arr):
        n = int(arr[idx])
        poly = arr[idx + 1 : idx + 1 + n]
        idx += 1 + n
        if n < 3:
            continue
        intersections: list[np.ndarray] = []
        for k in range(n):
            a = poly[k]
            b = poly[(k + 1) % n]
            da, db = dists[a], dists[b]
            if (da < 0 <= db) or (db < 0 <= da) or (da == 0 and db != 0):
                denom = da - db
                t = 0.0 if abs(denom) < 1e-15 else da / denom
                t = float(np.clip(t, 0.0, 1.0))
                intersections.append(pts[a] + t * (pts[b] - pts[a]))
        if len(intersections) >= 2:
            p0 = len(out_pts)
            out_pts.append(intersections[0])
            out_pts.append(intersections[1])
            out_lines.extend((2, p0, p0 + 1))

    if not out_pts:
        return np.zeros((0, 3), dtype=np.float32), np.zeros((0,), dtype=np.uint32)
    return np.asarray(out_pts, dtype=np.float32), np.asarray(out_lines, dtype=np.uint32)


_LINE_VTK_TYPES = frozenset((3, 4, 21, 35, 60, 68, 75))


def extract_cell_group_extras(
    all_cells: list[tuple[int, np.ndarray]],
    surf_to_cell: np.ndarray,
    surf_vol_partners: np.ndarray | None,
    matched_cell_indices: set[int] | np.ndarray,
) -> dict[str, Any]:
    """Compute exact surface cell indices, 1D line segments, and fallback node indices for an element group."""
    if isinstance(matched_cell_indices, np.ndarray):
        matched_arr = np.asarray(matched_cell_indices, dtype=np.int64).ravel()
        matched_set = set(int(x) for x in matched_arr.tolist())
    else:
        matched_set = set(int(x) for x in matched_cell_indices)
        matched_arr = np.fromiter(matched_set, dtype=np.int64, count=len(matched_set))

    if len(matched_set) == 0:
        return {"kind": "element", "surfaceCellIndices": [], "count": 0}

    surf_indices: list[int] = []
    if len(surf_to_cell) > 0:
        in_direct = np.isin(surf_to_cell, matched_arr)
        if surf_vol_partners is not None and len(surf_vol_partners) == len(surf_to_cell):
            safe_p = np.where(surf_vol_partners >= 0, surf_vol_partners, -1)
            in_partner = (safe_p >= 0) & np.isin(safe_p, matched_arr)
            mask = in_direct | in_partner
        else:
            mask = in_direct
        surf_indices = np.flatnonzero(mask).astype(int).tolist()

    line_segs: list[int] = []
    node_set: set[int] = set()
    has_1d = False
    only_0d = True
    for ci in matched_arr.tolist():
        if ci < 0 or ci >= len(all_cells):
            continue
        vtype, nodes = all_cells[ci]
        if vtype not in (1, 2):
            only_0d = False
        if vtype in _LINE_VTK_TYPES and len(nodes) >= 2:
            has_1d = True
            line_segs.extend((2, int(nodes[0]), int(nodes[1])))
            node_set.update(int(v) for v in nodes[:2])
        elif not surf_indices:
            node_set.update(int(v) for v in nodes.tolist() if int(v) >= 0)

    if only_0d and not surf_indices and node_set:
        return {
            "kind": "node",
            "nodeIndices": sorted(node_set),
            "count": len(node_set),
        }
    if has_1d and not surf_indices:
        return {
            "kind": "line",
            "lineSegments": line_segs,
            "nodeIndices": sorted(node_set),
            "count": len(line_segs) // 3,
        }
    out: dict[str, Any] = {
        "kind": "element",
        "surfaceCellIndices": surf_indices,
        "count": len(surf_indices) if surf_indices else len(matched_set),
    }
    if not surf_indices and node_set:
        out["nodeIndices"] = sorted(node_set)
    return out

