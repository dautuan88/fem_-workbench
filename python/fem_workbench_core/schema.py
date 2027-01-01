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
        max_abs = max(abs(fmin), abs(fmax))
        vecs = self.data if max_abs < 1e15 else self.data.astype(np.float64)
        mags = np.linalg.norm(vecs, axis=1)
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
    original_node_ids: np.ndarray | None = None
    original_cell_ids: np.ndarray | None = None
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


def _extract_cell_vertex_indices(arr: np.ndarray) -> tuple[np.ndarray, int]:
    """Extract vertex indices (excluding cell vertex counts) cleanly, returning (verts, uniform_width)."""
    if arr.size == 0:
        return np.zeros((0,), dtype=np.uint32), 0
    if arr.size % 5 == 0 and np.all(arr[::5] == 4):
        return arr.reshape(-1, 5)[:, 1:].ravel(), 5
    if arr.size % 4 == 0 and np.all(arr[::4] == 3):
        return arr.reshape(-1, 4)[:, 1:].ravel(), 4
    if arr.size % 3 == 0 and np.all(arr[::3] == 2):
        return arr.reshape(-1, 3)[:, 1:].ravel(), 3
    mask = np.ones(arr.size, dtype=bool)
    i = 0
    n_tot = arr.size
    while i < n_tot:
        mask[i] = False
        cnt = int(arr[i])
        if cnt <= 0 or i + cnt >= n_tot:
            break
        i += 1 + cnt
    return arr[mask], -1


def _remap_vtk_cell_array(arr: np.ndarray, remap: np.ndarray, uniform_width: int) -> np.ndarray:
    if arr.size == 0:
        return arr
    out = arr.copy()
    if uniform_width > 0:
        view = out.reshape(-1, uniform_width)
        view[:, 1:] = remap[view[:, 1:]]
        return out
    i = 0
    n_tot = out.size
    while i < n_tot:
        cnt = int(out[i])
        if cnt <= 0 or i + cnt >= n_tot:
            break
        out[i + 1 : i + 1 + cnt] = remap[out[i + 1 : i + 1 + cnt]]
        i += 1 + cnt
    return out


def _collect_group_point_indices(groups: list[dict[str, Any]]) -> np.ndarray:
    """Gather all 0-based vertex indices referenced by dataset groups (nodeIndices + lineSegments)."""
    pts_set: list[int] = []
    for g in groups:
        n_idx = g.get("nodeIndices")
        if n_idx:
            pts_set.extend(int(x) for x in n_idx)
        segs = g.get("lineSegments")
        if segs:
            i = 0
            tot = len(segs)
            while i < tot:
                cnt = int(segs[i])
                if cnt <= 0 or i + cnt >= tot:
                    break
                pts_set.extend(int(segs[i + 1 + k]) for k in range(cnt))
                i += 1 + cnt
    if not pts_set:
        return np.zeros((0,), dtype=np.uint32)
    return np.unique(np.asarray(pts_set, dtype=np.int64)).astype(np.uint32)


def _remap_groups(
    groups: list[dict[str, Any]],
    remap: np.ndarray,
    orig_n_pts: int,
) -> list[dict[str, Any]]:
    """Return a non-mutating copy of groups with point indices remapped after vertex compaction."""
    out: list[dict[str, Any]] = []
    for g in groups:
        ng = dict(g)
        if g.get("nodeIndices"):
            remapped_nodes = [int(remap[i]) for i in g["nodeIndices"] if 0 <= int(i) < orig_n_pts]
            ng["nodeIndices"] = remapped_nodes
            if g.get("kind") == "node":
                ng["count"] = len(remapped_nodes)
        if g.get("lineSegments"):
            segs = g["lineSegments"]
            new_segs: list[int] = []
            i = 0
            tot = len(segs)
            while i < tot:
                cnt = int(segs[i])
                if cnt <= 0 or i + cnt >= tot:
                    break
                verts = [int(segs[i + 1 + k]) for k in range(cnt)]
                if all(0 <= v < orig_n_pts for v in verts):
                    new_segs.append(cnt)
                    new_segs.extend(int(remap[v]) for v in verts)
                i += 1 + cnt
            ng["lineSegments"] = new_segs
            if g.get("kind") == "line":
                ng["count"] = len(new_segs) // 3
        out.append(ng)
    return out


def _compact_timestep_surface(
    ts: FemTimeStep,
    extra_point_indices: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, FemField], int | None, np.ndarray | None, np.ndarray | None]:
    """Prune unreferenced interior nodes when surface+group points cover < 85% of total mesh points."""
    n_pts = ts.num_points
    if n_pts == 0 or (ts.polys.size == 0 and ts.lines.size == 0):
        return ts.points, ts.polys, ts.lines, ts.fields, None, None, ts.original_node_ids

    p_verts, p_width = _extract_cell_vertex_indices(ts.polys)
    l_verts, l_width = _extract_cell_vertex_indices(ts.lines)
    chunks = [arr for arr in (p_verts, l_verts, extra_point_indices) if arr is not None and arr.size > 0]
    if not chunks:
        return ts.points, ts.polys, ts.lines, ts.fields, None, None, ts.original_node_ids
    all_verts = np.concatenate(chunks) if len(chunks) > 1 else chunks[0]

    valid_verts = all_verts[all_verts < n_pts]
    used = np.unique(valid_verts)
    if used.size == 0 or used.size >= int(0.85 * n_pts):
        return ts.points, ts.polys, ts.lines, ts.fields, None, None, ts.original_node_ids

    remap = np.zeros(n_pts, dtype=np.uint32)
    remap[used] = np.arange(used.size, dtype=np.uint32)
    comp_pts = ts.points[used]
    comp_polys = _remap_vtk_cell_array(ts.polys, remap, p_width)
    comp_lines = _remap_vtk_cell_array(ts.lines, remap, l_width)
    comp_orig_node_ids = (
        np.asarray(ts.original_node_ids, dtype=np.uint32)[used]
        if ts.original_node_ids is not None and len(ts.original_node_ids) == n_pts
        else None
    )

    comp_fields: dict[str, FemField] = {}
    for fname, f in ts.fields.items():
        if f.association == "point" and f.num_tuples == n_pts:
            comp_fields[fname] = FemField(
                name=f.name,
                association=f.association,
                data=f.data[used],
                component_names=f.component_names,
                unit=f.unit,
                provenance=f.provenance,
                source_name=f.source_name,
                metadata=f.metadata,
            )
        else:
            comp_fields[fname] = f
    return comp_pts, comp_polys, comp_lines, comp_fields, n_pts, remap, comp_orig_node_ids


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

    extra_group_pts = _collect_group_point_indices(dataset.groups)
    first_remap: np.ndarray | None = None
    first_orig_n_pts: int | None = None
    timesteps_meta: list[dict[str, Any]] = []
    for ts_i, ts in enumerate(dataset.timesteps):
        pts_arr, polys_arr, lines_arr, fields_map, orig_n_pts, remap, orig_node_ids = _compact_timestep_surface(
            ts, extra_group_pts
        )
        if ts_i == 0 and remap is not None and orig_n_pts is not None:
            first_remap = remap
            first_orig_n_pts = orig_n_pts
        pts_ref = append_array(pts_arr.astype("<f4", copy=False), np.dtype("<f4"))
        polys_ref = append_array(polys_arr.astype("<u4", copy=False), np.dtype("<u4"))
        lines_ref = append_array(lines_arr.astype("<u4", copy=False), np.dtype("<u4"))
        orig_node_ref = (
            append_array(np.asarray(orig_node_ids, dtype="<u4"), np.dtype("<u4"))
            if orig_node_ids is not None and len(orig_node_ids) == int(pts_arr.shape[0]) and len(orig_node_ids) > 0
            else None
        )
        orig_cell_ref = (
            append_array(np.asarray(ts.original_cell_ids, dtype="<u4"), np.dtype("<u4"))
            if ts.original_cell_ids is not None and len(ts.original_cell_ids) == ts.num_surface_cells and len(ts.original_cell_ids) > 0
            else None
        )

        fields_meta: list[dict[str, Any]] = []
        for f in fields_map.values():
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

        if pts_arr.size == 0:
            bounds = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        else:
            mn = np.min(pts_arr, axis=0)
            mx = np.max(pts_arr, axis=0)
            bounds = [float(mn[0]), float(mx[0]), float(mn[1]), float(mx[1]), float(mn[2]), float(mx[2])]

        ts_meta = dict(ts.metadata)
        if orig_n_pts is not None:
            ts_meta["uncompactedNumPoints"] = orig_n_pts

        # Serialize ELGA Gauss point clouds into FWB1 binary buffers instead of JSON float lists
        raw_clouds = ts_meta.get("elgaClouds")
        if isinstance(raw_clouds, dict) and raw_clouds:
            bin_clouds: dict[str, Any] = {}
            for ck, cv in raw_clouds.items():
                if not isinstance(cv, dict):
                    continue
                c_pts = np.asarray(cv.get("points", ()), dtype=np.float32).reshape(-1)
                c_vals = np.asarray(cv.get("values", ()), dtype=np.float32).reshape(-1)
                bin_clouds[ck] = {
                    "label": cv.get("label", ck),
                    "nga": int(cv.get("nga", 1)),
                    "numPoints": int(cv.get("numPoints", c_pts.size // 3)),
                    "pointsBuffer": append_array(c_pts.astype("<f4", copy=False), np.dtype("<f4")),
                    "valuesBuffer": append_array(c_vals.astype("<f4", copy=False), np.dtype("<f4")),
                }
            ts_meta["elgaClouds"] = bin_clouds

        timesteps_meta.append(
            {
                "index": ts.step_index,
                "timeValue": ts.time_value,
                "label": ts.label,
                "numPoints": int(pts_arr.shape[0]),
                "numSurfaceCells": ts.num_surface_cells,
                "numVolumeCells": ts.num_volume_cells,
                "cellTypesSummary": ts.cell_types_summary,
                "bounds": bounds,
                "pointsBuffer": pts_ref,
                "polysBuffer": polys_ref,
                "linesBuffer": lines_ref,
                **({"originalNodeIdsBuffer": orig_node_ref} if orig_node_ref is not None else {}),
                **({"originalCellIdsBuffer": orig_cell_ref} if orig_cell_ref is not None else {}),
                "fields": fields_meta,
                "metadata": ts_meta,
            }
        )

    encoded_groups = (
        _remap_groups(dataset.groups, first_remap, first_orig_n_pts)
        if first_remap is not None and first_orig_n_pts is not None
        else dataset.groups
    )

    header_obj = {
        "version": 1,
        "sourcePath": dataset.source_path,
        "format": dataset.format_name,
        "solverHint": dataset.solver_hint,
        "coordinateSystem": dataset.coordinate_system,
        "groups": encoded_groups,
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
