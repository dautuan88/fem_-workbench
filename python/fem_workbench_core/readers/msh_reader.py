"""Pure-Python Gmsh .msh (v2.2 & v4.1, ASCII & binary) reader with quality & physical groups."""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any

import numpy as np

from ..quality import compute_element_qualities
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import extract_surface_and_wireframe

# Gmsh element type -> (vtk_type, num_nodes)
_GMSH_TO_VTK: dict[int, tuple[int, int]] = {
    1: (3, 2),    # 2-node line
    2: (5, 3),    # 3-node triangle
    3: (9, 4),    # 4-node quadrangle
    4: (10, 4),   # 4-node tetrahedron
    5: (12, 8),   # 8-node hexahedron
    6: (13, 6),   # 6-node prism/wedge
    7: (14, 5),   # 5-node pyramid
    8: (21, 3),   # 3-node second order line
    9: (22, 6),   # 6-node second order triangle
    10: (28, 9),  # 9-node second order quadrangle (biquadratic)
    11: (24, 10), # 10-node second order tetrahedron
    12: (29, 27), # 27-node second order hexahedron (triquadratic)
    13: (32, 18), # 18-node second order prism (biquadratic-quadratic)
    14: (27, 14), # 14-node second order pyramid
    15: (1, 1),   # 1-node point
    16: (23, 8),  # 8-node second order quadrangle
    17: (25, 20), # 20-node second order hexahedron
    18: (26, 15), # 15-node second order prism
    19: (27, 13), # 13-node second order pyramid
    20: (69, 9),   # 9-node third order incomplete triangle
    21: (69, 10),  # 10-node third order triangle
    22: (69, 12),  # 12-node fourth order incomplete triangle
    23: (69, 15),  # 15-node fourth order triangle
    24: (69, 15),  # 15-node fifth order incomplete triangle
    25: (69, 21),  # 21-node fifth order triangle
    26: (35, 4),   # 4-node third order edge (cubic line)
    27: (68, 5),   # 5-node fourth order edge
    28: (68, 6),   # 6-node fifth order edge
    29: (71, 20),  # 20-node third order tetrahedron
    30: (71, 35),  # 35-node fourth order tetrahedron
    31: (71, 56),  # 56-node fifth order tetrahedron
    36: (70, 16),  # 16-node third order quadrangle
    37: (70, 25),  # 25-node fourth order quadrangle
    38: (70, 36),  # 36-node fifth order quadrangle
    90: (73, 40),  # 40-node third order prism
    91: (73, 75),  # 75-node fourth order prism
    92: (72, 64),  # 64-node third order hexahedron
    93: (72, 125), # 125-node fourth order hexahedron
}


def _vtk_dim(vtype: int) -> int:
    if vtype in (10, 12, 13, 14, 24, 25, 26, 27, 29, 31, 32, 33, 64, 65, 66, 67, 71, 72, 73, 74, 78, 79, 80, 81):
        return 3
    if vtype in (5, 9, 22, 23, 28, 30, 34, 61, 62, 69, 70, 76, 77):
        return 2
    if vtype in (3, 4, 21, 35, 60, 68, 75):
        return 1
    return 0


def _read_line(buf: bytes, pos: int) -> tuple[str, int]:
    end = buf.find(b"\n", pos)
    if end == -1:
        end = len(buf)
    return buf[pos:end].decode("utf-8", errors="replace").strip(), end + 1


def read_gmsh_msh(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read a Gmsh .msh (v2.x or v4.x, ASCII or binary) file into FemDataset."""
    p = Path(path)
    raw = p.read_bytes()
    pos = 0
    version = 4.1
    is_binary = False

    physical_names: dict[tuple[int, int], str] = {}
    entity_to_physical: dict[tuple[int, int], list[int]] = {}
    node_id_to_idx: dict[int, int] = {}
    coords_list: list[list[float]] = []

    raw_cells: list[tuple[int, np.ndarray]] = []
    elem_phys_tags: list[int] = []
    elem_entity_tags: list[int] = []
    elem_dims: list[int] = []

    while pos < len(raw):
        line, pos = _read_line(raw, pos)
        if not line:
            continue

        if line == "$MeshFormat":
            fmt_line, pos = _read_line(raw, pos)
            parts = fmt_line.split()
            version = float(parts[0])
            is_binary = int(parts[1]) == 1
            if is_binary:
                # 4-byte endianness integer 1 followed by newline
                endian_val = struct.unpack_from("<i", raw, pos)[0]
                if endian_val != 1:
                    raise ValueError("Unsupported big-endian binary Gmsh .msh file")
                pos += 4
                if pos < len(raw) and raw[pos : pos + 1] in (b"\r", b"\n"):
                    while pos < len(raw) and raw[pos : pos + 1] in (b"\r", b"\n"):
                        pos += 1
            while pos < len(raw):
                end_tag, pos = _read_line(raw, pos)
                if end_tag == "$EndMeshFormat":
                    break

        elif line == "$PhysicalNames":
            count_line, pos = _read_line(raw, pos)
            n_phys = int(count_line)
            for _ in range(n_phys):
                pline, pos = _read_line(raw, pos)
                tokens = pline.split(None, 2)
                dim = int(tokens[0])
                tag = int(tokens[1])
                name = tokens[2].strip().strip('"')
                physical_names[(dim, tag)] = name
            _end, pos = _read_line(raw, pos)

        elif line == "$Entities" and is_binary and version >= 4.0:
            n_pts, n_curv, n_surf, n_vol = struct.unpack_from("<4Q", raw, pos)
            pos += 32
            for dim, cnt in ((0, n_pts), (1, n_curv), (2, n_surf), (3, n_vol)):
                for _ in range(cnt):
                    etag = struct.unpack_from("<i", raw, pos)[0]
                    pos += 4 + (24 if dim == 0 else 48)
                    num_phys = struct.unpack_from("<Q", raw, pos)[0]
                    pos += 8
                    phys_ids = list(struct.unpack_from(f"<{num_phys}i", raw, pos)) if num_phys else []
                    pos += 4 * num_phys
                    if dim > 0:
                        n_bound = struct.unpack_from("<Q", raw, pos)[0]
                        pos += 8 + 4 * n_bound
                    if phys_ids:
                        entity_to_physical[(dim, etag)] = phys_ids
            while pos < len(raw):
                end_tag, pos = _read_line(raw, pos)
                if end_tag == "$EndEntities":
                    break

        elif line == "$Entities":
            counts_line, pos = _read_line(raw, pos)
            n_pts, n_curv, n_surf, n_vol = [int(x) for x in counts_line.split()[:4]]
            for dim, cnt in ((0, n_pts), (1, n_curv), (2, n_surf), (3, n_vol)):
                for _ in range(cnt):
                    eline, pos = _read_line(raw, pos)
                    vals = eline.split()
                    etag = int(vals[0])
                    # Points have 3 coords (idx 1..3), higher dims have 6 bbox coords (idx 1..6)
                    idx_after_box = 4 if dim == 0 else 7
                    num_phys = int(vals[idx_after_box])
                    phys_ids = [int(vals[idx_after_box + 1 + k]) for k in range(num_phys)]
                    if phys_ids:
                        entity_to_physical[(dim, etag)] = phys_ids
            while pos < len(raw):
                end_tag, pos = _read_line(raw, pos)
                if end_tag == "$EndEntities":
                    break

        elif line == "$Nodes":
            if version < 4.0:
                n_line, pos = _read_line(raw, pos)
                n_nodes = int(n_line)
                if is_binary:
                    for _ in range(n_nodes):
                        nid = struct.unpack_from("<i", raw, pos)[0]
                        x, y, z = struct.unpack_from("<3d", raw, pos + 4)
                        pos += 28
                        node_id_to_idx[nid] = len(coords_list)
                        coords_list.append([x, y, z])
                else:
                    for _ in range(n_nodes):
                        nline, pos = _read_line(raw, pos)
                        parts = nline.split()
                        nid = int(parts[0])
                        node_id_to_idx[nid] = len(coords_list)
                        coords_list.append([float(parts[1]), float(parts[2]), float(parts[3])])
            else:
                if is_binary:
                    n_blocks, total_nodes, _min_t, _max_t = struct.unpack_from("<4Q", raw, pos)
                    pos += 32
                    for _ in range(n_blocks):
                        _edim, _etag, _param, n_in_block = struct.unpack_from("<3iQ", raw, pos)
                        pos += 20
                        nids = struct.unpack_from(f"<{n_in_block}Q", raw, pos)
                        pos += 8 * n_in_block
                        xyz = struct.unpack_from(f"<{n_in_block * 3}d", raw, pos)
                        pos += 24 * n_in_block
                        for k in range(n_in_block):
                            node_id_to_idx[int(nids[k])] = len(coords_list)
                            coords_list.append([xyz[k * 3], xyz[k * 3 + 1], xyz[k * 3 + 2]])
                else:
                    hdr, pos = _read_line(raw, pos)
                    n_blocks = int(hdr.split()[0])
                    for _ in range(n_blocks):
                        bhdr, pos = _read_line(raw, pos)
                        n_in_block = int(bhdr.split()[3])
                        block_ids: list[int] = []
                        for _ in range(n_in_block):
                            id_line, pos = _read_line(raw, pos)
                            block_ids.append(int(id_line))
                        for k in range(n_in_block):
                            cline, pos = _read_line(raw, pos)
                            cparts = cline.split()
                            node_id_to_idx[block_ids[k]] = len(coords_list)
                            coords_list.append([float(cparts[0]), float(cparts[1]), float(cparts[2])])
            while pos < len(raw):
                end_tag, pos = _read_line(raw, pos)
                if end_tag == "$EndNodes":
                    break

        elif line == "$Elements":
            if version < 4.0:
                n_line, pos = _read_line(raw, pos)
                n_elems = int(n_line)
                if is_binary:
                    read_elems = 0
                    while read_elems < n_elems:
                        etype, n_in_grp, n_tags = struct.unpack_from("<3i", raw, pos)
                        pos += 12
                        if etype not in _GMSH_TO_VTK:
                            raise ValueError(f"Unsupported binary Gmsh v2 element type {etype}")
                        vtype, n_nodes = _GMSH_TO_VTK[etype]
                        rec_ints = 1 + n_tags + n_nodes
                        for _ in range(n_in_grp):
                            vals = struct.unpack_from(f"<{rec_ints}i", raw, pos)
                            pos += 4 * rec_ints
                            ptag = vals[1] if n_tags >= 1 else 0
                            etag = vals[2] if n_tags >= 2 else 0
                            nidx = np.array([node_id_to_idx[v] for v in vals[1 + n_tags :]], dtype=np.int64)
                            raw_cells.append((vtype, nidx))
                            elem_phys_tags.append(ptag)
                            elem_entity_tags.append(etag)
                            elem_dims.append(_vtk_dim(vtype))
                            read_elems += 1
                else:
                    for _ in range(n_elems):
                        eline, pos = _read_line(raw, pos)
                        vals = [int(x) for x in eline.split()]
                        etype = vals[1]
                        n_tags = vals[2]
                        ptag = vals[3] if n_tags >= 1 else 0
                        etag = vals[4] if n_tags >= 2 else 0
                        vtype, _ = _GMSH_TO_VTK.get(etype, (7, 1))
                        nidx = np.array([node_id_to_idx[v] for v in vals[3 + n_tags :]], dtype=np.int64)
                        raw_cells.append((vtype, nidx))
                        elem_phys_tags.append(ptag)
                        elem_entity_tags.append(etag)
                        elem_dims.append(_vtk_dim(vtype))
            else:
                if is_binary:
                    n_blocks, _tot, _min_t, _max_t = struct.unpack_from("<4Q", raw, pos)
                    pos += 32
                    for _ in range(n_blocks):
                        edim, etag, etype, n_in_block = struct.unpack_from("<3iQ", raw, pos)
                        pos += 20
                        if etype not in _GMSH_TO_VTK:
                            raise ValueError(f"Unsupported binary Gmsh v4 element type {etype}")
                        vtype, n_nodes = _GMSH_TO_VTK[etype]
                        ptag = entity_to_physical.get((edim, etag), [0])[0]
                        rec_len = 1 + n_nodes
                        for _ in range(n_in_block):
                            vals = struct.unpack_from(f"<{rec_len}Q", raw, pos)
                            pos += 8 * rec_len
                            nidx = np.array([node_id_to_idx[int(v)] for v in vals[1:]], dtype=np.int64)
                            raw_cells.append((vtype, nidx))
                            elem_phys_tags.append(ptag)
                            elem_entity_tags.append(etag)
                            elem_dims.append(edim)
                else:
                    hdr, pos = _read_line(raw, pos)
                    n_blocks = int(hdr.split()[0])
                    for _ in range(n_blocks):
                        bhdr, pos = _read_line(raw, pos)
                        edim, etag, etype, n_in_block = [int(x) for x in bhdr.split()[:4]]
                        vtype, _ = _GMSH_TO_VTK.get(etype, (7, 1))
                        ptag = entity_to_physical.get((edim, etag), [0])[0]
                        for _ in range(n_in_block):
                            eline, pos = _read_line(raw, pos)
                            vals = [int(x) for x in eline.split()]
                            nidx = np.array([node_id_to_idx[v] for v in vals[1:]], dtype=np.int64)
                            raw_cells.append((vtype, nidx))
                            elem_phys_tags.append(ptag)
                            elem_entity_tags.append(etag)
                            elem_dims.append(edim)
            while pos < len(raw):
                end_tag, pos = _read_line(raw, pos)
                if end_tag == "$EndElements":
                    break

    pts = np.asarray(coords_list, dtype=np.float32) if coords_list else np.zeros((0, 3), dtype=np.float32)
    # Keep highest-dimension elements for primary volume/surface rendering and map 2D Physical Surface tags onto outer skin
    max_dim = max(elem_dims) if elem_dims else 2
    surface_face_phys: dict[tuple[int, ...], int] = {}
    for i, d in enumerate(elem_dims):
        if d == 2 and elem_phys_tags[i] != 0:
            vtype, nids = raw_cells[i]
            n_corner = (
                3
                if vtype in (5, 22, 34, 61, 69, 76)
                else (4 if vtype in (9, 23, 28, 30, 62, 70, 77) else len(nids))
            )
            if len(nids) >= n_corner >= 3:
                surface_face_phys[tuple(sorted(int(v) for v in nids[:n_corner]))] = elem_phys_tags[i]

    if max_dim == 3:
        vol_indices = [i for i, d in enumerate(elem_dims) if d == 3]
        render_cells = [raw_cells[i] for i in vol_indices]
        phys_for_cells = np.asarray([elem_phys_tags[i] for i in vol_indices], dtype=np.float32)
        ent_for_cells = np.asarray([elem_entity_tags[i] for i in vol_indices], dtype=np.float32)
    else:
        primary_indices = [i for i, d in enumerate(elem_dims) if d == max_dim]
        render_cells = [raw_cells[i] for i in primary_indices] if primary_indices else raw_cells
        src_idx = primary_indices if primary_indices else list(range(len(raw_cells)))
        phys_for_cells = np.asarray([elem_phys_tags[i] for i in src_idx], dtype=np.float32)
        ent_for_cells = np.asarray([elem_entity_tags[i] for i in src_idx], dtype=np.float32)

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(render_cells)
    surf_phys_arr = np.zeros(num_surf, dtype=np.float32)
    if surface_face_phys and len(polys) > 0:
        p_idx = 0
        s_idx = 0
        while p_idx < len(polys):
            n = int(polys[p_idx])
            face_key = tuple(sorted(int(v) for v in polys[p_idx + 1 : p_idx + 1 + n]))
            surf_phys_arr[s_idx] = float(surface_face_phys.get(face_key, 0))
            p_idx += 1 + n
            s_idx += 1
    # Append 1D curve mesh segments into wireframe lines
    curve_lines: list[int] = []
    for i, d in enumerate(elem_dims):
        if d == 1 and len(raw_cells[i][1]) >= 2:
            n = raw_cells[i][1]
            curve_lines.extend((2, int(n[0]), int(n[1])))
    if curve_lines:
        lines = np.concatenate([lines, np.asarray(curve_lines, dtype=np.uint32)])

    q_res = compute_element_qualities(pts, render_cells)
    sicn_raw = np.asarray(q_res["sicn"], dtype=np.float32)
    ar_raw = np.asarray(q_res["aspect_ratio"], dtype=np.float32)
    q_stats = q_res["stats"]

    fields: dict[str, FemField] = {}
    raw_vol_fields: dict[str, np.ndarray] = {}

    if len(render_cells) > 0:
        mapped_phys = phys_for_cells[surf_to_cell] if len(surf_to_cell) > 0 else phys_for_cells
        mapped_ent = ent_for_cells[surf_to_cell] if len(surf_to_cell) > 0 else ent_for_cells
        mapped_sicn = sicn_raw[surf_to_cell] if len(surf_to_cell) > 0 else sicn_raw
        mapped_ar = ar_raw[surf_to_cell] if len(surf_to_cell) > 0 else ar_raw

        fields["Quality_SICN"] = FemField(
            name="Quality_SICN",
            association="cell",
            data=mapped_sicn,
            component_names=["SICN"],
            provenance="derived",
        )
        fields["Quality_AspectRatio"] = FemField(
            name="Quality_AspectRatio",
            association="cell",
            data=mapped_ar,
            component_names=["AspectRatio"],
            provenance="derived",
        )
        fields["Gmsh_PhysicalID"] = FemField(
            name="Gmsh_PhysicalID",
            association="cell",
            data=mapped_phys,
            component_names=["PhysicalID"],
            provenance="raw",
        )
        if np.any(surf_phys_arr != 0):
            fields["Gmsh_SurfacePhysicalID"] = FemField(
                name="Gmsh_SurfacePhysicalID",
                association="cell",
                data=surf_phys_arr,
                component_names=["SurfacePhysicalID"],
                provenance="raw",
            )
        fields["Gmsh_EntityTag"] = FemField(
            name="Gmsh_EntityTag",
            association="cell",
            data=mapped_ent,
            component_names=["EntityTag"],
            provenance="raw",
        )
        raw_vol_fields["Quality_SICN"] = sicn_raw
        raw_vol_fields["Quality_AspectRatio"] = ar_raw
        raw_vol_fields["Gmsh_PhysicalID"] = phys_for_cells
        raw_vol_fields["Gmsh_EntityTag"] = ent_for_cells

    groups: list[dict[str, Any]] = []
    dim_labels = {0: "Point", 1: "Curve", 2: "Surface", 3: "Volume"}
    mapped_phys_arr = (phys_for_cells[surf_to_cell] if len(surf_to_cell) > 0 else phys_for_cells) if len(render_cells) > 0 else np.zeros((0,), dtype=np.float32)
    for (dim, tag), name in sorted(physical_names.items()):
        field_name = (
            "Gmsh_PhysicalID"
            if (dim == 3 or (dim == 2 and max_dim < 3))
            else ("Gmsh_SurfacePhysicalID" if dim == 2 and np.any(surf_phys_arr != 0) else None)
        )
        grp_entry: dict[str, Any] = {
            "category": dim_labels.get(dim, f"Dim{dim}"),
            "name": name,
            "familyId": tag,
            "dim": dim,
            "fieldName": field_name,
        }
        if dim == 3 or (dim == 2 and max_dim < 3):
            s_idx = np.flatnonzero(mapped_phys_arr == tag).astype(int).tolist()
            grp_entry["kind"] = "element"
            grp_entry["surfaceCellIndices"] = s_idx
            grp_entry["count"] = len(s_idx)
        elif dim == 2:
            s_idx = np.flatnonzero(surf_phys_arr == tag).astype(int).tolist()
            grp_entry["kind"] = "element"
            grp_entry["surfaceCellIndices"] = s_idx
            grp_entry["count"] = len(s_idx)
        elif dim == 1:
            l_segs: list[int] = []
            n_set: set[int] = set()
            for i, d in enumerate(elem_dims):
                if d == 1 and elem_phys_tags[i] == tag and len(raw_cells[i][1]) >= 2:
                    a, b = int(raw_cells[i][1][0]), int(raw_cells[i][1][1])
                    l_segs.extend((2, a, b))
                    n_set.update((a, b))
            grp_entry["kind"] = "line"
            grp_entry["lineSegments"] = l_segs
            grp_entry["nodeIndices"] = sorted(n_set)
            grp_entry["count"] = len(l_segs) // 3
        else:
            n_set = set()
            for i, d in enumerate(elem_dims):
                if d == 0 and elem_phys_tags[i] == tag:
                    n_set.update(int(v) for v in raw_cells[i][1].tolist())
            grp_entry["kind"] = "node"
            grp_entry["nodeIndices"] = sorted(n_set)
            grp_entry["count"] = len(n_set)
        groups.append(grp_entry)

    warnings: list[str] = []
    if isinstance(q_stats, dict) and q_stats.get("invertedCount", 0) > 0:
        warnings.append(f"Detected {q_stats['invertedCount']} inverted/negative-Jacobian element(s) in Gmsh mesh.")

    if include_volume and render_cells:
        vol_conn: np.ndarray | None = np.concatenate([c[1] for c in render_cells]).astype(np.int64)
        vol_types: np.ndarray | None = np.asarray([c[0] for c in render_cells], dtype=np.int32)
        vol_offsets: np.ndarray | None = np.cumsum([len(c[1]) for c in render_cells], dtype=np.int64)
    elif include_volume:
        vol_conn = np.zeros((0,), dtype=np.int64)
        vol_types = np.zeros((0,), dtype=np.int32)
        vol_offsets = np.zeros((0,), dtype=np.int64)
    else:
        vol_conn = None
        vol_types = None
        vol_offsets = None

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Gmsh Mesh",
        points=pts,
        polys=polys,
        lines=lines,
        fields=fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        volume_points=pts if include_volume else None,
        volume_connectivity=vol_conn,
        volume_cell_types=vol_types,
        volume_offsets=vol_offsets,
        raw_volume_cell_fields=raw_vol_fields if include_volume else {},
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(
        source_path=str(p),
        format_name="msh",
        solver_hint="gmsh",  # type: ignore[arg-type]
        groups=groups,
        timesteps=[ts],
        warnings=warnings,
        metadata={"meshFormatVersion": version, "qualityStats": q_stats},
    )
