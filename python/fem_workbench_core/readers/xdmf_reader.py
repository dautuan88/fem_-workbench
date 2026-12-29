"""FEniCSx / DOLFINx XDMF + HDF5 reader supporting static and temporal Grid collections."""

from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np

if TYPE_CHECKING:
    import h5py

from ..derived import append_derived_von_mises
from ..groups import extract_vtk_style_groups
from ..schema import FemDataset, FemField, FemTimeStep
from ..surface import _prepare_flat_cell_arrays, extract_surface_and_wireframe, extract_surface_and_wireframe_flat

_XDMF_TO_VTK: dict[str, tuple[int, int]] = {
    "polyvertex": (1, 1),
    "polyline": (3, 2),
    "triangle": (5, 3),
    "quadrilateral": (9, 4),
    "tetrahedron": (10, 4),
    "hexahedron": (12, 8),
    "wedge": (13, 6),
    "pyramid": (14, 5),
    "edge_3": (21, 3),
    "triangle_6": (22, 6),
    "tri_6": (22, 6),
    "quadrilateral_8": (23, 8),
    "quad_8": (23, 8),
    "quadrilateral_9": (28, 9),
    "quad_9": (28, 9),
    "tetrahedron_10": (24, 10),
    "tet_10": (24, 10),
    "pyramid_13": (27, 13),
    "wedge_15": (26, 15),
    "wedge_18": (32, 18),
    "hexahedron_20": (25, 20),
    "hex_20": (25, 20),
    "hexahedron_24": (33, 24),
    "hex_24": (33, 24),
    "hexahedron_27": (29, 27),
    "hex_27": (29, 27),
}

_XDMF_MIXED_CODE_TO_VTK: dict[int, tuple[int, int]] = {
    1: (1, 1),
    2: (3, 2),
    4: (5, 3),
    5: (9, 4),
    6: (10, 4),
    7: (13, 6),
    8: (12, 8),
    9: (14, 5),
    34: (21, 3),
    35: (28, 9),
    36: (22, 6),
    37: (23, 8),
    38: (24, 10),
    39: (27, 13),
    40: (26, 15),
    41: (32, 18),
    48: (25, 20),
    49: (33, 24),
    50: (29, 27),
}


def _load_data_item(
    elem: ET.Element,
    base_dir: Path,
    h5_cache: dict[Path, h5py.File],
) -> np.ndarray:
    fmt = elem.attrib.get("Format", "XML").upper()
    dims_str = elem.attrib.get("Dimensions", "").strip()
    dims = tuple(int(x) for x in dims_str.split()) if dims_str else None
    text = (elem.text or "").strip()

    if fmt == "HDF":
        if ":" not in text:
            raise ValueError(f"Expected 'file.h5:/dataset' in HDF DataItem, got: {text}")
        rel_h5, h5_path = text.split(":", 1)
        h5_file_path = (base_dir / rel_h5).resolve()
        if h5_file_path not in h5_cache:
            try:
                import h5py
            except ImportError as exc:
                raise ImportError(
                    "Reading HDF5-backed .xdmf files requires 'h5py'. Install it with `pip install h5py`."
                ) from exc
            h5_cache[h5_file_path] = h5py.File(str(h5_file_path), "r")
        arr = np.asarray(h5_cache[h5_file_path][h5_path][:])
    elif fmt == "XML":
        num_type = elem.attrib.get("NumberType", "Float").lower()
        dtype = np.int64 if "int" in num_type else np.float32
        arr = np.fromstring(text, sep=" ", dtype=dtype)
        if dims is not None and arr.size == int(np.prod(dims)):
            arr = arr.reshape(dims)
    else:
        raise ValueError(f"Unsupported XDMF DataItem format: {fmt}")

    if dims is not None and arr.shape != dims and arr.size == int(np.prod(dims)):
        arr = arr.reshape(dims)
    return arr


def _parse_grid(
    grid: ET.Element,
    base_dir: Path,
    h5_cache: dict[Path, h5py.File],
    step_idx: int,
    warnings: list[str],
    cached_geom: tuple[np.ndarray, list[tuple[int, np.ndarray]], tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int]] | None = None,
    include_volume: bool = True,
) -> tuple[
    FemTimeStep,
    tuple[np.ndarray, list[tuple[int, np.ndarray]], tuple[np.ndarray, np.ndarray, np.ndarray, dict[str, int], int, int]],
    list[dict[str, Any]],
]:
    time_elem = grid.find("Time")
    tval = float(time_elem.attrib.get("Value", step_idx)) if time_elem is not None else float(step_idx)

    geom_elem = grid.find("Geometry")
    topo_elem = grid.find("Topology")

    if geom_elem is not None and topo_elem is not None:
        di = geom_elem.find("DataItem")
        if di is None:
            raise ValueError("XDMF <Geometry> missing <DataItem>")
        pts = np.asarray(_load_data_item(di, base_dir, h5_cache), dtype=np.float32)
        if pts.ndim == 1:
            gtype = geom_elem.attrib.get("GeometryType", "XYZ").upper()
            ncols = 2 if gtype == "XY" else 3
            pts = pts.reshape(-1, ncols)
        if pts.shape[1] == 2:
            pts = np.column_stack([pts, np.zeros(pts.shape[0], dtype=np.float32)])

        topo_di = topo_elem.find("DataItem")
        if topo_di is None:
            raise ValueError("XDMF <Topology> missing <DataItem>")
        topo_arr = np.asarray(_load_data_item(topo_di, base_dir, h5_cache), dtype=np.int64)
        ttype = topo_elem.attrib.get("TopologyType", "").strip().lower()

        cells: list[tuple[int, np.ndarray]] = []
        poly_faces: np.ndarray | None = None
        poly_face_offsets: np.ndarray | None = None
        if ttype == "mixed":
            flat = topo_arr.reshape(-1)
            k = 0
            p_face_vals: list[int] = []
            p_face_map: dict[int, int] = {}
            while k < len(flat):
                code = int(flat[k])
                k += 1
                if code == 3:
                    nv = int(flat[k]) if k < len(flat) else 0
                    k += 1
                    cells.append((7, flat[k : k + nv]))
                    k += nv
                    continue
                if code == 16:
                    n_faces = int(flat[k]) if k < len(flat) else 0
                    k += 1
                    p_face_vals.append(n_faces)
                    uniq: list[int] = []
                    seen: set[int] = set()
                    for _ in range(n_faces):
                        if k >= len(flat):
                            break
                        nv = int(flat[k])
                        k += 1
                        p_face_vals.append(nv)
                        for _ in range(nv):
                            if k >= len(flat):
                                break
                            v = int(flat[k])
                            k += 1
                            p_face_vals.append(v)
                            if v not in seen:
                                seen.add(v)
                                uniq.append(v)
                    p_face_map[len(cells)] = len(p_face_vals)
                    cells.append((42, np.asarray(uniq, dtype=np.int64)))
                    continue
                vtype, n_nodes = _XDMF_MIXED_CODE_TO_VTK.get(code, (7, 3))
                cells.append((vtype, flat[k : k + n_nodes]))
                k += n_nodes
            if p_face_vals:
                poly_faces = np.asarray(p_face_vals, dtype=np.int64)
                poly_face_offsets = np.full((len(cells),), -1, dtype=np.int64)
                for ci, foff in p_face_map.items():
                    poly_face_offsets[ci] = foff
        elif ttype == "polygon":
            npe = int(topo_elem.attrib.get("NodesPerElement", "0") or 0) or (topo_arr.shape[1] if topo_arr.ndim >= 2 else 0)
            if npe < 3:
                raise ValueError("XDMF Polygon topology missing NodesPerElement >= 3")
            if topo_arr.ndim == 1:
                topo_arr = topo_arr.reshape(-1, npe)
            for row in topo_arr:
                cells.append((7, row))
        elif ttype == "polyhedron":
            flat = topo_arr.reshape(-1)
            k = 0
            p_face_vals = []
            p_face_offs: list[int] = []
            while k < len(flat):
                n_faces = int(flat[k])
                k += 1
                p_face_vals.append(n_faces)
                uniq = []
                seen = set()
                for _ in range(n_faces):
                    if k >= len(flat):
                        break
                    nv = int(flat[k])
                    k += 1
                    p_face_vals.append(nv)
                    for _ in range(nv):
                        if k >= len(flat):
                            break
                        v = int(flat[k])
                        k += 1
                        p_face_vals.append(v)
                        if v not in seen:
                            seen.add(v)
                            uniq.append(v)
                p_face_offs.append(len(p_face_vals))
                cells.append((42, np.asarray(uniq, dtype=np.int64)))
            poly_faces = np.asarray(p_face_vals, dtype=np.int64)
            poly_face_offsets = np.asarray(p_face_offs, dtype=np.int64)
        else:
            vtype, n_nodes = _XDMF_TO_VTK.get(ttype, (5, 3))
            if topo_arr.ndim == 1:
                topo_arr = topo_arr.reshape(-1, n_nodes)
            for row in topo_arr:
                cells.append((vtype, row))
        if poly_faces is not None and poly_face_offsets is not None:
            prepared = _prepare_flat_cell_arrays(cells)
            if prepared is not None:
                surf_tuple = extract_surface_and_wireframe_flat(
                    *prepared, poly_faces=poly_faces, poly_face_offsets=poly_face_offsets
                )
            else:
                surf_tuple = extract_surface_and_wireframe(cells)
        else:
            surf_tuple = extract_surface_and_wireframe(cells)
        cached_geom = (pts, cells, surf_tuple)
    elif cached_geom is not None:
        pts, cells, surf_tuple = cached_geom
    else:
        raise ValueError("XDMF Grid missing Geometry/Topology")

    polys, lines, surf_to_cell, summary, num_vol, num_surf = surf_tuple
    fields: dict[str, FemField] = {}
    raw_vol_cell_fields: dict[str, np.ndarray] = {}
    raw_pt_groups_src: dict[str, np.ndarray] = {}
    raw_cell_groups_src: dict[str, np.ndarray] = {}

    for attr in grid.findall("Attribute"):
        name = attr.attrib.get("Name", "Field")
        center = attr.attrib.get("Center", "Node").lower()
        assoc = "cell" if center == "cell" else "point"
        di = attr.find("DataItem")
        if di is None:
            continue
        raw_loaded = _load_data_item(di, base_dir, h5_cache)
        if assoc == "point":
            raw_pt_groups_src[name] = raw_loaded
        else:
            raw_cell_groups_src[name] = raw_loaded
        arr = np.asarray(raw_loaded, dtype=np.float32)
        if assoc == "cell" and len(surf_to_cell) > 0 and arr.shape[0] == len(cells):
            raw_vol_cell_fields[name] = arr
            arr = arr[surf_to_cell]
        fields[name] = FemField(
            name=name,
            association=assoc,  # type: ignore[arg-type]
            data=arr,
            provenance="raw",
            source_name=name,
        )

    grid_groups: list[dict[str, Any]] = []
    if step_idx == 0:
        prep = _prepare_flat_cell_arrays(cells)
        if prep is not None:
            grid_groups = extract_vtk_style_groups(
                pts,
                prep[0],
                prep[1],
                prep[2],
                surf_to_cell,
                polys,
                lines,
                raw_pt_groups_src,
                raw_cell_groups_src,
            )

    append_derived_von_mises(
        fields,
        raw_vol_cell_fields if include_volume else None,
        warnings,
        name_keywords=("stress", "sigm"),
    )

    if include_volume and cells:
        vol_conn: np.ndarray | None = np.concatenate([c[1] for c in cells]).astype(np.int64)
        vol_types: np.ndarray | None = np.asarray([c[0] for c in cells], dtype=np.int32)
        vol_offsets: np.ndarray | None = np.cumsum([len(c[1]) for c in cells], dtype=np.int64)
    elif include_volume:
        vol_conn = np.zeros((0,), dtype=np.int64)
        vol_types = np.zeros((0,), dtype=np.int32)
        vol_offsets = np.zeros((0,), dtype=np.int64)
    else:
        vol_conn = None
        vol_types = None
        vol_offsets = None

    ts = FemTimeStep(
        step_index=step_idx,
        time_value=tval,
        label=f"t = {tval:g}",
        points=pts,
        polys=polys,
        lines=lines,
        fields=fields,
        num_volume_cells=num_vol,
        num_surface_cells=num_surf,
        cell_types_summary=summary,
        volume_points=pts if include_volume else None,
        volume_connectivity=vol_conn,
        volume_cell_types=vol_types,
        volume_offsets=vol_offsets,
        raw_volume_cell_fields=raw_vol_cell_fields if include_volume else {},
        surface_to_volume_cell=surf_to_cell,
    )
    return ts, cached_geom, grid_groups


def read_xdmf(path: str | Path, include_volume: bool = True) -> FemDataset:
    """Read an .xdmf / .xmf file with linked HDF5 data into FemDataset."""
    p = Path(path)
    root = ET.fromstring(p.read_text(encoding="utf-8", errors="replace"))
    domain = root.find("Domain")
    if domain is None:
        raise ValueError(f"Missing <Domain> in {p}")

    h5_cache: dict[Path, h5py.File] = {}
    timesteps: list[FemTimeStep] = []
    warnings: list[str] = []
    xdmf_groups: list[dict[str, Any]] = []
    cached_geom: tuple[np.ndarray, list[tuple[int, np.ndarray]]] | None = None

    try:
        top_grids = domain.findall("Grid")
        for g in top_grids:
            gtype = g.attrib.get("GridType", "Uniform")
            if gtype == "Collection":
                sub_grids = g.findall("Grid")
                for sub in sub_grids:
                    ts, cached_geom, g_grps = _parse_grid(
                        sub, p.parent, h5_cache, len(timesteps), warnings, cached_geom, include_volume=include_volume
                    )
                    if g_grps and not xdmf_groups:
                        xdmf_groups = g_grps
                    timesteps.append(ts)
            else:
                ts, cached_geom, g_grps = _parse_grid(
                    g, p.parent, h5_cache, len(timesteps), warnings, cached_geom, include_volume=include_volume
                )
                if g_grps and not xdmf_groups:
                    xdmf_groups = g_grps
                timesteps.append(ts)
    finally:
        for h5f in h5_cache.values():
            try:
                h5f.close()
            except Exception as exc:
                warnings.append(f"Failed to close HDF5 handle cleanly: {exc}")

    if not timesteps:
        raise ValueError(f"No readable <Grid> elements in {p}")

    return FemDataset(
        source_path=str(p),
        format_name="xdmf",
        solver_hint="fenicsx",
        groups=xdmf_groups,
        timesteps=timesteps,
        warnings=warnings,
    )
