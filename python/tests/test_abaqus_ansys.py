"""Tests for Abaqus .inp, ANSYS .cdb, and transparent proprietary .odb/.rst diagnostics."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from fem_workbench_core import inspect_fem_file, load_fem_dataset
from fem_workbench_core.readers.proprietary_diag import ProprietaryFormatError


def test_abaqus_inp_parts_instances_and_sets(tmp_path: Path) -> None:
    inp = tmp_path / "assembly.inp"
    inp.write_text(
        """*HEADING
Two-Hex Cantilever Test
*PART, NAME=BLOCK
*NODE
1, 0.0, 0.0, 0.0
2, 1.0, 0.0, 0.0
3, 1.0, 1.0, 0.0
4, 0.0, 1.0, 0.0
5, 0.0, 0.0, 1.0
6, 1.0, 0.0, 1.0
7, 1.0, 1.0, 1.0
8, 0.0, 1.0, 1.0
*ELEMENT, TYPE=C3D8, ELSET=CORE
1, 1, 2, 3, 4, 5, 6, 7, 8
*NSET, NSET=FIX_NODES, GENERATE
1, 4, 1
*END PART
*ASSEMBLY, NAME=ASM
*INSTANCE, NAME=B1, PART=BLOCK
0.0, 0.0, 0.0
*END INSTANCE
*INSTANCE, NAME=B2, PART=BLOCK
2.0, 0.0, 0.0
*END INSTANCE
*END ASSEMBLY
*MATERIAL, NAME=STEEL
*ELASTIC
210000.0, 0.3
""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(inp)
    assert ds.solver_hint == "abaqus"
    assert ds.format_name == "inp"
    ts = ds.timesteps[0]
    assert ts.num_points == 16
    assert ts.num_volume_cells == 2
    assert ts.num_surface_cells == 12
    assert np.isclose(ts.bounds()[1], 3.0)  # B2 translated by +2.0 in X
    assert "Abaqus_Elset" in ts.fields
    assert "Abaqus_Part" in ts.fields
    assert "Quality_AspectRatio" in ts.fields
    assert ds.metadata["materials"][0]["name"] == "STEEL"


def test_ansys_cdb_nblock_eblock_cmblock(tmp_path: Path) -> None:
    cdb = tmp_path / "model.cdb"
    cdb.write_text(
        """/PREP7
ET,1,SOLID185
NBLOCK,6,SOLID,8,8
(3i8,6e16.9)
       1       0       0 0.000000000E+00 0.000000000E+00 0.000000000E+00
       2       0       0 1.000000000E+00 0.000000000E+00 0.000000000E+00
       3       0       0 1.000000000E+00 1.000000000E+00 0.000000000E+00
       4       0       0 0.000000000E+00 1.000000000E+00 0.000000000E+00
       5       0       0 0.000000000E+00 0.000000000E+00 1.000000000E+00
       6       0       0 1.000000000E+00 0.000000000E+00 1.000000000E+00
       7       0       0 1.000000000E+00 1.000000000E+00 1.000000000E+00
       8       0       0 0.000000000E+00 1.000000000E+00 1.000000000E+00
-1
EBLOCK,19,SOLID,1,1
(19i8)
       2       1       1       1       0       0       0       0       8       0       1       1       2       3       4       5       6       7       8
-1
CMBLOCK,PIPE_BODY,ELEM,1
(8i10)
         1
""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(cdb)
    assert ds.solver_hint == "ansys"
    assert ds.format_name == "cdb"
    ts = ds.timesteps[0]
    assert ts.num_points == 8
    assert ts.num_volume_cells == 1
    assert ts.num_surface_cells == 6
    assert np.allclose(ts.fields["ANSYS_MatID"].data, 2.0)
    assert np.allclose(ts.fields["ANSYS_Component"].data, 1.0)
    assert any(g["name"] == "PIPE_BODY" and g.get("fieldName") == "ANSYS_Component" for g in ds.groups)


def test_ansys_cdb_range_compressed_cmblock_and_node_group(tmp_path: Path) -> None:
    cdb = tmp_path / "compressed.cdb"
    cdb.write_text(
        """/PREP7
ET,1,SOLID185
ET,BAD,INVALID_TYPE
NBLOCK,6,SOLID,12,12
(3i8,6e16.9)
       1       0       0 0.000000000E+00 0.000000000E+00 0.000000000E+00
       2       0       0 1.000000000E+00 0.000000000E+00 0.000000000E+00
       3       0       0 1.000000000E+00 1.000000000E+00 0.000000000E+00
       4       0       0 0.000000000E+00 1.000000000E+00 0.000000000E+00
       5       0       0 0.000000000E+00 0.000000000E+00 1.000000000E+00
       6       0       0 1.000000000E+00 0.000000000E+00 1.000000000E+00
       7       0       0 1.000000000E+00 1.000000000E+00 1.000000000E+00
       8       0       0 0.000000000E+00 1.000000000E+00 1.000000000E+00
       9       0       0 2.000000000E+00 0.000000000E+00 0.000000000E+00
      10       0       0 2.000000000E+00 1.000000000E+00 0.000000000E+00
      11       0       0 2.000000000E+00 0.000000000E+00 1.000000000E+00
      12       0       0 2.000000000E+00 1.000000000E+00 1.000000000E+00
-1
EBLOCK,19,SOLID,2,2
(19i8)
       1       1       1       1       0       0       0       0       8       0       1       1       2       3       4       5       6       7       8
       1       1       1       1       0       0       0       0       8       0       2       2       9      10       3       6      11      12       7
-1
CMBLOCK,FIX_NODES,NODE,4
(8i10)
         1        -4
CMBLOCK,ALL_ELEMS,ELEM,2
(8i10)
         1        -2
MPDATA,EX,1,,2.1e11
""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(cdb)
    ts = ds.timesteps[0]
    assert ts.num_volume_cells == 2
    assert np.allclose(ts.fields["ANSYS_Component"].data, 1.0)
    node_cm = next(g for g in ds.groups if g["name"] == "FIX_NODES")
    elem_cm = next(g for g in ds.groups if g["name"] == "ALL_ELEMS")
    assert node_cm["fieldName"] is None
    assert elem_cm["fieldName"] == "ANSYS_Component"
    assert elem_cm["familyId"] == 1
    assert ds.metadata["elementTypes"] == {1: 185}
    assert any("ET,BAD" in w for w in ds.warnings)


def test_abaqus_group_fieldname_distinction(tmp_path: Path) -> None:
    inp = tmp_path / "groups.inp"
    inp.write_text(
        """*NODE
1, 0.0, 0.0, 0.0
2, 1.0, 0.0, 0.0
3, 0.0, 1.0, 0.0
4, 0.0, 0.0, 1.0
*ELEMENT, TYPE=C3D4, ELSET=EALL
1, 1, 2, 3, 4
*NSET, NSET=NBASE
1, 2, 3
""",
        encoding="utf-8",
    )
    ds = load_fem_dataset(inp)
    elset = next(g for g in ds.groups if g["category"] == "ELSET" and g["name"] == "EALL")
    nset = next(g for g in ds.groups if g["category"] == "NSET" and g["name"] == "NBASE")
    assert elset["fieldName"] == "Abaqus_Elset"
    assert nset["fieldName"] is None


def test_proprietary_odb_and_rst_diagnostics_are_honest(tmp_path: Path) -> None:
    odb = tmp_path / "job.odb"
    odb.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 32)
    rst = tmp_path / "file.rst"
    rst.write_bytes(b"ANSYS_BINARY_DUMMY" + b"\x00" * 32)

    odb_info = inspect_fem_file(odb)
    assert odb_info["canRenderOfflineWithoutVendor"] is False
    assert odb_info["vendor"] == "SIMULIA Abaqus"

    rst_info = inspect_fem_file(rst)
    assert rst_info["canRenderOfflineWithoutVendor"] is False
    assert rst_info["vendor"] == "ANSYS Mechanical / MAPDL"

    with pytest.raises(ProprietaryFormatError, match="Cannot visualize offline"):
        load_fem_dataset(odb)
    with pytest.raises(ProprietaryFormatError, match="Cannot visualize offline"):
        load_fem_dataset(rst)


def test_abaqus_and_ansys_bc_load_markers() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    ds_inp = load_fem_dataset(repo_root / "examples" / "abaqus_bracket.inp")
    bcs_inp = ds_inp.metadata.get("bcMarkers", [])
    loads_inp = ds_inp.metadata.get("loadMarkers", [])
    assert len(bcs_inp) == 4
    assert len(loads_inp) == 2
    assert all(np.isclose(m["vector"][1], -1000.0) for m in loads_inp)

    ds_cdb = load_fem_dataset(repo_root / "examples" / "ansys_beam.cdb")
    bcs_cdb = ds_cdb.metadata.get("bcMarkers", [])
    loads_cdb = ds_cdb.metadata.get("loadMarkers", [])
    assert len(bcs_cdb) == 4
    assert len(loads_cdb) == 2
    assert all(np.isclose(m["vector"][1], -5000.0) for m in loads_cdb)


def test_abaqus_include_and_vectorized_quality(tmp_path: Path) -> None:
    inc_mesh = tmp_path / "mesh_part.inp"
    inc_mesh.write_text(
        """*NODE
1, 0.0, 0.0, 0.0
2, 1.0, 0.0, 0.0
3, 1.0, 1.0, 0.0
4, 0.0, 1.0, 0.0
5, 0.0, 0.0, 1.0
6, 1.0, 0.0, 1.0
7, 1.0, 1.0, 1.0
8, 0.0, 1.0, 1.0
9, 2.0, 0.5, 0.5
*ELEMENT, TYPE=C3D8, ELSET=HEX_BODY
1, 1, 2, 3, 4, 5, 6, 7, 8
*ELEMENT, TYPE=C3D4, ELSET=TET_CAP
2, 2, 3, 7, 9
*NSET, NSET=FIX_N
1, 4, 5, 8
""",
        encoding="utf-8",
    )
    job = tmp_path / "job_main.inp"
    job.write_text(
        """*HEADING
Include test
*INCLUDE, INPUT=mesh_part.inp
*MATERIAL, NAME=STEEL
*ELASTIC
210000.0, 0.3
*BOUNDARY
FIX_N, 1, 3, 0.0
""",
        encoding="utf-8",
    )

    ds = load_fem_dataset(job)
    ts = ds.timesteps[0]
    assert ts.num_points == 9
    assert ts.num_volume_cells == 2
    assert ds.metadata["materials"] == [{"name": "STEEL", "E": 210000.0, "nu": 0.3}]
    assert len(ds.metadata["bcMarkers"]) == 4
    q_stats = ds.metadata["qualityStats"]
    assert q_stats["invertedCount"] == 0
    assert 0.5 < q_stats["sicnMin"] <= 1.0
    assert q_stats["aspectRatioMax"] >= 1.0

    # Verify non-cyclic diamond *INCLUDE expands both branches without false cycle warnings
    shared = tmp_path / "shared_mat.inp"
    shared.write_text("*ELASTIC\n210000.0, 0.3\n", encoding="utf-8")
    a_inc = tmp_path / "mat_a.inp"
    a_inc.write_text("*MATERIAL, NAME=MAT_A\n*INCLUDE, INPUT=shared_mat.inp\n", encoding="utf-8")
    b_inc = tmp_path / "mat_b.inp"
    b_inc.write_text("*MATERIAL, NAME=MAT_B\n*INCLUDE, INPUT=shared_mat.inp\n", encoding="utf-8")
    diamond = tmp_path / "diamond.inp"
    diamond.write_text("*INCLUDE, INPUT=mat_a.inp\n*INCLUDE, INPUT=mat_b.inp\n", encoding="utf-8")
    ds_diamond = load_fem_dataset(diamond)
    assert ds_diamond.warnings == []
    assert len(ds_diamond.metadata["materials"]) == 2
    assert all(m["E"] == 210000.0 and m["nu"] == 0.3 for m in ds_diamond.metadata["materials"])

    # Verify true cycle (cyc_a -> cyc_b -> cyc_a) is rejected with cycle warning
    cyc_a = tmp_path / "cyc_a.inp"
    cyc_b = tmp_path / "cyc_b.inp"
    cyc_a.write_text("*INCLUDE, INPUT=cyc_b.inp\n", encoding="utf-8")
    cyc_b.write_text("*INCLUDE, INPUT=cyc_a.inp\n", encoding="utf-8")
    ds_cyc = load_fem_dataset(cyc_a)
    assert any("Cyclic *INCLUDE" in w for w in ds_cyc.warnings)


def test_ansys_cdb_overlapping_elem_components(tmp_path: Path) -> None:
    """Overlapping CMBLOCK, ..., ELEM components must both retain shared elements."""
    cdb = tmp_path / "overlap_elems.cdb"
    cdb.write_text(
        """/PREP7
ET,1,SOLID185
NBLOCK,6,SOLID,12,12
(3i8,6e16.9)
       1       0       0 0.000000000E+00 0.000000000E+00 0.000000000E+00
       2       0       0 1.000000000E+00 0.000000000E+00 0.000000000E+00
       3       0       0 1.000000000E+00 1.000000000E+00 0.000000000E+00
       4       0       0 0.000000000E+00 1.000000000E+00 0.000000000E+00
       5       0       0 0.000000000E+00 0.000000000E+00 1.000000000E+00
       6       0       0 1.000000000E+00 0.000000000E+00 1.000000000E+00
       7       0       0 1.000000000E+00 1.000000000E+00 1.000000000E+00
       8       0       0 0.000000000E+00 1.000000000E+00 1.000000000E+00
       9       0       0 2.000000000E+00 0.000000000E+00 0.000000000E+00
      10       0       0 2.000000000E+00 1.000000000E+00 0.000000000E+00
      11       0       0 2.000000000E+00 0.000000000E+00 1.000000000E+00
      12       0       0 2.000000000E+00 1.000000000E+00 1.000000000E+00
-1
EBLOCK,19,SOLID,2,2
(19i8)
       1       1       1       1       0       0       0       0       8       0       1       1       2       3       4       5       6       7       8
       1       1       1       1       0       0       0       0       8       0       2       2       9      10       3       6      11      12       7
-1
CMBLOCK,COMP_ALL,ELEM,2
(8i10)
         1         2
CMBLOCK,COMP_LEFT,ELEM,1
(8i10)
         1
""",
        encoding="utf-8",
    )
    ds = load_fem_dataset(cdb)
    by_name = {g["name"]: g for g in ds.groups}
    assert len(by_name["COMP_ALL"]["surfaceCellIndices"]) == ds.timesteps[0].num_surface_cells
    assert len(by_name["COMP_LEFT"]["surfaceCellIndices"]) == 5
    assert set(by_name["COMP_LEFT"]["surfaceCellIndices"]).issubset(set(by_name["COMP_ALL"]["surfaceCellIndices"]))
