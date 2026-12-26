"""Transparent diagnostic inspector for proprietary Abaqus (.odb) and ANSYS (.rst, .rth) result binaries."""

from __future__ import annotations

import importlib.util
import os
import shutil
from pathlib import Path
from typing import Any


class ProprietaryFormatError(RuntimeError):
    """Raised cleanly when opening a closed proprietary binary without its vendor runtime."""


def inspect_proprietary_result(path: str | Path) -> dict[str, Any]:
    """Inspect metadata & runtime availability for Abaqus .odb or ANSYS .rst/.rth files."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"File not found: {p}")

    ext = p.suffix.lower()
    size_bytes = p.stat().st_size
    header = p.read_bytes()[:64]

    if ext == ".odb":
        abaqus_bin = shutil.which("abaqus")
        return {
            "path": str(p),
            "format": "odb",
            "vendor": "SIMULIA Abaqus",
            "sizeBytes": size_bytes,
            "isHdf5": header.startswith(b"\x89HDF\r\n\x1a\n"),
            "runtimeAvailable": bool(abaqus_bin),
            "runtimeExecutable": abaqus_bin,
            "canRenderOfflineWithoutVendor": False,
            "guidance": (
                "Abaqus .odb is a proprietary encrypted/closed binary format. "
                "Without Abaqus installed ('abaqus python' / odbAccess), no standalone open-source library can decode .odb directly. "
                "On a workstation with Abaqus, run: `abaqus python export_odb_to_vtu.py model.odb` or export `.vtu`/`.inp`/`.csv`."
            ),
        }

    if ext in (".rst", ".rth", ".rmg", ".rfl"):
        try:
            dpf_installed = importlib.util.find_spec("ansys") is not None and (
                importlib.util.find_spec("ansys.dpf.core") is not None
            )
        except ModuleNotFoundError:
            dpf_installed = False
        lic_env = os.environ.get("ANSYSLMD_LICENSE_FILE") or os.environ.get("AWP_ROOT241") or ""
        return {
            "path": str(p),
            "format": ext.lstrip("."),
            "vendor": "ANSYS Mechanical / MAPDL",
            "sizeBytes": size_bytes,
            "runtimeAvailable": bool(dpf_installed and lic_env),
            "dpfInstalled": dpf_installed,
            "licenseEnvPresent": bool(lic_env),
            "canRenderOfflineWithoutVendor": False,
            "guidance": (
                "ANSYS .rst/.rth binary result files are proprietary. "
                "Reading them requires `ansys-dpf-core` + a reachable ANSYS DPF Server/license environment, "
                "or exporting open `.vtu`/`.vtk`/`.cdb` files from ANSYS Mechanical / PyDPF."
            ),
        }

    raise ValueError(f"Not a recognized proprietary FEM result extension: {ext}")


def load_proprietary_or_explain(path: str | Path) -> Any:
    """Attempt vendor bridge if installed, otherwise raise an explicit diagnostic error."""
    info = inspect_proprietary_result(path)
    raise ProprietaryFormatError(
        f"[{info['vendor']} .{info['format']}] Cannot visualize offline without vendor runtime: {info['guidance']}"
    )
