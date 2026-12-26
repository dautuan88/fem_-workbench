"""Tests for VTU/VTP/VTK (ASCII, base64, appended+zlib) and PVD readers."""

from __future__ import annotations

import base64
import struct
import zlib
from pathlib import Path

import numpy as np

from fem_workbench_core import load_fem_dataset
from fem_workbench_core.schema import encode_fwb1


def _write_tetra_vtu_ascii(path: Path) -> None:
    # Single tetrahedron + second tetrahedron sharing face (0,1,2)
    xml = """<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="5" NumberOfCells="2">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">
          0 0 0  1 0 0  0 1 0  0 0 1  0 0 -1
        </DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">
          0 1 2 3  0 2 1 4
        </DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">
          4 8
        </DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">
          10 10
        </DataArray>
      </Cells>
      <PointData>
        <DataArray type="Float32" Name="DEPL" NumberOfComponents="3" ComponentName0="DX" ComponentName1="DY" ComponentName2="DZ" format="ascii">
          0 0 0  0.1 0 0  0 0.2 0  0 0 0.3  0 0 -0.1
        </DataArray>
      </PointData>
      <CellData>
        <DataArray type="Float32" Name="SIGM" NumberOfComponents="6" ComponentName0="SIXX" ComponentName1="SIYY" ComponentName2="SIZZ" ComponentName3="SIXY" ComponentName4="SIXZ" ComponentName5="SIYZ" format="ascii">
          100 0 0 0 0 0  200 0 0 0 0 0
        </DataArray>
      </CellData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>
"""
    path.write_text(xml, encoding="utf-8")


def _encode_vtk_zlib_block(arr: np.ndarray) -> bytes:
    raw = arr.tobytes()
    comp = zlib.compress(raw)
    # VTK zlib header: [num_blocks=1, block_size=len(raw), last_block_size=len(raw), compressed_size]
    hdr = struct.pack("<4I", 1, len(raw), len(raw), len(comp))
    return hdr + comp


def test_vtu_ascii_surface_extraction_and_von_mises(tmp_path: Path) -> None:
    p = tmp_path / "two_tets.vtu"
    _write_tetra_vtu_ascii(p)
    ds = load_fem_dataset(p)
    assert ds.format_name == "vtu"
    assert len(ds.timesteps) == 1
    ts = ds.timesteps[0]
    assert ts.num_points == 5
    assert ts.num_volume_cells == 2
    # Two tets sharing 1 interior face -> 8 - 2 = 6 outer boundary triangles
    assert ts.num_surface_cells == 6
    assert "DEPL" in ts.fields
    assert "SIGM" in ts.fields
    assert "SIGM_VonMises" in ts.fields
    vm = ts.fields["SIGM_VonMises"].data
    assert vm.shape == (6,)
    assert set(np.round(vm, 3).tolist()) == {100.0, 200.0}

    fwb = encode_fwb1(ds)
    assert fwb[:4] == b"FWB1"


def test_vtu_appended_zlib(tmp_path: Path) -> None:
    pts = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], dtype="<f4")
    conn = np.arange(8, dtype="<i4")
    offsets = np.array([8], dtype="<i4")
    types = np.array([12], dtype="<u1")  # VTK_HEXAHEDRON
    temp = np.linspace(20.0, 90.0, 8, dtype="<f4")

    blocks = [
        _encode_vtk_zlib_block(pts),
        _encode_vtk_zlib_block(conn),
        _encode_vtk_zlib_block(offsets),
        _encode_vtk_zlib_block(types),
        _encode_vtk_zlib_block(temp),
    ]
    offsets_bytes = []
    pos = 0
    for b in blocks:
        offsets_bytes.append(pos)
        pos += len(b)

    xml = f"""<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian" compressor="vtkZLibDataCompressor">
  <UnstructuredGrid>
    <Piece NumberOfPoints="8" NumberOfCells="1">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="appended" offset="{offsets_bytes[0]}"/>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="appended" offset="{offsets_bytes[1]}"/>
        <DataArray type="Int32" Name="offsets" format="appended" offset="{offsets_bytes[2]}"/>
        <DataArray type="UInt8" Name="types" format="appended" offset="{offsets_bytes[3]}"/>
      </Cells>
      <PointData>
        <DataArray type="Float32" Name="Temperature" format="appended" offset="{offsets_bytes[4]}"/>
      </PointData>
    </Piece>
  </UnstructuredGrid>
  <AppendedData encoding="raw">
   _""".encode("utf-8") + b"".join(blocks) + b"\n  </AppendedData>\n</VTKFile>\n"

    p = tmp_path / "hex_zlib.vtu"
    p.write_bytes(xml)

    ds = load_fem_dataset(p)
    ts = ds.timesteps[0]
    assert ts.num_points == 8
    assert ts.num_volume_cells == 1
    assert ts.num_surface_cells == 6
    assert np.allclose(ts.fields["Temperature"].data, temp)


def test_vtp_inline_base64_and_legacy_vtk_and_pvd(tmp_path: Path) -> None:
    pts = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype="<f4")
    conn = np.array([0, 1, 2], dtype="<i4")
    offsets = np.array([3], dtype="<i4")

    def b64(a: np.ndarray) -> str:
        raw = a.tobytes()
        return base64.b64encode(struct.pack("<I", len(raw)) + raw).decode("ascii")

    vtp = tmp_path / "tri.vtp"
    vtp.write_text(
        f"""<?xml version="1.0"?>
<VTKFile type="PolyData" version="0.1" byte_order="LittleEndian">
  <PolyData>
    <Piece NumberOfPoints="3" NumberOfPolys="1">
      <Points><DataArray type="Float32" NumberOfComponents="3" format="binary">{b64(pts)}</DataArray></Points>
      <Polys>
        <DataArray type="Int32" Name="connectivity" format="binary">{b64(conn)}</DataArray>
        <DataArray type="Int32" Name="offsets" format="binary">{b64(offsets)}</DataArray>
      </Polys>
    </Piece>
  </PolyData>
</VTKFile>""",
        encoding="utf-8",
    )
    ds_vtp = load_fem_dataset(vtp)
    assert ds_vtp.timesteps[0].num_surface_cells == 1

    vtk_p = tmp_path / "plate.vtk"
    vtk_p.write_text(
        """# vtk DataFile Version 3.0
Plate
ASCII
DATASET POLYDATA
POINTS 3 float
0 0 0
1 0 0
0 1 0
POLYGONS 1 4
3 0 1 2
POINT_DATA 3
SCALARS Pressure float 1
LOOKUP_TABLE default
10.0 20.0 30.0
""",
        encoding="utf-8",
    )
    ds_vtk = load_fem_dataset(vtk_p)
    assert np.allclose(ds_vtk.timesteps[0].fields["Pressure"].data, [10.0, 20.0, 30.0])

    # PVD collection
    t0 = tmp_path / "step0.vtu"
    t1 = tmp_path / "step1.vtu"
    _write_tetra_vtu_ascii(t0)
    _write_tetra_vtu_ascii(t1)
    pvd = tmp_path / "series.pvd"
    pvd.write_text(
        """<?xml version="1.0"?>
<VTKFile type="Collection" version="0.1">
  <Collection>
    <DataSet timestep="0.0" file="step0.vtu"/>
    <DataSet timestep="0.5" file="step1.vtu"/>
  </Collection>
</VTKFile>""",
        encoding="utf-8",
    )
    ds_pvd = load_fem_dataset(pvd)
    assert len(ds_pvd.timesteps) == 2
    assert ds_pvd.timesteps[1].time_value == 0.5


def test_cli_load_omits_volume_cache_while_library_retains_it(tmp_path: Path) -> None:
    import json
    import subprocess
    import sys

    vtu = tmp_path / "vol.vtu"
    _write_tetra_vtu_ascii(vtu)
    out_fwb = tmp_path / "skin.fwb"
    proc = subprocess.run(
        [sys.executable, "-m", "fem_workbench_core", "load", str(vtu), "--out", str(out_fwb)],
        check=True,
        capture_output=True,
        text=True,
    )
    assert out_fwb.exists()
    payload_info = json.loads(proc.stdout)
    assert payload_info["ok"] is True

    ds_no_vol = load_fem_dataset(vtu, include_volume=False)
    assert ds_no_vol.timesteps[0].num_volume_cells == 2
    assert ds_no_vol.timesteps[0].volume_connectivity is None

    ds_with_vol = load_fem_dataset(vtu, include_volume=True)
    assert ds_with_vol.timesteps[0].volume_connectivity is not None


def test_pvtu_mpi_merge_lagrange_cells_and_pvd_dedup(tmp_path: Path) -> None:
    """Verify live DOLFINx-style .pvtu + VTK_LAGRANGE_HEXAHEDRON (72) + duplicate timestep=0 deduplication."""
    p0 = tmp_path / "beam_p0_000000.vtu"
    p1 = tmp_path / "beam_p0_000001.vtu"
    p2 = tmp_path / "beam_p1_000001.vtu"

    # Fieldless initial mesh write emitted by DOLFINx VTKFile.write_mesh
    p0.write_text(
        """<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="2.2">
  <UnstructuredGrid>
    <Piece NumberOfPoints="8" NumberOfCells="1">
      <Points><DataArray type="Float64" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 1 1 0 0 1 0 0 0 1 1 0 1 1 1 1 0 1 1</DataArray></Points>
      <Cells>
        <DataArray type="Int64" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7</DataArray>
        <DataArray type="Int64" Name="offsets" format="ascii">8</DataArray>
        <DataArray type="Int8" Name="types" format="ascii">72</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>""",
        encoding="utf-8",
    )
    # Two MPI rank pieces at timestep=0 with Lagrange Hex (type 72) and displacement DEPL
    p1.write_text(
        """<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="2.2">
  <UnstructuredGrid>
    <Piece NumberOfPoints="8" NumberOfCells="1">
      <PointData>
        <DataArray type="Float64" Name="DEPL" NumberOfComponents="3" format="ascii">0 0 0 0 0 0 0 0 0 0 0 0 0 0 -1 0 0 -1 0 0 -1 0 0 -1</DataArray>
      </PointData>
      <Points><DataArray type="Float64" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 1 1 0 0 1 0 0 0 1 1 0 1 1 1 1 0 1 1</DataArray></Points>
      <Cells>
        <DataArray type="Int64" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7</DataArray>
        <DataArray type="Int64" Name="offsets" format="ascii">8</DataArray>
        <DataArray type="Int8" Name="types" format="ascii">72</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>""",
        encoding="utf-8",
    )
    p2.write_text(
        """<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="2.2">
  <UnstructuredGrid>
    <Piece NumberOfPoints="8" NumberOfCells="1">
      <PointData>
        <DataArray type="Float64" Name="DEPL" NumberOfComponents="3" format="ascii">0 0 0 0 0 0 0 0 0 0 0 0 0 0 -2 0 0 -2 0 0 -2 0 0 -2</DataArray>
      </PointData>
      <Points><DataArray type="Float64" NumberOfComponents="3" format="ascii">1 0 0 2 0 0 2 1 0 1 1 0 1 0 1 2 0 1 2 1 1 1 1 1</DataArray></Points>
      <Cells>
        <DataArray type="Int64" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7</DataArray>
        <DataArray type="Int64" Name="offsets" format="ascii">8</DataArray>
        <DataArray type="Int8" Name="types" format="ascii">72</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>""",
        encoding="utf-8",
    )

    pvtu0 = tmp_path / "beam000000.pvtu"
    pvtu0.write_text(
        '<VTKFile type="PUnstructuredGrid" version="1.0"><PUnstructuredGrid><Piece Source="beam_p0_000000.vtu"/></PUnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    pvtu1 = tmp_path / "beam000001.pvtu"
    pvtu1.write_text(
        '<VTKFile type="PUnstructuredGrid" version="1.0"><PUnstructuredGrid><Piece Source="beam_p0_000001.vtu"/><Piece Source="beam_p1_000001.vtu"/></PUnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    pvd = tmp_path / "beam.pvd"
    pvd.write_text(
        """<?xml version="1.0"?>
<VTKFile type="Collection" version="1.0">
  <Collection>
    <DataSet timestep="0" part="0" file="beam000000.pvtu"/>
    <DataSet timestep="0" part="0" file="beam000001.pvtu"/>
  </Collection>
</VTKFile>""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(pvd)
    assert len(ds.timesteps) == 1
    ts = ds.timesteps[0]
    assert ts.num_points == 16
    assert ts.num_volume_cells == 2
    assert ts.num_surface_cells == 12
    assert "DEPL" in ts.fields
    assert ts.fields["DEPL"].num_tuples == 16
    assert float(ts.fields["DEPL"].data[:, 2].min()) == -2.0

    # Verify Windows-style backslash relative paths in PVD/PVTU resolve cleanly on POSIX
    sub = tmp_path / "ranks"
    sub.mkdir()
    _write_tetra_vtu_ascii(sub / "tet.vtu")
    pvtu_bs = tmp_path / "bs.pvtu"
    pvtu_bs.write_text(
        '<VTKFile type="PUnstructuredGrid" version="1.0"><PUnstructuredGrid><Piece Source="ranks\\tet.vtu"/></PUnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    ds_bs = load_fem_dataset(pvtu_bs)
    assert ds_bs.timesteps[0].num_volume_cells == 2
    assert ds_bs.timesteps[0].num_surface_cells == 6


def test_flat_skinning_compaction_and_vectorized_slice() -> None:
    """Verify vectorized flat skinning, >85% boundary vertex compaction, and straddle-prefiltered slice."""
    import json
    from fem_workbench_core.schema import FemDataset, FemField, FemTimeStep, encode_fwb1
    from fem_workbench_core.surface import extract_surface_and_wireframe_flat, slice_volumetric_dataset

    nx, ny, nz = 20, 10, 10  # 2,000 hexes, 2,541 points, 800 boundary quads, 802 boundary verts
    xs = np.linspace(0.0, 2.0, nx + 1, dtype=np.float32)
    ys = np.linspace(0.0, 1.0, ny + 1, dtype=np.float32)
    zs = np.linspace(0.0, 1.0, nz + 1, dtype=np.float32)
    gx, gy, gz = np.meshgrid(xs, ys, zs, indexing="ij")
    pts = np.column_stack([gx.ravel(), gy.ravel(), gz.ravel()]).astype(np.float32)

    sx, sy = (ny + 1) * (nz + 1), (nz + 1)
    ix, iy, iz = np.meshgrid(np.arange(nx), np.arange(ny), np.arange(nz), indexing="ij")
    n0 = ix * sx + iy * sy + iz
    conn2d = np.stack(
        [n0, n0 + sx, n0 + sx + sy, n0 + sy, n0 + 1, n0 + sx + 1, n0 + sx + sy + 1, n0 + sy + 1],
        axis=-1,
    ).reshape(-1, 8)
    n_cells = int(conn2d.shape[0])
    conn = conn2d.ravel().astype(np.int64)
    offsets = np.arange(8, (n_cells + 1) * 8, 8, dtype=np.int64)
    types = np.full(n_cells, 12, dtype=np.int32)

    polys, lines, s2c, summary, num_vol, num_surf = extract_surface_and_wireframe_flat(conn, offsets, types)
    assert num_vol == 2000
    assert num_surf == 1000  # 2*(20*10 + 20*10 + 10*10)
    assert summary["VTK_HEXAHEDRON"] == 2000
    assert s2c.size == 1000

    disp = np.column_stack([pts[:, 0] * 0.1, pts[:, 1] * 0.2, np.zeros(len(pts), dtype=np.float32)]).astype(np.float32)
    ds = FemDataset(
        source_path="bench.vtu",
        format_name="vtu",
        solver_hint="vtk",
        timesteps=[
            FemTimeStep(
                step_index=0,
                time_value=0.0,
                label="Step 0",
                points=pts,
                polys=polys,
                lines=lines,
                num_volume_cells=num_vol,
                num_surface_cells=num_surf,
                cell_types_summary=summary,
                volume_points=pts,
                volume_connectivity=conn,
                volume_cell_types=types,
                volume_offsets=offsets,
                fields={"DEPL": FemField("DEPL", "point", disp, ["DX", "DY", "DZ"])},
            )
        ],
    )

    raw = encode_fwb1(ds)
    hdr_len = int.from_bytes(raw[4:8], "little")
    hdr = json.loads(raw[8 : 8 + hdr_len].decode("utf-8").strip())
    ts_meta = hdr["timesteps"][0]
    # 2,541 - 19*9*9 = 1,002 boundary nodes
    assert ts_meta["numPoints"] == 1002
    assert ts_meta["metadata"]["uncompactedNumPoints"] == 2541
    assert ts_meta["fields"][0]["numTuples"] == 1002

    sliced = slice_volumetric_dataset(ds, origin=(1.05, 0.5, 0.5), normal=(1.0, 0.0, 0.0))
    assert sliced.timesteps[0].num_surface_cells >= 200


def test_convert_to_vtu_preserves_volume_cells_and_gmsh_1d_and_py(tmp_path: Path) -> None:
    """REX v0.1.9: convert_to_vtu must preserve volumetric cells, cell fields, 1D lines, and Gmsh .py."""
    from fem_workbench_core import convert_to_vtu, run_gmsh_workflow

    examples_dir = Path(__file__).resolve().parents[2] / "examples"
    inp_vtu = tmp_path / "abaqus_bracket.converted.vtu"
    res = convert_to_vtu(examples_dir / "abaqus_bracket.inp", inp_vtu)
    assert res["outputPath"] == str(inp_vtu)
    reloaded = load_fem_dataset(inp_vtu, include_volume=True)
    ts_re = reloaded.timesteps[0]
    assert ts_re.num_volume_cells == 4
    assert "Abaqus_Elset" in ts_re.fields

    # Gmsh .py script should also be convertible to VTU cleanly (including volumetric tets)
    py_vtu = tmp_path / "flange_py.vtu"
    convert_to_vtu(examples_dir / "gmsh_pipe_flange.py", py_vtu)
    ds_py_vtu = load_fem_dataset(py_vtu, include_volume=True)
    assert ds_py_vtu.timesteps[0].num_volume_cells > 500

    # 1D Gmsh export to .vtu must retain 1D line cells instead of writing an empty 0-cell VTU
    vtu_1d = tmp_path / "pipe_1d.vtu"
    ds_1d = run_gmsh_workflow(examples_dir / "gmsh_pipe_flange.geo", mesh_dim=1, export_path=vtu_1d)
    assert ds_1d.timesteps[0].num_points > 20
    ds_1d_re = load_fem_dataset(vtu_1d)
    assert len(ds_1d_re.timesteps[0].lines) > 0

    # FEniCSx scripts importing dolfinx.io.gmshio or mentioning 'gmsh' must NOT be routed to Gmsh runner
    import pytest

    fx_script = tmp_path / "fx_gmshio.py"
    fx_script.write_text("from dolfinx.io import gmshio\nimport gmsh\n", encoding="utf-8")
    with pytest.raises(ValueError, match="standalone Gmsh"):
        load_fem_dataset(fx_script)

    comment_script = tmp_path / "comment_only.py"
    comment_script.write_text("# converted from gmsh later\nx = 1\n", encoding="utf-8")
    with pytest.raises(ValueError, match="standalone Gmsh"):
        load_fem_dataset(comment_script)

    # Volumetric VTU export must not leak surface-only CellData even when num_surface_cells == num_volume_cells
    from fem_workbench_core.schema import FemDataset, FemField, FemTimeStep
    from fem_workbench_core.converters import _timestep_to_vtu_xml
    import numpy as np

    pts = np.array([[0,0,0],[1,0,0],[0,1,0],[0,0,1]], dtype=np.float32)
    ts_eq = FemTimeStep(
        step_index=0, time_value=0.0, label="eq", points=pts,
        polys=np.array([3, 0, 1, 2], dtype=np.uint32),
        fields={"Surface_Only": FemField("Surface_Only", "cell", np.array([42.0], dtype=np.float32))},
        num_volume_cells=1, num_surface_cells=1,
        volume_points=pts,
        volume_connectivity=np.array([0, 1, 2, 3], dtype=np.int64),
        volume_offsets=np.array([4], dtype=np.int64),
        volume_cell_types=np.array([10], dtype=np.int32),
        raw_volume_cell_fields={"Vol_Field": np.array([99.0], dtype=np.float32)},
    )
    xml_eq = _timestep_to_vtu_xml(ts_eq)
    assert "Vol_Field" in xml_eq and "Surface_Only" not in xml_eq

