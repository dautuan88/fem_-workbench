"""Abaqus .odb reader bridge via official `abaqus python` (odbAccess) runtime when installed."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

from ..derived import append_derived_von_mises
from ..quality import compute_element_qualities
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import extract_cell_group_extras, extract_surface_and_wireframe_with_partners
from .inp_reader import map_abaqus_element_faces_to_surface
from .proprietary_diag import ProprietaryFormatError, inspect_proprietary_result, resolve_abaqus_executable

_ODB_EXTRACT_SCRIPT = r'''# Auto-generated read-only Abaqus ODB extractor for FEM Workbench
from __future__ import division
import json
import re
import sys
import numpy as np
from odbAccess import openOdb

ABAQUS_EXACT_MAP = {
    "MASS": 1, "ROTARYI": 1, "SPRING1": 1, "DASHPOT1": 1, "HEATCAP": 1, "AC1D1": 1, "JOINTC": 1, "PC3D": 1,
    "SPRINGA": 3, "SPRING2": 3, "DASHPOTA": 3, "DASHPOT2": 3, "GAPUNI": 3,
    "FRAME2D": 3, "FRAME3D": 3, "ITSCYL": 3, "FLUID2": 3, "FP2D2": 3, "FP3D2": 3,
    "RB2D2": 3, "R2D2": 3, "RAX2": 3, "CONN2D2": 3, "CONN3D2": 3,
    "GK3D2": 3, "GK3D2N": 3, "GK2D2": 3, "GK2D2N": 3, "DCC1D2": 3, "DCC1D2D": 3,
    "MAX1": 3, "MGAX1": 3, "SFMAX1": 3, "SFMGAX1": 3,
    "MAX2": 21, "MGAX2": 21, "SFMAX2": 21, "SFMGAX2": 21,
    "STRI3": 5, "STRI65": 22, "CIN3D8": 12, "CIN3D12R": 26, "CIN3D18R": 25,
    "GK3D4L": 9, "GK3D4LN": 9, "GKPS4": 9, "GKPS4N": 9, "GKPE4": 9, "GKPE4N": 9, "GKAX4": 9, "GKAX4N": 9,
    "GK3D6L": 9, "GK3D6LN": 9, "GKPS6": 9, "GKPS6N": 9, "GKPE6": 9, "GKPE6N": 9, "GKAX6": 9, "GKAX6N": 9,
    "DCC2D4": 9, "DCC2D4D": 9, "DCCAX4": 9, "DCCAX4D": 9,
    "GK3D6": 13, "GK3D6N": 13, "GK3D8": 12, "GK3D8N": 12,
    "GK3D12M": 26, "GK3D12MN": 26, "GK3D18": 25, "GK3D18N": 25,
    "DCC3D8": 12, "DCC3D8D": 12,
    "CCL9": 13, "CCL12": 12, "CCL18": 26, "CCL24": 25,
    "COH2D4P": 9, "COHAX4P": 9, "COH3D6P": 13, "COH3D8P": 12,
}
_MAP3 = {4: 10, 5: 14, 6: 13, 8: 12, 10: 24, 13: 27, 15: 26, 20: 25, 27: 29}
_MAP2 = {3: 5, 4: 9, 6: 22, 8: 23, 9: 28}
_RE3 = re.compile(r"^(?:C3D|DC3D|AC3D|Q3D|EMC3D|CIN3D|COH3D|SC)(27|20|15|13|10|8|6|5|4)(?:[A-Z][A-Z0-9]*)?$")
_RE2 = re.compile(r"^(?:CPS|CPEG|CPE|CAX|CGAX|DC2D|DCAX|AC2D|COH2D|COHAX|CINPE|CINPS|CINAX|M3D|R3D|SFM3D|DS|F3D|Q2D|S)(3|4|6|8|9)(?:[A-Z][A-Z0-9]*)?$")
_RE13 = re.compile(r"^(?:B22|B32|PIPE22|PIPE32|T2D3|T3D3|DC1D3|SAX2|SAXA2|ELBOW32)[A-Z0-9]*$")
_RE12 = re.compile(r"^(?:B21|B23|B31|B33|PIPE21|PIPE31|T2D2|T3D2|DC1D2|SAX1|SAXA1|ELBOW31)[A-Z0-9]*$")

def _infer_uel_vtype(num_nodes, is_2d=False):
    n = int(num_nodes)
    if n == 1:
        return 1
    if n == 2:
        return 3
    if n == 3:
        return 5
    if n == 4:
        return 9 if is_2d else 10
    if n == 5:
        return 14
    if n == 6:
        return 22 if is_2d else 13
    if n == 8:
        return 23 if is_2d else 12
    return {9: 28, 10: 24, 13: 27, 15: 26, 18: 32, 20: 25, 27: 29}.get(n, 7 if n >= 3 else 3)

def resolve_abq_vtype(etype, num_nodes=0, is_2d=False):
    t = str(etype).strip().upper()
    if t in ABAQUS_EXACT_MAP:
        return ABAQUS_EXACT_MAP[t]
    m3 = _RE3.match(t)
    if m3:
        return _MAP3.get(int(m3.group(1)))
    m2 = _RE2.match(t)
    if m2:
        return _MAP2.get(int(m2.group(1)))
    if _RE13.match(t):
        return 21
    if _RE12.match(t):
        return 3
    if (re.match(r"^U\d+$", t) or t == "UEL") and num_nodes > 0:
        return _infer_uel_vtype(num_nodes, is_2d=is_2d)
    return None

def main():
    odb_path = sys.argv[1]
    out_npz = sys.argv[2]
    odb = openOdb(path=odb_path, readOnly=True)
    try:
        ra = odb.rootAssembly
        coords = []
        node_map = {}  # (inst_upper, label) -> gidx
        cells_flat = []
        cell_types = []
        cell_offsets = []
        elem_map = {}  # (inst_upper, label) -> cell_idx

        for inst_name, inst in ra.instances.items():
            iu = str(inst_name).upper()
            inst_is_2d = True
            for node in inst.nodes:
                gidx = len(coords)
                c = node.coordinates
                z_val = float(c[2]) if len(c) > 2 else 0.0
                if abs(z_val) > 1e-9:
                    inst_is_2d = False
                coords.append([float(c[0]), float(c[1]), z_val])
                node_map[(iu, int(node.label))] = gidx
            for el in inst.elements:
                etype = str(el.type).upper()
                vtype = resolve_abq_vtype(etype, len(el.connectivity), is_2d=inst_is_2d)
                if vtype is None:
                    continue
                nids = [node_map.get((iu, int(nl))) for nl in el.connectivity]
                if any(v is None for v in nids):
                    continue
                cidx = len(cell_types)
                elem_map[(iu, int(el.label))] = cidx
                cells_flat.extend(nids)
                cell_types.append(vtype)
                cell_offsets.append(len(cells_flat))

        nsets = {}
        def collect_nsets(prefix, container):
            for name, ns in container.items():
                key = (prefix + ":" + str(name)) if prefix else str(name)
                idx = []
                for nd in ns.nodes:
                    # OdbSet.nodes may be tuple of OdbMeshNode arrays or objects
                    seq = nd if hasattr(nd, "__iter__") and not hasattr(nd, "label") else [nd]
                    for item in seq:
                        iu = str(getattr(item, "instanceName", prefix) or "").upper()
                        g = node_map.get((iu, int(item.label)))
                        if g is not None:
                            idx.append(g)
                if idx:
                    nsets[key] = sorted(set(idx))

        collect_nsets("", ra.nodeSets)
        for inst_name, inst in ra.instances.items():
            collect_nsets(str(inst_name), inst.nodeSets)

        elsets = {}
        def collect_elsets(prefix, container):
            for name, es in container.items():
                key = (prefix + ":" + str(name)) if prefix else str(name)
                idx = []
                for el in es.elements:
                    seq = el if hasattr(el, "__iter__") and not hasattr(el, "label") else [el]
                    for item in seq:
                        iu = str(getattr(item, "instanceName", prefix) or "").upper()
                        c = elem_map.get((iu, int(item.label)))
                        if c is not None:
                            idx.append(c)
                if idx:
                    elsets[key] = sorted(set(idx))

        collect_elsets("", ra.elementSets)
        for inst_name, inst in ra.instances.items():
            collect_elsets(str(inst_name), inst.elementSets)

        surfaces = {}
        def collect_surfaces(prefix, container):
            for name, surf in container.items():
                key = (prefix + ":" + str(name)) if prefix else str(name)
                entries = []
                faces = getattr(surf, "faces", None) or []
                els = getattr(surf, "elements", None) or []
                for idx_s, el_seq in enumerate(els):
                    face_obj = faces[idx_s] if idx_s < len(faces) else None
                    ftok = str(face_obj) if face_obj is not None else ""
                    seq = el_seq if hasattr(el_seq, "__iter__") and not hasattr(el_seq, "label") else [el_seq]
                    for item in seq:
                        iu = str(getattr(item, "instanceName", prefix) or "").upper()
                        c = elem_map.get((iu, int(item.label)))
                        if c is not None:
                            entries.append([c, ftok])
                if entries:
                    surfaces[key] = entries

        collect_surfaces("", ra.surfaces)
        for inst_name, inst in ra.instances.items():
            collect_surfaces(str(inst_name), inst.surfaces)

        n_pts = len(coords)
        n_cells = len(cell_types)
        save_dict = {
            "points": np.asarray(coords, dtype=np.float32),
            "conn": np.asarray(cells_flat, dtype=np.int64),
            "offsets": np.asarray(cell_offsets, dtype=np.int64),
            "types": np.asarray(cell_types, dtype=np.int32),
        }

        steps_meta = []
        for s_name, step in odb.steps.items():
            for f_idx, frame in enumerate(step.frames):
                f_meta = {
                    "label": "%s (%d) t=%g" % (str(s_name), f_idx, float(frame.frameValue)),
                    "time": float(frame.frameValue),
                    "fields": [],
                }
                for fo_name, fo in frame.fieldOutputs.items():
                    vals = fo.values
                    if not vals:
                        continue
                    sample = vals[0]
                    cnames = [str(c) for c in (getattr(fo, "componentLabels", None) or [])]
                    v_data = getattr(sample, "data", None)
                    ncomp = len(v_data) if hasattr(v_data, "__len__") else 1
                    pos_str = str(getattr(sample, "position", "")).strip().upper()
                    if pos_str == "NODAL" or pos_str.endswith(".NODAL"):
                        arr = np.zeros((n_pts, ncomp) if ncomp > 1 else (n_pts,), dtype=np.float32)
                        for v in vals:
                            inst_obj = getattr(v, "instance", None)
                            iu = str(inst_obj.name if inst_obj is not None else "").upper()
                            g = node_map.get((iu, int(v.nodeLabel)))
                            if g is not None:
                                arr[g] = v.data
                        assoc = "point"
                    else:
                        arr = np.zeros((n_cells, ncomp) if ncomp > 1 else (n_cells,), dtype=np.float32)
                        counts = np.zeros((n_cells,), dtype=np.int32)
                        for v in vals:
                            inst_obj = getattr(v, "instance", None)
                            iu = str(inst_obj.name if inst_obj is not None else "").upper()
                            c = elem_map.get((iu, int(v.elementLabel)))
                            if c is not None:
                                arr[c] += v.data
                                counts[c] += 1
                        nz = counts > 0
                        if ncomp > 1:
                            arr[nz] /= counts[nz].astype(np.float32)[:, None]
                        else:
                            arr[nz] /= counts[nz].astype(np.float32)
                        assoc = "cell"
                    akey = "f_%d_%s" % (len(steps_meta), str(fo_name))
                    save_dict[akey] = arr
                    f_meta["fields"].append({
                        "name": str(fo_name),
                        "key": akey,
                        "association": assoc,
                        "componentNames": cnames,
                    })
                steps_meta.append(f_meta)

        meta = {
            "nsets": nsets,
            "elsets": elsets,
            "surfaces": surfaces,
            "steps": steps_meta,
        }
        save_dict["__meta_json__"] = np.asarray([json.dumps(meta)])
        np.savez(out_npz, **save_dict)
    finally:
        odb.close()

if __name__ == "__main__":
    main()
'''


def read_abaqus_odb(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read an Abaqus .odb archive via local/remote `abaqus python` runtime when available."""
    p = Path(path)
    abaqus_exe = resolve_abaqus_executable()
    if not abaqus_exe:
        info = inspect_proprietary_result(p)
        comp = info.get("companionFiles") or []
        comp_hint = (
            f" Companion open files found in folder: {', '.join(c['name'] for c in comp[:4])}."
            if comp
            else ""
        )
        raise ProprietaryFormatError(
            f"[SIMULIA Abaqus .odb] Cannot visualize offline without 'abaqus' installed: {info['guidance']}{comp_hint}"
        )

    with tempfile.TemporaryDirectory(prefix="fwb_odb_") as tmpdir:
        tmp = Path(tmpdir)
        script_path = tmp / "extract_odb.py"
        npz_path = tmp / "odb_extracted.npz"
        script_path.write_text(_ODB_EXTRACT_SCRIPT, encoding="utf-8")

        cmd = [abaqus_exe, "python", str(script_path), str(p), str(npz_path)]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        if proc.returncode != 0 or not npz_path.exists():
            detail = (proc.stderr or proc.stdout or "").strip()
            raise RuntimeError(
                f"Abaqus python (.odb) extraction failed (exit {proc.returncode}) using '{abaqus_exe}': {detail}"
            )

        with np.load(str(npz_path), allow_pickle=False) as archive:
            pts = np.asarray(archive["points"], dtype=np.float32)
            if pts.ndim == 2 and pts.shape[1] == 2:
                pts = np.column_stack([pts, np.zeros(len(pts), dtype=np.float32)])
            conn = np.asarray(archive["conn"], dtype=np.int64)
            offsets = np.asarray(archive["offsets"], dtype=np.int64)
            types = np.asarray(archive["types"], dtype=np.int32)
            meta_raw = archive["__meta_json__"].tolist()
            meta = json.loads(meta_raw[0] if isinstance(meta_raw, list) else str(meta_raw))

            all_cells: list[tuple[int, np.ndarray]] = []
            start = 0
            for ci in range(len(offsets)):
                end = int(offsets[ci])
                all_cells.append((int(types[ci]), conn[start:end]))
                start = end

            polys, lines, surf_to_cell, summary, num_vol, num_surf, surf_vol_partners = (
                extract_surface_and_wireframe_with_partners(all_cells)
            )
            q_res = compute_element_qualities(pts, all_cells)
            sicn_raw = np.asarray(q_res["sicn"], dtype=np.float32)
            ar_raw = np.asarray(q_res["aspect_ratio"], dtype=np.float32)

            groups: list[dict[str, Any]] = []
            for es_name, cell_ids in sorted((meta.get("elsets") or {}).items()):
                cset = {int(c) for c in cell_ids}
                extras = extract_cell_group_extras(all_cells, surf_to_cell, surf_vol_partners, cset)
                groups.append(
                    {
                        "category": "ELSET",
                        "name": es_name,
                        **extras,
                    }
                )

            raw_surfaces = meta.get("surfaces") or {}
            if raw_surfaces:
                surf_map = map_abaqus_element_faces_to_surface(all_cells, polys, raw_surfaces)
                for sname, s_idx in sorted(surf_map.items()):
                    if s_idx:
                        groups.append(
                            {
                                "category": "SURFACE",
                                "name": sname,
                                "kind": "element",
                                "surfaceCellIndices": s_idx,
                                "count": len(s_idx),
                            }
                        )

            for ns_name, node_ids in sorted((meta.get("nsets") or {}).items()):
                nlist = sorted(set(int(n) for n in node_ids if 0 <= int(n) < len(pts)))
                if nlist:
                    groups.append(
                        {
                            "category": "NSET",
                            "name": ns_name,
                            "kind": "node",
                            "fieldName": None,
                            "nodeIndices": nlist,
                            "count": len(nlist),
                        }
                    )

            vol_conn = conn.astype(np.int64) if include_volume else None
            vol_types = types.astype(np.int32) if include_volume else None
            vol_offsets = offsets.astype(np.int64) if include_volume else None

            warnings: list[str] = []
            timesteps: list[FemTimeStep] = []
            for s_idx, st in enumerate(meta.get("steps") or [{"label": "ODB Mesh", "time": 0.0, "fields": []}]):
                fields: dict[str, FemField] = {}
                raw_vol_fields: dict[str, np.ndarray] = {}
                for fspec in st.get("fields", []):
                    fname = str(fspec["name"])
                    akey = str(fspec["key"])
                    if akey not in archive.files:
                        continue
                    arr = np.asarray(archive[akey], dtype=np.float32)
                    assoc = "point" if fspec.get("association") == "point" else "cell"
                    if assoc == "cell" and len(surf_to_cell) > 0 and len(arr) == len(all_cells):
                        raw_vol_fields[fname] = arr
                        arr = arr[surf_to_cell]
                    fields[fname] = FemField(
                        name=fname,
                        association=assoc,  # type: ignore[arg-type]
                        data=arr,
                        component_names=[str(c) for c in fspec.get("componentNames", [])],
                        provenance="raw",
                        source_name=fname,
                    )
                if all_cells:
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
                    if include_volume:
                        raw_vol_fields["Quality_SICN"] = sicn_raw
                        raw_vol_fields["Quality_AspectRatio"] = ar_raw

                append_derived_von_mises(fields, raw_vol_fields if include_volume else None, warnings)
                # Abaqus stores Cauchy stress tensors under short name 'S'
                if "S" in fields and fields["S"].num_components in (6, 9) and not any("mises" in k.lower() for k in fields):
                    from ..derived import compute_von_mises

                    s_fld = fields["S"]
                    fields["S_VonMises"] = FemField(
                        name="S_VonMises",
                        association=s_fld.association,
                        data=compute_von_mises(s_fld.data, component_names=s_fld.component_names),
                        component_names=["VonMises"],
                        provenance="derived",
                        source_name="S",
                    )
                    if include_volume and "S" in raw_vol_fields:
                        raw_vol_fields["S_VonMises"] = compute_von_mises(
                            raw_vol_fields["S"], component_names=s_fld.component_names
                        )
                timesteps.append(
                    FemTimeStep(
                        step_index=s_idx,
                        time_value=float(st.get("time", float(s_idx))),
                        label=str(st.get("label", f"Frame {s_idx}")),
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
                )

    return FemDataset(
        source_path=str(p),
        format_name="odb",
        solver_hint="abaqus",
        groups=groups,
        timesteps=timesteps,
        warnings=list(dict.fromkeys(warnings)),
        metadata={"abaqusExecutable": abaqus_exe, "qualityStats": q_res["stats"]},
    )
