import { ChildProcess, execFile, spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import {
  getCondaEnvPythonPath,
  getCondaSearchBaseDirs,
  isWindowsStorePythonStub,
} from '../solvers/onboardingHelpers.js';
import { isAutoAbaqusSetting, resolveAbaqusExecutable } from '../solvers/solverRuntimeAdapter.js';
import { EnvironmentProbe, GmshRemeshOptions } from '../types/fem.js';

const execFileAsync = promisify(execFile);

export interface PythonCandidate {
  label: string;
  pythonPath: string;
  source: 'setting' | 'workspace' | 'conda' | 'system';
}

interface WorkerResponse {
  id?: string;
  ok?: boolean;
  payloadPath?: string;
  warnings?: string[];
  deferredSteps?: number;
  error?: string;
}

export class PythonBridge implements vscode.Disposable {
  private selectedPythonPath: string | undefined;
  private cachedResolvedPython: string | undefined;
  private cachedNumpyReady = false;
  private cachedH5pyReady = false;
  private probeEpoch = 0;
  private workerProc: ChildProcess | null = null;
  private workerPyPath: string | undefined;
  private workerPending = new Map<
    string,
    { resolve: (r: WorkerResponse) => void; reject: (err: Error) => void }
  >();
  private workerChain: Promise<void> = Promise.resolve();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.selectedPythonPath =
      context.workspaceState.get<string>('femWorkbench.selectedPython') ??
      context.globalState.get<string>('femWorkbench.selectedPython');
  }

  public dispose(): void {
    this.killWorker();
  }

  public invalidatePythonCache(): void {
    this.probeEpoch++;
    this.cachedResolvedPython = undefined;
    this.cachedAbaqusAutoPath = undefined;
    this.cachedNumpyReady = false;
    this.cachedH5pyReady = false;
    this.killWorker();
    this.startBackgroundProbe();
  }

  public getCachedPythonCapabilities(): { numpyReady: boolean; h5pyReady: boolean; workerWarm: boolean } {
    return {
      numpyReady: this.cachedNumpyReady,
      h5pyReady: this.cachedH5pyReady,
      workerWarm: Boolean(this.workerProc && !this.workerProc.killed && this.workerProc.exitCode === null),
    };
  }

  public startBackgroundProbe(): void {
    const epoch = ++this.probeEpoch;
    void this.probeEnvironment()
      .then((probe) => {
        if (epoch !== this.probeEpoch) return;
        this.cachedNumpyReady = Boolean(probe.packages?.numpy?.installed);
        this.cachedH5pyReady = Boolean(probe.packages?.numpy?.installed && probe.packages?.h5py?.installed);
      })
      .catch(() => {
        if (epoch !== this.probeEpoch) return;
        this.cachedNumpyReady = false;
        this.cachedH5pyReady = false;
      });
  }

  private killWorker(): void {
    const proc = this.workerProc;
    this.workerProc = null;
    this.workerPyPath = undefined;
    if (proc && !proc.killed) {
      proc.kill();
    }
    for (const [, waiter] of this.workerPending.entries()) {
      waiter.reject(new Error('Python worker stopped.'));
    }
    this.workerPending.clear();
  }

  public getBundledPythonRoot(): string {
    return path.join(this.context.extensionPath, 'python');
  }

  public async setSelectedPython(pythonPath: string): Promise<void> {
    this.probeEpoch++;
    this.selectedPythonPath = pythonPath;
    this.cachedResolvedPython = pythonPath;
    this.cachedNumpyReady = false;
    this.cachedH5pyReady = false;
    this.killWorker();
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
      await this.context.workspaceState.update('femWorkbench.selectedPython', pythonPath);
    }
    await this.context.globalState.update('femWorkbench.selectedPython', pythonPath);

    // If user previously pinned a different femWorkbench.pythonPath setting, update it so the new selection takes effect
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const pinned = cfg.get<string>('pythonPath', '').trim();
    if (pinned && pinned !== pythonPath) {
      const target =
        vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
      await cfg.update('pythonPath', pythonPath, target);
    }
    this.startBackgroundProbe();
  }

  public async resolvePythonPath(): Promise<string> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench').get<string>('pythonPath', '').trim();
    if (cfg) {
      if (this.cachedResolvedPython !== cfg) {
        this.cachedResolvedPython = cfg;
        this.killWorker();
      }
      return cfg;
    }
    if (this.selectedPythonPath) return this.selectedPythonPath;
    if (this.cachedResolvedPython) return this.cachedResolvedPython;

    const candidates = await this.discoverPythonCandidates();
    if (candidates.length > 0) {
      const probed = await Promise.all(
        candidates.map(async (cand) => {
          try {
            const { stdout } = await execFileAsync(
              cand.pythonPath,
              [
                '-c',
                "import sys, importlib.util as u; print(int(sys.version_info >= (3, 10)), int(u.find_spec('numpy') is not None and u.find_spec('h5py') is not None))",
              ],
              { timeout: 2500 }
            );
            const [verOk, depsOk] = stdout.trim().split(/\s+/);
            return { cand, verOk: verOk === '1', depsOk: depsOk === '1' };
          } catch {
            return { cand, verOk: false, depsOk: false };
          }
        })
      );
      const best =
        probed.find((p) => p.verOk && p.depsOk)?.cand ??
        probed.find((p) => p.verOk)?.cand ??
        candidates[0];
      this.cachedResolvedPython = best.pythonPath;
      return best.pythonPath;
    }
    return process.platform === 'win32' ? 'python' : 'python3';
  }

  /**
   * Search the preferred Python path, current resolved Python, and all discovered Conda/venv/system
   * interpreters for one that has `moduleName` (e.g. `dolfinx`) installed.
   */
  public async findPythonWithModule(moduleName: string, preferredPath = ''): Promise<string | null> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(moduleName)) return null;
    const checkOne = async (pyPath: string): Promise<string | null> => {
      if (!pyPath) return null;
      try {
        const { stdout } = await execFileAsync(
          pyPath,
          ['-c', `import importlib.util as u; print(1 if u.find_spec('${moduleName}') else 0)`],
          { timeout: 3000 }
        );
        return stdout.trim() === '1' ? pyPath : null;
      } catch {
        return null;
      }
    };

    const ordered: string[] = [];
    const seen = new Set<string>();
    const push = (p: string | undefined) => {
      const t = (p ?? '').trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      ordered.push(t);
    };

    push(preferredPath);
    push(await this.resolvePythonPath());
    for (const first of ordered) {
      const hit = await checkOne(first);
      if (hit) return hit;
    }

    const candidates = await this.discoverPythonCandidates();
    const rest = candidates.map((c) => c.pythonPath).filter((p) => !seen.has(p));
    if (rest.length === 0) return null;
    const results = await Promise.all(rest.map((p) => checkOne(p)));
    return results.find((r): r is string => Boolean(r)) ?? null;
  }

  public async discoverPythonCandidates(): Promise<PythonCandidate[]> {
    const seen = new Set<string>();
    const results: PythonCandidate[] = [];

    const add = async (pythonPath: string, label: string, source: PythonCandidate['source']) => {
      if (!pythonPath || seen.has(pythonPath)) return;
      try {
        await fs.access(pythonPath);
        seen.add(pythonPath);
        results.push({ label, pythonPath, source });
      } catch {
        // Ignore missing path
      }
    };

    const cfgPath = vscode.workspace.getConfiguration('femWorkbench').get<string>('pythonPath', '').trim();
    if (cfgPath) {
      await add(cfgPath, `Configured (${cfgPath})`, 'setting');
    }

    // Workspace .venv / venv
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const root = folder.uri.fsPath;
      for (const rel of [
        path.join('.venv', 'bin', 'python'),
        path.join('venv', 'bin', 'python'),
        path.join('.venv', 'Scripts', 'python.exe'),
        path.join('venv', 'Scripts', 'python.exe'),
      ]) {
        await add(path.join(root, rel), `Workspace ${rel}`, 'workspace');
      }
    }

    // Extension globalStorage managed .venv (for workspace-less sessions)
    const managedPy =
      process.platform === 'win32'
        ? path.join(this.context.globalStorageUri.fsPath, 'py-backend-venv', 'Scripts', 'python.exe')
        : path.join(this.context.globalStorageUri.fsPath, 'py-backend-venv', 'bin', 'python');
    await add(managedPy, 'FEM Workbench Global .venv', 'workspace');

    // Active conda prefix
    if (process.env.CONDA_PREFIX) {
      const bin =
        process.platform === 'win32'
          ? path.join(process.env.CONDA_PREFIX, 'python.exe')
          : path.join(process.env.CONDA_PREFIX, 'bin', 'python');
      await add(bin, `Active Conda (${path.basename(process.env.CONDA_PREFIX)})`, 'conda');
    }

    // Conda environments via CLI if present
    try {
      const { stdout } = await execFileAsync('conda', ['env', 'list', '--json'], { timeout: 4000 });
      const parsed = JSON.parse(stdout) as { envs?: string[] };
      for (const envDir of parsed.envs ?? []) {
        await add(getCondaEnvPythonPath(envDir), `Conda (${path.basename(envDir)})`, 'conda');
      }
    } catch {
      // Conda CLI not installed; check common Conda locations across Windows/macOS/Linux
      const home = os.homedir();
      for (const base of getCondaSearchBaseDirs(home)) {
        try {
          const dirs = await fs.readdir(base);
          for (const d of dirs) {
            await add(getCondaEnvPythonPath(path.join(base, d)), `Conda (${d})`, 'conda');
          }
        } catch {
          // Directory absent
        }
      }
    }

    // System / PATH python binaries
    for (const cmd of ['python3', 'python']) {
      try {
        const whichCmd = process.platform === 'win32' ? 'where' : 'which';
        const { stdout } = await execFileAsync(whichCmd, [cmd], { timeout: 2000 });
        for (const line of stdout.split(/\r?\n/)) {
          const p = line.trim();
          if (p && !isWindowsStorePythonStub(p)) await add(p, `System (${p})`, 'system');
        }
      } catch {
        // Ignore
      }
    }

    return results;
  }

  private cachedAbaqusAutoPath: string | null | undefined = undefined;
  private abaqusDiscoveryPromise: Promise<void> | null = null;

  private ensureAbaqusAutoDiscovered(): Promise<void> {
    if (this.cachedAbaqusAutoPath !== undefined) return Promise.resolve();
    if (!this.abaqusDiscoveryPromise) {
      this.abaqusDiscoveryPromise = resolveAbaqusExecutable('')
        .then((p) => {
          this.cachedAbaqusAutoPath = p;
        })
        .catch(() => {
          this.cachedAbaqusAutoPath = null;
        })
        .finally(() => {
          this.abaqusDiscoveryPromise = null;
        });
    }
    return this.abaqusDiscoveryPromise;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const pyRoot = this.getBundledPythonRoot();
    const existing = process.env.PYTHONPATH;
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const configuredAbaqus = cfg.get<string>('abaqusPath', '').trim();
    const abaqusPath = isAutoAbaqusSetting(configuredAbaqus)
      ? (this.cachedAbaqusAutoPath ?? '')
      : configuredAbaqus;
    const abaqusSshHost = cfg.get<string>('abaqusSshHost', '').trim();
    const abaqusSshCommand = cfg.get<string>('abaqusSshCommand', 'abaqus').trim() || 'abaqus';
    return {
      ...process.env,
      PYTHONPATH: existing ? `${pyRoot}${path.delimiter}${existing}` : pyRoot,
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      ...(abaqusPath ? { FEM_ABAQUS_PATH: abaqusPath } : {}),
      ...(abaqusSshHost ? { FEM_ABAQUS_SSH_HOST: abaqusSshHost, FEM_ABAQUS_SSH_CMD: abaqusSshCommand } : {}),
      FEM_SUBDIVIDE_QUADRATIC: cfg.get<boolean>('subdivideQuadraticElements', false) ? '1' : '0',
    };
  }

  private async runCoreCli(
    args: string[],
    token?: vscode.CancellationToken,
    pythonOverride?: string
  ): Promise<string> {
    await this.ensureAbaqusAutoDiscovered();
    const py = pythonOverride ?? (await this.resolvePythonPath());
    const controller = new AbortController();
    const sub = token?.onCancellationRequested(() => controller.abort());

    try {
      const { stdout } = await execFileAsync(py, ['-m', 'fem_workbench_core', ...args], {
        env: this.buildEnv(),
        maxBuffer: 16 * 1024 * 1024,
        timeout: 120_000,
        signal: controller.signal,
      });
      return stdout;
    } catch (err: unknown) {
      const e = err as { stderr?: string; message?: string };
      const detail = e.stderr?.trim() || e.message || String(err);
      throw new Error(`Python backend failed (${py}): ${detail}`);
    } finally {
      sub?.dispose();
    }
  }

  public async probeEnvironment(pythonOverride?: string): Promise<EnvironmentProbe> {
    const epoch = this.probeEpoch;
    const stdout = await this.runCoreCli(['probe-env'], undefined, pythonOverride);
    const probe = JSON.parse(stdout) as EnvironmentProbe;
    if (!pythonOverride && epoch === this.probeEpoch) {
      this.cachedNumpyReady = Boolean(probe.packages?.numpy?.installed);
      this.cachedH5pyReady = Boolean(probe.packages?.numpy?.installed && probe.packages?.h5py?.installed);
    }
    return probe;
  }

  public async extractCodeAsterCatalog(): Promise<{
    installed: boolean;
    source: string | null;
    commandCount: number;
    commands: Array<{
      name: string;
      signature: string;
      summary: string;
      keywords?: Array<{ name: string; required?: boolean; isBlock?: boolean; type?: string; doc?: string }>;
    }>;
    reason?: string;
  }> {
    const stdout = await this.runCoreCli(['aster-catalog']);
    return JSON.parse(stdout);
  }

  public async inspectFile(filePath: string, token?: vscode.CancellationToken): Promise<Record<string, unknown>> {
    const stdout = await this.runCoreCli(['inspect', filePath], token);
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  private ensureWorker(py: string): ChildProcess {
    if (this.workerProc && !this.workerProc.killed && this.workerProc.exitCode === null && this.workerPyPath === py) {
      return this.workerProc;
    }
    this.killWorker();
    const proc = spawn(py, ['-m', 'fem_workbench_core.worker'], {
      env: this.buildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.workerProc = proc;
    this.workerPyPath = py;
    let stderrTail = '';

    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });

    const onTerminate = (reason: string) => {
      rl.close();
      try {
        if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL');
      } catch {
        // Already exited
      }
      if (this.workerProc === proc) {
        this.workerProc = null;
        this.workerPyPath = undefined;
      }
      const errMsg = stderrTail.trim() ? `${reason}: ${stderrTail.trim()}` : reason;
      for (const [, waiter] of this.workerPending.entries()) {
        waiter.reject(new Error(`Python backend failed (${py}): ${errMsg}`));
      }
      this.workerPending.clear();
    };

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on('line', (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const resp = JSON.parse(trimmed) as WorkerResponse;
        if (resp.id && this.workerPending.has(resp.id)) {
          const waiter = this.workerPending.get(resp.id)!;
          this.workerPending.delete(resp.id);
          if (resp.ok) {
            waiter.resolve(resp);
          } else {
            waiter.reject(new Error(`Python backend failed (${py}): ${resp.error || 'Worker request failed'}`));
          }
        }
      } catch {
        onTerminate(`Worker emitted non-JSON protocol frame: ${trimmed.slice(0, 200)}`);
      }
    });
    proc.once('error', (err) => onTerminate(err.message));
    proc.once('exit', (code, sig) => {
      if (this.workerPending.size > 0) {
        onTerminate(`Worker exited (code=${code}, signal=${sig})`);
      } else {
        rl.close();
        if (this.workerProc === proc) {
          this.workerProc = null;
          this.workerPyPath = undefined;
        }
      }
    });

    return proc;
  }

  private async runWorkerRequest(
    payload: Record<string, unknown>,
    token?: vscode.CancellationToken,
    timeoutMs = 120_000
  ): Promise<WorkerResponse> {
    if (token?.isCancellationRequested) {
      throw new Error('Operation cancelled.');
    }
    const run = async (): Promise<WorkerResponse> => {
      if (token?.isCancellationRequested) {
        throw new Error('Operation cancelled.');
      }
      const py = await this.resolvePythonPath();
      await this.ensureAbaqusAutoDiscovered();
      const proc = this.ensureWorker(py);
      const id = crypto.randomUUID();
      const subdivideQuadratic = vscode.workspace
        .getConfiguration('femWorkbench')
        .get<boolean>('subdivideQuadraticElements', false);
      const fullPayload = { subdivideQuadratic, ...payload, id };
      return new Promise<WorkerResponse>((resolve, reject) => {
        const sub = token?.onCancellationRequested(() => {
          if (this.workerPending.delete(id)) {
            this.killWorker();
            reject(new Error('Operation cancelled.'));
          }
        });
        const timer = setTimeout(() => {
          if (this.workerPending.delete(id)) {
            sub?.dispose();
            this.killWorker();
            reject(new Error(`Python backend worker timed out after ${Math.round(timeoutMs / 1000)}s (${py}).`));
          }
        }, timeoutMs);
        this.workerPending.set(id, {
          resolve: (r) => {
            clearTimeout(timer);
            sub?.dispose();
            resolve(r);
          },
          reject: (e) => {
            clearTimeout(timer);
            sub?.dispose();
            reject(e);
          },
        });
        const line = JSON.stringify(fullPayload) + '\n';
        proc.stdin?.write(line, 'utf8', (err) => {
          if (err && this.workerPending.delete(id)) {
            clearTimeout(timer);
            sub?.dispose();
            this.killWorker();
            reject(new Error(`Python backend failed (${py}): ${err.message}`));
          }
        });
      });
    };

    const next = this.workerChain.then(run, run);
    this.workerChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async runFwbCommand(
    tmpPrefix: string,
    outFileName: string,
    workerReq: Record<string, unknown>,
    token?: vscode.CancellationToken,
    timeoutMs?: number
  ): Promise<{ bytes: Uint8Array; warnings: string[]; deferredSteps?: number }> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), tmpPrefix));
    const outPath = path.join(tmpDir, outFileName);
    try {
      const parsed = await this.runWorkerRequest({ ...workerReq, outPath }, token, timeoutMs);
      const buf = await fs.readFile(outPath);
      const warnings = Array.isArray(parsed.warnings)
        ? parsed.warnings.filter((w): w is string => typeof w === 'string')
        : [];
      const deferredSteps =
        typeof parsed.deferredSteps === 'number' && parsed.deferredSteps > 0 ? parsed.deferredSteps : undefined;
      return {
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        warnings,
        deferredSteps,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private shouldCompressWire(): boolean {
    // Only zlib-compress FWBZ payloads when running over Remote SSH / remote host (where wire bandwidth matters);
    // on local disk IPC, raw FWB1 avoids burning CPU on zlib level-6 compression.
    if (!vscode.env.remoteName) {
      return false;
    }
    return vscode.workspace.getConfiguration('femWorkbench').get<boolean>('compressWirePayload', true);
  }

  public async loadFwbPayload(
    filePath: string,
    token?: vscode.CancellationToken,
    opts?: { lazySteps?: boolean; timeoutMs?: number }
  ): Promise<{ bytes: Uint8Array; warnings: string[]; deferredSteps?: number }> {
    const ext = path.extname(filePath).toLowerCase();
    // Commercial .odb extraction (local Abaqus or Remote SSH) needs up to 360s to outlive odb_reader.py's 180s/300s subprocess timeouts
    const effectiveTimeout = opts?.timeoutMs ?? (ext === '.odb' ? 360_000 : undefined);
    return this.runFwbCommand(
      'fwb-',
      'payload.fwb',
      {
        cmd: 'load',
        inputPath: filePath,
        lazySteps: Boolean(opts?.lazySteps),
        compress: this.shouldCompressWire() ? 'auto' : 'never',
      },
      token,
      effectiveTimeout
    );
  }

  public async loadFwbStepPayload(
    filePath: string,
    stepIndex: number,
    token?: vscode.CancellationToken
  ): Promise<{ bytes: Uint8Array; warnings: string[] }> {
    const ext = path.extname(filePath).toLowerCase();
    const effectiveTimeout = ext === '.odb' ? 360_000 : undefined;
    return this.runFwbCommand(
      'fwb-step-',
      'step.fwb',
      {
        cmd: 'load_step',
        inputPath: filePath,
        stepIndex,
        compress: this.shouldCompressWire() ? 'auto' : 'never',
      },
      token,
      effectiveTimeout
    );
  }

  public async convertToVtu(
    inputPath: string,
    outputPath: string,
    timestepIndex = 0,
    token?: vscode.CancellationToken
  ): Promise<Record<string, unknown>> {
    const stdout = await this.runCoreCli(
      ['convert', inputPath, outputPath, '--timestep', String(timestepIndex)],
      token
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  public async sliceFwbPayload(
    filePath: string,
    origin: [number, number, number],
    normal: [number, number, number],
    timestepIndex = 0,
    token?: vscode.CancellationToken
  ): Promise<{ bytes: Uint8Array; warnings: string[] }> {
    return this.runFwbCommand(
      'fwb-slice-',
      'slice.fwb',
      {
        cmd: 'slice',
        inputPath: filePath,
        origin,
        normal,
        timestep: timestepIndex,
      },
      token
    );
  }

  public async runGmshPayload(
    filePath: string,
    options: GmshRemeshOptions = {},
    token?: vscode.CancellationToken
  ): Promise<{ bytes: Uint8Array; warnings: string[] }> {
    return this.runFwbCommand(
      'fwb-gmsh-',
      'gmsh.fwb',
      {
        cmd: 'gmsh',
        inputPath: filePath,
        dim: options.meshDim,
        refine: options.refineSteps ?? 0,
        recombine: Boolean(options.recombine),
        order: options.elementOrder ?? 1,
        sizeFactor: options.sizeFactor,
        algo2d: options.algo2d,
        algo3d: options.algo3d,
        smooth: options.smoothSteps ?? 0,
        curvature: Boolean(options.curvatureAdapt),
        optimize: options.optimizeMethod && options.optimizeMethod !== 'none' ? options.optimizeMethod : undefined,
        export: options.exportPath,
        mshV2: Boolean(options.mshVersion2),
        compress: this.shouldCompressWire() ? 'auto' : 'never',
      },
      token
    );
  }
}
