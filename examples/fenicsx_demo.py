"""Minimal 3D linear elasticity FEniCSx (DOLFINx) demo compatible with FEM Workbench."""

from __future__ import annotations

import inspect
import numpy as np
from mpi4py import MPI
from petsc4py import PETSc
import ufl
from dolfinx import fem, io, mesh
from dolfinx.fem.petsc import LinearProblem


def main() -> None:
    domain = mesh.create_box(
        MPI.COMM_WORLD,
        [np.array([0.0, 0.0, 0.0]), np.array([2.0, 0.25, 0.25])],
        [24, 4, 4],
        cell_type=mesh.CellType.hexahedron,
    )
    V = fem.functionspace(domain, ("Lagrange", 1, (domain.geometry.dim,)))

    def clamped_boundary(x: np.ndarray) -> np.ndarray:
        return np.isclose(x[0], 0.0)

    fdim = domain.topology.dim - 1
    boundary_facets = mesh.locate_entities_boundary(domain, fdim, clamped_boundary)
    bc = fem.dirichletbc(
        np.zeros(domain.geometry.dim, dtype=PETSc.ScalarType),
        fem.locate_dofs_topological(V, fdim, boundary_facets),
        V,
    )

    E, nu = 210e9, 0.3
    mu = E / (2.0 * (1.0 + nu))
    lmbda = E * nu / ((1.0 + nu) * (1.0 - 2.0 * nu))

    def epsilon(u):
        return ufl.sym(ufl.grad(u))

    def sigma(u):
        return lmbda * ufl.nabla_div(u) * ufl.Identity(len(u)) + 2.0 * mu * epsilon(u)

    u = ufl.TrialFunction(V)
    v = ufl.TestFunction(V)
    f = fem.Constant(domain, PETSc.ScalarType((0.0, -2.5e5, 0.0)))
    a = ufl.inner(sigma(u), epsilon(v)) * ufl.dx
    L = ufl.dot(f, v) * ufl.dx

    lp_kwargs: dict[str, object] = {
        "bcs": [bc],
        "petsc_options": {"ksp_type": "cg", "pc_type": "hypre"},
    }
    if "petsc_options_prefix" in inspect.signature(LinearProblem.__init__).parameters:
        lp_kwargs["petsc_options_prefix"] = "beam_"
    problem = LinearProblem(a, L, **lp_kwargs)
    uh = problem.solve()
    uh.name = "DEPL"

    with io.VTKFile(domain.comm, "fenicsx_beam.pvd", "w") as vtk:
        vtk.write_mesh(domain)
        vtk.write_function(uh, 0.0)


if __name__ == "__main__":
    main()
