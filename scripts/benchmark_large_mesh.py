"""Comprehensive benchmark suite: all FEM formats, volumetric slicing, live Gmsh, FWBZ compression, and 1M-cell scaling."""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
import time
import zlib
from pathlib import Path

import h5py
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from fem_workbench_core import load_fem_dataset, run_gmsh_workflow  # noqa: E402
from fem_workbench_core.schema import FemDataset, FemField, FemTimeStep, encode_fwb1  # noqa: E402
from fem_workbench_core.surface import (  # noqa: E402
    extract_surface_and_wireframe,
    extract_surface_and_wireframe_flat,
    slice_volumetric_dataset,
)


def build_hex_grid_flat(nx: int, ny: int, nz: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    xs = np.linspace(0.0, 10.0, nx + 1, dtype=np.float32)
    ys = np.linspace(0.0, 2.0, ny + 1, dtype=np.float32)
    zs = np.linspace(0.0, 1.0, nz + 1, dtype=np.float32)
    gx, gy, gz = np.meshgrid(xs, ys, zs, indexing="ij")
    pts = np.column_stack([gx.ravel(), gy.ravel(), gz.ravel()]).astype(np.float32)

    stride_x = (ny + 1) * (nz + 1)
    stride_y = nz + 1
    ix, iy, iz = np.meshgrid(
        np.arange(nx, dtype=np.int64),
        np.arange(ny, dtype=np.int64),
        np.arange(nz, dtype=np.int64),
        indexing="ij",
    )
    n0 = ix * stride_x + iy * stride_y + iz
    conn2d = np.stack(
        [
            n0,
            n0 + stride_x,
            n0 + stride_x + stride_y,
            n0 + stride_y,
            n0 + 1,
            n0 + stride_x + 1,
            n0 + stride_x + stride_y + 1,
            n0 + stride_y + 1,
        ],
        axis=-1,
    ).reshape(-1, 8)
    n_cells = int(conn2d.shape[0])
    conn = conn2d.ravel().astype(np.int64)
    offsets = np.arange(8, (n_cells + 1) * 8, 8, dtype=np.int64)
    types = np.full(n_cells, 12, dtype=np.int32)
    disp = np.column_stack([0.001 * pts[:, 0], 0.005 * (pts[:, 0] ** 2), np.zeros(len(pts), dtype=np.float32)])
    return pts, conn, offsets, types, disp.astype(np.float32)


def run_hex_benchmark(nx: int, ny: int, nz: int, include_slice: bool = False) -> dict[str, object]:
    t0 = time.perf_counter()
    pts, conn, offsets, types, disp = build_hex_grid_flat(nx, ny, nz)
    t_gen = time.perf_counter() - t0

    t1 = time.perf_counter()
    polys, lines, _s2c, summary, num_vol, num_surf = extract_surface_and_wireframe_flat(conn, offsets, types)
    t_skin = time.perf_counter() - t1

    ds = FemDataset(
        source_path=f"synthetic_{num_vol}_hex.vtu",
        format_name="vtu",
        solver_hint="vtk",
        timesteps=[
            FemTimeStep(
                step_index=0,
                time_value=0.0,
                label="Benchmark",
                points=pts,
                polys=polys,
                lines=lines,
                num_volume_cells=num_vol,
                num_surface_cells=num_surf,
                cell_types_summary=summary,
                volume_points=pts if include_slice else None,
                volume_connectivity=conn if include_slice else None,
                volume_cell_types=types if include_slice else None,
                volume_offsets=offsets if include_slice else None,
                fields={"DEPL": FemField("DEPL", "point", disp, ["DX", "DY", "DZ"], "m", "raw")},
            )
        ],
    )

    t2 = time.perf_counter()
    raw_bytes = encode_fwb1(ds, compress=False)
    t_enc = time.perf_counter() - t2

    t3 = time.perf_counter()
    comp_bytes = encode_fwb1(ds, compress=True)
    t_comp = time.perf_counter() - t3

    raw_back = zlib.decompress(comp_bytes[8:])
    assert raw_back[:4] == b"FWB1" and len(raw_back) == len(raw_bytes)
    hdr_len = int.from_bytes(raw_bytes[4:8], "little")
    hdr = json.loads(raw_bytes[8 : 8 + hdr_len].decode("utf-8").strip())
    wire_pts = int(hdr["timesteps"][0]["numPoints"])

    out: dict[str, object] = {
        "grid": f"{nx}x{ny}x{nz}",
        "numPoints": int(len(pts)),
        "compactedPoints": wire_pts,
        "numVolumeCells": int(num_vol),
        "numSurfaceCells": int(num_surf),
        "gridGenSec": round(t_gen, 4),
        "skinExtractSec": round(t_skin, 4),
        "encodeFwb1Sec": round(t_enc, 4),
        "rawMB": round(len(raw_bytes) / (1024 * 1024), 3),
        "encodeFwbzSec": round(t_comp, 4),
        "compressedMB": round(len(comp_bytes) / (1024 * 1024), 3),
        "compressionRatio": round(len(raw_bytes) / max(1, len(comp_bytes)), 2),
    }

    if include_slice:
        ts_s0 = time.perf_counter()
        sliced = slice_volumetric_dataset(ds, origin=(5.0, 1.0, 0.5), normal=(1.0, 0.0, 0.0))
        out["volumetricSliceSec"] = round(time.perf_counter() - ts_s0, 4)
        out["volumetricSlicePolys"] = int(sliced.timesteps[0].num_surface_cells)

    return out


def _create_bench_rmed(path: Path, n_cells: int = 8000) -> None:
    pts = np.random.default_rng(42).uniform(0, 1, (n_cells + 3, 3))
    conn = np.column_stack([np.arange(1, n_cells + 1), np.arange(2, n_cells + 2), np.arange(3, n_cells + 3), np.arange(4, n_cells + 4)])
    with h5py.File(str(path), "w") as f:
        mesh = f.create_group("ENS_MAA").create_group("MESH")
        mesh.attrs["ESP"] = 3
        noe = mesh.create_group("NOE")
        noe.create_dataset("COO", data=pts.T.reshape(-1)).attrs["NBR"] = len(pts)
        te4 = mesh.create_group("MAI").create_group("TE4")
        te4.create_dataset("NOD", data=conn.T.reshape(-1)).attrs["NBR"] = n_cells
        cha = f.create_group("CHA")
        depl = cha.create_group("RESU____DEPL")
        depl.attrs["NCO"] = 3
        depl.attrs["NOM"] = b"DX              DY              DZ              "
        s0 = depl.create_group("0000000000000000000100000000000000000001")
        s0.attrs["NDT"] = 1
        s0.attrs["PDT"] = 1.0
        s0.create_group("NOE").create_dataset("CO", data=np.ones(len(pts) * 3, dtype=np.float32)).parent.attrs["NBR"] = len(pts)


def run_all_format_benchmarks(include_1m: bool) -> dict[str, object]:
    repo_root = Path(__file__).resolve().parents[1]
    examples = repo_root / "examples"
    results: dict[str, object] = {"formats": {}, "scaling": []}

    for label, fpath in [
        ("vtu_cantilever", examples / "cantilever_beam.vtu"),
        ("vtp_vessel", examples / "pressure_vessel.vtp"),
        ("vtk_modal", examples / "modal_plate.vtk"),
        ("inp_abaqus", examples / "abaqus_bracket.inp"),
        ("cdb_ansys", examples / "ansys_beam.cdb"),
    ]:
        t0 = time.perf_counter()
        ds = load_fem_dataset(fpath)
        dt = time.perf_counter() - t0
        ts0 = ds.timesteps[0]
        results["formats"][label] = {
            "loadSec": round(dt, 4),
            "points": ts0.num_points,
            "volumeCells": ts0.num_volume_cells,
            "surfaceCells": ts0.num_surface_cells,
        }

    # Volumetric Marching-Tetrahedra Slice benchmark on beam
    ds_beam = load_fem_dataset(examples / "cantilever_beam.vtu")
    t0 = time.perf_counter()
    sliced = slice_volumetric_dataset(ds_beam, origin=(0.5, 0.05, 0.05), normal=(1.0, 0.0, 0.0))
    results["formats"]["volumetric_slice_beam"] = {
        "sliceSec": round(time.perf_counter() - t0, 4),
        "slicePolys": sliced.timesteps[0].num_surface_cells,
    }

    # Live Gmsh 3D meshing benchmark (standard & dense sizeFactor=0.25)
    t0 = time.perf_counter()
    ds_gmsh = run_gmsh_workflow(examples / "gmsh_pipe_flange.py", mesh_dim=3, size_factor=0.35)
    results["formats"]["live_gmsh_dense"] = {
        "meshSec": round(time.perf_counter() - t0, 4),
        "points": ds_gmsh.timesteps[0].num_points,
        "volumeCells": ds_gmsh.timesteps[0].num_volume_cells,
        "surfaceCells": ds_gmsh.timesteps[0].num_surface_cells,
    }

    # Synthetic 8,000-cell MED/RMED benchmark + volumetric slice
    with tempfile.TemporaryDirectory() as td:
        rmed_p = Path(td) / "bench_8k.rmed"
        _create_bench_rmed(rmed_p, 8000)
        t0 = time.perf_counter()
        ds_rmed = load_fem_dataset(rmed_p)
        t_rmed = time.perf_counter() - t0
        results["formats"]["rmed_8k_tets"] = {
            "loadSec": round(t_rmed, 4),
            "points": ds_rmed.timesteps[0].num_points,
            "volumeCells": ds_rmed.timesteps[0].num_volume_cells,
        }

    # Grid scaling benchmarks: 100k, 500k, and optionally 1,000,000 hexes
    grid_list = [(50, 50, 40), (100, 100, 50)]
    if include_1m:
        grid_list.append((100, 100, 100))
    for nx, ny, nz in grid_list:
        results["scaling"].append(run_hex_benchmark(nx, ny, nz, include_slice=True))

    return results


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--smoke", action="store_true", help="Fast CI smoke size (12x12x12 = 1,728 hexes)")
    ap.add_argument("--all", action="store_true", help="Run comprehensive multi-format + slice + Gmsh + 1M hex suite")
    ap.add_argument("--dims", nargs=3, type=int, default=[40, 25, 25], help="Hex grid nx ny nz")
    args = ap.parse_args()
    if args.all:
        print(json.dumps(run_all_format_benchmarks(include_1m=True), indent=2))
        return 0
    nx, ny, nz = (12, 12, 12) if args.smoke else tuple(args.dims)
    print(json.dumps(run_hex_benchmark(nx, ny, nz), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
