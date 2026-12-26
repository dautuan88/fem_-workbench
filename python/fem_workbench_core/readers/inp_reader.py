"""Pure-Python Abaqus .inp mesh/set/assembly reader (no Abaqus license required)."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np

from ..quality import compute_element_qualities
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import (
    extract_cell_group_extras,
    extract_surface_and_wireframe_with_partners,
)

# Abaqus element type -> VTK cell type
_ABAQUS_TO_VTK: dict[str, int] = {
    "T3D2": 3, "B31": 3, "B32": 21, "T2D2": 3,
    "S3": 5, "S3R": 5, "STRI3": 5, "CPS3": 5, "CPE3": 5, "CAX3": 5,
    "STRI65": 22, "CPS6": 22, "CPE6": 22,
    "S4": 9, "S4R": 9, "CPS4": 9, "CPS4R": 9, "CPE4": 9, "CPE4R": 9, "CAX4": 9, "CAX4R": 9,
    "S8": 23, "S8R": 23, "CPS8": 23, "CPE8": 23,
    "C3D4": 10, "C3D4H": 10,
    "C3D10": 24, "C3D10M": 24, "C3D10H": 24,
    "C3D6": 13, "C3D15": 26,
    "C3D5": 14,
    "C3D8": 12, "C3D8R": 12, "C3D8I": 12, "C3D8H": 12,
    "C3D20": 25, "C3D20R": 25, "C3D20H": 25,
}

_EXPECTED_NODES: dict[int, int] = {
    3: 2, 5: 3, 9: 4, 10: 4, 12: 8, 13: 6, 14: 5,
    21: 3, 22: 6, 23: 8, 24: 10, 25: 20, 26: 15,
}


def _parse_keyword_line(line: str) -> tuple[str, dict[str, str]]:
    parts = [p.strip() for p in line[1:].split(",") if p.strip()]
    kw = parts[0].upper() if parts else ""
    params: dict[str, str] = {}
    for p in parts[1:]:
        if "=" in p:
            k, v = p.split("=", 1)
            params[k.strip().upper()] = v.strip()
        else:
            params[p.upper()] = "TRUE"
    return kw, params


def _apply_instance_transform(
    coords: np.ndarray,
    translation: tuple[float, float, float],
    rot_axis_pts: tuple[float, float, float, float, float, float, float] | None,
) -> np.ndarray:
    out = coords.copy()
    if rot_axis_pts is not None:
        x1, y1, z1, x2, y2, z2, angle_deg = rot_axis_pts
        p1 = np.array([x1, y1, z1], dtype=np.float64)
        axis = np.array([x2 - x1, y2 - y1, z2 - z1], dtype=np.float64)
        norm = float(np.linalg.norm(axis))
        if norm > 1e-15 and abs(angle_deg) > 1e-15:
            axis /= norm
            theta = math.radians(angle_deg)
            c, s = math.cos(theta), math.sin(theta)
            v = out - p1
            cross_kv = np.cross(axis, v)
            dot_kv = (v @ axis)[:, None]
            out = p1 + v * c + cross_kv * s + axis * dot_kv * (1.0 - c)
    out = out + np.asarray(translation, dtype=np.float64)
    return out


def _expand_inp_lines(
    path: Path,
    visited: frozenset[Path],
    depth: int,
    warnings: list[str],
    max_depth: int = 8,
) -> list[str]:
    """Read Abaqus .inp lines with branch-scoped cycle-guarded *INCLUDE expansion."""
    resolved = path.resolve()
    if resolved in visited:
        warnings.append(f"Cyclic *INCLUDE '{path.name}' ignored.")
        return []
    branch_visited = visited | {resolved}
    raw_lines = resolved.read_text(encoding="utf-8", errors="replace").splitlines()
    out: list[str] = []
    for raw in raw_lines:
        stripped = raw.strip()
        if stripped.startswith("*"):
            kw, params = _parse_keyword_line(stripped)
            if kw == "INCLUDE":
                inc_raw = params.get("INPUT", "").strip().strip('"').strip("'")
                if not inc_raw:
                    warnings.append("Encountered *INCLUDE without INPUT filename; skipped.")
                    continue
                target = (resolved.parent / inc_raw.replace("\\", "/")).resolve()
                if not target.exists():
                    warnings.append(f"External *INCLUDE '{inc_raw}' not found at '{target}'; skipped.")
                    continue
                if depth >= max_depth:
                    warnings.append(f"*INCLUDE nesting limit ({max_depth}) exceeded for '{inc_raw}'; skipped.")
                    continue
                out.extend(_expand_inp_lines(target, branch_visited, depth + 1, warnings, max_depth=max_depth))
                continue
        out.append(raw)
    return out


def read_abaqus_inp(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read an Abaqus .inp input deck (nodes, elements, parts/instances, sets, material/BC metadata)."""
    p = Path(path)
    warnings: list[str] = []
    lines = _expand_inp_lines(p, visited=frozenset(), depth=0, warnings=warnings)

    # Support flat model or *PART / *INSTANCE / *ASSEMBLY hierarchy
    parts: dict[str, dict[str, Any]] = {}
    current_part_name = "__GLOBAL__"
    parts[current_part_name] = {
        "nodes": {},       # nid -> [x,y,z]
        "elements": [],    # (eid, vtype, [nids], elset_name)
        "nsets": {},
        "elsets": {},
    }

    instances: list[dict[str, Any]] = []
    materials: list[dict[str, Any]] = []
    raw_boundaries: list[tuple[str, str]] = []
    raw_cloads: list[tuple[str, int, float]] = []
    unsupported_kws: set[str] = set()
    in_assembly = False
    active_instance: dict[str, Any] | None = None

    i = 0
    n_lines = len(lines)
    while i < n_lines:
        raw_line = lines[i].strip()
        i += 1
        if not raw_line or raw_line.startswith("**"):
            continue
        if not raw_line.startswith("*"):
            continue

        kw, params = _parse_keyword_line(raw_line)

        if kw == "PART":
            current_part_name = params.get("NAME", "PART_1")
            parts.setdefault(current_part_name, {"nodes": {}, "elements": [], "nsets": {}, "elsets": {}})
            continue
        if kw == "END PART":
            current_part_name = "__GLOBAL__"
            continue
        if kw == "ASSEMBLY":
            in_assembly = True
            current_part_name = "__ASSEMBLY__"
            parts.setdefault(current_part_name, {"nodes": {}, "elements": [], "nsets": {}, "elsets": {}})
            continue
        if kw == "END ASSEMBLY":
            in_assembly = False
            current_part_name = "__GLOBAL__"
            continue
        if kw == "INSTANCE":
            inst_name = params.get("NAME", f"INST_{len(instances) + 1}")
            part_ref = params.get("PART", "__GLOBAL__")
            trans_lines: list[list[float]] = []
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                trans_lines.append([float(x) for x in dl.split(",") if x.strip()])
            translation = (
                (trans_lines[0][0], trans_lines[0][1], trans_lines[0][2])
                if len(trans_lines) >= 1 and len(trans_lines[0]) >= 3
                else (0.0, 0.0, 0.0)
            )
            rot = (
                tuple(trans_lines[1][:7])  # type: ignore[assignment]
                if len(trans_lines) >= 2 and len(trans_lines[1]) >= 7
                else None
            )
            active_instance = {
                "name": inst_name,
                "part": part_ref,
                "translation": translation,
                "rotation": rot,
            }
            instances.append(active_instance)
            continue
        if kw == "END INSTANCE":
            active_instance = None
            continue

        if kw == "NODE":
            nset_name = params.get("NSET")
            target = parts[current_part_name]
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                vals = [float(x) for x in dl.split(",") if x.strip()]
                if len(vals) >= 3:
                    nid = int(vals[0])
                    xyz = [vals[1], vals[2], vals[3] if len(vals) >= 4 else 0.0]
                    target["nodes"][nid] = xyz
                    if nset_name:
                        target["nsets"].setdefault(nset_name, set()).add(nid)
            continue

        if kw == "ELEMENT":
            abq_type = params.get("TYPE", "C3D4").upper()
            vtype = _ABAQUS_TO_VTK.get(abq_type)
            if vtype is None:
                warnings.append(f"Unsupported Abaqus element TYPE={abq_type}; skipped.")
                while i < n_lines and not lines[i].strip().startswith("*"):
                    i += 1
                continue
            expected_n = _EXPECTED_NODES.get(vtype, 4)
            elset_name = params.get("ELSET", "")
            target = parts[current_part_name]

            buf_ints: list[int] = []
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                vals = [int(x) for x in dl.rstrip(",").split(",") if x.strip()]
                buf_ints.extend(vals)
                if len(buf_ints) >= 1 + expected_n:
                    eid = buf_ints[0]
                    nids = buf_ints[1 : 1 + expected_n]
                    buf_ints = buf_ints[1 + expected_n :]
                    target["elements"].append((eid, vtype, nids, elset_name))
                    if elset_name:
                        target["elsets"].setdefault(elset_name, set()).add(eid)
            continue

        if kw in ("NSET", "ELSET"):
            set_name = params.get(kw, "SET")
            is_gen = "GENERATE" in params
            target = parts[current_part_name]
            bucket = target["nsets"] if kw == "NSET" else target["elsets"]
            s = bucket.setdefault(set_name, set())
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                tokens = [x.strip() for x in dl.rstrip(",").split(",") if x.strip()]
                if is_gen and len(tokens) >= 2:
                    start_id = int(tokens[0])
                    end_id = int(tokens[1])
                    step = int(tokens[2]) if len(tokens) >= 3 else 1
                    s.update(range(start_id, end_id + 1, max(1, step)))
                else:
                    for tok in tokens:
                        if tok.isdigit():
                            s.add(int(tok))
            continue

        if kw == "MATERIAL":
            mat = {"name": params.get("NAME", "Material"), "E": None, "nu": None}
            materials.append(mat)
            continue
        if kw == "ELASTIC" and materials:
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                vals = [float(x) for x in dl.split(",") if x.strip()]
                if len(vals) >= 2:
                    materials[-1]["E"] = vals[0]
                    materials[-1]["nu"] = vals[1]
            continue
        if kw == "BOUNDARY":
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                toks = [x.strip() for x in dl.split(",") if x.strip()]
                if toks:
                    dof_label = ", ".join(toks[1:]) if len(toks) > 1 else "FIXED"
                    raw_boundaries.append((toks[0], dof_label))
            continue
        if kw == "CLOAD":
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                toks = [x.strip() for x in dl.split(",") if x.strip()]
                if len(toks) >= 3:
                    try:
                        dof = int(float(toks[1]))
                        mag = float(toks[2])
                        raw_cloads.append((toks[0], dof, mag))
                    except ValueError as exc:
                        warnings.append(f"Skipped parametric/non-numeric *CLOAD line '{dl}': {exc}")
            continue
        if kw in ("EQUATION", "TIE", "COUPLING", "RIGID BODY"):
            unsupported_kws.add(kw)

    if unsupported_kws:
        warnings.append(
            f"Abaqus constraint keywords ignored for mesh preview: {', '.join(sorted(unsupported_kws))}."
        )

    # Assemble global points and elements (either from Part Instances or Global mesh)
    all_pts_chunks: list[np.ndarray] = []
    all_cells: list[tuple[int, np.ndarray]] = []
    cell_elset_ids: list[int] = []
    cell_part_ids: list[int] = []
    elset_name_to_id: dict[str, int] = {}
    groups: list[dict[str, Any]] = []
    node_lookup: dict[str, int] = {}
    nset_lookup: dict[str, list[int]] = {}
    group_elem_indices: dict[tuple[str, str], set[int]] = {}

    def add_mesh_block(part_data: dict[str, Any], part_idx: int, inst_label: str, trans: tuple[float, float, float] = (0, 0, 0), rot: Any = None) -> None:
        nonlocal all_pts_chunks
        nodes_dict: dict[int, list[float]] = part_data["nodes"]
        if not nodes_dict:
            return
        pt_offset = sum(len(c) for c in all_pts_chunks)
        sorted_nids = sorted(nodes_dict.keys())
        nid_to_idx = {nid: pt_offset + idx for idx, nid in enumerate(sorted_nids)}
        coords = np.array([nodes_dict[nid] for nid in sorted_nids], dtype=np.float64)
        coords = _apply_instance_transform(coords, trans, rot)
        all_pts_chunks.append(coords.astype(np.float32))
        for nid, gidx in nid_to_idx.items():
            if inst_label:
                node_lookup[f"{inst_label.upper()}.{nid}"] = gidx
            node_lookup.setdefault(str(nid), gidx)

        eid_to_elset_names: dict[int, list[str]] = {}
        eid_to_elset_id: dict[int, int] = {}
        for es_name, eids in part_data["elsets"].items():
            full_name = f"{inst_label}:{es_name}" if inst_label else es_name
            if full_name not in elset_name_to_id:
                elset_name_to_id[full_name] = len(elset_name_to_id) + 1
                groups.append(
                    {
                        "category": "ELSET",
                        "name": full_name,
                        "kind": "element",
                        "familyId": elset_name_to_id[full_name],
                        "fieldName": "Abaqus_Elset",
                    }
                )
            es_id = elset_name_to_id[full_name]
            for eid in eids:
                eid_to_elset_id[eid] = es_id
                eid_to_elset_names.setdefault(eid, []).append(full_name)

        for nset_name, nid_set in part_data["nsets"].items():
            full_ns = f"{inst_label}:{nset_name}" if inst_label else nset_name
            g_indices = [nid_to_idx[nid] for nid in sorted(nid_set) if nid in nid_to_idx]
            groups.append(
                {
                    "category": "NSET",
                    "name": full_ns,
                    "kind": "node",
                    "fieldName": None,
                    "nodeIndices": g_indices,
                    "count": len(g_indices),
                }
            )
            if inst_label:
                nset_lookup[f"{inst_label.upper()}.{nset_name.upper()}"] = g_indices
                nset_lookup[f"{inst_label.upper()}:{nset_name.upper()}"] = g_indices
            nset_lookup.setdefault(nset_name.upper(), []).extend(g_indices)

        for eid, vtype, nids, inline_es in part_data["elements"]:
            if not all(nid in nid_to_idx for nid in nids):
                continue
            mapped = np.array([nid_to_idx[nid] for nid in nids], dtype=np.int64)
            cell_idx = len(all_cells)
            all_cells.append((vtype, mapped))
            for es_full in eid_to_elset_names.get(eid, ()):
                group_elem_indices.setdefault(("ELSET", es_full), set()).add(cell_idx)
            es_id = eid_to_elset_id.get(eid, 0)
            if inst_label:
                group_elem_indices.setdefault(("PART", inst_label), set()).add(cell_idx)
            cell_elset_ids.append(es_id)
            cell_part_ids.append(part_idx)

    if instances:
        for idx, inst in enumerate(instances, start=1):
            pdata = parts.get(inst["part"])
            if pdata:
                add_mesh_block(pdata, idx, inst["name"], inst["translation"], inst["rotation"])
                groups.append(
                    {
                        "category": "PART",
                        "name": inst["name"],
                        "familyId": idx,
                        "fieldName": "Abaqus_Part",
                    }
                )
    if parts["__GLOBAL__"]["nodes"]:
        add_mesh_block(parts["__GLOBAL__"], 0, "")
    if "__ASSEMBLY__" in parts and parts["__ASSEMBLY__"]["nodes"]:
        add_mesh_block(parts["__ASSEMBLY__"], 0, "ASSEMBLY")

    pts = np.vstack(all_pts_chunks) if all_pts_chunks else np.zeros((0, 3), dtype=np.float32)

    def _resolve_target_indices(ref: str) -> list[int]:
        key = ref.strip().upper()
        if key in nset_lookup:
            return nset_lookup[key]
        if key in node_lookup:
            return [node_lookup[key]]
        return []

    bc_markers: list[dict[str, Any]] = []
    seen_bc_nodes: set[int] = set()
    if len(pts) > 0:
        for ref, dof_label in raw_boundaries:
            for gidx in _resolve_target_indices(ref):
                if gidx in seen_bc_nodes or gidx >= len(pts):
                    continue
                seen_bc_nodes.add(gidx)
                bc_markers.append(
                    {
                        "xyz": [round(float(pts[gidx, 0]), 6), round(float(pts[gidx, 1]), 6), round(float(pts[gidx, 2]), 6)],
                        "label": f"*BOUNDARY {ref} ({dof_label})",
                    }
                )
                if len(bc_markers) >= 400:
                    break
            if len(bc_markers) >= 400:
                break

    load_vecs: dict[int, list[float]] = {}
    load_labels: dict[int, list[str]] = {}
    if len(pts) > 0:
        for ref, dof, mag in raw_cloads:
            for gidx in _resolve_target_indices(ref):
                if gidx >= len(pts):
                    continue
                vec = load_vecs.setdefault(gidx, [0.0, 0.0, 0.0])
                if 1 <= dof <= 3:
                    vec[dof - 1] += mag
                load_labels.setdefault(gidx, []).append(f"{ref} DOF{dof}={mag:g}")

    load_markers: list[dict[str, Any]] = []
    for gidx, vec in list(load_vecs.items())[:400]:
        load_markers.append(
            {
                "xyz": [round(float(pts[gidx, 0]), 6), round(float(pts[gidx, 1]), 6), round(float(pts[gidx, 2]), 6)],
                "vector": [round(float(vec[0]), 6), round(float(vec[1]), 6), round(float(vec[2]), 6)],
                "label": "*CLOAD " + "; ".join(load_labels.get(gidx, [])),
            }
        )

    polys, lines, surf_to_cell, summary, num_vol, num_surf, surf_vol_partners = (
        extract_surface_and_wireframe_with_partners(all_cells)
    )
    for grp in groups:
        cat = str(grp.get("category") or "")
        if cat in ("ELSET", "PART"):
            cset = group_elem_indices.get((cat, grp["name"]))
            if cset:
                grp.update(extract_cell_group_extras(all_cells, surf_to_cell, surf_vol_partners, cset))

    q_res = compute_element_qualities(pts, all_cells)
    sicn_raw = np.asarray(q_res["sicn"], dtype=np.float32)
    ar_raw = np.asarray(q_res["aspect_ratio"], dtype=np.float32)

    fields: dict[str, FemField] = {}
    raw_vol_fields: dict[str, np.ndarray] = {}
    if all_cells:
        es_arr = np.asarray(cell_elset_ids, dtype=np.float32)
        part_arr = np.asarray(cell_part_ids, dtype=np.float32)
        fields["Abaqus_Elset"] = FemField(
            name="Abaqus_Elset",
            association="cell",
            data=es_arr[surf_to_cell] if len(surf_to_cell) > 0 else es_arr,
            component_names=["ElsetID"],
            provenance="raw",
        )
        if np.any(part_arr != 0):
            fields["Abaqus_Part"] = FemField(
                name="Abaqus_Part",
                association="cell",
                data=part_arr[surf_to_cell] if len(surf_to_cell) > 0 else part_arr,
                component_names=["PartID"],
                provenance="raw",
            )
            raw_vol_fields["Abaqus_Part"] = part_arr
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
        raw_vol_fields["Abaqus_Elset"] = es_arr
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
        label="Abaqus Input Mesh",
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
        format_name="inp",
        solver_hint="abaqus",  # type: ignore[arg-type]
        groups=groups,
        timesteps=[ts],
        warnings=warnings,
        metadata={
            "materials": materials,
            "qualityStats": q_res["stats"],
            "bcMarkers": bc_markers,
            "loadMarkers": load_markers,
        },
    )
