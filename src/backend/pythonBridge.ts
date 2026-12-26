import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { EnvironmentProbe, GmshRemeshOptions } from '../types/fem.js';

const execFileAsync = promisify(execFile);

export interface PythonCandidate {
  label: string;
  pythonPath: string;
  source: 'setting' | 'workspace' | 'conda' | 'system';
}

export class PythonBridge {
  private selectedPythonPath: string | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.selectedPythonPath =
      context.workspaceState.get<string>('femWorkbench.selectedPython') ??
      context.globalState.get<string>('femWorkbench.selectedPython');
  }

  public getBundledPythonRoot(): string {
    return path.join(this.context.extensionPath, 'python');
  }

  public async setSelectedPython(pythonPath: string): Promise<void> {
    this.selectedPythonPath = pythonPath;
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
  }

  public async resolvePythonPath(): Promise<string> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench').get<string>('pythonPath', '').trim();
    if (cfg) return cfg;
    if (this.selectedPythonPath) return this.selectedPythonPath;

    const candidates = await this.discoverPythonCandidates();
    if (candidates.length > 0) {
      // Prefer a candidate that can import numpy + h5py or dolfinx if quickly found
      for (const cand of candidates) {
        try {
          await execFileAsync(cand.pythonPath, ['-c', 'import numpy, h5py'], { timeout: 3000 });
          return cand.pythonPath;
        } catch {
          // Try next
        }
      }
      return candidates[0].pythonPath;
    }
    return process.platform === 'win32' ? 'python' : 'python3';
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
        const bin =
          process.platform === 'win32'
            ? path.join(envDir, 'python.exe')
            : path.join(envDir, 'bin', 'python');
        await add(bin, `Conda (${path.basename(envDir)})`, 'conda');
      }
    } catch {
      // Conda CLI not installed; check common Conda locations
      const home = os.homedir();
      for (const base of [
        path.join(home, 'miniconda3', 'envs'),
        path.join(home, 'anaconda3', 'envs'),
        path.join(home, 'mambaforge', 'envs'),
        '/opt/conda/envs',
      ]) {
        try {
          const dirs = await fs.readdir(base);
          for (const d of dirs) {
            await add(path.join(base, d, 'bin', 'python'), `Conda (${d})`, 'conda');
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
          if (p) await add(p, `System (${p})`, 'system');
        }
      } catch {
        // Ignore
      }
    }

    return results;
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const pyRoot = this.getBundledPythonRoot();
    const existing = process.env.PYTHONPATH;
    return {
      ...process.env,
      PYTHONPATH: existing ? `${pyRoot}${path.delimiter}${existing}` : pyRoot,
      PYTHONUNBUFFERED: '1',
    };
  }

  private async runCoreCli(
    args: string[],
    token?: vscode.CancellationToken,
    pythonOverride?: string
  ): Promise<string> {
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
    const stdout = await this.runCoreCli(['probe-env'], undefined, pythonOverride);
    return JSON.parse(stdout) as EnvironmentProbe;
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

  public async loadFwbPayload(
    filePath: string,
    token?: vscode.CancellationToken,
    skinOnly = false
  ): Promise<{ bytes: Uint8Array; summary: Record<string, unknown> }> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-'));
    const outPath = path.join(tmpDir, 'payload.fwb');
    try {
      const cfg = vscode.workspace.getConfiguration('femWorkbench');
      const compressWire = cfg.get<boolean>('compressWirePayload', true);
      const args = ['load', filePath, '--out', outPath, '--compress', compressWire ? 'auto' : 'never'];
      if (skinOnly) args.push('--skin-only');
      const stdout = await this.runCoreCli(args, token);
      const parsed = JSON.parse(stdout) as { summary: Record<string, unknown> };
      const buf = await fs.readFile(outPath);
      return {
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        summary: parsed.summary,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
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
  ): Promise<{ bytes: Uint8Array; summary: Record<string, unknown> }> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-slice-'));
    const outPath = path.join(tmpDir, 'slice.fwb');
    try {
      const stdout = await this.runCoreCli(
        [
          'slice',
          filePath,
          '--out',
          outPath,
          '--origin',
          String(origin[0]),
          String(origin[1]),
          String(origin[2]),
          '--normal',
          String(normal[0]),
          String(normal[1]),
          String(normal[2]),
          '--timestep',
          String(timestepIndex),
        ],
        token
      );
      const parsed = JSON.parse(stdout) as { summary: Record<string, unknown> };
      const buf = await fs.readFile(outPath);
      return {
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        summary: parsed.summary,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  public async runGmshPayload(
    filePath: string,
    options: GmshRemeshOptions = {},
    token?: vscode.CancellationToken
  ): Promise<{ bytes: Uint8Array; summary: Record<string, unknown> }> {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-gmsh-'));
    const outPath = path.join(tmpDir, 'gmsh.fwb');
    try {
      const args = ['gmsh', filePath, '--out', outPath];
      if (options.meshDim !== undefined) args.push('--dim', String(options.meshDim));
      if (options.refineSteps && options.refineSteps > 0) {
        args.push('--refine', String(options.refineSteps));
      }
      if (options.recombine) args.push('--recombine');
      if (options.elementOrder && options.elementOrder > 1) {
        args.push('--order', String(options.elementOrder));
      }
      if (options.sizeFactor !== undefined) {
        args.push('--size-factor', String(options.sizeFactor));
      }
      if (options.algo2d !== undefined) args.push('--algo2d', String(options.algo2d));
      if (options.algo3d !== undefined) args.push('--algo3d', String(options.algo3d));
      if (options.smoothSteps && options.smoothSteps > 0) {
        args.push('--smooth', String(options.smoothSteps));
      }
      if (options.curvatureAdapt) args.push('--curvature');
      if (options.optimizeMethod && options.optimizeMethod !== 'none') {
        args.push('--optimize', options.optimizeMethod);
      }
      if (options.exportPath) args.push('--export', options.exportPath);

      const stdout = await this.runCoreCli(args, token);
      const parsed = JSON.parse(stdout) as { summary: Record<string, unknown> };
      const buf = await fs.readFile(outPath);
      return {
        bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        summary: parsed.summary,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
