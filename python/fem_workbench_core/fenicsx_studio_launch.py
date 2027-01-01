"""Lightweight FEniCSx Studio launcher injecting PETSc presets & live SNES/KSP monitor hooks.

Runs the user's unmodified DOLFINx Python script via ``runpy.run_path`` after hooking
``PETSc.KSP.solve`` and ``PETSc.SNES.solve`` so Studio presets (``-ksp_type``, ``-pc_type``,
``-pc_factor_mat_solver_type``) and live convergence logging work across all DOLFINx
versions (v0.7-v0.11+) regardless of ``petsc_options_prefix``, including multi-step loops
and nonlinear ``SNES.solve()`` calls.
"""

from __future__ import annotations

import atexit
import os
import runpy
import sys


def _install_petsc_hooks() -> None:
    log_path = os.environ.get("FEM_PETSC_MONITOR_LOG", "").strip()
    ksp_type = os.environ.get("FEM_PETSC_KSP_TYPE", "").strip()
    pc_type = os.environ.get("FEM_PETSC_PC_TYPE", "").strip()
    lu_solver = os.environ.get("FEM_PETSC_LU_SOLVER", "").strip()
    snes_mon = os.environ.get("FEM_PETSC_SNES_MONITOR", "1") == "1"
    ksp_mon = os.environ.get("FEM_PETSC_KSP_MONITOR", "1") == "1"
    if not (log_path or ksp_type or pc_type):
        return

    try:
        from petsc4py import PETSc
    except Exception:
        return

    monitored_ksp: set[int] = set()
    monitored_snes: set[int] = set()
    log_fh_box: list[object | None] = [None]

    def _close_log() -> None:
        fh = log_fh_box[0]
        if fh is not None:
            try:
                fh.close()  # type: ignore[attr-defined]
            except Exception:
                pass
            log_fh_box[0] = None

    atexit.register(_close_log)

    def _write_log(line: str) -> None:
        if not log_path or PETSc.COMM_WORLD.getRank() != 0:
            return
        if log_fh_box[0] is None:
            log_fh_box[0] = open(log_path, "a", encoding="utf-8", buffering=1)
        fh = log_fh_box[0]
        fh.write(line)  # type: ignore[attr-defined]
        fh.flush()  # type: ignore[attr-defined]

    def _obj_key(obj: object) -> int:
        handle = getattr(obj, "handle", None)
        return int(handle) if isinstance(handle, int) else id(obj)

    def _mark_monitored(obj: object, fallback_set: set[int]) -> bool:
        """Return True if this is the first time we attach a monitor to the underlying C PETSc object."""
        get_dict = getattr(obj, "getDict", None)
        if callable(get_dict):
            try:
                d = get_dict()
                if isinstance(d, dict):
                    if d.get("_fwb_monitored"):
                        return False
                    d["_fwb_monitored"] = True
                    return True
            except Exception:
                pass
        key = _obj_key(obj)
        if key in fallback_set:
            return False
        fallback_set.add(key)
        return True

    def _configure_ksp(ksp: object) -> None:
        if ksp_type:
            ksp.setType(ksp_type)  # type: ignore[attr-defined]
        if pc_type:
            pc = ksp.getPC()  # type: ignore[attr-defined]
            pc.setType(pc_type)
            if pc_type == "lu" and lu_solver:
                pc.setFactorSolverType(lu_solver)
        if log_path and ksp_mon:
            if _mark_monitored(ksp, monitored_ksp):
                def _mon(_ksp, its, rnorm):
                    _write_log(f"  {its} KSP Residual norm {float(rnorm):.12e}\n")

                ksp.setMonitor(_mon)  # type: ignore[attr-defined]

    orig_ksp_solve = PETSc.KSP.solve

    def patched_ksp_solve(self, *args, **kwargs):
        _configure_ksp(self)
        return orig_ksp_solve(self, *args, **kwargs)

    PETSc.KSP.solve = patched_ksp_solve

    orig_snes_solve = PETSc.SNES.solve

    def patched_snes_solve(self, *args, **kwargs):
        try:
            inner_ksp = self.getKSP()
            if inner_ksp is not None:
                _configure_ksp(inner_ksp)
        except Exception:
            pass
        if log_path and snes_mon:
            if _mark_monitored(self, monitored_snes):
                def _smon(_snes, its, fnorm):
                    _write_log(f"  {its} SNES Function norm {float(fnorm):.12e}\n")

                self.setMonitor(_smon)
        return orig_snes_solve(self, *args, **kwargs)

    PETSc.SNES.solve = patched_snes_solve


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: fenicsx_studio_launch.py <script.py> [args...]", file=sys.stderr)
        return 2
    _install_petsc_hooks()
    target = sys.argv[1]
    sys.argv = sys.argv[1:]
    sys.path[0] = os.path.dirname(os.path.abspath(target))
    runpy.run_path(target, run_name="__main__")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
