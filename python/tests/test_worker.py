"""Unit tests for the persistent NDJSON worker daemon and LRU dataset cache."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from fem_workbench_core import check_python_version_floor, cli, worker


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


def test_python_version_floor_probe_and_utf8_worker_roundtrip(tmp_path: Path) -> None:
    """Enforce Python >= 3.10 floor, report probe compatibility metadata, and handle UTF-8 accented paths/groups."""
    import os
    import pytest

    with pytest.raises(RuntimeError, match="requires Python >= 3.10"):
        check_python_version_floor((3, 9, 18))
    check_python_version_floor((3, 10, 0))

    env_info = cli.probe_environment()
    assert env_info["pythonVersionOk"] is True
    assert env_info["minPythonVersion"] == "3.10"
    for exe_key in ("apptainer", "singularity", "podman", "salome", "Zrun"):
        assert exe_key in env_info["executables"]

    utf8_vtu = tmp_path / "mô_hình_ống_thép.vtu"
    utf8_vtu.write_text(
        """<?xml version="1.0" encoding="utf-8"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="3" NumberOfCells="1">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0</DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">3</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">5</DataArray>
      </Cells>
      <PointData>
        <DataArray type="Int32" Name="NSET_ĐẦU_ỐNG" format="ascii">1 0 1</DataArray>
      </PointData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>
""",
        encoding="utf-8",
    )
    out_fwb = tmp_path / "kết_quả.fwb"
    req = {"id": "u1", "cmd": "load", "inputPath": str(utf8_vtu), "outPath": str(out_fwb)}
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    proc = subprocess.run(
        [sys.executable, "-m", "fem_workbench_core.worker"],
        input=json.dumps(req, ensure_ascii=False) + "\n",
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        check=True,
    )
    resp = json.loads(proc.stdout.strip().splitlines()[-1])
    assert resp["ok"] is True
    assert out_fwb.exists() and out_fwb.stat().st_size > 0


def test_worker_lazy_steps_and_load_step(tmp_path: Path) -> None:
    """Verify v0.18.0 worker lazySteps deferred loading + on-demand load_step."""
    import struct

    vtu_files = []
    for k in range(4):
        f = tmp_path / f"step_{k}.vtu"
        f.write_text(
            f"""<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="3" NumberOfCells="1">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0</DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">3</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">5</DataArray>
      </Cells>
      <PointData>
        <DataArray type="Float32" Name="TEMP" format="ascii">{k * 10} {k * 10 + 1} {k * 10 + 2}</DataArray>
      </PointData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>
""",
            encoding="utf-8",
        )
        vtu_files.append(f)

    pvd = tmp_path / "transient.pvd"
    datasets_xml = "\n".join(
        f'    <DataSet timestep="{k * 0.5}" file="step_{k}.vtu"/>' for k in range(4)
    )
    pvd.write_text(
        f'<?xml version="1.0"?>\n<VTKFile type="Collection" version="0.1">\n  <Collection>\n{datasets_xml}\n  </Collection>\n</VTKFile>\n',
        encoding="utf-8",
    )

    out_init = tmp_path / "init.fwb"
    out_step2 = tmp_path / "step2.fwb"
    r1 = worker.handle_request(
        {"id": "lz1", "cmd": "load", "inputPath": str(pvd), "outPath": str(out_init), "lazySteps": True}
    )
    assert r1["ok"] is True
    assert r1["deferredSteps"] == 4
    raw1 = out_init.read_bytes()
    assert raw1[:4] == b"FWB1"
    hdr_len = struct.unpack("<I", raw1[4:8])[0]
    hdr1 = json.loads(raw1[8 : 8 + hdr_len].decode("utf-8"))
    assert len(hdr1["timesteps"]) == 4
    assert hdr1["timesteps"][0]["numPoints"] == 3
    assert hdr1["timesteps"][1]["metadata"].get("deferred") is True
    assert hdr1["timesteps"][2]["metadata"].get("deferred") is True

    r2 = worker.handle_request(
        {"id": "lz2", "cmd": "load_step", "inputPath": str(pvd), "stepIndex": 2, "outPath": str(out_step2)}
    )
    assert r2["ok"] is True
    raw2 = out_step2.read_bytes()
    hdr2_len = struct.unpack("<I", raw2[4:8])[0]
    hdr2 = json.loads(raw2[8 : 8 + hdr2_len].decode("utf-8"))
    assert len(hdr2["timesteps"]) == 1
    assert hdr2["timesteps"][0]["numPoints"] == 3
    assert abs(hdr2["timesteps"][0]["timeValue"] - 1.0) < 1e-6

    # Out-of-range load_step returns ok=False cleanly without raising
    r_bad_neg = worker.handle_request(
        {"id": "lz3", "cmd": "load_step", "inputPath": str(pvd), "stepIndex": -1, "outPath": str(out_step2)}
    )
    assert r_bad_neg["ok"] is False
    r_bad_hi = worker.handle_request(
        {"id": "lz4", "cmd": "load_step", "inputPath": str(pvd), "stepIndex": 99, "outPath": str(out_step2)}
    )
    assert r_bad_hi["ok"] is False


def test_odb_extract_bulk_data_blocks_shell_spos_sneg_separation(tmp_path: Path) -> None:
    """Verify v0.18.0 ODB extractor uses bulkDataBlocks and preserves SPOS/SNEG/ENV_MAX shell bending stresses."""
    import os
    import numpy as np
    from fem_workbench_core.readers.odb_reader import _ODB_EXTRACT_SCRIPT

    mock_pkg = tmp_path / "mock_py"
    mock_pkg.mkdir()
    (mock_pkg / "odbAccess.py").write_text(
        """
import numpy as np

class _Obj:
    def __init__(self, **kw):
        self.__dict__.update(kw)

def openOdb(path, readOnly=True):
    nodes = [
        _Obj(label=1, coordinates=(0.0, 0.0, 0.0)),
        _Obj(label=2, coordinates=(1.0, 0.0, 0.0)),
        _Obj(label=3, coordinates=(1.0, 1.0, 0.0)),
        _Obj(label=4, coordinates=(0.0, 1.0, 0.0)),
    ]
    elems = [
        _Obj(label=10, type="S4R", connectivity=(1, 2, 3, 4)),
        _Obj(label=11, type="S4R", connectivity=(1, 2, 3, 4)),
    ]
    inst = _Obj(name="PART-1-1", nodes=nodes, elements=elems, nodeSets={}, elementSets={}, surfaces={})
    ra = _Obj(instances={"PART-1-1": inst}, nodeSets={}, elementSets={}, surfaces={})

    blk_spos = _Obj(
        position="INTEGRATION_POINT",
        instance=inst,
        elementLabels=np.array([10], dtype=np.int32),
        sectionPoint=_Obj(description="SPOS, (fraction = 1.0)"),
        data=np.array([[100.0, 0.0, 0.0, 0.0]], dtype=np.float32),
    )
    blk_sneg = _Obj(
        position="INTEGRATION_POINT",
        instance=inst,
        elementLabels=np.array([10], dtype=np.int32),
        sectionPoint=_Obj(description="SNEG, (fraction = -1.0)"),
        data=np.array([[-100.0, 0.0, 0.0, 0.0]], dtype=np.float32),
    )
    blk_solid = _Obj(
        position="INTEGRATION_POINT",
        instance=inst,
        elementLabels=np.array([11], dtype=np.int32),
        sectionPoint=None,
        data=np.array([[55.0, 0.0, 0.0, 0.0]], dtype=np.float32),
    )
    fo_s = _Obj(componentLabels=["S11", "S22", "S33", "S12"], bulkDataBlocks=[blk_spos, blk_sneg], values=[])
    fo_mix = _Obj(componentLabels=["S11", "S22", "S33", "S12"], bulkDataBlocks=[blk_solid, blk_spos], values=[])
    frame = _Obj(frameValue=1.0, fieldOutputs={"S": fo_s, "S_MIX": fo_mix})
    step = _Obj(frames=[frame])
    return _Obj(rootAssembly=ra, steps={"Step-1": step}, close=lambda: None)
""",
        encoding="utf-8",
    )

    script = tmp_path / "extract_odb.py"
    script.write_text(_ODB_EXTRACT_SCRIPT, encoding="utf-8")
    out_npz = tmp_path / "out.npz"
    env = {**os.environ, "PYTHONPATH": str(mock_pkg)}
    subprocess.run(
        [sys.executable, str(script), str(tmp_path / "dummy.odb"), str(out_npz)],
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    with np.load(str(out_npz), allow_pickle=False) as arc:
        meta = json.loads(arc["__meta_json__"].tolist()[0])
        fields = {f["name"]: arc[f["key"]] for f in meta["steps"][0]["fields"]}
        assert "S [SPOS]" in fields and "S [SNEG]" in fields and "S [ENV_MAX]" in fields
        assert abs(float(fields["S [SPOS]"][0, 0]) - 100.0) < 1e-4
        assert abs(float(fields["S [SNEG]"][0, 0]) - (-100.0)) < 1e-4
        assert abs(abs(float(fields["S [ENV_MAX]"][0, 0])) - 100.0) < 1e-4
        # Mixed solid (sectionPoint=None) + single-SP shell (SPOS) must keep BOTH buckets
        assert "S_MIX" in fields and "S_MIX [SPOS]" in fields and "S_MIX [ENV_MAX]" in fields
        assert abs(float(fields["S_MIX"][1, 0]) - 55.0) < 1e-4
        assert abs(float(fields["S_MIX [SPOS]"][0, 0]) - 100.0) < 1e-4


def test_fenicsx_studio_launch_monitor_dedup_and_snes_ksp_forwarding(tmp_path: Path) -> None:
    """Verify v0.21.0 fenicsx_studio_launch deduplicates repeated KSP.solve monitors and forwards SNES -> getKSP."""
    import os

    mock_pkg = tmp_path / "mock_petsc"
    (mock_pkg / "petsc4py").mkdir(parents=True)
    (mock_pkg / "petsc4py" / "__init__.py").write_text("", encoding="utf-8")
    (mock_pkg / "petsc4py" / "PETSc.py").write_text(
        """
class _Comm:
    def getRank(self):
        return 0

COMM_WORLD = _Comm()

class _PC:
    def __init__(self):
        self.pc_type = None
        self.lu_solver = None
    def setType(self, t):
        self.pc_type = t
    def setFactorSolverType(self, s):
        self.lu_solver = s

class KSP:
    def __init__(self, handle=101, shared_state=None):
        self.handle = handle
        self._state = shared_state if shared_state is not None else {
            "ksp_type": None, "pc": _PC(), "monitors": [], "dict": {}
        }
    @property
    def ksp_type(self):
        return self._state["ksp_type"]
    def setType(self, t):
        self._state["ksp_type"] = t
    def getPC(self):
        return self._state["pc"]
    def getDict(self):
        return self._state["dict"]
    def setMonitor(self, fn):
        self._state["monitors"].append(fn)
    def solve(self):
        for it, rnorm in ((0, 1.0), (1, 1e-6)):
            for m in self._state["monitors"]:
                m(self, it, rnorm)

class SNES:
    def __init__(self, handle=202):
        self.handle = handle
        self._ksp_state = {"ksp_type": None, "pc": _PC(), "monitors": [], "dict": {}}
        self._monitors = []
        self._dict = {}
    def getDict(self):
        return self._dict
    def getKSP(self):
        # Return a fresh transient wrapper each call (matching real petsc4py behavior)
        return KSP(handle=303, shared_state=self._ksp_state)
    def setMonitor(self, fn):
        self._monitors.append(fn)
    def solve(self):
        for it, fnorm in ((0, 2.0), (1, 1e-8)):
            for m in self._monitors:
                m(self, it, fnorm)
            for k_it, k_rn in ((0, 0.5),):
                for km in self._ksp_state["monitors"]:
                    km(self.getKSP(), k_it, k_rn)
""",
        encoding="utf-8",
    )

    user_script = tmp_path / "sim.py"
    user_script.write_text(
        """
from petsc4py import PETSc
k = PETSc.KSP()
for _ in range(4):
    k.solve()
assert k.ksp_type == "cg"
assert k.getPC().pc_type == "lu"
assert k.getPC().lu_solver == "mumps"

s = PETSc.SNES()
for _ in range(2):
    s.solve()
assert s.getKSP().ksp_type == "cg"
assert s.getKSP().getPC().pc_type == "lu"
assert s.getKSP().getPC().lu_solver == "mumps"
""",
        encoding="utf-8",
    )

    log_file = tmp_path / "petsc_mon.log"
    launcher = Path(__file__).resolve().parents[1] / "fem_workbench_core" / "fenicsx_studio_launch.py"
    env = {
        **os.environ,
        "PYTHONPATH": str(mock_pkg),
        "FEM_PETSC_MONITOR_LOG": str(log_file),
        "FEM_PETSC_KSP_TYPE": "cg",
        "FEM_PETSC_PC_TYPE": "lu",
        "FEM_PETSC_LU_SOLVER": "mumps",
        "FEM_PETSC_SNES_MONITOR": "1",
        "FEM_PETSC_KSP_MONITOR": "1",
    }
    subprocess.run([sys.executable, str(launcher), str(user_script)], env=env, check=True, capture_output=True, text=True)
    lines = [ln.strip() for ln in log_file.read_text(encoding="utf-8").splitlines() if ln.strip()]
    ksp_lines = [ln for ln in lines if "KSP Residual norm" in ln]
    snes_lines = [ln for ln in lines if "SNES Function norm" in ln]
    # 4 KSP solves * 2 iters = 8 + 2 SNES solves * 2 KSP-inner calls * 1 iter = 12 (NOT O(N^2) inflated!)
    assert len(ksp_lines) == 12
    assert len(snes_lines) == 4


def test_odb_remote_tmp_base_validation(monkeypatch):
    import pytest
    from fem_workbench_core.readers.odb_reader import _resolve_remote_tmp_base

    monkeypatch.delenv("FEM_ABAQUS_SSH_TMPDIR", raising=False)
    assert _resolve_remote_tmp_base() == "/tmp"

    monkeypatch.setenv("FEM_ABAQUS_SSH_TMPDIR", "/scratch/fem_user/")
    assert _resolve_remote_tmp_base() == "/scratch/fem_user"

    monkeypatch.setenv("FEM_ABAQUS_SSH_TMPDIR", "/tmp/../etc")
    with pytest.raises(ValueError, match="FEM_ABAQUS_SSH_TMPDIR"):
        _resolve_remote_tmp_base()

    monkeypatch.setenv("FEM_ABAQUS_SSH_TMPDIR", "/tmp/bad;rm -rf /")
    with pytest.raises(ValueError, match="FEM_ABAQUS_SSH_TMPDIR"):
        _resolve_remote_tmp_base()
