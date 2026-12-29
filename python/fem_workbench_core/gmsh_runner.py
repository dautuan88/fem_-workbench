"""Gmsh Desktop-style Python engine: execute .geo or Python gmsh scripts, mesh 1D/2D/3D, inspect quality & CAD entities, and export."""

from __future__ import annotations

import runpy
import sys
from pathlib import Path
from typing import Any

import numpy as np

from .quality import compute_element_qualities
from .schema import FemDataset, FemField, FemTimeStep
from .surface import extract_surface_and_wireframe

# Reverse map from Gmsh element type id -> VTK type
_GMSH_TO_VTK: dict[int, int] = {
    1: 3, 2: 5, 3: 9, 4: 10, 5: 12, 6: 13, 7: 14,
    8: 21, 9: 22, 10: 28, 11: 24, 12: 29, 13: 32, 14: 27,
    15: 1, 16: 23, 17: 25, 18: 26, 19: 27,
    20: 69, 21: 69, 22: 69, 23: 69, 24: 69, 25: 69,
    26: 35, 27: 68, 28: 68,
    29: 71, 30: 71, 31: 71,
    36: 70, 37: 70, 38: 70,
    90: 73, 91: 73, 92: 72, 93: 72,
}


def run_gmsh_workflow(
    script_or_geo_path: str | Path,
    mesh_dim: int | None = None,
    refine_steps: int = 0,
    recombine: bool = False,
    element_order: int = 1,
    size_factor: float | None = None,
    algo_2d: int | None = None,
    algo_3d: int | None = None,
    smooth_steps: int = 0,
    curvature_adapt: bool = False,
    optimize_method: str | None = None,
    export_path: str | Path | None = None,
    msh_version_2: bool = False,
    include_volume: bool = True,
) -> FemDataset:
    """Load a .geo/.brep/.step or execute a Python gmsh script, extract CAD + Mesh + Quality into FemDataset."""
    try:
        import gmsh  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "Gmsh Python API ('gmsh') is not installed in the selected Python environment. "
            "Install `pip install gmsh` inside your FEM virtual environment or select an environment with gmsh."
        ) from exc

    p = Path(script_or_geo_path).resolve()
    if not p.exists():
        raise FileNotFoundError(f"Gmsh file not found: {p}")

    ext = p.suffix.lower()
    already_init = gmsh.isInitialized()
    if already_init:
        gmsh.clear()
    else:
        gmsh.initialize()

    orig_finalize = gmsh.finalize
    orig_fltk_run = gmsh.fltk.run if hasattr(gmsh, "fltk") else None
    orig_argv = list(sys.argv)
    # Prevent a user Python gmsh script from destroying the active gmsh model before we inspect it
    gmsh.finalize = lambda: None  # type: ignore[method-assign]
    if hasattr(gmsh, "fltk"):
        gmsh.fltk.run = lambda *a, **kw: None  # type: ignore[method-assign]

    try:
        gmsh.option.setNumber("General.Terminal", 1)

        def _load_gmsh_source() -> None:
            if ext == ".py":
                sys.argv = [str(p)]
                runpy.run_path(str(p), run_name="__main__")
            else:
                gmsh.open(str(p))

        def _apply_mesh_options(recombine_all: bool, subdiv_algo: int) -> None:
            gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", 20 if curvature_adapt else 0)
            gmsh.option.setNumber("Mesh.Smoothing", int(smooth_steps) if smooth_steps > 0 else 1)
            gmsh.option.setNumber("Mesh.MeshSizeFactor", float(size_factor) if size_factor is not None else 1.0)
            if algo_2d is not None:
                gmsh.option.setNumber("Mesh.Algorithm", int(algo_2d))
            if algo_3d is not None:
                gmsh.option.setNumber("Mesh.Algorithm3D", int(algo_3d))
            gmsh.option.setNumber("Mesh.RecombineAll", 1 if recombine_all else 0)
            gmsh.option.setNumber("Mesh.SubdivisionAlgorithm", subdiv_algo)

        _load_gmsh_source()

        # Track whether interactive meshing options were requested so an already-meshed .py script re-meshes cleanly
        has_custom_remesh = (
            mesh_dim is not None
            or recombine
            or curvature_adapt
            or smooth_steps > 0
            or (size_factor is not None and abs(float(size_factor) - 1.0) > 1e-9)
            or algo_2d is not None
            or algo_3d is not None
        )

        entities = gmsh.model.getEntities()
        max_cad_dim = max((e[0] for e in entities), default=0)
        target_dim = int(mesh_dim) if (mesh_dim is not None and mesh_dim >= 0) else max_cad_dim
        _etypes, etags, _ = gmsh.model.mesh.getElements()
        existing_elems = sum(len(t) for t in etags)

        export_warnings: list[str] = []
        if target_dim > 0 and (has_custom_remesh or existing_elems == 0):
            if has_custom_remesh:
                gmsh.model.mesh.clear()
            if recombine and target_dim >= 3:
                # Generate valid 3D tetrahedral mesh first, then subdivide cleanly into conformal all-hexahedra (SubdivisionAlgorithm=2)
                # avoiding C++ Delaunay/TetGen PLC intersections caused by unstructured recombined quads.
                _apply_mesh_options(False, 0)
                gmsh.model.mesh.generate(target_dim)
                gmsh.option.setNumber("Mesh.SubdivisionAlgorithm", 2)
                gmsh.model.mesh.refine()
                gmsh.option.setNumber("Mesh.SubdivisionAlgorithm", 0)
                export_warnings.append(
                    "Generated conformal all-hexahedra 3D mesh via Gmsh SubdivisionAlgorithm=2."
                )
            else:
                _apply_mesh_options(recombine and target_dim < 3, 0)
                gmsh.model.mesh.generate(target_dim)

        if smooth_steps > 0:
            gmsh.model.mesh.optimize("Laplace2D")

        for _ in range(max(0, refine_steps)):
            gmsh.model.mesh.refine()

        if element_order > 1:
            gmsh.model.mesh.setOrder(int(element_order))

        if optimize_method and optimize_method != "none":
            gmsh.model.mesh.optimize(str(optimize_method))

        if export_path is not None:
            exp_p = Path(export_path)
            exp_p.parent.mkdir(parents=True, exist_ok=True)
            exp_ext = exp_p.suffix.lower()
            if exp_ext == ".vtu":
                ds_tmp = _extract_active_gmsh_dataset(gmsh, p)
                from .converters import _timestep_to_vtu_xml

                exp_p.write_text(_timestep_to_vtu_xml(ds_tmp.timesteps[0]), encoding="utf-8")
            elif exp_ext in (".msh", ".med", ".inp", ".stl", ".vtk"):
                if exp_ext == ".msh" and msh_version_2:
                    gmsh.option.setNumber("Mesh.MshFileVersion", 2.2)
                gmsh.write(str(exp_p))
                if exp_ext == ".med":
                    med_ver_tuple: tuple[int, int, int] | None = None
                    try:
                        import h5py  # type: ignore

                        with h5py.File(str(exp_p), "r") as hf:
                            if "INFOS_GENERALES" in hf:
                                ig = hf["INFOS_GENERALES"].attrs
                                med_ver_tuple = (
                                    int(ig.get("MAJ", 0)),
                                    int(ig.get("MIN", 0)),
                                    int(ig.get("REL", 0)),
                                )
                    except Exception:
                        med_ver_tuple = None
                    if med_ver_tuple and med_ver_tuple[0] >= 5:
                        export_warnings.append(
                            f"Exported MED file version {med_ver_tuple[0]}.{med_ver_tuple[1]}.{med_ver_tuple[2]} "
                            f"(Gmsh {getattr(gmsh, 'GMSH_API_VERSION', '5.x')}); Code_Aster <=18.2 links MED 4.2 and rejects MED >=5. "
                            "For Code_Aster, export Legacy .msh (v2.2) and load via PRE_GMSH."
                        )
            else:
                raise ValueError(
                    f"Unsupported Gmsh export format '{exp_ext}'. Supported: .msh, .med, .vtu, .inp, .stl, .vtk"
                )

        ds_out = _extract_active_gmsh_dataset(gmsh, p, include_volume=include_volume)
        if export_warnings:
            ds_out.warnings = list(dict.fromkeys([*ds_out.warnings, *export_warnings]))
        return ds_out
    finally:
        sys.argv = orig_argv
        gmsh.finalize = orig_finalize  # type: ignore[method-assign]
        if orig_fltk_run is not None and hasattr(gmsh, "fltk"):
            gmsh.fltk.run = orig_fltk_run  # type: ignore[method-assign]
        if not already_init and gmsh.isInitialized():
            gmsh.finalize()


def _extract_active_gmsh_dataset(gmsh: Any, source_path: Path, include_volume: bool = True) -> FemDataset:
    """Extract CAD entities, Physical Groups, 1D/2D/3D mesh, and Gmsh native element qualities."""
    node_tags, node_coords, _ = gmsh.model.mesh.getNodes()
    tag_to_idx = {int(t): idx for idx, t in enumerate(node_tags)}
    pts = (
        np.asarray(node_coords, dtype=np.float32).reshape(-1, 3)
        if len(node_tags) > 0
        else np.zeros((0, 3), dtype=np.float32)
    )

    # Physical group lookup: (dim, entity_tag) -> physical_tag
    groups: list[dict[str, Any]] = []
    entity_to_phys: dict[tuple[int, int], int] = {}
    dim_labels = {0: "Point", 1: "Curve", 2: "Surface", 3: "Volume"}

    for dim, ptag in gmsh.model.getPhysicalGroups():
        pname = gmsh.model.getPhysicalName(dim, ptag) or f"Physical_{dim_labels.get(dim, dim)}_{ptag}"
        ent_tags = gmsh.model.getEntitiesForPhysicalGroup(dim, ptag)
        for et in ent_tags:
            entity_to_phys[(int(dim), int(et))] = int(ptag)
        field_name = (
            "Gmsh_PhysicalID"
            if int(dim) == 3
            else ("Gmsh_SurfacePhysicalID" if int(dim) == 2 else None)
        )
        groups.append(
            {
                "category": dim_labels.get(int(dim), f"Dim{dim}"),
                "name": pname,
                "familyId": int(ptag),
                "dim": int(dim),
                "fieldName": field_name,
                "entities": [int(e) for e in ent_tags],
            }
        )

    # CAD Entities inventory & CAD curve wireframe lines
    cad_entities: list[dict[str, Any]] = []
    cad_curve_lines: list[int] = []
    cad_points: list[dict[str, Any]] = []

    for edim, etag in gmsh.model.getEntities():
        bbox = gmsh.model.getBoundingBox(edim, etag)
        cad_entities.append(
            {
                "dim": int(edim),
                "tag": int(etag),
                "physicalId": entity_to_phys.get((int(edim), int(etag)), 0),
                "bounds": [float(v) for v in bbox],
                "center": [
                    0.5 * (float(bbox[0]) + float(bbox[3])),
                    0.5 * (float(bbox[1]) + float(bbox[4])),
                    0.5 * (float(bbox[2]) + float(bbox[5])),
                ],
            }
        )
        if edim == 0:
            cad_points.append({"tag": int(etag), "xyz": [float(bbox[0]), float(bbox[1]), float(bbox[2])]})
        elif edim == 1:
            # Grab 1D mesh nodes on curve if meshed, else sample CAD curve points
            c_ntags, _, _ = gmsh.model.mesh.getNodes(1, etag, includeBoundary=True)
            if len(c_ntags) >= 2:
                for k in range(len(c_ntags) - 1):
                    a = tag_to_idx.get(int(c_ntags[k]))
                    b = tag_to_idx.get(int(c_ntags[k + 1]))
                    if a is not None and b is not None:
                        cad_curve_lines.extend((2, a, b))

    # Extract mesh elements per entity so PhysicalID & EntityTag are preserved accurately
    render_cells: list[tuple[int, np.ndarray]] = []
    phys_tags: list[int] = []
    ent_tags_list: list[int] = []
    sicn_vals: list[float] = []
    gamma_vals: list[float] = []
    gmsh_sicn_valid = True
    gmsh_gamma_valid = True
    warnings: list[str] = []
    surface_face_phys: dict[tuple[int, ...], int] = {}
    surface_face_tag: dict[tuple[int, ...], int] = {}

    all_entities = gmsh.model.getEntities()
    max_elem_dim = 0
    for edim, etag in all_entities:
        etypes, _, _ = gmsh.model.mesh.getElements(edim, etag)
        if len(etypes) > 0:
            max_elem_dim = max(max_elem_dim, int(edim))

    # Build lookup of ALL 2D CAD Surface face keys -> Surface Tag & Surface Physical ID
    for edim, etag in all_entities:
        if int(edim) != 2:
            continue
        sptag = entity_to_phys.get((2, int(etag)), 0)
        etypes, _, node_tag_blocks = gmsh.model.mesh.getElements(2, etag)
        for etype, ntags_arr in zip(etypes, node_tag_blocks):
            _name, _d, _order, n_per_el, *_ = gmsh.model.mesh.getElementProperties(int(etype))
            if n_per_el < 3:
                continue
            conn2d = np.array([tag_to_idx[int(v)] for v in ntags_arr], dtype=np.int64).reshape(-1, n_per_el)
            n_corner = 3 if int(etype) in (2, 9) else (4 if int(etype) in (3, 10, 16) else n_per_el)
            for row in conn2d:
                fkey = tuple(sorted(int(v) for v in row[:n_corner]))
                surface_face_tag[fkey] = int(etag)
                if sptag != 0:
                    surface_face_phys[fkey] = sptag

    target_dim = 3 if max_elem_dim == 3 else max_elem_dim
    for edim, etag in all_entities:
        if int(edim) != target_dim and not (target_dim == 0 and int(edim) == 0):
            continue
        etypes, elem_tag_blocks, node_tag_blocks = gmsh.model.mesh.getElements(edim, etag)
        ptag = entity_to_phys.get((int(edim), int(etag)), 0)
        for etype, etags_arr, node_tag_blocks_i in zip(etypes, elem_tag_blocks, node_tag_blocks):
            vtype = _GMSH_TO_VTK.get(int(etype), 7)
            _name, _d, _order, n_per_el, *_ = gmsh.model.mesh.getElementProperties(int(etype))
            n_elems = len(etags_arr)
            if n_elems == 0:
                continue
            conn = np.array([tag_to_idx[int(v)] for v in node_tag_blocks_i], dtype=np.int64).reshape(n_elems, n_per_el)
            for row in conn:
                render_cells.append((vtype, row))
                phys_tags.append(ptag)
                ent_tags_list.append(int(etag))
            if int(edim) >= 2:
                try:
                    quals = gmsh.model.mesh.getElementQualities(etags_arr, "minSICN")
                    sicn_vals.extend(float(q) for q in quals)
                except Exception as exc:
                    gmsh_sicn_valid = False
                    warnings.append(f"Gmsh native minSICN unavailable for entity ({edim},{etag}): {exc}; using analytical quality.")
                try:
                    gquals = gmsh.model.mesh.getElementQualities(etags_arr, "gamma")
                    gamma_vals.extend(float(q) for q in gquals)
                except Exception as exc:
                    gmsh_gamma_valid = False
                    warnings.append(f"Gmsh native gamma quality unavailable for entity ({edim},{etag}): {exc}")
            else:
                gmsh_sicn_valid = False
                gmsh_gamma_valid = False

    polys, lines, surf_to_cell, summary, num_vol, num_surf = extract_surface_and_wireframe(render_cells)
    if cad_curve_lines:
        lines = np.concatenate([lines, np.asarray(cad_curve_lines, dtype=np.uint32)])

    # Map CAD Surface Entity Tags & Physical Surface IDs onto each extracted outer boundary polygon
    surf_phys_arr = np.zeros(num_surf, dtype=np.float32)
    surf_tag_arr = np.zeros(num_surf, dtype=np.float32)
    if (surface_face_phys or surface_face_tag) and len(polys) > 0:
        p_idx = 0
        s_idx = 0
        while p_idx < len(polys):
            n = int(polys[p_idx])
            face_key = tuple(sorted(int(v) for v in polys[p_idx + 1 : p_idx + 1 + n]))
            surf_phys_arr[s_idx] = float(surface_face_phys.get(face_key, 0))
            surf_tag_arr[s_idx] = float(surface_face_tag.get(face_key, 0))
            p_idx += 1 + n
            s_idx += 1

    # Update fieldName, kind, and explicit cell/line/node indices on groups accurately based on target_dim
    phys_arr_full = np.asarray(phys_tags, dtype=np.float32) if phys_tags else np.zeros((0,), dtype=np.float32)
    mapped_phys_arr = phys_arr_full[surf_to_cell] if len(surf_to_cell) > 0 else phys_arr_full
    for g in groups:
        gdim = int(g.get("dim", 0))
        ptag = int(g.get("familyId", 0))
        if gdim == 3 and target_dim == 3:
            g["fieldName"] = "Gmsh_PhysicalID"
            g["kind"] = "element"
            s_idx = np.flatnonzero(mapped_phys_arr == ptag).astype(int).tolist()
            g["surfaceCellIndices"] = s_idx
            g["count"] = len(s_idx)
        elif gdim == 2:
            g["fieldName"] = "Gmsh_SurfacePhysicalID" if target_dim == 3 else "Gmsh_PhysicalID"
            g["kind"] = "element"
            src_arr = surf_phys_arr if target_dim == 3 else mapped_phys_arr
            s_idx = np.flatnonzero(src_arr == ptag).astype(int).tolist()
            g["surfaceCellIndices"] = s_idx
            g["count"] = len(s_idx)
        elif gdim == 1:
            g["fieldName"] = None
            g["kind"] = "line"
            l_segs: list[int] = []
            n_set: set[int] = set()
            for et in g.get("entities", []):
                etypes, _, nblocks = gmsh.model.mesh.getElements(1, int(et))
                for _et, n_arr in zip(etypes, nblocks):
                    _nm, _d, _o, npe, *_ = gmsh.model.mesh.getElementProperties(int(_et))
                    if npe >= 2 and len(n_arr) >= 2:
                        mat = np.array([tag_to_idx[int(v)] for v in n_arr], dtype=np.int64).reshape(-1, npe)
                        for row in mat:
                            a, b = int(row[0]), int(row[1])
                            l_segs.extend((2, a, b))
                            n_set.update((a, b))
            g["lineSegments"] = l_segs
            g["nodeIndices"] = sorted(n_set)
            g["count"] = len(l_segs) // 3
        else:
            g["fieldName"] = None
            g["kind"] = "node"
            n_set = set()
            for et in g.get("entities", []):
                c_ntags, _, _ = gmsh.model.mesh.getNodes(0, int(et), includeBoundary=True)
                for nt in c_ntags:
                    idx_n = tag_to_idx.get(int(nt))
                    if idx_n is not None:
                        n_set.add(idx_n)
            g["nodeIndices"] = sorted(n_set)
            g["count"] = len(n_set)

    q_res = compute_element_qualities(pts, render_cells)
    ar_raw = np.asarray(q_res["aspect_ratio"], dtype=np.float32)
    sicn_raw = (
        np.asarray(sicn_vals, dtype=np.float32)
        if gmsh_sicn_valid and len(sicn_vals) == len(render_cells)
        else np.asarray(q_res["sicn"], dtype=np.float32)
    )
    q_stats = dict(q_res["stats"])  # type: ignore[arg-type]
    if sicn_raw.size > 0:
        q_stats["sicnMin"] = float(np.min(sicn_raw))
        q_stats["sicnMean"] = float(np.mean(sicn_raw))
        q_stats["sicnMax"] = float(np.max(sicn_raw))
        q_stats["invertedCount"] = int(np.sum(sicn_raw < 0.0))

    fields: dict[str, FemField] = {}
    raw_vol_fields: dict[str, np.ndarray] = {}

    if len(render_cells) > 0:
        phys_arr = np.asarray(phys_tags, dtype=np.float32)
        ent_arr = np.asarray(ent_tags_list, dtype=np.float32)
        mapped_sicn = sicn_raw[surf_to_cell] if len(surf_to_cell) > 0 else sicn_raw
        mapped_ar = ar_raw[surf_to_cell] if len(surf_to_cell) > 0 else ar_raw
        mapped_phys = phys_arr[surf_to_cell] if len(surf_to_cell) > 0 else phys_arr
        mapped_ent = ent_arr[surf_to_cell] if len(surf_to_cell) > 0 else ent_arr

        fields["Quality_SICN"] = FemField(
            name="Quality_SICN", association="cell", data=mapped_sicn, component_names=["SICN"], provenance="derived"
        )
        if gmsh_gamma_valid and len(gamma_vals) == len(render_cells):
            gamma_raw = np.asarray(gamma_vals, dtype=np.float32)
            mapped_gamma = gamma_raw[surf_to_cell] if len(surf_to_cell) > 0 else gamma_raw
            q_stats["gammaMin"] = float(np.min(gamma_raw))
            q_stats["gammaMean"] = float(np.mean(gamma_raw))
            fields["Quality_Gamma"] = FemField(
                name="Quality_Gamma", association="cell", data=mapped_gamma, component_names=["Gamma"], provenance="derived"
            )
            raw_vol_fields["Quality_Gamma"] = gamma_raw
        fields["Quality_AspectRatio"] = FemField(
            name="Quality_AspectRatio", association="cell", data=mapped_ar, component_names=["AspectRatio"], provenance="derived"
        )
        fields["Gmsh_PhysicalID"] = FemField(
            name="Gmsh_PhysicalID", association="cell", data=mapped_phys, component_names=["PhysicalID"], provenance="raw"
        )
        if np.any(surf_phys_arr != 0):
            fields["Gmsh_SurfacePhysicalID"] = FemField(
                name="Gmsh_SurfacePhysicalID", association="cell", data=surf_phys_arr, component_names=["SurfacePhysicalID"], provenance="raw"
            )
        if np.any(surf_tag_arr != 0):
            fields["Gmsh_SurfaceTag"] = FemField(
                name="Gmsh_SurfaceTag", association="cell", data=surf_tag_arr, component_names=["SurfaceTag"], provenance="raw"
            )
        fields["Gmsh_EntityTag"] = FemField(
            name="Gmsh_EntityTag", association="cell", data=mapped_ent, component_names=["EntityTag"], provenance="raw"
        )
        raw_vol_fields["Quality_SICN"] = sicn_raw
        raw_vol_fields["Quality_AspectRatio"] = ar_raw
        raw_vol_fields["Gmsh_PhysicalID"] = phys_arr
        raw_vol_fields["Gmsh_EntityTag"] = ent_arr

    if q_stats.get("invertedCount", 0) > 0:
        warnings.append(f"Gmsh detected {q_stats['invertedCount']} inverted/negative-SICN element(s).")
    warnings = list(dict.fromkeys(warnings))

    if include_volume and render_cells:
        vol_conn: np.ndarray | None = np.concatenate([c[1] for c in render_cells]).astype(np.int64)
        vol_types: np.ndarray | None = np.asarray([c[0] for c in render_cells], dtype=np.int32)
        vol_offsets: np.ndarray | None = np.cumsum([len(c[1]) for c in render_cells], dtype=np.int64)
    elif include_volume:
        vol_conn = np.zeros((0,), dtype=np.int64)
        vol_types = np.zeros((0,), dtype=np.int32)
        vol_offsets = np.zeros((0,), dtype=np.int64)
    else:
        vol_conn = None
        vol_types = None
        vol_offsets = None

    ts = FemTimeStep(
        step_index=0,
        time_value=0.0,
        label="Gmsh Model",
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
        raw_volume_cell_fields=raw_vol_fields if include_volume else {},
        surface_to_volume_cell=surf_to_cell,
    )
    return FemDataset(
        source_path=str(source_path),
        format_name=source_path.suffix.lower().lstrip(".") or "geo",
        solver_hint="gmsh",  # type: ignore[arg-type]
        groups=groups,
        timesteps=[ts],
        warnings=warnings,
        metadata={
            "qualityStats": q_stats,
            "gmshEntities": cad_entities[:256],
            "gmshCadPoints": cad_points[:256],
        },
    )
