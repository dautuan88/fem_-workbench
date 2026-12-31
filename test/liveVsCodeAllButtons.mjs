import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allocateEphemeralPort,
  findInstalledExtensionDir,
  findProjectPython,
  findVsCodeExecutable,
} from './vsCodeLauncherHelper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function detectDolfinxPython(defaultPython) {
  const candidates = [
    process.env.FEM_DOLFINX_PYTHON,
    '/opt/anaconda3/envs/fem-dolfinx/bin/python',
    '/opt/conda/envs/fem-dolfinx/bin/python',
    path.join(os.homedir(), 'miniforge3', 'envs', 'fem-dolfinx', 'bin', 'python'),
    path.join(os.homedir(), 'mambaforge', 'envs', 'fem-dolfinx', 'bin', 'python'),
    defaultPython,
  ].filter(Boolean);
  for (const py of candidates) {
    if ((py.includes('/') || py.includes('\\')) && !fs.existsSync(py)) continue;
    try {
      execFileSync(py, ['-c', 'import dolfinx, mpi4py, petsc4py'], { stdio: 'ignore' });
      return py;
    } catch {
      // Try next
    }
  }
  return '';
}

function detectDockerImageMatching(regex) {
  try {
    const out = execFileSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .some((ref) => ref && !ref.includes('<none>') && regex.test(ref));
  } catch {
    return false;
  }
}

function detectCodeAsterDocker() {
  return detectDockerImageMatching(/code[_-]?aster|salome[_-]?meca|\baster\b|aster[-_]/i);
}

function prepareIsolatedWorkspace(wsDir, pyExe) {
  fs.mkdirSync(wsDir, { recursive: true });
  const examplesDir = path.join(repoRoot, 'examples');
  for (const entry of fs.readdirSync(examplesDir)) {
    if (entry.startsWith('._')) continue;
    const src = path.join(examplesDir, entry);
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, path.join(wsDir, entry));
    }
  }

  // Synthesize transient PVD collection from cantilever_beam.vtu
  const vtuSrc = path.join(wsDir, 'cantilever_beam.vtu');
  for (const step of ['step0.vtu', 'step1.vtu', 'step2.vtu']) {
    fs.copyFileSync(vtuSrc, path.join(wsDir, step));
  }
  fs.writeFileSync(
    path.join(wsDir, 'series_test.pvd'),
    `<?xml version="1.0"?>\n<VTKFile type="Collection" version="0.1">\n  <Collection>\n    <DataSet timestep="0.0" file="step0.vtu"/>\n    <DataSet timestep="0.5" file="step1.vtu"/>\n    <DataSet timestep="1.0" file="step2.vtu"/>\n  </Collection>\n</VTKFile>\n`,
    'utf8'
  );

  fs.writeFileSync(path.join(wsDir, 'test_diag.odb'), Buffer.from('SIMULIA_ODB_SYNTHETIC_STUB'));

  // Synthesize self-contained test_fields.npz if Python + numpy are available
  if (pyExe) {
    try {
      execFileSync(
        pyExe,
        [
          '-c',
          [
            'import numpy as np, sys',
            'pts = np.array([[0,0,0],[1,0,0],[1,1,0],[0,1,0]], dtype=float)',
            'cells = np.array([[0,1,2,3]], dtype=np.int32)',
            'depl = np.array([[0,0,0],[0.1,0,0],[0.1,0.2,0],[0,0.2,0]], dtype=float)',
            'np.savez(sys.argv[1], points=pts, cells=cells, DEPL=depl)',
          ].join('; '),
          path.join(wsDir, 'test_fields.npz'),
        ],
        { stdio: 'ignore' }
      );
    } catch {
      // Optional when numpy absent
    }
  }
}

async function main() {
  const exe = findVsCodeExecutable();
  if (!exe) {
    console.error('VS Code executable not found. Set VSCODE_EXECUTABLE_PATH.');
    process.exit(1);
  }

  const useInstalled = process.env.FEM_USE_INSTALLED === '1' || process.argv.includes('--installed');
  const requireSolvers = process.env.FEM_REQUIRE_LIVE_SOLVERS === '1' || process.argv.includes('--require-solvers');
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
  const expectedVersion = process.env.FEM_EXPECTED_VERSION || (useInstalled ? pkgVersion : '');
  const extPath = useInstalled ? findInstalledExtensionDir('dautuan88.fem-workbench', expectedVersion) : repoRoot;
  if (!extPath) {
    console.error(
      `Installed extension dautuan88.fem-workbench${expectedVersion ? `-${expectedVersion}` : '-*'} not found under ~/.vscode/extensions`
    );
    process.exit(1);
  }
  console.log(`[kaizen-live] Launching VS Code with extensionPath=${extPath}`);

  const pyExe = findProjectPython(repoRoot);
  const dolfinxPy = detectDolfinxPython(pyExe);
  const hasDockerAster = detectCodeAsterDocker();
  const hasDockerSalome = detectDockerImageMatching(/salome/i);
  const hasDockerFenicsx = detectDockerImageMatching(/dolfinx|fenics/i);
  const cdpPort = await allocateEphemeralPort();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-live-vscode-'));
  const wsDir = path.join(tempRoot, 'ws');
  const userDataDir = path.join(tempRoot, 'user-data');
  const extDir = path.join(tempRoot, 'extensions');
  const outDir = process.env.FEM_LIVE_OUT_DIR
    ? path.resolve(process.env.FEM_LIVE_OUT_DIR)
    : path.join(tempRoot, 'out');

  fs.mkdirSync(path.join(userDataDir, 'User'), { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  prepareIsolatedWorkspace(wsDir, pyExe);

  fs.writeFileSync(
    path.join(userDataDir, 'User', 'settings.json'),
    JSON.stringify(
      {
        ...(pyExe ? { 'femWorkbench.pythonPath': pyExe } : {}),
        'femWorkbench.autoOpenResults': false,
        'files.simpleDialog.enable': true,
        'window.dialogStyle': 'custom',
        'security.workspace.trust.enabled': false,
      },
      null,
      2
    ),
    'utf8'
  );

  const args = [
    wsDir,
    `--extensionDevelopmentPath=${extPath}`,
    `--extensionTestsPath=${path.join(repoRoot, 'test', 'suite', 'liveVsCodeSuite.js')}`,
    `--user-data-dir=${userDataDir}`,
    `--extensions-dir=${extDir}`,
    '--disable-extensions',
    '--new-window',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-workspace-trust',
    '--no-sandbox',
    `--remote-debugging-port=${cdpPort}`,
    '--window-size=1360,860',
  ];

  const proc = spawn(exe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      FEM_CDP_PORT: String(cdpPort),
      FEM_WS_DIR: wsDir,
      FEM_OUT_DIR: outDir,
      FEM_PYTHON_PATH: pyExe || '',
      FEM_DOLFINX_PYTHON: dolfinxPy,
      FEM_HAS_DOCKER_ASTER: hasDockerAster ? '1' : '0',
      FEM_HAS_DOCKER_SALOME: hasDockerSalome ? '1' : '0',
      FEM_HAS_DOCKER_FENICSX: hasDockerFenicsx ? '1' : '0',
      FEM_REQUIRE_LIVE_SOLVERS: requireSolvers ? '1' : '0',
      FEM_EXPECTED_VERSION: expectedVersion,
      FEM_LIVE_RMED_PATH: process.env.FEM_LIVE_RMED_PATH || '',
    },
  });

  proc.stdout.on('data', (d) => process.stdout.write(d.toString()));
  proc.stderr.on('data', (d) => process.stderr.write(d.toString()));

  const timeoutMs = requireSolvers ? 240_000 : 150_000;
  const timer = setTimeout(() => {
    console.error(`Live VS Code Kaizen suite timed out after ${Math.round(timeoutMs / 1000)}s`);
    proc.kill('SIGKILL');
    process.exit(1);
  }, timeoutMs);

  const exitCode = await new Promise((resolve) => {
    proc.on('exit', (code, sig) => resolve(sig ? 1 : (code ?? 1)));
  });
  clearTimeout(timer);

  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Ignore Windows/macOS temp lock
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
