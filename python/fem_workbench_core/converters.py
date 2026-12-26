"""High-level FEM loader, VTU converter, and FWB1 exporter."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import numpy as np

from .gmsh_runner import run_gmsh_workflow
from .readers.bp_reader import inspect_bp, read_bp
from .readers.cdb_reader import read_ansys_cdb
from .readers.inp_reader import read_abaqus_inp
from .readers.med_reader import read_med_rmed
from .readers.msh_reader import read_gmsh_msh
from .readers.npz_reader import inspect_npz, read_npz
from .readers.odb_reader import read_abaqus_odb
from .readers.proprietary_diag import inspect_proprietary_result, load_proprietary_or_explain
from .readers.pvd_reader import read_pvd
from .readers.vtk_reader import read_vtk_file
from .readers.xdmf_reader import read_xdmf
from .schema import FemDataset, FemTimeStep, encode_fwb1


def load_fem_dataset(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Load any supported FEM mesh or result file into a unified FemDataset."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"FEM file not found: {p}")
    ext = p.suffix.lower()

    if ext in (".vtu", ".vtp", ".pvtu", ".vtk"):
        return read_vtk_file(p, include_volume=include_volume)
    if ext == ".pvd":
        return read_pvd(p, include_volume=include_volume)
    if ext in (".med", ".rmed"):
        return read_med_rmed(p, include_volume=include_volume)
    if ext in (".xdmf", ".xmf"):
        return read_xdmf(p, include_volume=include_volume)
    if ext == ".bp":
        return read_bp(p)
    if ext == ".npz":
        return read_npz(p)
    if ext == ".msh":
        return read_gmsh_msh(p, include_volume=include_volume)
    if ext in (".geo", ".brep", ".step", ".stp", ".iges", ".igs"):
        return run_gmsh_workflow(p, include_volume=include_volume)
    if ext == ".inp":
        return read_abaqus_inp(p, include_volume=include_volume)
    if ext in (".cdb", ".dat"):
        return read_ansys_cdb(p, include_volume=include_volume)
    if ext == ".odb":
        return read_abaqus_odb(p, include_volume=include_volume)
    if ext in (".rst", ".rth", ".rmg", ".rfl"):
        return load_proprietary_or_explain(p)
    raise ValueError(f"Unsupported FEM file format: '{ext}' ({p})")


def export_fwb_payload(dataset: FemDataset, output_path: str | Path, compress: str = "never") -> Path:
    """Write a FemDataset to a compact binary FWB1 (or FWBZ zlib-compressed) file."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    raw = encode_fwb1(dataset, compress=False)
    if compress == "always" or (compress == "auto" and len(raw) > 512 * 1024):
        import struct
        import zlib

        comp = zlib.compress(raw, level=6)
        if len(comp) + 8 < len(raw):
            out.write_bytes(b"FWBZ" + struct.pack("<I", len(raw)) + comp)
            return out
    out.write_bytes(raw)
    return out


def _timestep_to_vtu_xml(ts: FemTimeStep) -> str:
    """Serialize a FemTimeStep surface/mesh into clean ASCII VTK XML (.vtu)."""
    # Extract polygons from flat VTK poly array [n, i0, i1, ..., n, ...]
    conn_list: list[int] = []
    offsets: list[int] = []
    types: list[int] = []
    arr = ts.polys
    idx = 0
    while idx < len(arr):
        n = int(arr[idx])
        conn_list.extend(int(v) for v in arr[idx + 1 : idx + 1 + n])
        offsets.append(len(conn_list))
        types.append(5 if n == 3 else (9 if n == 4 else 7))
        idx += 1 + n

    root = ET.Element(
        "VTKFile",
        type="UnstructuredGrid",
        version="0.1",
        byte_order="LittleEndian",
    )
    ug = ET.SubElement(root, "UnstructuredGrid")
    piece = ET.SubElement(
        ug,
        "Piece",
        NumberOfPoints=str(ts.num_points),
        NumberOfCells=str(len(offsets)),
    )

    pts_el = ET.SubElement(piece, "Points")
    pts_da = ET.SubElement(
        pts_el, "DataArray", type="Float32", NumberOfComponents="3", format="ascii"
    )
    pts_da.text = " ".join(f"{v:.7g}" for v in ts.points.reshape(-1))

    cells_el = ET.SubElement(piece, "Cells")
    for name, dtype, values in (
        ("connectivity", "Int32", conn_list),
        ("offsets", "Int32", offsets),
        ("types", "UInt8", types),
    ):
        da = ET.SubElement(cells_el, "DataArray", type=dtype, Name=name, format="ascii")
        da.text = " ".join(str(v) for v in values)

    pd_el = ET.SubElement(piece, "PointData")
    cd_el = ET.SubElement(piece, "CellData")

    for f in ts.fields.values():
        target = pd_el if f.association == "point" else cd_el
        da = ET.SubElement(
            target,
            "DataArray",
            type="Float32",
            Name=f.name,
            NumberOfComponents=str(f.num_components),
            format="ascii",
        )
        for i, cname in enumerate(f.component_names[: f.num_components]):
            da.set(f"ComponentName{i}", cname)
        da.text = " ".join(f"{float(v):.7g}" for v in f.data.reshape(-1))

    ET.indent(root, space="  ")
    return '<?xml version="1.0"?>\n' + ET.tostring(root, encoding="unicode")


def convert_to_vtu(
    input_path: str | Path,
    output_path: str | Path,
    timestep_index: int = 0,
) -> dict[str, Any]:
    """Convert a supported FEM file (MED/RMED/XDMF/NPZ/VTK) to a .vtu file."""
    ds = load_fem_dataset(input_path)
    if not ds.timesteps:
        raise ValueError(f"No timesteps available in {input_path}")
    if timestep_index < 0 or timestep_index >= len(ds.timesteps):
        raise IndexError(
            f"timestep_index {timestep_index} out of range (0..{len(ds.timesteps) - 1})"
        )
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    xml_text = _timestep_to_vtu_xml(ds.timesteps[timestep_index])
    out.write_text(xml_text, encoding="utf-8")
    return {
        "inputPath": str(input_path),
        "outputPath": str(out),
        "timestepIndex": timestep_index,
        "summary": ds.summary(),
    }


def inspect_fem_file(path: str | Path) -> dict[str, Any]:
    """Inspect any FEM file (with specialized handling for .npz and .bp)."""
    p = Path(path)
    ext = p.suffix.lower()
    if ext == ".npz":
        info = inspect_npz(p)
        if info["canRenderMesh"]:
            try:
                ds = read_npz(p)
                info["summary"] = ds.summary()
            except Exception as exc:
                info["loadError"] = str(exc)
        return info
    if ext == ".bp":
        return inspect_bp(p)
    if ext in (".odb", ".rst", ".rth", ".rmg", ".rfl"):
        return inspect_proprietary_result(p)
    return load_fem_dataset(p).summary()
