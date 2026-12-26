"""Tests for NPZ smart inspection and loading (mesh+fields vs DOF-only)."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from fem_workbench_core import inspect_fem_file, load_fem_dataset


def test_npz_self_contained_mesh_and_fields(tmp_path: Path) -> None:
    p = tmp_path / "champs_mesh.npz"
    pts = np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], dtype=np.float32)
    cells = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int32)
    u = np.array([[0, 0, 0], [0.1, 0, 0], [0.1, 0.2, 0], [0, 0.2, 0]], dtype=np.float32)
    np.savez(p, points=pts, cells=cells, displacement=u)

    info = inspect_fem_file(p)
    assert info["classification"] == "mesh_and_fields"
    assert info["canRenderMesh"] is True

    ds = load_fem_dataset(p)
    assert ds.timesteps[0].num_surface_cells == 2
    assert "displacement" in ds.timesteps[0].fields


def test_npz_dof_only_rejected_cleanly(tmp_path: Path) -> None:
    p = tmp_path / "champs_fenics.npz"
    np.savez(p, u_dofs=np.linspace(0, 1, 120), p_dofs=np.zeros(40))

    info = inspect_fem_file(p)
    assert info["classification"] == "dof_or_coefficients_only"
    assert info["canRenderMesh"] is False
    with pytest.raises(ValueError, match="DOF vectors"):
        load_fem_dataset(p)
