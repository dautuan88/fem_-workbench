"""Tests for Von Mises tensor orderings, principal stresses, vector magnitude, and plane slice."""

from __future__ import annotations

from pathlib import Path
import numpy as np

from fem_workbench_core import load_fem_dataset, slice_volumetric_dataset
from fem_workbench_core.derived import (
    compute_principal_stresses,
    compute_vector_magnitude,
    compute_von_mises,
)
from fem_workbench_core.surface import slice_surface_or_volume_plane


def test_von_mises_tensor_orderings() -> None:
    # Uniaxial tension (sigma_xx = 100) -> VM = 100
    s_uniaxial = np.array([[100.0, 0.0, 0.0, 0.0, 0.0, 0.0]])
    assert np.allclose(compute_von_mises(s_uniaxial, ordering="vtk"), [100.0])

    # Pure shear tau_xy = 50 -> VM = sqrt(3) * 50
    expected_shear = np.sqrt(3.0) * 50.0
    # Code_Aster order: [XX, YY, ZZ, XY, XZ, YZ]
    s_ca = np.array([[0.0, 0.0, 0.0, 50.0, 0.0, 0.0]])
    assert np.allclose(
        compute_von_mises(s_ca, component_names=["SIXX", "SIYY", "SIZZ", "SIXY", "SIXZ", "SIYZ"]),
        [expected_shear],
    )
    # Voigt order: [XX, YY, ZZ, YZ, XZ, XY]
    s_voigt = np.array([[0.0, 0.0, 0.0, 0.0, 0.0, 50.0]])
    assert np.allclose(
        compute_von_mises(s_voigt, component_names=["XX", "YY", "ZZ", "YZ", "XZ", "XY"]),
        [expected_shear],
    )


def test_principal_stresses_and_magnitude() -> None:
    s = np.array([[100.0, 50.0, -25.0, 0.0, 0.0, 0.0]])
    p = compute_principal_stresses(s, ordering="vtk")
    assert np.allclose(p, [[100.0, 50.0, -25.0]])

    mag = compute_vector_magnitude(np.array([[3.0, 4.0, 0.0]]))
    assert np.allclose(mag, [5.0])


def test_slice_plane_cuts_triangle() -> None:
    pts = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float32)
    polys = np.array([3, 0, 1, 2], dtype=np.uint32)
    cut_pts, cut_lines = slice_surface_or_volume_plane(pts, polys, (0.5, 0.0, 0.0), (1.0, 0.0, 0.0))
    assert cut_pts.shape == (2, 3)
    assert list(cut_lines) == [2, 0, 1]


def test_volumetric_marching_tetrahedra_slice_on_beam() -> None:
    beam_path = Path(__file__).resolve().parents[2] / "examples" / "cantilever_beam.vtu"
    ds = load_fem_dataset(beam_path)
    sliced = slice_volumetric_dataset(ds, origin=(1.0, 0.0, 0.0), normal=(1.0, 0.0, 0.0), timestep_index=0)
    ts = sliced.timesteps[0]
    assert ts.num_surface_cells > 0
    assert ts.num_points > 0
    # Cross-section x = 1.0 should preserve interpolated DEPL and cell SIGM / SIGM_VonMises
    assert "DEPL" in ts.fields
    assert "SIGM_VonMises" in ts.fields
    assert np.allclose(ts.points[:, 0], 1.0, atol=1e-5)
