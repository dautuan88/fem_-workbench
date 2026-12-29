"""Ground-truth tests for Gmsh .msh (v2.2 & v4.1), .geo, Python gmsh scripts, mesh quality, and export."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from fem_workbench_core import load_fem_dataset, run_gmsh_workflow


def test_pure_python_msh_v2_and_v4_reader(tmp_path: Path) -> None:
    # Gmsh v2.2 ASCII single tetrahedron with Physical Volume
    msh2 = tmp_path / "tet_v2.msh"
    msh2.write_text(
        """$MeshFormat
2.2 0 8
$EndMeshFormat
$PhysicalNames
2
2 10 "Inlet"
3 20 "SolidBody"
$EndPhysicalNames
$Nodes
4
1 0 0 0
2 1 0 0
3 0 1 0
4 0 0 1
$EndNodes
$Elements
2
1 2 2 10 1 1 2 3
2 4 2 20 1 1 2 3 4
$EndElements
""",
        encoding="utf-8",
    )
    ds2 = load_fem_dataset(msh2)
    assert ds2.solver_hint == "gmsh"
    ts2 = ds2.timesteps[0]
    assert ts2.num_points == 4
    assert ts2.num_volume_cells == 1
    assert ts2.num_surface_cells == 4
    assert np.allclose(ts2.fields["Gmsh_PhysicalID"].data, 20.0)
    assert "Quality_SICN" in ts2.fields
    assert float(ts2.fields["Quality_SICN"].data[0]) > 0.0

    # Gmsh v4.1 ASCII single tetrahedron
    msh4 = tmp_path / "tet_v4.msh"
    msh4.write_text(
        """$MeshFormat
4.1 0 8
$EndMeshFormat
$PhysicalNames
1
3 7 "PipeWall"
$EndPhysicalNames
$Entities
0 0 0 1
1 0 0 0 1 1 1 1 7
$EndEntities
$Nodes
1 4 1 4
3 1 0 4
1
2
3
4
0 0 0
1 0 0
0 1 0
0 0 1
$EndNodes
$Elements
1 1 1 1
3 1 4 1
1 1 2 3 4
$EndElements
""",
        encoding="utf-8",
    )
    ds4 = load_fem_dataset(msh4)
    assert ds4.timesteps[0].num_volume_cells == 1
    assert np.allclose(ds4.timesteps[0].fields["Gmsh_PhysicalID"].data, 7.0)
    assert any(g["name"] == "PipeWall" for g in ds4.groups)

    # D1 regression: binary Gmsh v4.1 $Entities must preserve physical groups without crashing
    gmsh = pytest.importorskip("gmsh")
    msh4_bin = tmp_path / "box_v4_bin.msh"
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        gmsh.model.add("binv4")
        box_tag = gmsh.model.occ.addBox(0, 0, 0, 1, 1, 1)
        gmsh.model.occ.synchronize()
        gmsh.model.addPhysicalGroup(3, [box_tag], 10, "VOL_TEN")
        gmsh.model.addPhysicalGroup(2, [1], 2, "FACE_TWO")
        gmsh.option.setNumber("Mesh.MeshSizeMax", 0.6)
        gmsh.model.mesh.generate(3)
        gmsh.option.setNumber("Mesh.MshFileVersion", 4.1)
        gmsh.option.setNumber("Mesh.Binary", 1)
        gmsh.write(str(msh4_bin))
    finally:
        gmsh.finalize()
    ds_bin = load_fem_dataset(msh4_bin)
    assert ds_bin.timesteps[0].num_volume_cells > 0
    gmap = {g["name"]: g.get("count", 0) for g in ds_bin.groups}
    assert gmap.get("VOL_TEN", 0) > 0 and gmap.get("FACE_TWO", 0) > 0


def test_live_gmsh_geo_and_python_script_meshing_and_export(tmp_path: Path) -> None:
    pytest.importorskip("gmsh")

    geo = tmp_path / "box.geo"
    geo.write_text(
        """SetFactory("OpenCASCADE");
Box(1) = {0, 0, 0, 1.0, 0.5, 0.25};
Physical Volume("SteelBlock", 101) = {1};
Physical Surface("LeftFace", 102) = {1};
Mesh.MeshSizeMax = 0.25;
""",
        encoding="utf-8",
    )

    out_med = tmp_path / "box_out.med"
    ds_geo = run_gmsh_workflow(
        geo,
        mesh_dim=3,
        refine_steps=0,
        element_order=1,
        size_factor=1.0,
        export_path=out_med,
    )
    ts = ds_geo.timesteps[0]
    assert ts.num_volume_cells > 10
    assert ts.num_surface_cells > 10
    assert out_med.exists()
    assert any(g["name"] == "SteelBlock" for g in ds_geo.groups)
    assert "Gmsh_SurfacePhysicalID" in ts.fields
    assert np.any(ts.fields["Gmsh_SurfacePhysicalID"].data == 102.0)
    assert ds_geo.metadata["qualityStats"]["invertedCount"] == 0
    assert len(ds_geo.metadata["gmshEntities"]) > 0

    # Test 1D curve meshing mode (mesh_dim=1)
    ds_1d = run_gmsh_workflow(geo, mesh_dim=1, element_order=1, size_factor=1.0)
    assert len(ds_1d.timesteps[0].lines) > 0

    # Test Python gmsh script execution + recombine + refine + VTU export
    py_script = tmp_path / "pipe_gmsh.py"
    py_script.write_text(
        """import gmsh
gmsh.initialize()
gmsh.model.add("cyl")
vol = gmsh.model.occ.addCylinder(0, 0, 0, 1.0, 0, 0, 0.2)
gmsh.model.occ.synchronize()
gmsh.model.addPhysicalGroup(3, [vol], 55, "PipeVolume")
gmsh.option.setNumber("Mesh.MeshSizeMax", 0.2)
gmsh.model.mesh.generate(3)
gmsh.finalize()
""",
        encoding="utf-8",
    )
    out_vtu = tmp_path / "pipe.vtu"
    ds_py = run_gmsh_workflow(py_script, mesh_dim=3, refine_steps=1, export_path=out_vtu)
    assert ds_py.timesteps[0].num_volume_cells > ts.num_volume_cells
    assert out_vtu.exists()
    assert any(g["name"] == "PipeVolume" for g in ds_py.groups)


def test_gmsh_quality_gamma_surface_tag_and_options(tmp_path: Path) -> None:
    pytest.importorskip("gmsh")

    geo = tmp_path / "smooth_box.geo"
    geo.write_text(
        """SetFactory("OpenCASCADE");
Box(1) = {0, 0, 0, 1.0, 0.5, 0.25};
Mesh.MeshSizeMax = 0.3;
""",
        encoding="utf-8",
    )

    ds = run_gmsh_workflow(
        geo,
        mesh_dim=3,
        smooth_steps=3,
        curvature_adapt=True,
        optimize_method="Netgen",
    )
    ts = ds.timesteps[0]
    assert "Quality_Gamma" in ts.fields
    assert "Gmsh_SurfaceTag" in ts.fields
    assert float(ds.metadata["qualityStats"]["gammaMin"]) > 0.0
    assert np.min(ts.fields["Gmsh_SurfaceTag"].data) >= 1.0
    surf_entities = [e for e in ds.metadata["gmshEntities"] if e["dim"] == 2]
    assert len(surf_entities) == 6
    assert all("center" in e and len(e["center"]) == 3 for e in surf_entities)

    # Verify MED >=5 Code_Aster mismatch warning & MSH v2.2 export for PRE_GMSH
    import h5py

    out_med = tmp_path / "check_med.med"
    ds_med = run_gmsh_workflow(geo, mesh_dim=3, export_path=out_med)
    assert out_med.exists()
    with h5py.File(str(out_med), "r") as hf:
        maj = int(hf["INFOS_GENERALES"].attrs.get("MAJ", 0)) if "INFOS_GENERALES" in hf else 0
    if maj >= 5:
        assert any("MED 4.2" in w and "PRE_GMSH" in w for w in ds_med.warnings)

    out_msh2 = tmp_path / "check_v2.msh"
    run_gmsh_workflow(geo, mesh_dim=3, export_path=out_msh2, msh_version_2=True)
    msh_head = out_msh2.read_text(encoding="utf-8", errors="replace").splitlines()[:3]
    assert msh_head[0].strip() == "$MeshFormat"
    assert msh_head[1].startswith("2.2")


def test_gmsh_python_script_clear_size_factor_and_recombine_3d_all_hex() -> None:
    """REX regression (v0.1.7): SizeFactor=0.5 & Recombine Quad/Hex must clear stale script meshes and produce >0 3D hexes without PLC crash."""
    pytest.importorskip("gmsh")
    repo_root = Path(__file__).resolve().parents[2]
    flange_py = repo_root / "examples" / "gmsh_pipe_flange.py"
    assert flange_py.exists()

    ds_default = run_gmsh_workflow(flange_py, mesh_dim=3, size_factor=1.0)
    ds_fine = run_gmsh_workflow(flange_py, mesh_dim=3, size_factor=0.5)
    assert ds_fine.timesteps[0].num_points > ds_default.timesteps[0].num_points * 2
    assert ds_fine.timesteps[0].num_volume_cells > ds_default.timesteps[0].num_volume_cells * 2

    ds_hex = run_gmsh_workflow(flange_py, mesh_dim=3, recombine=True, size_factor=1.0)
    ts_hex = ds_hex.timesteps[0]
    assert ts_hex.num_volume_cells > 0
    assert "VTK_HEXAHEDRON" in ts_hex.cell_types_summary
    assert any("SubdivisionAlgorithm=2" in w for w in ds_hex.warnings)

    # Clicking Recombine Quad/Hex immediately on load (mesh_dim=None) must also produce all-hex volume cells
    ds_hex_auto = run_gmsh_workflow(flange_py, mesh_dim=None, recombine=True)
    assert ds_hex_auto.timesteps[0].num_volume_cells > 0
    assert "VTK_HEXAHEDRON" in ds_hex_auto.timesteps[0].cell_types_summary
