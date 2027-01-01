"""Pure-Python Abaqus .inp mesh/set/assembly reader (no Abaqus license required)."""

from __future__ import annotations

import math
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

_ABAQUS_EXACT_TO_VTK: dict[str, tuple[int, int]] = {
    "MASS": (1, 1), "ROTARYI": (1, 1), "SPRING1": (1, 1), "DASHPOT1": (1, 1),
    "HEATCAP": (1, 1), "AC1D1": (1, 1), "JOINTC": (1, 1), "PC3D": (1, 1),
    "SPRINGA": (3, 2), "SPRING2": (3, 2), "DASHPOTA": (3, 2), "DASHPOT2": (3, 2),
    "GAPUNI": (3, 2), "FRAME2D": (3, 2), "FRAME3D": (3, 2), "ITSCYL": (3, 2),
    "FLUID2": (3, 2), "FP2D2": (3, 2), "FP3D2": (3, 2),
    "RB2D2": (3, 2), "R2D2": (3, 2), "RAX2": (3, 2), "CONN2D2": (3, 2), "CONN3D2": (3, 2),
    "GK3D2": (3, 2), "GK3D2N": (3, 2), "GK2D2": (3, 2), "GK2D2N": (3, 2),
    "DCC1D2": (3, 2), "DCC1D2D": (3, 2),
    "MAX1": (3, 2), "MGAX1": (3, 2), "SFMAX1": (3, 2), "SFMGAX1": (3, 2),
    "MAX2": (21, 3), "MGAX2": (21, 3), "SFMAX2": (21, 3), "SFMGAX2": (21, 3),
    "STRI3": (5, 3), "STRI65": (22, 6),
    "GK3D4L": (9, 4), "GK3D4LN": (9, 4), "GKPS4": (9, 4), "GKPS4N": (9, 4), "GKPE4": (9, 4), "GKPE4N": (9, 4), "GKAX4": (9, 4), "GKAX4N": (9, 4),
    "GK3D6L": (9, 6), "GK3D6LN": (9, 6), "GKPS6": (9, 6), "GKPS6N": (9, 6), "GKPE6": (9, 6), "GKPE6N": (9, 6), "GKAX6": (9, 6), "GKAX6N": (9, 6),
    "DCC2D4": (9, 4), "DCC2D4D": (9, 4), "DCCAX4": (9, 4), "DCCAX4D": (9, 4),
    "GK3D6": (13, 6), "GK3D6N": (13, 6), "GK3D8": (12, 8), "GK3D8N": (12, 8),
    "GK3D12M": (26, 12), "GK3D12MN": (26, 12), "GK3D18": (25, 18), "GK3D18N": (25, 18),
    "DCC3D8": (12, 8), "DCC3D8D": (12, 8),
    "CCL9": (13, 9), "CCL12": (12, 12), "CCL18": (26, 18), "CCL24": (25, 24),
    "CIN3D8": (12, 8), "CIN3D12R": (26, 12), "CIN3D18R": (25, 18),
    "COH2D4P": (9, 6), "COHAX4P": (9, 6), "COH3D6P": (13, 9), "COH3D8P": (12, 12),
}

_ABAQUS_3D_NODE_MAP: dict[int, int] = {
    4: 10, 5: 14, 6: 13, 8: 12, 10: 24, 13: 27, 15: 26, 20: 25, 27: 29,
}
_ABAQUS_2D_NODE_MAP: dict[int, int] = {
    3: 5, 4: 9, 6: 22, 8: 23, 9: 28,
}
_RE_ABAQUS_3D = re.compile(r"^(?:C3D|DC3D|AC3D|Q3D|EMC3D|CIN3D|COH3D|SC)(27|20|15|13|10|8|6|5|4)(?:[A-Z][A-Z0-9]*)?$")
_RE_ABAQUS_2D = re.compile(
    r"^(?:CPS|CPEG|CPE|CAX|CGAX|DC2D|DCAX|AC2D|COH2D|COHAX|CINPE|CINPS|CINAX|M3D|R3D|SFM3D|DS|F3D|Q2D|S)(3|4|6|8|9)(?:[A-Z][A-Z0-9]*)?$"
)
_RE_ABAQUS_1D3 = re.compile(r"^(?:B22|B32|PIPE22|PIPE32|T2D3|T3D3|DC1D3|SAX2|SAXA2|ELBOW32)[A-Z0-9]*$")
_RE_ABAQUS_1D2 = re.compile(r"^(?:B21|B23|B31|B33|PIPE21|PIPE31|T2D2|T3D2|DC1D2|SAX1|SAXA1|ELBOW31)[A-Z0-9]*$")


def resolve_abaqus_element_type(raw_type: str) -> tuple[int, int] | None:
    """Resolve any standard Abaqus 0D/1D/2D/3D element type name to (vtk_type, expected_nodes)."""
    t = raw_type.strip().upper()
    if not t:
        return None
    if t in _ABAQUS_EXACT_TO_VTK:
        return _ABAQUS_EXACT_TO_VTK[t]
    m3 = _RE_ABAQUS_3D.match(t)
    if m3:
        n = int(m3.group(1))
        vt = _ABAQUS_3D_NODE_MAP.get(n)
        if vt is not None:
            return vt, n
    m2 = _RE_ABAQUS_2D.match(t)
    if m2:
        n = int(m2.group(1))
        vt = _ABAQUS_2D_NODE_MAP.get(n)
        if vt is not None:
            return vt, n
    if _RE_ABAQUS_1D3.match(t):
        return 21, 3
    if _RE_ABAQUS_1D2.match(t):
        return 3, 2
    return None

def _normalize_collapsed_abaqus_cell(vtype: int, nids: list[int]) -> tuple[int, list[int]]:
    """Deduplicate degenerate/collapsed Abaqus linear hex/wedge/quad and crack-tip quadratic quad cells."""
    if vtype == 23 and len(nids) >= 4:
        corners: list[int] = []
        for nid in nids[:4]:
            if nid not in corners:
                corners.append(nid)
        if len(corners) == 3:
            return 5, corners
        return vtype, nids
    if vtype not in (12, 13, 9):
        return vtype, nids
    unique: list[int] = []
    for nid in nids:
        if nid not in unique:
            unique.append(nid)
    if len(unique) == len(nids):
        return vtype, nids
    if vtype == 12:
        if len(unique) == 4:
            return 10, unique
        if len(unique) == 5:
            for f in ((0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
                base = [nids[idx] for idx in f]
                if len(set(base)) == 4:
                    apex = [u for u in unique if u not in base]
                    if apex:
                        return 14, base + [apex[0]]
            return 14, unique
        if len(unique) == 6:
            return 13, unique
    elif vtype == 13:
        if len(unique) == 4:
            return 10, unique
        if len(unique) == 5:
            for f in ((0, 1, 4, 3), (1, 2, 5, 4), (2, 0, 3, 5)):
                base = [nids[idx] for idx in f]
                if len(set(base)) == 4:
                    apex = [u for u in unique if u not in base]
                    if apex:
                        return 14, base + [apex[0]]
            return 14, unique
    elif vtype == 9 and len(unique) == 3:
        return 5, unique
    return vtype, nids


def _infer_user_element_vtk_type(num_nodes: int, coords_dim: int) -> int:
    is_2d = coords_dim == 2
    mapping = {
        1: 1,
        2: 3,
        3: 5,
        4: 9 if is_2d else 10,
        5: 14,
        6: 22 if is_2d else 13,
        8: 23 if is_2d else 12,
        9: 28,
        10: 24,
        13: 27,
        15: 26,
        18: 32,
        20: 25,
        27: 29,
    }
    return mapping.get(num_nodes, 7 if num_nodes >= 3 else 3)


def _parse_abaqus_float(token: str) -> float:
    return float(re.sub(r"[dD](?=[+-]?\d)", "e", token.strip()))


# Standard Abaqus element local face corner-node indices -> canonical sorted key lookup
_ABAQUS_FACE_NODES: dict[int, dict[str, tuple[int, ...]]] = {
    # Hexahedron (C3D8 / C3D20)
    12: {
        "S1": (0, 1, 2, 3),
        "S2": (4, 5, 6, 7),
        "S3": (0, 1, 5, 4),
        "S4": (1, 2, 6, 5),
        "S5": (2, 3, 7, 6),
        "S6": (3, 0, 4, 7),
    },
    # Wedge / Prism (C3D6 / C3D15)
    13: {
        "S1": (0, 1, 2),
        "S2": (3, 4, 5),
        "S3": (0, 1, 4, 3),
        "S4": (1, 2, 5, 4),
        "S5": (2, 0, 3, 5),
    },
    # Tetrahedron (C3D4 / C3D10)
    10: {
        "S1": (0, 1, 2),
        "S2": (0, 1, 3),
        "S3": (1, 2, 3),
        "S4": (2, 0, 3),
    },
    # Pyramid (C3D5)
    14: {
        "S1": (0, 1, 2, 3),
        "S2": (0, 1, 4),
        "S3": (1, 2, 4),
        "S4": (2, 3, 4),
        "S5": (3, 0, 4),
    },
}
_ABAQUS_FACE_NODES[25] = _ABAQUS_FACE_NODES[12]
_ABAQUS_FACE_NODES[29] = _ABAQUS_FACE_NODES[12]
_ABAQUS_FACE_NODES[26] = _ABAQUS_FACE_NODES[13]
_ABAQUS_FACE_NODES[24] = _ABAQUS_FACE_NODES[10]
_ABAQUS_FACE_NODES[27] = _ABAQUS_FACE_NODES[14]


def map_abaqus_element_faces_to_surface(
    all_cells: list[tuple[int, np.ndarray]],
    polys: np.ndarray,
    raw_surfaces: dict[str, list[tuple[int, str] | list[Any]]],
) -> dict[str, list[int]]:
    """Map Abaqus (cell_idx, S1..S6/SPOS) pairs onto exact outer surface polygon indices."""
    if len(polys) == 0 or not raw_surfaces:
        return {}

    poly_face_lookup: dict[tuple[int, ...], list[int]] = {}
    p_ptr = 0
    s_idx = 0
    p_arr = np.asarray(polys, dtype=np.int64)
    while p_ptr < len(p_arr):
        nv = int(p_arr[p_ptr])
        if nv <= 0 or p_ptr + 1 + nv > len(p_arr):
            break
        key = tuple(sorted(int(v) for v in p_arr[p_ptr + 1 : p_ptr + 1 + nv]))
        poly_face_lookup.setdefault(key, []).append(s_idx)
        p_ptr += 1 + nv
        s_idx += 1

    out: dict[str, list[int]] = {}
    for sname, pairs in raw_surfaces.items():
        matched: set[int] = set()
        for pair in pairs:
            ci = int(pair[0])
            ftok = str(pair[1]).strip().upper()
            if ftok.startswith("FACE") and ftok[4:].isdigit():
                ftok = f"S{ftok[4:]}"
            if ci < 0 or ci >= len(all_cells):
                continue
            vtype, nodes = all_cells[ci]
            face_tbl = _ABAQUS_FACE_NODES.get(vtype)
            if face_tbl and ftok in face_tbl:
                loc = face_tbl[ftok]
                if max(loc) < len(nodes):
                    fkey = tuple(sorted(int(nodes[k]) for k in loc))
                    matched.update(poly_face_lookup.get(fkey, ()))
            elif vtype in (5, 9, 22, 23, 28, 34):
                nc = 3 if vtype in (5, 22, 34) else 4
                fkey = tuple(sorted(int(v) for v in nodes[:nc]))
                matched.update(poly_face_lookup.get(fkey, ()))
            elif not ftok and face_tbl:
                for loc in face_tbl.values():
                    if max(loc) < len(nodes):
                        fkey = tuple(sorted(int(nodes[k]) for k in loc))
                        matched.update(poly_face_lookup.get(fkey, ()))
        out[sname] = sorted(matched)
    return out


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
        "surfaces": {},    # surf_name -> (type, [(ref, face_tok), ...])
    }

    instances: list[dict[str, Any]] = []
    materials: list[dict[str, Any]] = []
    raw_boundaries: list[tuple[str, str]] = []
    raw_cloads: list[tuple[str, int, float]] = []
    unsupported_kws: set[str] = set()
    in_assembly = False
    active_instance: dict[str, Any] | None = None
    user_elements: dict[str, tuple[int, int]] = {}

    i = 0
    n_lines = len(lines)
    while i < n_lines:
        raw_line = lines[i].strip()
        i += 1
        if not raw_line or raw_line.startswith("**"):
            continue
        if not raw_line.startswith("*"):
            continue

        # Join Abaqus multi-line keyword continuations (lines ending with ',')
        while raw_line.endswith(",") and i < n_lines:
            next_trim = lines[i].strip()
            if not next_trim or next_trim.startswith("**"):
                i += 1
                continue
            if next_trim.startswith("*"):
                break
            raw_line = raw_line + " " + next_trim
            i += 1

        kw, params = _parse_keyword_line(raw_line)

        if kw == "USER ELEMENT":
            utype = params.get("TYPE", "").strip().upper()
            try:
                unodes = int(params.get("NODES", "0"))
            except ValueError:
                unodes = 0
            try:
                ucoords = int(params.get("COORDINATES", "3")) or 3
            except ValueError:
                ucoords = 3
            if utype and unodes > 0:
                user_elements[utype] = (unodes, ucoords)
            continue

        if kw == "PART":
            current_part_name = params.get("NAME", "PART_1")
            parts.setdefault(current_part_name, {"nodes": {}, "elements": [], "nsets": {}, "elsets": {}, "surfaces": {}})
            continue
        if kw == "END PART":
            current_part_name = "__GLOBAL__"
            continue
        if kw == "ASSEMBLY":
            in_assembly = True
            current_part_name = "__ASSEMBLY__"
            parts.setdefault(current_part_name, {"nodes": {}, "elements": [], "nsets": {}, "elsets": {}, "surfaces": {}})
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
                trans_lines.append([_parse_abaqus_float(x) for x in dl.split(",") if x.strip()])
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
                vals = [_parse_abaqus_float(x) for x in dl.split(",") if x.strip()]
                if len(vals) >= 3:
                    nid = int(vals[0])
                    xyz = [vals[1], vals[2], vals[3] if len(vals) >= 4 else 0.0]
                    target["nodes"][nid] = xyz
                    if nset_name:
                        target["nsets"].setdefault(nset_name, set()).add(nid)
            continue

        if kw == "ELEMENT":
            abq_type = params.get("TYPE", "C3D4").strip().upper()
            resolved_elem = resolve_abaqus_element_type(abq_type)
            elset_name = params.get("ELSET", "")
            target = parts[current_part_name]

            if resolved_elem is None and (re.match(r"^U\d+$", abq_type) or abq_type == "UEL" or abq_type in user_elements):
                if abq_type in user_elements:
                    unodes, ucoords = user_elements[abq_type]
                    resolved_elem = (_infer_user_element_vtk_type(unodes, ucoords), unodes)
                else:
                    probe_idx = i
                    probe_ints: list[int] = []
                    while probe_idx < n_lines and not lines[probe_idx].strip().startswith("*"):
                        pl = lines[probe_idx].strip()
                        probe_idx += 1
                        if not pl or pl.startswith("**"):
                            continue
                        for tok in pl.rstrip(",").split(","):
                            tok = tok.strip()
                            if tok:
                                try:
                                    probe_ints.append(int(tok))
                                except ValueError:
                                    pass
                        if not pl.endswith(",") and len(probe_ints) >= 2:
                            break
                    if len(probe_ints) >= 2:
                        inferred_n = len(probe_ints) - 1
                        is_planar_2d = bool(target["nodes"]) and all(
                            abs(xyz[2]) <= 1e-9 for xyz in target["nodes"].values()
                        )
                        resolved_elem = (_infer_user_element_vtk_type(inferred_n, 2 if is_planar_2d else 3), inferred_n)

            if resolved_elem is None:
                warnings.append(f"Unsupported Abaqus element TYPE={abq_type}; skipped.")
                while i < n_lines and not lines[i].strip().startswith("*"):
                    i += 1
                continue
            vtype, expected_n = resolved_elem

            buf_ints: list[int] = []
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                vals = []
                for x in dl.rstrip(",").split(","):
                    x = x.strip()
                    if x:
                        try:
                            vals.append(int(x))
                        except ValueError:
                            pass
                buf_ints.extend(vals)
                while len(buf_ints) >= 1 + expected_n:
                    eid = buf_ints[0]
                    raw_nids = buf_ints[1 : 1 + expected_n]
                    buf_ints = buf_ints[1 + expected_n :]
                    norm_type, norm_nids = _normalize_collapsed_abaqus_cell(vtype, raw_nids)
                    target["elements"].append((eid, norm_type, norm_nids, elset_name))
                    if elset_name:
                        target["elsets"].setdefault(elset_name, set()).add(eid)
            continue

        if kw in ("NSET", "ELSET"):
            set_name = params.get(kw, "SET")
            is_gen = "GENERATE" in params
            inst_ref = params.get("INSTANCE", "").strip()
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
                    ids_iter = range(start_id, end_id + 1, max(1, step))
                    if inst_ref:
                        s.update(f"{inst_ref.upper()}.{val}" for val in ids_iter)
                    else:
                        s.update(ids_iter)
                else:
                    for tok in tokens:
                        if tok.isdigit():
                            s.add(f"{inst_ref.upper()}.{tok}" if inst_ref else int(tok))
                        elif inst_ref and "." not in tok:
                            s.add(f"{inst_ref.upper()}.{tok.upper()}")
            continue

        if kw == "SURFACE":
            surf_name = params.get("NAME", "SURFACE")
            surf_type = params.get("TYPE", "ELEMENT").upper()
            target = parts[current_part_name]
            entries: list[tuple[str, str]] = []
            while i < n_lines and not lines[i].strip().startswith("*"):
                dl = lines[i].strip()
                i += 1
                if not dl or dl.startswith("**"):
                    continue
                toks = [x.strip() for x in dl.rstrip(",").split(",") if x.strip()]
                if toks:
                    entries.append((toks[0], toks[1] if len(toks) > 1 else ""))
            target.setdefault("surfaces", {})[surf_name] = (surf_type, entries)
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
                vals = [_parse_abaqus_float(x) for x in dl.split(",") if x.strip()]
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
                        dof = int(_parse_abaqus_float(toks[1]))
                        mag = _parse_abaqus_float(toks[2])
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
    node_labels: list[int] = []
    all_cells: list[tuple[int, np.ndarray]] = []
    elem_labels: list[int] = []
    cell_elset_ids: list[int] = []
    cell_part_ids: list[int] = []
    elset_name_to_id: dict[str, int] = {}
    groups: list[dict[str, Any]] = []
    node_lookup: dict[str, int] = {}
    nset_lookup: dict[str, list[int]] = {}
    elset_lookup: dict[str, list[int]] = {}
    elem_id_lookup: dict[str, int] = {}
    group_elem_indices: dict[tuple[str, str], set[int]] = {}
    raw_elem_surfaces: dict[str, list[tuple[int, str]]] = {}

    def add_mesh_block(part_data: dict[str, Any], part_idx: int, inst_label: str, trans: tuple[float, float, float] = (0, 0, 0), rot: Any = None) -> None:
        nonlocal all_pts_chunks
        nodes_dict: dict[int, list[float]] = part_data["nodes"]
        nid_to_idx: dict[int, int] = {}
        if nodes_dict:
            pt_offset = sum(len(c) for c in all_pts_chunks)
            sorted_nids = sorted(nodes_dict.keys())
            nid_to_idx = {nid: pt_offset + idx for idx, nid in enumerate(sorted_nids)}
            coords = np.array([nodes_dict[nid] for nid in sorted_nids], dtype=np.float64)
            coords = _apply_instance_transform(coords, trans, rot)
            all_pts_chunks.append(coords.astype(np.float32))
            node_labels.extend(sorted_nids)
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
                if isinstance(eid, int):
                    eid_to_elset_id[eid] = es_id
                    eid_to_elset_names.setdefault(eid, []).append(full_name)
                elif isinstance(eid, str) and eid in elem_id_lookup:
                    cidx = elem_id_lookup[eid]
                    group_elem_indices.setdefault(("ELSET", full_name), set()).add(cidx)
                    elset_lookup.setdefault(full_name.upper(), []).append(cidx)
                    elset_lookup.setdefault(es_name.upper(), []).append(cidx)

        for nset_name, nid_set in part_data["nsets"].items():
            full_ns = f"{inst_label}:{nset_name}" if inst_label else nset_name
            g_indices_set: set[int] = set()
            for ref_n in nid_set:
                if isinstance(ref_n, int):
                    if ref_n in nid_to_idx:
                        g_indices_set.add(nid_to_idx[ref_n])
                    elif str(ref_n) in node_lookup:
                        g_indices_set.add(node_lookup[str(ref_n)])
                elif isinstance(ref_n, str):
                    if ref_n in node_lookup:
                        g_indices_set.add(node_lookup[ref_n])
                    elif ref_n in nset_lookup:
                        g_indices_set.update(nset_lookup[ref_n])
            g_indices = sorted(g_indices_set)
            if g_indices:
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

        local_eid_to_cell: dict[int, int] = {}
        for eid, vtype, nids, inline_es in part_data["elements"]:
            if not all(nid in nid_to_idx for nid in nids):
                continue
            mapped = np.array([nid_to_idx[nid] for nid in nids], dtype=np.int64)
            cell_idx = len(all_cells)
            all_cells.append((vtype, mapped))
            elem_labels.append(eid)
            local_eid_to_cell[eid] = cell_idx
            elem_id_lookup.setdefault(str(eid), cell_idx)
            if inst_label:
                elem_id_lookup[f"{inst_label.upper()}.{eid}"] = cell_idx
            for es_full in eid_to_elset_names.get(eid, ()):
                group_elem_indices.setdefault(("ELSET", es_full), set()).add(cell_idx)
                elset_lookup.setdefault(es_full.upper(), []).append(cell_idx)
                short_es = es_full.split(":")[-1].upper()
                if inst_label:
                    elset_lookup.setdefault(f"{inst_label.upper()}.{short_es}", []).append(cell_idx)
                else:
                    elset_lookup.setdefault(short_es, []).append(cell_idx)
            es_id = eid_to_elset_id.get(eid, 0)
            if inst_label:
                group_elem_indices.setdefault(("PART", inst_label), set()).add(cell_idx)
            cell_elset_ids.append(es_id)
            cell_part_ids.append(part_idx)

        for sname, (stype, sentries) in (part_data.get("surfaces") or {}).items():
            full_sn = f"{inst_label}:{sname}" if inst_label and inst_label != "ASSEMBLY" else sname
            if stype == "NODE":
                s_nodes: set[int] = set()
                for ref, _ in sentries:
                    rk = f"{inst_label.upper()}.{ref.upper()}" if inst_label else ref.upper()
                    if rk in nset_lookup:
                        s_nodes.update(nset_lookup[rk])
                    elif ref.upper() in nset_lookup:
                        s_nodes.update(nset_lookup[ref.upper()])
                    elif ref.isdigit() and int(ref) in nid_to_idx:
                        s_nodes.add(nid_to_idx[int(ref)])
                    elif ref.upper() in node_lookup:
                        s_nodes.add(node_lookup[ref.upper()])
                if s_nodes:
                    groups.append(
                        {
                            "category": "SURFACE",
                            "name": full_sn,
                            "kind": "node",
                            "fieldName": None,
                            "nodeIndices": sorted(s_nodes),
                            "count": len(s_nodes),
                        }
                    )
            else:
                pairs: list[tuple[int, str]] = []
                for ref, ftok in sentries:
                    rk = f"{inst_label.upper()}.{ref.upper()}" if inst_label else ref.upper()
                    ru = ref.upper()
                    cids = (
                        [local_eid_to_cell[int(ref)]]
                        if ref.isdigit() and int(ref) in local_eid_to_cell
                        else [elem_id_lookup[ru]]
                        if ru in elem_id_lookup
                        else elset_lookup.get(rk)
                        or elset_lookup.get(f"{inst_label}:{ref}".upper() if inst_label else ru)
                        or elset_lookup.get(ru)
                        or []
                    )
                    for ci in cids:
                        pairs.append((ci, ftok))
                if pairs:
                    raw_elem_surfaces.setdefault(full_sn, []).extend(pairs)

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
    if any(parts["__GLOBAL__"][k] for k in ("nodes", "elements", "nsets", "elsets", "surfaces")):
        add_mesh_block(parts["__GLOBAL__"], 0, "")
    if "__ASSEMBLY__" in parts and any(
        parts["__ASSEMBLY__"][k] for k in ("nodes", "elements", "nsets", "elsets", "surfaces")
    ):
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

    if raw_elem_surfaces:
        surf_map = map_abaqus_element_faces_to_surface(all_cells, polys, raw_elem_surfaces)
        for sname, s_idx in surf_map.items():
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
        original_node_ids=(
            np.asarray([int(v) if 0 < int(v) <= 0xFFFFFFFF else 0 for v in node_labels], dtype=np.uint32)
            if node_labels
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
    ds = FemDataset(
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
    dat_cand = p.with_suffix(".dat")
    if dat_cand.is_file():
        from .dat_reader import attach_abaqus_dat_results

        attach_abaqus_dat_results(ds, dat_cand, node_labels, elem_labels, surf_to_cell)
    return ds
