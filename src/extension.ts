import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from './backend/pythonBridge.js';
import { AbaqusExportFormEditorProvider } from './editors/abaqusExportFormEditor.js';
import { AnsysExportFormEditorProvider } from './editors/ansysExportFormEditor.js';
import { ExportFormEditorProvider } from './editors/exportFormEditor.js';
import { FemViewerProvider } from './editors/femViewerProvider.js';
import { ZsetExportFormEditorProvider } from './editors/zsetExportFormEditor.js';
import { decodeFwbAny } from './parsers/fwbCodec.js';
import { isZsetInpText } from './parsers/zsetParser.js';
import { AbaqusRunner } from './solvers/abaqusRunner.js';
import { AnsysRunner } from './solvers/ansysRunner.js';
import { CodeAsterRunner } from './solvers/codeAsterRunner.js';
import { CodeAsterLanguageSupport } from './solvers/commLanguageSupport.js';
import { EnvironmentOnboardingManager } from './solvers/environmentOnboarding.js';
import {
  buildMultiCaseSummaryCsv,
  MultiCaseSummaryRow,
  summarizeNormalizedCase,
} from './solvers/multiCaseSummary.js';
import { isFemPythonSource, isFenicsxPythonSource, isGmshPythonSource } from './solvers/onboardingHelpers.js';
import { detectFemPythonScript } from './solvers/femScriptDetector.js';
import { disposeFemTaskStatusBar, manageRunningFemTasks } from './solvers/femTaskRunner.js';
import { FenicsxRunner } from './solvers/fenicsxRunner.js';
import { FenicsxStudioPanel } from './solvers/fenicsxStudioPanel.js';
import { buildStandaloneOdbToVtuScript } from './solvers/odbToVtuTemplate.js';
import { FemScriptCodeLensProvider, SmartScriptRunner } from './solvers/smartScriptRunner.js';
import { generateSimulationStudyInteractive } from './solvers/studyGenerator.js';
import { ZsetRunner } from './solvers/zsetRunner.js';
import { FemProjectExplorer } from './views/femProjectExplorer.js';

function resolveTargetUri(arg?: unknown, extensionUri?: vscode.Uri): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri) return arg;
  if (typeof arg === 'string' && arg.trim()) {
    const trimmed = arg.trim();
    if (!path.isAbsolute(trimmed) && extensionUri) {
      return vscode.Uri.joinPath(extensionUri, ...trimmed.split(/[\\/]+/));
    }
    return vscode.Uri.file(trimmed);
  }
  if (arg && typeof arg === 'object' && 'resourceUri' in arg) {
    const maybe = (arg as { resourceUri?: vscode.Uri }).resourceUri;
    if (maybe instanceof vscode.Uri) return maybe;
  }
  return vscode.window.activeTextEditor?.document.uri;
}

export function activate(context: vscode.ExtensionContext): void {
  const pythonBridge = new PythonBridge(context);
  const codeAsterRunner = new CodeAsterRunner(context, undefined, pythonBridge);
  const onboarding = new EnvironmentOnboardingManager(context, pythonBridge, () =>
    codeAsterRunner.inspectRunnerAvailability()
  );
  codeAsterRunner.setOnboarding(onboarding);

  const viewerProvider = new FemViewerProvider(context, pythonBridge, onboarding);
  const fenicsxRunner = new FenicsxRunner(pythonBridge, viewerProvider, onboarding);
  const fenicsxStudio = new FenicsxStudioPanel(fenicsxRunner);
  const abaqusRunner = new AbaqusRunner(viewerProvider);
  abaqusRunner.setOnboarding(onboarding);
  const zsetRunner = new ZsetRunner(viewerProvider);
  zsetRunner.setOnboarding(onboarding);
  const ansysRunner = new AnsysRunner(viewerProvider);
  ansysRunner.setOnboarding(onboarding);
  const smartScriptRunner = new SmartScriptRunner(pythonBridge, fenicsxRunner, viewerProvider, onboarding);
  const scriptCodeLensProvider = new FemScriptCodeLensProvider();
  const commSupport = new CodeAsterLanguageSupport(context);
  const explorer = new FemProjectExplorer(context.extensionUri);

  // Trigger non-blocking initial probe so Status Bar displays Visualizer Mode vs Solver Ready cleanly
  void onboarding.refreshStatusBar(false);

  const lastPyCtx = { fem: false, gmsh: false, fenicsx: false, smart: false, zsetInp: false };
  const setPyCtx = (fem: boolean, gmsh: boolean, fenicsx: boolean, smart: boolean, zsetInp: boolean) => {
    if (lastPyCtx.fem !== fem) {
      lastPyCtx.fem = fem;
      void vscode.commands.executeCommand('setContext', 'femWorkbench.activePyIsFem', fem);
    }
    if (lastPyCtx.gmsh !== gmsh) {
      lastPyCtx.gmsh = gmsh;
      void vscode.commands.executeCommand('setContext', 'femWorkbench.activePyIsGmsh', gmsh);
    }
    if (lastPyCtx.fenicsx !== fenicsx) {
      lastPyCtx.fenicsx = fenicsx;
      void vscode.commands.executeCommand('setContext', 'femWorkbench.activePyIsFenicsx', fenicsx);
    }
    if (lastPyCtx.smart !== smart) {
      lastPyCtx.smart = smart;
      void vscode.commands.executeCommand('setContext', 'femWorkbench.activePyIsSmartFem', smart);
      scriptCodeLensProvider.refresh();
    }
    if (lastPyCtx.zsetInp !== zsetInp) {
      lastPyCtx.zsetInp = zsetInp;
      void vscode.commands.executeCommand('setContext', 'femWorkbench.activeInpIsZset', zsetInp);
      scriptCodeLensProvider.refresh();
    }
  };
  const syncActivePyContext = (editor: vscode.TextEditor | undefined) => {
    if (!editor) {
      setPyCtx(false, false, false, false, false);
      return;
    }
    const ext = path.extname(editor.document.uri.fsPath).toLowerCase();
    if (ext === '.inp') {
      const sample = editor.document.getText(new vscode.Range(0, 0, 120, 0)).slice(0, 8000);
      setPyCtx(false, false, false, false, isZsetInpText(sample));
      return;
    }
    if (editor.document.languageId !== 'python' && ext !== '.py') {
      setPyCtx(false, false, false, false, false);
      return;
    }
    const sample = editor.document.getText(new vscode.Range(0, 0, 250, 0)).slice(0, 16000);
    const det = detectFemPythonScript(sample);
    setPyCtx(
      isFemPythonSource(sample) || Boolean(det),
      isGmshPythonSource(sample) || det?.kind === 'gmsh',
      isFenicsxPythonSource(sample) || det?.kind === 'fenicsx',
      Boolean(det),
      false
    );
  };
  syncActivePyContext(vscode.window.activeTextEditor);

  let syncPyDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    {
      dispose: () => {
        if (syncPyDebounceTimer) {
          clearTimeout(syncPyDebounceTimer);
          syncPyDebounceTimer = undefined;
        }
      },
    },
    pythonBridge,
    onboarding,
    scriptCodeLensProvider,
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('femWorkbench.pythonPath') ||
        e.affectsConfiguration('femWorkbench.abaqusPath')
      ) {
        pythonBridge.invalidatePythonCache();
      }
      if (e.affectsConfiguration('femWorkbench.subdivideQuadraticElements')) {
        FemViewerProvider.reloadAllOpenPanels();
      }
    }),
    ...FemViewerProvider.register(context, pythonBridge, viewerProvider),
    ExportFormEditorProvider.register(context),
    AbaqusExportFormEditorProvider.register(context),
    abaqusRunner,
    ZsetExportFormEditorProvider.register(context),
    zsetRunner,
    AnsysExportFormEditorProvider.register(context),
    ansysRunner,
    fenicsxStudio,
    vscode.languages.registerCodeLensProvider(
      [{ language: 'python' }, { pattern: '**/*.py' }, { pattern: '**/*.inp' }],
      scriptCodeLensProvider
    ),
    vscode.window.registerTreeDataProvider('femWorkbench.explorer', explorer),

    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (syncPyDebounceTimer) {
        clearTimeout(syncPyDebounceTimer);
        syncPyDebounceTimer = undefined;
      }
      syncActivePyContext(editor);
    }),

    vscode.workspace.onDidChangeTextDocument((e) => {
      const active = vscode.window.activeTextEditor;
      if (active && e.document.uri.toString() === active.document.uri.toString()) {
        if (syncPyDebounceTimer) clearTimeout(syncPyDebounceTimer);
        syncPyDebounceTimer = setTimeout(() => {
          syncPyDebounceTimer = undefined;
          syncActivePyContext(vscode.window.activeTextEditor);
        }, 250);
      }
    }),

    vscode.workspace.onDidSaveTextDocument((doc) => {
      FemViewerProvider.triggerAutoRemeshForUri(doc.uri);
    }),

    vscode.window.onDidChangeTextEditorSelection((ev) => {
      const doc = ev.textEditor.document;
      if (!/\.(geo|py|inp|cdb|comm)$/i.test(doc.uri.fsPath)) return;
      const lineText = doc.lineAt(ev.selections[0].active.line).text;
      const matchers = [
        /Physical\s+\w+\s*\(\s*["']([^"']+)["']/i,
        /addPhysicalGroup\([^)]*["']([^"']+)["']/i,
        /(?:ELSET|NSET)\s*=\s*([A-Za-z0-9_.-]+)/i,
        /(?:\*INSTANCE|\*PART)[^,\r\n]*,\s*NAME\s*=\s*([A-Za-z0-9_.-]+)/i,
        /GROUP_M[AN]\s*=\s*["']([^"']+)["']/i,
        /^\s*CMBLOCK\s*,\s*([A-Za-z0-9_.-]+)/i,
      ];
      for (const re of matchers) {
        const m = re.exec(lineText);
        if (m && m[1]) {
          FemViewerProvider.notifyGroupSelection(doc.uri, m[1]);
          break;
        }
      }
    }),

    vscode.commands.registerCommand('femWorkbench.refreshExplorer', () => explorer.refresh()),

    vscode.commands.registerCommand('femWorkbench.openInViewer', async (arg?: unknown) => {
      let uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: {
            'FEM Meshes & Results': [
              'vtu',
              'pvtu',
              'vtp',
              'vtk',
              'pvd',
              'med',
              'rmed',
              'xdmf',
              'xmf',
              'msh',
              'geof',
              'ut',
              'utp',
              'geo',
              'step',
              'stp',
              'brep',
              'iges',
              'igs',
              'inp',
              'cdb',
              'npz',
              'odb',
              'rst',
              'rth',
            ],
          },
          title: 'Open FEM File in 3D Viewer',
        });
        uri = picked?.[0];
      }
      if (!uri) return;
      const ext = path.extname(uri.fsPath).toLowerCase();
      if (['.bp', '.py', '.geo', '.step', '.stp', '.brep', '.iges', '.igs'].includes(ext)) {
        await viewerProvider.openProgrammaticPanel(uri);
      } else if (ext === '.export') {
        await vscode.commands.executeCommand('vscode.openWith', uri, ExportFormEditorProvider.viewType);
      } else if (ext === '.export_abaqus') {
        await vscode.commands.executeCommand('vscode.openWith', uri, AbaqusExportFormEditorProvider.viewType);
      } else if (ext === '.export_zset') {
        await vscode.commands.executeCommand('vscode.openWith', uri, ZsetExportFormEditorProvider.viewType);
      } else if (ext === '.export_ansys') {
        await vscode.commands.executeCommand('vscode.openWith', uri, AnsysExportFormEditorProvider.viewType);
      } else if (ext === '.npz') {
        await vscode.commands.executeCommand('vscode.openWith', uri, FemViewerProvider.npzViewType);
      } else {
        await vscode.commands.executeCommand('vscode.openWith', uri, FemViewerProvider.viewType);
      }
    }),

    vscode.commands.registerCommand('femWorkbench.openInGmshStudio', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) {
        vscode.window.showWarningMessage('Open or select a .geo, .msh, or Python gmsh script first.');
        return;
      }
      await viewerProvider.openProgrammaticPanel(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.openWalkthrough', async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openWalkthrough',
        'dautuan88.fem-workbench#femWorkbench.gettingStarted',
        false
      );
    }),

    vscode.commands.registerCommand('femWorkbench.openAdiosDirectory', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        title: 'Select ADIOS2 (.bp) Result Folder',
      });
      if (!picked || picked.length === 0) return;
      await viewerProvider.openProgrammaticPanel(picked[0]);
    }),

    vscode.commands.registerCommand('femWorkbench.selectPythonEnvironment', async () => {
      await fenicsxRunner.selectEnvironmentInteractive();
    }),

    vscode.commands.registerCommand('femWorkbench.checkEnvironments', async () => {
      await fenicsxRunner.inspectEnvironment();
    }),

    vscode.commands.registerCommand('femWorkbench.environmentHub', async () => {
      await onboarding.openEnvironmentHub(
        () => fenicsxRunner.selectEnvironmentInteractive().then(() => undefined),
        () => fenicsxRunner.inspectEnvironment()
      );
    }),

    vscode.commands.registerCommand('femWorkbench.configureSolverRunner', async (solverId?: unknown) => {
      const valid =
        solverId === 'code_aster' ||
        solverId === 'salome' ||
        solverId === 'fenicsx' ||
        solverId === 'zset' ||
        solverId === 'abaqus' ||
        solverId === 'ansys'
          ? solverId
          : undefined;
      await onboarding.configureSolverRunnerInteractive(valid);
    }),

    vscode.commands.registerCommand('femWorkbench.installOpenSourceSolver', async () => {
      await onboarding.installOpenSourceSolverInteractive();
    }),

    vscode.commands.registerCommand('femWorkbench.setupLocalPython', async () => {
      await onboarding.setupLocalVenvInteractive();
    }),

    vscode.commands.registerCommand('femWorkbench.setOperatingMode', async () => {
      await onboarding.selectOperatingModeInteractive();
    }),

    vscode.commands.registerCommand('femWorkbench.openSetupGuide', async () => {
      await onboarding.openSetupGuide();
    }),

    vscode.commands.registerCommand('femWorkbench.runFenicsx', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) {
        vscode.window.showWarningMessage('Open or select a FEniCSx Python script first.');
        return;
      }
      await fenicsxRunner.runSimulation(uri, false);
    }),

    vscode.commands.registerCommand('femWorkbench.runFenicsxMpi', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) {
        vscode.window.showWarningMessage('Open or select a FEniCSx Python script first.');
        return;
      }
      await fenicsxRunner.runSimulation(uri, true);
    }),

    vscode.commands.registerCommand('femWorkbench.openFenicsxStudio', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.py')) {
        vscode.window.showWarningMessage('Open or select a FEniCSx Python script (.py) first.');
        return;
      }
      await fenicsxStudio.openOrReveal(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runCodeAster', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.export')) {
        vscode.window.showWarningMessage('Open or select a Code_Aster .export file first.');
        return;
      }
      await codeAsterRunner.runStudy(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runAbaqusJob', async (arg?: unknown, overrideJobType?: string) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.export_abaqus')) {
        vscode.window.showWarningMessage('Open or select an Abaqus .export_abaqus job file first.');
        return;
      }
      const jt =
        overrideJobType === 'analysis' ||
        overrideJobType === 'datacheck' ||
        overrideJobType === 'continue' ||
        overrideJobType === 'recover'
          ? overrideJobType
          : undefined;
      await abaqusRunner.runJob(uri, jt);
    }),

    vscode.commands.registerCommand('femWorkbench.createSolverJob', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !/\.(?:inp|dat|cdb|mac)$/i.test(uri.fsPath)) {
        vscode.window.showWarningMessage(
          'Select a solver input deck (.inp, .dat, .cdb, or .mac) first to create a Job Studio file.'
        );
        return;
      }
      const ext = path.extname(uri.fsPath).toLowerCase();
      if (ext === '.dat' || ext === '.cdb' || ext === '.mac') {
        await ansysRunner.createExportFromInput(uri);
        return;
      }
      let looksZset = false;
      try {
        const fh = await fs.open(uri.fsPath, 'r');
        try {
          const buf = Buffer.allocUnsafe(4096);
          const { bytesRead } = await fh.read(buf, 0, 4096, 0);
          looksZset = isZsetInpText(buf.subarray(0, bytesRead).toString('utf8'));
        } finally {
          await fh.close();
        }
      } catch {
        // Fallback to default ordering
      }
      const abaqusItem = {
        label: 'Abaqus Job Studio (.export_abaqus)',
        description: 'SIMULIA Abaqus batch CLI, .sta/.msg monitor & .odb auto-open',
        id: 'abaqus' as const,
      };
      const zsetItem = {
        label: 'Z-set Job Studio (.export_zset)',
        description: 'Zrun CLI, .msg Newton monitor & Zero-Python .ut auto-open',
        id: 'zset' as const,
      };
      const ansysItem = {
        label: 'ANSYS MAPDL Job Studio (.export_ansys)',
        description: 'MAPDL batch CLI, .mntr/.out monitor & graceful .abt stop',
        id: 'ansys' as const,
      };
      const items = looksZset ? [zsetItem, abaqusItem, ansysItem] : [abaqusItem, zsetItem, ansysItem];
      const pick = await vscode.window.showQuickPick(items, {
        placeHolder: `Create Job Studio manifest for ${path.basename(uri.fsPath)}`,
      });
      if (!pick) return;
      if (pick.id === 'abaqus') await abaqusRunner.createExportFromInp(uri);
      else if (pick.id === 'zset') await zsetRunner.createExportFromInp(uri);
      else await ansysRunner.createExportFromInput(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.createAbaqusExport', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.inp')) {
        vscode.window.showWarningMessage('Select an Abaqus .inp file first to create a .export_abaqus job.');
        return;
      }
      await abaqusRunner.createExportFromInp(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runZsetJob', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.export_zset')) {
        vscode.window.showWarningMessage('Open or select a Z-set .export_zset job file first.');
        return;
      }
      await zsetRunner.runJob(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.createZsetExport', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.inp')) {
        vscode.window.showWarningMessage('Select a Z-set .inp file first to create a .export_zset job.');
        return;
      }
      await zsetRunner.createExportFromInp(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runAnsysJob', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.export_ansys')) {
        vscode.window.showWarningMessage('Open or select an ANSYS .export_ansys job file first.');
        return;
      }
      await ansysRunner.runJob(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.createAnsysExport', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !/\.(?:dat|cdb|mac|inp)$/i.test(uri.fsPath)) {
        vscode.window.showWarningMessage('Select an ANSYS .dat / .cdb / .mac file first to create a .export_ansys job.');
        return;
      }
      await ansysRunner.createExportFromInput(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runFemScript', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) {
        vscode.window.showWarningMessage('Open or select a FEM Python script (.py) first.');
        return;
      }
      await smartScriptRunner.runScriptAndVisualize(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.runZset', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.inp')) {
        vscode.window.showWarningMessage('Open or select a Z-set .inp deck first.');
        return;
      }
      await smartScriptRunner.runZsetInp(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.manageRunningSolvers', async () => {
      await manageRunningFemTasks();
    }),

    { dispose: () => disposeFemTaskStatusBar() },

    vscode.commands.registerCommand('femWorkbench.validateCodeAsterStudy', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg, context.extensionUri);
      if (!uri) return;
      if (uri.fsPath.toLowerCase().endsWith('.export')) {
        await commSupport.validateExportStudy(uri);
      } else if (uri.fsPath.toLowerCase().endsWith('.comm')) {
        const doc = await vscode.workspace.openTextDocument(uri);
        await commSupport.validateCommDocument(doc);
        vscode.window.showInformationMessage('Validated .comm file (see Problems panel for any issues).');
      } else {
        vscode.window.showWarningMessage('Select a Code_Aster .export or .comm file to validate.');
      }
    }),

    vscode.commands.registerCommand('femWorkbench.extractCodeAsterCatalog', async () => {
      await commSupport.extractCatalogFromPython(pythonBridge);
    }),

    vscode.commands.registerCommand('femWorkbench.openMessConvergence', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg);
      if (!uri || !uri.fsPath.toLowerCase().endsWith('.mess')) {
        vscode.window.showWarningMessage('Open or select a Code_Aster .mess log file first.');
        return;
      }
      await codeAsterRunner.openMessConvergenceMonitor(uri);
    }),

    vscode.commands.registerCommand('femWorkbench.generateStudy', async () => {
      await generateSimulationStudyInteractive(() => explorer.refresh(), pythonBridge);
    }),

    vscode.commands.registerCommand('femWorkbench.convertToVtu', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg);
      if (!uri) return;
      const defaultOut = uri.fsPath.replace(/\.[^.]+$/, '') + '.converted.vtu';
      const saveUri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultOut),
        filters: { 'VTK Unstructured Grid': ['vtu'] },
        title: 'Export Converted VTU File',
      });
      if (!saveUri) return;

      let convertedOk = false;
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Converting ${path.basename(uri.fsPath)} to VTU...`,
          cancellable: true,
        },
        async (_progress, token) => {
          try {
            await pythonBridge.convertToVtu(uri.fsPath, saveUri.fsPath, 0, token);
            convertedOk = true;
          } catch (err) {
            vscode.window.showErrorMessage(`Conversion failed: ${String(err)}`);
          }
        }
      );
      if (convertedOk) {
        void vscode.window
          .showInformationMessage(
            `Converted to ${path.basename(saveUri.fsPath)}`,
            'Open in FEM Viewer'
          )
          .then(async (choice) => {
            if (choice === 'Open in FEM Viewer') {
              await vscode.commands.executeCommand(
                'vscode.openWith',
                saveUri,
                FemViewerProvider.viewType
              );
            }
          });
      }
    }),

    vscode.commands.registerCommand('femWorkbench.exportOdbToVtuScript', async (arg?: unknown) => {
      const targetUri = resolveTargetUri(arg, context.extensionUri);
      const isFileUri = targetUri?.scheme === 'file';
      const baseDir =
        isFileUri && path.extname(targetUri.fsPath)
          ? path.dirname(targetUri.fsPath)
          : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!baseDir) {
        vscode.window.showWarningMessage('Open a workspace folder or select an .odb file first.');
        return;
      }
      const scriptPath = path.join(baseDir, 'odb_to_vtu.py');
      await fs.writeFile(scriptPath, buildStandaloneOdbToVtuScript(), 'utf8');
      explorer.refresh();
      const doc = await vscode.workspace.openTextDocument(scriptPath);
      await vscode.window.showTextDocument(doc, { preview: false });
      const odbName =
        isFileUri && path.extname(targetUri.fsPath).toLowerCase() === '.odb'
          ? path.basename(targetUri.fsPath)
          : 'model.odb';
      const cmdHint = `abaqus python odb_to_vtu.py "${odbName}"`;
      void vscode.window
        .showInformationMessage(
          `Created standalone odb_to_vtu.py (zero dependencies, runs headless without Abaqus GUI license). Run on any machine with Abaqus: ${cmdHint}`,
          'Copy Command'
        )
        .then((choice) => {
          if (choice === 'Copy Command') {
            void vscode.env.clipboard.writeText(cmdHint);
          }
        });
    }),

    vscode.commands.registerCommand('femWorkbench.inspectNpz', async (arg?: unknown) => {
      const uri = resolveTargetUri(arg);
      if (!uri) return;
      try {
        const info = await pythonBridge.inspectFile(uri.fsPath);
        const doc = await vscode.workspace.openTextDocument({
          language: 'json',
          content: JSON.stringify(info, null, 2),
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (err) {
        vscode.window.showErrorMessage(`NPZ inspection failed: ${String(err)}`);
      }
    }),

    vscode.commands.registerCommand('femWorkbench.createProjectManifest', async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        vscode.window.showWarningMessage('Open a workspace folder before initializing fem-workbench.json.');
        return;
      }
      const target = path.join(folder.uri.fsPath, 'fem-workbench.json');
      try {
        await fs.access(target);
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
        return;
      } catch {
        // Create new manifest
      }
      const template = {
        name: path.basename(folder.uri.fsPath),
        solver: 'mixed',
        mesh: ['mesh.med', 'mesh.xdmf'],
        materials: [{ name: 'Steel_S355', E: 210e9, nu: 0.3, rho: 7850 }],
        boundaryConditions: [{ name: 'Clamp_Base', group: 'BASE', type: 'Dirichlet', value: [0, 0, 0] }],
        solverConfig: {
          fenicsxScript: 'simulation.py',
          mpiProcesses: 4,
          codeAsterExport: 'study.export',
        },
        results: ['resultats.rmed', 'solution.vtu'],
        logs: ['message.mess'],
      };
      await fs.writeFile(target, JSON.stringify(template, null, 2) + '\n', 'utf8');
      explorer.refresh();
      const doc = await vscode.workspace.openTextDocument(target);
      await vscode.window.showTextDocument(doc);
    }),

    vscode.commands.registerCommand(
      'femWorkbench.compareMultiCaseCsv',
      async (primaryArg?: unknown, multiArg?: unknown) => {
        let targetUris: vscode.Uri[] = [];
        if (Array.isArray(multiArg)) {
          targetUris = multiArg.filter((u): u is vscode.Uri => u instanceof vscode.Uri);
        }
        if (targetUris.length === 0) {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: true,
            defaultUri: primaryArg instanceof vscode.Uri ? vscode.Uri.file(path.dirname(primaryArg.fsPath)) : undefined,
            filters: {
              'FEM Meshes & Results': [
                'rmed',
                'med',
                'vtu',
                'pvtu',
                'vtp',
                'vtk',
                'pvd',
                'fil',
                'frd',
                'inp',
                'msh',
                'geof',
                'ut',
                'utp',
                'cdb',
                'xdmf',
                'xmf',
              ],
            },
            title: 'Select FEM Case Files to Compare (Multi-Case Summary CSV)',
          });
          if (!picked || picked.length === 0) return;
          targetUris = picked;
        }

        const rows: MultiCaseSummaryRow[] = [];
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `FEM Workbench: Summarizing ${targetUris.length} FEM cases...`,
            cancellable: true,
          },
          async (progress, token) => {
            for (let i = 0; i < targetUris.length; i++) {
              if (token.isCancellationRequested) break;
              const uri = targetUris[i];
              const name = path.basename(uri.fsPath);
              const ext = path.extname(uri.fsPath).toLowerCase();
              progress.report({ message: `${i + 1}/${targetUris.length}: ${name}` });
              try {
                // Reuse the unified FemViewerProvider loader (physics-based routing, manifest sizing,
                // MAX_ZERO_PYTHON_HARD_MB guard, Abaqus .inp+.dat/*INCLUDE, and full Zero-Python fallback).
                const fwbBytes = await viewerProvider.loadDatasetPayloadHeadless(uri, token);
                const decoded = await decodeFwbAny(fwbBytes);
                const ts = decoded.header.timesteps[decoded.header.timesteps.length - 1];
                if (!ts) {
                  throw new Error('No timesteps in decoded dataset');
                }
                rows.push(
                  summarizeNormalizedCase(name, decoded.header.format, decoded.header.timesteps.length, {
                    numPoints: ts.numPoints,
                    numSurfaceCells: ts.numSurfaceCells,
                    numVolumeCells: ts.numVolumeCells,
                    metadata: ts.metadata,
                    fields: ts.fields.map((f) => ({
                      name: f.name,
                      numComponents: f.numComponents,
                      componentNames: f.componentNames,
                      data: decoded.sliceFloat32(f.buffer),
                    })),
                  })
                );
              } catch (err: unknown) {
                rows.push({
                  caseFile: name,
                  format: ext.replace(/^\./, '') || 'unknown',
                  points: 0,
                  surfaceCells: 0,
                  volumeCells: 0,
                  timesteps: 0,
                  maxDispMag: null,
                  maxVonMises: null,
                  maxPrincipalS1: null,
                  minPrincipalS3: null,
                  maxTriaxiality: null,
                  fieldsCount: 0,
                  status: `Error: ${err instanceof Error ? err.message : String(err)}`,
                });
              }
            }
          }
        );

        if (rows.length === 0) return;
        const csv = buildMultiCaseSummaryCsv(rows);
        const defaultOut = path.join(path.dirname(targetUris[0].fsPath), 'fem_multi_case_summary.csv');
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(defaultOut),
          filters: { 'CSV Summary Table': ['csv'] },
          title: 'Save Multi-Case FEM Summary CSV',
        });
        if (!saveUri) return;
        await fs.writeFile(saveUri.fsPath, csv, 'utf8');
        const doc = await vscode.workspace.openTextDocument(saveUri);
        await vscode.window.showTextDocument(doc, { preview: false });
      }
    )
  );
}

export function deactivate(): void {}
