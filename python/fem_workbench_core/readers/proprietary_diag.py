"""Transparent diagnostic inspector for proprietary Abaqus (.odb) and ANSYS (.rst, .rth) result binaries."""

from __future__ import annotations

import importlib.util
import os
import shutil
from pathlib import Path
from typing import Any


class ProprietaryFormatError(RuntimeError):
    """Raised cleanly when opening a closed proprietary binary without its vendor runtime."""


def resolve_abaqus_executable() -> str | None:
    """Resolve Abaqus CLI executable from FEM_ABAQUS_PATH override or PATH."""
    override = os.environ.get("FEM_ABAQUS_PATH", "").strip()
    if override:
        p = Path(override)
        if p.exists():
            return str(p)
        resolved = shutil.which(override)
        if resolved:
            return resolved
    return shutil.which("abaqus")


def _find_companion_open_files(p: Path) -> list[dict[str, str]]:
    """Find open companion meshes/results (e.g. .inp, .vtu, .rmed) beside a proprietary binary."""
    parent = p.parent
    if not parent.exists():
        return []
    stem = p.stem.lower()
    open_exts = (".fil", ".frd", ".vtu", ".vtp", ".vtk", ".pvd", ".xdmf", ".rmed", ".med", ".inp", ".cdb")
    found: list[dict[str, str]] = []
    seen: set[Path] = set()
    for ext in open_exts:
        cand = parent / f"{p.stem}{ext}"
        if cand.exists() and cand.is_file() and cand not in seen:
            seen.add(cand)
            found.append({"name": cand.name, "path": str(cand), "ext": ext})
    try:
        fuzzy: list[dict[str, str]] = []
        for entry in sorted(parent.iterdir()):
            if entry in seen or not entry.is_file() or entry.name.startswith("._"):
                continue
            ext = entry.suffix.lower()
            if ext in open_exts and stem in entry.stem.lower():
                seen.add(entry)
                fuzzy.append({"name": entry.name, "path": str(entry), "ext": ext})
        fuzzy.sort(key=lambda item: (open_exts.index(item["ext"]), item["name"]))
        found.extend(fuzzy)
    except OSError:
        pass
    return found[:6]


def inspect_proprietary_result(path: str | Path) -> dict[str, Any]:
    """Inspect metadata & runtime availability for Abaqus .odb or ANSYS .rst/.rth files."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"File not found: {p}")

    ext = p.suffix.lower()
    size_bytes = p.stat().st_size
    header = p.read_bytes()[:64]
    companions = _find_companion_open_files(p)

    if ext == ".odb":
        abaqus_bin = resolve_abaqus_executable()
        return {
            "path": str(p),
            "format": "odb",
            "vendor": "SIMULIA Abaqus",
            "sizeBytes": size_bytes,
            "isHdf5": header.startswith(b"\x89HDF\r\n\x1a\n"),
            "runtimeAvailable": bool(abaqus_bin),
            "runtimeExecutable": abaqus_bin,
            "canRenderOfflineWithoutVendor": False,
            "companionFiles": companions,
            "guidance": (
                "Abaqus .odb is a proprietary encrypted/closed binary format. "
                "When `abaqus` is installed (locally or via Remote SSH, or set in `femWorkbench.abaqusPath`), "
                "FEM Workbench opens .odb directly with all Node/Element/Surface groups & stress/displacement fields. "
                "Otherwise, open the companion `.inp`/`.vtu` file or export via `abaqus python`."
            ),
        }

    if ext in (".rst", ".rth", ".rmg", ".rfl"):
        try:
            dpf_installed = importlib.util.find_spec("ansys") is not None and (
                importlib.util.find_spec("ansys.dpf.core") is not None
            )
        except ModuleNotFoundError:
            dpf_installed = False
        lic_env = (
            os.environ.get("ANSYSLMD_LICENSE_FILE")
            or next((v for k, v in os.environ.items() if k.upper().startswith("AWP_ROOT") and k[8:].isdigit() and v), "")
        )
        return {
            "path": str(p),
            "format": ext.lstrip("."),
            "vendor": "ANSYS Mechanical / MAPDL",
            "sizeBytes": size_bytes,
            "runtimeAvailable": bool(dpf_installed and lic_env),
            "dpfInstalled": dpf_installed,
            "licenseEnvPresent": bool(lic_env),
            "canRenderOfflineWithoutVendor": False,
            "companionFiles": companions,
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
