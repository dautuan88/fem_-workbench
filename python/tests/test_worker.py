"""Unit tests for the persistent NDJSON worker daemon and LRU dataset cache."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from fem_workbench_core import worker


def test_worker_lru_slice_load_and_stdin_eof(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[2]
    beam_vtu = repo_root / "examples" / "cantilever_beam.vtu"
    assert beam_vtu.exists()

    out_load = tmp_path / "load.fwb"
    out_slice1 = tmp_path / "slice1.fwb"
    out_slice2 = tmp_path / "slice2.fwb"

    reqs = [
        {"id": "1", "cmd": "load", "inputPath": str(beam_vtu), "outPath": str(out_load)},
        {
            "id": "2",
            "cmd": "slice",
            "inputPath": str(beam_vtu),
            "outPath": str(out_slice1),
            "origin": [0.4, 0.05, 0.05],
            "normal": [1.0, 0.0, 0.0],
        },
        {
            "id": "3",
            "cmd": "slice",
            "inputPath": str(beam_vtu),
            "outPath": str(out_slice2),
            "origin": [0.7, 0.05, 0.05],
            "normal": [1.0, 0.0, 0.0],
        },
        {"id": "4", "cmd": "ping"},
    ]
    proc = subprocess.run(
        [sys.executable, "-m", "fem_workbench_core.worker"],
        input="\n".join(json.dumps(r) for r in reqs) + "\n",
        capture_output=True,
        text=True,
        check=True,
    )

    lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
    assert [l["id"] for l in lines] == ["1", "2", "3", "4"]
    assert all(l["ok"] is True for l in lines)
    assert out_load.exists() and out_slice1.exists() and out_slice2.exists()
    # Both load (include_volume=False) and slice (include_volume=True) populated cache cleanly
    assert lines[-1]["cached"] == 2

    # In-process LRU eviction cap (max 2)
    worker._DATASET_CACHE.clear()
    worker.handle_request({"id": "p", "cmd": "ping"})
    res_bad = worker.handle_request({"id": "x", "cmd": "unknown_op"})
    assert res_bad["ok"] is False


def test_worker_fd1_c_stdout_isolation_with_gmsh(tmp_path: Path) -> None:
    """C/OS fd-1 output (libgmsh Info/\r progress and os.write(1)) must never corrupt NDJSON stdout frames."""
    repo_root = Path(__file__).resolve().parents[2]
    flange_py = repo_root / "examples" / "gmsh_pipe_flange.py"
    noisy_fail_py = tmp_path / "noisy_c_stdout_fail.py"
    noisy_fail_py.write_text(
        "import os, gmsh\nos.write(1, b'Info    : [ 50%] C-fd1 partial without newline\\r')\nraise RuntimeError('boom after partial C stdout')\n",
        encoding="utf-8",
    )

    out_gmsh = tmp_path / "flange.fwb"
    out_fail = tmp_path / "fail.fwb"
    reqs = [
        {"id": "g1", "cmd": "gmsh", "inputPath": str(flange_py), "outPath": str(out_gmsh), "dim": 3},
        {"id": "bad", "cmd": "gmsh", "inputPath": str(noisy_fail_py), "outPath": str(out_fail), "dim": 3},
        {"id": "p2", "cmd": "ping"},
    ]
    proc = subprocess.run(
        [sys.executable, "-m", "fem_workbench_core.worker"],
        input="\n".join(json.dumps(r) for r in reqs) + "\n",
        capture_output=True,
        text=True,
        check=True,
    )

    raw_lines = [line for line in proc.stdout.splitlines() if line.strip()]
    parsed = [json.loads(line) for line in raw_lines]
    assert [r["id"] for r in parsed] == ["g1", "bad", "p2"]
    assert parsed[0]["ok"] is True
    assert parsed[1]["ok"] is False and "boom after partial C stdout" in parsed[1]["error"]
    assert parsed[2]["ok"] is True
    assert out_gmsh.exists()
    assert "C-fd1 partial without newline" in proc.stderr
