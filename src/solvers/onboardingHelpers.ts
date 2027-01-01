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

export function isWindowsStorePythonStub(pythonPath: string): boolean {
  return /[\\/]microsoft[\\/]windowsapps[\\/]python[\d.]*\.exe$/i.test(pythonPath.trim());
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

export interface OpenSourceSolverInstallPlan {
  id: 'fenicsx_docker' | 'fenicsx_conda' | 'salome_docker' | 'code_aster_docker';
  label: string;
  description: string;
  requiresBinary: 'docker' | 'conda';
  command: string;
  docsUrl: string;
}

/**
 * Pure, cross-platform opt-in installation commands for open-source FEA solvers.
 * Always executed in a visible user terminal only after explicit user confirmation.
 */
export function getOpenSourceSolverInstallPlans(
  platform: string = process.platform,
  arch: string = process.arch
): OpenSourceSolverInstallPlan[] {
  const amd64Flag = platform === 'darwin' && arch === 'arm64' ? '--platform linux/amd64 ' : '';
  const plans: OpenSourceSolverInstallPlan[] = [
    {
      id: 'fenicsx_docker',
      label: '$(vm) FEniCSx / DOLFINx — Pull Docker Image (dolfinx/dolfinx:stable)',
      description:
        platform === 'win32'
          ? 'Recommended on Windows (Serial & MPI inside Docker Desktop / Podman — or use WSL2)'
          : 'Cross-platform (macOS Apple Silicon & Intel, Windows, Linux) — Serial & MPI ready',
      requiresBinary: 'docker',
      command: 'docker pull dolfinx/dolfinx:stable',
      docsUrl: 'https://fenicsproject.org/download/',
    },
  ];
  // conda-forge fenics-dolfinx provides native builds for Linux & macOS only (Windows uses Docker or WSL2)
  if (platform !== 'win32') {
    plans.push({
      id: 'fenicsx_conda',
      label: '$(package) FEniCSx / DOLFINx — Create Conda Environment (fem-dolfinx)',
      description: 'Native macOS & Linux via conda-forge (fenics-dolfinx + mpich + h5py)',
      requiresBinary: 'conda',
      command: 'conda create -y -n fem-dolfinx -c conda-forge fenics-dolfinx mpich h5py',
      docsUrl: 'https://fenicsproject.org/download/',
    });
  }
  plans.push(
    {
      id: 'salome_docker',
      label: '$(circuit-board) Salome — Pull Docker Image (simvia/salome:latest)',
      description: 'Headless Salome 9.x meshing (salome -t -> .med) on macOS, Windows & Linux',
      requiresBinary: 'docker',
      command: `docker pull ${amd64Flag}simvia/salome:latest`,
      docsUrl: 'https://www.salome-platform.org/',
    },
    {
      id: 'code_aster_docker',
      label: '$(beaker) Code_Aster — Pull Docker Image (simvia/code_aster:stable)',
      description: 'Official Code_Aster FEA solver container (simvia/code_aster:stable) on macOS, Windows & Linux',
      requiresBinary: 'docker',
      command: `docker pull ${amd64Flag}simvia/code_aster:stable`,
      docsUrl: 'https://code-aster.org/',
    }
  );
  return plans;
}

/**
 * Format an open-source solver install command with a resolved binary path safely across
 * Windows PowerShell (`& "..."`), Windows `cmd.exe` (`"..."`), and POSIX shells (`'...'`).
 */
export function formatTerminalInstallCommand(
  plan: Pick<OpenSourceSolverInstallPlan, 'requiresBinary' | 'command'>,
  resolvedBin: string,
  platform: string = process.platform,
  shellPath: string = ''
): string {
  const bin = resolvedBin.trim();
  const rest = plan.command.replace(new RegExp(`^${plan.requiresBinary}\\b`), '');
  if (platform === 'win32') {
    const needsQuote = /[\s&|<>^()%!]/.test(bin);
    const isPowerShell = !shellPath || /powershell|pwsh/i.test(shellPath);
    if (needsQuote) {
      const escaped = bin.replace(/"/g, '""');
      return isPowerShell ? `& "${escaped}"${rest}` : `"${escaped}"${rest}`;
    }
    return `${bin}${rest}`;
  }
  const needsPosixQuote = /[^A-Za-z0-9_./:-]/.test(bin);
  const formattedBin = needsPosixQuote ? `'${bin.replace(/'/g, `'\\''`)}'` : bin;
  return `${formattedBin}${rest}`;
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
    '- **1-Click Guided Install**: Run **FEM Workbench: Install Open-Source FEA Solver** (`femWorkbench.installOpenSourceSolver`) or **Environment Hub → Install Open-Source Solvers...** to pull `dolfinx/dolfinx:stable` via Docker or create a Conda `fem-dolfinx` env in a visible terminal.',
    '- **Native / Conda / `.deb`**: FEM Workbench automatically discovers Conda/venv environments with `dolfinx` installed (or set `femWorkbench.fenicsx.pythonPath` via **Configure Solver Runner**). Install manually via `conda create -n fem-dolfinx -c conda-forge fenics-dolfinx mpich h5py` or Ubuntu PPA (`sudo add-apt-repository ppa:fenics-packages/fenics && sudo apt install fenicsx`).',
    '- **Docker / Podman (Serial & MPI)**: Pull `docker pull dolfinx/dolfinx:stable`. Any locally installed `dolfinx/*` image/tag is auto-detected and selectable in **Configure Solver Runner → Select Local Docker / Podman Image & Version**.',
    '- **Singularity / Apptainer (`.sif` on HPC)**: `apptainer pull dolfinx.sif docker://dolfinx/dolfinx:stable`, then select the `.sif` file in **Configure Solver Runner**.',
    '- **Custom Command Template (HPC `module load` / WSL2)**: Set `femWorkbench.fenicsx.customCommand`, e.g. `module load fenicsx && mpirun -n {ranks} python3 {file}` or `wsl -d Ubuntu -- bash -lc "cd \'{wslDir}\' && mpirun -n {ranks} python3 {file}"`.',
    '- **Official download & Docker docs**: https://fenicsproject.org/download/',
    '',
    '## 4. Code_Aster, Salome / Salome-Meca & Z-set — Native / `.sif` / Docker / Podman / Remote SSH',
    '',
    '- **Salome (Docker / Native / `.sif`)**: Pull `docker pull --platform linux/amd64 simvia/salome:latest` (or any version tag like `simvia/salome:9.16.0`), or pick a local `salome` binary / Salome-Meca `.sif` in **Configure Solver Runner**. Any local Salome Docker image is auto-detected.',
    '- **Code_Aster (Docker / Salome-Meca `.sif` / Native)**: Pull `docker pull --platform linux/amd64 simvia/code_aster:stable` (other official tags: `18.1.0`, `17.4.22`, `oldstable` on Docker Hub `simvia/code_aster`, or any local `*aster*` / `salome_meca*` Docker tag) or pick an official Salome-Meca `.sif` in **Configure Solver Runner**. Multiple local Docker versions are listed directly in the version picker.',
    '- **Z-set / Abaqus / ANSYS**: Pre-existing Z-set (`.geof`/`.ut`), Abaqus (`.inp`/`.fil`/`.dat`), CalculiX (`.frd`), and ANSYS (`.cdb`) files open **100% Zero-Python** with no license. To execute licensed solvers or extract `.odb`, browse to your binary or configure Remote SSH in **Configure Solver Runner**.',
    '- **Remote SSH (Recommended for Windows/macOS HPC users)**: Install VS Code **Remote - SSH**, connect to your Linux compute server where `run_aster` / `Salome-Meca` / `Zrun` / `dolfinx` is installed, and open the study folder remotely.',
    '- **Interactive Quick Start Walkthrough**: Run Command Palette -> **FEM Workbench: Open Quick Start Walkthrough (English)** (`femWorkbench.openWalkthrough`).',
    '- **Official portals**: https://code-aster.org/ · https://www.salome-platform.org/ · https://gmsh.info/',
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
