import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import { isZsetInpText } from '../parsers/zsetParser.js';
import {
  detectFemPythonScript,
  FemScriptDetection,
  pickNewestGeneratedFemFile,
  snapshotFemOutputDir,
} from './femScriptDetector.js';
import { FenicsxRunner } from './fenicsxRunner.js';
import { resolveDefaultDockerPlatform } from './onboardingHelpers.js';

const execFileAsync = promisify(execFile);

async function commandExistsOnPath(cmd: string): Promise<boolean> {
  if (!cmd) return false;
  if (cmd.includes('/') || cmd.includes('\\')) {
    try {
      await fs.access(cmd);
      return true;
    } catch {
      return false;
    }
  }
  const locator = process.platform === 'win32' ? 'where' : 'which';
  try {
    await execFileAsync(locator, [cmd], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function dockerImageExists(imageTag: string): Promise<boolean> {
  if (!imageTag) return false;
  try {
    await execFileAsync('docker', ['image', 'inspect', imageTag], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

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
    return [
      new vscode.CodeLens(topRange, {
        title: `$(play) ${det.actionTitle}`,
        tooltip: `Detected ${det.label} script (${det.runnerHint}). Click to run and auto-open generated mesh/results beside editor.`,
        command: 'femWorkbench.runFemScript',
        arguments: [document.uri],
      }),
    ];
  }
}

export class SmartScriptRunner {
  constructor(
    private readonly pythonBridge: PythonBridge,
    private readonly fenicsxRunner: FenicsxRunner,
    private readonly viewerProvider: FemViewerProvider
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
    if (!(await commandExistsOnPath(zrunBin))) {
      void this.promptMissingRunner(
        `Z-set runner ('${zrunBin}') was not found on PATH. Configure 'femWorkbench.zset.runner' or run on a Remote SSH Linux host with Z-set installed.`,
        'femWorkbench.zset.runner'
      );
      return;
    }

    const scriptDir = path.dirname(uri.fsPath);
    const stem = path.basename(uri.fsPath, path.extname(uri.fsPath));
    await this.executeFemTaskAndAutoOpen({
      targetUri: uri,
      scriptDir,
      label: 'Z-set',
      taskName: `Z-set (${zrunBin}): ${stem}`,
      solverId: 'zset',
      executable: zrunBin,
      args: [stem],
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
    failMessage: (code: number | undefined) => string;
    emptyResultMessage: string;
  }): Promise<void> {
    const beforeSnap = await snapshotFemOutputDir(opts.scriptDir);
    const shellExec = new vscode.ShellExecution(opts.executable, opts.args, { cwd: opts.scriptDir });
    const taskScope =
      vscode.workspace.getWorkspaceFolder(opts.targetUri) ??
      (vscode.workspace.workspaceFolders?.length ? vscode.TaskScope.Workspace : vscode.TaskScope.Global);
    const task = new vscode.Task(
      { type: 'femWorkbench', solver: opts.solverId, script: opts.targetUri.fsPath },
      taskScope,
      opts.taskName,
      'FEM Workbench',
      shellExec
    );
    task.presentationOptions = {
      reveal: vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Shared,
      clear: false,
    };

    // Attach completion listeners BEFORE executeTask; match by `task` identity (never wait for `execution`
    // assignment) and keep a 1s grace window in onDidEndTask so it never disposes procSub before procSub fires.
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
      procSub.dispose();
      taskSub.dispose();
    };

    const procSub = vscode.tasks.onDidEndTaskProcess(async (e) => {
      if (!isOurExecution(e.execution)) return;
      cleanup();

      if (e.exitCode !== 0) {
        void vscode.window.showErrorMessage(opts.failMessage(e.exitCode));
        return;
      }

      try {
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
      } catch (err: unknown) {
        void vscode.window.showErrorMessage(`Failed to open generated FEM result: ${String(err)}`);
      }
    });

    const taskSub = vscode.tasks.onDidEndTask((e) => {
      if (!isOurExecution(e.execution) || settled || endGraceTimer) return;
      endGraceTimer = setTimeout(cleanup, 1000);
    });

    try {
      execution = await vscode.tasks.executeTask(task);
    } catch (err: unknown) {
      cleanup();
      void vscode.window.showErrorMessage(`Failed to start ${opts.label} task: ${String(err)}`);
    }
  }

  private async resolveTaskCommand(
    det: FemScriptDetection,
    uri: vscode.Uri
  ): Promise<{ executable: string; args: string[] } | null> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const scriptDir = path.dirname(uri.fsPath);
    const scriptName = path.basename(uri.fsPath);

    if (det.kind === 'code_aster_py') {
      const runnerCfg = cfg.get<string>('codeAster.runner', 'auto').trim() || 'auto';
      const dockerImage = cfg.get<string>('codeAster.dockerImage', 'local/code-aster:latest').trim();
      const dockerPlatform = resolveDefaultDockerPlatform(
        process.platform,
        process.arch,
        cfg.get<string>('codeAster.dockerPlatform', '')
      );

      if (runnerCfg !== 'docker') {
        const directBin = runnerCfg === 'auto' ? 'run_aster' : runnerCfg;
        if (await commandExistsOnPath(directBin)) {
          return { executable: directBin, args: [scriptName] };
        }
      }

      if ((runnerCfg === 'auto' || runnerCfg === 'docker') && dockerImage && (await dockerImageExists(dockerImage))) {
        const dockerArgs = ['run', '--rm'];
        if (dockerPlatform) dockerArgs.push('--platform', dockerPlatform);
        dockerArgs.push('-v', `${scriptDir}:/work`, '-w', '/work', dockerImage, 'run_aster', scriptName);
        return { executable: 'docker', args: dockerArgs };
      }

      void this.promptMissingRunner(
        `Code_Aster runner ('run_aster' or Docker image '${dockerImage}') was not found.`,
        'femWorkbench.codeAster.runner'
      );
      return null;
    }

    if (det.kind === 'salome') {
      const salomeCfg = cfg.get<string>('salome.runner', 'auto').trim() || 'auto';
      const salomeBin = salomeCfg === 'auto' ? 'salome' : salomeCfg;
      if (await commandExistsOnPath(salomeBin)) {
        return { executable: salomeBin, args: ['-t', scriptName] };
      }
      void this.promptMissingRunner(
        `Salome executable ('${salomeBin}') was not found on PATH. Configure 'femWorkbench.salome.runner' or run on a Remote SSH Linux host with Salome-Meca installed.`,
        'femWorkbench.salome.runner'
      );
      return null;
    }

    if (det.kind === 'abaqus_py') {
      const abaqusCfg = cfg.get<string>('abaqusPath', '').trim() || 'abaqus';
      if (await commandExistsOnPath(abaqusCfg)) {
        return det.abaqusUsesCae
          ? { executable: abaqusCfg, args: ['cae', `noGUI=${scriptName}`] }
          : { executable: abaqusCfg, args: ['python', scriptName] };
      }
      void this.promptMissingRunner(
        `Abaqus CLI ('${abaqusCfg}') was not found on this machine. Configure 'femWorkbench.abaqusPath' or run on a machine/Remote SSH host with Abaqus installed.`,
        'femWorkbench.abaqusPath'
      );
      return null;
    }

    // ansys_py (PyMAPDL / PyDPF runs in the selected Python environment)
    const py = await this.pythonBridge.resolvePythonPath();
    return { executable: py, args: [scriptName] };
  }

  private async promptMissingRunner(message: string, settingKey: string): Promise<void> {
    const pick = await vscode.window.showWarningMessage(
      `FEM Workbench: ${message}`,
      'Configure Setting',
      'Open Setup Guide'
    );
    if (pick === 'Configure Setting') {
      await vscode.commands.executeCommand('workbench.action.openSettings', settingKey);
    } else if (pick === 'Open Setup Guide') {
      await vscode.commands.executeCommand('femWorkbench.openSetupGuide');
    }
  }
}
