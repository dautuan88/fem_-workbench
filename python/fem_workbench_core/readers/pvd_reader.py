"""ParaView .pvd collection reader supporting multi-timestep simulations."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path

from ..schema import FemDataset, FemTimeStep
from .vtk_reader import read_vtk_file


def read_pvd(path: str | Path) -> FemDataset:
    """Read a ParaView .pvd XML collection into a multi-timestep FemDataset."""
    p = Path(path)
    root = ET.fromstring(p.read_text(encoding="utf-8", errors="replace"))
    collection = root.find("Collection")
    if collection is None:
        raise ValueError(f"Missing <Collection> element in {p}")

    entries: list[tuple[float, Path]] = []
    for ds in collection.findall("DataSet"):
        rel_file = ds.attrib.get("file")
        if not rel_file:
            continue
        tval = float(ds.attrib.get("timestep", "0"))
        target = (p.parent / rel_file).resolve()
        entries.append((tval, target))

    if not entries:
        raise ValueError(f"No <DataSet> entries found in {p}")

    entries.sort(key=lambda item: item[0])
    timesteps: list[FemTimeStep] = []
    warnings: list[str] = []

    for idx, (tval, target) in enumerate(entries):
        if not target.exists():
            warnings.append(f"Missing referenced timestep file: {target}")
            continue
        sub = read_vtk_file(target)
        for ts in sub.timesteps:
            ts.step_index = len(timesteps)
            ts.time_value = tval
            ts.label = f"t = {tval:g}"
            timesteps.append(ts)
        warnings.extend(sub.warnings)

    if not timesteps:
        raise FileNotFoundError(f"None of the dataset files referenced by {p} could be loaded")

    return FemDataset(
        source_path=str(p),
        format_name="pvd",
        solver_hint="fenicsx",
        timesteps=timesteps,
        warnings=warnings,
    )
