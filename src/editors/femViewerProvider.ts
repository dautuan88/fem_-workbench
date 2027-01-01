import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import { encodeFwb1 } from '../parsers/fwbCodec.js';
import { parseAbaqusFilText, parseCalculixFrdText } from '../parsers/filFrdParser.js';
import { parseAnsysCdbText, parseAbaqusInpText } from '../parsers/inpCdbParser.js';
import {
  isZsetInpText,
  parseZsetGeofText,
  parseZsetInpDataset,
  parseZsetUtDataset,
} from '../parsers/zsetParser.js';
import { parseMedRmedBuffer } from '../parsers/medParser.js';
import { parseGmshMshBuffer } from '../parsers/mshParser.js';
import { buildProprietaryOfflineError } from '../parsers/proprietaryHandler.js';
import { parsePvdEntries, parsePvtuPieces } from '../parsers/pvdParser.js';
import { mergeParsedGroups, mergeParsedTimesteps, parseVtkFileBuffer } from '../parsers/vtkParser.js';
import { parseXdmfBuffer } from '../parsers/xdmfParser.js';
import { EnvironmentOnboardingManager } from '../solvers/environmentOnboarding.js';
import {
  normalizeVtkRelativePath,
  selectViewerBackend,
} from '../solvers/onboardingHelpers.js';
import {
  FwbGroupMeta,
  GmshRemeshOptions,
  HostToWebviewMessage,
  ParsedTimestepInput,
  WebviewToHostMessage,
} from '../types/fem.js';

const CHUNK_SIZE_BYTES = 2 * 1024 * 1024; // 2 MiB chunks keep IPC smooth on Remote SSH

interface LazyPvdStepSpec {
  index: number;
  timeValue: number;
  files: string[];
}

export class FemViewerProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'femWorkbench.viewer';
  public static readonly npzViewType = 'femWorkbench.npzViewer';

  private static readonly activePanels = new Map<string, vscode.WebviewPanel>();
  private static readonly allPanels = new Map<
    vscode.WebviewPanel,
    {
      uri: vscode.Uri;
      autoRemesh: boolean;
      lastOptions: GmshRemeshOptions;
      remeshTimer?: ReturnType<typeof setTimeout>;
      lastAutoRemeshAt: number;
      inflightCts?: vscode.CancellationTokenSource;
      suppressSaveReloadUntil: number;
      runRemesh?: () => Promise<void>;
      reload?: () => Promise<void>;
      lazyPvdSteps?: LazyPvdStepSpec[];
      lazyWorkerPath?: string;
      lazyPvdStepCache?: Map<number, Uint8Array>;
      groups?: Array<{ name: string; kind?: string; count?: number }>;
    }
  >();

  public static reloadAllOpenPanels(): void {
    const sub = vscode.workspace
      .getConfiguration('femWorkbench')
      .get<boolean>('subdivideQuadraticElements', false);
    for (const [panel, state] of FemViewerProvider.allPanels.entries()) {
      void panel.webview.postMessage({ type: 'syncViewerConfig', subdivideQuadratic: sub });
      if (state.reload) {
        void state.reload();
      }
    }
  }

  public static getActiveMeshGroups(
    docUri?: vscode.Uri
  ): Array<{ name: string; kind?: string; count?: number }> {
    const docDir = docUri ? path.dirname(docUri.fsPath) : null;
    const seen = new Map<string, { name: string; kind?: string; count?: number }>();
    const addFrom = (groups?: Array<{ name: string; kind?: string; count?: number }>) => {
      if (!groups) return;
      for (const g of groups) {
        if (g.name && !seen.has(g.name)) seen.set(g.name, g);
      }
    };
    if (docDir) {
      for (const state of FemViewerProvider.allPanels.values()) {
        if (path.dirname(state.uri.fsPath) === docDir) {
          addFrom(state.groups);
        }
      }
    }
    if (seen.size === 0) {
      for (const state of FemViewerProvider.allPanels.values()) {
        addFrom(state.groups);
      }
    }
    return Array.from(seen.values());
  }

  public static notifyGroupSelection(docUri: vscode.Uri, groupName: string): void {
    const docDir = path.dirname(docUri.fsPath);
    const docStr = docUri.toString();
    for (const [panel, state] of FemViewerProvider.allPanels.entries()) {
      if (state.uri.toString() === docStr || path.dirname(state.uri.fsPath) === docDir) {
        void panel.webview.postMessage({ type: 'highlightGroup', name: groupName });
      }
    }
  }

  public static triggerAutoRemeshForUri(docUri: vscode.Uri): void {
    const docStr = docUri.toString();
    const now = Date.now();
    for (const state of FemViewerProvider.allPanels.values()) {
      if (state.uri.toString() === docStr && now < state.suppressSaveReloadUntil) {
        continue;
      }
      if (state.uri.toString() === docStr && state.autoRemesh && state.runRemesh) {
        state.lastAutoRemeshAt = now;
        if (state.remeshTimer) clearTimeout(state.remeshTimer);
        state.remeshTimer = setTimeout(() => {
          void state.runRemesh?.();
        }, 350);
      }
    }
  }

  private snippetEditChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly pythonBridge: PythonBridge,
    private readonly onboarding?: EnvironmentOnboardingManager
  ) {}

  public static register(
    context: vscode.ExtensionContext,
    pythonBridge: PythonBridge,
    existingProvider?: FemViewerProvider
  ): vscode.Disposable[] {
    const provider = existingProvider ?? new FemViewerProvider(context, pythonBridge);
    return [
      vscode.window.registerCustomEditorProvider(FemViewerProvider.viewType, provider, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }),
      vscode.window.registerCustomEditorProvider(FemViewerProvider.npzViewType, provider, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }),
    ];
  }

  public async openCustomDocument(
    uri: vscode.Uri
  ): Promise<vscode.CustomDocument> {
    return { uri, dispose: () => {} };
  }

  public async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    token: vscode.CancellationToken
  ): Promise<void> {
    await this.setupPanel(document.uri, webviewPanel, token);
  }

  public async openProgrammaticPanel(uri: vscode.Uri): Promise<void> {
    const key = uri.toString();
    const existing = FemViewerProvider.activePanels.get(key);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside);
      await this.loadAndStream(uri, existing);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.programmaticViewer',
      `FEM: ${path.basename(uri.fsPath)}`,
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
      }
    );
    FemViewerProvider.activePanels.set(key, panel);
    panel.onDidDispose(() => FemViewerProvider.activePanels.delete(key));
    await this.setupPanel(uri, panel);
  }

  private async setupPanel(
    uri: vscode.Uri,
    webviewPanel: vscode.WebviewPanel,
    token?: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
    };
    webviewPanel.webview.html = this.getWebviewHtml(webviewPanel.webview);

    let webviewReady = false;

    const panelState = {
      uri,
      autoRemesh: false,
      lastOptions: {} as GmshRemeshOptions,
      remeshTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      lastAutoRemeshAt: 0,
      inflightCts: undefined as vscode.CancellationTokenSource | undefined,
      inflightTokenSub: undefined as vscode.Disposable | undefined,
      suppressSaveReloadUntil: 0,
      runRemesh: undefined as (() => Promise<void>) | undefined,
      reload: undefined as (() => Promise<void>) | undefined,
      lazyPvdSteps: undefined as LazyPvdStepSpec[] | undefined,
      lazyWorkerPath: undefined as string | undefined,
      lazyPvdStepCache: undefined as Map<number, Uint8Array> | undefined,
      groups: [] as Array<{ name: string; kind?: string; count?: number }>,
    };
    FemViewerProvider.allPanels.set(webviewPanel, panelState);

    const newOperationToken = (): vscode.CancellationToken => {
      panelState.inflightTokenSub?.dispose();
      panelState.inflightTokenSub = undefined;
      panelState.inflightCts?.cancel();
      panelState.inflightCts?.dispose();
      const cts = new vscode.CancellationTokenSource();
      panelState.inflightCts = cts;
      panelState.inflightTokenSub = token?.onCancellationRequested(() => cts.cancel());
      return cts.token;
    };

    const runDebouncedGmshRemesh = async () => {
      const opToken = newOperationToken();
      await this.handleGmshRemesh(uri, webviewPanel, panelState.lastOptions, opToken);
    };
    panelState.runRemesh = runDebouncedGmshRemesh;

    const triggerLoad = async () => {
      if (!webviewReady || Date.now() < panelState.suppressSaveReloadUntil) {
        return;
      }
      if (panelState.autoRemesh && /\.(geo|py|step|stp|brep|iges|igs)$/i.test(uri.fsPath)) {
        // Avoid scheduling a redundant watcher remesh right after onDidSaveTextDocument
        if (Date.now() - panelState.lastAutoRemeshAt < 1500) {
          return;
        }
        if (panelState.remeshTimer) clearTimeout(panelState.remeshTimer);
        panelState.remeshTimer = setTimeout(() => void runDebouncedGmshRemesh(), 350);
        return;
      }
      await this.loadAndStream(uri, webviewPanel, newOperationToken());
    };
    panelState.reload = async () => {
      if (!webviewReady) return;
      await this.loadAndStream(uri, webviewPanel, newOperationToken());
    };

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: WebviewToHostMessage) => {
      if (msg.type === 'ready') {
        webviewReady = true;
        const sub = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('subdivideQuadraticElements', false);
        const viewerPrefs = this.context.globalState.get<import('../types/fem').ViewerPreferences>(
          'femWorkbench.viewerPrefs'
        );
        await this.postMsg(webviewPanel, { type: 'syncViewerConfig', subdivideQuadratic: sub, viewerPrefs });
        await this.loadAndStream(uri, webviewPanel, newOperationToken());
        await this.trySendSiblingBookmark(uri, webviewPanel);
      } else if (msg.type === 'requestReload') {
        await this.loadAndStream(uri, webviewPanel, newOperationToken());
      } else if (msg.type === 'requestTimestep') {
        await this.streamLazyPvdTimestep(uri, webviewPanel, msg.timestepIndex, newOperationToken());
      } else if (msg.type === 'cancelOperation') {
        panelState.inflightCts?.cancel();
        await this.postMsg(webviewPanel, { type: 'status', message: 'Operation cancelled.' });
        setTimeout(() => void this.postMsg(webviewPanel, { type: 'status', message: '__hide__' }), 900);
      } else if (msg.type === 'requestVolumeSlice') {
        await this.streamVolumeSlice(
          uri,
          webviewPanel,
          msg.requestId,
          msg.timestepIndex,
          msg.origin,
          msg.normal,
          newOperationToken()
        );
      } else if (msg.type === 'requestGmshRemesh') {
        panelState.lastOptions = msg.options;
        await this.handleGmshRemesh(uri, webviewPanel, msg.options, newOperationToken());
      } else if (msg.type === 'requestGmshExport') {
        panelState.lastOptions = msg.options;
        await this.handleGmshExport(uri, webviewPanel, msg.format, msg.options, newOperationToken());
      } else if (msg.type === 'setAutoRemesh') {
        panelState.autoRemesh = msg.enabled;
      } else if (msg.type === 'revealGroupInSource') {
        await this.revealGroupInSource(uri, msg.name, Boolean(msg.forceOpen));
      } else if (msg.type === 'insertGmshSnippet') {
        await this.insertGmshSnippet(uri, msg.snippetType, msg.tag, msg.value);
      } else if (msg.type === 'saveViewBookmark') {
        await this.handleSaveBookmark(uri, msg.json);
      } else if (msg.type === 'loadViewBookmark') {
        await this.handleLoadBookmark(uri, webviewPanel);
      } else if (msg.type === 'saveScreenshotPng') {
        await this.handleSaveScreenshot(uri, msg.suggestedName, msg.pngBase64);
      } else if (msg.type === 'saveVideoWebm') {
        await this.handleSaveVideoWebm(uri, msg.suggestedName, msg.webmBase64);
      } else if (msg.type === 'saveCsvExport') {
        await this.handleSaveCsvExport(uri, msg.suggestedName, msg.csvContent);
      } else if (msg.type === 'setSubdivideQuadratic') {
        const cfg = vscode.workspace.getConfiguration('femWorkbench', uri);
        const cur = cfg.get<boolean>('subdivideQuadraticElements', false);
        if (cur !== Boolean(msg.enabled)) {
          const insp = cfg.inspect<boolean>('subdivideQuadraticElements');
          const target =
            insp?.workspaceFolderValue !== undefined
              ? vscode.ConfigurationTarget.WorkspaceFolder
              : insp?.workspaceValue !== undefined
                ? vscode.ConfigurationTarget.Workspace
                : vscode.ConfigurationTarget.Global;
          await cfg.update('subdivideQuadraticElements', Boolean(msg.enabled), target);
        } else {
          await this.loadAndStream(uri, webviewPanel, newOperationToken());
        }
      } else if (msg.type === 'saveViewerPrefs') {
        const prev =
          this.context.globalState.get<import('../types/fem').ViewerPreferences>('femWorkbench.viewerPrefs') ?? {};
        await this.context.globalState.update('femWorkbench.viewerPrefs', { ...prev, ...msg.prefs });
      } else if (msg.type === 'syncMeshGroups') {
        panelState.groups = Array.isArray(msg.groups)
          ? msg.groups
              .filter((g) => g && typeof g.name === 'string' && g.name.length > 0)
              .slice(0, 5000)
              .map((g) => ({
                name: g.name,
                kind: typeof g.kind === 'string' ? g.kind : undefined,
                count: typeof g.count === 'number' && Number.isFinite(g.count) ? g.count : undefined,
              }))
          : [];
      } else if (msg.type === 'runHostCommand') {
        await vscode.commands.executeCommand(msg.command);
      } else if (msg.type === 'requestCompareFile') {
        await this.handleCompareFilePick(uri, webviewPanel, newOperationToken());
      } else if (msg.type === 'logError') {
        vscode.window.showErrorMessage(`FEM Viewer WebGL error: ${msg.message}`);
      }
    });

    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), path.basename(uri.fsPath))
    );
    let fsChangeTimer: ReturnType<typeof setTimeout> | undefined;
    const onFsChange = watcher.onDidChange(() => {
      if (fsChangeTimer) clearTimeout(fsChangeTimer);
      fsChangeTimer = setTimeout(() => {
        fsChangeTimer = undefined;
        void triggerLoad();
      }, 350);
    });

    webviewPanel.onDidDispose(() => {
      if (fsChangeTimer) clearTimeout(fsChangeTimer);
      if (panelState.remeshTimer) clearTimeout(panelState.remeshTimer);
      panelState.inflightTokenSub?.dispose();
      panelState.inflightCts?.cancel();
      panelState.inflightCts?.dispose();
      FemViewerProvider.allPanels.delete(webviewPanel);
      msgSub.dispose();
      onFsChange.dispose();
      watcher.dispose();
    });
  }

  private async revealGroupInSource(baseUri: vscode.Uri, groupName: string, forceOpen = false): Promise<void> {
    if (!groupName) return;
    const rawName = groupName.includes(':') ? groupName.split(':').pop()!.trim() : groupName.trim();
    const candidates = Array.from(new Set([groupName.trim(), rawName])).filter(Boolean);
    const patterns: RegExp[] = [];
    for (const cand of candidates) {
      const escaped = cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      patterns.push(
        new RegExp(`Physical\\s+\\w+\\s*\\(\\s*["']${escaped}["']`, 'i'),
        new RegExp(`addPhysicalGroup\\([^)]*["']${escaped}["']`, 'i'),
        new RegExp(`(?:ELSET|NSET)\\s*=\\s*${escaped}\\b`, 'i'),
        new RegExp(`(?:\\*INSTANCE|\\*PART)[^,\\r\\n]*,\\s*NAME\\s*=\\s*${escaped}\\b`, 'i'),
        new RegExp(`GROUP_M[AN]\\s*=\\s*["']${escaped}["']`, 'i'),
        new RegExp(`^\\s*CMBLOCK\\s*,\\s*${escaped}\\b`, 'i')
      );
    }
    const dir = path.dirname(baseUri.fsPath);
    const visibleMap = new Map<string, vscode.TextEditor>();
    for (const ed of vscode.window.visibleTextEditors) {
      visibleMap.set(ed.document.uri.fsPath, ed);
    }
    // Only open a hidden source file in a split/beside pane when explicitly requested (e.g. Alt+Click),
    // otherwise reveal only if the source editor is already visibly open so normal group clicks never cover the 3D Viewer.
    const candidatePaths = new Set<string>(
      forceOpen ? [baseUri.fsPath, ...visibleMap.keys()] : Array.from(visibleMap.keys())
    );
    if (forceOpen) {
      try {
        const entries = await fs.readdir(dir);
        for (const f of entries) {
          if (/\.(geo|py|inp|cdb|comm)$/i.test(f)) {
            candidatePaths.add(path.join(dir, f));
          }
        }
      } catch {
        // Optional folder scan
      }
    }

    for (const p of candidatePaths) {
      if (!/\.(geo|py|inp|cdb|comm)$/i.test(p)) continue;
      try {
        const text = await fs.readFile(p, 'utf8');
        const lines = text.split(/\r?\n/);
        const idx = lines.findIndex((ln) => patterns.some((re) => re.test(ln)));
        if (idx >= 0) {
          const doc = await vscode.workspace.openTextDocument(p);
          const pos = new vscode.Position(idx, 0);
          const existingEd = visibleMap.get(p);
          if (!existingEd && !forceOpen) continue;
          await vscode.window.showTextDocument(doc, {
            viewColumn: existingEd?.viewColumn ?? vscode.ViewColumn.Beside,
            preserveFocus: true,
            selection: new vscode.Range(pos, new vscode.Position(idx, lines[idx].length)),
          });
          return;
        }
      } catch {
        // Ignore unreadable file
      }
    }
  }

  private insertGmshSnippet(
    baseUri: vscode.Uri,
    snippetType: 'physicalSurface' | 'physicalVolume' | 'meshSize',
    tag: number,
    value?: number
  ): Promise<void> {
    const run = this.snippetEditChain.then(() =>
      this.performInsertGmshSnippet(baseUri, snippetType, tag, value)
    );
    this.snippetEditChain = run.catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Failed to insert Gmsh CAD snippet: ${message}`);
    });
    return this.snippetEditChain;
  }

  private async performInsertGmshSnippet(
    baseUri: vscode.Uri,
    snippetType: 'physicalSurface' | 'physicalVolume' | 'meshSize',
    tag: number,
    value?: number
  ): Promise<void> {
    const dir = path.dirname(baseUri.fsPath);
    const candidateFiles: string[] = [];
    if (/\.(geo|py)$/i.test(baseUri.fsPath)) {
      candidateFiles.push(baseUri.fsPath);
    }
    for (const ed of vscode.window.visibleTextEditors) {
      if (path.dirname(ed.document.uri.fsPath) === dir && /\.(geo|py)$/i.test(ed.document.uri.fsPath)) {
        if (!candidateFiles.includes(ed.document.uri.fsPath)) {
          candidateFiles.push(ed.document.uri.fsPath);
        }
      }
    }
    try {
      const entries = await fs.readdir(dir);
      const baseStem = path.basename(baseUri.fsPath, path.extname(baseUri.fsPath));
      const sameStem = entries.filter((f) => path.basename(f, path.extname(f)) === baseStem && /\.(geo|py)$/i.test(f));
      const others = entries.filter((f) => /\.(geo|py)$/i.test(f));
      for (const f of [...sameStem, ...others]) {
        const full = path.join(dir, f);
        if (!candidateFiles.includes(full)) candidateFiles.push(full);
      }
    } catch {
      // Optional folder scan
    }

    const targetPath = candidateFiles[0];
    if (!targetPath) {
      vscode.window.showWarningMessage(
        'No .geo or .py Gmsh script found next to this model to insert the CAD snippet.'
      );
      return;
    }

    const doc = await vscode.workspace.openTextDocument(targetPath);
    const isPy = targetPath.toLowerCase().endsWith('.py');
    const sizeVal = value !== undefined && Number.isFinite(value) && value > 0 ? Number(value.toPrecision(3)) : 0.05;
    let snippet = '';
    if (isPy) {
      if (snippetType === 'physicalSurface') {
        snippet = `gmsh.model.addPhysicalGroup(2, [${tag}], name="Surface_${tag}")`;
      } else if (snippetType === 'physicalVolume') {
        snippet = `gmsh.model.addPhysicalGroup(3, [${tag}], name="Volume_${tag}")`;
      } else {
        snippet = `gmsh.model.mesh.setSize(gmsh.model.getBoundary([(2, ${tag})], oriented=False, recursive=True), ${sizeVal})`;
      }
    } else {
      if (snippetType === 'physicalSurface') {
        snippet = `Physical Surface("Surface_${tag}") = {${tag}};`;
      } else if (snippetType === 'physicalVolume') {
        snippet = `Physical Volume("Volume_${tag}") = {${tag}};`;
      } else {
        snippet = `MeshSize{ PointsOf{ Surface{${tag}}; } } = ${sizeVal};`;
      }
    }

    const lines = doc.getText().split(/\r?\n/);
    let insertLine = doc.lineCount;
    let indent = '';
    if (isPy) {
      const genIdx = lines.findIndex((ln) => /gmsh\.model\.mesh\.generate\s*\(/.test(ln));
      const finIdx = lines.findIndex((ln) => /gmsh\.finalize\s*\(/.test(ln));
      const anchor = genIdx >= 0 ? genIdx : finIdx;
      if (anchor >= 0) {
        insertLine = anchor;
        const m = /^(\s*)/.exec(lines[anchor]);
        indent = m ? m[1] : '';
      }
    }

    const edit = new vscode.WorkspaceEdit();
    const pos =
      insertLine < doc.lineCount
        ? new vscode.Position(insertLine, 0)
        : doc.lineAt(Math.max(0, doc.lineCount - 1)).range.end;
    const prefix = insertLine < doc.lineCount ? '' : '\n';
    const suffix = insertLine < doc.lineCount ? '\n' : '';
    edit.insert(doc.uri, pos, `${prefix}${indent}${snippet}${suffix}`);
    await vscode.workspace.applyEdit(edit);
    await this.ensureSavedOnDisk(doc.uri.fsPath, true);

    const existingEd = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath === targetPath);
    const targetCol = existingEd?.viewColumn ?? vscode.ViewColumn.Beside;
    const revealLine = insertLine < doc.lineCount ? insertLine : Math.max(0, doc.lineCount - 1);
    await vscode.window.showTextDocument(doc, {
      viewColumn: targetCol,
      preserveFocus: true,
      selection: new vscode.Range(revealLine, 0, revealLine, (indent + snippet).length),
    });
  }

  private async trySendSiblingBookmark(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const bookmarkPath = `${uri.fsPath}.fwb-view.json`;
    try {
      const json = await fs.readFile(bookmarkPath, 'utf8');
      await this.postMsg(panel, { type: 'applyViewBookmark', json });
    } catch {
      // No sibling view bookmark saved yet
    }
  }

  private async saveDialogFile(
    defaultPath: string,
    filterName: string,
    extensions: string[],
    title: string,
    content: string | Uint8Array,
    doneLabel: string
  ): Promise<void> {
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultPath),
      filters: { [filterName]: extensions },
      title,
    });
    if (!saveUri) return;
    if (typeof content === 'string') {
      await fs.writeFile(saveUri.fsPath, content, 'utf8');
    } else {
      await fs.writeFile(saveUri.fsPath, content);
    }
    vscode.window.showInformationMessage(`${doneLabel}: ${path.basename(saveUri.fsPath)}`);
  }

  private async handleSaveBookmark(uri: vscode.Uri, json: string): Promise<void> {
    await this.saveDialogFile(
      `${uri.fsPath}.fwb-view.json`,
      'FEM Workbench View Bookmark',
      ['json'],
      'Save FEM View Bookmark',
      json,
      'Saved view bookmark'
    );
  }

  private async handleLoadBookmark(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: vscode.Uri.file(path.dirname(uri.fsPath)),
      filters: { 'FEM Workbench View Bookmark': ['json'] },
      title: 'Load FEM View Bookmark',
    });
    if (!picked || !picked[0]) return;
    try {
      const json = await fs.readFile(picked[0].fsPath, 'utf8');
      await this.postMsg(panel, { type: 'applyViewBookmark', json });
    } catch (err: unknown) {
      vscode.window.showErrorMessage(`Failed to read view bookmark: ${String(err)}`);
    }
  }

  private sanitizeDialogFileName(suggestedName: string, fallback: string): string {
    const cleaned = path.basename(suggestedName || fallback).replace(/[\\/:*?"<>|]+/g, '_').trim();
    return !cleaned || cleaned === '.' || cleaned === '..' ? fallback : cleaned;
  }

  private sameFsPath(a: string, b: string): boolean {
    const na = path.normalize(a);
    const nb = path.normalize(b);
    return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
  }

  private async ensureSavedOnDisk(filePath: string, suppressWatcherForSave = false): Promise<void> {
    const openDoc = vscode.workspace.textDocuments.find(
      (d) => !d.isUntitled && d.isDirty && this.sameFsPath(d.uri.fsPath, filePath)
    );
    if (!openDoc) return;
    if (suppressWatcherForSave) {
      const until = Date.now() + 2500;
      for (const state of FemViewerProvider.allPanels.values()) {
        if (this.sameFsPath(state.uri.fsPath, filePath)) {
          state.suppressSaveReloadUntil = until;
        }
      }
    }
    await openDoc.save();
  }

  private async handleSaveScreenshot(uri: vscode.Uri, suggestedName: string, pngBase64: string): Promise<void> {
    const rawBase64 = pngBase64.replace(/^data:image\/png;base64,/, '');
    const safeName = this.sanitizeDialogFileName(suggestedName, 'fem_report.png');
    await this.saveDialogFile(
      path.join(path.dirname(uri.fsPath), safeName),
      'PNG Image',
      ['png'],
      'Save FEM Report Screenshot',
      Buffer.from(rawBase64, 'base64'),
      'Saved screenshot'
    );
  }

  private async handleSaveVideoWebm(uri: vscode.Uri, suggestedName: string, webmBase64: string): Promise<void> {
    const commaIdx = webmBase64.indexOf(',');
    const rawBase64 = commaIdx >= 0 ? webmBase64.slice(commaIdx + 1) : webmBase64;
    const safeName = this.sanitizeDialogFileName(suggestedName, 'fem_animation.webm');
    await this.saveDialogFile(
      path.join(path.dirname(uri.fsPath), safeName),
      'WebM Video',
      ['webm'],
      'Save FEM Animation Video',
      Buffer.from(rawBase64, 'base64'),
      'Saved animation video'
    );
  }

  private async handleSaveCsvExport(uri: vscode.Uri, suggestedName: string, csvContent: string): Promise<void> {
    const safeName = this.sanitizeDialogFileName(suggestedName, 'fem_export.csv');
    await this.saveDialogFile(
      path.join(path.dirname(uri.fsPath), safeName),
      'CSV File',
      ['csv'],
      'Export FEM Data (CSV)',
      csvContent,
      'Exported CSV'
    );
  }

  private postMsg(panel: vscode.WebviewPanel | undefined, msg: HostToWebviewMessage): Thenable<boolean> {
    if (!panel) return Promise.resolve(false);
    return panel.webview.postMessage(msg);
  }

  private async handleCompareFilePick(
    baseUri: vscode.Uri,
    panel: vscode.WebviewPanel,
    token?: vscode.CancellationToken
  ): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: vscode.Uri.file(path.dirname(baseUri.fsPath)),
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
          'geo',
          'step',
          'stp',
          'brep',
          'iges',
          'igs',
          'inp',
          'fil',
          'frd',
          'cdb',
          'npz',
        ],
      },
      title: 'Select Secondary FEM File to Compare (B)',
    });
    if (!picked || !picked[0]) return;
    const compareUri = picked[0];
    const fileName = path.basename(compareUri.fsPath);
    try {
      await this.postMsg(panel, { type: 'status', message: `Loading compare file ${fileName}...`, cancellable: true });
      const payloadBytes = await this.buildFwbPayload(compareUri, panel, token, true);
      await this.streamPayloadBytes(panel, payloadBytes, fileName, 'compare', token);
      await this.postMsg(panel, { type: 'status', message: '__hide__' });
    } catch (err: unknown) {
      if (token?.isCancellationRequested) return;
      const message = err instanceof Error ? err.message : String(err);
      await this.postMsg(panel, {
        type: 'error',
        message: `Compare load failed for ${fileName}`,
        details: message,
      });
    }
  }

  private async streamPayloadBytes(
    panel: vscode.WebviewPanel,
    payloadBytes: Uint8Array,
    fileName: string,
    kind: 'dataset' | 'slice' | 'compare' | 'timestep',
    token?: vscode.CancellationToken,
    timestepIndex?: number
  ): Promise<void> {
    const transferId = crypto.randomUUID();
    await this.postMsg(panel, {
      type: 'loadStart',
      transferId,
      totalBytes: payloadBytes.byteLength,
      fileName,
      warnings: [],
      kind,
      timestepIndex,
    });

    for (let offset = 0; offset < payloadBytes.byteLength; offset += CHUNK_SIZE_BYTES) {
      if (token?.isCancellationRequested) {
        await this.postMsg(panel, { type: 'status', message: '__hide__' });
        return;
      }
      const slice = payloadBytes.subarray(
        offset,
        Math.min(offset + CHUNK_SIZE_BYTES, payloadBytes.byteLength)
      );
      await this.postMsg(panel, {
        type: 'loadChunk',
        transferId,
        offset,
        chunk: slice,
      });
    }

    await this.postMsg(panel, { type: 'loadComplete', transferId, kind, timestepIndex });
  }

  private async loadSinglePvdGroup(
    pvdUri: vscode.Uri,
    timeValue: number,
    files: string[],
    stepIndex: number,
    warnings: string[],
    groupsOut?: FwbGroupMeta[][]
  ): Promise<ParsedTimestepInput | null> {
    const pvdDir = vscode.Uri.file(path.dirname(pvdUri.fsPath));
    let best: ParsedTimestepInput | null = null;
    for (const relFile of files) {
      const relNorm = normalizeVtkRelativePath(relFile);
      const targetUri = vscode.Uri.joinPath(pvdDir, relNorm);
      try {
        const parsed = relNorm.toLowerCase().endsWith('.pvtu')
          ? await this.parsePvtuPureTs(targetUri)
          : parseVtkFileBuffer(await vscode.workspace.fs.readFile(targetUri), targetUri.fsPath);
        if (parsed.warnings) warnings.push(...parsed.warnings);
        if (groupsOut && parsed.groups && parsed.groups.length > 0 && groupsOut.length === 0) {
          groupsOut.push(parsed.groups);
        }
        for (const ts of parsed.timesteps) {
          const hasPhys = ts.fields.some((f) => !f.name.startsWith('vtk'));
          const prevHasPhys = best?.fields.some((f) => !f.name.startsWith('vtk')) ?? false;
          if (!best || (hasPhys && !prevHasPhys) || hasPhys === prevHasPhys) {
            best = {
              ...ts,
              index: stepIndex,
              timeValue,
              label: `t = ${timeValue}`,
            };
          }
        }
      } catch (err) {
        warnings.push(`Skipped missing step file '${relFile}': ${String(err)}`);
      }
    }
    return best;
  }

  private static readonly MAX_LAZY_STEP_CACHE = 8;

  private putLazyStepCache(cache: Map<number, Uint8Array> | undefined, stepIdx: number, bytes: Uint8Array): void {
    if (!cache) return;
    if (cache.has(stepIdx)) cache.delete(stepIdx);
    cache.set(stepIdx, bytes);
    while (cache.size > FemViewerProvider.MAX_LAZY_STEP_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  private async streamLazyPvdTimestep(
    pvdUri: vscode.Uri,
    panel: vscode.WebviewPanel,
    stepIdx: number,
    token?: vscode.CancellationToken
  ): Promise<void> {
    const state = FemViewerProvider.allPanels.get(panel);
    if (!state) return;
    const stepSpec = state.lazyPvdSteps?.[stepIdx];
    const workerPath = state.lazyWorkerPath;
    if (!stepSpec && !workerPath) return;

    let cached = state.lazyPvdStepCache?.get(stepIdx);
    if (cached) {
      // Refresh LRU recency on hit
      this.putLazyStepCache(state.lazyPvdStepCache, stepIdx, cached);
    } else if (stepSpec) {
      const warnings: string[] = [];
      const loaded = await this.loadSinglePvdGroup(
        pvdUri,
        stepSpec.timeValue,
        stepSpec.files,
        stepIdx,
        warnings
      );
      if (token?.isCancellationRequested) return;
      if (!loaded) {
        await this.postMsg(panel, {
          type: 'error',
          message: `Failed to load timestep ${stepIdx} from ${path.basename(pvdUri.fsPath)}`,
        });
        return;
      }
      cached = encodeFwb1({
        sourcePath: pvdUri.fsPath,
        format: 'pvd',
        solverHint: 'fenicsx',
        warnings,
        timesteps: [loaded],
      });
      this.putLazyStepCache(state.lazyPvdStepCache, stepIdx, cached);
    } else if (workerPath) {
      try {
        const res = await this.pythonBridge.loadFwbStepPayload(workerPath, stepIdx, token);
        cached = res.bytes;
        this.putLazyStepCache(state.lazyPvdStepCache, stepIdx, cached);
      } catch (err: unknown) {
        if (token?.isCancellationRequested) return;
        await this.postMsg(panel, {
          type: 'error',
          message: `Failed to load timestep ${stepIdx} from ${path.basename(workerPath)}: ${err instanceof Error ? err.message : String(err)}`,
        });
        return;
      }
    }

    if (!cached || token?.isCancellationRequested) return;
    await this.streamPayloadBytes(
      panel,
      cached,
      path.basename(pvdUri.fsPath),
      'timestep',
      token,
      stepIdx
    );
  }

  private async streamVolumeSlice(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    requestId: string,
    timestepIndex: number,
    origin: [number, number, number],
    normal: [number, number, number],
    token?: vscode.CancellationToken
  ): Promise<void> {
    const ext = path.extname(uri.fsPath).toLowerCase();
    if (ext === '.geof' || ext === '.ut' || ext === '.utp') {
      await this.postMsg(panel, {
        type: 'sliceError',
        requestId,
        message: `Solid Volume Slice is not supported for Zero-Python Z-set (${ext}) datasets; use interactive Surface Clip/Slice or export to .vtu/.med.`,
      });
      return;
    }
    try {
      const res = await this.pythonBridge.sliceFwbPayload(
        uri.fsPath,
        origin,
        normal,
        timestepIndex,
        token
      );
      await this.streamPayloadBytes(panel, res.bytes, path.basename(uri.fsPath), 'slice', token);
    } catch (err: unknown) {
      if (token?.isCancellationRequested) return;
      const message = err instanceof Error ? err.message : String(err);
      await this.postMsg(panel, { type: 'sliceError', requestId, message });
      void this.onboarding?.handleBackendError(message, path.extname(uri.fsPath), path.basename(uri.fsPath), async () => {
        await vscode.commands.executeCommand('femWorkbench.selectPythonEnvironment');
      });
    }
  }

  private async handleGmshRemesh(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    options: GmshRemeshOptions,
    token?: vscode.CancellationToken
  ): Promise<void> {
    const fileName = path.basename(uri.fsPath);
    try {
      await this.snippetEditChain;
      await this.ensureSavedOnDisk(uri.fsPath, true);
      await this.postMsg(panel, {
        type: 'status',
        message: `Running Gmsh mesher on ${fileName}...`,
        cancellable: true,
      });
      const res = await this.pythonBridge.runGmshPayload(uri.fsPath, options, token);
      await this.streamPayloadBytes(panel, res.bytes, fileName, 'dataset', token);
    } catch (err: unknown) {
      if (token?.isCancellationRequested) return;
      const message = err instanceof Error ? err.message : String(err);
      await this.postMsg(panel, {
        type: 'error',
        message: `Gmsh meshing failed for ${fileName}`,
        details: message,
      });
      void this.onboarding?.handleBackendError(message, path.extname(uri.fsPath), fileName, async () => {
        await vscode.commands.executeCommand('femWorkbench.selectPythonEnvironment');
      });
    }
  }

  private async handleGmshExport(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    format: 'msh' | 'med' | 'vtu' | 'inp' | 'stl',
    options: GmshRemeshOptions,
    token?: vscode.CancellationToken
  ): Promise<void> {
    const defaultOut = uri.fsPath.replace(/\.[^.]+$/, '') + `.${format}`;
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(defaultOut),
      filters: { [`Gmsh Export (.${format})`]: [format] },
      title: `Export Gmsh Mesh as .${format}`,
    });
    if (!saveUri) return;

    try {
      await this.snippetEditChain;
      await this.ensureSavedOnDisk(uri.fsPath, true);
      await this.postMsg(panel, {
        type: 'status',
        message: `Exporting Gmsh mesh to ${path.basename(saveUri.fsPath)}...`,
        cancellable: true,
      });
      const res = await this.pythonBridge.runGmshPayload(
        uri.fsPath,
        { ...options, exportPath: saveUri.fsPath },
        token
      );
      await this.streamPayloadBytes(panel, res.bytes, path.basename(uri.fsPath), 'dataset', token);
      await this.postMsg(panel, { type: 'gmshExportDone', outputPath: saveUri.fsPath });
      const exportWarnings = res.warnings;
      const medMismatchWarn = exportWarnings.find((w) => w.includes('MED') && w.includes('4.2'));
      const canOpenInViewer = !saveUri.fsPath.toLowerCase().endsWith('.stl');
      if (medMismatchWarn) {
        const medChoice = await vscode.window.showWarningMessage(
          `Exported ${path.basename(saveUri.fsPath)}, but ${medMismatchWarn}`,
          'Export .msh v2.2 (Code_Aster)',
          'Open Exported File'
        );
        if (medChoice === 'Export .msh v2.2 (Code_Aster)') {
          const mshV2Path = saveUri.fsPath.replace(/\.med$/i, '') + '.v2.msh';
          await this.pythonBridge.runGmshPayload(
            uri.fsPath,
            { ...options, exportPath: mshV2Path, mshVersion2: true },
            token
          );
          const openMsh = await vscode.window.showInformationMessage(
            `Exported Legacy MSH v2.2 for Code_Aster PRE_GMSH: ${path.basename(mshV2Path)}`,
            'Open Exported File'
          );
          if (openMsh === 'Open Exported File') {
            await vscode.commands.executeCommand(
              'vscode.openWith',
              vscode.Uri.file(mshV2Path),
              FemViewerProvider.viewType
            );
          }
        } else if (medChoice === 'Open Exported File') {
          await vscode.commands.executeCommand('vscode.openWith', saveUri, FemViewerProvider.viewType);
        }
      } else if (canOpenInViewer) {
        const openChoice = await vscode.window.showInformationMessage(
          `Exported mesh to ${path.basename(saveUri.fsPath)}`,
          'Open Exported File'
        );
        if (openChoice === 'Open Exported File') {
          await vscode.commands.executeCommand('vscode.openWith', saveUri, FemViewerProvider.viewType);
        }
      } else {
        void vscode.window.showInformationMessage(
          `Exported STL surface to ${path.basename(saveUri.fsPath)} (3D surface STL; viewer opens VTK/VTU/MED/MSH/INP/CDB)`
        );
      }
    } catch (err: unknown) {
      if (token?.isCancellationRequested) return;
      const message = err instanceof Error ? err.message : String(err);
      await this.postMsg(panel, {
        type: 'error',
        message: `Gmsh export failed`,
        details: message,
      });
      void this.onboarding?.handleBackendError(message, path.extname(uri.fsPath), path.basename(uri.fsPath), async () => {
        await vscode.commands.executeCommand('femWorkbench.selectPythonEnvironment');
      });
    }
  }

  private async loadAndStream(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    token?: vscode.CancellationToken
  ): Promise<void> {
    const fileName = path.basename(uri.fsPath);
    try {
      await this.postMsg(panel, { type: 'status', message: `Loading ${fileName}...`, cancellable: true });
      const payloadBytes = await this.buildFwbPayload(uri, panel, token);
      await this.streamPayloadBytes(panel, payloadBytes, fileName, 'dataset', token);
    } catch (err: unknown) {
      if (token?.isCancellationRequested) return;
      const message = err instanceof Error ? err.message : String(err);
      await this.postMsg(panel, {
        type: 'error',
        message: `Failed to load ${fileName}`,
        details: message,
      });
      void this.onboarding?.handleBackendError(message, path.extname(uri.fsPath), fileName, async () => {
        await vscode.commands.executeCommand('femWorkbench.selectPythonEnvironment');
      });
    }
  }

  private async estimateEffectiveSizeMB(uri: vscode.Uri, ext: string, baseSizeMB: number): Promise<number> {
    if (baseSizeMB > 4) return baseSizeMB;
    const baseDir = vscode.Uri.file(path.dirname(uri.fsPath));
    try {
      if (ext === '.xdmf' || ext === '.xmf') {
        const xml = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
        const seen = new Set<string>();
        let totalMB = baseSizeMB;
        const re = /([^\s"'<>]+\.h(?:5|df5?))(?=:|\s|<|"|')/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(xml)) !== null) {
          const rel = normalizeVtkRelativePath(m[1]);
          if (seen.has(rel)) continue;
          seen.add(rel);
          try {
            const st = await vscode.workspace.fs.stat(vscode.Uri.joinPath(baseDir, rel));
            totalMB += st.size / (1024 * 1024);
          } catch {
            // Missing referenced .h5 handled later by reader
          }
        }
        return totalMB;
      }
      if (ext === '.pvtu') {
        const xml = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
        const pieces = parsePvtuPieces(xml);
        const seen = new Set<string>();
        let totalMB = baseSizeMB;
        for (const piece of pieces) {
          const rel = normalizeVtkRelativePath(piece);
          if (seen.has(rel)) continue;
          seen.add(rel);
          try {
            const st = await vscode.workspace.fs.stat(vscode.Uri.joinPath(baseDir, rel));
            totalMB += st.size / (1024 * 1024);
          } catch {
            // Missing piece handled later
          }
        }
        return totalMB;
      }
      if (ext === '.pvd') {
        const xml = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
        const entries = parsePvdEntries(xml);
        if (entries.length === 0) return baseSizeMB;
        const t0 = entries[0].timestep;
        const seen = new Set<string>();
        let step0MB = baseSizeMB;
        for (const entry of entries) {
          if (Math.abs(entry.timestep - t0) > 1e-12) break;
          const rel = normalizeVtkRelativePath(entry.file);
          if (seen.has(rel)) continue;
          seen.add(rel);
          try {
            const entryUri = vscode.Uri.joinPath(baseDir, rel);
            const st = await vscode.workspace.fs.stat(entryUri);
            const entryMB = st.size / (1024 * 1024);
            if (/\.pvtu$/i.test(rel)) {
              step0MB += await this.estimateEffectiveSizeMB(entryUri, '.pvtu', entryMB);
            } else {
              step0MB += entryMB;
            }
          } catch {
            // Ignore missing
          }
        }
        return step0MB;
      }
    } catch {
      // Stat/read optional
    }
    return baseSizeMB;
  }

  public async loadDatasetPayloadHeadless(
    uri: vscode.Uri,
    token?: vscode.CancellationToken
  ): Promise<Uint8Array> {
    return this.buildFwbPayload(uri, undefined, token);
  }

  private async buildFwbPayload(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel | undefined,
    token?: vscode.CancellationToken,
    isCompare = false
  ): Promise<Uint8Array> {
    const ext = path.extname(uri.fsPath).toLowerCase();
    if (!isCompare && panel) {
      const ps = FemViewerProvider.allPanels.get(panel);
      if (ps) {
        ps.lazyPvdSteps = undefined;
        ps.lazyWorkerPath = undefined;
        ps.lazyPvdStepCache = undefined;
      }
    }
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const backendMode = cfg.get<'auto' | 'typescript-only' | 'python-preferred'>('backendMode', 'auto');
    const maxDirectMB = cfg.get<number>('maxDirectFileSizeMB', 64);

    let fileSizeMB = 0;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      fileSizeMB = stat.size / (1024 * 1024);
      if (stat.type !== vscode.FileType.Directory) {
        fileSizeMB = await this.estimateEffectiveSizeMB(uri, ext, fileSizeMB);
      }
      if (fileSizeMB > maxDirectMB && stat.type !== vscode.FileType.Directory) {
        await this.postMsg(panel, {
          type: 'status',
          message: `Large mesh (${fileSizeMB.toFixed(1)} MB) — extracting outer surface & streaming binary buffers...`,
        });
      }
    } catch {
      // Stat optional
    }

    // Pre-existing readable meshes & results default to Zero-Python FIRST; Python is reserved for meshing scripts, solvers, .bp/.npz, or solid slice.
    const pythonScriptOrComputeExts = new Set([
      '.bp',
      '.npz',
      '.geo',
      '.brep',
      '.step',
      '.stp',
      '.iges',
      '.igs',
      '.py',
    ]);
    const zeroPythonExtendedExts = new Set([
      '.med',
      '.rmed',
      '.msh',
      '.inp',
      '.dat',
      '.fil',
      '.frd',
      '.cdb',
      '.xdmf',
      '.xmf',
      '.geof',
      '.ut',
      '.utp',
    ]);
    const proprietaryExts = new Set(['.odb', '.rst', '.rth', '.rmg', '.rfl']);
    const operatingMode = cfg.get<string>('operatingMode', 'auto');
    if (cfg.get<boolean>('subdivideQuadraticElements', false)) {
      process.env.FEM_SUBDIVIDE_QUADRATIC = '1';
    } else {
      delete process.env.FEM_SUBDIVIDE_QUADRATIC;
    }
    if (operatingMode === 'visualizer-only' && ext === '.py') {
      throw new Error(
        `Execution of Python Gmsh script '${path.basename(uri.fsPath)}' is disabled while femWorkbench.operatingMode is set to 'visualizer-only'.`
      );
    }

    if (proprietaryExts.has(ext)) {
      const abaqusPathCfg = cfg.get<string>('abaqusPath', '');
      const abaqusSshHostCfg = cfg.get<string>('abaqusSshHost', '');
      const diag = await buildProprietaryOfflineError(uri.fsPath, abaqusPathCfg, abaqusSshHostCfg);

      if (diag.canInvokePythonBridge && backendMode !== 'typescript-only' && operatingMode !== 'visualizer-only') {
        await this.postMsg(panel, {
          type: 'status',
          message: diag.useRemoteSsh
            ? `Extracting ${path.basename(uri.fsPath)} via Remote SSH Abaqus (${diag.resolvedSshHost ?? abaqusSshHostCfg})...`
            : `Running local Abaqus/vendor bridge for ${path.basename(uri.fsPath)}...`,
          cancellable: true,
        });
        const res = await this.pythonBridge.loadFwbPayload(uri.fsPath, token, { lazySteps: Boolean(panel && !isCompare) });
        const ps = panel && !isCompare ? FemViewerProvider.allPanels.get(panel) : undefined;
        if (ps && res.deferredSteps) {
          ps.lazyWorkerPath = uri.fsPath;
          ps.lazyPvdStepCache = new Map();
        }
        return res.bytes;
      }

      // Solution 1 automatic Zero-Python fallback: try companion open files in priority order (.fil -> .frd -> .vtu -> .pvd -> .rmed -> .inp),
      // skipping unreadable/binary companions (e.g. default binary Abaqus .fil) cleanly.
      const skippedReasons: string[] = [];
      for (const comp of diag.companions) {
        if (token?.isCancellationRequested) break;
        try {
          const subMsg = `Abaqus/vendor solver unavailable — loading companion open file '${comp.name}' instead of '${path.basename(uri.fsPath)}'.`;
          await this.postMsg(panel, {
            type: 'status',
            message: subMsg,
            cancellable: true,
          });
          const payload = await this.buildFwbPayload(vscode.Uri.file(comp.path), panel, token);
          void vscode.window.showInformationMessage(`FEM Workbench: ${subMsg}`);
          return payload;
        } catch (compErr) {
          if (token?.isCancellationRequested) throw compErr;
          skippedReasons.push(`${comp.name}: ${compErr instanceof Error ? compErr.message : String(compErr)}`);
        }
      }

      if (ext === '.odb') {
        void vscode.window
          .showWarningMessage(
            `Cannot decode '${path.basename(uri.fsPath)}' without Abaqus installed.`,
            'Export odb_to_vtu.py Converter',
            'Configure Remote SSH Abaqus'
          )
          .then((action) => {
            if (action === 'Export odb_to_vtu.py Converter') {
              void vscode.commands.executeCommand('femWorkbench.exportOdbToVtuScript', uri);
            } else if (action === 'Configure Remote SSH Abaqus') {
              void vscode.commands.executeCommand('workbench.action.openSettings', 'femWorkbench.abaqusSshHost');
            }
          });
      }

      const skipNote = skippedReasons.length > 0 ? ` (Skipped companions: ${skippedReasons.join('; ')})` : '';
      throw new Error(
        (diag.errorMessage ||
          `[${ext}] Vendor runtime disabled in ${operatingMode === 'visualizer-only' ? 'visualizer-only' : 'typescript-only'} mode.`) +
          skipNote
      );
    }

    const MAX_ZERO_PYTHON_HARD_MB = 512;
    const runZeroPythonExtended = async (): Promise<Uint8Array> => {
      const fileName = path.basename(uri.fsPath);
      if (fileSizeMB > MAX_ZERO_PYTHON_HARD_MB) {
        throw new Error(
          `File '${fileName}' (${fileSizeMB.toFixed(0)} MB) exceeds the ${MAX_ZERO_PYTHON_HARD_MB} MB Zero-Python in-memory safety limit. Select a Python environment (femWorkbench.selectPythonEnvironment) or set femWorkbench.backendMode to 'python-preferred' to stream large decks safely.`
        );
      }
      if (ext === '.med' || ext === '.rmed') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python WASM HDF5)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        return encodeFwb1(await parseMedRmedBuffer(rawBytes, uri.fsPath));
      }
      if (ext === '.msh') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python Gmsh parser)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        return encodeFwb1(parseGmshMshBuffer(rawBytes, uri.fsPath));
      }
      const MAX_ZERO_PYTHON_DAT_BYTES = 64 * 1024 * 1024;
      const readExternalSafe = async (targetPath: string): Promise<string | null> => {
        try {
          const targetUri = vscode.Uri.file(targetPath);
          if (/\.dat$/i.test(targetPath)) {
            const st = await vscode.workspace.fs.stat(targetUri);
            if (st.size > MAX_ZERO_PYTHON_DAT_BYTES) {
              void vscode.window.showWarningMessage(
                `FEM Workbench: Companion '${path.basename(targetPath)}' (${(st.size / (1024 * 1024)).toFixed(0)} MB) exceeds the 64 MB Zero-Python .dat limit; switch to Python backend to stream large .dat results.`
              );
              return null;
            }
          }
          const bytes = await vscode.workspace.fs.readFile(targetUri);
          return new TextDecoder('utf-8').decode(bytes);
        } catch {
          return null;
        }
      };

      const readBinarySafe = async (targetPath: string): Promise<Uint8Array | null> => {
        try {
          return await vscode.workspace.fs.readFile(vscode.Uri.file(targetPath));
        } catch {
          return null;
        }
      };

      if (ext === '.geof') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python Z-set .geof mesh)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(parseZsetGeofText(text, uri.fsPath));
      }
      if (ext === '.ut' || ext === '.utp') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python Z-set .ut/.node/.integ results)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(await parseZsetUtDataset(text, uri.fsPath, readBinarySafe, readExternalSafe));
      }

      if (ext === '.inp') {
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder('utf-8').decode(rawBytes);
        if (isZsetInpText(text)) {
          await this.postMsg(panel, {
            type: 'status',
            message: `Reading ${fileName} (Zero-Python Z-set .inp deck)...`,
            cancellable: true,
          });
          return encodeFwb1(await parseZsetInpDataset(text, uri.fsPath, readBinarySafe, readExternalSafe));
        }
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python Abaqus parser)...`,
          cancellable: true,
        });
        const parsed = await parseAbaqusInpText(text, uri.fsPath, readExternalSafe);
        return encodeFwb1(parsed);
      }
      if (ext === '.dat') {
        const inpPath = uri.fsPath.replace(/\.dat$/i, '.inp');
        let inpBytes: Uint8Array | null = null;
        try {
          inpBytes = await vscode.workspace.fs.readFile(vscode.Uri.file(inpPath));
        } catch {
          inpBytes = null;
        }
        if (inpBytes) {
          await this.postMsg(panel, {
            type: 'status',
            message: `Pairing ${fileName} with companion ${path.basename(inpPath)} (Zero-Python)...`,
            cancellable: true,
          });
          const inpText = new TextDecoder('utf-8').decode(inpBytes);
          const parsed = await parseAbaqusInpText(inpText, inpPath, readExternalSafe);
          return encodeFwb1(parsed);
        }
        // Fall back to ANSYS .dat (ds.dat with NBLOCK/EBLOCK) when no companion .inp exists
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(parseAnsysCdbText(text, uri.fsPath));
      }
      if (ext === '.fil') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python Abaqus .fil ASCII results)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const headLen = Math.min(rawBytes.byteLength, 4096);
        for (let i = 0; i < headLen; i++) {
          if (rawBytes[i] === 0) {
            throw new Error(
              `Abaqus .fil file '${fileName}' is binary (NUL bytes detected). Add '*FILE FORMAT, ASCII' to your Abaqus .inp deck to export ASCII .fil results for Zero-Python viewing.`
            );
          }
        }
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(parseAbaqusFilText(text, uri.fsPath));
      }
      if (ext === '.frd') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python CalculiX .frd results)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const headLen = Math.min(rawBytes.byteLength, 4096);
        for (let i = 0; i < headLen; i++) {
          if (rawBytes[i] === 0) {
            throw new Error(
              `CalculiX .frd file '${fileName}' appears to be binary (NUL bytes detected). Export ASCII .frd results (standard CalculiX ccx output) for Zero-Python viewing.`
            );
          }
        }
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(parseCalculixFrdText(text, uri.fsPath));
      }
      if (ext === '.cdb') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Reading ${fileName} (Zero-Python ANSYS parser)...`,
          cancellable: true,
        });
        const rawBytes = await vscode.workspace.fs.readFile(uri);
        const text = new TextDecoder('utf-8').decode(rawBytes);
        return encodeFwb1(parseAnsysCdbText(text, uri.fsPath));
      }
      // .xdmf / .xmf
      await this.postMsg(panel, {
        type: 'status',
        message: `Reading ${fileName} (Zero-Python XDMF/HDF5 parser)...`,
        cancellable: true,
      });
      const xdmfBytes = await vscode.workspace.fs.readFile(uri);
      const baseDir = vscode.Uri.file(path.dirname(uri.fsPath));
      let cumulativeH5MB = xdmfBytes.byteLength / (1024 * 1024);
      const seenH5 = new Set<string>();
      const parsedXdmf = await parseXdmfBuffer(xdmfBytes, uri.fsPath, async (relH5) => {
        const normRel = normalizeVtkRelativePath(relH5);
        const targetUri = vscode.Uri.joinPath(baseDir, normRel);
        try {
          if (!seenH5.has(normRel)) {
            seenH5.add(normRel);
            const h5Stat = await vscode.workspace.fs.stat(targetUri);
            cumulativeH5MB += h5Stat.size / (1024 * 1024);
          }
          if (cumulativeH5MB > MAX_ZERO_PYTHON_HARD_MB) {
            throw new Error(
              `XDMF dataset '${fileName}' references ${cumulativeH5MB.toFixed(0)} MB of HDF5 data (exceeds ${MAX_ZERO_PYTHON_HARD_MB} MB Zero-Python WASM safety limit). Select a Python environment (femWorkbench.selectPythonEnvironment) or set femWorkbench.backendMode to 'python-preferred'.`
            );
          }
        } catch (statErr: unknown) {
          if (statErr instanceof Error && statErr.message.includes('Zero-Python WASM safety limit')) {
            throw statErr;
          }
        }
        return vscode.workspace.fs.readFile(targetUri);
      });
      return encodeFwb1(parsedXdmf);
    };

    const pyCaps = this.pythonBridge.getCachedPythonCapabilities();
    const decision = selectViewerBackend({
      ext,
      effectiveSizeMB: fileSizeMB,
      maxDirectFileSizeMB: maxDirectMB,
      operatingMode: operatingMode === 'visualizer-only' ? 'visualizer-only' : 'auto',
      backendMode,
      pythonNumpyReady: pyCaps.numpyReady,
      pythonH5pyReady: pyCaps.h5pyReady,
      pythonWorkerWarm: pyCaps.workerWarm,
    });

    if (decision.backend === 'zero-python-extended') {
      return runZeroPythonExtended();
    }

    if (decision.backend === 'python') {
      if (backendMode === 'typescript-only' && pythonScriptOrComputeExts.has(ext)) {
        throw new Error(
          `Format '${ext}' requires the Python FEM backend, but femWorkbench.backendMode is set to 'typescript-only'.`
        );
      }
      if (ext === '.py') {
        await this.postMsg(panel, {
          type: 'status',
          message: `Executing Python Gmsh script ${path.basename(uri.fsPath)}...`,
          cancellable: true,
        });
        const res = await this.pythonBridge.runGmshPayload(uri.fsPath, {}, token);
        return res.bytes;
      }
      await this.postMsg(panel, {
        type: 'status',
        message: `Running Python FEM backend (fem-workbench-core) for ${path.basename(uri.fsPath)}...`,
        cancellable: true,
      });
      try {
        const res = await this.pythonBridge.loadFwbPayload(uri.fsPath, token, { lazySteps: Boolean(panel && !isCompare) });
        const ps = panel && !isCompare ? FemViewerProvider.allPanels.get(panel) : undefined;
        if (ps && res.deferredSteps) {
          ps.lazyWorkerPath = uri.fsPath;
          ps.lazyPvdStepCache = new Map();
        }
        return res.bytes;
      } catch (err: unknown) {
        if (token?.isCancellationRequested) throw err;
        if (decision.allowZeroPythonFallback) {
          if (zeroPythonExtendedExts.has(ext)) {
            return runZeroPythonExtended();
          }
          // Fall through cleanly to Pure-TypeScript VTK/PVTU/PVD loader below
        } else {
          throw err;
        }
      }
    }

    // Pure-TypeScript zero-Python path (ideal for MVP, offline, VTU/VTP/PVTU/VTK/PVD, Remote SSH)
    if (ext === '.pvtu') {
      const parsed = await this.parsePvtuPureTs(uri);
      return encodeFwb1(parsed);
    }
    if (ext === '.pvd') {
      const pvdBytes = await vscode.workspace.fs.readFile(uri);
      const xmlText = new TextDecoder('utf-8').decode(pvdBytes);
      const entries = parsePvdEntries(xmlText);
      if (entries.length === 0) {
        throw new Error(`No <DataSet> entries found in ${path.basename(uri.fsPath)}`);
      }
      const groupedSteps: LazyPvdStepSpec[] = [];
      for (const entry of entries) {
        const last = groupedSteps[groupedSteps.length - 1];
        if (last && Math.abs(last.timeValue - entry.timestep) <= 1e-12) {
          last.files.push(entry.file);
        } else {
          groupedSteps.push({ index: groupedSteps.length, timeValue: entry.timestep, files: [entry.file] });
        }
      }

      const panelState = panel ? FemViewerProvider.allPanels.get(panel) : undefined;
      if (panelState) {
        panelState.lazyPvdSteps = undefined;
        panelState.lazyWorkerPath = undefined;
        panelState.lazyPvdStepCache = undefined;
      }

      // Headless summary mode: load only the final timestep directly instead of all N steps
      if (!panel) {
        const lastSpec = groupedSteps[groupedSteps.length - 1];
        const warnings: string[] = [];
        const pvdGroupsBox: FwbGroupMeta[][] = [];
        const lastStep = await this.loadSinglePvdGroup(
          uri,
          lastSpec.timeValue,
          lastSpec.files,
          lastSpec.index,
          warnings,
          pvdGroupsBox
        );
        if (!lastStep) {
          throw new Error(`Failed to load final step in ${path.basename(uri.fsPath)}.`);
        }
        return encodeFwb1({
          sourcePath: uri.fsPath,
          format: 'pvd',
          solverHint: 'fenicsx',
          groups: pvdGroupsBox[0],
          warnings,
          timesteps: [lastStep],
        });
      }

      // Stream step 0 immediately and lazily fetch steps 1..N-1 on demand when >2 timesteps exist
      if (groupedSteps.length > 2 && !isCompare) {
        const warnings: string[] = [];
        const pvdGroupsBox: FwbGroupMeta[][] = [];
        const step0 = await this.loadSinglePvdGroup(
          uri,
          groupedSteps[0].timeValue,
          groupedSteps[0].files,
          0,
          warnings,
          pvdGroupsBox
        );
        if (!step0) {
          throw new Error(`Failed to load initial step 0 in ${path.basename(uri.fsPath)}.`);
        }
        const emptyU32 = new Uint32Array(0);
        const emptyF32 = new Float32Array(0);
        const timesteps: ParsedTimestepInput[] = [
          step0,
          ...groupedSteps.slice(1).map((spec) => ({
            index: spec.index,
            timeValue: spec.timeValue,
            label: `t = ${spec.timeValue}`,
            points: emptyF32,
            polys: emptyU32,
            lines: emptyU32,
            numVolumeCells: step0.numVolumeCells,
            numSurfaceCells: step0.numSurfaceCells,
            cellTypesSummary: step0.cellTypesSummary,
            fields: [],
            metadata: { deferred: true },
          })),
        ];
        if (panelState) {
          panelState.lazyPvdSteps = groupedSteps;
          panelState.lazyPvdStepCache = new Map();
        }
        return encodeFwb1({
          sourcePath: uri.fsPath,
          format: 'pvd',
          solverHint: 'fenicsx',
          groups: pvdGroupsBox[0],
          warnings,
          timesteps,
        });
      }

      const warnings: string[] = [];
      const pvdGroupsBox: FwbGroupMeta[][] = [];
      const timesteps: ParsedTimestepInput[] = [];
      for (const spec of groupedSteps) {
        const loaded = await this.loadSinglePvdGroup(
          uri,
          spec.timeValue,
          spec.files,
          timesteps.length,
          warnings,
          pvdGroupsBox
        );
        if (loaded) timesteps.push(loaded);
      }
      if (timesteps.length === 0) {
        throw new Error(`None of the dataset files in ${path.basename(uri.fsPath)} could be loaded.`);
      }
      return encodeFwb1({
        sourcePath: uri.fsPath,
        format: 'pvd',
        solverHint: 'fenicsx',
        groups: pvdGroupsBox[0],
        warnings,
        timesteps,
      });
    }

    const rawBytes = await vscode.workspace.fs.readFile(uri);
    const parsed = parseVtkFileBuffer(rawBytes, uri.fsPath);
    return encodeFwb1(parsed);
  }

  private async parsePvtuPureTs(pvtuUri: vscode.Uri): Promise<ReturnType<typeof parseVtkFileBuffer>> {
    const pvtuText = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(pvtuUri));
    const relPieces = parsePvtuPieces(pvtuText);
    if (relPieces.length === 0) {
      throw new Error(`No <Piece Source=.../> entries found in ${path.basename(pvtuUri.fsPath)}`);
    }
    const baseDir = vscode.Uri.file(path.dirname(pvtuUri.fsPath));
    const parts: ParsedTimestepInput[] = [];
    const pieceMeta: Array<{ ts: ParsedTimestepInput; groups?: FwbGroupMeta[]; label?: string }> = [];
    const warnings: string[] = [];
    for (const rel of relPieces) {
      const pieceUri = vscode.Uri.joinPath(baseDir, normalizeVtkRelativePath(rel));
      const parsed = parseVtkFileBuffer(await vscode.workspace.fs.readFile(pieceUri), pieceUri.fsPath);
      if (parsed.timesteps[0]) {
        pieceMeta.push({
          ts: parsed.timesteps[0],
          groups: parsed.groups,
          label: path.basename(pieceUri.fsPath, path.extname(pieceUri.fsPath)),
        });
      }
      parts.push(...parsed.timesteps);
      if (parsed.warnings) warnings.push(...parsed.warnings);
    }
    const merged = mergeParsedTimesteps(parts);
    const mergedGroups = mergeParsedGroups(pieceMeta);
    return {
      sourcePath: pvtuUri.fsPath,
      format: 'pvtu',
      solverHint: 'fenicsx',
      groups: mergedGroups,
      warnings,
      timesteps: [merged],
    };
  }

  private getWebviewHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.css')
    );
    const nonce = crypto.randomBytes(16).toString('base64');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource};" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FEM 3D Viewer</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
