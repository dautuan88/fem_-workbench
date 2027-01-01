import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import { isZsetInpText } from '../parsers/zsetParser.js';
import { ConfigurableSolverId, EnvironmentOnboardingManager } from './environmentOnboarding.js';
import {
  detectFemPythonScript,
  FemScriptDetection,
  pickNewestGeneratedFemFile,
  snapshotFemOutputDir,
} from './femScriptDetector.js';
import { FenicsxRunner } from './fenicsxRunner.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import {
  DEFAULT_CODE_ASTER_DOCKER_IMAGE,
  expandCommandTemplate,
  isCustomCommandTemplate,
  resolveAbaqusExecutable,
  resolveCodeAsterExecution,
  resolveCommandPath,
  resolveSalomeExecution,
  resolveZsetExecutable,
} from './solverRuntimeAdapter.js';

export class FemScriptCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this.changeEmitter.event;

  public refresh(): void {
    this.changeEmitter.fire();
  }

  public dispose(): void {
    this.changeEmitter.dispose();
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const fsLower = document.uri.fsPath.toLowerCase();
    if (fsLower.endsWith('.inp')) {
      const sample = document.getText(new vscode.Range(0, 0, 120, 0)).slice(0, 8000);
      if (!isZsetInpText(sample)) return [];
      return [
        new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
          title: '$(beaker) Run Z-set (Zrun) & Visualize',
          tooltip: 'Detected Z-set (.inp) deck. Click to run Zrun and auto-open generated .ut results beside editor.',
          command: 'femWorkbench.runZset',
          arguments: [document.uri],
        }),
      ];
    }
    if (document.languageId !== 'python' && !fsLower.endsWith('.py')) {
      return [];
    }
    const sample = document.getText(new vscode.Range(0, 0, 250, 0)).slice(0, 16000);
    const det = detectFemPythonScript(sample);
    if (!det) return [];

    const topRange = new vscode.Range(0, 0, 0, 0);
    const lenses = [
      new vscode.CodeLens(topRange, {
        title: `$(play) ${det.actionTitle}`,
        tooltip: `Detected ${det.label} script (${det.runnerHint}). Click to run and auto-open generated mesh/results beside editor.`,
        command: 'femWorkbench.runFemScript',
        arguments: [document.uri],
      }),
    ];
    if (det.kind === 'fenicsx') {
      lenses.push(
        new vscode.CodeLens(topRange, {
          title: '$(settings-gear) FEniCSx Run & PETSc Studio',
          tooltip: 'Configure Native/Docker runtime, MPI ranks, PETSC_OPTIONS presets, and view live SNES/KSP convergence.',
          command: 'femWorkbench.openFenicsxStudio',
          arguments: [document.uri],
        })
      );
    }
    return lenses;
  }
}

export class SmartScriptRunner {
  constructor(
    private readonly pythonBridge: PythonBridge,
    private readonly fenicsxRunner: FenicsxRunner,
    private readonly viewerProvider: FemViewerProvider,
    private readonly onboarding?: EnvironmentOnboardingManager
  ) {}

  public async runScriptAndVisualize(uri: vscode.Uri): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const operatingMode = cfg.get<string>('operatingMode', 'auto');
    if (operatingMode === 'visualizer-only') {
      void vscode.window.showWarningMessage(
        'Script execution is disabled while femWorkbench.operatingMode is set to "visualizer-only". Switch to Auto Mode in the FEM Status Bar to run scripts.'
      );
      return;
    }

    // Save dirty or untitled document before executing and re-bind URI if saved to disk
    let targetUri = uri;
    let openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === targetUri.toString());
    if (targetUri.scheme === 'untitled' || openDoc?.isUntitled) {
      await vscode.commands.executeCommand('workbench.action.files.save');
      const activeDoc = vscode.window.activeTextEditor?.document;
      if (activeDoc && !activeDoc.isUntitled && activeDoc.uri.scheme === 'file') {
        targetUri = activeDoc.uri;
        openDoc = activeDoc;
      } else {
        void vscode.window.showInformationMessage(
          'Please save this untitled Python script to a .py file on disk before running it.'
        );
        return;
      }
    } else if (openDoc?.isDirty) {
      const saved = await openDoc.save();
      if (!saved) return;
    }

    let sourceText = '';
    try {
      sourceText = openDoc ? openDoc.getText(new vscode.Range(0, 0, 250, 0)) : await fs.readFile(targetUri.fsPath, 'utf8');
    } catch (err: unknown) {
      void vscode.window.showErrorMessage(`Cannot read script '${path.basename(targetUri.fsPath)}': ${String(err)}`);
      return;
    }

    const det = detectFemPythonScript(sourceText);
    if (!det) {
      void vscode.window.showInformationMessage(
        `No supported FEM library import (gmsh, salome, code_aster, dolfinx/fenics, abaqus, ansys.mapdl/dpf) detected in '${path.basename(targetUri.fsPath)}'.`
      );
      return;
    }

    if (det.kind === 'gmsh') {
      // Gmsh 3D Studio runs the script and opens interactive 3D meshing/visualization beside the editor
      await this.viewerProvider.openProgrammaticPanel(targetUri);
      return;
    }

    if (det.kind === 'fenicsx') {
      await this.fenicsxRunner.runSimulation(targetUri, false);
      return;
    }

    const scriptDir = path.dirname(targetUri.fsPath);
    const scriptName = path.basename(targetUri.fsPath);

    const execSpec = await this.resolveTaskCommand(det, targetUri);
    if (!execSpec) return;

    await this.executeFemTaskAndAutoOpen({
      targetUri,
      scriptDir,
      label: det.label,
      taskName: `${det.label}: ${scriptName}`,
      solverId: det.kind,
      executable: execSpec.executable,
      args: execSpec.args,
      shellCommandLine: execSpec.shellCommandLine,
      failMessage: (code) =>
        `${det.label} script '${scriptName}' exited with code ${code ?? 'unknown'}. Check the terminal output.`,
      emptyResultMessage: `${det.label} script '${scriptName}' completed cleanly (no new mesh/result file detected in folder).`,
    });
  }

  /**
   * Run a Z-set (ZéBuLoN) `.inp` deck via `Zrun` (or configured `femWorkbench.zset.runner`)
   * and automatically open the generated `.ut` result beside the editor.
   */
  public async runZsetInp(uri: vscode.Uri): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    if (cfg.get<string>('operatingMode', 'auto') === 'visualizer-only') {
      void vscode.window.showWarningMessage(
        'Z-set execution is disabled while femWorkbench.operatingMode is set to "visualizer-only".'
      );
      return;
    }

    const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (openDoc?.isDirty) {
      const saved = await openDoc.save();
      if (!saved) return;
    }

    const zrunBin = cfg.get<string>('zset.runner', 'Zrun').trim() || 'Zrun';
    const scriptDir = path.dirname(uri.fsPath);
    const fileName = path.basename(uri.fsPath);
    const stem = path.basename(uri.fsPath, path.extname(uri.fsPath));

    let shellCommandLine: string | undefined;
    let resolvedZrun = zrunBin;
    if (isCustomCommandTemplate(zrunBin)) {
      shellCommandLine = expandCommandTemplate(zrunBin, { file: fileName, stem, dir: scriptDir });
    } else {
      const foundZrun = await resolveZsetExecutable(zrunBin);
      if (!foundZrun) {
        void this.promptMissingRunner(
          `Z-set runner ('${zrunBin}') was not found on PATH. Browse to your Zrun binary or configure a custom template.`,
          'femWorkbench.zset.runner',
          'zset'
        );
        return;
      }
      resolvedZrun = foundZrun;
    }

    await this.executeFemTaskAndAutoOpen({
      targetUri: uri,
      scriptDir,
      label: 'Z-set',
      taskName: `Z-set (${shellCommandLine ? 'custom' : path.basename(resolvedZrun)}): ${stem}`,
      solverId: 'zset',
      executable: resolvedZrun,
      args: [stem],
      shellCommandLine,
      failMessage: (code) =>
        `Z-set (${zrunBin}) on '${stem}.inp' exited with code ${code ?? 'unknown'}. Check the terminal output.`,
      emptyResultMessage: `Z-set (${zrunBin}) on '${stem}.inp' completed cleanly (no new .ut/.geof file detected).`,
    });
  }

  private async executeFemTaskAndAutoOpen(opts: {
    targetUri: vscode.Uri;
    scriptDir: string;
    label: string;
    taskName: string;
    solverId: string;
    executable: string;
    args: string[];
    shellCommandLine?: string;
    failMessage: (code: number | undefined) => string;
    emptyResultMessage: string;
  }): Promise<void> {
    const beforeSnap = await snapshotFemOutputDir(opts.scriptDir);
    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', solver: opts.solverId, script: opts.targetUri.fsPath },
      targetUri: opts.targetUri,
      name: opts.taskName,
      cwd: opts.scriptDir,
      executable: opts.executable,
      args: opts.args,
      shellCommandLine: opts.shellCommandLine,
      onStartError: (err) => {
        void vscode.window.showErrorMessage(`Failed to start ${opts.label} task: ${String(err)}`);
      },
      onDidEndProcess: async (exitCode) => {
        if (exitCode !== 0) {
          void vscode.window.showErrorMessage(opts.failMessage(exitCode));
          return;
        }
        const autoOpen = vscode.workspace.getConfiguration('femWorkbench').get<boolean>('autoOpenResults', true);
        if (!autoOpen) return;
        const afterSnap = await snapshotFemOutputDir(opts.scriptDir);
        const newest = pickNewestGeneratedFemFile(beforeSnap, afterSnap);
        if (newest) {
          await this.viewerProvider.openProgrammaticPanel(vscode.Uri.file(newest));
          void vscode.window.showInformationMessage(
            `${opts.label} finished — opened '${path.basename(newest)}' in FEM 3D Viewer.`
          );
        } else {
          void vscode.window.showInformationMessage(opts.emptyResultMessage);
        }
      },
    });
  }

  private async resolveTaskCommand(
    det: FemScriptDetection,
    uri: vscode.Uri
  ): Promise<{ executable: string; args: string[]; shellCommandLine?: string } | null> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const scriptDir = path.dirname(uri.fsPath);
    const scriptName = path.basename(uri.fsPath);

    if (det.kind === 'code_aster_py') {
      const resolved = await resolveCodeAsterExecution({
        runner: cfg.get<string>('codeAster.runner', 'auto').trim() || 'auto',
        dockerImage: cfg.get<string>('codeAster.dockerImage', DEFAULT_CODE_ASTER_DOCKER_IMAGE).trim(),
        dockerPlatform: cfg.get<string>('codeAster.dockerPlatform', ''),
        workDir: scriptDir,
        targetFile: scriptName,
        mode: 'script',
      });
      if (resolved) {
        return { executable: resolved.executable, args: resolved.args, shellCommandLine: resolved.shellCommandLine };
      }

      void this.promptMissingRunner(
        `Code_Aster runner (Docker/Podman image or native 'run_aster') was not found.`,
        'femWorkbench.codeAster.runner',
        'code_aster'
      );
      return null;
    }

    if (det.kind === 'salome') {
      const resolved = await resolveSalomeExecution({
        runner: cfg.get<string>('salome.runner', 'auto').trim() || 'auto',
        dockerImage: cfg.get<string>('salome.dockerImage', '').trim(),
        dockerPlatform: cfg.get<string>('codeAster.dockerPlatform', ''),
        workDir: scriptDir,
        scriptName,
      });
      if (resolved) {
        return { executable: resolved.executable, args: resolved.args, shellCommandLine: resolved.shellCommandLine };
      }
      void this.promptMissingRunner(
        `Salome runner (Docker/Podman image or native 'salome') was not found.`,
        'femWorkbench.salome.runner',
        'salome'
      );
      return null;
    }

    if (det.kind === 'abaqus_py') {
      const abaqusCfg = cfg.get<string>('abaqusPath', '').trim() || 'abaqus';
      const stem = path.basename(scriptName, path.extname(scriptName));
      if (isCustomCommandTemplate(abaqusCfg)) {
        return {
          executable: '',
          args: [],
          shellCommandLine: expandCommandTemplate(abaqusCfg, { file: scriptName, stem, dir: scriptDir }),
        };
      }
      const foundAbaqus = await resolveAbaqusExecutable(abaqusCfg);
      if (foundAbaqus) {
        return det.abaqusUsesCae
          ? { executable: foundAbaqus, args: ['cae', `noGUI=${scriptName}`] }
          : { executable: foundAbaqus, args: ['python', scriptName] };
      }
      void this.promptMissingRunner(
        `Abaqus CLI ('${abaqusCfg}') was not found on this machine. Browse to your Abaqus binary or run on a Remote SSH host with Abaqus installed.`,
        'femWorkbench.abaqusPath',
        'abaqus'
      );
      return null;
    }

    // ansys_py (PyMAPDL / PyDPF — uses selected Python unless femWorkbench.ansys.runner is a custom template or explicit Python interpreter; never feed .py to a native MAPDL binary like ansys252/ANSYS242.exe)
    const ansysCfg = cfg.get<string>('ansys.runner', '').trim();
    const looksLikeMapdlBinary = /^(?:ansys(?:\d{3,4})?|mapdl)(?:\.(?:exe|bat|cmd))?$/i.test(
      ansysCfg.split(/[\\/]/).pop() || ''
    );
    if (ansysCfg && !looksLikeMapdlBinary) {
      const stem = path.basename(scriptName, path.extname(scriptName));
      if (isCustomCommandTemplate(ansysCfg)) {
        return {
          executable: '',
          args: [],
          shellCommandLine: expandCommandTemplate(ansysCfg, { file: scriptName, stem, dir: scriptDir }),
        };
      }
      const foundAnsys = await resolveCommandPath(ansysCfg);
      if (foundAnsys) {
        return { executable: foundAnsys, args: [scriptName] };
      }
      void this.promptMissingRunner(
        `Configured ANSYS runner ('${ansysCfg}') was not found. Browse to your Python/ANSYS executable or reset to auto.`,
        'femWorkbench.ansys.runner',
        'ansys'
      );
      return null;
    }
    const py = await this.pythonBridge.resolvePythonPath();
    return { executable: py, args: [scriptName] };
  }

  private async promptMissingRunner(
    message: string,
    settingKey: string,
    solverId?: ConfigurableSolverId
  ): Promise<void> {
    const pick = await vscode.window.showWarningMessage(
      `FEM Workbench: ${message}`,
      'Configure Solver...',
      'Open Settings',
      'Open Setup Guide'
    );
    if (pick === 'Configure Solver...' && this.onboarding) {
      await this.onboarding.configureSolverRunnerInteractive(solverId);
    } else if (pick === 'Open Settings' || (pick === 'Configure Solver...' && !this.onboarding)) {
      await vscode.commands.executeCommand('workbench.action.openSettings', settingKey);
    } else if (pick === 'Open Setup Guide') {
      await vscode.commands.executeCommand('femWorkbench.openSetupGuide');
    }
  }
}
