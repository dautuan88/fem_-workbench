import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { EnvironmentProbe } from '../types/fem.js';
import {
  CodeAsterRunnerAvailability,
  detectMissingCapabilityKind,
  formatSetupGuideMarkdown,
  getLocalVenvPaths,
  MissingCapabilityKind,
  OperatingMode,
  OperatingStatusSummary,
  summarizeOperatingStatus,
} from './onboardingHelpers.js';

const execFileAsync = promisify(execFile);

interface BasePythonSpec {
  executable: string;
  prefixArgs: string[];
  version: string;
}

export class EnvironmentOnboardingManager implements vscode.Disposable {
  private readonly statusBar: vscode.StatusBarItem;
  private readonly outputChannel: vscode.OutputChannel;
  private readonly disposables: vscode.Disposable[] = [];
  private cachedProbe: EnvironmentProbe | null = null;
  private cachedAster: CodeAsterRunnerAvailability | undefined;
  private inflightRefresh: Promise<OperatingStatusSummary> | null = null;
  private lastPassivePromptAt = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly pythonBridge: PythonBridge,
    private readonly asterAvailabilityFn: () => Promise<CodeAsterRunnerAvailability>
  ) {
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBar.command = 'femWorkbench.environmentHub';
    this.statusBar.text = '$(layers) FEM Workbench';
    this.statusBar.tooltip = 'Click to open FEM Environment Hub (Visualizer Mode / Solver Setup)';
    this.statusBar.show();

    this.outputChannel = vscode.window.createOutputChannel('FEM Workbench Setup');
    this.disablesRegister();
  }

  private disablesRegister(): void {
    this.disposables.push(
      this.statusBar,
      this.outputChannel,
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('femWorkbench.operatingMode') ||
          e.affectsConfiguration('femWorkbench.pythonPath') ||
          e.affectsConfiguration('femWorkbench.codeAster') ||
          e.affectsConfiguration('femWorkbench.fenicsx')
        ) {
          void this.refreshStatusBar(true);
        }
      })
    );
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  public getOperatingMode(): OperatingMode {
    const raw = vscode.workspace
      .getConfiguration('femWorkbench')
      .get<string>('operatingMode', 'auto');
    return raw === 'visualizer-only' ? 'visualizer-only' : 'auto';
  }

  public async setOperatingMode(mode: OperatingMode): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const target =
      vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    await cfg.update('operatingMode', mode, target);
    await this.refreshStatusBar(false);
    const label =
      mode === 'visualizer-only'
        ? 'Visualizer-Only Mode (Zero-Python Viewer for VTK/VTU/VTP/PVD/PVTU/MED/RMED/MSH/INP/CDB/XDMF & Editors; script/solver prompts suppressed)'
        : 'Auto Solver Mode (Zero-Python file reading first; Python for meshing scripts & solver runs)';
    void vscode.window.showInformationMessage(`FEM Workbench switched to ${label}.`);
  }

  public async refreshStatusBar(forceProbe = true): Promise<OperatingStatusSummary> {
    if (this.inflightRefresh && !forceProbe) {
      return this.inflightRefresh;
    }

    const work = (async () => {
      if (forceProbe || !this.cachedProbe) {
        try {
          this.cachedProbe = await this.pythonBridge.probeEnvironment();
        } catch {
          this.cachedProbe = null;
        }
      }
      if (forceProbe || !this.cachedAster) {
        try {
          this.cachedAster = await this.asterAvailabilityFn();
        } catch {
          this.cachedAster = { available: false, cmd: 'run_aster', extraArgs: [], source: 'missing' };
        }
      }
      const summary = summarizeOperatingStatus(
        this.cachedProbe,
        this.getOperatingMode(),
        this.cachedAster
      );
      this.statusBar.text = summary.shortText;
      this.statusBar.tooltip = summary.tooltipLines.join('\n');
      return summary;
    })();

    this.inflightRefresh = work;
    try {
      return await work;
    } finally {
      if (this.inflightRefresh === work) {
        this.inflightRefresh = null;
      }
    }
  }

  public async getLastKnownSummary(): Promise<OperatingStatusSummary> {
    return this.refreshStatusBar(false);
  }

  public async selectOperatingModeInteractive(): Promise<void> {
    const cur = this.getOperatingMode();
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: `$(layers) Auto Mode ${cur === 'auto' ? '(Current)' : ''}`,
          description: 'Use Pure-TS viewer plus Python / Gmsh / FEniCSx / Code_Aster when installed',
          mode: 'auto' as OperatingMode,
        },
        {
          label: `$(eye) Visualizer-Only Mode ${cur === 'visualizer-only' ? '(Current)' : ''}`,
          description: 'Zero-install mode for restricted workstations; suppresses solver missing prompts',
          mode: 'visualizer-only' as OperatingMode,
        },
      ],
      { placeHolder: 'Select FEM Workbench operating mode' }
    );
    if (!picked) return;
    await this.setOperatingMode(picked.mode);
  }

  public async openEnvironmentHub(onSelectPython: () => Promise<void>, onInspectEnv: () => Promise<void>): Promise<void> {
    const summary = await this.refreshStatusBar(true);
    const items: Array<vscode.QuickPickItem & { action: () => Promise<unknown> }> = [
      {
        label: `$(layers) Status: ${summary.modeLabel}`,
        description: `Pure-TS ✅ | Core ${summary.pythonCoreReady ? '✅' : '❌'} | Gmsh ${summary.gmshReady ? '✅' : '❌'} | FEniCSx ${summary.fenicsxReady ? '✅' : '❌'} | Code_Aster ${summary.codeAsterReady ? '✅' : '❌'}`,
        detail: 'View detailed diagnostics for all detected packages and executables',
        action: onInspectEnv,
      },
      {
        label: '$(python) Select Existing Python / Conda Environment',
        description: this.cachedProbe?.pythonExecutable ?? 'Auto-detect',
        detail: 'Point FEM Workbench to an existing Conda, venv, or system Python (read-only)',
        action: onSelectPython,
      },
      {
        label: '$(cloud-download) Setup Local Python & Gmsh (.venv — Opt-In)',
        description: 'Installs numpy, h5py & gmsh into local .venv (no admin rights)',
        detail: 'Asks explicit confirmation first; creates .venv in workspace or extension storage',
        action: () => this.setupLocalVenvInteractive(),
      },
      {
        label: '$(beaker) Configure Code_Aster Runner (Native / Singularity .sif / Docker / Podman)',
        description: vscode.workspace.getConfiguration('femWorkbench').get<string>('codeAster.runner', 'auto'),
        detail: 'Choose auto-detect, Salome-Meca Singularity (.sif), Docker/Podman container, or custom executable/template',
        action: () => this.configureCodeAsterRunnerInteractive(),
      },
      {
        label:
          summary.mode === 'visualizer-only'
            ? '$(layers) Switch to Auto Solver Mode'
            : '$(eye) Switch to Visualizer-Only Mode',
        description: 'Toggle whether missing solver prompts are suppressed',
        detail: 'Visualizer-Only keeps Zero-Python reading for VTU/PVTU/VTP/VTK/PVD/MED/RMED/MSH/INP/CDB/XDMF & editors active',
        action: () =>
          this.setOperatingMode(summary.mode === 'visualizer-only' ? 'auto' : 'visualizer-only'),
      },
      {
        label: '$(book) Open Installation, Docker & Remote SSH Guide',
        description: 'Official links & setup steps for FEniCSx, Code_Aster, Gmsh and SSH servers',
        action: () => this.openSetupGuide(),
      },
    ];

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'FEM Workbench Environment Hub — Choose an action',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (picked) {
      await picked.action();
    }
  }

  public async configureCodeAsterRunnerInteractive(): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const dockerImage = cfg.get<string>('codeAster.dockerImage', 'local/code-aster:latest');
    const sifImage = cfg.get<string>('codeAster.singularityImage', '');
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: '$(search) Auto-Detect (Native run_aster/as_run/cave -> Singularity .sif -> Docker/Podman)',
          description: 'Recommended cross-platform default',
          choice: 'auto',
        },
        {
          label: `$(package) Select Salome-Meca / Code_Aster Singularity (.sif) Image...`,
          description: sifImage || 'Official Salome-Meca Apptainer/Singularity container (Linux/HPC)',
          choice: 'singularity',
        },
        {
          label: `$(vm) Use Built-In Docker / Podman Container Runner (${dockerImage})`,
          description: 'Runs Code_Aster cleanly inside Docker or rootless Podman on macOS, Windows & Linux',
          choice: 'docker',
        },
        {
          label: '$(folder-opened) Browse Custom Executable / Wrapper Script...',
          description: 'Pick run_aster, as_run, cave, .sh, or .bat script',
          choice: 'browse',
        },
      ],
      { placeHolder: 'Configure how FEM Workbench executes Code_Aster studies' }
    );
    if (!picked) return undefined;
    if (picked.choice === 'browse') {
      return this.browseCodeAsterRunnerInteractive();
    }
    const target =
      vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    if (picked.choice === 'singularity') {
      const sifPicked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        filters: { 'Singularity / Apptainer Image': ['sif', 'simg'] },
        title: 'Select Salome-Meca / Code_Aster Singularity (.sif) Image',
      });
      if (!sifPicked || sifPicked.length === 0) return undefined;
      await cfg.update('codeAster.singularityImage', sifPicked[0].fsPath, target);
      await cfg.update('codeAster.runner', 'singularity', target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(
        `FEM Workbench Code_Aster Singularity image set to '${path.basename(sifPicked[0].fsPath)}'.`
      );
      return 'singularity';
    }
    await cfg.update('codeAster.runner', picked.choice, target);
    if (picked.choice === 'docker') {
      const enteredImg = await vscode.window.showInputBox({
        prompt: 'Docker / Podman image tag for Code_Aster',
        value: dockerImage,
        validateInput: (v) => (v.trim() ? null : 'Container image tag cannot be empty'),
      });
      if (enteredImg && enteredImg.trim() !== dockerImage) {
        await cfg.update('codeAster.dockerImage', enteredImg.trim(), target);
      }
    }
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench Code_Aster runner set to '${picked.choice}'.`);
    return picked.choice;
  }

  public async browseCodeAsterRunnerInteractive(): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      title: 'Select Code_Aster Runner (run_aster, as_run, cave, or Docker wrapper script)',
    });
    if (!picked || picked.length === 0) return undefined;
    const runnerPath = picked[0].fsPath;
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const target =
      vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    await cfg.update('codeAster.runner', runnerPath, target);
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench Code_Aster runner set to '${runnerPath}'.`);
    return runnerPath;
  }

  public async openSetupGuide(): Promise<vscode.TextDocument> {
    const [probe, asterAvail] = await Promise.all([
      this.pythonBridge.probeEnvironment().catch(() => this.cachedProbe),
      this.asterAvailabilityFn().catch(
        (): CodeAsterRunnerAvailability => ({ available: false, cmd: 'run_aster', extraArgs: [], source: 'missing' })
      ),
    ]);
    this.cachedProbe = probe;
    this.cachedAster = asterAvail;

    const md = formatSetupGuideMarkdown(probe, this.getOperatingMode(), asterAvail);
    const doc = await vscode.workspace.openTextDocument({
      language: 'markdown',
      content: md,
    });
    await vscode.window.showTextDocument(doc, { preview: true });
    return doc;
  }

  private async findBasePythonForVenv(): Promise<BasePythonSpec | null> {
    const configured = vscode.workspace
      .getConfiguration('femWorkbench')
      .get<string>('pythonPath', '')
      .trim();
    const probes: Array<{ executable: string; prefixArgs: string[] }> = [];
    if (configured) {
      probes.push({ executable: configured, prefixArgs: [] });
    }
    if (process.platform === 'win32') {
      probes.push({ executable: 'py', prefixArgs: ['-3'] });
      probes.push({ executable: 'python', prefixArgs: [] });
    } else {
      probes.push({ executable: 'python3', prefixArgs: [] });
      probes.push({ executable: 'python', prefixArgs: [] });
      probes.push({ executable: '/opt/homebrew/bin/python3', prefixArgs: [] });
      probes.push({ executable: '/usr/local/bin/python3', prefixArgs: [] });
      probes.push({ executable: '/usr/bin/python3', prefixArgs: [] });
    }

    for (const candidate of probes) {
      try {
        const { stdout } = await execFileAsync(
          candidate.executable,
          [...candidate.prefixArgs, '-c', 'import sys, venv; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'],
          { timeout: 4000 }
        );
        const ver = stdout.trim();
        const [maj, min] = ver.split('.').map((n) => parseInt(n, 10));
        if (maj > 3 || (maj === 3 && min >= 10)) {
          return { executable: candidate.executable, prefixArgs: candidate.prefixArgs, version: ver };
        }
      } catch {
        // Try next Python candidate
      }
    }
    return null;
  }

  public async setupLocalVenvInteractive(): Promise<boolean> {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    await fs.mkdir(this.context.globalStorageUri.fsPath, { recursive: true });
    const paths = getLocalVenvPaths(workspaceRoot, this.context.globalStorageUri.fsPath);
    const locationDesc =
      paths.targetKind === 'workspace'
        ? `workspace folder (${paths.venvDir})`
        : `extension storage (${paths.venvDir})`;

    const confirm = await vscode.window.showInformationMessage(
      `Create an isolated Python virtual environment in ${locationDesc} and install 'numpy', 'h5py', and 'gmsh'? No system Python or admin privileges are required.`,
      { modal: true },
      'Create & Install',
      'Open Setup Guide'
    );

    if (confirm === 'Open Setup Guide') {
      await this.openSetupGuide();
      return false;
    }
    if (confirm !== 'Create & Install') {
      return false;
    }

    const basePy = await this.findBasePythonForVenv();
    if (!basePy) {
      const choice = await vscode.window.showErrorMessage(
        'No Python >= 3.10 interpreter with venv module was found on PATH. Install Python 3.10+ or use Remote SSH.',
        'Open Setup Guide'
      );
      if (choice === 'Open Setup Guide') {
        await this.openSetupGuide();
      }
      return false;
    }

    this.outputChannel.show(true);
    this.outputChannel.appendLine(`[FEM Setup] Base Python ${basePy.version}: ${basePy.executable}`);
    this.outputChannel.appendLine(`[FEM Setup] Target venv: ${paths.venvDir}`);

    return vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'FEM Workbench: Setting up local Python & Gmsh (.venv)...',
        cancellable: true,
      },
      async (progress, token) => {
        const controller = new AbortController();
        const sub = token.onCancellationRequested(() => controller.abort());
        try {
          progress.report({ message: 'Creating isolated virtual environment...' });
          try {
            await fs.access(paths.pythonExecutable);
            this.outputChannel.appendLine(`[FEM Setup] Reusing existing interpreter at ${paths.pythonExecutable}`);
          } catch {
            this.outputChannel.appendLine(
              `[cmd] ${basePy.executable} ${[...basePy.prefixArgs, '-m', 'venv', paths.venvDir].join(' ')}`
            );
            await execFileAsync(
              basePy.executable,
              [...basePy.prefixArgs, '-m', 'venv', paths.venvDir],
              { timeout: 120_000, signal: controller.signal }
            );
          }

          progress.report({ message: 'Installing numpy, h5py, gmsh via pip...' });
          const pipArgs = ['-m', 'pip', 'install', '--upgrade', 'numpy', 'h5py', 'gmsh'];
          this.outputChannel.appendLine(`[cmd] ${paths.pythonExecutable} ${pipArgs.join(' ')}`);
          const res = await execFileAsync(paths.pythonExecutable, pipArgs, {
            timeout: 300_000,
            maxBuffer: 16 * 1024 * 1024,
            signal: controller.signal,
          });
          if (res.stdout) this.outputChannel.appendLine(res.stdout);
          if (res.stderr) this.outputChannel.appendLine(res.stderr);

          progress.report({ message: 'Verifying installation...' });
          await this.pythonBridge.setSelectedPython(paths.pythonExecutable);
          const probe = await this.pythonBridge.probeEnvironment(paths.pythonExecutable);
          this.cachedProbe = probe;
          await this.refreshStatusBar(false);

          const okAll = Boolean(
            probe.packages.numpy?.installed && probe.packages.h5py?.installed && probe.gmshReady
          );
          if (!okAll) {
            throw new Error(
              `Verification failed after install (numpy=${probe.packages.numpy?.installed}, h5py=${probe.packages.h5py?.installed}, gmsh=${probe.gmshReady}).`
            );
          }

          void vscode.window.showInformationMessage(
            `FEM Workbench backend ready in ${paths.venvDir} (numpy ${probe.packages.numpy?.version ?? ''}, h5py ${probe.packages.h5py?.version ?? ''}, gmsh ${probe.packages.gmsh?.version ?? ''}).`
          );
          return true;
        } catch (err: unknown) {
          if (token.isCancellationRequested) {
            this.outputChannel.appendLine('[FEM Setup] Cancelled by user.');
            return false;
          }
          const e = err as { stderr?: string; stdout?: string; message?: string };
          if (e.stdout) this.outputChannel.appendLine(e.stdout);
          if (e.stderr) this.outputChannel.appendLine(e.stderr);
          this.outputChannel.appendLine(`[FEM Setup Error] ${e.message ?? String(err)}`);
          const act = await vscode.window.showErrorMessage(
            `Local Python setup failed: ${e.message ?? String(err)}`,
            'View Setup Log',
            'Open Setup Guide',
            'Visualizer-Only Mode'
          );
          if (act === 'View Setup Log') {
            this.outputChannel.show(true);
          } else if (act === 'Open Setup Guide') {
            await this.openSetupGuide();
          } else if (act === 'Visualizer-Only Mode') {
            await this.setOperatingMode('visualizer-only');
          }
          return false;
        } finally {
          sub.dispose();
        }
      }
    );
  }

  public async handleBackendError(
    errorMessage: string,
    fileExt: string,
    contextLabel: string,
    onSelectPython: () => Promise<void>
  ): Promise<void> {
    const kind = detectMissingCapabilityKind(errorMessage, fileExt);
    if (!kind) return;
    await this.promptMissingDependency(kind, contextLabel, {
      passive: true,
      onSelectPython,
    });
  }

  public async promptMissingDependency(
    kind: MissingCapabilityKind,
    contextLabel: string,
    opts: {
      passive?: boolean;
      onSelectPython?: () => Promise<void>;
      onRunAnyway?: () => Promise<void>;
      onConfiguredRetry?: () => Promise<void>;
    } = {}
  ): Promise<void> {
    const mode = this.getOperatingMode();
    if (opts.passive) {
      if (mode === 'visualizer-only') return;
      const now = Date.now();
      if (now - this.lastPassivePromptAt < 5000) return;
      this.lastPassivePromptAt = now;
    }

    if (kind === 'python' || kind === 'h5py' || kind === 'gmsh') {
      const what =
        kind === 'gmsh'
          ? `Gmsh Python API ('gmsh')`
          : kind === 'h5py'
            ? `Python backend ('numpy' + 'h5py')`
            : `Python FEM backend`;
      const action = await vscode.window.showWarningMessage(
        `${what} is not available for '${contextLabel}'. Zero-Python viewing of pre-existing VTU/PVTU/VTP/VTK/PVD/MED/RMED/MSH/INP/CDB/XDMF files still works without Python.`,
        'Setup Local .venv',
        'Select Python Env',
        'Install Guide',
        'Visualizer-Only Mode'
      );
      if (action === 'Setup Local .venv') {
        const ok = await this.setupLocalVenvInteractive();
        if (ok && opts.onConfiguredRetry) await opts.onConfiguredRetry();
      } else if (action === 'Select Python Env' && opts.onSelectPython) {
        await opts.onSelectPython();
        await this.refreshStatusBar(true);
        if (opts.onConfiguredRetry) await opts.onConfiguredRetry();
      } else if (action === 'Install Guide') {
        await this.openSetupGuide();
      } else if (action === 'Visualizer-Only Mode') {
        await this.setOperatingMode('visualizer-only');
      }
      return;
    }

    if (kind === 'fenicsx') {
      const modeSwitchBtn =
        mode === 'visualizer-only' ? 'Switch to Auto Mode' : 'Visualizer-Only Mode';
      const msg =
        mode === 'visualizer-only'
          ? `FEM Workbench is in Visualizer-Only Mode (FEniCSx execution check skipped for '${contextLabel}'). Switch to Auto Mode or select a Conda/Remote SSH Python with dolfinx.`
          : `FEniCSx (DOLFINx) was not detected for '${contextLabel}'. Select an existing Conda/venv/SSH Python, or view Docker & Remote SSH setup.`;
      const buttons = opts.onRunAnyway
        ? ['Select Python Env', 'Install & SSH Guide', 'Run Anyway', modeSwitchBtn]
        : ['Select Python Env', 'Install & SSH Guide', modeSwitchBtn];
      const action = await vscode.window.showWarningMessage(msg, ...buttons);
      if (action === 'Select Python Env' && opts.onSelectPython) {
        await opts.onSelectPython();
        await this.refreshStatusBar(true);
      } else if (action === 'Install & SSH Guide') {
        await this.openSetupGuide();
      } else if (action === 'Run Anyway' && opts.onRunAnyway) {
        await opts.onRunAnyway();
      } else if (action === 'Visualizer-Only Mode') {
        await this.setOperatingMode('visualizer-only');
      } else if (action === 'Switch to Auto Mode') {
        await this.setOperatingMode('auto');
      }
      return;
    }

    if (kind === 'code_aster') {
      const modeSwitchBtn =
        mode === 'visualizer-only' ? 'Switch to Auto Mode' : 'Visualizer-Only Mode';
      const msg =
        mode === 'visualizer-only'
          ? `FEM Workbench is in Visualizer-Only Mode (Code_Aster runner missing for '${contextLabel}'). Link run_aster/as_run or open over Remote SSH.`
          : `Code_Aster runner (run_aster / as_run / cave) was not found for '${contextLabel}'. Link your local binary/Docker script or use Remote SSH.`;
      const buttons = opts.onRunAnyway
        ? ['Configure Runner / Docker', 'Docker & SSH Guide', 'Run Anyway', modeSwitchBtn]
        : ['Configure Runner / Docker', 'Docker & SSH Guide', modeSwitchBtn];
      const action = await vscode.window.showWarningMessage(msg, ...buttons);
      if (action === 'Configure Runner / Docker') {
        const picked = await this.configureCodeAsterRunnerInteractive();
        if (picked && opts.onConfiguredRetry) {
          await opts.onConfiguredRetry();
        }
      } else if (action === 'Docker & SSH Guide') {
        await this.openSetupGuide();
      } else if (action === 'Run Anyway' && opts.onRunAnyway) {
        await opts.onRunAnyway();
      } else if (action === 'Visualizer-Only Mode') {
        await this.setOperatingMode('visualizer-only');
      } else if (action === 'Switch to Auto Mode') {
        await this.setOperatingMode('auto');
      }
    }
  }
}
