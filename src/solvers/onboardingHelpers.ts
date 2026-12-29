import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { EnvironmentProbe } from '../types/fem.js';

export type OperatingMode = 'auto' | 'visualizer-only';

export type MissingCapabilityKind = 'python' | 'h5py' | 'gmsh' | 'fenicsx' | 'code_aster';

export interface CodeAsterRunnerAvailability {
  available: boolean;
  cmd: string;
  extraArgs: string[];
  source: 'configured' | 'path' | 'singularity' | 'docker' | 'podman' | 'missing' | 'missing-docker-image';
  singularityImage?: string;
  dockerImage?: string;
  dockerPlatform?: string;
}

export const GMSH_PYTHON_SOURCE_REGEX =
  /\bimport\s+gmsh\b|\bfrom\s+gmsh\b|gmsh\.(initialize|model|option|fltk)/i;

export const FENICSX_PYTHON_SOURCE_REGEX =
  /(dolfinx|fenics|ufl|petsc4py|fem_workbench_core|meshio)/i;

export const FEM_PYTHON_SOURCE_REGEX =
  /(dolfinx|fenics|ufl|petsc4py|gmsh|fem_workbench_core|meshio)/i;

export function isGmshPythonSource(sourceText: string): boolean {
  return GMSH_PYTHON_SOURCE_REGEX.test(sourceText.slice(0, 4000));
}

export function isFenicsxPythonSource(sourceText: string): boolean {
  return FENICSX_PYTHON_SOURCE_REGEX.test(sourceText.slice(0, 4000));
}

export function isFemPythonSource(sourceText: string): boolean {
  return isGmshPythonSource(sourceText) || isFenicsxPythonSource(sourceText);
}

export function resolveDefaultDockerPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
  configuredPlatform = ''
): string {
  const trimmed = configuredPlatform.trim();
  if (trimmed) return trimmed;
  if (platform === 'darwin' && arch === 'arm64') {
    return 'linux/amd64';
  }
  return '';
}

async function defaultPathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve bare MPI launcher commands (`mpirun` / `mpiexec`) from the selected Python environment directory first
 * so Conda/venv FEniCSx MPI works in VS Code tasks even without shell activation.
 */
export async function resolveMpiExecutable(
  pythonExecutable: string,
  configuredMpiCmd = 'mpirun',
  existsFn: (p: string) => Promise<boolean> = defaultPathExists,
  platform: string = process.platform
): Promise<string> {
  const configured = configuredMpiCmd.trim() || 'mpirun';
  if (
    configured.includes('/') ||
    configured.includes('\\') ||
    (!pythonExecutable.includes('/') && !pythonExecutable.includes('\\'))
  ) {
    return configured;
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const pyDir = pathApi.dirname(pythonExecutable);
  const altBase = configured === 'mpirun' ? 'mpiexec' : configured === 'mpiexec' ? 'mpirun' : null;
  const baseNames = altBase ? [configured, altBase] : [configured];
  const candidates =
    platform === 'win32'
      ? baseNames.flatMap((name) => [`${name}.exe`, `${name}.bat`, `${name}.cmd`, name])
      : baseNames;
  for (const name of candidates) {
    const full = pathApi.join(pyDir, name);
    if (await existsFn(full)) return full;
  }
  return configured;
}

export interface OperatingStatusSummary {
  mode: OperatingMode;
  modeLabel: 'Visualizer Mode' | 'Visualizer + Core' | 'Solver Ready';
  shortText: string;
  icon: '$(eye)' | '$(layers)';
  pythonCoreReady: boolean;
  gmshReady: boolean;
  fenicsxReady: boolean;
  codeAsterReady: boolean;
  tooltipLines: string[];
}

export interface LocalVenvPaths {
  venvDir: string;
  pythonExecutable: string;
  targetKind: 'workspace' | 'global-storage';
}

export function getLocalVenvPaths(
  workspaceRoot: string | undefined,
  globalStoragePath: string,
  platform: string = process.platform
): LocalVenvPaths {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const targetKind: 'workspace' | 'global-storage' = workspaceRoot ? 'workspace' : 'global-storage';
  const venvDir = workspaceRoot
    ? p.join(workspaceRoot, '.venv')
    : p.join(globalStoragePath, 'py-backend-venv');
  const pythonExecutable =
    platform === 'win32'
      ? p.join(venvDir, 'Scripts', 'python.exe')
      : p.join(venvDir, 'bin', 'python');
  return { venvDir, pythonExecutable, targetKind };
}

export function getCondaEnvPythonPath(envDir: string, platform: string = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return platform === 'win32' ? p.join(envDir, 'python.exe') : p.join(envDir, 'bin', 'python');
}

export function getCondaSearchBaseDirs(
  homeDir: string,
  platform: string = process.platform,
  envVars: Record<string, string | undefined> = process.env
): string[] {
  if (platform === 'win32') {
    const p = path.win32;
    const bases = [
      p.join(homeDir, 'miniconda3', 'envs'),
      p.join(homeDir, 'anaconda3', 'envs'),
      p.join(homeDir, 'miniforge3', 'envs'),
      p.join(homeDir, 'mambaforge', 'envs'),
    ];
    if (envVars.LOCALAPPDATA) {
      bases.push(
        p.join(envVars.LOCALAPPDATA, 'miniconda3', 'envs'),
        p.join(envVars.LOCALAPPDATA, 'anaconda3', 'envs'),
        p.join(envVars.LOCALAPPDATA, 'miniforge3', 'envs')
      );
    }
    if (envVars.ProgramData) {
      bases.push(
        p.join(envVars.ProgramData, 'miniconda3', 'envs'),
        p.join(envVars.ProgramData, 'anaconda3', 'envs')
      );
    }
    return bases;
  }

  return [
    path.posix.join(homeDir, 'miniconda3', 'envs'),
    path.posix.join(homeDir, 'anaconda3', 'envs'),
    path.posix.join(homeDir, 'miniforge3', 'envs'),
    path.posix.join(homeDir, 'mambaforge', 'envs'),
    '/opt/anaconda3/envs',
    '/opt/miniconda3/envs',
    '/opt/miniforge3/envs',
    '/opt/conda/envs',
  ];
}

export function normalizeVtkRelativePath(relPath: string): string {
  return relPath.trim().replace(/\\/g, '/');
}

export function detectMissingCapabilityKind(
  errorMessage: string,
  fileExt?: string
): MissingCapabilityKind | null {
  const lower = errorMessage.toLowerCase();
  const ext = (fileExt ?? '').toLowerCase();

  if (lower.includes('gmsh python api') || lower.includes("no module named 'gmsh'") || lower.includes('gmsh_runner')) {
    return 'gmsh';
  }
  if (lower.includes("requires 'h5py'") || lower.includes("no module named 'h5py'")) {
    return 'h5py';
  }
  if (lower.includes("no module named 'dolfinx'") || lower.includes('dolfinx was not detected')) {
    return 'fenicsx';
  }
  if (lower.includes('run_aster') || lower.includes('as_run') || lower.includes('code_aster runner')) {
    return 'code_aster';
  }
  if (
    lower.includes('enoent') ||
    lower.includes('python backend failed') ||
    lower.includes("no module named 'numpy'") ||
    lower.includes('python was not found')
  ) {
    if (ext === '.py' || ext === '.geo') {
      return lower.includes('gmsh') ? 'gmsh' : 'python';
    }
    return 'python';
  }
  if (ext === '.geo' && lower.includes('gmsh')) {
    return 'gmsh';
  }
  return null;
}

export function shouldFallbackToZeroPythonMed(
  errorMessage: string,
  fileExt?: string
): boolean {
  const ext = (fileExt ?? '').toLowerCase();
  if (ext !== '.med' && ext !== '.rmed') {
    return false;
  }
  const kind = detectMissingCapabilityKind(errorMessage, ext);
  if (kind === 'python' || kind === 'h5py') {
    return true;
  }
  const lower = errorMessage.toLowerCase();
  return (
    lower.includes('python >= 3.10') ||
    lower.includes('python 3.10') ||
    lower.includes('requires python') ||
    lower.includes('no python') ||
    lower.includes('is not recognized') ||
    lower.includes('not found')
  );
}

export interface ViewerBackendDecision {
  backend: 'python' | 'zero-python-extended' | 'zero-python-vtk';
  reason: string;
  allowZeroPythonFallback: boolean;
}

const PYTHON_ONLY_EXTS = new Set([
  '.bp',
  '.npz',
  '.geo',
  '.brep',
  '.step',
  '.stp',
  '.iges',
  '.igs',
  '.py',
]);
const HDF5_EXTS = new Set(['.med', '.rmed', '.xdmf', '.xmf']);
const ASCII_EXTS = new Set(['.msh', '.inp', '.dat', '.fil', '.frd', '.cdb']);
const ZERO_PYTHON_ONLY_EXTS = new Set(['.geof', '.ut', '.utp']);

/**
 * First-principles backend routing based on data physics (HDF5 double-copy vs V8 ASCII GC vs
 * zero-IPC VTK typed arrays vs Lazy PVD streaming) and cached non-blocking Python readiness.
 */
export function selectViewerBackend(input: {
  ext: string;
  effectiveSizeMB: number;
  maxDirectFileSizeMB: number;
  operatingMode: 'auto' | 'visualizer-only';
  backendMode: 'auto' | 'typescript-only' | 'python-preferred';
  pythonNumpyReady: boolean;
  pythonH5pyReady: boolean;
  pythonWorkerWarm?: boolean;
}): ViewerBackendDecision {
  const ext = input.ext.toLowerCase();
  const maxMB = Math.max(1, Number.isFinite(input.maxDirectFileSizeMB) ? input.maxDirectFileSizeMB : 64);

  if (PYTHON_ONLY_EXTS.has(ext)) {
    return { backend: 'python', reason: 'format-requires-python', allowZeroPythonFallback: false };
  }
  if (ZERO_PYTHON_ONLY_EXTS.has(ext)) {
    return { backend: 'zero-python-extended', reason: 'zset-native-ts', allowZeroPythonFallback: false };
  }

  const isHdf5 = HDF5_EXTS.has(ext);
  const isAscii = ASCII_EXTS.has(ext);
  const isExtended = isHdf5 || isAscii;

  if (input.operatingMode === 'visualizer-only' || input.backendMode === 'typescript-only') {
    return {
      backend: isExtended ? 'zero-python-extended' : 'zero-python-vtk',
      reason: input.operatingMode === 'visualizer-only' ? 'visualizer-only' : 'typescript-only',
      allowZeroPythonFallback: false,
    };
  }

  if (input.backendMode === 'python-preferred') {
    return {
      backend: 'python',
      reason: 'python-preferred',
      allowZeroPythonFallback: true,
    };
  }

  // backendMode === 'auto': route by data physics
  if (isHdf5) {
    const hdf5Thresh = Math.min(input.pythonWorkerWarm ? 2 : 8, maxMB);
    if (input.effectiveSizeMB > hdf5Thresh && input.pythonH5pyReady) {
      return { backend: 'python', reason: 'hdf5-native-h5py', allowZeroPythonFallback: true };
    }
    return { backend: 'zero-python-extended', reason: 'hdf5-fast-wasm', allowZeroPythonFallback: false };
  }

  if (isAscii) {
    const asciiThresh = Math.min(16, maxMB);
    if (input.effectiveSizeMB > asciiThresh && input.pythonNumpyReady) {
      return { backend: 'python', reason: 'ascii-offload-python', allowZeroPythonFallback: true };
    }
    return { backend: 'zero-python-extended', reason: 'ascii-fast-ts', allowZeroPythonFallback: false };
  }

  // .pvd preserves Zero-Python Lazy Timestep Streaming unless step 0 itself is huge
  const vtkThresh = Math.min(32, maxMB);
  if (ext === '.pvd') {
    if (input.effectiveSizeMB > vtkThresh && input.pythonNumpyReady) {
      return { backend: 'python', reason: 'pvd-large-step-python', allowZeroPythonFallback: true };
    }
    return { backend: 'zero-python-vtk', reason: 'pvd-lazy-ts', allowZeroPythonFallback: false };
  }

  if (input.effectiveSizeMB > vtkThresh && input.pythonNumpyReady) {
    return { backend: 'python', reason: 'vtk-large-python', allowZeroPythonFallback: true };
  }
  return { backend: 'zero-python-vtk', reason: 'vtk-fast-ts', allowZeroPythonFallback: false };
}

export function summarizeOperatingStatus(
  probe: EnvironmentProbe | null,
  operatingMode: OperatingMode,
  asterAvailability?: CodeAsterRunnerAvailability
): OperatingStatusSummary {
  const numpyReady = Boolean(probe?.packages?.numpy?.installed);
  const h5pyReady = Boolean(probe?.packages?.h5py?.installed);
  const pythonCoreReady = Boolean(numpyReady && h5pyReady);
  const gmshReady = Boolean(probe?.gmshReady);
  const fenicsxReady = Boolean(probe?.fenicsxReady);
  const codeAsterReady = Boolean(asterAvailability?.available ?? probe?.codeAsterReady);

  const anyExternalTool = gmshReady || fenicsxReady || codeAsterReady;

  let modeLabel: OperatingStatusSummary['modeLabel'];
  let icon: OperatingStatusSummary['icon'];
  if (operatingMode === 'visualizer-only') {
    modeLabel = 'Visualizer Mode';
    icon = '$(eye)';
  } else if (anyExternalTool) {
    modeLabel = 'Solver Ready';
    icon = '$(layers)';
  } else if (pythonCoreReady) {
    modeLabel = 'Visualizer + Core';
    icon = '$(layers)';
  } else {
    modeLabel = 'Visualizer Mode';
    icon = '$(eye)';
  }

  const yesNo = (ok: boolean, note?: string) => (ok ? `Ready${note ? ` (${note})` : ''}` : 'Not configured');
  const asterLabel =
    asterAvailability?.source === 'singularity'
      ? `singularity:${path.basename(asterAvailability.singularityImage ?? 'salome_meca.sif')}`
      : asterAvailability?.source === 'docker' || asterAvailability?.source === 'podman'
        ? `${asterAvailability.source}:${asterAvailability.dockerImage}`
        : (asterAvailability?.cmd ?? undefined);
  const tooltipLines = [
    `Mode: ${modeLabel}${operatingMode === 'visualizer-only' ? ' (locked by user setting)' : ''}`,
    `Pure-TS / WASM Viewer (.vtu/.pvtu/.vtp/.vtk/.pvd/.med/.rmed/.msh/.geof/.ut/.inp/.cdb/.xdmf): Ready (No Python needed)`,
    probe
      ? `Python: ${probe.pythonExecutable} (${probe.pythonVersion})`
      : 'Python: Optional (only needed for meshing scripts, solvers & solid slice)',
    `Python Compute / Script Backend (.geo/.py meshing, solvers, solid slice, .bp/.npz): ${yesNo(pythonCoreReady)}`,
    `Gmsh Mesher (.geo/.py): ${yesNo(gmshReady, probe?.packages?.gmsh?.version ?? undefined)}`,
    `FEniCSx (DOLFINx): ${yesNo(fenicsxReady, probe?.packages?.dolfinx?.version ?? undefined)}`,
    `Code_Aster: ${yesNo(codeAsterReady, asterLabel)}`,
    'Click to switch mode, link Conda/venv/Singularity (.sif)/Docker/Podman runner, or open setup guide.',
  ];

  return {
    mode: operatingMode,
    modeLabel,
    shortText: `${icon} FEM: ${modeLabel}`,
    icon,
    pythonCoreReady,
    gmshReady,
    fenicsxReady,
    codeAsterReady,
    tooltipLines,
  };
}

export function formatSetupGuideMarkdown(
  probe: EnvironmentProbe | null,
  operatingMode: OperatingMode,
  asterAvailability?: CodeAsterRunnerAvailability
): string {
  const status = summarizeOperatingStatus(probe, operatingMode, asterAvailability);
  const badge = (ok: boolean) => (ok ? '✅ Ready' : '⚪ Not detected');

  return [
    '# FEM Workbench — Environment, Solver & Offline Visualizer Guide',
    '',
    `Current Status: **${status.modeLabel}**`,
    '',
    '| Capability | Status | Works Without IT / Admin Rights? |',
    '|---|---|---|',
    '| **Zero-Python 3D Viewer** (`.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`, `.med`, `.rmed`, `.msh`, `.geof`, `.ut`/`.utp`, `.inp`, `.fil`, `.frd`, `.cdb`, `.xdmf`, `.comm`/`.export` editors) | ✅ Ready | **Yes — Native on Windows, macOS & Linux (Zero Python)** |',
    `| **Python Compute & Scripting Backend** (Solid volumetric slicing, \`.bp\`/\`.npz\`, massive meshes, \`.geo\`/\`.py\` meshing & solver runs) | ${badge(status.pythonCoreReady)} | Native on Windows, macOS & Linux via user \`.venv\` |`,
    `| **Gmsh Desktop Studio** (live \`.geo\`, Python \`gmsh\`, \`.step\`, 1D/2D/3D meshing) | ${badge(status.gmshReady)} | Native on Windows, macOS & Linux via pip \`gmsh\` wheel |`,
    `| **FEniCSx (DOLFINx + MPI)** (Native/\`.deb\`/Conda, Singularity \`.sif\`, Docker/Podman, Custom Template) | ${badge(status.fenicsxReady)} | Native on Linux & macOS; **Windows requires WSL2 / Docker / Podman / Remote SSH** |`,
    `| **Code_Aster & Salome-Meca** (Native/\`.deb\`, Singularity/Apptainer \`.sif\`, Docker/Podman, Custom Template) | ${badge(status.codeAsterReady)} | Native & \`.sif\` on Linux; **Docker/Podman/WSL2/SSH on Windows & macOS** |`,
    '',
    '---',
    '',
    '## 1. No Admin Rights / Viewer-Only Workstations',
    '',
    'If your company or university laptop restricts installing FEA solvers:',
    '- Leave or set **`femWorkbench.operatingMode`** to **`visualizer-only`** via **FEM Workbench: Switch Operating Mode**.',
    '- You still have full hardware-accelerated WebGL postprocessing for all pre-existing readable meshes & results (`.vtu`, `.pvtu`, `.vtp`, `.vtk`, `.pvd`, **`.med`/`.rmed`**, **`.msh`**, **`.geof`/`.ut`/`.utp` (Z-set)**, **`.inp`/`.fil`/`.frd`**, **`.cdb`**, **`.xdmf`**) plus `.comm`/`.export`/`.mess` Code_Aster authoring tools.',
    '- Python is **only** needed when generating meshes from CAD/scripts (`.geo`/`.step`/`.py`), running FEniCSx/Code_Aster solvers, or performing volumetric solid slicing.',
    '',
    '## 2. Optional Local Python Backend + Gmsh (`.venv`, No Root Needed)',
    '',
    'Run **FEM Workbench: Setup Local Python & Gmsh (.venv)** (opt-in — always asks confirmation first) or install manually inside any workspace virtual environment:',
    '',
    '```bash',
    'python3 -m venv .venv',
    './.venv/bin/pip install numpy h5py gmsh   # Windows: .venv\\Scripts\\pip install numpy h5py gmsh',
    '```',
    '',
    'Then run **FEM Workbench: Select FEM Python Environment** if VS Code did not pick it up automatically.',
    '',
    '## 3. FEniCSx (DOLFINx) — Native / `.deb` / Conda / Singularity `.sif` / Docker / Podman',
    '',
    '- **Native / Conda / `.deb`**: Select your Python interpreter containing `dolfinx` via **FEM Status Bar → Select Existing Python / Conda Environment** (or install via `conda create -n fenicsx-env -c conda-forge fenics-dolfinx mpich h5py` or Ubuntu `apt install python3-dolfinx`).',
    '- **Docker / Podman (Serial & MPI)**: When native `dolfinx` is absent, FEM Workbench automatically uses `femWorkbench.fenicsx.dockerImage` (default `dolfinx/dolfinx:stable`) with Docker or rootless Podman.',
    '- **Singularity / Apptainer (`.sif` on HPC)**: Set `femWorkbench.fenicsx.singularityImage` to your `.sif` path (automatically mounts workspace with `--cleanenv --bind`).',
    '- **Custom Command Template (HPC `module load` / WSL2)**: Set `femWorkbench.fenicsx.customCommand`, e.g. `module load fenicsx && mpirun -n {ranks} python3 {file}` or `wsl -d Ubuntu -- bash -lc "cd \'{wslDir}\' && mpirun -n {ranks} python3 {file}"`.',
    '- **Official download & Docker docs**: https://fenicsproject.org/download/',
    '',
    '## 4. Code_Aster, Salome-Meca & Z-set — Native / Singularity `.sif` / Docker / Podman / Remote SSH',
    '',
    '- **Singularity / Apptainer (Official Salome-Meca `.sif`)**: Set `femWorkbench.codeAster.singularityImage` to your `salome_meca.sif` path (or pick it from **Environment Hub → Configure Code_Aster Runner**). Both Code_Aster and Salome Python scripts reuse the same `.sif` automatically. If your EDF wrapper requires `shell --`, set `femWorkbench.codeAster.runner` to a custom template such as `/opt/salome_meca/salome_meca.sif shell -- run_aster {file}`.',
    '- **Docker / Podman**: Configure `femWorkbench.codeAster.dockerImage` (Linux Docker automatically passes `-u $(id -u):$(id -g)` so generated files are not owned by `root`).',
    '- **Z-set (ZéBuLoN)**: `.geof` meshes and `.ut`/`.utp` (`.node`/`.ctnod`/`.integ`) multi-timestep results open **100% Zero-Python**; configure `femWorkbench.zset.runner` (`Zrun` or a custom template like `module load zset && Zrun {stem}`) to run Z-set `.inp` decks directly.',
    '- **Remote SSH (Recommended for Windows/macOS users)**: Install VS Code **Remote - SSH**, connect to your Ubuntu compute server where `run_aster` / `Salome-Meca` / `Zrun` / `dolfinx` is installed, and open the study folder remotely.',
    '- **Interactive Quick Start Walkthrough**: Run Command Palette -> **FEM Workbench: Open Quick Start Walkthrough (English)** (`femWorkbench.openWalkthrough`).',
    '- **Official portals**: https://code-aster.org/ · https://gmsh.info/',
    '',
  ].join('\n');
}

export function buildCodeAsterCantileverGeo(): string {
  return `// Parametric 3D Cantilever Beam for Code_Aster (<=8-char groups compatible with PRE_GMSH & MED)
SetFactory("OpenCASCADE");
Box(1) = {0.0, 0.0, 0.0, 1.0, 0.2, 0.2};
Mesh.CharacteristicLengthMax = 0.08;
Physical Surface("FACE_L", 101) = Surface In BoundingBox{-1e-5, -1e-5, -1e-5, 1e-5, 0.21, 0.21};
Physical Surface("FACE_R", 102) = Surface In BoundingBox{0.99999, -1e-5, -1e-5, 1.00001, 0.21, 0.21};
Physical Volume("SOLID", 201) = {1};
Mesh 3;
`;
}
