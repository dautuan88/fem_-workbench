"""CLI entrypoint for fem-workbench-core (used by VS Code Extension Host and standalone scripts)."""

from __future__ import annotations

import argparse
import importlib.metadata
import importlib.util
import json
import shutil
import sys
from pathlib import Path
from typing import Any

from .aster_catalog import extract_code_aster_catalog
from .converters import convert_to_vtu, export_fwb_payload, inspect_fem_file, load_fem_dataset
from .gmsh_runner import run_gmsh_workflow
from .surface import slice_volumetric_dataset

_DIST_ALIASES: dict[str, tuple[str, ...]] = {
    "dolfinx": ("fenics-dolfinx", "dolfinx"),
    "petsc4py": ("petsc4py",),
    "mpi4py": ("mpi4py",),
    "gmsh": ("gmsh",),
    "adios2": ("adios2",),
}


def probe_environment() -> dict[str, Any]:
    """Inspect current Python environment cleanly via importlib.metadata (avoids slow VTK/MPI init)."""
    packages = {}
    for pkg in ("numpy", "h5py", "scipy", "gmsh", "meshio", "pyvista", "vtk", "dolfinx", "mpi4py", "petsc4py", "adios2"):
        spec = importlib.util.find_spec(pkg)
        version = None
        if spec is not None:
            for dist_name in _DIST_ALIASES.get(pkg, (pkg,)):
                try:
                    version = importlib.metadata.version(dist_name)
                    break
                except importlib.metadata.PackageNotFoundError:
                    continue
            if version is None:
                version = "installed"
        packages[pkg] = {"installed": spec is not None, "version": version}

    py_bin_dir = Path(sys.executable).parent
    executables = {}
    for cmd in ("mpirun", "mpiexec", "run_aster", "as_run", "cave", "docker", "gmsh", "paraview", "abaqus"):
        found = shutil.which(cmd)
        if not found:
            candidates = [f"{cmd}.exe", f"{cmd}.bat", f"{cmd}.cmd"] if sys.platform == "win32" else [cmd]
            for cand_name in candidates:
                sibling = py_bin_dir / cand_name
                if sibling.exists() and sibling.is_file():
                    found = str(sibling)
                    break
        executables[cmd] = found
    return {
        "pythonExecutable": sys.executable,
        "pythonVersion": sys.version.split()[0],
        "packages": packages,
        "executables": executables,
        "fenicsxReady": bool(packages["dolfinx"]["installed"]),
        "mpiReady": bool(packages["mpi4py"]["installed"] and (executables["mpirun"] or executables["mpiexec"])),
        "gmshReady": bool(packages["gmsh"]["installed"] or executables["gmsh"]),
        "codeAsterReady": bool(executables["run_aster"] or executables["as_run"] or executables["cave"]),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="fem-workbench-core")
    sub = parser.add_subparsers(dest="command", required=True)

    p_inspect = sub.add_parser("inspect", help="Inspect FEM file metadata as JSON")
    p_inspect.add_argument("input_path")

    p_load = sub.add_parser("load", help="Serialize FEM file into compact FWB1 binary payload")
    p_load.add_argument("input_path")
    p_load.add_argument("--out", required=True, help="Output .fwb payload path")
    p_load.add_argument("--skin-only", action="store_true", help="Drop volumetric cache for faster large-mesh preview")
    p_load.add_argument("--compress", choices=["never", "auto", "always"], default="never", help="Wire payload compression mode")

    p_slice = sub.add_parser("slice", help="Slice a volumetric FEM dataset with a plane and output FWB1")
    p_slice.add_argument("input_path")
    p_slice.add_argument("--out", required=True, help="Output .fwb payload path")
    p_slice.add_argument("--origin", nargs=3, type=float, required=True)
    p_slice.add_argument("--normal", nargs=3, type=float, required=True)
    p_slice.add_argument("--timestep", type=int, default=0)

    p_conv = sub.add_parser("convert", help="Convert FEM file (MED/RMED/XDMF/NPZ/MSH/INP/CDB) to .vtu")
    p_conv.add_argument("input_path")
    p_conv.add_argument("output_path")
    p_conv.add_argument("--timestep", type=int, default=0)

    p_gmsh = sub.add_parser("gmsh", help="Run Gmsh .geo or Python gmsh script with meshing controls")
    p_gmsh.add_argument("input_path")
    p_gmsh.add_argument("--out", required=True, help="Output .fwb payload path")
    p_gmsh.add_argument("--dim", type=int, default=None)
    p_gmsh.add_argument("--refine", type=int, default=0)
    p_gmsh.add_argument("--recombine", action="store_true")
    p_gmsh.add_argument("--order", type=int, default=1)
    p_gmsh.add_argument("--size-factor", type=float, default=None)
    p_gmsh.add_argument("--algo2d", type=int, default=None)
    p_gmsh.add_argument("--algo3d", type=int, default=None)
    p_gmsh.add_argument("--smooth", type=int, default=0)
    p_gmsh.add_argument("--curvature", action="store_true")
    p_gmsh.add_argument("--optimize", default=None)
    p_gmsh.add_argument("--compress", choices=["never", "auto", "always"], default="never", help="Wire payload compression mode")
    p_gmsh.add_argument("--export", default=None)
    p_gmsh.add_argument("--msh-v2", action="store_true", help="Write legacy MSH v2.2 when exporting .msh (for Code_Aster PRE_GMSH)")

    sub.add_parser("probe-env", help="Probe Python/FEniCSx/Gmsh/MPI/Code_Aster capabilities")

    p_cat = sub.add_parser("aster-catalog", help="Extract dynamic Code_Aster catalog schema if installed")
    p_cat.add_argument("--out", default=None, help="Optional JSON output path")

    args = parser.parse_args(argv)
    try:
        if args.command == "inspect":
            result = inspect_fem_file(args.input_path)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        if args.command == "load":
            ds = load_fem_dataset(args.input_path)
            if getattr(args, "skin_only", False):
                for ts in ds.timesteps:
                    ts.volume_points = None
                    ts.volume_connectivity = None
                    ts.volume_cell_types = None
                    ts.volume_offsets = None
                    ts.raw_volume_cell_fields = {}
                ds.warnings.append("Fast Skin Only mode enabled: volumetric slice cache skipped.")
            out_path = export_fwb_payload(ds, args.out, compress=args.compress)
            print(json.dumps({"ok": True, "payloadPath": str(out_path), "summary": ds.summary()}, ensure_ascii=False))
            return 0
        if args.command == "slice":
            ds = load_fem_dataset(args.input_path)
            sliced = slice_volumetric_dataset(
                ds,
                origin=(args.origin[0], args.origin[1], args.origin[2]),
                normal=(args.normal[0], args.normal[1], args.normal[2]),
                timestep_index=args.timestep,
            )
            out_path = export_fwb_payload(sliced, args.out)
            print(json.dumps({"ok": True, "payloadPath": str(out_path), "summary": sliced.summary()}, ensure_ascii=False))
            return 0
        if args.command == "convert":
            result = convert_to_vtu(args.input_path, args.output_path, timestep_index=args.timestep)
            print(json.dumps(result, ensure_ascii=False))
            return 0
        if args.command == "gmsh":
            ds = run_gmsh_workflow(
                args.input_path,
                mesh_dim=args.dim,
                refine_steps=args.refine,
                recombine=args.recombine,
                element_order=args.order,
                size_factor=args.size_factor,
                algo_2d=args.algo2d,
                algo_3d=args.algo3d,
                smooth_steps=args.smooth,
                curvature_adapt=args.curvature,
                optimize_method=args.optimize,
                export_path=args.export,
                msh_version_2=args.msh_v2,
            )
            out_path = export_fwb_payload(ds, args.out, compress=args.compress)
            print(json.dumps({"ok": True, "payloadPath": str(out_path), "summary": ds.summary()}, ensure_ascii=False))
            return 0
        if args.command == "probe-env":
            print(json.dumps(probe_environment(), ensure_ascii=False))
            return 0
        if args.command == "aster-catalog":
            res = extract_code_aster_catalog()
            text = json.dumps(res, ensure_ascii=False, indent=2)
            if args.out:
                out_p = Path(args.out)
                out_p.parent.mkdir(parents=True, exist_ok=True)
                out_p.write_text(text, encoding="utf-8")
            print(text)
            return 0
        return 2
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
