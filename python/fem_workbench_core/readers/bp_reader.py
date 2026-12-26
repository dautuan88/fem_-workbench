"""ADIOS2 (.bp) directory reader / inspector for FEniCSx VTXWriter outputs."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..groups import extract_vtk_style_groups
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import _prepare_flat_cell_arrays, extract_surface_and_wireframe


def inspect_bp(path: str | Path) -> dict[str, Any]:
    """Inspect an ADIOS2 .bp directory without requiring adios2 to be installed."""
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"ADIOS2 path not found: {p}")
    files = sorted(item.name for item in p.iterdir()) if p.is_dir() else [p.name]
    has_adios2 = False
    variables: list[dict[str, Any]] = []
    inspect_error: str | None = None
    try:
        import adios2  # type: ignore

        has_adios2 = True
        with adios2.FileReader(str(p)) as fh:
            for name, info in fh.available_variables().items():
                variables.append(
                    {
                        "name": name,
                        "shape": info.get("Shape", ""),
                        "type": info.get("Type", ""),
                        "steps": info.get("AvailableStepsCount", "1"),
                    }
                )
    except (ImportError, ModuleNotFoundError):
        has_adios2 = False
    except Exception as exc:
        inspect_error = str(exc)
    return {
        "path": str(p),
        "format": "bp",
        "isDirectory": p.is_dir(),
        "files": files,
        "adios2Installed": has_adios2,
        "variables": variables,
        "inspectError": inspect_error,
    }


def read_bp(path: str | Path) -> FemDataset:
    """Read a FEniCSx VTXWriter .bp archive when adios2 is available."""
    p = Path(path)
    try:
        import adios2  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "Reading ADIOS2 (.bp) archives requires the 'adios2' Python package "
            "(available inside standard FEniCSx/DOLFINx environments) or exporting via XDMFFile/VTKFile."
        ) from exc

    with adios2.FileReader(str(p)) as fh:
        vars_info = fh.available_variables()
        if "geometry" not in vars_info or "connectivity" not in vars_info:
            raise ValueError(
                f"ADIOS2 archive {p} does not expose standard FEniCSx VTX 'geometry'/'connectivity' variables: {list(vars_info)}"
            )
        num_steps = int(vars_info["geometry"].get("AvailableStepsCount", "1"))
        timesteps: list[FemTimeStep] = []
        warnings: list[str] = []

        for step in range(num_steps):
            pts = np.asarray(fh.read("geometry", step_selection=[step, 1]), dtype=np.float32)
            if pts.shape[1] == 2:
                pts = np.column_stack([pts, np.zeros(pts.shape[0], dtype=np.float32)])
            conn = np.asarray(fh.read("connectivity", step_selection=[step, 1]), dtype=np.int64)
            # Infer standard VTK cell type from vertices per cell
            n_per_cell = conn.shape[1] if conn.ndim == 2 else 4
            ctype = {3: 5, 4: 10, 8: 12}.get(n_per_cell, 10)
            cells = [(ctype, row) for row in conn]
            polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(cells)

            fields: dict[str, FemField] = {}
            raw_pt_fields: dict[str, np.ndarray] = {}
            raw_cell_fields: dict[str, np.ndarray] = {}
            for vname in vars_info:
                if vname in ("geometry", "connectivity", "types", "vtkGhostType"):
                    continue
                if "step" in vname.lower():
                    continue
                try:
                    arr = np.asarray(fh.read(vname, step_selection=[step, 1]), dtype=np.float32)
                    assoc = "point" if arr.shape[0] == pts.shape[0] else "cell"
                    if assoc == "point":
                        raw_pt_fields[vname] = arr
                    else:
                        raw_cell_fields[vname] = arr
                    if assoc == "cell" and arr.shape[0] == len(cells) and len(surf_to_cell) > 0:
                        arr = arr[surf_to_cell]
                    fields[vname] = FemField(name=vname, association=assoc, data=arr)  # type: ignore[arg-type]
                except Exception as exc:
                    warnings.append(f"Skipped ADIOS2 variable '{vname}' at step {step}: {exc}")
                    continue

            if step == 0:
                prep = _prepare_flat_cell_arrays(cells)
                if prep is not None:
                    bp_groups = extract_vtk_style_groups(
                        pts,
                        prep[0],
                        prep[1],
                        prep[2],
                        surf_to_cell,
                        polys,
                        lines,
                        raw_pt_fields,
                        raw_cell_fields,
                    )
                else:
                    bp_groups = []

            timesteps.append(
                FemTimeStep(
                    step_index=step,
                    time_value=float(step),
                    label=f"Step {step}",
                    points=pts,
                    polys=polys,
                    lines=lines,
                    fields=fields,
                    num_volume_cells=num_vol,
                    num_surface_cells=num_surf,
                    cell_types_summary=summary,
                    surface_to_volume_cell=surf_to_cell,
                )
            )

    return FemDataset(
        source_path=str(p),
        format_name="bp",
        solver_hint="fenicsx",
        groups=bp_groups if timesteps else [],
        timesteps=timesteps,
        warnings=warnings,
    )
