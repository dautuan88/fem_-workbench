import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import { buildPetscOptionsString, FenicsxStudioConfig } from '../parsers/fenicsxPetscParser.js';
import { FemProjectManifest } from '../types/fem.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import { FemFileSnapshotEntry, pickNewestGeneratedFemFile, snapshotFemOutputDir } from './femScriptDetector.js';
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
    const scriptName = path.basename(scriptUri.fsPath);
    const cwd = path.dirname(scriptUri.fsPath);
    const runner = (cfg.get<string>('fenicsx.runner', 'auto').trim() || 'auto').toLowerCase();
    const customCommand = cfg.get<string>('fenicsx.customCommand', '').trim();
    const singularityImage = cfg.get<string>('fenicsx.singularityImage', '').trim();
    const dockerImage = cfg.get<string>('fenicsx.dockerImage', 'dolfinx/dolfinx:stable').trim();
    const configuredFenicsxPy = cfg.get<string>('fenicsx.pythonPath', '').trim();

    const needsPythonProbe = !customCommand && (runner === 'auto' || runner === 'native');
    let py = configuredFenicsxPy || 'python3';
    let probe: Awaited<ReturnType<PythonBridge['probeEnvironment']>> | null = null;
    let nativeDolfinxReady = false;

    if (needsPythonProbe) {
      py = configuredFenicsxPy || (await this.pythonBridge.resolvePythonPath());
      probe = await this.pythonBridge.probeEnvironment(py).catch(() => null);
      nativeDolfinxReady = Boolean(probe?.fenicsxReady);
      // Auto-discover any local Conda/venv Python with DOLFINx installed when the active Python lacks it
      if (!nativeDolfinxReady) {
        const discoveredDolfinxPy = await this.pythonBridge.findPythonWithModule('dolfinx', configuredFenicsxPy);
        if (discoveredDolfinxPy) {
          py = discoveredDolfinxPy;
          nativeDolfinxReady = true;
        }
      }
    }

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
      nativeDolfinxReady,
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
        `DOLFINx was not detected in '${probe?.pythonExecutable ?? py}' (and no Singularity/Docker DOLFINx runtime found). Run anyway or configure FEniCSx?`,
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

  public async runSimulationWithStudioConfig(
    scriptUri: vscode.Uri,
    studioCfg: FenicsxStudioConfig,
    hooks?: {
      monitorLogFile?: string;
      onTaskReady?: (requestStop: () => Promise<void>) => void;
      onFinished?: (exitCode: number | undefined) => void | Promise<void>;
    }
  ): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    if (cfg.get<string>('operatingMode', 'auto') === 'visualizer-only') {
      void vscode.window.showWarningMessage(
        'FEniCSx execution is disabled while femWorkbench.operatingMode is set to "visualizer-only".'
      );
      await hooks?.onFinished?.(1);
      return;
    }

    const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === scriptUri.toString());
    if (openDoc?.isDirty) await openDoc.save();

    const scriptName = path.basename(scriptUri.fsPath);
    const cwd = path.dirname(scriptUri.fsPath);
    const customCommand = cfg.get<string>('fenicsx.customCommand', '').trim();
    const singularityImage = cfg.get<string>('fenicsx.singularityImage', '').trim();
    const configuredFenicsxPy = cfg.get<string>('fenicsx.pythonPath', '').trim();
    const ranks = Math.max(1, Math.trunc(studioCfg.ranks) || 1);

    const needsPythonProbe = !customCommand && (studioCfg.runtime === 'auto' || studioCfg.runtime === 'native');
    let py = configuredFenicsxPy || 'python3';
    let nativeDolfinxReady = false;
    if (needsPythonProbe) {
      py = configuredFenicsxPy || (await this.pythonBridge.resolvePythonPath());
      const probe = await this.pythonBridge.probeEnvironment(py).catch(() => null);
      nativeDolfinxReady = Boolean(probe?.fenicsxReady);
      if (!nativeDolfinxReady) {
        const discovered = await this.pythonBridge.findPythonWithModule('dolfinx', configuredFenicsxPy);
        if (discovered) {
          py = discovered;
          nativeDolfinxReady = true;
        }
      }
    }

    const configuredMpi = cfg.get<string>('fenicsx.mpiCommand', 'mpirun');
    const mpiCmd = studioCfg.useMpi ? await resolveMpiExecutable(py, configuredMpi) : configuredMpi;
    const resolved = await resolveFenicsxExecution({
      runner: studioCfg.runtime,
      customCommand,
      singularityImage,
      dockerImage: studioCfg.dockerImage,
      pythonExecutable: py,
      nativeDolfinxReady,
      useMpi: studioCfg.useMpi,
      ranks,
      mpiCommand: mpiCmd,
      workDir: cwd,
      scriptName,
    });

    if (!resolved) {
      void vscode.window.showErrorMessage(
        `No FEniCSx runtime found for mode '${studioCfg.runtime}' (Conda/venv dolfinx or Docker '${studioCfg.dockerImage}').`
      );
      await hooks?.onFinished?.(1);
      return;
    }

    const petscOpts = buildPetscOptionsString(studioCfg);
    const launcherPath = path.join(this.pythonBridge.getBundledPythonRoot(), 'fem_workbench_core', 'fenicsx_studio_launch.py');
    const studioEnv: Record<string, string> = {};
    if (petscOpts) studioEnv.PETSC_OPTIONS = petscOpts;
    if (hooks?.monitorLogFile) studioEnv.FEM_PETSC_MONITOR_LOG = hooks.monitorLogFile;
    if (studioCfg.kspType !== 'default') studioEnv.FEM_PETSC_KSP_TYPE = studioCfg.kspType;
    if (studioCfg.pcType !== 'default') studioEnv.FEM_PETSC_PC_TYPE = studioCfg.pcType;
    if (studioCfg.pcType === 'lu' && studioCfg.luSolver !== 'default') studioEnv.FEM_PETSC_LU_SOLVER = studioCfg.luSolver;
    studioEnv.FEM_PETSC_SNES_MONITOR = studioCfg.snesMonitor ? '1' : '0';
    studioEnv.FEM_PETSC_KSP_MONITOR = studioCfg.kspMonitor ? '1' : '0';

    let taskResolved = resolved;
    let env: Record<string, string> | undefined;
    if (resolved.runtimeKind === 'docker' || resolved.runtimeKind === 'podman') {
      const rmIdx = resolved.args.indexOf('--rm');
      const nextArgs = [...resolved.args];
      const inject: string[] = [];
      for (const [k, v] of Object.entries(studioEnv)) {
        inject.push('-e', `${k}=${v}`);
      }
      inject.push('-v', `${launcherPath.replace(/\\/g, '/')}:/tmp/_fwb_fenicsx_launch.py:ro`);
      nextArgs.splice(rmIdx >= 0 ? rmIdx + 1 : 1, 0, ...inject);
      const sIdx = nextArgs.lastIndexOf(scriptName);
      if (sIdx >= 0) {
        nextArgs.splice(sIdx, 0, '/tmp/_fwb_fenicsx_launch.py');
      }
      taskResolved = { ...resolved, args: nextArgs };
    } else if (resolved.runtimeKind === 'native') {
      const nextArgs = [...resolved.args];
      const sIdx = nextArgs.lastIndexOf(scriptName);
      if (sIdx >= 0) {
        nextArgs.splice(sIdx, 0, launcherPath);
      }
      taskResolved = { ...resolved, args: nextArgs };
      env = studioEnv;
    } else {
      env = studioEnv;
    }

    await this.executeSimulationTask(scriptUri, taskResolved, studioCfg.useMpi, ranks, {
      env,
      onTaskReady: hooks?.onTaskReady,
      onFinished: hooks?.onFinished,
    });
  }

  private async executeSimulationTask(
    scriptUri: vscode.Uri,
    resolved: ResolvedSolverCommand,
    useMpi: boolean,
    ranks: number,
    extra?: {
      env?: Record<string, string>;
      onTaskReady?: (requestStop: () => Promise<void>) => void;
      onFinished?: (exitCode: number | undefined) => void | Promise<void>;
    }
  ): Promise<void> {
    const cwd = path.dirname(scriptUri.fsPath);
    const scriptName = path.basename(scriptUri.fsPath);
    const startTime = Date.now();
    const beforeSnap = await snapshotFemOutputDir(cwd);

    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', solver: 'fenicsx', script: scriptUri.fsPath },
      targetUri: scriptUri,
      name: useMpi ? `FEniCSx (MPI x${ranks}): ${scriptName}` : `FEniCSx: ${scriptName}`,
      cwd,
      executable: resolved.executable,
      args: resolved.args,
      shellCommandLine: resolved.shellCommandLine,
      env: extra?.env,
      onTaskReady: extra?.onTaskReady,
      onStartError: (err) => {
        vscode.window.showErrorMessage(`Failed to start FEniCSx task: ${String(err)}`);
        void extra?.onFinished?.(1);
      },
      onDidEndProcess: async (exitCode) => {
        await extra?.onFinished?.(exitCode);
        if (exitCode !== 0) {
          vscode.window.showErrorMessage(
            `FEniCSx simulation '${scriptName}' exited with code ${exitCode ?? 'unknown'}.`
          );
          return;
        }
        vscode.window.showInformationMessage(`FEniCSx simulation '${scriptName}' completed (${resolved.label}).`);
        const autoOpenNow = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('autoOpenResults', true);
        if (autoOpenNow) {
          await this.autoOpenGeneratedResults(scriptUri, startTime, beforeSnap);
        }
      },
    });
  }

  private async autoOpenGeneratedResults(
    scriptUri: vscode.Uri,
    sinceMs: number,
    beforeSnap: ReadonlyMap<string, FemFileSnapshotEntry>
  ): Promise<void> {
    const dir = path.dirname(scriptUri.fsPath);
    // 1. Recursive snapshot diff (scans script dir + all subdirs up to depth 2, prioritizing .pvd/.xdmf/.bp over .vtu shards)
    const afterSnap = await snapshotFemOutputDir(dir);
    let bestPath = pickNewestGeneratedFemFile(beforeSnap, afterSnap);

    // 2. Fallback: check fem-workbench.json manifest declared results (supports paths outside script dir)
    if (!bestPath) {
      const candidates: Array<{ fsPath: string; mtime: number }> = [];
      try {
        const manifestRaw = await fs.readFile(path.join(dir, 'fem-workbench.json'), 'utf8');
        const manifest = JSON.parse(manifestRaw) as FemProjectManifest;
        for (const rel of manifest.results ?? []) {
          const full = path.resolve(dir, rel);
          try {
            const st = await fs.stat(full);
            if (st.mtimeMs >= sinceMs - 2000) {
              candidates.push({ fsPath: full, mtime: st.mtimeMs });
            }
          } catch {
            // Not produced
          }
        }
      } catch {
        // No manifest
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => b.mtime - a.mtime);
        bestPath = candidates[0].fsPath;
      }
    }

    if (!bestPath) return;
    const best = vscode.Uri.file(bestPath);
    const ext = path.extname(best.fsPath).toLowerCase();
    if (ext === '.bp') {
      await this.viewerProvider.openProgrammaticPanel(best);
    } else {
      await vscode.commands.executeCommand('vscode.openWith', best, FemViewerProvider.viewType, vscode.ViewColumn.Beside);
    }
  }
}
