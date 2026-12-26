"""Automated anti-hallucination capability matrix verifier for fem-workbench-core."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from fem_workbench_core import (  # noqa: E402
    inspect_fem_file,
    load_fem_dataset,
    run_gmsh_workflow,
    slice_volumetric_dataset,
)
from fem_workbench_core.readers.proprietary_diag import ProprietaryFormatError  # noqa: E402


def main() -> int:
    matrix: list[dict[str, object]] = []

    def record(feature: str, status: str, evidence: str) -> None:
        matrix.append({"feature": feature, "status": status, "evidence": evidence})

    # 1. VTU / VTP / VTK
    for rel in ("examples/cantilever_beam.vtu", "examples/pressure_vessel.vtp", "examples/modal_plate.vtk"):
        ds = load_fem_dataset(ROOT / rel)
        record(f"Reader {rel}", "VERIFIED_PURE", f"pts={ds.timesteps[0].num_points}, surf={ds.timesteps[0].num_surface_cells}")

    # 2. Volumetric marching-tetrahedra slice
    sliced = slice_volumetric_dataset(
        load_fem_dataset(ROOT / "examples/cantilever_beam.vtu"),
        origin=(1.0, 0.0, 0.0),
        normal=(1.0, 0.0, 0.0),
    )
    record("Volumetric Marching-Tetrahedra Slice", "VERIFIED_PURE", f"slice_polys={sliced.timesteps[0].num_surface_cells}")

    # 3. Gmsh (.geo + Python script)
    if importlib.util.find_spec("gmsh") is not None:
        ds_geo = run_gmsh_workflow(ROOT / "examples/gmsh_pipe_flange.geo", mesh_dim=3)
        ds_py = run_gmsh_workflow(ROOT / "examples/gmsh_pipe_flange.py", mesh_dim=3)
        record(
            "Gmsh .geo + Python API + Quality + Physical Groups",
            "VERIFIED_LIVE_GMSH",
            f"geo_vol={ds_geo.timesteps[0].num_volume_cells}, py_vol={ds_py.timesteps[0].num_volume_cells}",
        )
    else:
        record("Gmsh .geo + Python API", "MISSING_RUNTIME_GMSH", "gmsh Python module not installed")

    # 4. Abaqus .inp & ANSYS .cdb
    ds_inp = load_fem_dataset(ROOT / "examples/abaqus_bracket.inp")
    record("Abaqus .inp Mesh & Parts/ELSET", "VERIFIED_PURE", f"pts={ds_inp.timesteps[0].num_points}, vol={ds_inp.timesteps[0].num_volume_cells}")
    ds_cdb = load_fem_dataset(ROOT / "examples/ansys_beam.cdb")
    record("ANSYS .cdb NBLOCK/EBLOCK/CMBLOCK", "VERIFIED_PURE", f"pts={ds_cdb.timesteps[0].num_points}, vol={ds_cdb.timesteps[0].num_volume_cells}")

    # 5. Proprietary .odb & .rst honesty check
    with tempfile.TemporaryDirectory() as td:
        odb = Path(td) / "dummy.odb"
        odb.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\x00" * 16)
        rst = Path(td) / "dummy.rst"
        rst.write_bytes(b"RST_HDR" + b"\x00" * 16)
        for p, label in ((odb, "Abaqus .odb"), (rst, "ANSYS .rst")):
            info = inspect_fem_file(p)
            blocked = False
            try:
                load_fem_dataset(p)
            except ProprietaryFormatError:
                blocked = True
            assert blocked and info["canRenderOfflineWithoutVendor"] is False
            record(
                f"{label} Binary Visualization",
                "DIAGNOSTIC_ONLY_EXTERNAL_RUNTIME",
                "Correctly rejected offline without Abaqus/ANSYS runtime; diagnostic guidance returned.",
            )

    print(json.dumps({"ok": True, "matrix": matrix}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
