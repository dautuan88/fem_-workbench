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
  formatTerminalInstallCommand,
  getLocalVenvPaths,
  getOpenSourceSolverInstallPlans,
  MissingCapabilityKind,
  OperatingMode,
  OperatingStatusSummary,
  summarizeOperatingStatus,
} from './onboardingHelpers.js';

import {
  ContainerEngine,
  ContainerSolverKind,
  DEFAULT_CODE_ASTER_DOCKER_IMAGE,
  discoverAbaqusExecutables,
  discoverAnsysExecutables,
  discoverZsetExecutables,
  isValidContainerImageTag,
  listLocalContainerImages,
  rankContainerImagesForSolver,
  resolveCommandPath,
} from './solverRuntimeAdapter.js';

export type ConfigurableSolverId = 'code_aster' | 'salome' | 'fenicsx' | 'zset' | 'abaqus' | 'ansys';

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
          e.affectsConfiguration('femWorkbench.salome') ||
          e.affectsConfiguration('femWorkbench.fenicsx') ||
          e.affectsConfiguration('femWorkbench.zset') ||
          e.affectsConfiguration('femWorkbench.abaqusPath') ||
          e.affectsConfiguration('femWorkbench.ansys')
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
    await cfg.update('operatingMode', mode, this.getConfigTarget());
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
        label: '$(cloud-download) Install Open-Source Solvers (Gmsh / FEniCSx / Salome / Code_Aster)...',
        description: 'Opt-in Docker pull, Conda env, local .venv, or .deb / .sif guide',
        detail: 'Always asks explicit confirmation and runs visibly in a VS Code terminal',
        action: () => this.installOpenSourceSolverInteractive(),
      },
      {
        label: '$(tools) Configure Solver Runners, Paths & Docker Versions...',
        description: 'Code_Aster • Salome • FEniCSx • Z-set • Abaqus • ANSYS',
        detail: 'Browse local executables or pick installed Docker/Podman image versions per solver',
        action: () => this.configureSolverRunnerInteractive(),
      },
      {
        label: '$(beaker) Configure Code_Aster Runner (Docker / Podman / Native)',
        description: vscode.workspace.getConfiguration('femWorkbench').get<string>('codeAster.runner', 'auto'),
        detail: 'Quick shortcut for Code_Aster Docker image/tag or native executable',
        action: () => this.configureSolverRunnerInteractive('code_aster'),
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

  private getConfigTarget(): vscode.ConfigurationTarget {
    return vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
  }

  private async pickDockerImageInteractive(
    solver: ContainerSolverKind,
    currentImage: string,
    defaultPlaceholder: string
  ): Promise<{ engine: ContainerEngine; imageTag: string } | undefined> {
    const { engine, images } = await listLocalContainerImages();
    const chosenEngine: ContainerEngine = engine ?? 'docker';
    const ranked = rankContainerImagesForSolver(images, solver, currentImage);

    type ImgItem = vscode.QuickPickItem & { imageTag?: string; custom?: boolean };
    const items: ImgItem[] = ranked.map((img) => {
      const isCurrent = currentImage.trim() && img.ref.toLowerCase() === currentImage.trim().toLowerCase();
      return {
        label: `${img.matchesSolver ? '$(star-full)' : '$(vm)'} ${img.ref}${isCurrent ? ' (Current)' : ''}`,
        description: `${chosenEngine} • ${img.size || 'local image'}`,
        detail: img.matchesSolver
          ? `Recommended local ${solver} image (${img.repository}:${img.tag})`
          : `Local ${chosenEngine} image`,
        imageTag: img.ref,
      };
    });

    items.push({
      label: '$(edit) Enter custom Docker / Podman image:tag...',
      description: currentImage || defaultPlaceholder,
      detail:
        images.length === 0
          ? `No local ${chosenEngine} images detected (ensure Docker/Podman daemon is running or enter tag manually)`
          : 'Type any Docker Hub or local image:tag manually',
      custom: true,
    });

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder:
        images.length > 0
          ? `Select local ${chosenEngine} image & version for ${solver} (${images.length} installed)`
          : `Enter Docker / Podman image:tag for ${solver}`,
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return undefined;

    if (picked.custom || !picked.imageTag) {
      const entered = await vscode.window.showInputBox({
        prompt: `Docker / Podman image:tag for ${solver}`,
        value: currentImage || defaultPlaceholder,
        validateInput: (v) =>
          isValidContainerImageTag(v)
            ? null
            : 'Enter a valid image:tag (no spaces and cannot start with "-")',
      });
      if (!entered?.trim() || !isValidContainerImageTag(entered)) return undefined;
      return { engine: chosenEngine, imageTag: entered.trim() };
    }
    return { engine: chosenEngine, imageTag: picked.imageTag };
  }

  public async configureSolverRunnerInteractive(solverId?: ConfigurableSolverId): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    let chosenSolver = solverId;
    if (!chosenSolver) {
      const pickedSolver = await vscode.window.showQuickPick<
        vscode.QuickPickItem & { id: ConfigurableSolverId }
      >(
        [
          {
            id: 'code_aster',
            label: '$(beaker) Code_Aster',
            description: `${cfg.get<string>('codeAster.runner', 'auto')} | Docker: ${cfg.get<string>('codeAster.dockerImage', DEFAULT_CODE_ASTER_DOCKER_IMAGE)}`,
            detail: 'Auto-detect, pick local Docker/Podman image version, or browse run_aster/as_run/cave',
          },
          {
            id: 'salome',
            label: '$(circuit-board) Salome',
            description: `${cfg.get<string>('salome.runner', 'auto')} | Docker: ${cfg.get<string>('salome.dockerImage', '') || 'auto'}`,
            detail: 'Auto-detect, pick local Docker/Podman image version, or browse salome executable',
          },
          {
            id: 'fenicsx',
            label: '$(flame) FEniCSx / DOLFINx',
            description: `${cfg.get<string>('fenicsx.runner', 'auto')} | Docker: ${cfg.get<string>('fenicsx.dockerImage', 'dolfinx/dolfinx:stable')}`,
            detail: 'Auto-detect, pick/browse DOLFINx Conda/venv Python, select .sif, or pick local Docker image version',
          },
          {
            id: 'zset',
            label: '$(symbol-event) Z-set (ZéBuLoN)',
            description: cfg.get<string>('zset.runner', 'Zrun'),
            detail: 'Browse Zrun executable/wrapper script or configure custom HPC/SSH template',
          },
          {
            id: 'abaqus',
            label: '$(package) Abaqus',
            description: cfg.get<string>('abaqusPath', '') || 'abaqus (PATH)',
            detail: 'Browse abaqus executable/wrapper script or configure Remote SSH host for .odb extraction',
          },
          {
            id: 'ansys',
            label: '$(rocket) ANSYS (PyMAPDL / Mechanical)',
            description: cfg.get<string>('ansys.runner', '') || 'auto (Python)',
            detail: 'Browse ANSYS/PyMAPDL executable or Python interpreter, or custom command template',
          },
        ],
        {
          placeHolder: 'Select a FEM solver to configure executable path, .sif image, or Docker version',
          matchOnDescription: true,
          matchOnDetail: true,
        }
      );
      if (!pickedSolver) return undefined;
      chosenSolver = pickedSolver.id;
    }

    if (chosenSolver === 'code_aster') return this.configureCodeAsterRunnerInteractive();
    if (chosenSolver === 'salome') return this.configureSalomeRunnerInteractive();
    if (chosenSolver === 'fenicsx') return this.configureFenicsxRunnerInteractive();
    if (chosenSolver === 'zset') return this.configureSimpleCliSolverInteractive('zset');
    if (chosenSolver === 'abaqus') return this.configureSimpleCliSolverInteractive('abaqus');
    return this.configureSimpleCliSolverInteractive('ansys');
  }

  public async configureCodeAsterRunnerInteractive(): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const dockerImage = cfg.get<string>('codeAster.dockerImage', DEFAULT_CODE_ASTER_DOCKER_IMAGE);
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: '$(search) Auto-Detect (Native run_aster/as_run/cave -> Docker/Podman)',
          description: 'Recommended cross-platform default',
          choice: 'auto',
        },
        {
          label: `$(vm) Select Local Docker / Podman Image & Version...`,
          description: dockerImage || 'Choose from locally installed Docker/Podman images',
          choice: 'docker',
        },
        {
          label: '$(folder-opened) Browse Executable / Wrapper Script...',
          description: 'Pick run_aster, as_run, cave, .sh, or .bat script',
          choice: 'browse',
        },
        {
          label: '$(terminal) Custom Shell Command Template...',
          description: 'Supports {file}, {stem}, {dir}, {wslDir}',
          choice: 'template',
        },
      ],
      { placeHolder: 'Configure how FEM Workbench executes Code_Aster studies' }
    );
    if (!picked) return undefined;
    if (picked.choice === 'browse') {
      return this.browseCodeAsterRunnerInteractive();
    }
    const target = this.getConfigTarget();
    if (picked.choice === 'docker') {
      const chosen = await this.pickDockerImageInteractive('code_aster', dockerImage, DEFAULT_CODE_ASTER_DOCKER_IMAGE);
      if (!chosen) return undefined;
      await cfg.update('codeAster.dockerImage', chosen.imageTag, target);
      await cfg.update('codeAster.runner', chosen.engine, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(
        `FEM Workbench Code_Aster ${chosen.engine} image set to '${chosen.imageTag}'.`
      );
      return chosen.imageTag;
    }
    if (picked.choice === 'template') {
      const tpl = await vscode.window.showInputBox({
        prompt: 'Custom Code_Aster shell command template ({file}, {stem}, {dir}, {wslDir})',
        value: cfg.get<string>('codeAster.runner', 'auto').includes('{')
          ? cfg.get<string>('codeAster.runner', '')
          : 'module load code_aster && run_aster {file}',
        validateInput: (v) => (v.trim() ? null : 'Template cannot be empty'),
      });
      if (!tpl?.trim()) return undefined;
      await cfg.update('codeAster.runner', tpl.trim(), target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench Code_Aster custom template saved.`);
      return tpl.trim();
    }
    await cfg.update('codeAster.runner', 'auto', target);
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench Code_Aster runner set to 'auto'.`);
    return 'auto';
  }

  public async configureSalomeRunnerInteractive(): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const dockerImage = cfg.get<string>('salome.dockerImage', '');
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: '$(search) Auto-Detect (Native salome -> Docker/Podman)',
          description: 'Recommended cross-platform default',
          choice: 'auto',
        },
        {
          label: '$(vm) Select Local Docker / Podman Image & Version...',
          description: dockerImage || 'e.g. simvia/salome:latest (lists installed local images)',
          choice: 'docker',
        },
        {
          label: '$(folder-opened) Browse Salome Executable / Wrapper Script...',
          description: 'Pick salome, runSalome, .sh, or .bat',
          choice: 'browse',
        },
        {
          label: '$(terminal) Custom Shell Command Template...',
          description: 'Supports {file}, {stem}, {dir}, {wslDir}',
          choice: 'template',
        },
      ],
      { placeHolder: 'Configure how FEM Workbench executes Salome meshing scripts' }
    );
    if (!picked) return undefined;
    const target = this.getConfigTarget();

    if (picked.choice === 'browse') {
      const browsed = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        title: 'Select Salome Executable or Wrapper Script',
      });
      if (!browsed || browsed.length === 0) return undefined;
      await cfg.update('salome.runner', browsed[0].fsPath, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench Salome runner set to '${browsed[0].fsPath}'.`);
      return browsed[0].fsPath;
    }
    if (picked.choice === 'docker') {
      const chosen = await this.pickDockerImageInteractive('salome', dockerImage, 'simvia/salome:latest');
      if (!chosen) return undefined;
      await cfg.update('salome.dockerImage', chosen.imageTag, target);
      await cfg.update('salome.runner', chosen.engine, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(
        `FEM Workbench Salome ${chosen.engine} image set to '${chosen.imageTag}'.`
      );
      return chosen.imageTag;
    }
    if (picked.choice === 'template') {
      const curSalRunner = cfg.get<string>('salome.runner', 'auto');
      const tpl = await vscode.window.showInputBox({
        prompt: 'Custom Salome shell command template ({file}, {stem}, {dir}, {wslDir})',
        value: curSalRunner.includes('{') ? curSalRunner : 'salome -t --shutdown-servers=1 {file}',
        validateInput: (v) => (v.trim() ? null : 'Template cannot be empty'),
      });
      if (!tpl?.trim()) return undefined;
      await cfg.update('salome.runner', tpl.trim(), target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench Salome custom template saved.`);
      return tpl.trim();
    }
    await cfg.update('salome.runner', 'auto', target);
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench Salome runner set to 'auto'.`);
    return 'auto';
  }

  public async configureFenicsxRunnerInteractive(): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const dockerImage = cfg.get<string>('fenicsx.dockerImage', 'dolfinx/dolfinx:stable');
    const sifImage = cfg.get<string>('fenicsx.singularityImage', '');
    const fenicsxPy = cfg.get<string>('fenicsx.pythonPath', '');
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: '$(search) Auto-Detect (Conda/venv/.deb DOLFINx -> Singularity .sif -> Docker/Podman)',
          description: 'Recommended cross-platform default',
          choice: 'auto',
        },
        {
          label: '$(python) Select / Browse DOLFINx Python / Conda Environment...',
          description: fenicsxPy || 'Pick a Conda/venv/system Python with dolfinx installed',
          choice: 'python',
        },
        {
          label: '$(vm) Select Local Docker / Podman Image & Version...',
          description: dockerImage || 'e.g. dolfinx/dolfinx:stable (lists installed local images)',
          choice: 'docker',
        },
        {
          label: '$(package) Select FEniCSx / DOLFINx Singularity (.sif) Image...',
          description: sifImage || 'Apptainer/Singularity .sif container (Linux/HPC)',
          choice: 'singularity',
        },
        {
          label: '$(terminal) Custom Shell Command Template...',
          description: 'Supports {file}, {stem}, {dir}, {wslDir}, {ranks}',
          choice: 'template',
        },
      ],
      { placeHolder: 'Configure how FEM Workbench executes FEniCSx / DOLFINx simulations' }
    );
    if (!picked) return undefined;
    const target = this.getConfigTarget();

    if (picked.choice === 'python') {
      const candidates = await this.pythonBridge.discoverPythonCandidates();
      const pyItems: Array<vscode.QuickPickItem & { pythonPath?: string }> = candidates.map((c) => ({
        label: c.label,
        description: c.pythonPath,
        pythonPath: c.pythonPath,
      }));
      pyItems.push({
        label: '$(folder-opened) Browse Python Executable...',
        description: 'Select Conda, Miniforge, venv, or system Python binary',
      });
      const pyPicked = await vscode.window.showQuickPick(pyItems, {
        placeHolder: 'Select Python interpreter for FEniCSx / DOLFINx',
      });
      if (!pyPicked) return undefined;
      let chosenPy = pyPicked.pythonPath;
      if (!chosenPy) {
        const browsed = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          title: 'Select FEniCSx / DOLFINx Python Executable',
        });
        if (!browsed || browsed.length === 0) return undefined;
        chosenPy = browsed[0].fsPath;
      }
      await cfg.update('fenicsx.pythonPath', chosenPy, target);
      await cfg.update('fenicsx.customCommand', '', target);
      await cfg.update('fenicsx.runner', 'native', target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench FEniCSx Python set to '${chosenPy}'.`);
      return chosenPy;
    }
    if (picked.choice === 'singularity') {
      const sifPicked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        filters: { 'Singularity / Apptainer Image': ['sif', 'simg'] },
        title: 'Select FEniCSx / DOLFINx Singularity (.sif) Image',
      });
      if (!sifPicked || sifPicked.length === 0) return undefined;
      await cfg.update('fenicsx.singularityImage', sifPicked[0].fsPath, target);
      await cfg.update('fenicsx.customCommand', '', target);
      await cfg.update('fenicsx.runner', 'singularity', target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(
        `FEM Workbench FEniCSx Singularity image set to '${path.basename(sifPicked[0].fsPath)}'.`
      );
      return 'singularity';
    }
    if (picked.choice === 'docker') {
      const chosen = await this.pickDockerImageInteractive('fenicsx', dockerImage, 'dolfinx/dolfinx:stable');
      if (!chosen) return undefined;
      await cfg.update('fenicsx.dockerImage', chosen.imageTag, target);
      await cfg.update('fenicsx.customCommand', '', target);
      await cfg.update('fenicsx.runner', chosen.engine, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(
        `FEM Workbench FEniCSx ${chosen.engine} image set to '${chosen.imageTag}'.`
      );
      return chosen.imageTag;
    }
    if (picked.choice === 'template') {
      const tpl = await vscode.window.showInputBox({
        prompt: 'Custom FEniCSx shell command template ({file}, {stem}, {dir}, {wslDir}, {ranks})',
        value: cfg.get<string>('fenicsx.customCommand', '') || 'mpirun -n {ranks} python3 {file}',
        validateInput: (v) => (v.trim() ? null : 'Template cannot be empty'),
      });
      if (!tpl?.trim()) return undefined;
      await cfg.update('fenicsx.customCommand', tpl.trim(), target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench FEniCSx custom template saved.`);
      return tpl.trim();
    }
    await cfg.update('fenicsx.customCommand', '', target);
    await cfg.update('fenicsx.runner', 'auto', target);
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench FEniCSx runner set to 'auto'.`);
    return 'auto';
  }

  private async configureSimpleCliSolverInteractive(
    solver: 'zset' | 'abaqus' | 'ansys'
  ): Promise<string | undefined> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const meta =
      solver === 'zset'
        ? {
            name: 'Z-set (ZéBuLoN)',
            settingKey: 'zset.runner',
            defaultVal: 'Zrun',
            sampleTemplate: 'module load zset && Zrun {stem}',
          }
        : solver === 'abaqus'
          ? {
              name: 'Abaqus',
              settingKey: 'abaqusPath',
              defaultVal: '',
              sampleTemplate: 'module load abaqus && abaqus python {file}',
            }
          : {
              name: 'ANSYS MAPDL',
              settingKey: 'ansys.runner',
              defaultVal: '',
              sampleTemplate: 'module load ansys && ansys251 -b -j {stem} -i {file} -np {ranks}',
            };

    const current = cfg.get<string>(meta.settingKey, meta.defaultVal);
    const items: Array<vscode.QuickPickItem & { choice: string; detectedPath?: string }> = [];

    if (solver === 'abaqus') {
      const detected = await discoverAbaqusExecutables();
      for (const cand of detected) {
        const isCurrent = current.trim() && cand.path.toLowerCase() === current.trim().toLowerCase();
        items.push({
          label: `${cand.versionSortKey >= 999999 ? '$(star-full)' : '$(terminal)'} ${cand.label}${isCurrent ? ' (Current)' : ''}`,
          description: cand.path,
          detail: 'Auto-discovered SIMULIA Abaqus CLI (used by .export_abaqus, Abaqus Python meshing & .odb viewer)',
          choice: 'detected',
          detectedPath: cand.path,
        });
      }
    } else if (solver === 'zset') {
      const detected = await discoverZsetExecutables();
      for (const cand of detected) {
        const isCurrent = current.trim() && cand.path.toLowerCase() === current.trim().toLowerCase();
        items.push({
          label: `$(star-full) ${cand.label}${isCurrent ? ' (Current)' : ''}`,
          description: cand.path,
          detail: 'Auto-discovered Z-set Zrun CLI (used by .export_zset Job Studio & Z-set .inp CodeLens)',
          choice: 'detected',
          detectedPath: cand.path,
        });
      }
    } else if (solver === 'ansys') {
      const detected = await discoverAnsysExecutables();
      for (const cand of detected) {
        const isCurrent = current.trim() && cand.path.toLowerCase() === current.trim().toLowerCase();
        items.push({
          label: `${cand.versionSortKey >= 999999 ? '$(star-full)' : '$(terminal)'} ${cand.label}${isCurrent ? ' (Current)' : ''}`,
          description: cand.path,
          detail: 'Auto-discovered ANSYS MAPDL CLI (used by .export_ansys Job Studio)',
          choice: 'detected',
          detectedPath: cand.path,
        });
      }
    }

    items.push(
      {
        label:
          solver === 'abaqus'
            ? '$(search) Auto-Detect Abaqus (PATH + SIMULIA standard dirs)'
            : solver === 'ansys'
              ? '$(search) Auto-Detect ANSYS MAPDL (PATH + AWP_ROOTxxx + standard dirs)'
              : solver === 'zset'
                ? '$(search) Auto-Detect Z-set Zrun (PATH + $Z7PATH + standard dirs)'
                : `$(search) Auto-Detect on PATH (${meta.defaultVal || 'default'})`,
        description: 'Reset to default auto-detection',
        choice: 'auto',
      },
      {
        label: `$(folder-opened) Browse ${meta.name} Executable / Wrapper Script...`,
        description: current || 'Pick local executable, .sh, or .bat script',
        choice: 'browse',
      },
      {
        label: '$(terminal) Custom Shell Command Template...',
        description: 'Supports {file}, {stem}, {dir}, {wslDir}',
        choice: 'template',
      }
    );
    if (solver === 'abaqus') {
      items.push({
        label: '$(remote) Configure Remote SSH Host for .odb Extraction...',
        description: cfg.get<string>('abaqusSshHost', '') || 'e.g. user@hpc.company.com',
        choice: 'ssh',
      });
    }

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `Configure ${meta.name} executable path or runner`,
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return undefined;
    const target = this.getConfigTarget();

    if (picked.choice === 'detected' && picked.detectedPath) {
      await cfg.update(meta.settingKey, picked.detectedPath, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench ${meta.name} path set to '${picked.detectedPath}'.`);
      return picked.detectedPath;
    }

    if (picked.choice === 'browse') {
      const browsed = await vscode.window.showOpenDialog({
        canSelectMany: false,
        canSelectFiles: true,
        canSelectFolders: false,
        title: `Select ${meta.name} Executable or Wrapper Script`,
      });
      if (!browsed || browsed.length === 0) return undefined;
      await cfg.update(meta.settingKey, browsed[0].fsPath, target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench ${meta.name} path set to '${browsed[0].fsPath}'.`);
      return browsed[0].fsPath;
    }
    if (picked.choice === 'template') {
      const tpl = await vscode.window.showInputBox({
        prompt: `Custom ${meta.name} shell command template ({file}, {stem}, {dir}, {wslDir})`,
        value: current.includes('{') ? current : meta.sampleTemplate,
        validateInput: (v) => (v.trim() ? null : 'Template cannot be empty'),
      });
      if (!tpl?.trim()) return undefined;
      await cfg.update(meta.settingKey, tpl.trim(), target);
      await this.refreshStatusBar(true);
      void vscode.window.showInformationMessage(`FEM Workbench ${meta.name} custom template saved.`);
      return tpl.trim();
    }
    if (picked.choice === 'ssh' && solver === 'abaqus') {
      const host = await vscode.window.showInputBox({
        prompt: 'SSH host with Abaqus installed (e.g. user@hpc.company.com, empty to clear)',
        value: cfg.get<string>('abaqusSshHost', ''),
      });
      if (host === undefined) return undefined;
      await cfg.update('abaqusSshHost', host.trim(), target);
      void vscode.window.showInformationMessage(
        host.trim()
          ? `FEM Workbench Abaqus Remote SSH host set to '${host.trim()}'.`
          : 'FEM Workbench Abaqus Remote SSH host cleared.'
      );
      return host.trim();
    }
    await cfg.update(meta.settingKey, meta.defaultVal, target);
    await this.refreshStatusBar(true);
    void vscode.window.showInformationMessage(`FEM Workbench ${meta.name} reset to auto-detect.`);
    return meta.defaultVal || 'auto';
  }

  public async installOpenSourceSolverInteractive(): Promise<string | undefined> {
    const plans = getOpenSourceSolverInstallPlans();
    type InstallItem = vscode.QuickPickItem & { installKind: 'gmsh_venv' | 'plan' | 'guide'; planIdx?: number };
    const items: InstallItem[] = [
      {
        installKind: 'gmsh_venv',
        label: '$(cloud-download) Gmsh + Python Core — Setup Local .venv (numpy, h5py, gmsh)',
        description: 'Native on Windows, macOS & Linux (no admin rights)',
        detail: 'Creates isolated .venv and installs numpy, h5py, and gmsh via pip',
      },
      ...plans.map((p, idx) => ({
        installKind: 'plan' as const,
        planIdx: idx,
        label: p.label,
        description: p.description,
        detail: `Command: ${p.command}`,
      })),
      {
        installKind: 'guide',
        label: '$(book) Open Full Installation Guide (.deb, Singularity .sif, Remote SSH)',
        description: 'Ubuntu PPA, Docker/Podman, HPC Apptainer & official links',
        detail: 'View step-by-step instructions for all platforms',
      },
    ];

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Install an open-source FEA solver (opt-in — confirms before running)',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return undefined;

    if (picked.installKind === 'gmsh_venv') {
      const ok = await this.setupLocalVenvInteractive();
      return ok ? 'gmsh_venv' : undefined;
    }
    if (picked.installKind === 'guide' || picked.planIdx === undefined) {
      await this.openSetupGuide();
      return 'guide';
    }

    const plan = plans[picked.planIdx];
    const resolvedBin =
      plan.requiresBinary === 'docker'
        ? (await resolveCommandPath('docker')) ?? (await resolveCommandPath('podman'))
        : (await resolveCommandPath('conda')) ?? (await resolveCommandPath('mamba')) ?? (await resolveCommandPath('micromamba'));

    if (!resolvedBin) {
      const act = await vscode.window.showWarningMessage(
        `FEM Workbench: '${plan.requiresBinary}' was not found on this machine. Install ${plan.requiresBinary} first or open the Setup Guide.`,
        'Open Setup Guide',
        'Official Download Page'
      );
      if (act === 'Open Setup Guide') {
        await this.openSetupGuide();
      } else if (act === 'Official Download Page') {
        await vscode.env.openExternal(vscode.Uri.parse(plan.docsUrl));
      }
      return undefined;
    }

    const effectiveCmd = formatTerminalInstallCommand(plan, resolvedBin, process.platform, vscode.env.shell);

    const confirm = await vscode.window.showInformationMessage(
      `Run the following command in a VS Code terminal?\n\n${effectiveCmd}`,
      { modal: true },
      'Run in Terminal',
      'Open Setup Guide'
    );
    if (confirm === 'Open Setup Guide') {
      await this.openSetupGuide();
      return undefined;
    }
    if (confirm !== 'Run in Terminal') return undefined;

    const term = vscode.window.createTerminal({ name: `FEM Install: ${plan.id}` });
    term.show(true);
    term.sendText(effectiveCmd, true);
    void vscode.window.showInformationMessage(
      `Running '${effectiveCmd}' in terminal. Once finished, FEM Workbench will auto-detect the installed runtime.`
    );
    return plan.id;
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
    await cfg.update('codeAster.runner', runnerPath, this.getConfigTarget());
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
        ? ['Configure FEniCSx / Docker', 'Select Python Env', 'Install & SSH Guide', 'Run Anyway', modeSwitchBtn]
        : ['Configure FEniCSx / Docker', 'Select Python Env', 'Install & SSH Guide', modeSwitchBtn];
      const action = await vscode.window.showWarningMessage(msg, ...buttons);
      if (action === 'Configure FEniCSx / Docker') {
        await this.configureSolverRunnerInteractive('fenicsx');
      } else if (action === 'Select Python Env' && opts.onSelectPython) {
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
