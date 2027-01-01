"""Pure-Python ANSYS .cdb / .dat (NBLOCK, EBLOCK, CMBLOCK, ET) mesh reader (no ANSYS license required)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import numpy as np

from ..quality import compute_element_qualities
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import (
    extract_cell_group_extras,
    extract_surface_and_wireframe_with_partners,
)

# Map ANSYS element type routine numbers (e.g. 185 = SOLID185) or node counts -> VTK cell type
_ANSYS_ROUTINE_TO_VTK: dict[int, int] = {
    181: 9,   # SHELL181 (4-node quad, or 3-node if node 3 == node 4)
    281: 23,  # SHELL281 (8-node quad)
    185: 12,  # SOLID185 (8-node hex, collapses to tet/wedge/pyramid if nodes repeat)
    186: 25,  # SOLID186 (20-node hex)
    187: 24,  # SOLID187 (10-node tet)
    285: 10,  # SOLID285 (4-node tet)
    188: 3,   # BEAM188
    189: 21,  # BEAM189
    45: 12,   # SOLID45
    92: 24,   # SOLID92
    95: 25,   # SOLID95
}


def _parse_fortran_format(fmt_line: str) -> list[tuple[int, str, int]]:
    """Parse Fortran format like '(3i8,6e20.13e3)' into [(count, kind, width), ...]."""
    inner = fmt_line.strip().lstrip("(").rstrip(")")
    items: list[tuple[int, str, int]] = []
    for m in re.finditer(r"(\d*)([iIeEfFgG])(\d+)", inner):
        cnt = int(m.group(1)) if m.group(1) else 1
        kind = m.group(2).lower()
        width = int(m.group(3))
        items.append((cnt, kind, width))
    return items


def _slice_fortran_line(line: str, spec: list[tuple[int, str, int]]) -> list[str]:
    fields: list[str] = []
    pos = 0
    for cnt, _kind, width in spec:
        for _ in range(cnt):
            if pos >= len(line):
                fields.append("")
            else:
                fields.append(line[pos : pos + width].strip())
            pos += width
    return fields


_ANSYS_1D_ROUTINES = frozenset((3, 4, 8, 10, 14, 44, 116, 180, 188, 189, 288, 289))
_ANSYS_2D_ROUTINES = frozenset((42, 47, 55, 63, 77, 82, 93, 110, 141, 152, 154, 170, 174, 181, 182, 183, 281))


def _infer_vtk_cell(node_ids: list[int], et_routine: int | None) -> tuple[int, list[int]]:
    """Deduplicate degenerate ANSYS hex/quad corner nodes (e.g. SOLID185 collapsed to tet/wedge)."""
    # Deduplicate while preserving order for collapsed SOLID185/SHELL181
    unique: list[int] = []
    for nid in node_ids:
        if nid > 0 and nid not in unique:
            unique.append(nid)

    if et_routine == 21 or len(unique) == 1:
        return 1, unique[:1]
    if (et_routine in _ANSYS_1D_ROUTINES) or len(unique) == 2:
        if et_routine in (189, 289) and len(unique) >= 3:
            return 21, unique[:3]
        return 3, unique[:2]
    if et_routine in _ANSYS_2D_ROUTINES:
        if len(unique) == 3:
            return 5, unique
        if len(unique) == 4:
            return 9, unique
        if len(unique) == 6:
            return 22, unique
        if len(unique) == 8:
            return 23, unique
        if len(unique) >= 9:
            return 28, unique[:9]
    if len(unique) == 3:
        return 5, unique
    if len(unique) == 4:
        return 10, unique
    if len(unique) == 5:
        return 14, unique
    if len(unique) == 6:
        return 13, unique
    if len(unique) == 8:
        return 12, unique
    if len(unique) == 9:
        return 28, unique
    if len(unique) == 10:
        return 24, unique
    if len(unique) == 13:
        return 27, unique
    if len(unique) == 15:
        return 26, unique
    if len(unique) == 18:
        return 32, unique
    if len(unique) == 20:
        return 25, unique
    if len(unique) == 27:
        return 29, unique
    return (5, unique[:3]) if len(unique) >= 3 else (3, unique)


def read_ansys_cdb(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read an ANSYS .cdb / .dat ASCII archive (NBLOCK, EBLOCK, CMBLOCK, ET)."""
    p = Path(path)
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines()

    nodes: dict[int, list[float]] = {}
    elements: list[tuple[int, int, int, int, list[int]]] = []  # (eid, mat, etype, vtype, [nids])
    et_map: dict[int, int] = {}
    components: list[dict[str, Any]] = []
    elem_comp_map: dict[int, list[int]] = {}
    node_comp_map: dict[str, list[int]] = {}
    raw_d_bcs: list[tuple[str, str]] = []
    raw_f_loads: list[tuple[str, int, float]] = []
    warnings: list[str] = []

    i = 0
    n_lines = len(lines)
    while i < n_lines:
        line = lines[i].strip()
        i += 1
        if not line or line.startswith("!") or line.startswith("/"):
            continue
        upper = line.upper()

        # Element Type definition: ET, 1, SOLID185 or ET, 1, 185
        if upper.startswith("ET,"):
            parts = [x.strip() for x in line.split(",")]
            if len(parts) >= 3:
                try:
                    tid = int(parts[1])
                    m = re.search(r"(\d+)", parts[2])
                    if m:
                        et_map[tid] = int(m.group(1))
                except ValueError as exc:
                    warnings.append(f"Ignored invalid ET definition '{line.strip()}': {exc}")
            continue

        if upper.startswith("D,"):
            parts = [x.strip() for x in line.split(",")]
            if len(parts) >= 3 and parts[1]:
                dof_lab = parts[2].upper() if parts[2] else "ALL"
                raw_d_bcs.append((parts[1].upper(), dof_lab))
            continue

        if upper.startswith("F,"):
            parts = [x.strip() for x in line.split(",")]
            if len(parts) >= 4 and parts[1]:
                lab = parts[2].upper()
                dof_idx = {"FX": 1, "FY": 2, "FZ": 3}.get(lab, 0)
                if dof_idx > 0:
                    try:
                        val = float(parts[3])
                        raw_f_loads.append((parts[1].upper(), dof_idx, val))
                    except ValueError as exc:
                        warnings.append(f"Skipped parametric/non-numeric APDL load '{line}': {exc}")
            continue

        if upper.startswith("NBLOCK"):
            parts = [x.strip() for x in line.split(",")]
            is_solid_mode = len(parts) >= 3 and "SOLID" in parts[2].upper()
            spec = _parse_fortran_format(lines[i]) if i < n_lines and lines[i].strip().startswith("(") else []
            if spec:
                i += 1
            while i < n_lines:
                nl = lines[i]
                i += 1
                stripped = nl.strip()
                if not stripped:
                    continue
                if stripped.startswith("-1") or stripped.startswith("N,"):
                    break
                if spec and "," not in stripped:
                    toks = _slice_fortran_line(nl, spec)
                else:
                    toks = [x.strip() for x in stripped.split(",") if x.strip()]
                if not toks:
                    continue
                nid = int(toks[0])
                # In NBLOCK,6,SOLID format: [nid, solid_flag, line_flag, x, y, z]; non-solid: [nid, x, y, z]
                offset = 3 if (is_solid_mode or (len(toks) >= 6 and "." not in toks[1] and "." not in toks[2])) else 1
                if len(toks) >= offset + 2:
                    x = float(toks[offset] or 0.0)
                    y = float(toks[offset + 1] or 0.0)
                    z = float(toks[offset + 2] or 0.0) if len(toks) > offset + 2 else 0.0
                    nodes[nid] = [x, y, z]
            continue

        if upper.startswith("EBLOCK"):
            parts = [x.strip() for x in line.split(",")]
            is_solid_mode = len(parts) >= 3 and "SOLID" in parts[2].upper()
            spec = _parse_fortran_format(lines[i]) if i < n_lines and lines[i].strip().startswith("(") else []
            if spec:
                i += 1
            while i < n_lines:
                el = lines[i]
                i += 1
                stripped = el.strip()
                if not stripped:
                    continue
                if stripped.startswith("-1"):
                    break
                if spec and "," not in stripped:
                    toks = [int(t) for t in _slice_fortran_line(el, spec) if t]
                else:
                    toks = [int(x.strip()) for x in stripped.split(",") if x.strip()]
                if not toks:
                    continue

                if is_solid_mode and len(toks) >= 11:
                    mat_id = toks[0]
                    et_id = toks[1]
                    n_nodes = toks[8]
                    eid = toks[10]
                    nids = toks[11:]
                    # Handle continuation lines for >8 nodes (e.g., 20-node SOLID186)
                    while len(nids) < n_nodes and i < n_lines:
                        nxt = lines[i]
                        i += 1
                        if spec and "," not in nxt.strip():
                            nids.extend(int(t) for t in _slice_fortran_line(nxt, spec) if t)
                        else:
                            nids.extend(int(x.strip()) for x in nxt.split(",") if x.strip())
                    nids = nids[:n_nodes]
                elif len(toks) >= 6:
                    eid = toks[0]
                    et_id = toks[1]
                    mat_id = toks[2]
                    nids = toks[5:]
                else:
                    continue

                vtype, clean_nids = _infer_vtk_cell(nids, et_map.get(et_id))
                elements.append((eid, mat_id, et_id, vtype, clean_nids))
            continue

        if upper.startswith("CMBLOCK"):
            # CMBLOCK, cname, ELEM|NODE, count
            parts = [x.strip() for x in line.split(",")]
            cname = parts[1] if len(parts) >= 2 else f"CM_{len(components) + 1}"
            ckind = parts[2].upper() if len(parts) >= 3 else "ELEM"
            n_items = int(parts[3]) if len(parts) >= 4 and parts[3].isdigit() else 0
            spec = _parse_fortran_format(lines[i]) if i < n_lines and lines[i].strip().startswith("(") else []
            if spec:
                i += 1
            expanded: list[int] = []
            while i < n_lines and (n_items == 0 or len(expanded) < n_items):
                cl = lines[i]
                stripped = cl.strip()
                if stripped.startswith("!") or not stripped:
                    i += 1
                    continue
                if (
                    stripped == "-1"
                    or stripped.startswith(("/", "*", "("))
                    or re.match(r"^[A-Za-z_][A-Za-z0-9_]*\s*(?:,|$)", stripped)
                ):
                    break
                i += 1
                if spec and "," not in stripped:
                    tokens = [t.strip() for t in _slice_fortran_line(cl, spec) if t.strip()]
                else:
                    tokens = [x.strip() for x in stripped.split(",") if x.strip()]
                parsed_ints: list[int] = []
                bad_tok = False
                for t in tokens:
                    try:
                        parsed_ints.append(int(t))
                    except ValueError:
                        bad_tok = True
                        break
                if bad_tok:
                    i -= 1
                    warnings.append(f"Stopped CMBLOCK '{cname}' early at non-integer line: '{stripped}'")
                    break
                for val in parsed_ints:
                    if val < 0 and expanded:
                        expanded.extend(range(expanded[-1] + 1, (-val) + 1))
                    elif val > 0:
                        expanded.append(val)
            if ckind == "ELEM":
                comp_id = sum(1 for g in components if g.get("category") == "ELEM") + 1
                components.append(
                    {
                        "category": ckind,
                        "name": cname,
                        "familyId": comp_id,
                        "fieldName": "ANSYS_Component",
                    }
                )
                for eid in expanded:
                    elem_comp_map.setdefault(eid, []).append(comp_id)
            else:
                components.append({"category": ckind, "name": cname, "fieldName": None})
                if ckind == "NODE":
                    node_comp_map[cname.upper()] = list(expanded)
            continue

    sorted_nids = sorted(nodes.keys())
    nid_to_idx = {nid: idx for idx, nid in enumerate(sorted_nids)}
    pts = (
        np.array([nodes[nid] for nid in sorted_nids], dtype=np.float32)
        if sorted_nids
        else np.zeros((0, 3), dtype=np.float32)
    )

    def _resolve_cdb_nodes(target: str) -> list[int]:
        if target in node_comp_map:
            return [nid_to_idx[n] for n in node_comp_map[target] if n in nid_to_idx]
        try:
            nid = int(target)
            return [nid_to_idx[nid]] if nid in nid_to_idx else []
        except ValueError:
            return []

    bc_markers: list[dict[str, Any]] = []
    seen_bc_nodes: set[int] = set()
    if len(pts) > 0:
        for target, lab in raw_d_bcs:
            for gidx in _resolve_cdb_nodes(target):
                if gidx in seen_bc_nodes or gidx >= len(pts):
                    continue
                seen_bc_nodes.add(gidx)
                bc_markers.append(
                    {
                        "xyz": [round(float(pts[gidx, 0]), 6), round(float(pts[gidx, 1]), 6), round(float(pts[gidx, 2]), 6)],
                        "label": f"D {target} ({lab})",
                    }
                )
                if len(bc_markers) >= 400:
                    break
            if len(bc_markers) >= 400:
                break

    load_vecs: dict[int, list[float]] = {}
    load_labels: dict[int, list[str]] = {}
    if len(pts) > 0:
        dof_names = {1: "FX", 2: "FY", 3: "FZ"}
        for target, dof_idx, val in raw_f_loads:
            for gidx in _resolve_cdb_nodes(target):
                if gidx >= len(pts):
                    continue
                vec = load_vecs.setdefault(gidx, [0.0, 0.0, 0.0])
                vec[dof_idx - 1] += val
                load_labels.setdefault(gidx, []).append(f"{target} {dof_names.get(dof_idx, 'F')}={val:g}")

    load_markers: list[dict[str, Any]] = []
    for gidx, vec in list(load_vecs.items())[:400]:
        load_markers.append(
            {
                "xyz": [round(float(pts[gidx, 0]), 6), round(float(pts[gidx, 1]), 6), round(float(pts[gidx, 2]), 6)],
                "vector": [round(float(vec[0]), 6), round(float(vec[1]), 6), round(float(vec[2]), 6)],
                "label": "F " + "; ".join(load_labels.get(gidx, [])),
            }
        )

    for comp in components:
        if str(comp.get("category") or "") == "NODE":
            nlist = [nid_to_idx[n] for n in node_comp_map.get(comp["name"].upper(), []) if n in nid_to_idx]
            comp["kind"] = "node"
            comp["nodeIndices"] = sorted(set(nlist))
            comp["count"] = len(comp["nodeIndices"])

    all_cells: list[tuple[int, np.ndarray]] = []
    elem_labels: list[int] = []
    mat_ids: list[int] = []
    et_ids: list[int] = []
    comp_ids: list[int] = []
    elem_comp_cells: dict[int, set[int]] = {}
    for eid, mat_id, et_id, vtype, nids in elements:
        if not all(nid in nid_to_idx for nid in nids):
            continue
        cell_idx = len(all_cells)
        all_cells.append((vtype, np.array([nid_to_idx[nid] for nid in nids], dtype=np.int64)))
        elem_labels.append(eid)
        mat_ids.append(mat_id)
        et_ids.append(et_id)
        cids = elem_comp_map.get(eid, ())
        comp_ids.append(cids[-1] if cids else 0)
        for cid in cids:
            elem_comp_cells.setdefault(cid, set()).add(cell_idx)

    polys, lines_arr, surf_to_cell, summary, num_vol, num_surf, surf_vol_partners = (
        extract_surface_and_wireframe_with_partners(all_cells)
    )
    for comp in components:
        if str(comp.get("category") or "") == "ELEM" and isinstance(comp.get("familyId"), int):
            cset = elem_comp_cells.get(int(comp["familyId"]), set())
            comp.update(extract_cell_group_extras(all_cells, surf_to_cell, surf_vol_partners, cset))
    q_res = compute_element_qualities(pts, all_cells)
    sicn_raw = np.asarray(q_res["sicn"], dtype=np.float32)
    ar_raw = np.asarray(q_res["aspect_ratio"], dtype=np.float32)

    fields: dict[str, FemField] = {}
    raw_vol_fields: dict[str, np.ndarray] = {}
    if all_cells:
        mat_arr = np.asarray(mat_ids, dtype=np.float32)
        et_arr = np.asarray(et_ids, dtype=np.float32)
        comp_arr = np.asarray(comp_ids, dtype=np.float32)
        fields["ANSYS_MatID"] = FemField(
            name="ANSYS_MatID",
            association="cell",
            data=mat_arr[surf_to_cell] if len(surf_to_cell) > 0 else mat_arr,
            component_names=["MatID"],
            provenance="raw",
        )
        fields["ANSYS_ElemType"] = FemField(
            name="ANSYS_ElemType",
            association="cell",
            data=et_arr[surf_to_cell] if len(surf_to_cell) > 0 else et_arr,
            component_names=["TypeID"],
            provenance="raw",
        )
        if np.any(comp_arr != 0):
            fields["ANSYS_Component"] = FemField(
                name="ANSYS_Component",
                association="cell",
                data=comp_arr[surf_to_cell] if len(surf_to_cell) > 0 else comp_arr,
                component_names=["ComponentID"],
                provenance="raw",
            )
            raw_vol_fields["ANSYS_Component"] = comp_arr
        fields["Quality_SICN"] = FemField(
            name="Quality_SICN",
            association="cell",
            data=sicn_raw[surf_to_cell] if len(surf_to_cell) > 0 else sicn_raw,
            component_names=["SICN"],
            provenance="derived",
        )
        fields["Quality_AspectRatio"] = FemField(
            name="Quality_AspectRatio",
            association="cell",
            data=ar_raw[surf_to_cell] if len(surf_to_cell) > 0 else ar_raw,
            component_names=["AspectRatio"],
            provenance="derived",
        )
        raw_vol_fields["ANSYS_MatID"] = mat_arr
        raw_vol_fields["ANSYS_ElemType"] = et_arr
        raw_vol_fields["Quality_SICN"] = sicn_raw
        raw_vol_fields["Quality_AspectRatio"] = ar_raw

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

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="ANSYS CDB Mesh",
        points=pts,
        polys=polys,
        lines=lines_arr,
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
        original_node_ids=(
            np.asarray([int(v) if 0 < int(v) <= 0xFFFFFFFF else 0 for v in sorted_nids], dtype=np.uint32)
            if sorted_nids
            else None
        ),
        original_cell_ids=(
            np.asarray(
                [int(elem_labels[int(c)]) if 0 < int(elem_labels[int(c)]) <= 0xFFFFFFFF else 0 for c in surf_to_cell],
                dtype=np.uint32,
            )
            if len(surf_to_cell) > 0 and len(elem_labels) > 0
            else None
        ),
    )
    return FemDataset(
        source_path=str(p),
        format_name="cdb",
        solver_hint="ansys",  # type: ignore[arg-type]
        groups=components,
        timesteps=[ts],
        warnings=warnings,
        metadata={
            "elementTypes": et_map,
            "qualityStats": q_res["stats"],
            "bcMarkers": bc_markers,
            "loadMarkers": load_markers,
        },
    )
