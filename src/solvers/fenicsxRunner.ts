import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import { FemProjectManifest } from '../types/fem.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { resolveMpiExecutable } from './onboardingHelpers.js';
import { resolveFenicsxExecution, ResolvedSolverCommand } from './solverRuntimeAdapter.js';

export class FenicsxRunner {
  constructor(
    private readonly pythonBridge: PythonBridge,
    private readonly viewerProvider: FemViewerProvider,
    private readonly onboarding?: EnvironmentOnboardingManager
  ) {}

  public async selectEnvironmentInteractive(): Promise<string | undefined> {
    const candidates = await this.pythonBridge.discoverPythonCandidates();
    const items: Array<vscode.QuickPickItem & { pythonPath?: string }> = candidates.map((c) => ({
      label: c.label,
      description: c.pythonPath,
      pythonPath: c.pythonPath,
    }));
    items.push({
      label: '$(folder-opened) Browse Python executable...',
      description: 'Specify a custom Python path (venv, conda, container wrapper)',
    });

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Select Python environment for FEM Workbench (FEniCSx / VTK / MED)',
    });
    if (!picked) return undefined;

    let chosen = picked.pythonPath;
    if (!chosen) {
      const browsed = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        title: 'Select Python Executable',
      });
      if (!browsed || browsed.length === 0) return undefined;
      chosen = browsed[0].fsPath;
    }

    await this.pythonBridge.setSelectedPython(chosen);
    await this.onboarding?.refreshStatusBar(true);
    await this.inspectEnvironment(chosen);
    return chosen;
  }

  public async inspectEnvironment(pythonOverride?: string): Promise<void> {
    try {
      const probe = await this.pythonBridge.probeEnvironment(pythonOverride);
      const pkgs = Object.entries(probe.packages)
        .map(([k, v]) => `${v.installed ? '✅' : '❌'} ${k}${v.version ? ` (${v.version})` : ''}`)
        .join('\n');
      const execs = Object.entries(probe.executables)
        .map(([k, v]) => `${v ? '✅' : '❌'} ${k}${v ? `: ${v}` : ''}`)
        .join('\n');

      const doc = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content: `# FEM Workbench Environment Diagnostics\n\n- **Python**: \`${probe.pythonExecutable}\` (${probe.pythonVersion})\n- **FEniCSx (DOLFINx) Ready**: ${probe.fenicsxReady ? 'Yes' : 'No'}\n- **Gmsh Python/CLI Ready**: ${probe.gmshReady ? 'Yes' : 'No'}\n- **MPI Ready**: ${probe.mpiReady ? 'Yes' : 'No'}\n- **Code_Aster Ready (run_aster / as_run / cave)**: ${probe.codeAsterReady ? 'Yes' : 'No'}\n\n> Note: FEM Workbench only inspects environments read-only and never automatically installs or alters packages.\n\n## Python Packages\n\n${pkgs}\n\n## Solver, MPI & Container Executables\n\n${execs}\n`,
      });
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (err) {
      vscode.window.showErrorMessage(`Environment inspection failed: ${String(err)}`);
    }
  }

  public async runSimulation(scriptUri: vscode.Uri, useMpi: boolean): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const py = await this.pythonBridge.resolvePythonPath();
    const probe = await this.pythonBridge.probeEnvironment(py).catch(() => null);
    const scriptName = path.basename(scriptUri.fsPath);
    const cwd = path.dirname(scriptUri.fsPath);
    const runner = cfg.get<string>('fenicsx.runner', 'auto').trim();
    const customCommand = cfg.get<string>('fenicsx.customCommand', '').trim();
    const singularityImage = cfg.get<string>('fenicsx.singularityImage', '').trim();
    const dockerImage = cfg.get<string>('fenicsx.dockerImage', 'dolfinx/dolfinx:stable').trim();

    let ranks = cfg.get<number>('fenicsx.mpiProcesses', 4);
    if (useMpi) {
      const entered = await vscode.window.showInputBox({
        prompt: 'Number of MPI processes',
        value: String(ranks),
        validateInput: (v) => (/^[1-9]\d*$/.test(v.trim()) ? null : 'Enter a positive integer'),
      });
      if (!entered) return;
      ranks = parseInt(entered.trim(), 10);
    }

    const configuredMpi = cfg.get<string>('fenicsx.mpiCommand', 'mpirun');
    const mpiCmd = useMpi ? await resolveMpiExecutable(py, configuredMpi) : configuredMpi;
    const resolved = await resolveFenicsxExecution({
      runner,
      customCommand,
      singularityImage,
      dockerImage,
      pythonExecutable: py,
      nativeDolfinxReady: Boolean(probe?.fenicsxReady),
      useMpi,
      ranks,
      mpiCommand: mpiCmd,
      workDir: cwd,
      scriptName,
    });

    if (!resolved) {
      const fallbackNative: ResolvedSolverCommand = {
        runtimeKind: 'native',
        label: useMpi ? `Native FEniCSx (MPI x${ranks})` : 'Native FEniCSx',
        executable: useMpi ? mpiCmd : py,
        args: useMpi ? ['-np', String(ranks), py, scriptName] : [scriptName],
      };
      if (this.onboarding) {
        await this.onboarding.promptMissingDependency('fenicsx', scriptName, {
          onSelectPython: () => this.selectEnvironmentInteractive().then(() => undefined),
          onRunAnyway: () => this.executeSimulationTask(scriptUri, fallbackNative, useMpi, ranks),
        });
        return;
      }
      const action = await vscode.window.showWarningMessage(
        `DOLFINx was not detected in '${probe?.pythonExecutable ?? py}' (and no Singularity/Docker DOLFINx runtime found). Run anyway or select another environment?`,
        'Run Anyway',
        'Select Environment',
        'Cancel'
      );
      if (action === 'Select Environment') {
        await this.selectEnvironmentInteractive();
        return;
      }
      if (action !== 'Run Anyway') return;
      await this.executeSimulationTask(scriptUri, fallbackNative, useMpi, ranks);
      return;
    }

    await this.executeSimulationTask(scriptUri, resolved, useMpi, ranks);
  }

  private async executeSimulationTask(
    scriptUri: vscode.Uri,
    resolved: ResolvedSolverCommand,
    useMpi: boolean,
    ranks: number
  ): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const cwd = path.dirname(scriptUri.fsPath);
    const scriptName = path.basename(scriptUri.fsPath);
    const exec = resolved.shellCommandLine
      ? new vscode.ShellExecution(resolved.shellCommandLine, { cwd })
      : new vscode.ShellExecution(resolved.executable, resolved.args, { cwd });

    const taskScope =
      vscode.workspace.getWorkspaceFolder(scriptUri) ??
      (vscode.workspace.workspaceFolders?.length ? vscode.TaskScope.Workspace : vscode.TaskScope.Global);
    const task = new vscode.Task(
      { type: 'femWorkbench', solver: 'fenicsx', script: scriptUri.fsPath },
      taskScope,
      useMpi ? `FEniCSx (MPI x${ranks}): ${scriptName}` : `FEniCSx: ${scriptName}`,
      'FEM Workbench',
      exec
    );

    const startTime = Date.now();
    let execution: vscode.TaskExecution | undefined;
    let settled = false;
    let endGraceTimer: ReturnType<typeof setTimeout> | undefined;
    const isOurExecution = (ex: vscode.TaskExecution): boolean =>
      ex.task === task || (Boolean(execution) && ex === execution);
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (endGraceTimer) {
        clearTimeout(endGraceTimer);
        endGraceTimer = undefined;
      }
      sub.dispose();
      taskSub.dispose();
    };

    const sub = vscode.tasks.onDidEndTaskProcess(async (e) => {
      if (!isOurExecution(e.execution)) return;
      cleanup();
      if (e.exitCode !== 0) {
        vscode.window.showErrorMessage(
          `FEniCSx simulation '${scriptName}' exited with code ${e.exitCode ?? 'unknown'}.`
        );
        return;
      }
      vscode.window.showInformationMessage(`FEniCSx simulation '${scriptName}' completed (${resolved.label}).`);
      if (cfg.get<boolean>('autoOpenResults', true)) {
        await this.autoOpenGeneratedResults(scriptUri, startTime);
      }
    });

    const taskSub = vscode.tasks.onDidEndTask((e) => {
      if (!isOurExecution(e.execution) || settled || endGraceTimer) return;
      endGraceTimer = setTimeout(cleanup, 1000);
    });

    try {
      execution = await vscode.tasks.executeTask(task);
    } catch (err) {
      cleanup();
      vscode.window.showErrorMessage(`Failed to start FEniCSx task: ${String(err)}`);
    }
  }

  private async autoOpenGeneratedResults(scriptUri: vscode.Uri, sinceMs: number): Promise<void> {
    const dir = path.dirname(scriptUri.fsPath);
    const candidates: Array<{ uri: vscode.Uri; mtime: number }> = [];

    // 1. Check fem-workbench.json manifest declared results if present
    try {
      const manifestRaw = await fs.readFile(path.join(dir, 'fem-workbench.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw) as FemProjectManifest;
      for (const rel of manifest.results ?? []) {
        const full = path.resolve(dir, rel);
        try {
          const st = await fs.stat(full);
          candidates.push({ uri: vscode.Uri.file(full), mtime: st.mtimeMs });
        } catch {
          // Not produced
        }
      }
    } catch {
      // No manifest
    }

    // 2. Also scan script directory for recently written result files
    const resultExts = new Set(['.pvd', '.xdmf', '.vtu', '.vtp', '.vtk', '.rmed']);
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        const ext = path.extname(ent.name).toLowerCase();
        if (resultExts.has(ext) || (ent.isDirectory() && ext === '.bp')) {
          const st = await fs.stat(full);
          if (st.mtimeMs >= sinceMs - 2000) {
            candidates.push({ uri: vscode.Uri.file(full), mtime: st.mtimeMs });
          }
        }
      }
    } catch {
      // Ignore scan error
    }

    if (candidates.length === 0) return;
    candidates.sort((a, b) => b.mtime - a.mtime);
    const best = candidates[0].uri;
    const ext = path.extname(best.fsPath).toLowerCase();
    if (ext === '.bp') {
      await this.viewerProvider.openProgrammaticPanel(best);
    } else {
      await vscode.commands.executeCommand('vscode.openWith', best, FemViewerProvider.viewType);
    }
  }
}
