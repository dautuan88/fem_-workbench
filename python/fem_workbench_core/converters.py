"""High-level FEM loader, VTU converter, and FWB1 exporter."""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import numpy as np

from .gmsh_runner import run_gmsh_workflow
from .readers.bp_reader import inspect_bp, read_bp
from .readers.cdb_reader import read_ansys_cdb
from .readers.fil_frd_reader import read_abaqus_fil, read_calculix_frd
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


_GMSH_PY_RE = re.compile(
    r"(?:^|\n)\s*(?:import\s+gmsh\b|from\s+gmsh\b)|(?:^|\n)[^#\n]*gmsh\.(?:initialize|model|option|fltk)\s*\("
)
_FENICS_PY_RE = re.compile(r"\b(?:dolfinx|fenics)\b")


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
    if ext == ".py":
        sample = p.read_text(encoding="utf-8", errors="ignore")[:8192]
        if _GMSH_PY_RE.search(sample) and not _FENICS_PY_RE.search(sample):
            return run_gmsh_workflow(p, include_volume=include_volume)
        raise ValueError(
            f"Python script '{p.name}' is not a standalone Gmsh model script (execute FEniCSx via solver runner to export .vtu/.pvd)."
        )
    if ext == ".inp":
        return read_abaqus_inp(p, include_volume=include_volume)
    if ext == ".fil":
        return read_abaqus_fil(p)
    if ext == ".frd":
        return read_calculix_frd(p)
    if ext == ".dat":
        inp_cand = p.with_suffix(".inp")
        if inp_cand.is_file():
            return read_abaqus_inp(inp_cand, include_volume=include_volume)
        return read_ansys_cdb(p, include_volume=include_volume)
    if ext == ".cdb":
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


def _append_vtu_data_array(
    parent: ET.Element,
    name: str,
    arr: np.ndarray,
    component_names: list[str] | None = None,
) -> None:
    data = np.asarray(arr, dtype=np.float32)
    n_comp = 1 if data.ndim == 1 else int(data.reshape(data.shape[0], -1).shape[1])
    da = ET.SubElement(
        parent,
        "DataArray",
        type="Float32",
        Name=name,
        NumberOfComponents=str(n_comp),
        format="ascii",
    )
    if component_names:
        for i, cname in enumerate(component_names[:n_comp]):
            da.set(f"ComponentName{i}", cname)
    da.text = " ".join(f"{float(v):.7g}" for v in data.reshape(-1))


def _timestep_to_vtu_xml(ts: FemTimeStep) -> str:
    """Serialize a FemTimeStep (preserving volumetric/1D/2D topology & fields) into ASCII VTK XML (.vtu)."""
    use_volume = (
        ts.volume_points is not None
        and ts.volume_connectivity is not None
        and ts.volume_offsets is not None
        and ts.volume_cell_types is not None
        and len(ts.volume_cell_types) > 0
    )
    if use_volume:
        pts_arr = np.asarray(ts.volume_points, dtype=np.float32).reshape(-1, 3)
        conn_list = [int(v) for v in ts.volume_connectivity]  # type: ignore[union-attr]
        offsets = [int(v) for v in ts.volume_offsets]  # type: ignore[union-attr]
        types = [int(v) for v in ts.volume_cell_types]  # type: ignore[union-attr]
    else:
        pts_arr = np.asarray(ts.points, dtype=np.float32).reshape(-1, 3)
        conn_list = []
        offsets = []
        types = []
        arr = ts.polys
        idx = 0
        while idx < len(arr):
            n = int(arr[idx])
            conn_list.extend(int(v) for v in arr[idx + 1 : idx + 1 + n])
            offsets.append(len(conn_list))
            types.append(5 if n == 3 else (9 if n == 4 else 7))
            idx += 1 + n
        if not offsets and len(ts.lines) > 0:
            larr = ts.lines
            lidx = 0
            while lidx < len(larr):
                n = int(larr[lidx])
                if n >= 2:
                    conn_list.extend(int(v) for v in larr[lidx + 1 : lidx + 1 + n])
                    offsets.append(len(conn_list))
                    types.append(3 if n == 2 else 4)
                lidx += 1 + n

    n_pts = int(pts_arr.shape[0])
    n_cells = len(offsets)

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
        NumberOfPoints=str(n_pts),
        NumberOfCells=str(n_cells),
    )

    pts_el = ET.SubElement(piece, "Points")
    pts_da = ET.SubElement(
        pts_el, "DataArray", type="Float32", NumberOfComponents="3", format="ascii"
    )
    pts_da.text = " ".join(f"{v:.7g}" for v in pts_arr.reshape(-1))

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
        if f.association == "point" and f.num_tuples == n_pts:
            _append_vtu_data_array(pd_el, f.name, f.data, f.component_names)

    if use_volume:
        for fname, raw_arr in ts.raw_volume_cell_fields.items():
            raw_np = np.asarray(raw_arr)
            if raw_np.shape[0] != n_cells:
                continue
            ref_field = ts.fields.get(fname)
            cnames = ref_field.component_names if ref_field is not None else None
            _append_vtu_data_array(cd_el, fname, raw_np, cnames)
    else:
        for f in ts.fields.values():
            if f.association == "cell" and f.num_tuples == n_cells:
                _append_vtu_data_array(cd_el, f.name, f.data, f.component_names)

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
