"""Pure-Python Abaqus .dat ASCII results table parser (*NODE PRINT / *EL PRINT) for Zero-Abaqus pairing with .inp."""

from __future__ import annotations

import re
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import numpy as np

from ..derived import compute_von_mises
from ..schema import FemDataset, FemField


def _parse_fortran_float(tok: str) -> float | None:
    try:
        return float(re.sub(r"[dD](?=[+-]?\d)", "e", tok))
    except ValueError:
        return None


def _group_name_from_columns(cols: list[str]) -> str:
    if not cols:
        return "DAT_Field"
    upper = [c.upper() for c in cols]
    if all(re.fullmatch(r"U[123]", c) for c in upper):
        return "U"
    if all(re.fullmatch(r"UR[123]", c) for c in upper):
        return "UR"
    if all(re.fullmatch(r"RF[123]", c) for c in upper):
        return "RF"
    if all(re.fullmatch(r"CF[123]", c) for c in upper):
        return "CF"
    if all(re.fullmatch(r"NT\d*", c) for c in upper):
        return "NT"
    if all(re.fullmatch(r"S(11|22|33|12|13|23)", c) for c in upper):
        return "S"
    if all(re.fullmatch(r"E(11|22|33|12|13|23)", c) for c in upper):
        return "E"
    if all(re.fullmatch(r"LE(11|22|33|12|13|23)", c) for c in upper):
        return "LE"
    if all(re.fullmatch(r"PE(11|22|33|12|13|23)", c) for c in upper):
        return "PE"
    if len(upper) == 1:
        return upper[0]
    return re.sub(r"\d+$", "", upper[0]) or "DAT_Field"


def _parse_element_header(toks: list[str]) -> tuple[list[str], int]:
    idx = 1
    numeric_meta = 0
    while idx < len(toks):
        u = toks[idx].upper()
        if u == "PT":
            numeric_meta += 1
            idx += 1
        elif u == "SEC" and idx + 1 < len(toks) and toks[idx + 1].upper() == "PT":
            numeric_meta += 1
            idx += 2
        elif u in ("LOC", "FOOT-", "FOOT", "NOTE"):
            idx += 1
        else:
            break
    header_cols = [t for t in toks[idx:] if not re.fullmatch(r"FOOT-?|NOTE|LOC|PT|SEC", t, re.IGNORECASE)]
    return header_cols, 1 + numeric_meta


def parse_abaqus_dat_lines(lines_iter: Iterable[str]) -> dict[str, Any]:
    """Stream-parse *NODE PRINT and *EL PRINT ASCII tables from an Abaqus .dat line iterator (O(nodes+elems) RAM)."""
    nodal_fields: dict[str, dict[str, Any]] = {}
    elem_fields: dict[str, dict[str, Any]] = {}
    table_count = 0
    current_inc_key = ""
    last_table_inc_key = ""

    it = iter(lines_iter)
    pending_line: str | None = None

    def next_line() -> str | None:
        nonlocal pending_line
        if pending_line is not None:
            out = pending_line
            pending_line = None
            return out
        return next(it, None)

    while True:
        line = next_line()
        if line is None:
            break
        up = line.upper()
        m_inc = re.search(r"\bSTEP\s+(\d+)\s+INCREMENT\s+(\d+)\b", up) or re.search(
            r"\bINCREMENT\s+(\d+)\s+SUMMARY\b", up
        )
        if m_inc:
            current_inc_key = m_inc.group(0)

        is_node = "THE FOLLOWING TABLE IS PRINTED FOR NODES" in up
        is_elem = (
            "THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT" in up
            or "THE FOLLOWING TABLE IS PRINTED FOR ELEMENTS" in up
        )
        if not is_node and not is_elem:
            continue

        header_cols: list[str] = []
        skip_cols = 1
        found = False
        for _ in range(12):
            hl = next_line()
            if hl is None:
                break
            trimmed = hl.strip()
            if not trimmed:
                continue
            toks = trimmed.split()
            first = toks[0].upper()
            if is_node and first == "NODE":
                header_cols = [t for t in toks[1:] if not re.fullmatch(r"FOOT-?|NOTE", t, re.IGNORECASE)]
                skip_cols = 1
                found = bool(header_cols)
                break
            if is_elem and first == "ELEMENT":
                header_cols, skip_cols = _parse_element_header(toks)
                found = bool(header_cols)
                break
        if not found:
            continue

        # Skip optional secondary header lines
        while True:
            sl = next_line()
            if sl is None:
                break
            t = sl.strip()
            if not t or t.upper() == "NOTE" or re.fullmatch(r"-+", t):
                continue
            pending_line = sl
            break

        fname = _group_name_from_columns(header_cols)
        n_comp = len(header_cols)
        table_nodal: dict[int, list[float]] = {}
        table_elem_sums: dict[int, list[float]] = {}
        table_elem_counts: dict[int, int] = {}
        parsed_rows = 0

        while True:
            dl = next_line()
            if dl is None:
                break
            raw = dl.strip()
            if not raw:
                if parsed_rows > 0:
                    break
                continue
            rup = raw.upper()
            if rup.startswith(
                ("MAXIMUM", "MINIMUM", "THE FOLLOWING TABLE", "STEP ", "INCREMENT ", "ANALYSIS ")
            ):
                pending_line = dl
                break

            toks = raw.split()
            if not toks[0].isdigit():
                if parsed_rows > 0:
                    pending_line = dl
                    break
                continue
            ent_id = int(toks[0])
            if ent_id <= 0:
                continue

            vals: list[float] = []
            for tok in toks[skip_cols:]:
                if len(vals) >= n_comp:
                    break
                fv = _parse_fortran_float(tok)
                if fv is not None:
                    vals.append(fv)
            if len(vals) < n_comp:
                continue
            parsed_rows += 1

            if is_node:
                table_nodal[ent_id] = vals
            else:
                prev = table_elem_sums.get(ent_id, [0.0] * n_comp)
                for c in range(n_comp):
                    prev[c] += vals[c]
                table_elem_sums[ent_id] = prev
                table_elem_counts[ent_id] = table_elem_counts.get(ent_id, 0) + 1

        if parsed_rows > 0:
            if current_inc_key and current_inc_key != last_table_inc_key:
                nodal_fields.clear()
                elem_fields.clear()
                last_table_inc_key = current_inc_key
            table_count += 1
            if is_node:
                if fname not in nodal_fields:
                    nodal_fields[fname] = {"comp_names": list(header_cols), "values": {}}
                nodal_fields[fname]["values"].update(table_nodal)
            else:
                if fname not in elem_fields:
                    elem_fields[fname] = {"comp_names": list(header_cols), "sums": {}, "counts": {}}
                ef = elem_fields[fname]
                for eid, sums in table_elem_sums.items():
                    ef["sums"][eid] = sums
                    ef["counts"][eid] = table_elem_counts.get(eid, 1)

    return {"nodal": nodal_fields, "element": elem_fields, "tableCount": table_count}


def parse_abaqus_dat_tables(text: str) -> dict[str, Any]:
    """Parse *NODE PRINT and *EL PRINT ASCII tables from an in-memory Abaqus .dat string."""
    if not text or "\x00" in text[:4096]:
        return {"nodal": {}, "element": {}, "tableCount": 0}
    return parse_abaqus_dat_lines(text.splitlines())


def attach_abaqus_dat_results(
    dataset: FemDataset,
    dat_path: str | Path,
    node_labels: list[int],
    elem_labels: list[int],
    surface_to_cell: np.ndarray | None,
) -> int:
    """Attach *NODE PRINT / *EL PRINT tables from a companion .dat file onto an Abaqus .inp FemDataset."""
    p = Path(dat_path)
    if not p.is_file() or not dataset.timesteps:
        return 0
    with p.open("rb") as fh:
        head = fh.read(4096)
    if b"\x00" in head:
        return 0

    with p.open("r", encoding="utf-8", errors="replace") as fh:
        parsed = parse_abaqus_dat_lines(fh)
    if parsed["tableCount"] == 0:
        return 0

    ts = dataset.timesteps[0]
    n_pts = ts.num_points
    n_surf = ts.num_surface_cells
    nid_map: dict[int, int] = {}
    for idx, nid in enumerate(node_labels[:n_pts]):
        nid_map.setdefault(nid, idx)
    eid_map: dict[int, int] = {}
    for idx, eid in enumerate(elem_labels):
        eid_map.setdefault(eid, idx)
    added: list[str] = []

    for fname, nf in parsed["nodal"].items():
        cnames: list[str] = nf["comp_names"]
        n_comp = len(cnames)
        arr = np.zeros((n_pts, n_comp), dtype=np.float32)
        matched = 0
        for nid, vals in nf["values"].items():
            pi = nid_map.get(nid)
            if pi is None:
                continue
            matched += 1
            arr[pi, :n_comp] = vals[:n_comp]
        if matched == 0:
            continue
        ts.fields[fname] = FemField(
            name=fname,
            association="point",
            data=arr[:, 0] if n_comp == 1 else arr,
            component_names=cnames,
            provenance="raw",
            source_name=f"{p.name}:{fname}",
        )
        added.append(fname)

    for fname, ef in parsed["element"].items():
        cnames = ef["comp_names"]
        n_comp = len(cnames)
        n_elem = len(elem_labels)
        vol_arr = np.zeros((n_elem, n_comp), dtype=np.float32)
        matched = 0
        for eid, sums in ef["sums"].items():
            ci = eid_map.get(eid)
            cnt = ef["counts"].get(eid, 1)
            if ci is None or cnt <= 0:
                continue
            matched += 1
            vol_arr[ci, :n_comp] = np.asarray(sums[:n_comp], dtype=np.float32) / float(cnt)
        if matched == 0:
            continue
        if surface_to_cell is not None and surface_to_cell.size > 0:
            out_arr = vol_arr[surface_to_cell]
        else:
            out_arr = vol_arr[:n_surf] if n_surf > 0 else vol_arr
        ts.fields[fname] = FemField(
            name=fname,
            association="cell",
            data=out_arr[:, 0] if n_comp == 1 else out_arr,
            component_names=cnames,
            provenance="cell_averaged_from_elga",
            source_name=f"{p.name}:{fname}",
        )
        if ts.volume_points is not None:
            ts.raw_volume_cell_fields[fname] = vol_arr[:, 0] if n_comp == 1 else vol_arr
        added.append(fname)

        if re.fullmatch(r"(?:s|stress)", fname, re.IGNORECASE) and n_comp in (4, 6):
            vm = compute_von_mises(out_arr, component_names=cnames, ordering="auto")
            ts.fields[f"{fname}_VonMises"] = FemField(
                name=f"{fname}_VonMises",
                association="cell",
                data=vm,
                component_names=["VonMises"],
                provenance="derived",
                source_name=f"{p.name}:{fname}",
            )
            if ts.volume_points is not None:
                ts.raw_volume_cell_fields[f"{fname}_VonMises"] = compute_von_mises(
                    vol_arr, component_names=cnames, ordering="auto"
                )
            added.append(f"{fname}_VonMises")

    if added:
        dataset.warnings.insert(
            0,
            f"Attached Abaqus .dat ASCII results ({', '.join(added)}) from '{p.name}'.",
        )
    return len(added)
