"""Smart NPZ reader & inspector distinguishing full mesh+field archives from DOF-only archives."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..derived import compute_von_mises
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import extract_surface_and_wireframe

_POINT_KEYS = ("points", "coords", "coordinates", "mesh_coords", "nodes", "vertices", "x")
_CELL_KEYS = ("cells", "connectivity", "elements", "triangles", "tetra", "hexahedra", "faces", "simplices")
_CELL_TYPE_KEYS = ("cell_types", "types", "vtk_types")


def inspect_npz(path: str | Path) -> dict[str, Any]:
    """Inspect arrays inside an .npz file and classify whether it can render directly."""
    p = Path(path)
    arrays: list[dict[str, Any]] = []
    keys_lower: dict[str, str] = {}

    with np.load(str(p), allow_pickle=False) as archive:
        for k in archive.files:
            arr = archive[k]
            arrays.append(
                {
                    "key": k,
                    "shape": list(arr.shape),
                    "dtype": str(arr.dtype),
                    "size": int(arr.size),
                }
            )
            keys_lower[k.lower()] = k

    has_points = any(pk in keys_lower for pk in _POINT_KEYS)
    has_cells = any(ck in keys_lower for ck in _CELL_KEYS)
    classification = "mesh_and_fields" if (has_points and has_cells) else "dof_or_coefficients_only"
    hint = (
        "Archive contains mesh coordinates and cell connectivity and can be rendered directly."
        if classification == "mesh_and_fields"
        else "Archive appears to contain FEniCSx DOF vectors or numeric arrays without mesh coordinates/connectivity. Export via VTKFile/XDMFFile or include 'points' and 'cells' arrays."
    )
    return {
        "path": str(p),
        "format": "npz",
        "classification": classification,
        "canRenderMesh": classification == "mesh_and_fields",
        "arrays": arrays,
        "hint": hint,
    }


def read_npz(path: str | Path) -> FemDataset:
    """Reconstruct a FemDataset from a self-contained .npz archive."""
    p = Path(path)
    info = inspect_npz(p)
    if not info["canRenderMesh"]:
        raise ValueError(
            f"Cannot render '{p.name}' directly as 3D mesh: {info['hint']} "
            f"(keys found: {[a['key'] for a in info['arrays']]})"
        )

    with np.load(str(p), allow_pickle=False) as archive:
        lower_map = {k.lower(): k for k in archive.files}
        pts_key = next(lower_map[pk] for pk in _POINT_KEYS if pk in lower_map)
        cell_key = next(lower_map[ck] for ck in _CELL_KEYS if ck in lower_map)
        ctype_key = next((lower_map[tk] for tk in _CELL_TYPE_KEYS if tk in lower_map), None)

        pts = np.asarray(archive[pts_key], dtype=np.float32)
        if pts.ndim != 2 or pts.shape[1] not in (2, 3):
            raise ValueError(f"Expected points array shape (N, 2) or (N, 3), got {pts.shape}")
        if pts.shape[1] == 2:
            pts = np.column_stack([pts, np.zeros(pts.shape[0], dtype=np.float32)])

        conn = np.asarray(archive[cell_key], dtype=np.int64)
        if conn.ndim != 2:
            raise ValueError(f"Expected 2D cell connectivity array, got {conn.shape}")

        if ctype_key is not None:
            ctypes = np.asarray(archive[ctype_key], dtype=np.int32).reshape(-1)
        else:
            # Infer standard simplex/quad/hex VTK type from node count per cell
            n_per_cell = conn.shape[1]
            inferred = {2: 3, 3: 5, 4: 10, 6: 13, 8: 12}.get(n_per_cell, 5)
            # Disambiguate 4-node cells: if z is all zeros, treat as quads (9) rather than tetra (10)
            if n_per_cell == 4 and np.allclose(pts[:, 2], 0.0):
                inferred = 9
            ctypes = np.full(conn.shape[0], inferred, dtype=np.int32)

        cells = [(int(ctypes[i]), conn[i]) for i in range(conn.shape[0])]
        polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(cells)

        fields: dict[str, FemField] = {}
        skip = {pts_key, cell_key}
        if ctype_key:
            skip.add(ctype_key)

        for k in archive.files:
            if k in skip:
                continue
            arr = np.asarray(archive[k], dtype=np.float32)
            if arr.ndim == 0:
                continue
            if arr.shape[0] == pts.shape[0]:
                fields[k] = FemField(name=k, association="point", data=arr)
            elif arr.shape[0] == conn.shape[0]:
                mapped = arr[surf_to_cell] if len(surf_to_cell) > 0 else arr
                fields[k] = FemField(name=k, association="cell", data=mapped)

        warnings: list[str] = []
        if not any("mises" in k.lower() for k in fields):
            for f in list(fields.values()):
                if f.num_components in (6, 9) and ("stress" in f.name.lower() or "sigm" in f.name.lower()):
                    try:
                        vm = compute_von_mises(f.data, component_names=f.component_names)
                        fields[f"{f.name}_VonMises"] = FemField(
                            name=f"{f.name}_VonMises",
                            association=f.association,
                            data=vm,
                            component_names=["VonMises"],
                            provenance="derived",
                            source_name=f.name,
                        )
                    except Exception as exc:
                        warnings.append(f"Skipped Von Mises derivation for '{f.name}': {exc}")

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="NPZ Snapshot",
        points=pts,
        polys=polys,
        lines=lines,
        fields=fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(
        source_path=str(p),
        format_name="npz",
        solver_hint="fenicsx",
        timesteps=[ts],
        warnings=warnings,
    )
