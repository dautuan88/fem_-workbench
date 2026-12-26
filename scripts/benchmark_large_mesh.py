"""Benchmark large-mesh surface extraction, FWB1 encoding, and FWBZ zlib compression."""

from __future__ import annotations

import argparse
import json
import sys
import time
import zlib
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from fem_workbench_core.schema import FemDataset, FemField, FemTimeStep, encode_fwb1  # noqa: E402
from fem_workbench_core.surface import extract_surface_and_wireframe  # noqa: E402


def build_hex_grid(nx: int, ny: int, nz: int) -> tuple[np.ndarray, list[tuple[int, np.ndarray]], np.ndarray]:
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
    n1 = n0 + stride_x
    n2 = n1 + stride_y
    n3 = n0 + stride_y
    n4 = n0 + 1
    n5 = n1 + 1
    n6 = n2 + 1
    n7 = n3 + 1

    conn = np.stack([n0, n1, n2, n3, n4, n5, n6, n7], axis=-1).reshape(-1, 8)
    cells = [(12, row) for row in conn]
    disp = np.column_stack([0.001 * pts[:, 0], 0.005 * (pts[:, 0] ** 2), np.zeros(len(pts), dtype=np.float32)])
    return pts, cells, disp.astype(np.float32)


def run_benchmark(nx: int, ny: int, nz: int) -> dict[str, object]:
    t0 = time.perf_counter()
    pts, cells, disp = build_hex_grid(nx, ny, nz)
    t_gen = time.perf_counter() - t0

    t1 = time.perf_counter()
    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(cells)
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

    # Sanity-check roundtrip integrity
    raw_back = zlib.decompress(comp_bytes[8:])
    assert raw_back[:4] == b"FWB1" and len(raw_back) == len(raw_bytes)

    return {
        "grid": f"{nx}x{ny}x{nz}",
        "numPoints": int(len(pts)),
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


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--smoke", action="store_true", help="Fast CI smoke size (12x12x12 = 1,728 hexes)")
    ap.add_argument("--dims", nargs=3, type=int, default=[40, 25, 25], help="Hex grid nx ny nz (default 25,000 hexes)")
    args = ap.parse_args()
    nx, ny, nz = (12, 12, 12) if args.smoke else tuple(args.dims)
    res = run_benchmark(nx, ny, nz)
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
