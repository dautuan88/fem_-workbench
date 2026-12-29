"""Comprehensive v0.2.1 element coverage parity tests across all Python FEM readers."""

from __future__ import annotations

from pathlib import Path

import h5py
import numpy as np
import pytest

from fem_workbench_core.readers.cdb_reader import _infer_vtk_cell, read_ansys_cdb
from fem_workbench_core.readers.inp_reader import read_abaqus_inp, resolve_abaqus_element_type
from fem_workbench_core.readers.med_reader import read_med_rmed
from fem_workbench_core.readers.msh_reader import read_gmsh_msh
from fem_workbench_core.readers.odb_reader import _ODB_EXTRACT_SCRIPT
from fem_workbench_core.readers.xdmf_reader import read_xdmf
from fem_workbench_core.surface import extract_surface_and_wireframe


def _pts27() -> list[tuple[float, float, float]]:
    return [(float(i % 3), float((i // 3) % 3), float(i // 9)) for i in range(27)]


def test_abaqus_inp_and_odb_element_family_parity(tmp_path: Path) -> None:
    expected = [
        ("MASS", 1), ("ROTARYI", 1), ("SPRING1", 1),
        ("B21", 3), ("B31OS", 3), ("B33", 3), ("PIPE31", 3), ("T3D2T", 3), ("CONN3D2", 3), ("SPRINGA", 3),
        ("B22", 21), ("B32H", 21), ("PIPE32", 21), ("T3D3", 21), ("SAX2", 21),
        ("S3RT", 5), ("STRI3", 5), ("M3D3", 5), ("R3D3", 5), ("CPS3", 5), ("CPE3H", 5), ("CAX3T", 5), ("DC2D3", 5),
        ("S4R5", 9), ("M3D4R", 9), ("R3D4", 9), ("CPE4RHT", 9), ("CPEG4I", 9), ("CAX4RP", 9), ("COH2D4", 9), ("SFM3D4R", 9),
        ("STRI65", 22), ("CPE6M", 22), ("CAX6MT", 22), ("M3D6", 22),
        ("S8R5", 23), ("CPE8RHT", 23), ("CAX8RP", 23), ("M3D8R", 23), ("DC2D8", 23),
        ("S9R5", 28), ("M3D9R", 28),
        ("C3D4T", 10), ("DC3D4", 10), ("AC3D4", 10),
        ("C3D5", 14), ("C3D6", 13), ("SC6R", 13), ("COH3D6", 13),
        ("C3D8RT", 12), ("C3D8RH", 12), ("C3D8I", 12), ("SC8R", 12), ("COH3D8", 12), ("DC3D8", 12), ("CIN3D8", 12),
        ("C3D10MT", 24), ("C3D10HS", 24), ("C3D13", 27), ("C3D15", 26), ("C3D20RT", 25), ("C3D27", 29),
    ]

    # Compile resolve_abq_vtype directly from _ODB_EXTRACT_SCRIPT without importing odbAccess
    odb_ns: dict[str, object] = {}
    prefix_lines = [
        ln for ln in _ODB_EXTRACT_SCRIPT.split("def main():")[0].splitlines()
        if "odbAccess" not in ln
    ]
    exec("\n".join(prefix_lines), odb_ns)  # noqa: S102
    resolve_odb = odb_ns["resolve_abq_vtype"]
    assert callable(resolve_odb)

    for etype, vtk_id in expected:
        resolved = resolve_abaqus_element_type(etype)
        assert resolved is not None and resolved[0] == vtk_id, f"inp_reader mismatch on {etype}: {resolved}"
        assert resolve_odb(etype) == vtk_id, f"odb_reader mismatch on {etype}"
    assert resolve_abaqus_element_type("COH2D4P") == (9, 6)
    assert resolve_abaqus_element_type("COH3D6P") == (13, 9)
    assert resolve_abaqus_element_type("COH3D8P") == (12, 12)
    assert resolve_abaqus_element_type("C3D42") is None
    assert resolve_odb("COH3D8P") == 12
    assert resolve_odb("C3D42") is None

    # Full multi-family .inp deck
    nodes = [f"{i + 1}, {x}, {y}, {z}" for i, (x, y, z) in enumerate(_pts27())]
    deck = "\n".join([
        "*HEADING",
        "Python multi-family element test",
        "*NODE",
        *nodes,
        "*ELEMENT, TYPE=MASS, ELSET=E_MASS", "1, 1",
        "*ELEMENT, TYPE=B31OS, ELSET=E_BEAM", "2, 1, 2",
        "*ELEMENT, TYPE=PIPE31, ELSET=E_PIPE", "3, 2, 3",
        "*ELEMENT, TYPE=S4R5, ELSET=E_S4", "4, 1, 2, 5, 4",
        "*ELEMENT, TYPE=S9R5, ELSET=E_S9", "5, 1, 3, 9, 7, 2, 6, 8, 4, 5",
        "*ELEMENT, TYPE=CPE4RHT, ELSET=E_CPE", "6, 2, 3, 6, 5",
        "*ELEMENT, TYPE=C3D8RT, ELSET=E_H8", "7, 1, 2, 5, 4, 10, 11, 14, 13",
        "*ELEMENT, TYPE=SC8R, ELSET=E_SC8", "8, 2, 3, 6, 5, 11, 12, 15, 14",
        "*ELEMENT, TYPE=COH3D8, ELSET=E_COH", "9, 4, 5, 8, 7, 13, 14, 17, 16",
        "*ELEMENT, TYPE=C3D10MT, ELSET=E_T10", "10, 1, 3, 7, 19, 2, 5, 4, 10, 11, 13",
        "*ELEMENT, TYPE=C3D13, ELSET=E_P13", "11, 1, 3, 9, 7, 23, 2, 6, 8, 4, 10, 12, 18, 16",
        "*ELEMENT, TYPE=C3D27, ELSET=E_H27",
        "12, 1, 3, 9, 7, 19, 21, 27, 25, 2, 6, 8, 4, 20, 24, 26, 22, 10, 12, 18, 16, 5, 23, 11, 15, 17, 13, 14",
    ])
    inp_file = tmp_path / "matrix.inp"
    inp_file.write_text(deck, encoding="utf-8")
    ds = read_abaqus_inp(inp_file)
    assert sum(ds.timesteps[0].cell_types_summary.values()) == 12
    assert ds.timesteps[0].num_volume_cells == 6
    assert ds.timesteps[0].num_surface_cells > 10
    assert all("unsupported" not in w.lower() for w in ds.warnings)


def test_ansys_cdb_extended_elements(tmp_path: Path) -> None:
    assert _infer_vtk_cell([1], 21)[0] == 1
    assert _infer_vtk_cell([1, 2], 188)[0] == 3
    assert _infer_vtk_cell([1, 2, 3], 189)[0] == 21
    assert _infer_vtk_cell([1, 2, 3, 4], 181)[0] == 9
    assert _infer_vtk_cell(list(range(1, 9)), 183)[0] == 23
    assert _infer_vtk_cell(list(range(1, 21)), 186)[0] == 25
    assert _infer_vtk_cell(list(range(1, 28)), 186)[0] == 29

    pts = _pts27()[:20]
    nblock = [f"{i + 1:8d}{x:20.13e}{y:20.13e}{z:20.13e}" for i, (x, y, z) in enumerate(pts)]
    cdb = "\n".join([
        "/PREP7",
        "ET,1,21", "ET,2,189", "ET,3,183", "ET,4,186",
        "NBLOCK,3", "(1i8,3e20.13)", *nblock, "-1",
        "EBLOCK,19,SOLID", "(19i8)",
        *[
            "".join(f"{v:8d}" for v in row)
            for row in [
                [1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 1, 1],
                [1, 2, 1, 1, 0, 0, 0, 0, 3, 0, 2, 1, 2, 3],
                [1, 3, 1, 1, 0, 0, 0, 0, 8, 0, 3, 1, 2, 5, 4, 6, 7, 8, 9],
                [1, 4, 1, 1, 0, 0, 0, 0, 20, 0, 4, 1, 2, 5, 4, 10, 11, 14, 13],
                [6, 7, 8, 9, 12, 15, 16, 17, 18, 19, 20, 3],
            ]
        ],
        "-1",
    ])
    cdb_file = tmp_path / "matrix.cdb"
    cdb_file.write_text(cdb, encoding="utf-8")
    ds = read_ansys_cdb(cdb_file)
    assert sum(ds.timesteps[0].cell_types_summary.values()) == 4
    assert ds.timesteps[0].num_volume_cells == 1
    assert ds.timesteps[0].num_surface_cells >= 6


def test_vtk_surface_higher_order_and_triangle_strip() -> None:
    cells = [
        (6, np.array([0, 1, 3, 4, 6], dtype=np.int64)),
        (28, np.array([0, 2, 8, 6, 1, 5, 7, 3, 4], dtype=np.int64)),
        (29, np.array([0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14, 16, 12, 13], dtype=np.int64)),
        (32, np.array([0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15, 10, 14, 12], dtype=np.int64)),
        (34, np.array([0, 2, 6, 1, 4, 3, 5], dtype=np.int64)),
        (35, np.array([0, 1, 2, 3], dtype=np.int64)),
    ]
    polys, lines, _s2c, summary, num_vol, num_surf = extract_surface_and_wireframe(cells)
    assert sum(summary.values()) == 6
    assert num_vol == 2
    assert num_surf >= 10
    assert len(polys) > 0
    assert len(lines) > 0


def test_med_msh_xdmf_higher_order_elements(tmp_path: Path) -> None:
    # 1. MED with SE4, TR7, QU9, P18, H27
    med_file = tmp_path / "higher.med"
    pts = np.asarray(_pts27(), dtype=np.float64)
    with h5py.File(med_file, "w") as f:
        ens = f.create_group("ENS_MAA/M/-0000000000000000001-0000000000000000001")
        noe = ens.create_group("NOE")
        noe.create_dataset("COO", data=pts.T.reshape(-1))
        mai = ens.create_group("MAI")
        mai.create_group("SE4").create_dataset("NOD", data=np.array([1, 2, 3, 4], dtype=np.int32))
        mai.create_group("TR7").create_dataset("NOD", data=np.array([1, 3, 7, 2, 5, 4, 6], dtype=np.int32))
        mai.create_group("QU9").create_dataset("NOD", data=np.array([1, 3, 9, 7, 2, 6, 8, 4, 5], dtype=np.int32))
        mai.create_group("P18").create_dataset("NOD", data=np.array([1, 3, 7, 19, 21, 25, 2, 5, 4, 20, 23, 22, 10, 12, 16, 11, 14, 13], dtype=np.int32))
        mai.create_group("H27").create_dataset("NOD", data=np.array([1, 3, 9, 7, 19, 21, 27, 25, 2, 6, 8, 4, 20, 24, 26, 22, 10, 12, 18, 16, 5, 23, 11, 15, 17, 13, 14], dtype=np.int32))
    ds_med = read_med_rmed(med_file)
    assert sum(ds_med.timesteps[0].cell_types_summary.values()) == 5
    assert ds_med.timesteps[0].num_volume_cells == 2
    assert ds_med.timesteps[0].num_surface_cells >= 7

    # 2. Gmsh .msh v2.2 with types 10, 12, 13, 21, 26
    msh_nodes = [f"{i + 1} {x} {y} {z}" for i, (x, y, z) in enumerate(_pts27())]
    msh_file = tmp_path / "higher.msh"
    msh_file.write_text("\n".join([
        "$MeshFormat", "2.2 0 8", "$EndMeshFormat",
        "$Nodes", "27", *msh_nodes, "$EndNodes",
        "$Elements", "5",
        "1 26 2 1 1 1 2 3 4",
        "2 10 2 1 1 1 3 9 7 2 6 8 4 5",
        "3 21 2 1 1 1 3 7 2 5 4 6 8 9 10",
        "4 13 2 1 1 1 3 7 19 21 25 2 5 4 20 23 22 10 12 16 11 14 13",
        "5 12 2 1 1 1 3 9 7 19 21 27 25 2 6 8 4 20 24 26 22 10 12 18 16 5 23 11 15 17 13 14",
        "$EndElements",
    ]), encoding="utf-8")
    ds_msh = read_gmsh_msh(msh_file)
    assert ds_msh.timesteps[0].num_volume_cells == 2
    assert ds_msh.timesteps[0].num_surface_cells == 7

    # 3. XDMF with Hexahedron_27
    flat_pts = " ".join(f"{x} {y} {z}" for x, y, z in _pts27())
    xdmf_file = tmp_path / "h27.xdmf"
    xdmf_file.write_text(
        f'<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="H27" GridType="Uniform">'
        f'<Topology TopologyType="Hexahedron_27" NumberOfElements="1">'
        f'<DataItem Format="XML" Dimensions="1 27">0 2 8 6 18 20 26 24 1 5 7 3 19 23 25 21 9 11 17 15 4 22 10 14 16 12 13</DataItem>'
        f'</Topology><Geometry GeometryType="XYZ">'
        f'<DataItem Format="XML" Dimensions="27 3">{flat_pts}</DataItem>'
        f'</Geometry></Grid></Domain></Xdmf>',
        encoding="utf-8",
    )
    ds_xdmf = read_xdmf(xdmf_file)
    assert ds_xdmf.timesteps[0].num_volume_cells == 1
    assert ds_xdmf.timesteps[0].num_surface_cells == 6

    # 4. XDMF Mixed stream (codes 35=Quad9, 39=Pyr13, 40=Wedge15, 41=Wedge18, 49=Hex24, 50=Hex27) + group volume classification
    mixed_stream = [
        35, 0, 2, 8, 6, 1, 5, 7, 3, 4,
        39, 0, 2, 8, 6, 22, 1, 5, 7, 3, 9, 11, 17, 15,
        40, 0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15,
        41, 0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15, 10, 14, 12,
        49, 0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14,
        50, 0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14, 16, 12, 13,
    ]
    xdmf_mixed = tmp_path / "mixed.xdmf"
    xdmf_mixed.write_text(
        f'<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="MIX" GridType="Uniform">'
        f'<Topology TopologyType="Mixed" NumberOfElements="6">'
        f'<DataItem Format="XML" Dimensions="{len(mixed_stream)}">{" ".join(map(str, mixed_stream))}</DataItem>'
        f'</Topology><Geometry GeometryType="XYZ">'
        f'<DataItem Format="XML" Dimensions="27 3">{flat_pts}</DataItem>'
        f'</Geometry><Attribute Name="CellTag" AttributeType="Scalar" Center="Cell">'
        f'<DataItem Format="XML" Dimensions="6">1 1 2 2 3 3</DataItem>'
        f'</Attribute></Grid></Domain></Xdmf>',
        encoding="utf-8",
    )
    ds_mixed = read_xdmf(xdmf_mixed)
    assert sum(ds_mixed.timesteps[0].cell_types_summary.values()) == 6
    assert ds_mixed.timesteps[0].num_volume_cells == 5
    # Verify groups.py recognizes higher-order volume types (29, 31, 32, 33, 64..67) as 3D elements
    from fem_workbench_core.groups import _VOL_VTK_TYPES
    assert {29, 31, 32, 33, 64, 65, 66, 67}.issubset(_VOL_VTK_TYPES)
    assert len(ds_mixed.groups) >= 3


def test_abaqus_collapsed_cells_normalized_to_valid_vtk(tmp_path: Path) -> None:
    deck = "\n".join([
        "*NODE",
        "1, 0.0, 0.0, 0.0",
        "2, 1.0, 0.0, 0.0",
        "3, 0.0, 1.0, 0.0",
        "4, 1.0, 1.0, 0.0",
        "5, 0.0, 0.0, 1.0",
        "6, 1.0, 0.0, 1.0",
        "7, 0.0, 1.0, 1.0",
        "*ELEMENT, TYPE=C3D8R, ELSET=E_WEDGE",
        "1, 1, 2, 3, 3, 5, 6, 7, 7",
        "*ELEMENT, TYPE=C3D8, ELSET=E_PYR",
        "2, 1, 2, 4, 3, 5, 5, 5, 5",
        "*ELEMENT, TYPE=S4R, ELSET=E_TRI",
        "3, 5, 6, 7, 7",
    ])
    inp_file = tmp_path / "collapsed.inp"
    inp_file.write_text(deck, encoding="utf-8")
    ds = read_abaqus_inp(inp_file)
    summary = ds.timesteps[0].cell_types_summary
    assert summary.get("VTK_WEDGE") == 1
    assert summary.get("VTK_PYRAMID") == 1
    assert summary.get("VTK_TRIANGLE") == 1
    assert "VTK_HEXAHEDRON" not in summary
    assert "VTK_QUAD" not in summary


def test_abaqus_user_element_u1_and_multiline_cpe8r_rex(tmp_path: Path) -> None:
    rex_deck = "\n".join([
        "*USER ELEMENT, NODES=8, TYPE=U1, COORDINATES=2",
        "1, 2",
        "*NODE",
        "1, 0.0D+00, 0.0D+00",
        "2, 2.0D+00, 0.0D+00",
        "3, 2.0D+00, 2.0D+00",
        "4, 0.0D+00, 2.0D+00",
        "5, 1.0D+00, 0.0D+00",
        "6, 2.0D+00, 1.0D+00",
        "7, 1.0D+00, 2.0D+00",
        "8, 0.0D+00, 1.0D+00",
        "9, 4.0D+00, 0.0D+00",
        "10, 4.0D+00, 2.0D+00",
        "11, 3.0D+00, 0.0D+00",
        "12, 4.0D+00, 1.0D+00",
        "13, 3.0D+00, 2.0D+00",
        "*ELEMENT, TYPE =U1, ELSET=E_USER1",
        "1, 1, 2, 3, 4, 5, 6, 7, 8",
        "*ELEMENT, TYPE = U2, ELSET=E_USER2",
        "2, 2, 9, 10, 3",
        "*ELEMENT,",
        " TYPE = CPE8R, ELSET=E_CPE8R",
        "3, 2, 9, 10, 3, 11, 12, 13, 6",
        "4, 1, 2, 3, 1, 5, 6, 7, 1",
        "*MATERIAL, NAME=STEEL",
        "*ELASTIC",
        "2.1D+05, 3.0D-01",
        "*CLOAD",
        "2, 1, 1.0D+03",
    ])
    inp_file = tmp_path / "rex_u1_cpe8r.inp"
    inp_file.write_text(rex_deck, encoding="utf-8")
    ds = read_abaqus_inp(inp_file)
    summary = ds.timesteps[0].cell_types_summary
    assert sum(summary.values()) == 4
    assert summary.get("VTK_QUADRATIC_QUAD") == 2
    assert summary.get("VTK_QUAD") == 1
    assert summary.get("VTK_TRIANGLE") == 1
    loads = ds.metadata.get("loadMarkers", [])
    assert len(loads) == 1 and loads[0]["vector"][0] == 1000.0
    mats = ds.metadata.get("materials", [])
    assert mats and mats[0]["E"] == 210000.0
    assert all("unsupported" not in w.lower() and "skipped" not in w.lower() for w in ds.warnings)

    # Also verify ODB resolver handles U1 with 2D/3D planar parity
    odb_ns: dict[str, object] = {}
    prefix_lines = [
        ln for ln in _ODB_EXTRACT_SCRIPT.split("def main():")[0].splitlines()
        if "odbAccess" not in ln
    ]
    exec("\n".join(prefix_lines), odb_ns)  # noqa: S102
    resolve_odb = odb_ns["resolve_abq_vtype"]
    assert callable(resolve_odb)
    assert resolve_odb("U1", 8, True) == 23
    assert resolve_odb("U1", 8, False) == 12
    assert resolve_odb("U1", 4, True) == 9
    assert resolve_odb("U1", 4, False) == 10
    assert resolve_odb("CPE8R", 8, True) == 23


def test_v023_full_100pct_coverage_polyhedron_med_pog_poe_abaqus_gk_gmsh_order4(tmp_path: Path) -> None:
    from fem_workbench_core.readers.inp_reader import _normalize_collapsed_abaqus_cell
    from fem_workbench_core.readers.vtk_reader import read_vtk_xml

    # 1. Abaqus specialized Gasket / DCC / MAX / PC3D / CCL + non-canonical pyramid apex
    for etype, exp in [
        ("GK3D6", (13, 6)), ("GK3D8", (12, 8)), ("GK3D12M", (26, 12)), ("GK3D18", (25, 18)),
        ("GKPS4", (9, 4)), ("GKPS6", (9, 6)), ("GK3D6L", (9, 6)), ("DCC3D8", (12, 8)), ("DCC2D4", (9, 4)),
        ("MAX1", (3, 2)), ("MAX2", (21, 3)), ("PC3D", (1, 1)), ("CCL12", (12, 12)),
    ]:
        assert resolve_abaqus_element_type(etype) == exp
    assert _normalize_collapsed_abaqus_cell(12, [5, 5, 5, 5, 1, 2, 3, 4]) == (14, [1, 2, 3, 4, 5])
    assert _infer_vtk_cell([1, 2, 3, 4], 141)[0] == 9
    assert _infer_vtk_cell([1, 2], 116)[0] == 3

    # 2. VTK_POLYHEDRON (42): 2 adjacent cube polyhedra -> 10 exposed outer faces
    poly_pts = [
        0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
        0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
        2, 0, 0, 2, 1, 0, 2, 0, 1, 2, 1, 1,
    ]
    c0 = [6, 4, 0, 3, 2, 1, 4, 4, 5, 6, 7, 4, 0, 1, 5, 4, 4, 1, 2, 6, 5, 4, 2, 3, 7, 6, 4, 3, 0, 4, 7]
    c1 = [6, 4, 1, 2, 9, 8, 4, 5, 10, 11, 6, 4, 1, 8, 10, 5, 4, 8, 9, 11, 10, 4, 9, 2, 6, 11, 4, 2, 1, 5, 6]
    all_faces = c0 + c1
    vtu_file = tmp_path / "polyhedra.vtu"
    vtu_file.write_text(
        f'<?xml version="1.0"?><VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">'
        f'<UnstructuredGrid><Piece NumberOfPoints="12" NumberOfCells="2">'
        f'<Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">{" ".join(map(str, poly_pts))}</DataArray></Points>'
        f'<Cells>'
        f'<DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7 1 8 9 2 5 10 11 6</DataArray>'
        f'<DataArray type="Int32" Name="offsets" format="ascii">8 16</DataArray>'
        f'<DataArray type="UInt8" Name="types" format="ascii">42 42</DataArray>'
        f'<DataArray type="Int32" Name="faces" format="ascii">{" ".join(map(str, all_faces))}</DataArray>'
        f'<DataArray type="Int32" Name="faceoffsets" format="ascii">{len(c0)} {len(all_faces)}</DataArray>'
        f'</Cells></Piece></UnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    ds_vtu = read_vtk_xml(vtu_file)
    assert ds_vtu.timesteps[0].num_volume_cells == 2
    assert ds_vtu.timesteps[0].num_surface_cells == 10
    assert ds_vtu.timesteps[0].cell_types_summary.get("VTK_POLYHEDRON") == 2

    # 3. MED POG (pentagon) & POE (2 adjacent polyhedra -> 10 outer faces + 1 pentagon = 11)
    med_poly = tmp_path / "pog_poe.med"
    pts_arr = np.asarray(poly_pts, dtype=np.float64).reshape(-1, 3)
    with h5py.File(med_poly, "w") as f:
        ens = f.create_group("ENS_MAA/M/-0000000000000000001-0000000000000000001")
        ens.create_group("NOE").create_dataset("COO", data=pts_arr.T.reshape(-1))
        mai = ens.create_group("MAI")
        pog = mai.create_group("POG")
        pog.create_dataset("IND", data=np.array([1, 6], dtype=np.int32))
        pog.create_dataset("NOD", data=np.array([1, 2, 3, 4, 5], dtype=np.int32))
        poe = mai.create_group("POE")
        faces_1based = [
            [1, 4, 3, 2], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8],
            [2, 3, 10, 9], [6, 11, 12, 7], [2, 9, 11, 6], [9, 10, 12, 11], [10, 3, 7, 12], [3, 2, 6, 7],
        ]
        inf = [1]
        nod_poe = []
        for fv in faces_1based:
            nod_poe.extend(fv)
            inf.append(len(nod_poe) + 1)
        poe.create_dataset("IND", data=np.array([1, 7, 13], dtype=np.int32))
        poe.create_dataset("INF", data=np.array(inf, dtype=np.int32))
        poe.create_dataset("NOD", data=np.array(nod_poe, dtype=np.int32))
    ds_med = read_med_rmed(med_poly)
    assert ds_med.timesteps[0].num_volume_cells == 2
    assert ds_med.timesteps[0].num_surface_cells == 11

    # 4. XDMF Polyhedron & Mixed (code 3 + code 16)
    xdmf_poly = tmp_path / "poly.xdmf"
    xdmf_poly.write_text(
        f'<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="P" GridType="Uniform">'
        f'<Topology TopologyType="Polyhedron" NumberOfElements="2">'
        f'<DataItem Format="XML" Dimensions="{len(all_faces)}">{" ".join(map(str, all_faces))}</DataItem>'
        f'</Topology><Geometry GeometryType="XYZ">'
        f'<DataItem Format="XML" Dimensions="12 3">{" ".join(map(str, poly_pts))}</DataItem>'
        f'</Geometry></Grid></Domain></Xdmf>',
        encoding="utf-8",
    )
    ds_xpoly = read_xdmf(xdmf_poly)
    assert ds_xpoly.timesteps[0].num_volume_cells == 2
    assert ds_xpoly.timesteps[0].num_surface_cells == 10

    # 5. Gmsh order-4 types (23=15-node tri, 27=5-node edge)
    msh_nodes = [f"{idx + 1} {idx % 4} {idx // 4} 0" for idx in range(15)]
    msh_ord4 = tmp_path / "order4.msh"
    msh_ord4.write_text("\n".join([
        "$MeshFormat", "2.2 0 8", "$EndMeshFormat",
        "$Nodes", "15", *msh_nodes, "$EndNodes",
        "$Elements", "2",
        "1 27 2 1 1 1 2 3 4 5",
        "2 23 2 1 1 1 4 13 2 3 5 6 7 8 9 10 11 12 14 15",
        "$EndElements",
    ]), encoding="utf-8")
    ds_ord4 = read_gmsh_msh(msh_ord4)
    assert ds_ord4.timesteps[0].num_surface_cells == 1

    # 6. Hybrid VTK_HEXAHEDRON (12) + VTK_POLYHEDRON (42) sharing 1 internal face + 2D boundary face on polyhedron
    hybrid_vtu = tmp_path / "hybrid_hex_poly.vtu"
    hybrid_vtu.write_text(
        f'<?xml version="1.0"?><VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">'
        f'<UnstructuredGrid><Piece NumberOfPoints="12" NumberOfCells="3">'
        f'<Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">{" ".join(map(str, poly_pts))}</DataArray></Points>'
        f'<Cells>'
        f'<DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7 1 8 9 2 5 10 11 6 8 9 11 10</DataArray>'
        f'<DataArray type="Int32" Name="offsets" format="ascii">8 16 20</DataArray>'
        f'<DataArray type="UInt8" Name="types" format="ascii">12 42 9</DataArray>'
        f'<DataArray type="Int32" Name="faces" format="ascii">{" ".join(map(str, c1))}</DataArray>'
        f'<DataArray type="Int32" Name="faceoffsets" format="ascii">-1 {len(c1)} -1</DataArray>'
        f'</Cells></Piece></UnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    ds_hybrid = read_vtk_xml(hybrid_vtu)
    assert ds_hybrid.timesteps[0].num_volume_cells == 2
    assert ds_hybrid.timesteps[0].num_surface_cells == 10

    # 7. XDMF Temporal Collection with Polyhedron (step 1 reuses cached surf_tuple)
    xdmf_temp = tmp_path / "temp_poly.xdmf"
    xdmf_temp.write_text(
        f'<?xml version="1.0"?><Xdmf Version="3.0"><Domain>'
        f'<Grid Name="TS" GridType="Collection" CollectionType="Temporal">'
        f'<Grid Name="T0" GridType="Uniform"><Time Value="0.0"/>'
        f'<Topology TopologyType="Polyhedron" NumberOfElements="2">'
        f'<DataItem Format="XML" Dimensions="{len(all_faces)}">{" ".join(map(str, all_faces))}</DataItem>'
        f'</Topology><Geometry GeometryType="XYZ">'
        f'<DataItem Format="XML" Dimensions="12 3">{" ".join(map(str, poly_pts))}</DataItem>'
        f'</Geometry></Grid>'
        f'<Grid Name="T1" GridType="Uniform"><Time Value="1.0"/></Grid>'
        f'</Grid></Domain></Xdmf>',
        encoding="utf-8",
    )
    ds_xtemp = read_xdmf(xdmf_temp)
    assert len(ds_xtemp.timesteps) == 2
    assert ds_xtemp.timesteps[0].num_volume_cells == 2 and ds_xtemp.timesteps[0].num_surface_cells == 10
    assert ds_xtemp.timesteps[1].num_volume_cells == 2 and ds_xtemp.timesteps[1].num_surface_cells == 10


def test_v024_abaqus_fil_calculix_frd_and_odb_companion_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fem_workbench_core.converters import load_fem_dataset
    from fem_workbench_core.readers.fil_frd_reader import read_abaqus_fil, read_calculix_frd
    from fem_workbench_core.readers.odb_reader import read_abaqus_odb

    # 1. CalculiX .frd
    frd_file = tmp_path / "cube.frd"
    frd_file.write_text("\n".join([
        "    1CUNIT_CUBE",
        "    2C                  8                                     1",
        " -1         1 0.00000E+00 0.00000E+00 0.00000E+00",
        " -1         2 1.00000E+00 0.00000E+00 0.00000E+00",
        " -1         3 1.00000E+00 1.00000E+00 0.00000E+00",
        " -1         4 0.00000E+00 1.00000E+00 0.00000E+00",
        " -1         5 0.00000E+00 0.00000E+00 1.00000E+00",
        " -1         6 1.00000E+00 0.00000E+00 1.00000E+00",
        " -1         7 1.00000E+00 1.00000E+00 1.00000E+00",
        " -1         8 0.00000E+00 1.00000E+00 1.00000E+00",
        " -3",
        "    3C                  1                                     1",
        " -1         1    1    0    0",
        " -2         1         2         3         4         5         6         7         8",
        " -3",
        "  100CL  101 1.00000E+00          8                     0    1           1",
        " -4  STRESS      6    1",
        " -5  SXX         1    4    1    1",
        " -5  SYY         1    4    2    2",
        " -5  SZZ         1    4    3    3",
        " -5  SXY         1    4    1    2",
        " -5  SYZ         1    4    2    3",
        " -5  SZX         1    4    3    1",
        " -1         1 1.00000E+02 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00",
        " -3",
        " 9999",
    ]), encoding="utf-8")
    ds_frd = read_calculix_frd(frd_file)
    assert ds_frd.timesteps[0].num_volume_cells == 1
    assert ds_frd.timesteps[0].num_surface_cells == 6
    assert "STRESS_VonMises" in ds_frd.timesteps[0].fields
    assert abs(float(ds_frd.timesteps[0].fields["STRESS_VonMises"].data[0]) - 100.0) < 1e-3

    # 2. Abaqus ASCII .fil
    def fmt_i(v: int) -> str:
        s = str(v)
        return f"I{len(s):2d}{s}"

    def fmt_d(v: float) -> str:
        return f"D{f'{v:22.15E}'.replace('E', 'D')}"

    def fmt_a(s: str) -> str:
        return f"A{s:<8s}"

    fil_text = "\n".join([
        f"*{fmt_i(6)}{fmt_i(1901)}{fmt_i(1)}{fmt_d(0)}{fmt_d(0)}{fmt_d(0)}",
        f"*{fmt_i(6)}{fmt_i(1901)}{fmt_i(2)}{fmt_d(1)}{fmt_d(0)}{fmt_d(0)}",
        f"*{fmt_i(6)}{fmt_i(1901)}{fmt_i(3)}{fmt_d(0)}{fmt_d(1)}{fmt_d(0)}",
        f"*{fmt_i(6)}{fmt_i(1901)}{fmt_i(4)}{fmt_d(0)}{fmt_d(0)}{fmt_d(1)}",
        f"*{fmt_i(8)}{fmt_i(1900)}{fmt_i(1)}{fmt_a('C3D4')}{fmt_i(1)}{fmt_i(2)}{fmt_i(3)}{fmt_i(4)}",
        f"*{fmt_i(4)}{fmt_i(2000)}{fmt_d(0.5)}{fmt_d(0.5)}",
        f"*{fmt_i(6)}{fmt_i(101)}{fmt_i(2)}{fmt_d(0.01)}{fmt_d(0)}{fmt_d(0)}",
        f"*{fmt_i(3)}{fmt_i(1)}{fmt_i(1)}",
        f"*{fmt_i(8)}{fmt_i(11)}{fmt_d(100)}{fmt_d(0)}{fmt_d(0)}{fmt_d(0)}{fmt_d(0)}{fmt_d(0)}",
    ])
    fil_file = tmp_path / "job_auto.fil"
    fil_file.write_text(fil_text, encoding="utf-8")
    ds_fil = load_fem_dataset(fil_file)
    assert ds_fil.timesteps[0].num_volume_cells == 1
    assert ds_fil.timesteps[0].num_surface_cells == 4
    assert "S_VonMises" in ds_fil.timesteps[0].fields
    assert abs(float(ds_fil.timesteps[0].fields["S_VonMises"].data[0]) - 100.0) < 1e-3

    # 3. Solution 1 automatic fallback when opening .odb without Abaqus/SSH: auto-loads companion .fil
    odb_file = tmp_path / "job_auto.odb"
    odb_file.write_bytes(b"fake_odb_without_abaqus")
    monkeypatch.delenv("FEM_ABAQUS_SSH_HOST", raising=False)
    monkeypatch.setattr("fem_workbench_core.readers.odb_reader.resolve_abaqus_executable", lambda: None)
    ds_fallback = read_abaqus_odb(odb_file)
    assert ds_fallback.format_name == "fil"
    assert ds_fallback.timesteps[0].num_surface_cells == 4
    assert any("companion open file" in w.lower() for w in ds_fallback.warnings)

    # 4. 2D 4-component plane-stress .fil must compute S_VonMises without crashing
    fil_2d = tmp_path / "plane.fil"
    fil_2d.write_text("\n".join([
        f"*{fmt_i(5)}{fmt_i(1901)}{fmt_i(1)}{fmt_d(0)}{fmt_d(0)}",
        f"*{fmt_i(5)}{fmt_i(1901)}{fmt_i(2)}{fmt_d(1)}{fmt_d(0)}",
        f"*{fmt_i(5)}{fmt_i(1901)}{fmt_i(3)}{fmt_d(1)}{fmt_d(1)}",
        f"*{fmt_i(5)}{fmt_i(1901)}{fmt_i(4)}{fmt_d(0)}{fmt_d(1)}",
        f"*{fmt_i(8)}{fmt_i(1900)}{fmt_i(1)}{fmt_a('CPE4')}{fmt_i(1)}{fmt_i(2)}{fmt_i(3)}{fmt_i(4)}",
        f"*{fmt_i(4)}{fmt_i(2000)}{fmt_d(1.0)}{fmt_d(1.0)}",
        f"*{fmt_i(3)}{fmt_i(1)}{fmt_i(1)}",
        f"*{fmt_i(6)}{fmt_i(11)}{fmt_d(100)}{fmt_d(0)}{fmt_d(0)}{fmt_d(0)}",
    ]), encoding="utf-8")
    ds_2d = read_abaqus_fil(fil_2d)
    assert "S_VonMises" in ds_2d.timesteps[0].fields
    assert abs(float(ds_2d.timesteps[0].fields["S_VonMises"].data[0]) - 100.0) < 1e-3

    # 5. Binary .fil and empty .frd must fast-fail cleanly
    bin_fil = tmp_path / "binary.fil"
    bin_fil.write_bytes(b"\x00\x01*AAAA*DDDD\x00")
    with pytest.raises(ValueError, match="FILE FORMAT, ASCII"):
        read_abaqus_fil(bin_fil)
    empty_frd = tmp_path / "empty.frd"
    empty_frd.write_text("   \n", encoding="utf-8")
    with pytest.raises(ValueError, match="No valid CalculiX .frd"):
        read_calculix_frd(empty_frd)

    # 6. SSH host injection rejection & remote_dir safety check in _extract_odb_via_ssh
    from fem_workbench_core.readers.odb_reader import _extract_odb_via_ssh
    import subprocess as _sp

    for bad_host in ("-oProxyCommand=id", "user@host;rm -rf /", "host with space", ""):
        with pytest.raises(ValueError, match="Invalid femWorkbench.abaqusSshHost"):
            _extract_odb_via_ssh(odb_file, fil_file, tmp_path / "out.npz", bad_host)

    # Mocked SSH returning an unexpected remote_dir must abort before touching scp or rm -rf
    monkeypatch.setattr(
        _sp,
        "run",
        lambda *a, **kw: _sp.CompletedProcess(a[0], 0, stdout="/home/victim\n", stderr=""),
    )
    with pytest.raises(RuntimeError, match="Unexpected remote temp directory"):
        _extract_odb_via_ssh(odb_file, fil_file, tmp_path / "out.npz", "user@hpc.example.com")


def test_v025_odb_skips_binary_fil_and_falls_through_to_inp(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """When Abaqus is absent and a default binary .fil sits beside .odb + .inp, skip binary .fil and load .inp."""
    from fem_workbench_core.readers.odb_reader import read_abaqus_odb

    odb_file = tmp_path / "plate.odb"
    odb_file.write_bytes(b"proprietary_odb_bytes")
    # Default Abaqus binary .fil (contains NUL bytes) must be skipped cleanly
    (tmp_path / "plate.fil").write_bytes(b"\x00\x00\x00\x08*BINARY_FIL*\x00")
    (tmp_path / "plate.inp").write_text(
        "*NODE\n1, 0, 0, 0\n2, 1, 0, 0\n3, 1, 1, 0\n4, 0, 1, 0\n"
        "*ELEMENT, TYPE=S4\n1, 1, 2, 3, 4\n",
        encoding="utf-8",
    )
    monkeypatch.delenv("FEM_ABAQUS_SSH_HOST", raising=False)
    monkeypatch.setattr("fem_workbench_core.readers.odb_reader.resolve_abaqus_executable", lambda: None)
    ds = read_abaqus_odb(odb_file)
    assert ds.format_name == "inp"
    assert ds.timesteps[0].num_surface_cells == 1
    assert any("plate.inp" in w for w in ds.warnings)
    assert any("plate.fil" in w for w in ds.warnings)


def test_v027_abaqus_inp_dat_pairing_and_odb_fallthrough(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Opening .inp (or .odb falling back to .inp) auto-attaches *NODE PRINT / *EL PRINT tables from companion .dat."""
    from fem_workbench_core.converters import load_fem_dataset
    from fem_workbench_core.readers.odb_reader import read_abaqus_odb

    inp_file = tmp_path / "beam_dat.inp"
    inp_file.write_text(
        "*NODE\n1, 0, 0, 0\n2, 1, 0, 0\n3, 0, 1, 0\n4, 0, 0, 1\n"
        "*ELEMENT, TYPE=C3D4, ELSET=ALL\n10, 1, 2, 3, 4\n",
        encoding="utf-8",
    )
    dat_file = tmp_path / "beam_dat.dat"
    dat_file.write_text(
        "\n".join([
            "  STEP   1   INCREMENT   1",
            "  THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT TYPE C3D4",
            " ELEMENT  PT SEC PT FOOT-    S11         S22         S33         S12         S13         S23",
            "      10   1      1      5.0000E+01  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00",
            " MAXIMUM                 5.0000E+01",
            "  STEP   1   INCREMENT   2",
            "  THE FOLLOWING TABLE IS PRINTED FOR NODES",
            "    NODE FOOT-     U1          U2          U3",
            "       2       1.5000D-02  0.0000E+00  0.0000E+00",
            "       1) Footnote line ignored",
            " MAXIMUM       1.5000E-02",
            "  THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT TYPE C3D4",
            " ELEMENT  PT SEC PT FOOT-    S11         S22         S33         S12         S13         S23",
            "      10   1      1      1.0000E+02  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00",
            "      10   2      1      2.0000E+02  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00",
            " MAXIMUM                 2.0000E+02",
        ]),
        encoding="utf-8",
    )

    # 1. Direct .inp load attaches Increment 2 U, S, S_VonMises (150 MPa, NOT averaged with Inc 1's 50 MPa) + raw_volume_cell_fields
    ds_inp = load_fem_dataset(inp_file)
    assert "U" in ds_inp.timesteps[0].fields
    assert "S" in ds_inp.timesteps[0].fields
    assert "S_VonMises" in ds_inp.timesteps[0].fields
    assert abs(float(ds_inp.timesteps[0].fields["S_VonMises"].data[0]) - 150.0) < 1e-3
    assert "S" in ds_inp.timesteps[0].raw_volume_cell_fields
    assert "S_VonMises" in ds_inp.timesteps[0].raw_volume_cell_fields

    # 2. Opening .dat directly pairs with companion .inp
    ds_dat = load_fem_dataset(dat_file)
    assert "S_VonMises" in ds_dat.timesteps[0].fields

    # 3. Opening .odb without Abaqus falls back to .inp AND carries .dat stress/displacement fields
    odb_file = tmp_path / "beam_dat.odb"
    odb_file.write_bytes(b"proprietary_odb")
    monkeypatch.delenv("FEM_ABAQUS_SSH_HOST", raising=False)
    monkeypatch.setattr("fem_workbench_core.readers.odb_reader.resolve_abaqus_executable", lambda: None)
    ds_odb = read_abaqus_odb(odb_file)
    assert "S_VonMises" in ds_odb.timesteps[0].fields
    assert abs(float(ds_odb.timesteps[0].fields["S_VonMises"].data[0]) - 150.0) < 1e-3


def test_v028_quadratic_curved_surface_subdivision() -> None:
    """Verify TRIA6/QUAD8/QUAD9/TET10/HEX20 exterior faces subdivide cleanly using existing mid-edge nodes."""
    from fem_workbench_core.surface import extract_surface_and_wireframe_flat

    conn2d = np.array(
        [0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 17, 20, 21, 22, 23, 24, 25, 26, 27, 28],
        dtype=np.uint32,
    )
    off2d = np.array([6, 14, 23], dtype=np.int64)
    typ2d = np.array([22, 23, 28], dtype=np.int32)
    _, _, _, _, _, n_lin = extract_surface_and_wireframe_flat(conn2d, off2d, typ2d, subdivide_quadratic=False)
    assert n_lin == 3
    _, _, smap, _, _, n_sub = extract_surface_and_wireframe_flat(conn2d, off2d, typ2d, subdivide_quadratic=True)
    assert n_sub == 13  # 4 + 5 + 4
    assert list(smap).count(0) == 4 and list(smap).count(1) == 5 and list(smap).count(2) == 4

    conn_tet10 = np.arange(10, dtype=np.uint32)
    _, _, _, _, _, n_tet = extract_surface_and_wireframe_flat(
        conn_tet10, np.array([10], dtype=np.int64), np.array([24], dtype=np.int32), subdivide_quadratic=True
    )
    assert n_tet == 16  # 4 faces x 4 sub-tris

    conn_hex20 = np.arange(20, dtype=np.uint32)
    _, _, _, _, _, n_hex = extract_surface_and_wireframe_flat(
        conn_hex20, np.array([20], dtype=np.int64), np.array([25], dtype=np.int32), subdivide_quadratic=True
    )
    assert n_hex == 30  # 6 faces x 5 sub-polys

    # Hybrid VTK_POLYHEDRON (42) + TET10 (24) with subdivide_quadratic=True
    hyb_conn = np.arange(14, dtype=np.uint32)
    hyb_off = np.array([10, 14], dtype=np.int64)
    hyb_typ = np.array([24, 42], dtype=np.int32)
    pfaces = np.array([4, 3, 10, 12, 11, 3, 10, 11, 13, 3, 11, 12, 13, 3, 12, 10, 13], dtype=np.int64)
    pfoff = np.array([-1, len(pfaces)], dtype=np.int64)
    _, _, hyb_map, _, _, n_hyb = extract_surface_and_wireframe_flat(
        hyb_conn, hyb_off, hyb_typ, poly_faces=pfaces, poly_face_offsets=pfoff, subdivide_quadratic=True
    )
    assert n_hyb == 20  # 16 subdivided TET10 tris + 4 polyhedron faces
    assert hyb_map.dtype == np.uint32


def test_v028_worker_cache_respects_subdivide_quadratic_toggle(tmp_path: Path) -> None:
    """Toggling subdivideQuadratic on the persistent worker must not return stale cached linear/subdivided geometry."""
    from fem_workbench_core.worker import _DATASET_CACHE, _load_cached

    inp = tmp_path / "tet10.inp"
    inp.write_text(
        "*NODE\n"
        "1,0,0,0\n2,1,0,0\n3,0,1,0\n4,0,0,1\n"
        "5,0.5,0,0\n6,0.5,0.5,0\n7,0,0.5,0\n8,0,0,0.5\n9,0.5,0,0.5\n10,0,0.5,0.5\n"
        "*ELEMENT, TYPE=C3D10\n"
        "1, 1,2,3,4, 5,6,7,8,9,10\n",
        encoding="utf-8",
    )
    _DATASET_CACHE.clear()
    ds_lin = _load_cached(str(inp), include_volume=False, subdivide_quadratic=False)
    ds_sub = _load_cached(str(inp), include_volume=False, subdivide_quadratic=True)
    ds_lin2 = _load_cached(str(inp), include_volume=False, subdivide_quadratic=False)
    assert ds_lin.timesteps[0].num_surface_cells == 4
    assert ds_sub.timesteps[0].num_surface_cells == 16
    assert ds_lin2.timesteps[0].num_surface_cells == 4


def test_v029_quadratic_subdivision_wedge15_pyr13_hex27() -> None:
    """WEDGE15 (26), PYRAMID13 (27), and HEX27 (29) must subdivide with exact parity to TS."""
    from fem_workbench_core.surface import extract_surface_and_wireframe_flat

    conn_w15 = np.arange(15, dtype=np.int64)
    _, _, _, _, _, n_w15 = extract_surface_and_wireframe_flat(
        conn_w15, np.array([15], dtype=np.int64), np.array([26], dtype=np.int32), subdivide_quadratic=True
    )
    assert n_w15 == 23  # 2 tri faces x 4 + 3 quad faces x 5

    conn_p13 = np.arange(13, dtype=np.int64)
    _, _, _, _, _, n_p13 = extract_surface_and_wireframe_flat(
        conn_p13, np.array([13], dtype=np.int64), np.array([27], dtype=np.int32), subdivide_quadratic=True
    )
    assert n_p13 == 21  # 1 quad base x 5 + 4 tri sides x 4

    conn_h27 = np.arange(27, dtype=np.int64)
    _, _, _, _, _, n_h27 = extract_surface_and_wireframe_flat(
        conn_h27, np.array([27], dtype=np.int64), np.array([29], dtype=np.int32), subdivide_quadratic=True
    )
    assert n_h27 == 24  # 6 quad faces x 4 sub-quads using face-center nodes 20..25
