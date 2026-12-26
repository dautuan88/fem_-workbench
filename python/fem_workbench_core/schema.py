"""Unified FEM data schema and FWB1 compact binary wire encoder."""

from __future__ import annotations

import json
import struct
import zlib
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np

FieldAssociation = Literal["point", "cell", "gauss", "elno", "field"]
FieldProvenance = Literal["raw", "derived", "extrapolated", "cell_averaged_from_elga", "cell_averaged_from_elno"]
SolverHint = Literal["code_aster", "fenicsx", "gmsh", "abaqus", "ansys", "vtk", "unknown"]


@dataclass
class FemField:
    """Represents a scalar, vector, or tensor field on a mesh timestep."""

    name: str
    association: FieldAssociation
    data: np.ndarray
    component_names: list[str] = field(default_factory=list)
    unit: str = ""
    provenance: FieldProvenance = "raw"
    source_name: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        arr = np.asarray(self.data, dtype=np.float32)
        if arr.ndim == 1:
            self.num_components = 1
        elif arr.ndim == 2:
            self.num_components = int(arr.shape[1])
        else:
            arr = arr.reshape(arr.shape[0], -1)
            self.num_components = int(arr.shape[1])
        self.data = np.ascontiguousarray(arr, dtype=np.float32)
        if not self.component_names:
            if self.num_components == 1:
                self.component_names = ["Value"]
            elif self.num_components == 3:
                self.component_names = ["X", "Y", "Z"]
            else:
                self.component_names = [f"C{i}" for i in range(self.num_components)]

    @property
    def num_tuples(self) -> int:
        return int(self.data.shape[0])

    def stats(self) -> dict[str, float]:
        if self.data.size == 0:
            return {"min": 0.0, "max": 0.0, "magnitudeMin": 0.0, "magnitudeMax": 0.0}
        finite = self.data[np.isfinite(self.data)]
        if finite.size == 0:
            return {"min": 0.0, "max": 0.0, "magnitudeMin": 0.0, "magnitudeMax": 0.0}
        fmin = float(np.min(finite))
        fmax = float(np.max(finite))
        if self.num_components == 1:
            return {
                "min": fmin,
                "max": fmax,
                "magnitudeMin": fmin,
                "magnitudeMax": fmax,
            }
        mags = np.linalg.norm(self.data.astype(np.float64), axis=1)
        mags = mags[np.isfinite(mags)]
        if mags.size == 0:
            return {"min": fmin, "max": fmax, "magnitudeMin": 0.0, "magnitudeMax": 0.0}
        return {
            "min": fmin,
            "max": fmax,
            "magnitudeMin": float(np.min(mags)),
            "magnitudeMax": float(np.max(mags)),
        }


@dataclass
class FemTimeStep:
    """Single simulation timestep with extracted render surface and optional volumetric info."""

    step_index: int
    time_value: float
    label: str
    points: np.ndarray
    polys: np.ndarray
    lines: np.ndarray = field(default_factory=lambda: np.zeros((0,), dtype=np.uint32))
    fields: dict[str, FemField] = field(default_factory=dict)
    num_volume_cells: int = 0
    num_surface_cells: int = 0
    cell_types_summary: dict[str, int] = field(default_factory=dict)
    volume_points: np.ndarray | None = None
    volume_connectivity: np.ndarray | None = None
    volume_cell_types: np.ndarray | None = None
    volume_offsets: np.ndarray | None = None
    raw_volume_cell_fields: dict[str, np.ndarray] = field(default_factory=dict)
    surface_to_volume_cell: np.ndarray | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.points = np.ascontiguousarray(np.asarray(self.points, dtype=np.float32).reshape(-1, 3))
        self.polys = np.ascontiguousarray(np.asarray(self.polys, dtype=np.uint32).reshape(-1))
        self.lines = np.ascontiguousarray(np.asarray(self.lines, dtype=np.uint32).reshape(-1))

    @property
    def num_points(self) -> int:
        return int(self.points.shape[0])

    def bounds(self) -> list[float]:
        if self.points.size == 0:
            return [0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        pmin = np.min(self.points, axis=0)
        pmax = np.max(self.points, axis=0)
        return [
            float(pmin[0]),
            float(pmax[0]),
            float(pmin[1]),
            float(pmax[1]),
            float(pmin[2]),
            float(pmax[2]),
        ]


@dataclass
class FemDataset:
    """Top-level solver-agnostic FEM dataset across one or more timesteps."""

    source_path: str
    format_name: str
    solver_hint: SolverHint = "unknown"
    coordinate_system: str = "cartesian"
    groups: list[dict[str, Any]] = field(default_factory=list)
    timesteps: list[FemTimeStep] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)

    def summary(self) -> dict[str, Any]:
        ts0 = self.timesteps[0] if self.timesteps else None
        return {
            "sourcePath": self.source_path,
            "format": self.format_name,
            "solverHint": self.solver_hint,
            "coordinateSystem": self.coordinate_system,
            "numTimesteps": len(self.timesteps),
            "numPoints": ts0.num_points if ts0 else 0,
            "numSurfaceCells": ts0.num_surface_cells if ts0 else 0,
            "numVolumeCells": ts0.num_volume_cells if ts0 else 0,
            "bounds": ts0.bounds() if ts0 else [0, 0, 0, 0, 0, 0],
            "groups": self.groups,
            "warnings": self.warnings,
            "fields": [
                {
                    "name": f.name,
                    "association": f.association,
                    "numComponents": f.num_components,
                    "componentNames": f.component_names,
                    "unit": f.unit,
                    "provenance": f.provenance,
                    "numTuples": f.num_tuples,
                    **f.stats(),
                }
                for f in (ts0.fields.values() if ts0 else [])
            ],
            "metadata": self.metadata,
        }


def encode_fwb1(dataset: FemDataset, compress: bool = False) -> bytes:
    """Encode a FemDataset into aligned binary FWB1 wire payload (optionally zlib-wrapped as FWBZ).

    Layout:
      - 4 bytes magic: b"FWB1" (or b"FWBZ" + uint32 raw_len + zlib stream when compress=True)
      - 4 bytes uint32 little-endian header length (padded to 4-byte boundary)
      - UTF-8 JSON header (space-padded to 4-byte boundary)
      - Concatenated 4-byte aligned little-endian binary buffers (float32 / uint32)
    """
    chunks: list[bytes] = []
    current_offset = 0

    def append_array(arr: np.ndarray, dtype: np.dtype[Any]) -> dict[str, Any]:
        nonlocal current_offset
        contiguous = np.ascontiguousarray(arr, dtype=dtype)
        raw = contiguous.tobytes(order="C")
        length = len(raw)
        ref = {
            "byteOffset": current_offset,
            "byteLength": length,
            "dtype": "float32" if dtype == np.float32 else "uint32",
        }
        if length > 0:
            chunks.append(raw)
            current_offset += length
        return ref

    timesteps_meta: list[dict[str, Any]] = []
    for ts in dataset.timesteps:
        pts_ref = append_array(ts.points.astype("<f4", copy=False), np.dtype("<f4"))
        polys_ref = append_array(ts.polys.astype("<u4", copy=False), np.dtype("<u4"))
        lines_ref = append_array(ts.lines.astype("<u4", copy=False), np.dtype("<u4"))

        fields_meta: list[dict[str, Any]] = []
        for f in ts.fields.values():
            buf_ref = append_array(f.data.astype("<f4", copy=False), np.dtype("<f4"))
            st = f.stats()
            fields_meta.append(
                {
                    "name": f.name,
                    "association": f.association,
                    "numComponents": f.num_components,
                    "componentNames": f.component_names,
                    "unit": f.unit,
                    "provenance": f.provenance,
                    "sourceName": f.source_name or f.name,
                    "numTuples": f.num_tuples,
                    "min": st["min"],
                    "max": st["max"],
                    "magnitudeMin": st["magnitudeMin"],
                    "magnitudeMax": st["magnitudeMax"],
                    "metadata": f.metadata,
                    "buffer": buf_ref,
                }
            )

        timesteps_meta.append(
            {
                "index": ts.step_index,
                "timeValue": ts.time_value,
                "label": ts.label,
                "numPoints": ts.num_points,
                "numSurfaceCells": ts.num_surface_cells,
                "numVolumeCells": ts.num_volume_cells,
                "cellTypesSummary": ts.cell_types_summary,
                "bounds": ts.bounds(),
                "pointsBuffer": pts_ref,
                "polysBuffer": polys_ref,
                "linesBuffer": lines_ref,
                "fields": fields_meta,
                "metadata": ts.metadata,
            }
        )

    header_obj = {
        "version": 1,
        "sourcePath": dataset.source_path,
        "format": dataset.format_name,
        "solverHint": dataset.solver_hint,
        "coordinateSystem": dataset.coordinate_system,
        "groups": dataset.groups,
        "warnings": dataset.warnings,
        "metadata": dataset.metadata,
        "timesteps": timesteps_meta,
    }
    header_bytes = json.dumps(header_obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad_len = (-len(header_bytes)) % 4
    if pad_len:
        header_bytes += b" " * pad_len

    prefix = b"FWB1" + struct.pack("<I", len(header_bytes))
    raw_bytes = prefix + header_bytes + b"".join(chunks)
    if compress:
        compressed = zlib.compress(raw_bytes, level=6)
        return b"FWBZ" + struct.pack("<I", len(raw_bytes)) + compressed
    return raw_bytes
