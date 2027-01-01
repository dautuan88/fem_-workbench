"""Persistent NDJSON background worker keeping volumetric datasets warm in an LRU cache."""

from __future__ import annotations

import contextlib
import json
import os
import sys
from collections import OrderedDict
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np

from .converters import export_fwb_payload, load_fem_dataset
from .gmsh_runner import run_gmsh_workflow
from .schema import FemDataset, FemTimeStep
from .surface import slice_volumetric_dataset

MAX_CACHED_DATASETS = 2
_DATASET_CACHE: OrderedDict[tuple[str, int, int, bool, bool], FemDataset] = OrderedDict()


def _load_cached(file_path: str, include_volume: bool, subdivide_quadratic: bool = False) -> FemDataset:
    p = Path(file_path).resolve()
    st = p.stat()
    key = (str(p), int(st.st_mtime_ns), int(st.st_size), include_volume, subdivide_quadratic)
    cached = _DATASET_CACHE.get(key)
    if cached is not None:
        _DATASET_CACHE.move_to_end(key)
        return cached

    # Reuse matching cached volumetric dataset if load(include_volume=False) arrives after slice
    if not include_volume:
        vol_key = (str(p), int(st.st_mtime_ns), int(st.st_size), True, subdivide_quadratic)
        if vol_key in _DATASET_CACHE:
            _DATASET_CACHE.move_to_end(vol_key)
            return _DATASET_CACHE[vol_key]

    prev_env = os.environ.get("FEM_SUBDIVIDE_QUADRATIC")
    os.environ["FEM_SUBDIVIDE_QUADRATIC"] = "1" if subdivide_quadratic else "0"
    try:
        ds = load_fem_dataset(p, include_volume=include_volume)
    finally:
        if prev_env is None:
            os.environ.pop("FEM_SUBDIVIDE_QUADRATIC", None)
        else:
            os.environ["FEM_SUBDIVIDE_QUADRATIC"] = prev_env
    _DATASET_CACHE[key] = ds
    while len(_DATASET_CACHE) > MAX_CACHED_DATASETS:
        _DATASET_CACHE.popitem(last=False)
    return ds


def handle_request(req: dict[str, Any]) -> dict[str, Any]:
    req_id = req.get("id", "")
    cmd = req.get("cmd", "")
    subdiv = bool(
        req["subdivideQuadratic"]
        if "subdivideQuadratic" in req
        else (os.environ.get("FEM_SUBDIVIDE_QUADRATIC", "").strip() == "1")
    )
    if cmd == "ping":
        return {"id": req_id, "ok": True, "pid": os.getpid(), "cached": len(_DATASET_CACHE)}

    if cmd == "load":
        ds = _load_cached(str(req["inputPath"]), include_volume=False, subdivide_quadratic=subdiv)
        lazy_steps = bool(req.get("lazySteps", False))
        export_ds = ds
        deferred_count = 0
        if lazy_steps and len(ds.timesteps) > 2:
            empty_pts = np.empty((0, 3), dtype=np.float32)
            empty_idx = np.empty(0, dtype=np.uint32)
            first = ds.timesteps[0]
            stub_steps = [first]
            for ts in ds.timesteps[1:]:
                stub_steps.append(
                    FemTimeStep(
                        step_index=ts.step_index,
                        time_value=ts.time_value,
                        label=ts.label,
                        points=empty_pts,
                        polys=empty_idx,
                        lines=empty_idx,
                        num_volume_cells=ts.num_volume_cells,
                        num_surface_cells=ts.num_surface_cells,
                        cell_types_summary=dict(ts.cell_types_summary),
                        fields={},
                        metadata={"deferred": True},
                    )
                )
            export_ds = replace(ds, timesteps=stub_steps)
            deferred_count = len(ds.timesteps)
        out_path = export_fwb_payload(export_ds, str(req["outPath"]), compress=str(req.get("compress", "never")))
        return {
            "id": req_id,
            "ok": True,
            "payloadPath": str(out_path),
            "warnings": ds.warnings,
            "deferredSteps": deferred_count,
        }

    if cmd == "load_step":
        ds = _load_cached(str(req["inputPath"]), include_volume=False, subdivide_quadratic=subdiv)
        step_idx = int(req.get("stepIndex", 0))
        if step_idx < 0 or step_idx >= len(ds.timesteps):
            return {"id": req_id, "ok": False, "error": f"Timestep index {step_idx} out of range (0..{len(ds.timesteps) - 1})"}
        single_ds = replace(ds, timesteps=[ds.timesteps[step_idx]])
        out_path = export_fwb_payload(single_ds, str(req["outPath"]), compress=str(req.get("compress", "never")))
        return {"id": req_id, "ok": True, "payloadPath": str(out_path), "warnings": ds.warnings}

    if cmd == "slice":
        ds = _load_cached(str(req["inputPath"]), include_volume=True, subdivide_quadratic=subdiv)
        origin = tuple(float(v) for v in req["origin"])
        normal = tuple(float(v) for v in req["normal"])
        sliced = slice_volumetric_dataset(
            ds,
            origin=(origin[0], origin[1], origin[2]),
            normal=(normal[0], normal[1], normal[2]),
            timestep_index=int(req.get("timestep", 0)),
        )
        out_path = export_fwb_payload(sliced, str(req["outPath"]))
        return {"id": req_id, "ok": True, "payloadPath": str(out_path), "warnings": sliced.warnings}

    if cmd == "gmsh":
        with contextlib.redirect_stdout(sys.stderr):
            ds = run_gmsh_workflow(
                str(req["inputPath"]),
                mesh_dim=req.get("dim"),
                refine_steps=int(req.get("refine", 0)),
                recombine=bool(req.get("recombine", False)),
                element_order=int(req.get("order", 1)),
                size_factor=req.get("sizeFactor"),
                algo_2d=req.get("algo2d"),
                algo_3d=req.get("algo3d"),
                smooth_steps=int(req.get("smooth", 0)),
                curvature_adapt=bool(req.get("curvature", False)),
                optimize_method=req.get("optimize"),
                export_path=req.get("export"),
                msh_version_2=bool(req.get("mshV2", False)),
                include_volume=False,
            )
        out_path = export_fwb_payload(ds, str(req["outPath"]), compress=str(req.get("compress", "never")))
        return {"id": req_id, "ok": True, "payloadPath": str(out_path), "warnings": ds.warnings}

    return {"id": req_id, "ok": False, "error": f"Unknown worker command: '{cmd}'"}


def main() -> int:
    # Reserve OS fd 1 exclusively for NDJSON responses; redirect both OS fd 1 (C/libgmsh/OpenCASCADE/MPI) and Python sys.stdout to stderr.
    proto_fd = os.dup(1)
    try:
        os.set_inheritable(proto_fd, False)
    except OSError:
        pass
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    proto_out = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)
    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id: Any = ""
            try:
                req = json.loads(line)
                req_id = req.get("id", "")
                with contextlib.redirect_stdout(sys.stderr):
                    resp = handle_request(req)
            except Exception as exc:
                resp = {"id": req_id, "ok": False, "error": str(exc)}
            proto_out.write(json.dumps(resp, ensure_ascii=False) + "\n")
            proto_out.flush()
    finally:
        try:
            proto_out.close()
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
