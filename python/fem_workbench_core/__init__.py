"""fem-workbench-core: Solver-agnostic Python FEM backend for VS Code FEM Workbench and MegaPipe."""

import sys

MIN_PYTHON_VERSION = (3, 10)


def check_python_version_floor(version_info=None):
    """Enforce Python >= 3.10 floor with an actionable diagnostic message (Python 3.6+ syntax-safe)."""
    current = tuple(version_info) if version_info is not None else tuple(sys.version_info[:3])
    if current < MIN_PYTHON_VERSION:
        detected = ".".join(str(x) for x in current[:3])
        required = ".".join(str(x) for x in MIN_PYTHON_VERSION)
        raise RuntimeError(
            "FEM Workbench Python backend requires Python >= %s (detected %s). "
            "Select a Conda/venv Python 3.10+ interpreter in FEM Workbench." % (required, detected)
        )


check_python_version_floor()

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
    "MIN_PYTHON_VERSION",
    "check_python_version_floor",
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

__version__ = "0.1.12"
