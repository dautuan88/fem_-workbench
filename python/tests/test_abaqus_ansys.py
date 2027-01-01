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


def test_abaqus_inp_surface_and_1d_line_groups(tmp_path: Path) -> None:
    """Abaqus *SURFACE, TYPE=ELEMENT must isolate exact S1..S6 outer polygons + TYPE=NODE + 1D beam ELSET."""
    inp = tmp_path / "surf_test.inp"
    inp.write_text(
        """*NODE, NSET=N_ALL
1, 0, 0, 0
2, 1, 0, 0
3, 1, 1, 0
4, 0, 1, 0
5, 0, 0, 1
6, 1, 0, 1
7, 1, 1, 1
8, 0, 1, 1
*ELEMENT, TYPE=C3D8, ELSET=SOLID_HEX
1, 1, 2, 3, 4, 5, 6, 7, 8
*ELEMENT, TYPE=B31, ELSET=BEAM_EDGE
2, 1, 2
*NSET, NSET=TOP_NODES
5, 6, 7, 8
*SURFACE, TYPE=ELEMENT, NAME=TOP_FACE
SOLID_HEX, S2
*SURFACE, TYPE=NODE, NAME=BASE_NSURF
1,
4,
""",
        encoding="utf-8",
    )
    ds = load_fem_dataset(inp)
    by_key = {(g.get("category"), g["name"]): g for g in ds.groups}
    assert by_key[("SURFACE", "TOP_FACE")]["kind"] == "element"
    assert len(by_key[("SURFACE", "TOP_FACE")]["surfaceCellIndices"]) == 1
    assert by_key[("SURFACE", "BASE_NSURF")]["kind"] == "node"
    assert by_key[("SURFACE", "BASE_NSURF")]["nodeIndices"] == [0, 3]
    assert by_key[("ELSET", "BEAM_EDGE")]["kind"] == "line"
    assert len(by_key[("ELSET", "BEAM_EDGE")]["lineSegments"]) == 3
    assert by_key[("NSET", "TOP_NODES")]["kind"] == "node"
    assert len(by_key[("NSET", "TOP_NODES")]["nodeIndices"]) == 4


def test_vtu_and_pvd_multi_select_node_element_line_groups(tmp_path: Path) -> None:
    """VTU/PVD must extract discrete Node, 1D Line, and Element groups + fallback feature edges cleanly."""
    import xml.etree.ElementTree as ET

    vtu = tmp_path / "tagged.vtu"
    vtu.write_text(
        """<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="5" NumberOfCells="3">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">
          0 0 0  1 0 0  1 1 0  0 1 0  0.5 0.5 1
        </DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3  0 1 3 4  0 1</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">4 8 10</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">9 10 3</DataArray>
      </Cells>
      <PointData>
        <DataArray type="Int32" Name="NSET_TIP" format="ascii">0 0 0 0 1</DataArray>
      </PointData>
      <CellData>
        <DataArray type="Int32" Name="CellEntityIds" format="ascii">10 20 30</DataArray>
      </CellData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>
""",
        encoding="utf-8",
    )
    pvd = tmp_path / "series.pvd"
    pvd.write_text(
        '<?xml version="1.0"?><VTKFile type="Collection" version="0.1"><Collection><DataSet timestep="0.0" file="tagged.vtu"/></Collection></VTKFile>',
        encoding="utf-8",
    )
    for target in (vtu, pvd):
        ds = load_fem_dataset(target)
        by_name = {g["name"]: g for g in ds.groups}
        assert by_name["TIP"]["kind"] == "node"
        assert by_name["TIP"]["nodeIndices"] == [4]
        assert by_name["CellEntityIds_10"]["kind"] == "element"
        assert by_name["CellEntityIds_30"]["kind"] == "line"
        assert by_name["CellEntityIds_30"]["lineSegments"] == [2, 0, 1]

    # Cantilever VTU with no explicit tag arrays exposes Feature Line + Feature Node without Exterior_Surface JSON bloat
    repo_root = Path(__file__).resolve().parents[2]
    ds_cant = load_fem_dataset(repo_root / "examples" / "cantilever_beam.vtu")
    kinds = {g["kind"] for g in ds_cant.groups}
    assert {"line", "node"}.issubset(kinds)
    assert not any(g["name"] == "Exterior_Surface" for g in ds_cant.groups)

    # Multi-rank PVTU must merge & shift rank 0 + rank 1 groups and expose per-rank PART groups
    r1 = tmp_path / "tagged_r1.vtu"
    r1.write_text(vtu.read_text(encoding="utf-8").replace("CellEntityIds\" format=\"ascii\">10 20 30", "CellEntityIds\" format=\"ascii\">40 40 50"), encoding="utf-8")
    pvtu = tmp_path / "parallel.pvtu"
    pvtu.write_text(
        '<?xml version="1.0"?><VTKFile type="PUnstructuredGrid" version="0.1"><PUnstructuredGrid GhostLevel="0"><PPoints><PDataArray type="Float32" NumberOfComponents="3"/></PPoints><Piece Source="tagged.vtu"/><Piece Source="tagged_r1.vtu"/></PUnstructuredGrid></VTKFile>',
        encoding="utf-8",
    )
    ds_pvtu = load_fem_dataset(pvtu)
    pv_by_name = {g["name"]: g for g in ds_pvtu.groups}
    assert "CellEntityIds_10" in pv_by_name and "CellEntityIds_40" in pv_by_name and "CellEntityIds_50" in pv_by_name
    assert pv_by_name["tagged"]["kind"] == "element" and pv_by_name["tagged_r1"]["kind"] == "element"
    assert max(pv_by_name["TIP"]["nodeIndices"]) > 4  # Shifted piece 1 node index
    assert ET is not None


def test_abaqus_multipart_assembly_surface_and_real_odb_script_traversal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Assembly-level *SURFACE/*NSET/*ELSET on multi-part .inp AND real _ODB_EXTRACT_SCRIPT execution."""
    mp_inp = tmp_path / "multipart_asm.inp"
    mp_inp.write_text(
        """*PART, NAME=PART_A
*NODE
1, 0, 0, 0
2, 1, 0, 0
3, 1, 1, 0
4, 0, 1, 0
5, 0, 0, 1
6, 1, 0, 1
7, 1, 1, 1
8, 0, 1, 1
*ELEMENT, TYPE=C3D8, ELSET=CORE
1, 1, 2, 3, 4, 5, 6, 7, 8
*END PART
*ASSEMBLY, NAME=ASM
*INSTANCE, NAME=INST_1, PART=PART_A
*END INSTANCE
*ELSET, ELSET=ASM_TOP_EL, INSTANCE=INST_1
1,
*NSET, NSET=ASM_TOP_ND, INSTANCE=INST_1
5, 6, 7, 8
*SURFACE, TYPE=ELEMENT, NAME=ASM_TOP_SURF
ASM_TOP_EL, S2
*END ASSEMBLY
""",
        encoding="utf-8",
    )
    ds_mp = load_fem_dataset(mp_inp)
    by_mp = {(g.get("category"), g["name"]): g for g in ds_mp.groups}
    assert by_mp[("SURFACE", "ASM_TOP_SURF")]["kind"] == "element"
    assert len(by_mp[("SURFACE", "ASM_TOP_SURF")]["surfaceCellIndices"]) == 1
    assert by_mp[("NSET", "ASSEMBLY:ASM_TOP_ND")]["nodeIndices"] == [4, 5, 6, 7]

    # Execute actual embedded _ODB_EXTRACT_SCRIPT against synthetic in-memory odbAccess module
    from fem_workbench_core.readers.odb_reader import _ODB_EXTRACT_SCRIPT
    import sys as _sys

    (tmp_path / "odbAccess.py").write_text(
        """class _Node:
    def __init__(self, label, coords, inst_name):
        self.label = label
        self.coordinates = coords
        self.instanceName = inst_name

class _Elem:
    def __init__(self, label, etype, conn, inst_name):
        self.label = label
        self.type = etype
        self.connectivity = conn
        self.instanceName = inst_name

class _Set:
    def __init__(self, nodes=(), elements=(), faces=()):
        self.nodes = nodes
        self.elements = elements
        self.faces = faces

class _Val:
    def __init__(self, inst, data, position, nodeLabel=0, elementLabel=0):
        self.instance = inst
        self.data = data
        self.position = position
        self.nodeLabel = nodeLabel
        self.elementLabel = elementLabel

class _FO:
    def __init__(self, values, componentLabels=()):
        self.values = values
        self.componentLabels = componentLabels

class _Frame:
    def __init__(self, fv, fos):
        self.frameValue = fv
        self.fieldOutputs = fos

class _Step:
    def __init__(self, frames):
        self.frames = frames

class _Inst:
    def __init__(self, name, nodes, elements, nodeSets, elementSets, surfaces):
        self.name = name
        self.nodes = nodes
        self.elements = elements
        self.nodeSets = nodeSets
        self.elementSets = elementSets
        self.surfaces = surfaces

class _RA:
    def __init__(self, instances):
        self.instances = instances
        self.nodeSets = {}
        self.elementSets = {}
        self.surfaces = {}

class _Odb:
    def __init__(self, inst):
        self.rootAssembly = _RA({"PART-1-1": inst})
        u_vals = [_Val(inst, [0.1, 0.0, 0.0], "NODAL", nodeLabel=i + 1) for i in range(8)]
        # Verify ELEMENT_NODAL & INTEGRATION_POINT go to element averaging (NOT nodal overwrite!)
        s_en_vals = [_Val(inst, [100.0, 0, 0, 0, 0, 0], "ELEMENT_NODAL", nodeLabel=k + 1, elementLabel=1) for k in range(8)]
        peeq_vals = [_Val(inst, 0.25, "INTEGRATION_POINT", elementLabel=1) for _ in range(8)]
        self.steps = {"Step-1": _Step([_Frame(1.0, {
            "U": _FO(u_vals, ["U1", "U2", "U3"]),
            "S": _FO(s_en_vals, ["S11", "S22", "S33", "S12", "S13", "S23"]),
            "PEEQ": _FO(peeq_vals),
        })])}
    def close(self):
        pass

def openOdb(path, readOnly=True):
    coords = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]]
    nodes = [_Node(i + 1, c, "PART-1-1") for i, c in enumerate(coords)]
    elems = [_Elem(1, "C3D8", [1,2,3,4,5,6,7,8], "PART-1-1"), _Elem(2, "B31", [1,2], "PART-1-1")]
    inst = _Inst("PART-1-1", nodes, elems, {"TOP": _Set(nodes=nodes[4:])}, {"HEX1": _Set(elements=[elems[0]]), "LINE1": _Set(elements=[elems[1]])}, {"LOAD_S": _Set(elements=[[elems[0]]], faces=["FACE2"])})
    return _Odb(inst)
""",
        encoding="utf-8",
    )

    real_odb = tmp_path / "real_traversal.odb"
    real_odb.write_bytes(b"MOCK_ODB")
    script_wrap = tmp_path / "run_odb_py.py"
    script_wrap.write_text(
        f"""import sys, runpy
sys.path.insert(0, {str(tmp_path)!r})
target = sys.argv[2]
sys.argv = [target, sys.argv[3], sys.argv[4]]
runpy.run_path(target, run_name="__main__")
""",
        encoding="utf-8",
    )
    if _sys.platform == "win32":
        runner = tmp_path / "mock_real_odb.cmd"
        runner.write_text(f'@"{_sys.executable}" "{script_wrap}" %*\r\n', encoding="utf-8")
    else:
        runner = tmp_path / "mock_real_odb.sh"
        runner.write_text(f'#!/bin/sh\nexec "{_sys.executable}" "{script_wrap}" "$@"\n', encoding="utf-8")
        runner.chmod(0o755)
    monkeypatch.setenv("FEM_ABAQUS_PATH", str(runner))

    ds_real = load_fem_dataset(real_odb)
    ts0 = ds_real.timesteps[0]
    assert ts0.fields["U"].association == "point"
    assert ts0.fields["S"].association == "cell"
    assert ts0.fields["PEEQ"].association == "cell"
    assert "S_VonMises" in ts0.fields
    assert np.isclose(float(ts0.fields["PEEQ"].data[0]), 0.25)
    r_grps = {(g.get("category"), g["name"]): g for g in ds_real.groups}
    assert r_grps[("NSET", "PART-1-1:TOP")]["kind"] == "node"
    assert r_grps[("ELSET", "PART-1-1:LINE1")]["kind"] == "line"
    assert len(r_grps[("SURFACE", "PART-1-1:LOAD_S")]["surfaceCellIndices"]) == 1


def test_abaqus_odb_bridge_and_companion_discovery(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """When Abaqus CLI is available, .odb bridge decodes NSET/ELSET/SURFACE/1D/fields; offline lists companions."""
    comp_inp = tmp_path / "bracket.inp"
    comp_inp.write_text("*NODE\n1,0,0,0\n", encoding="utf-8")
    odb = tmp_path / "bracket.odb"
    odb.write_bytes(b"SIMULIA_ODB_STUB" + b"\x00" * 32)

    info_off = inspect_fem_file(odb)
    assert info_off["canRenderOfflineWithoutVendor"] is False
    assert any(c["name"] == "bracket.inp" for c in info_off["companionFiles"])

    # Create a cross-platform mock `abaqus` python runner script in tmp_path
    import json as _json
    import sys as _sys

    mock_abaqus = tmp_path / ("abaqus.py" if _sys.platform == "win32" else "mock_abaqus.sh")
    helper_py = tmp_path / "mock_odb_driver.py"
    helper_py.write_text(
        """import json, sys, numpy as np
out_npz = sys.argv[-1]
meta = {
    "nsets": {"FIX_NODE": [0, 3]},
    "elsets": {"HEX_VOL": [0], "STIFF_1D": [1]},
    "surfaces": {"LOAD_SURF": [[0, "S2"]]},
    "steps": [{"label": "Step-1", "time": 1.0, "fields": [{"name": "U", "key": "f0_U", "association": "point", "componentNames": ["U1","U2","U3"]}]}],
}
np.savez(
    out_npz,
    points=np.array([[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]], dtype=np.float32),
    conn=np.array([0,1,2,3,4,5,6,7, 0,1], dtype=np.int64),
    offsets=np.array([8, 10], dtype=np.int64),
    types=np.array([12, 3], dtype=np.int32),
    f0_U=np.full((8, 3), 0.01, dtype=np.float32),
    __meta_json__=np.array([json.dumps(meta)]),
)
""",
        encoding="utf-8",
    )
    if _sys.platform == "win32":
        batch = tmp_path / "mock_abaqus.cmd"
        batch.write_text(f'@"{_sys.executable}" "{helper_py}" %*\r\n', encoding="utf-8")
        monkeypatch.setenv("FEM_ABAQUS_PATH", str(batch))
    else:
        mock_abaqus.write_text(f'#!/bin/sh\nexec "{_sys.executable}" "{helper_py}" "$@"\n', encoding="utf-8")
        mock_abaqus.chmod(0o755)
        monkeypatch.setenv("FEM_ABAQUS_PATH", str(mock_abaqus))

    ds_odb = load_fem_dataset(odb)
    assert ds_odb.format_name == "odb"
    assert ds_odb.solver_hint == "abaqus"
    assert "U" in ds_odb.timesteps[0].fields
    by_cat_name = {(g.get("category"), g["name"]): g for g in ds_odb.groups}
    assert by_cat_name[("NSET", "FIX_NODE")]["kind"] == "node"
    assert by_cat_name[("ELSET", "HEX_VOL")]["kind"] == "element"
    assert by_cat_name[("ELSET", "STIFF_1D")]["kind"] == "line"
    assert by_cat_name[("SURFACE", "LOAD_SURF")]["kind"] == "element"
    assert len(by_cat_name[("SURFACE", "LOAD_SURF")]["surfaceCellIndices"]) == 1
    assert _json is not None


def test_python_sparse_ids_and_compaction_fwb1_roundtrip(tmp_path: Path) -> None:
    import json
    import struct
    import numpy as np
    from fem_workbench_core.schema import encode_fwb1

    def decode_ids(raw: bytes) -> tuple[list[int], list[int]]:
        assert raw[:4] == b"FWB1"
        hdr_len = struct.unpack("<I", raw[4:8])[0]
        hdr = json.loads(raw[8 : 8 + hdr_len].decode("utf-8"))
        base = 8 + hdr_len
        ts0 = hdr["timesteps"][0]
        nref = ts0["originalNodeIdsBuffer"]
        cref = ts0["originalCellIdsBuffer"]
        nids = np.frombuffer(raw, dtype="<u4", count=nref["byteLength"] // 4, offset=base + nref["byteOffset"]).tolist()
        cids = np.frombuffer(raw, dtype="<u4", count=cref["byteLength"] // 4, offset=base + cref["byteOffset"]).tolist()
        return nids, cids

    # 1. Abaqus .inp with 3D hex + 10 unused interior nodes (< 85% -> triggers compaction) + sparse IDs
    inp_lines = [
        "*NODE",
        "1001, 0, 0, 0",
        "1002, 1, 0, 0",
        "1003, 1, 1, 0",
        "1004, 0, 1, 0",
        "1005, 0, 0, 1",
        "1006, 1, 0, 1",
        "1007, 1, 1, 1",
        "1008, 0, 1, 1",
    ]
    for u in range(10):
        inp_lines.append(f"{9000 + u}, 0.5, 0.5, 0.5")
    inp_lines.extend(["*ELEMENT, TYPE=C3D8", "7777, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008"])
    inp_path = tmp_path / "sparse_compact.inp"
    inp_path.write_text("\n".join(inp_lines) + "\n", encoding="utf-8")
    ds_inp = load_fem_dataset(inp_path)
    nids_inp, cids_inp = decode_ids(encode_fwb1(ds_inp))
    assert nids_inp == [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008]
    assert cids_inp == [7777] * 6

    # 2. ANSYS .cdb with sparse node IDs (1010..1040) and element ID 7001
    cdb_path = tmp_path / "sparse_ids.cdb"
    cdb_path.write_text(
        "\n".join(
            [
                "NBLOCK,6,SOLID",
                "(3i8,6e20.13)",
                "    1010       0       0 0.0000000000000E+00 0.0000000000000E+00 0.0000000000000E+00",
                "    1020       0       0 1.0000000000000E+00 0.0000000000000E+00 0.0000000000000E+00",
                "    1030       0       0 1.0000000000000E+00 1.0000000000000E+00 0.0000000000000E+00",
                "    1040       0       0 0.0000000000000E+00 1.0000000000000E+00 0.0000000000000E+00",
                "N,R5.3,LOC,       -1,",
                "ET,1,181",
                "EBLOCK,19,SOLID",
                "(19i8)",
                "       1       1       1       1       0       0       0       0       4       0    7001    1010    1020    1030    1040",
                "      -1",
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    ds_cdb = load_fem_dataset(cdb_path)
    nids_cdb, cids_cdb = decode_ids(encode_fwb1(ds_cdb))
    assert nids_cdb == [1010, 1020, 1030, 1040]
    assert cids_cdb == [7001]
