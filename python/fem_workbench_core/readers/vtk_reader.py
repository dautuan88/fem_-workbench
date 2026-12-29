"""Pure-Python VTK XML (.vtu, .vtp) and legacy (.vtk) reader with optional vtk/meshio acceleration."""

from __future__ import annotations

import base64
import struct
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Any

import numpy as np

from ..derived import append_derived_von_mises
from ..groups import extract_vtk_style_groups, merge_piece_groups
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import (
    _prepare_flat_cell_arrays,
    extract_surface_and_wireframe,
    extract_surface_and_wireframe_flat,
)

_XML_DTYPE_MAP: dict[str, str] = {
    "Int8": "i1",
    "UInt8": "u1",
    "Int16": "i2",
    "UInt16": "u2",
    "Int32": "i4",
    "UInt32": "u4",
    "Int64": "i8",
    "UInt64": "u8",
    "Float32": "f4",
    "Float64": "f8",
}

_LEGACY_DTYPE_MAP: dict[str, str] = {
    "char": "i1",
    "unsigned_char": "u1",
    "short": "i2",
    "unsigned_short": "u2",
    "int": "i4",
    "unsigned_int": "u4",
    "long": "i8",
    "unsigned_long": "u8",
    "vtktypeint64": "i8",
    "vtktypeuint64": "u8",
    "float": "f4",
    "double": "f8",
    "bit": "u1",
}


def _decode_zlib_blocks(payload: bytes, header_fmt: str, header_size: int) -> bytes:
    if len(payload) < 3 * header_size:
        raise ValueError("Truncated VTK zlib compressed header")
    num_blocks, _block_size, _last_size = struct.unpack_from("<3" + header_fmt[-1], payload, 0)
    if header_fmt.startswith(">"):
        num_blocks, _block_size, _last_size = struct.unpack_from(">3" + header_fmt[-1], payload, 0)

    table_end = (3 + num_blocks) * header_size
    if len(payload) < table_end:
        raise ValueError("Truncated VTK zlib block size table")

    comp_sizes = struct.unpack_from(
        f"{header_fmt[0]}{num_blocks}{header_fmt[-1]}", payload, 3 * header_size
    )
    out = bytearray()
    pos = table_end
    for csize in comp_sizes:
        chunk = payload[pos : pos + csize]
        out.extend(zlib.decompress(chunk))
        pos += csize
    return bytes(out)


def _decode_inline_binary(b64_text: str, compressed: bool, endian_char: str, header_type: str) -> bytes:
    cleaned = "".join(b64_text.split())
    if not cleaned:
        return b""
    h_code = "Q" if header_type == "UInt64" else "I"
    h_size = 8 if h_code == "Q" else 4
    h_fmt = f"{endian_char}{h_code}"

    # VTK may concatenate two base64 segments (header + body) with '=' padding in between
    first_pad = cleaned.find("=")
    if first_pad != -1:
        end_first = first_pad
        while end_first < len(cleaned) and cleaned[end_first] == "=":
            end_first += 1
        if end_first < len(cleaned):
            header_raw = base64.b64decode(cleaned[:end_first])
            body_raw = base64.b64decode(cleaned[end_first:])
            raw = header_raw + body_raw
        else:
            raw = base64.b64decode(cleaned)
    else:
        raw = base64.b64decode(cleaned)

    if compressed:
        return _decode_zlib_blocks(raw, h_fmt, h_size)
    # Uncompressed inline binary begins with a single header_type byte-length word
    data_len = struct.unpack_from(h_fmt, raw, 0)[0]
    return raw[h_size : h_size + data_len]


def _decode_appended(
    appended_bytes: bytes,
    offset: int,
    compressed: bool,
    endian_char: str,
    header_type: str,
) -> bytes:
    h_code = "Q" if header_type == "UInt64" else "I"
    h_size = 8 if h_code == "Q" else 4
    h_fmt = f"{endian_char}{h_code}"
    if compressed:
        return _decode_zlib_blocks(appended_bytes[offset:], h_fmt, h_size)
    data_len = struct.unpack_from(h_fmt, appended_bytes, offset)[0]
    start = offset + h_size
    return appended_bytes[start : start + data_len]


def _parse_data_array(
    elem: ET.Element,
    appended_bytes: bytes | None,
    endian_char: str,
    header_type: str,
    compressor: str,
) -> np.ndarray:
    vtk_type = elem.attrib.get("type", "Float32")
    dt_code = _XML_DTYPE_MAP.get(vtk_type)
    if dt_code is None:
        raise ValueError(f"Unsupported VTK XML DataArray type: {vtk_type}")
    np_dtype = np.dtype(endian_char + dt_code)

    fmt = elem.attrib.get("format", "ascii").lower()
    if fmt == "ascii":
        text = elem.text or ""
        arr = np.fromstring(text, sep=" ", dtype=np_dtype)
    elif fmt == "binary":
        compressed = "ZLib" in compressor
        raw = _decode_inline_binary(elem.text or "", compressed, endian_char, header_type)
        arr = np.frombuffer(raw, dtype=np_dtype).copy()
    elif fmt == "appended":
        if appended_bytes is None:
            raise ValueError("DataArray references appended data, but <AppendedData> is missing")
        offset = int(elem.attrib["offset"])
        compressed = "ZLib" in compressor
        raw = _decode_appended(appended_bytes, offset, compressed, endian_char, header_type)
        arr = np.frombuffer(raw, dtype=np_dtype).copy()
    else:
        raise ValueError(f"Unsupported DataArray format: {fmt}")

    n_comp = int(elem.attrib.get("NumberOfComponents", "1"))
    if n_comp > 1 and arr.size > 0:
        arr = arr.reshape(-1, n_comp)
    return arr


def _split_xml_and_appended(raw_bytes: bytes) -> tuple[ET.Element, bytes | None]:
    marker = b"<AppendedData"
    idx = raw_bytes.find(marker)
    if idx == -1:
        root = ET.fromstring(raw_bytes.decode("utf-8", errors="replace"))
        return root, None

    tag_end = raw_bytes.find(b">", idx)
    if tag_end == -1:
        raise ValueError("Malformed <AppendedData> tag")
    tag_header = raw_bytes[idx : tag_end + 1].decode("utf-8", errors="replace")
    encoding = "raw"
    if 'encoding="base64"' in tag_header or "encoding='base64'" in tag_header:
        encoding = "base64"

    end_marker = b"</AppendedData>"
    end_idx = raw_bytes.rfind(end_marker)
    if end_idx == -1:
        raise ValueError("Missing </AppendedData> closing tag")

    xml_head = raw_bytes[:idx] + raw_bytes[end_idx + len(end_marker) :]
    root = ET.fromstring(xml_head.decode("utf-8", errors="replace"))

    payload_region = raw_bytes[tag_end + 1 : end_idx]
    underscore_idx = payload_region.find(b"_")
    if underscore_idx == -1:
        return root, b""
    appended_raw = payload_region[underscore_idx + 1 :]
    if encoding == "base64":
        appended_raw = base64.b64decode(b"".join(appended_raw.split()))
    return root, appended_raw


def _build_fields_from_piece(
    piece: ET.Element,
    appended_bytes: bytes | None,
    endian_char: str,
    header_type: str,
    compressor: str,
    surface_to_cell: np.ndarray,
    num_cells_total: int,
    fields_out: dict[str, FemField],
    raw_vol_cell_fields: dict[str, np.ndarray],
    warnings: list[str],
    raw_pt_groups_src: dict[str, np.ndarray] | None = None,
    raw_cell_groups_src: dict[str, np.ndarray] | None = None,
) -> None:
    def extract_component_names(da: ET.Element, n_comp: int) -> list[str]:
        names = []
        for i in range(n_comp):
            cname = da.attrib.get(f"ComponentName{i}")
            if cname:
                names.append(cname)
        return names

    point_data = piece.find("PointData")
    if point_data is not None:
        for da in point_data.findall("DataArray"):
            name = da.attrib.get("Name", "PointScalar")
            arr = _parse_data_array(da, appended_bytes, endian_char, header_type, compressor)
            if raw_pt_groups_src is not None:
                raw_pt_groups_src[name] = arr
            n_comp = 1 if arr.ndim == 1 else arr.shape[1]
            cnames = extract_component_names(da, n_comp)
            fields_out[name] = FemField(
                name=name,
                association="point",
                data=arr,
                component_names=cnames,
                provenance="raw",
                source_name=name,
            )

    cell_data = piece.find("CellData")
    if cell_data is not None:
        for da in cell_data.findall("DataArray"):
            name = da.attrib.get("Name", "CellScalar")
            arr = _parse_data_array(da, appended_bytes, endian_char, header_type, compressor)
            if raw_cell_groups_src is not None:
                raw_cell_groups_src[name] = arr
            n_comp = 1 if arr.ndim == 1 else arr.shape[1]
            cnames = extract_component_names(da, n_comp)
            if len(surface_to_cell) > 0 and len(arr) == num_cells_total:
                raw_vol_cell_fields[name] = np.asarray(arr, dtype=np.float32)
                mapped = arr[surface_to_cell]
            else:
                mapped = arr
                if len(surface_to_cell) > 0 and len(arr) != len(surface_to_cell):
                    warnings.append(
                        f"Cell field '{name}' length ({len(arr)}) did not match source cell count ({num_cells_total})."
                    )
            fields_out[name] = FemField(
                name=name,
                association="cell",
                data=mapped,
                component_names=cnames,
                provenance="raw",
                source_name=name,
            )

    # Auto-derive Von Mises if a 6/9-component stress tensor exists and VonMises is absent
    append_derived_von_mises(fields_out, raw_vol_cell_fields, warnings)


def _cells_from_connectivity_offsets(
    conn: np.ndarray,
    offsets: np.ndarray,
    types: np.ndarray | None = None,
    default_type: int = 7,
) -> list[tuple[int, np.ndarray]]:
    cells: list[tuple[int, np.ndarray]] = []
    start = 0
    for idx, end in enumerate(offsets):
        end_i = int(end)
        ctype = int(types[idx]) if types is not None else default_type
        cells.append((ctype, conn[start:end_i]))
        start = end_i
    return cells


def read_vtk_xml(path: Path, include_volume: bool = True) -> FemDataset:
    """Read a .vtu or .vtp XML file into a FemDataset."""
    raw = path.read_bytes()
    root, appended = _split_xml_and_appended(raw)

    vtk_type = root.attrib.get("type", "")
    byte_order = root.attrib.get("byte_order", "LittleEndian")
    endian_char = ">" if byte_order == "BigEndian" else "<"
    header_type = root.attrib.get("header_type", "UInt32")
    compressor = root.attrib.get("compressor", "")

    container = root.find(vtk_type) if vtk_type else None
    if container is None:
        container = root.find("UnstructuredGrid") or root.find("PolyData")
    if container is None:
        raise ValueError(f"Unsupported VTK XML structure in {path}")

    pieces = container.findall("Piece")
    if not pieces:
        raise ValueError(f"No <Piece> elements found in {path}")

    all_points: list[np.ndarray] = []
    conn_parts: list[np.ndarray] = []
    offset_parts: list[np.ndarray] = []
    type_parts: list[np.ndarray] = []
    poly_face_chunks: list[tuple[np.ndarray | None, np.ndarray | None, int, int]] = []
    piece_cell_ranges: list[tuple[str, int, int]] = []
    point_offset = 0
    conn_offset = 0
    running_cell_count = 0

    # Merge multi-piece geometries directly as flat arrays (zero per-cell Python tuple allocation)
    for pidx, piece in enumerate(pieces):
        pts_node = piece.find("Points/DataArray")
        if pts_node is None:
            raise ValueError("Missing <Points><DataArray> in VTK XML piece")
        pts = _parse_data_array(pts_node, appended, endian_char, header_type, compressor)
        pts = np.asarray(pts, dtype=np.float32).reshape(-1, 3)
        all_points.append(pts)
        piece_cell_start = running_cell_count

        if container.tag == "UnstructuredGrid":
            cells_node = piece.find("Cells")
            if cells_node is None:
                raise ValueError("Missing <Cells> in UnstructuredGrid piece")
            arrays = {da.attrib.get("Name", ""): da for da in cells_node.findall("DataArray")}
            conn = _parse_data_array(arrays["connectivity"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False)
            offsets = _parse_data_array(arrays["offsets"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False)
            types = _parse_data_array(arrays["types"], appended, endian_char, header_type, compressor).astype(np.int32, copy=False)
            if offsets.size > 0:
                conn_parts.append(conn + point_offset if point_offset else conn)
                offset_parts.append(offsets + conn_offset if conn_offset else offsets)
                type_parts.append(types)
                pf = _parse_data_array(arrays["faces"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False) if "faces" in arrays else None
                pfo = _parse_data_array(arrays["faceoffsets"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False) if "faceoffsets" in arrays else None
                poly_face_chunks.append((pf, pfo, point_offset, int(offsets.size)))
                conn_offset += int(offsets[-1])
                running_cell_count += int(offsets.size)
        elif container.tag == "PolyData":
            for section, ctype in (("Polys", 7), ("Strips", 6), ("Lines", 4), ("Verts", 1)):
                sec = piece.find(section)
                if sec is None:
                    continue
                arrays = {da.attrib.get("Name", ""): da for da in sec.findall("DataArray")}
                if "connectivity" not in arrays or "offsets" not in arrays:
                    continue
                conn = _parse_data_array(arrays["connectivity"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False)
                offsets = _parse_data_array(arrays["offsets"], appended, endian_char, header_type, compressor).astype(np.int64, copy=False)
                if offsets.size == 0:
                    continue
                conn_parts.append(conn + point_offset if point_offset else conn)
                offset_parts.append(offsets + conn_offset if conn_offset else offsets)
                type_parts.append(np.full(offsets.size, ctype, dtype=np.int32))
                conn_offset += int(offsets[-1])
                running_cell_count += int(offsets.size)
        else:
            raise ValueError(f"Unsupported VTK XML dataset tag: {container.tag}")

        piece_cell_ranges.append((f"Piece_{pidx}", piece_cell_start, running_cell_count))
        point_offset += pts.shape[0]

    merged_points = np.vstack(all_points) if len(all_points) > 1 else all_points[0]
    vol_conn = (
        (np.concatenate(conn_parts) if len(conn_parts) > 1 else conn_parts[0]).astype(np.int64, copy=False)
        if conn_parts
        else np.zeros((0,), dtype=np.int64)
    )
    vol_offsets = (
        (np.concatenate(offset_parts) if len(offset_parts) > 1 else offset_parts[0]).astype(np.int64, copy=False)
        if offset_parts
        else np.zeros((0,), dtype=np.int64)
    )
    vol_types = (
        (np.concatenate(type_parts) if len(type_parts) > 1 else type_parts[0]).astype(np.int32, copy=False)
        if type_parts
        else np.zeros((0,), dtype=np.int32)
    )
    total_cells = int(vol_offsets.shape[0])
    merged_poly_faces: np.ndarray | None = None
    merged_poly_face_offsets: np.ndarray | None = None
    if (
        len(poly_face_chunks) == 1
        and poly_face_chunks[0][2] == 0
        and poly_face_chunks[0][0] is not None
        and poly_face_chunks[0][1] is not None
        and poly_face_chunks[0][0].size > 0
    ):
        merged_poly_faces = poly_face_chunks[0][0]
        merged_poly_face_offsets = poly_face_chunks[0][1]
    elif any(pf is not None and pfo is not None and pf.size > 0 for pf, pfo, _, _ in poly_face_chunks):
        face_vals: list[int] = []
        f_offs = np.full((total_cells,), -1, dtype=np.int64)
        c_cursor = 0
        for pf, pfo, p_off, n_piece_cells in poly_face_chunks:
            if pf is not None and pfo is not None and pf.size > 0:
                prev_end = 0
                pf_list = pf.tolist()
                pfo_list = pfo.tolist()
                for ci in range(n_piece_cells):
                    end = int(pfo_list[ci]) if ci < len(pfo_list) else -1
                    if end >= 0 and end > prev_end:
                        p = prev_end
                        nf = int(pf_list[p])
                        p += 1
                        face_vals.append(nf)
                        for _ in range(nf):
                            if p >= end:
                                break
                            nv = int(pf_list[p])
                            p += 1
                            face_vals.append(nv)
                            for _ in range(nv):
                                if p >= end:
                                    break
                                face_vals.append(int(pf_list[p]) + p_off)
                                p += 1
                        f_offs[c_cursor + ci] = len(face_vals)
                        prev_end = end
            c_cursor += n_piece_cells
        if face_vals:
            merged_poly_faces = np.asarray(face_vals, dtype=np.int64)
            merged_poly_face_offsets = f_offs

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe_flat(
        vol_conn,
        vol_offsets,
        vol_types,
        poly_faces=merged_poly_faces,
        poly_face_offsets=merged_poly_face_offsets,
    )

    warnings: list[str] = []
    fields_out: dict[str, FemField] = {}
    raw_vol_cell_fields: dict[str, np.ndarray] = {}
    raw_pt_groups_src: dict[str, np.ndarray] = {}
    raw_cell_groups_src: dict[str, np.ndarray] = {}
    if len(pieces) > 1:
        warnings.append(f"Merged {len(pieces)} XML pieces; fields loaded from first piece if present.")
    _build_fields_from_piece(
        pieces[0],
        appended,
        endian_char,
        header_type,
        compressor,
        surf_to_cell,
        total_cells,
        fields_out,
        raw_vol_cell_fields,
        warnings,
        raw_pt_groups_src=raw_pt_groups_src,
        raw_cell_groups_src=raw_cell_groups_src,
    )

    xml_groups = extract_vtk_style_groups(
        merged_points,
        vol_conn,
        vol_offsets,
        vol_types,
        surf_to_cell,
        polys,
        lines,
        raw_pt_groups_src,
        raw_cell_groups_src,
        piece_cell_ranges=piece_cell_ranges if len(piece_cell_ranges) > 1 else None,
    )

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Step 0",
        points=merged_points,
        polys=polys,
        lines=lines,
        fields=fields_out,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        volume_points=merged_points if include_volume else None,
        volume_connectivity=vol_conn if include_volume else None,
        volume_cell_types=vol_types if include_volume else None,
        volume_offsets=vol_offsets if include_volume else None,
        raw_volume_cell_fields=raw_vol_cell_fields if include_volume else {},
        surface_to_volume_cell=surf_to_cell,
    )
    fmt = "vtu" if path.suffix.lower() == ".vtu" else "vtp"
    return FemDataset(
        source_path=str(path),
        format_name=fmt,
        solver_hint="vtk",
        groups=xml_groups,
        timesteps=[ts],
        warnings=warnings,
    )


def read_legacy_vtk(path: Path) -> FemDataset:
    """Read legacy ASCII or BINARY .vtk POLYDATA / UNSTRUCTURED_GRID files."""
    raw = path.read_bytes()
    # Parse 4-line header safely in binary
    header_end = 0
    nl_count = 0
    while header_end < len(raw) and nl_count < 4:
        if raw[header_end : header_end + 1] == b"\n":
            nl_count += 1
        header_end += 1
    header_lines = raw[:header_end].decode("utf-8", errors="replace").splitlines()
    if len(header_lines) < 4:
        raise ValueError(f"Invalid legacy VTK header in {path}")
    encoding = header_lines[2].strip().upper()
    dataset_line = header_lines[3].strip().upper()
    if "UNSTRUCTURED_GRID" not in dataset_line and "POLYDATA" not in dataset_line:
        raise ValueError(f"Unsupported legacy VTK dataset: {dataset_line}")

    if encoding == "BINARY":
        return _read_legacy_vtk_binary(path, raw, header_end, "UNSTRUCTURED_GRID" in dataset_line)

    text = raw[header_end:].decode("utf-8", errors="replace")
    tokens = text.split()
    pos = 0
    n_tok = len(tokens)

    points = np.zeros((0, 3), dtype=np.float32)
    poly_lists: list[tuple[int, np.ndarray]] = []
    cell_lists: list[np.ndarray] = []
    cell_types: np.ndarray | None = None
    fields: dict[str, FemField] = {}
    warnings: list[str] = []
    mode: str | None = None
    expected_n = 0

    def parse_attribute_section(assoc: str, count: int) -> None:
        nonlocal pos
        while pos < n_tok:
            kw = tokens[pos].upper()
            if kw in ("POINT_DATA", "CELL_DATA", "FIELD"):
                if kw == "FIELD":
                    pos += 1
                    _fname = tokens[pos]
                    pos += 1
                    n_arrays = int(tokens[pos])
                    pos += 1
                    for _ in range(n_arrays):
                        aname = tokens[pos]
                        ncomp = int(tokens[pos + 1])
                        ntup = int(tokens[pos + 2])
                        _atype = tokens[pos + 3]
                        pos += 4
                        vals = np.array([float(tokens[pos + k]) for k in range(ncomp * ntup)], dtype=np.float32)
                        pos += ncomp * ntup
                        if ncomp > 1:
                            vals = vals.reshape(ntup, ncomp)
                        fields[aname] = FemField(name=aname, association=assoc, data=vals)  # type: ignore[arg-type]
                    continue
                return
            if kw == "SCALARS":
                aname = tokens[pos + 1]
                _atype = tokens[pos + 2]
                pos += 3
                ncomp = 1
                if pos < n_tok and tokens[pos].upper() not in ("LOOKUP_TABLE", "SCALARS", "VECTORS", "TENSORS", "NORMALS", "POINT_DATA", "CELL_DATA"):
                    try:
                        ncomp = int(tokens[pos])
                        pos += 1
                    except ValueError:
                        pass
                if pos < n_tok and tokens[pos].upper() == "LOOKUP_TABLE":
                    pos += 2
                vals = np.array([float(tokens[pos + k]) for k in range(count * ncomp)], dtype=np.float32)
                pos += count * ncomp
                if ncomp > 1:
                    vals = vals.reshape(count, ncomp)
                fields[aname] = FemField(name=aname, association=assoc, data=vals)  # type: ignore[arg-type]
            elif kw in ("VECTORS", "NORMALS"):
                aname = tokens[pos + 1]
                _atype = tokens[pos + 2]
                pos += 3
                vals = np.array([float(tokens[pos + k]) for k in range(count * 3)], dtype=np.float32).reshape(count, 3)
                pos += count * 3
                fields[aname] = FemField(name=aname, association=assoc, data=vals)  # type: ignore[arg-type]
            elif kw == "TENSORS":
                aname = tokens[pos + 1]
                _atype = tokens[pos + 2]
                pos += 3
                vals = np.array([float(tokens[pos + k]) for k in range(count * 9)], dtype=np.float32).reshape(count, 9)
                pos += count * 9
                fields[aname] = FemField(name=aname, association=assoc, data=vals)  # type: ignore[arg-type]
            else:
                pos += 1

    while pos < n_tok:
        tok = tokens[pos].upper()
        if tok == "POINTS":
            npts = int(tokens[pos + 1])
            _dtype = tokens[pos + 2]
            pos += 3
            coords = np.array([float(tokens[pos + k]) for k in range(npts * 3)], dtype=np.float32).reshape(npts, 3)
            points = coords
            pos += npts * 3
        elif tok in ("POLYGONS", "LINES", "VERTICES", "TRIANGLE_STRIPS"):
            ncells = int(tokens[pos + 1])
            _total = int(tokens[pos + 2])
            pos += 3
            ctype = 7 if tok == "POLYGONS" else (4 if tok == "LINES" else (1 if tok == "VERTICES" else 6))
            for _ in range(ncells):
                cnt = int(tokens[pos])
                pos += 1
                nodes = np.array([int(tokens[pos + k]) for k in range(cnt)], dtype=np.int64)
                pos += cnt
                poly_lists.append((ctype, nodes))
        elif tok == "CELLS":
            ncells = int(tokens[pos + 1])
            _total = int(tokens[pos + 2])
            pos += 3
            for _ in range(ncells):
                cnt = int(tokens[pos])
                pos += 1
                nodes = np.array([int(tokens[pos + k]) for k in range(cnt)], dtype=np.int64)
                pos += cnt
                cell_lists.append(nodes)
        elif tok == "CELL_TYPES":
            ntypes = int(tokens[pos + 1])
            pos += 2
            cell_types = np.array([int(tokens[pos + k]) for k in range(ntypes)], dtype=np.int32)
            pos += ntypes
        elif tok == "POINT_DATA":
            mode = "point"
            expected_n = int(tokens[pos + 1])
            pos += 2
            parse_attribute_section(mode, expected_n)
        elif tok == "CELL_DATA":
            mode = "cell"
            expected_n = int(tokens[pos + 1])
            pos += 2
            parse_attribute_section(mode, expected_n)
        else:
            pos += 1

    if cell_lists:
        if cell_types is None:
            cell_types = np.full(len(cell_lists), 10, dtype=np.int32)
        all_cells = [(int(cell_types[i]), cell_lists[i]) for i in range(len(cell_lists))]
    else:
        all_cells = poly_lists

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(all_cells)

    # Remap cell fields to surface cells if volume cells were skinned
    remapped_fields: dict[str, FemField] = {}
    for k, f in fields.items():
        if f.association == "cell" and len(surf_to_cell) > 0 and f.num_tuples == len(all_cells):
            remapped_fields[k] = FemField(
                name=f.name,
                association="cell",
                data=f.data[surf_to_cell],
                component_names=f.component_names,
                provenance=f.provenance,
            )
        else:
            remapped_fields[k] = f

    # Auto-derive Von Mises for stress tensors
    append_derived_von_mises(remapped_fields, None, warnings, name_keywords=("stress", "sigm"))

    raw_pt_groups = {k: f.data for k, f in fields.items() if f.association == "point"}
    raw_cell_groups = {k: f.data for k, f in fields.items() if f.association == "cell"}
    prep_legacy = _prepare_flat_cell_arrays(all_cells)
    legacy_groups = (
        extract_vtk_style_groups(
            points,
            prep_legacy[0],
            prep_legacy[1],
            prep_legacy[2],
            surf_to_cell,
            polys,
            lines,
            raw_pt_groups,
            raw_cell_groups,
        )
        if prep_legacy is not None
        else []
    )

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Step 0",
        points=points,
        polys=polys,
        lines=lines,
        fields=remapped_fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(
        source_path=str(path),
        format_name="vtk",
        solver_hint="vtk",
        groups=legacy_groups,
        timesteps=[ts],
        warnings=warnings,
    )


def _read_legacy_vtk_binary(path: Path, raw: bytes, pos: int, is_unstructured: bool) -> FemDataset:
    """Minimal big-endian legacy binary VTK reader with optional meshio fallback."""
    warnings: list[str] = []
    try:
        import meshio  # type: ignore

        mesh = meshio.read(str(path))
        return _from_meshio(mesh, path, "vtk")
    except ImportError:
        pass
    except Exception as exc:
        warnings.append(f"meshio failed on legacy binary VTK ({exc}); fell back to built-in reader.")

    def read_line() -> str:
        nonlocal pos
        while pos < len(raw) and raw[pos : pos + 1] in (b"\n", b"\r"):
            pos += 1
        end = raw.find(b"\n", pos)
        if end == -1:
            end = len(raw)
        line = raw[pos:end].decode("utf-8", errors="replace").strip()
        pos = end + 1
        return line

    points = np.zeros((0, 3), dtype=np.float32)
    all_cells: list[tuple[int, np.ndarray]] = []
    cell_lists: list[np.ndarray] = []
    cell_types: np.ndarray | None = None

    while pos < len(raw):
        line = read_line()
        if not line:
            continue
        parts = line.split()
        kw = parts[0].upper()
        if kw == "POINTS":
            n = int(parts[1])
            dt = _LEGACY_DTYPE_MAP.get(parts[2].lower(), "f4")
            arr = np.frombuffer(raw, dtype=">" + dt, count=n * 3, offset=pos).astype(np.float32).reshape(n, 3)
            points = arr
            pos += n * 3 * np.dtype(">" + dt).itemsize
        elif kw in ("POLYGONS", "LINES", "VERTICES"):
            ncells = int(parts[1])
            total_ints = int(parts[2])
            flat = np.frombuffer(raw, dtype=">i4", count=total_ints, offset=pos)
            pos += total_ints * 4
            ctype = 7 if kw == "POLYGONS" else (4 if kw == "LINES" else 1)
            idx = 0
            for _ in range(ncells):
                c = int(flat[idx])
                all_cells.append((ctype, flat[idx + 1 : idx + 1 + c].astype(np.int64)))
                idx += 1 + c
        elif kw == "CELLS":
            ncells = int(parts[1])
            total_ints = int(parts[2])
            flat = np.frombuffer(raw, dtype=">i4", count=total_ints, offset=pos)
            pos += total_ints * 4
            idx = 0
            for _ in range(ncells):
                c = int(flat[idx])
                cell_lists.append(flat[idx + 1 : idx + 1 + c].astype(np.int64))
                idx += 1 + c
        elif kw == "CELL_TYPES":
            nt = int(parts[1])
            cell_types = np.frombuffer(raw, dtype=">i4", count=nt, offset=pos).astype(np.int32)
            pos += nt * 4
        elif kw in ("POINT_DATA", "CELL_DATA"):
            # Binary legacy attribute blocks vary significantly; bail cleanly after geometry
            break

    if is_unstructured and cell_lists:
        if cell_types is None:
            cell_types = np.full(len(cell_lists), 10, dtype=np.int32)
        all_cells = [(int(cell_types[i]), cell_lists[i]) for i in range(len(cell_lists))]

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(all_cells)
    prep_bin = _prepare_flat_cell_arrays(all_cells)
    bin_groups = (
        extract_vtk_style_groups(
            points,
            prep_bin[0],
            prep_bin[1],
            prep_bin[2],
            surf_to_cell,
            polys,
            lines,
            {},
            {},
        )
        if prep_bin is not None
        else []
    )
    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Step 0",
        points=points,
        polys=polys,
        lines=lines,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(
        source_path=str(path),
        format_name="vtk",
        solver_hint="vtk",
        groups=bin_groups,
        timesteps=[ts],
        warnings=warnings,
    )


def _from_meshio(mesh: Any, path: Path, fmt: str) -> FemDataset:
    """Convert an optional meshio.Mesh object into FemDataset."""
    meshio_to_vtk = {
        "vertex": 1,
        "line": 3,
        "triangle": 5,
        "quad": 9,
        "tetra": 10,
        "hexahedron": 12,
        "wedge": 13,
        "pyramid": 14,
        "line3": 21,
        "triangle6": 22,
        "quad8": 23,
        "tetra10": 24,
        "hexahedron20": 25,
    }
    pts = np.asarray(mesh.points, dtype=np.float32)
    if pts.shape[1] == 2:
        pts = np.column_stack([pts, np.zeros(len(pts), dtype=np.float32)])
    all_cells: list[tuple[int, np.ndarray]] = []
    for block in mesh.cells:
        vtype = meshio_to_vtk.get(block.type, 7)
        for row in block.data:
            all_cells.append((vtype, np.asarray(row, dtype=np.int64)))

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(all_cells)
    fields: dict[str, FemField] = {}
    raw_pt_m: dict[str, np.ndarray] = {}
    raw_cell_m: dict[str, np.ndarray] = {}
    for name, data in (mesh.point_data or {}).items():
        raw_pt_m[name] = np.asarray(data)
        fields[name] = FemField(name=name, association="point", data=np.asarray(data, dtype=np.float32))
    for name, blocks in (mesh.cell_data or {}).items():
        stacked_raw = np.concatenate([np.asarray(b) for b in blocks], axis=0)
        raw_cell_m[name] = stacked_raw
        stacked = np.asarray(stacked_raw, dtype=np.float32)
        if len(surf_to_cell) > 0 and len(stacked) == len(all_cells):
            stacked = stacked[surf_to_cell]
        fields[name] = FemField(name=name, association="cell", data=stacked)

    prep_m = _prepare_flat_cell_arrays(all_cells)
    meshio_groups = (
        extract_vtk_style_groups(
            pts,
            prep_m[0],
            prep_m[1],
            prep_m[2],
            surf_to_cell,
            polys,
            lines,
            raw_pt_m,
            raw_cell_m,
        )
        if prep_m is not None
        else []
    )
    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Step 0",
        points=pts,
        polys=polys,
        lines=lines,
        fields=fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(source_path=str(path), format_name=fmt, solver_hint="vtk", groups=meshio_groups, timesteps=[ts])


def _offset_vtk_cells(arr: np.ndarray, offset: int) -> np.ndarray:
    """Shift vertex indices inside flat VTK cell array `[n, v0..vn-1, ...]` by `offset`."""
    if arr.size == 0 or offset == 0:
        return arr
    out = arr.copy()
    idx = 0
    while idx < len(out):
        n = int(out[idx])
        if idx + 1 + n > len(out):
            break
        out[idx + 1 : idx + 1 + n] += offset
        idx += 1 + n
    return out


def read_pvtu(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read parallel VTK UnstructuredGrid (.pvtu) referencing one or more MPI rank .vtu pieces."""
    p = Path(path)
    root = ET.fromstring(p.read_text(encoding="utf-8", errors="replace"))
    grid = root.find(".//PUnstructuredGrid")
    if grid is None:
        raise ValueError(f"Missing <PUnstructuredGrid> in {p}")
    pieces = [elem.attrib.get("Source", "") for elem in grid.findall("Piece") if elem.attrib.get("Source")]
    if not pieces:
        raise ValueError(f"No <Piece Source=.../> entries found in {p}")

    sub_datasets: list[FemDataset] = []
    warnings: list[str] = []
    for rel in pieces:
        target = (p.parent / rel.replace("\\", "/")).resolve()
        if not target.exists():
            warnings.append(f"Missing PVTU piece file: {target}")
            continue
        sub = read_vtk_file(target, include_volume=include_volume)
        sub_datasets.append(sub)
        warnings.extend(sub.warnings)

    if not sub_datasets:
        raise FileNotFoundError(f"None of the .vtu piece files referenced by {p} could be found")
    if len(sub_datasets) == 1:
        sub_datasets[0].source_path = str(p)
        sub_datasets[0].format_name = "pvtu"
        sub_datasets[0].warnings = list(dict.fromkeys(warnings))
        return sub_datasets[0]

    pts_list: list[np.ndarray] = []
    polys_list: list[np.ndarray] = []
    lines_list: list[np.ndarray] = []
    vol_pts_list: list[np.ndarray] = []
    vol_conn_list: list[np.ndarray] = []
    vol_types_list: list[np.ndarray] = []
    vol_offsets_list: list[np.ndarray] = []
    summary: dict[str, int] = {}
    num_vol = 0
    num_surf = 0
    pt_offset = 0
    conn_offset = 0

    common_field_names = set(sub_datasets[0].timesteps[0].fields.keys())
    for sd in sub_datasets[1:]:
        common_field_names &= set(sd.timesteps[0].fields.keys())

    field_chunks: dict[str, list[np.ndarray]] = {fn: [] for fn in common_field_names}
    raw_vol_chunks: dict[str, list[np.ndarray]] = {}

    for sd in sub_datasets:
        ts = sd.timesteps[0]
        pts_list.append(ts.points)
        polys_list.append(_offset_vtk_cells(ts.polys, pt_offset))
        lines_list.append(_offset_vtk_cells(ts.lines, pt_offset))
        if ts.volume_points is not None and ts.volume_connectivity is not None and ts.volume_cell_types is not None:
            vol_pts_list.append(ts.volume_points)
            vol_conn_list.append(ts.volume_connectivity + pt_offset)
            vol_types_list.append(ts.volume_cell_types)
            if ts.volume_offsets is not None:
                vol_offsets_list.append(ts.volume_offsets + conn_offset)
                conn_offset += len(ts.volume_connectivity)
        for k, v in ts.cell_types_summary.items():
            summary[k] = summary.get(k, 0) + v
        num_vol += ts.num_volume_cells
        num_surf += ts.num_surface_cells
        for fn in common_field_names:
            field_chunks[fn].append(ts.fields[fn].data)
        for fn, rarr in ts.raw_volume_cell_fields.items():
            raw_vol_chunks.setdefault(fn, []).append(rarr)
        pt_offset += ts.num_points

    merged_fields: dict[str, FemField] = {}
    ts0_ref = sub_datasets[0].timesteps[0]
    for fn, chunks in field_chunks.items():
        if len(chunks) != len(sub_datasets):
            continue
        ref = ts0_ref.fields[fn]
        merged_fields[fn] = FemField(
            name=ref.name,
            association=ref.association,
            data=np.concatenate(chunks, axis=0),
            component_names=ref.component_names,
            unit=ref.unit,
            provenance=ref.provenance,
            source_name=ref.source_name,
        )

    merged_raw_vol = {
        fn: np.concatenate(chunks, axis=0)
        for fn, chunks in raw_vol_chunks.items()
        if len(chunks) == len(sub_datasets)
    }

    ts_merged = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Step 0",
        points=np.vstack(pts_list) if pts_list else np.zeros((0, 3), dtype=np.float32),
        polys=np.concatenate(polys_list) if polys_list else np.zeros((0,), dtype=np.uint32),
        lines=np.concatenate(lines_list) if lines_list else np.zeros((0,), dtype=np.uint32),
        fields=merged_fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        volume_points=np.vstack(vol_pts_list) if vol_pts_list else None,
        volume_connectivity=np.concatenate(vol_conn_list) if vol_conn_list else None,
        volume_cell_types=np.concatenate(vol_types_list) if vol_types_list else None,
        volume_offsets=np.concatenate(vol_offsets_list) if vol_offsets_list else None,
        raw_volume_cell_fields=merged_raw_vol,
    )
    piece_labels = [Path(sd.source_path).stem for sd in sub_datasets]
    merged_groups = merge_piece_groups(sub_datasets, piece_labels=piece_labels)

    return FemDataset(
        source_path=str(p),
        format_name="pvtu",
        solver_hint="fenicsx",
        groups=merged_groups,
        timesteps=[ts_merged],
        warnings=list(dict.fromkeys(warnings)),
    )


def read_vtk_file(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Dispatch .vtu, .vtp, .pvtu, or .vtk files."""
    p = Path(path)
    ext = p.suffix.lower()
    if ext in (".vtu", ".vtp"):
        return read_vtk_xml(p, include_volume=include_volume)
    if ext == ".pvtu":
        return read_pvtu(p, include_volume=include_volume)
    if ext == ".vtk":
        return read_legacy_vtk(p)
    raise ValueError(f"Unsupported VTK extension: {ext}")
