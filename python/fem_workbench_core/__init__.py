"""fem-workbench-core: Solver-agnostic Python FEM backend for VS Code FEM Workbench and MegaPipe."""

from .converters import convert_to_vtu, export_fwb_payload, inspect_fem_file, load_fem_dataset
from .derived import compute_principal_stresses, compute_vector_magnitude, compute_von_mises
from .gmsh_runner import run_gmsh_workflow
from .quality import compute_element_qualities
from .schema import FemDataset, FemField, FemTimeStep, encode_fwb1
from .surface import (
    extract_surface_and_wireframe,
    extract_surface_and_wireframe_flat,
    slice_surface_or_volume_plane,
    slice_volumetric_dataset,
)

__all__ = [
    "FemDataset",
    "FemField",
    "FemTimeStep",
    "compute_element_qualities",
    "compute_principal_stresses",
    "compute_vector_magnitude",
    "compute_von_mises",
    "convert_to_vtu",
    "encode_fwb1",
    "export_fwb_payload",
    "extract_surface_and_wireframe",
    "extract_surface_and_wireframe_flat",
    "inspect_fem_file",
    "load_fem_dataset",
    "run_gmsh_workflow",
    "slice_surface_or_volume_plane",
    "slice_volumetric_dataset",
]

__version__ = "0.1.4"
