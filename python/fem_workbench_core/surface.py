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


def extract_surface_and_wireframe(
    cells: list[tuple[int, np.ndarray]] | Iterable[tuple[int, list[int]]],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int]:
    """Extract outer boundary polygons, wireframe lines, and surface-to-volume cell indices."""
    summary: dict[str, int] = defaultdict(int)
    num_volume = 0

    direct_faces: list[tuple[tuple[int, ...], int]] = []
    face_map: dict[tuple[int, ...], tuple[tuple[int, ...], int] | None] = {}
    edge_set: set[tuple[int, int]] = set()

    for cell_idx, (raw_type, raw_nodes) in enumerate(cells):
        ctype = int(raw_type)
        name = VTK_CELL_NAMES.get(ctype, f"VTK_TYPE_{ctype}")
        summary[name] += 1

        nodes = [int(v) for v in raw_nodes]
        base_type = _QUADRATIC_TO_LINEAR_TYPE.get(ctype, ctype)

        if base_type == 3 and len(nodes) >= 2:
            a, b = nodes[0], nodes[1]
            edge_set.add((a, b) if a < b else (b, a))
            continue
        if base_type == 4 and len(nodes) >= 2:
            for k in range(len(nodes) - 1):
                a, b = nodes[k], nodes[k + 1]
                edge_set.add((a, b) if a < b else (b, a))
            continue

        if base_type in (5, 7, 8, 9):
            if base_type == 8 and len(nodes) >= 4:
                face = (nodes[0], nodes[1], nodes[3], nodes[2])
            elif base_type == 5:
                face = tuple(nodes[:3])
            elif base_type == 9:
                face = tuple(nodes[:4])
            else:
                face = tuple(nodes)
            if len(face) >= 3:
                direct_faces.append((face, cell_idx))
            continue

        if base_type in _VOLUME_CELL_FACES:
            num_volume += 1
            for local_face in _VOLUME_CELL_FACES[base_type]:
                if max(local_face) >= len(nodes):
                    continue
                face = tuple(nodes[idx] for idx in local_face)
                key = tuple(sorted(face))
                if key in face_map:
                    face_map[key] = None
                else:
                    face_map[key] = (face, cell_idx)

    emitted: list[tuple[tuple[int, ...], int]] = list(direct_faces)
    for item in face_map.values():
        if item is not None:
            emitted.append(item)

    poly_buf: list[int] = []
    surf_map: list[int] = []
    for face, src_idx in emitted:
        poly_buf.append(len(face))
        poly_buf.extend(face)
        surf_map.append(src_idx)

    line_buf: list[int] = []
    for a, b in sorted(edge_set):
        line_buf.extend((2, a, b))

    return (
        np.asarray(poly_buf, dtype=np.uint32),
        np.asarray(line_buf, dtype=np.uint32),
        np.asarray(surf_map, dtype=np.uint32),
        dict(summary),
        num_volume,
        len(emitted),
    )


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

    cells_nodes: list[tuple[int, list[int]]] = []
    if vol_offsets is not None:
        start = 0
        for idx, end in enumerate(vol_offsets):
            end_i = int(end)
            cells_nodes.append((int(vol_types[idx]), vol_conn[start:end_i].tolist()))
            start = end_i
    else:
        nodes_per_type = {
            1: 1, 3: 2, 5: 3, 8: 4, 9: 4, 10: 4, 11: 8, 12: 8, 13: 6, 14: 5,
            21: 3, 22: 6, 23: 8, 24: 10, 25: 20, 26: 15, 27: 13,
            68: 2, 69: 3, 70: 4, 71: 4, 72: 8, 73: 6, 74: 5,
            75: 2, 76: 3, 77: 4, 78: 4, 79: 8, 80: 6, 81: 5,
        }
        cur = 0
        for ct in vol_types:
            cnt = nodes_per_type.get(int(ct), 4)
            cells_nodes.append((int(ct), vol_conn[cur : cur + cnt].tolist()))
            cur += cnt

    dists = (vol_pts - orig) @ n_vec
    eps = 1e-12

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

    for cell_idx, (ct, nodes) in enumerate(cells_nodes):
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
                if len(src) == len(cells_nodes):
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
