"""Pure-Python readers for Abaqus ASCII .fil results and CalculiX .frd results (Zero-Abaqus)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import numpy as np

from ..derived import compute_von_mises
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import extract_surface_and_wireframe_flat
from .inp_reader import _normalize_collapsed_abaqus_cell, resolve_abaqus_element_type

_FRD_TO_VTK: dict[int, tuple[int, int]] = {
    1: (12, 8),
    2: (13, 6),
    3: (10, 4),
    4: (25, 20),
    5: (26, 15),
    6: (24, 10),
    7: (5, 3),
    8: (22, 6),
    9: (9, 4),
    10: (23, 8),
    11: (3, 2),
    12: (21, 3),
}


def _build_results_dataset(
    source_path: str,
    fmt: str,
    nodes: dict[int, tuple[float, float, float]],
    elements: list[tuple[int, int, list[int]]],
    steps: list[dict[str, Any]],
    warnings: list[str],
) -> FemDataset:
    sorted_nids = sorted(nodes.keys())
    nid_to_idx = {nid: idx for idx, nid in enumerate(sorted_nids)}
    pts = np.zeros((len(sorted_nids), 3), dtype=np.float32)
    for idx, nid in enumerate(sorted_nids):
        pts[idx] = nodes[nid]

    valid_elems = [(eid, vt, nids) for eid, vt, nids in elements if all(n in nid_to_idx for n in nids)]
    eid_to_cidx = {eid: ci for ci, (eid, _, _) in enumerate(valid_elems)}
    conn_list: list[int] = []
    offsets_list: list[int] = []
    types_list: list[int] = []
    for _eid, vt, nids in valid_elems:
        conn_list.extend(nid_to_idx[n] for n in nids)
        offsets_list.append(len(conn_list))
        types_list.append(vt)

    conn = np.asarray(conn_list, dtype=np.int64)
    offsets = np.asarray(offsets_list, dtype=np.int64)
    types = np.asarray(types_list, dtype=np.int32)
    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe_flat(conn, offsets, types)

    effective_steps = steps if steps else [{"time": 0.0, "label": "t = 0", "fields": {}, "cell_fields": {}}]
    timesteps: list[FemTimeStep] = []
    for s_idx, st in enumerate(effective_steps):
        fields: dict[str, FemField] = {}
        for fname, fspec in st.get("fields", {}).items():
            cnames: list[str] = fspec["comp_names"]
            n_comp = len(cnames)
            arr = np.zeros((len(sorted_nids), n_comp), dtype=np.float32)
            for nid, vals in fspec["values"].items():
                p_idx = nid_to_idx.get(nid)
                if p_idx is None:
                    continue
                k = min(n_comp, len(vals))
                arr[p_idx, :k] = vals[:k]
            fields[fname] = FemField(
                name=fname,
                association="point",
                data=arr[:, 0] if n_comp == 1 else arr,
                component_names=cnames,
                provenance="raw",
                source_name=fname,
            )

        for fname, cf in st.get("cell_fields", {}).items():
            cnames = cf["comp_names"]
            n_comp = len(cnames)
            carr = np.zeros((len(valid_elems), n_comp), dtype=np.float32)
            for eid, s_vec in cf["sums"].items():
                ci = eid_to_cidx.get(eid)
                cnt = cf["counts"].get(eid, 1)
                if ci is None or cnt <= 0:
                    continue
                carr[ci] = np.asarray(s_vec[:n_comp], dtype=np.float32) / float(cnt)
            out_arr = carr[surf_to_cell] if surf_to_cell.size > 0 and len(valid_elems) > 0 else carr
            fields[fname] = FemField(
                name=fname,
                association="cell",
                data=out_arr[:, 0] if n_comp == 1 else out_arr,
                component_names=cnames,
                provenance="raw",
                source_name=fname,
            )

        has_vm = any("mises" in fn.lower() for fn in fields)
        if not has_vm:
            for fname, fld in list(fields.items()):
                if not re.match(r"^(?:s|stress|sigm)", fname, re.IGNORECASE):
                    continue
                if fld.data.ndim == 2 and fld.data.shape[1] in (4, 6):
                    vm = compute_von_mises(fld.data, component_names=fld.component_names, ordering="auto")
                    fields[f"{fname}_VonMises"] = FemField(
                        name=f"{fname}_VonMises",
                        association=fld.association,
                        data=vm,
                        component_names=["VonMises"],
                        provenance="derived",
                        source_name=fname,
                    )

        timesteps.append(
            FemTimeStep(
                step_index=s_idx,
                time_value=float(st["time"]),
                label=str(st["label"]),
                points=pts,
                polys=polys,
                lines=lines,
                num_volume_cells=num_vol,
                num_surface_cells=num_surf,
                cell_types_summary=summary,
                fields=fields,
            )
        )

    return FemDataset(
        source_path=source_path,
        format_name=fmt,
        solver_hint="abaqus",
        warnings=list(dict.fromkeys(warnings)),
        timesteps=timesteps,
    )


def read_calculix_frd(path: str | Path) -> FemDataset:
    """Read a CalculiX .frd ASCII results file into FemDataset."""
    p = Path(path)
    with p.open("rb") as fh:
        head_bytes = fh.read(4096)
    if b"\x00" in head_bytes:
        raise ValueError(
            f"CalculiX .frd file '{p.name}' appears to be binary (NUL bytes detected). Export ASCII .frd results."
        )
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
    n_lines = len(lines)
    warnings: list[str] = []
    nodes: dict[int, tuple[float, float, float]] = {}
    elements: list[tuple[int, int, list[int]]] = []
    steps: list[dict[str, Any]] = []
    step_map: dict[str, int] = {}

    i = 0
    while i < n_lines:
        raw = lines[i]
        i += 1
        if not raw.strip():
            continue
        if re.match(r"^\s*2C", raw, re.IGNORECASE):
            while i < n_lines:
                dl = lines[i]
                i += 1
                if dl.strip().startswith("-3"):
                    break
                if not dl.startswith(" -1"):
                    continue
                try:
                    nid = int(dl[3:13].strip())
                    x = float(dl[13:25].strip())
                    y = float(dl[25:37].strip())
                    z = float(dl[37:49].strip()) if len(dl) >= 49 and dl[37:49].strip() else 0.0
                    nodes[nid] = (x, y, z)
                except ValueError:
                    toks = dl.strip().split()
                    if len(toks) >= 4:
                        try:
                            nodes[int(toks[1])] = (
                                float(toks[2]),
                                float(toks[3]),
                                float(toks[4]) if len(toks) >= 5 else 0.0,
                            )
                        except ValueError:
                            pass
        elif re.match(r"^\s*3C", raw, re.IGNORECASE):
            while i < n_lines:
                dl = lines[i]
                i += 1
                if dl.strip().startswith("-3"):
                    break
                if not dl.startswith(" -1"):
                    continue
                hdr = dl.strip().split()
                if len(hdr) < 3:
                    continue
                try:
                    eid = int(hdr[1])
                    ccx_type = int(hdr[2])
                except ValueError:
                    continue
                raw_nids: list[int] = []
                while i < n_lines and lines[i].startswith(" -2"):
                    for t in lines[i][3:].split():
                        try:
                            raw_nids.append(int(t))
                        except ValueError:
                            pass
                    i += 1
                spec = _FRD_TO_VTK.get(ccx_type)
                if spec is None:
                    warnings.append(f"Unsupported CalculiX .frd element type {ccx_type}; skipped.")
                    continue
                vt, exp_n = spec
                if len(raw_nids) >= exp_n:
                    n_vt, n_nids = _normalize_collapsed_abaqus_cell(vt, raw_nids[:exp_n])
                    elements.append((eid, n_vt, n_nids))
        elif re.match(r"^\s*100C", raw, re.IGNORECASE):
            fmt_code = raw[70:76].strip() if len(raw) >= 75 else ""
            if fmt_code in ("2", "3"):
                raise ValueError(
                    f"CalculiX .frd file '{p.name}' uses binary result format (code {fmt_code}). Only ASCII .frd (code 1) is supported."
                )
            t_val = float(len(steps))
            parsed_ok = False
            if len(raw) >= 24 and raw[12:24].strip():
                try:
                    t_val = float(raw[12:24].strip())
                    parsed_ok = True
                except ValueError:
                    pass
            if not parsed_ok:
                toks = raw.strip().split()
                if len(toks) >= 3:
                    try:
                        t_val = float(toks[2])
                    except ValueError:
                        pass
            skey = f"{t_val:.6e}"
            if skey not in step_map:
                step_map[skey] = len(steps)
                steps.append({"time": t_val, "label": f"t = {t_val}", "fields": {}, "cell_fields": {}})
            st = steps[step_map[skey]]
            fname = "Field"
            cnames: list[str] = []
            vmap: dict[int, list[float]] = {}
            while i < n_lines:
                dl = lines[i]
                i += 1
                if dl.strip().startswith("-3"):
                    break
                if dl.startswith(" -4"):
                    ft = dl.strip().split()
                    if len(ft) >= 2:
                        fname = ft[1]
                elif dl.startswith(" -5"):
                    ft = dl.strip().split()
                    if len(ft) >= 2 and ft[1].upper() != "ALL":
                        cnames.append(ft[1])
                elif dl.startswith(" -1"):
                    try:
                        nid = int(dl[3:13].strip())
                        vals = []
                        for col in range(13, len(dl), 12):
                            seg = dl[col : col + 12].strip()
                            if not seg:
                                break
                            vals.append(float(seg))
                        if vals:
                            vmap[nid] = vals
                    except ValueError:
                        ft = dl.strip().split()
                        if len(ft) >= 3:
                            try:
                                vmap[int(ft[1])] = [float(x) for x in ft[2:]]
                            except ValueError:
                                pass
            if vmap:
                n_comp = len(cnames) if cnames else len(next(iter(vmap.values())))
                final_names = cnames if len(cnames) == n_comp else [f"C{k}" for k in range(n_comp)]
                st["fields"][fname] = {"comp_names": final_names, "values": vmap}

    if not nodes:
        raise ValueError(
            f"No valid CalculiX .frd nodal blocks (2C) found in '{p.name}'. Verify the file is a non-empty ASCII .frd results deck."
        )

    return _build_results_dataset(str(p), "frd", nodes, elements, steps, warnings)


def _iter_fil_ascii_records(text: str):
    """Stream Abaqus ASCII .fil records one at a time (O(single_record) working memory)."""
    n = len(text)
    pos = 0

    def read_chars(count: int) -> str:
        nonlocal pos
        chunks: list[str] = []
        got = 0
        while pos < n and got < count:
            ch = text[pos]
            pos += 1
            if ch in ("\r", "\n"):
                continue
            chunks.append(ch)
            got += 1
        return "".join(chunks)

    def peek_non_nl() -> str:
        nonlocal pos
        while pos < n and text[pos] in ("\r", "\n"):
            pos += 1
        return text[pos] if pos < n else ""

    while pos < n:
        star = text.find("*", pos)
        if star == -1:
            break
        pos = star + 1
        rec: list[tuple[str, Any]] = []
        while pos < n:
            ch = peek_non_nl()
            if not ch or ch == "*":
                break
            pos += 1
            if ch == "I":
                try:
                    width = int(read_chars(2).strip())
                except ValueError:
                    width = 0
                if width <= 0 or width > 32:
                    break
                raw_i = read_chars(width).strip()
                try:
                    iv = int(raw_i)
                except ValueError:
                    iv = 0
                rec.append(("I", iv))
            elif ch == "D":
                raw_d = read_chars(22).strip()
                try:
                    dv = float(re.sub(r"[dD](?=[+-]?\d)", "e", raw_d))
                except ValueError:
                    dv = 0.0
                rec.append(("D", dv))
            elif ch == "A":
                raw_a = read_chars(8).strip()
                rec.append(("A", raw_a))
        if len(rec) >= 2:
            yield rec


def read_abaqus_fil(path: str | Path) -> FemDataset:
    """Read an Abaqus ASCII .fil (*FILE FORMAT, ASCII) results file into FemDataset."""
    p = Path(path)
    with p.open("rb") as fh:
        head_bytes = fh.read(4096)
    if b"\x00" in head_bytes:
        raise ValueError(
            f"Abaqus .fil file '{p.name}' is binary (NUL bytes detected). Binary .fil files must be generated with '*FILE FORMAT, ASCII'."
        )
    head_str = head_bytes.decode("utf-8", errors="replace").replace("\r", "").replace("\n", "")
    if not re.search(r"\*I", head_str):
        raise ValueError(
            f"No ASCII Abaqus .fil records found in '{p.name}'. Binary .fil files must be generated with '*FILE FORMAT, ASCII'."
        )
    text = p.read_text(encoding="utf-8", errors="replace")

    warnings: list[str] = []
    nodes: dict[int, tuple[float, float, float]] = {}
    elements: list[tuple[int, int, list[int]]] = []
    steps: list[dict[str, Any]] = []

    def ensure_step(t_val: float = 0.0) -> dict[str, Any]:
        if not steps:
            steps.append({"time": t_val, "label": f"t = {t_val}", "fields": {}, "cell_fields": {}})
        return steps[-1]

    active_eid = -1
    record_count = 0
    for rec in _iter_fil_ascii_records(text):
        record_count += 1
        try:
            key = int(rec[1][1]) if rec[1][0] == "I" else 0
            if key == 1901 and len(rec) >= 5:
                nid = int(rec[2][1])
                x = float(rec[3][1])
                y = float(rec[4][1])
                z = float(rec[5][1]) if len(rec) >= 6 else 0.0
                if nid > 0:
                    nodes[nid] = (x, y, z)
            elif key == 1900 and len(rec) >= 5:
                eid = int(rec[2][1])
                etype = str(rec[3][1]).strip().upper()
                raw_nids = [int(tok[1]) for tok in rec[4:] if tok[0] == "I" and int(tok[1]) > 0]
                resolved = resolve_abaqus_element_type(etype)
                if resolved and len(raw_nids) >= resolved[1]:
                    n_vt, n_nids = _normalize_collapsed_abaqus_cell(resolved[0], raw_nids[: resolved[1]])
                    elements.append((eid, n_vt, n_nids))
                elif not resolved and etype:
                    warnings.append(f"Unsupported Abaqus .fil element TYPE={etype}; skipped.")
            elif key == 2000 and len(rec) >= 4:
                active_eid = -1
                t_val = float(rec[2][1])
                steps.append({"time": t_val, "label": f"t = {t_val}", "fields": {}, "cell_fields": {}})
            elif key == 1 and len(rec) >= 3:
                active_eid = int(rec[2][1])
            elif key in (101, 104, 201) and len(rec) >= 4:
                st = ensure_step(0.0)
                fname = "U" if key == 101 else ("RF" if key == 104 else "NT")
                nid = int(rec[2][1])
                vals = [float(tok[1]) for tok in rec[3:] if tok[0] in ("I", "D")]
                if nid > 0 and vals:
                    if fname not in st["fields"]:
                        cnames = (
                            ["NT11"]
                            if fname == "NT"
                            else ([f"{fname}1", f"{fname}2", f"{fname}3"] if len(vals) >= 3 else [f"{fname}{k + 1}" for k in range(len(vals))])
                        )
                        st["fields"][fname] = {"comp_names": cnames, "values": {}}
                    n_comp = len(st["fields"][fname]["comp_names"])
                    st["fields"][fname]["values"][nid] = vals[:n_comp]
            elif key in (11, 21, 22) and len(rec) >= 3 and active_eid > 0:
                st = ensure_step(0.0)
                fname = "S" if key == 11 else ("E" if key == 21 else "PE")
                vals = [float(tok[1]) for tok in rec[2:] if tok[0] in ("I", "D")]
                if vals:
                    if fname not in st["cell_fields"]:
                        if len(vals) == 6:
                            cnames = [f"{fname}11", f"{fname}22", f"{fname}33", f"{fname}12", f"{fname}13", f"{fname}23"]
                        elif len(vals) == 4:
                            cnames = [f"{fname}11", f"{fname}22", f"{fname}33", f"{fname}12"]
                        else:
                            cnames = [f"{fname}{k + 1}" for k in range(len(vals))]
                        st["cell_fields"][fname] = {"comp_names": cnames, "sums": {}, "counts": {}}
                    cf = st["cell_fields"][fname]
                    n_comp = len(cf["comp_names"])
                    prev = cf["sums"].get(active_eid, [0.0] * n_comp)
                    for c in range(min(n_comp, len(vals))):
                        prev[c] += vals[c]
                    cf["sums"][active_eid] = prev
                    cf["counts"][active_eid] = cf["counts"].get(active_eid, 0) + 1
        except (ValueError, TypeError):
            continue

    if record_count == 0 or not nodes:
        raise ValueError(
            f"No valid ASCII Abaqus .fil nodes/records found in '{p.name}'. Binary .fil files must be generated with '*FILE FORMAT, ASCII'."
        )

    return _build_results_dataset(str(p), "fil", nodes, elements, steps, warnings)
