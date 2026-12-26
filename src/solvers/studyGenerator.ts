import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { PythonBridge } from '../backend/pythonBridge.js';
import { buildCodeAsterCantileverGeo } from './onboardingHelpers.js';

export { buildCodeAsterCantileverGeo };

interface MaterialPreset {
  label: string;
  name: string;
  E: number;
  nu: number;
  rho: number;
  k: number;
}

const MATERIALS: MaterialPreset[] = [
  { label: 'Steel S355 (E=210 GPa, nu=0.30)', name: 'Steel_S355', E: 210e9, nu: 0.3, rho: 7850, k: 45 },
  { label: 'Aluminum 6061 (E=69 GPa, nu=0.33)', name: 'Al_6061', E: 69e9, nu: 0.33, rho: 2700, k: 167 },
  { label: 'Concrete C30/37 (E=33 GPa, nu=0.20)', name: 'Concrete_C30', E: 33e9, nu: 0.2, rho: 2400, k: 1.8 },
];

export async function generateSimulationStudyInteractive(
  onRefreshExplorer: () => void,
  pythonBridge?: PythonBridge
): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showWarningMessage('Open a workspace folder before generating a simulation study.');
    return;
  }

  const solverPick = await vscode.window.showQuickPick(
    [
      { label: 'FEniCSx (DOLFINx Python)', id: 'fenicsx', description: 'Generates runnable .py + fem-workbench.json' },
      { label: 'Code_Aster (.comm + .export)', id: 'code_aster', description: 'Generates runnable .comm + .export + fem-workbench.json' },
    ],
    { placeHolder: 'Select FEM solver target' }
  );
  if (!solverPick) return;

  const scenarioPick = await vscode.window.showQuickPick(
    [
      { label: '3D Linear Elasticity (Static)', id: 'elasticity' },
      { label: 'Modal Analysis (Natural Frequencies)', id: 'modal' },
      { label: 'Steady Thermal Conduction', id: 'thermal' },
    ],
    { placeHolder: 'Select physics scenario' }
  );
  if (!scenarioPick) return;

  const matPick = await vscode.window.showQuickPick(MATERIALS, {
    placeHolder: 'Select material preset',
  });
  if (!matPick) return;

  const studyName = await vscode.window.showInputBox({
    prompt: 'Study base filename (without extension)',
    value: `${solverPick.id}_${scenarioPick.id}`,
    validateInput: (v) => (/^[A-Za-z0-9_-]+$/.test(v.trim()) ? null : 'Use letters, numbers, _ or -'),
  });
  if (!studyName) return;

  const dir = folder.uri.fsPath;
  const base = studyName.trim();

  if (solverPick.id === 'fenicsx') {
    const pyPath = path.join(dir, `${base}.py`);
    await fs.writeFile(pyPath, buildFenicsxTemplate(scenarioPick.id, matPick, base), 'utf8');
    await upsertManifest(dir, base, 'fenicsx', matPick, `${base}.py`, `${base}_results.pvd`);
    onRefreshExplorer();
    const doc = await vscode.workspace.openTextDocument(pyPath);
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(`Generated FEniCSx study '${base}.py'.`);
  } else {
    const commPath = path.join(dir, `${base}.comm`);
    const expPath = path.join(dir, `${base}.export`);
    const geoPath = path.join(dir, 'mesh.geo');
    const mshPath = path.join(dir, 'mesh.msh');
    await fs.writeFile(commPath, buildCodeAsterCommTemplate(scenarioPick.id, matPick), 'utf8');
    await fs.writeFile(geoPath, buildCodeAsterCantileverGeo(), 'utf8');
    await fs.writeFile(
      expPath,
      [
        'P prof astk',
        'P serveur localhost',
        'P mode interactif',
        'P mpi_nbcpu 1',
        'P memjeveux 1024.0',
        'P tpsjob 15',
        `F comm ${base}.comm D 1`,
        'F dat mesh.msh D 19',
        `F rmed ${base}.rmed R 80`,
        `F mess ${base}.mess R 6`,
        '',
      ].join('\n'),
      'utf8'
    );

    let meshGenerated = false;
    if (pythonBridge) {
      try {
        await pythonBridge.runGmshPayload(geoPath, { meshDim: 3, exportPath: mshPath, mshVersion2: true });
        meshGenerated = true;
      } catch {
        // Optional Gmsh Python package absent; CodeAsterRunner / Gmsh Studio can still build mesh.msh later
      }
    }

    await upsertManifest(dir, base, 'code_aster', matPick, `${base}.export`, `${base}.rmed`);
    onRefreshExplorer();
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(commPath));
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(expPath), 'femWorkbench.exportForm');
    vscode.window.showInformationMessage(
      meshGenerated
        ? `Generated runnable Code_Aster study '${base}.comm' + '${base}.export' + 'mesh.msh'.`
        : `Generated Code_Aster study '${base}.comm' + '${base}.export' + 'mesh.geo' (mesh.msh will be generated with Gmsh before running).`
    );
  }
}

async function upsertManifest(
  dir: string,
  name: string,
  solver: 'fenicsx' | 'code_aster',
  mat: MaterialPreset,
  entryFile: string,
  resultFile: string
): Promise<void> {
  const target = path.join(dir, 'fem-workbench.json');
  try {
    await fs.access(target);
    return;
  } catch {
    const manifest = {
      name,
      solver,
      mesh: solver === 'code_aster' ? ['mesh.msh'] : ['domain_box'],
      materials: [{ name: mat.name, E: mat.E, nu: mat.nu, rho: mat.rho }],
      boundaryConditions: [{ name: 'Clamp_X0', group: 'FACE_L', type: 'Dirichlet', value: [0, 0, 0] }],
      solverConfig: solver === 'fenicsx' ? { fenicsxScript: entryFile, mpiProcesses: 4 } : { codeAsterExport: entryFile },
      results: [resultFile],
    };
    await fs.writeFile(target, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }
}

function buildFenicsxTemplate(scenario: string, mat: MaterialPreset, base: string): string {
  if (scenario === 'thermal') {
    return `"""FEniCSx Steady Thermal Conduction Study (${mat.name})."""
import inspect
import numpy as np
from mpi4py import MPI
from petsc4py import PETSc
import ufl
from dolfinx import fem, io, mesh
from dolfinx.fem.petsc import LinearProblem

domain = mesh.create_box(MPI.COMM_WORLD, [np.array([0.0, 0.0, 0.0]), np.array([1.0, 0.4, 0.2])], [20, 8, 4])
V = fem.functionspace(domain, ("Lagrange", 1))
fdim = domain.topology.dim - 1
left_facets = mesh.locate_entities_boundary(domain, fdim, lambda x: np.isclose(x[0], 0.0))
bc = fem.dirichletbc(PETSc.ScalarType(300.0), fem.locate_dofs_topological(V, fdim, left_facets), V)

T = ufl.TrialFunction(V)
v = ufl.TestFunction(V)
k = fem.Constant(domain, PETSc.ScalarType(${mat.k}))
q = fem.Constant(domain, PETSc.ScalarType(5000.0))
lp_kw = {"bcs": [bc]}
if "petsc_options_prefix" in inspect.signature(LinearProblem.__init__).parameters:
    lp_kw["petsc_options_prefix"] = "thermal_"
problem = LinearProblem(ufl.inner(k * ufl.grad(T), ufl.grad(v)) * ufl.dx, q * v * ufl.dx, **lp_kw)
Th = problem.solve()
Th.name = "Temperature_K"

with io.VTKFile(domain.comm, "${base}_results.pvd", "w") as vtk:
    vtk.write_mesh(domain)
    vtk.write_function(Th, 0.0)
`;
  }

  return `"""FEniCSx 3D Linear Elasticity Study (${mat.name})."""
import inspect
import numpy as np
from mpi4py import MPI
from petsc4py import PETSc
import ufl
from dolfinx import fem, io, mesh
from dolfinx.fem.petsc import LinearProblem

domain = mesh.create_box(
    MPI.COMM_WORLD,
    [np.array([0.0, 0.0, 0.0]), np.array([2.0, 0.25, 0.25])],
    [24, 4, 4],
    cell_type=mesh.CellType.hexahedron,
)
V = fem.functionspace(domain, ("Lagrange", 1, (domain.geometry.dim,)))
fdim = domain.topology.dim - 1
left_facets = mesh.locate_entities_boundary(domain, fdim, lambda x: np.isclose(x[0], 0.0))
bc = fem.dirichletbc(
    np.zeros(domain.geometry.dim, dtype=PETSc.ScalarType),
    fem.locate_dofs_topological(V, fdim, left_facets),
    V,
)

E, nu = ${mat.E}, ${mat.nu}
mu = E / (2.0 * (1.0 + nu))
lmbda = E * nu / ((1.0 + nu) * (1.0 - 2.0 * nu))
eps = lambda u: ufl.sym(ufl.grad(u))
sig = lambda u: lmbda * ufl.nabla_div(u) * ufl.Identity(len(u)) + 2.0 * mu * eps(u)

u, v = ufl.TrialFunction(V), ufl.TestFunction(V)
f = fem.Constant(domain, PETSc.ScalarType((0.0, -2.5e5, 0.0)))
lp_kw = {"bcs": [bc]}
if "petsc_options_prefix" in inspect.signature(LinearProblem.__init__).parameters:
    lp_kw["petsc_options_prefix"] = "elas_"
uh = LinearProblem(ufl.inner(sig(u), eps(v)) * ufl.dx, ufl.dot(f, v) * ufl.dx, **lp_kw).solve()
uh.name = "DEPL"

with io.VTKFile(domain.comm, "${base}_results.pvd", "w") as vtk:
    vtk.write_mesh(domain)
    vtk.write_function(uh, 0.0)
`;
}

function buildCodeAsterCommTemplate(scenario: string, mat: MaterialPreset): string {
  if (scenario === 'thermal') {
    return `DEBUT(LANG='FR')

PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20)
MAIL = LIRE_MAILLAGE(FORMAT='ASTER', UNITE=20)
MODELE = AFFE_MODELE(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', PHENOMENE='THERMIQUE', MODELISATION='3D'))
MAT = DEFI_MATERIAU(THER=_F(LAMBDA=${mat.k}, RHO_CP=${mat.rho * 500}))
CHMAT = AFFE_MATERIAU(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', MATER=MAT))
CHARGE = AFFE_CHAR_THER(
    MODELE=MODELE,
    TEMP_IMPO=_F(GROUP_MA='FACE_L', TEMP=300.0),
    SOURCE=_F(TOUT='OUI', SOUR=5000.0),
)
RESU = THER_LINEAIRE(MODELE=MODELE, CHAM_MATER=CHMAT, EXCIT=_F(CHARGE=CHARGE))
IMPR_RESU(FORMAT='MED', UNITE=80, RESU=_F(RESULTAT=RESU))

FIN()
`;
  }

  if (scenario === 'modal') {
    return `DEBUT(LANG='FR')

PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20)
MAIL = LIRE_MAILLAGE(FORMAT='ASTER', UNITE=20)
MODELE = AFFE_MODELE(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', PHENOMENE='MECANIQUE', MODELISATION='3D'))
MAT = DEFI_MATERIAU(ELAS=_F(E=${mat.E}, NU=${mat.nu}, RHO=${mat.rho}))
CHMAT = AFFE_MATERIAU(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', MATER=MAT))
CL = AFFE_CHAR_MECA(MODELE=MODELE, DDL_IMPO=_F(GROUP_MA='FACE_L', DX=0.0, DY=0.0, DZ=0.0))

ASSEMBLAGE(
    MODELE=MODELE,
    CHAM_MATER=CHMAT,
    CHARGE=CL,
    NUME_DDL=CO('NUMEDDL'),
    MATR_ASSE=(
        _F(MATRICE=CO('RIGIDITE'), OPTION='RIGI_MECA'),
        _F(MATRICE=CO('MASSE'), OPTION='MASS_MECA'),
    ),
)
MODES = CALC_MODES(
    MATR_RIGI=RIGIDITE,
    MATR_MASS=MASSE,
    OPTION='PLUS_PETITE',
    CALC_FREQ=_F(NMAX_FREQ=6),
)
IMPR_RESU(FORMAT='MED', UNITE=80, RESU=_F(RESULTAT=MODES))

FIN()
`;
  }

  return `DEBUT(LANG='FR')

PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20)
MAIL = LIRE_MAILLAGE(FORMAT='ASTER', UNITE=20)
MODELE = AFFE_MODELE(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', PHENOMENE='MECANIQUE', MODELISATION='3D'))
MAT = DEFI_MATERIAU(ELAS=_F(E=${mat.E}, NU=${mat.nu}, RHO=${mat.rho}))
CHMAT = AFFE_MATERIAU(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', MATER=MAT))
CHARGE = AFFE_CHAR_MECA(
    MODELE=MODELE,
    DDL_IMPO=_F(GROUP_MA='FACE_L', DX=0.0, DY=0.0, DZ=0.0),
    FORCE_FACE=_F(GROUP_MA='FACE_R', FY=-5.0e5),
)
RESU = MECA_STATIQUE(MODELE=MODELE, CHAM_MATER=CHMAT, EXCIT=_F(CHARGE=CHARGE))
RESU = CALC_CHAMP(reuse=RESU, RESULTAT=RESU, CONTRAINTE=('SIGM_ELNO', 'SIGM_NOEU'), CRITERES=('SIEQ_NOEU',))
IMPR_RESU(FORMAT='MED', UNITE=80, RESU=_F(RESULTAT=RESU))

FIN()
`;
}
