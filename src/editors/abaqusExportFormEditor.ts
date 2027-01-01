import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  AbaqusExportManifest,
  formatAbaqusCliPreview,
  parseAbaqusExport,
  serializeAbaqusExport,
  validateAbaqusExport,
} from '../parsers/abaqusExportParser.js';
import { isAutoAbaqusSetting, resolveAbaqusExecutable } from '../solvers/solverRuntimeAdapter.js';

interface AbaqusExportWebviewMessage {
  type: 'ready' | 'updateManifest' | 'runJob' | 'dataCheck' | 'openRawText' | 'browseInput' | 'browseUser' | 'browseScratch';
  manifest?: AbaqusExportManifest;
}

export class AbaqusExportFormEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'femWorkbench.abaqusExportForm';

  constructor(private readonly context: vscode.ExtensionContext) {}

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new AbaqusExportFormEditorProvider(context);
    return vscode.window.registerCustomEditorProvider(AbaqusExportFormEditorProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    webviewPanel.webview.options = { enableScripts: true };
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    let applyingEdit = false;
    let editChain: Promise<void> = Promise.resolve();
    let cachedAutoBin: string | null | undefined = undefined;

    const pushState = async () => {
      const manifest = parseAbaqusExport(document.getText());
      const issues = validateAbaqusExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);

      if (manifest.input.trim()) {
        const fullInp = path.resolve(baseDir, manifest.input.trim());
        try {
          await fs.access(fullInp);
        } catch {
          issues.push({
            severity: 'warning',
            field: 'input',
            message: `Input file not found on disk: ${manifest.input.trim()}`,
          });
        }
      }
      if (manifest.userSubroutine.trim()) {
        const fullUser = path.resolve(baseDir, manifest.userSubroutine.trim());
        try {
          await fs.access(fullUser);
        } catch {
          issues.push({
            severity: 'warning',
            field: 'userSubroutine',
            message: `User subroutine file not found on disk: ${manifest.userSubroutine.trim()}`,
          });
        }
      }

      const configuredBin = vscode.workspace
        .getConfiguration('femWorkbench')
        .get<string>('abaqusPath', '')
        .trim();
      let abaqusBin: string;
      if (isAutoAbaqusSetting(configuredBin)) {
        if (cachedAutoBin === undefined) {
          cachedAutoBin = await resolveAbaqusExecutable('');
        }
        abaqusBin = cachedAutoBin || 'abaqus';
      } else {
        abaqusBin = configuredBin;
      }
      const cliPreview = formatAbaqusCliPreview(abaqusBin, manifest);

      await webviewPanel.webview.postMessage({
        type: 'sync',
        fileName: path.basename(document.uri.fsPath),
        manifest,
        issues,
        cliPreview,
        platform: process.platform,
      });
    };

    const docSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString() && !applyingEdit) {
        void pushState();
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: AbaqusExportWebviewMessage) => {
      if (msg.type === 'ready') {
        await pushState();
      } else if (msg.type === 'updateManifest' && msg.manifest) {
        const nextManifest = msg.manifest;
        const run = editChain.then(async () => {
          const curText = document.getText();
          const nextText = serializeAbaqusExport(nextManifest);
          if (nextText === curText) return;
          applyingEdit = true;
          try {
            const edit = new vscode.WorkspaceEdit();
            const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(curText.length));
            edit.replace(document.uri, fullRange, nextText);
            await vscode.workspace.applyEdit(edit);
          } finally {
            applyingEdit = false;
          }
          await pushState();
        });
        editChain = run.catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to update .export_abaqus file: ${message}`);
        });
        await editChain;
      } else if (msg.type === 'runJob') {
        await editChain;
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.runAbaqusJob', document.uri);
      } else if (msg.type === 'dataCheck') {
        await editChain;
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.runAbaqusJob', document.uri, 'datacheck');
      } else if (msg.type === 'openRawText') {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      } else if (msg.type === 'browseInput' || msg.type === 'browseUser' || msg.type === 'browseScratch') {
        const baseDir = path.dirname(document.uri.fsPath);
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: msg.type !== 'browseScratch',
          canSelectFolders: msg.type === 'browseScratch',
          defaultUri: vscode.Uri.file(baseDir),
          filters:
            msg.type === 'browseInput'
              ? { 'Abaqus Input Deck': ['inp'] }
              : msg.type === 'browseUser'
                ? { 'Fortran / Object Subroutine': ['for', 'f', 'f90', 'o', 'obj'] }
                : undefined,
        });
        if (!picked || picked.length === 0) return;
        const rel =
          msg.type === 'browseScratch'
            ? picked[0].fsPath
            : path.relative(baseDir, picked[0].fsPath) || picked[0].fsPath;
        await webviewPanel.webview.postMessage({
          type: 'browseResult',
          target: msg.type,
          value: rel,
        });
      }
    });

    const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('femWorkbench.abaqusPath')) {
        cachedAutoBin = undefined;
        void pushState();
      }
    });

    webviewPanel.onDidDispose(() => {
      docSub.dispose();
      msgSub.dispose();
      cfgSub.dispose();
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    body { margin: 0; padding: 16px; font-family: var(--vscode-font-family, sans-serif); font-size: 12px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); }
    .topbar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; padding-bottom: 12px; border-bottom: 1px solid var(--vscode-panel-border, #334155); margin-bottom: 14px; }
    .btn { background: var(--vscode-button-secondaryBackground, #334155); color: var(--vscode-button-secondaryForeground, #fff); border: none; border-radius: 4px; padding: 5px 11px; cursor: pointer; font-size: 12px; }
    .btn.primary { background: var(--vscode-button-background, #0ea5e9); color: var(--vscode-button-foreground, #fff); font-weight: 600; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
    .card { background: var(--vscode-sideBar-background, rgba(128,128,128,0.08)); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 12px; }
    .card h3 { margin: 0 0 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.78; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 9px; }
    .field label { font-size: 11px; opacity: 0.85; }
    .row { display: flex; gap: 6px; align-items: center; }
    input[type="text"], input[type="number"], select { flex: 1; background: var(--vscode-input-background, #1e293b); color: var(--vscode-input-foreground, #f8fafc); border: 1px solid var(--vscode-input-border, #475569); border-radius: 4px; padding: 5px 7px; font-size: 12px; }
    .preview { margin-top: 14px; padding: 10px 12px; border-radius: 6px; background: rgba(15,23,42,0.55); border: 1px solid var(--vscode-panel-border, #334155); font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; word-break: break-all; }
    .outputs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .chip { padding: 2px 8px; border-radius: 99px; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; background: rgba(56,189,248,0.14); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.3); }
    .issues { margin-bottom: 12px; display: flex; flex-direction: column; gap: 5px; }
    .issue { padding: 6px 9px; border-radius: 4px; font-size: 11px; }
    .issue.error { background: rgba(239,68,68,0.16); border-left: 3px solid #ef4444; }
    .issue.warning { background: rgba(245,158,11,0.16); border-left: 3px solid #f59e0b; }
    .chk-row { display: flex; gap: 14px; align-items: center; margin-top: 4px; }
    .chk-row label { display: flex; gap: 5px; align-items: center; cursor: pointer; }
  </style>
</head>
<body>
  <div class="topbar">
    <div>
      <strong id="doc-title">Abaqus Job Studio (.export_abaqus)</strong>
      <div style="font-size:11px;opacity:0.7;">Graphical Abaqus Job Editor synced bi-directionally with .export_abaqus (Windows / Linux / Remote SSH)</div>
    </div>
    <div style="display:flex;gap:8px;">
      <button id="btn-raw" class="btn">Open Raw Text</button>
      <button id="btn-datacheck" class="btn">Data Check</button>
      <button id="btn-run" class="btn primary">&#9654; Run Abaqus Job</button>
    </div>
  </div>

  <div id="issues" class="issues"></div>

  <div class="grid">
    <div class="card">
      <h3>General &amp; Input Files</h3>
      <div class="field">
        <label for="inp-job">Job Name (<code>job=</code> — determines default output names)</label>
        <input id="inp-job" type="text" placeholder="e.g. abaqus_bracket" />
      </div>
      <div class="field">
        <label for="inp-input">Input Deck (<code>input=*.inp</code>)</label>
        <div class="row">
          <input id="inp-input" type="text" placeholder="e.g. abaqus_bracket.inp" />
          <button id="btn-browse-inp" class="btn">Browse…</button>
        </div>
      </div>
      <div class="field">
        <label for="sel-jobtype">Job Type</label>
        <select id="sel-jobtype">
          <option value="analysis">Full Analysis (default)</option>
          <option value="datacheck">Data Check (datacheck)</option>
          <option value="continue">Continue Analysis (continue)</option>
          <option value="recover">Recover Analysis (recover)</option>
        </select>
      </div>
      <div class="field">
        <label for="inp-user">User Subroutine (<code>user=*.for / *.f</code> — optional)</label>
        <div class="row">
          <input id="inp-user" type="text" placeholder="Optional UMAT / VUMAT / DLOAD Fortran file" />
          <button id="btn-browse-user" class="btn">Browse…</button>
        </div>
      </div>
      <div class="field">
        <label for="inp-oldjob">Restart Old Job (<code>oldjob=</code> — optional)</label>
        <input id="inp-oldjob" type="text" placeholder="Previous job name for restart" />
      </div>
    </div>

    <div class="card">
      <h3>Parallelization, Memory &amp; Precision</h3>
      <div class="row">
        <div class="field" style="flex:1;">
          <label for="inp-cpus">CPUs (<code>cpus=</code>)</label>
          <input id="inp-cpus" type="number" min="1" step="1" value="4" />
        </div>
        <div class="field" style="flex:1;">
          <label for="sel-mpmode">MP Mode (<code>mp_mode=</code>)</label>
          <select id="sel-mpmode">
            <option value="default">Default</option>
            <option value="threads">Threads</option>
            <option value="mpi">MPI</option>
          </select>
        </div>
        <div class="field" style="flex:1;">
          <label for="inp-gpus">GPUs (<code>gpus=</code>)</label>
          <input id="inp-gpus" type="number" min="0" step="1" value="0" />
        </div>
      </div>
      <div class="field">
        <label for="inp-memory">Memory Limit (<code>memory=</code>)</label>
        <input id="inp-memory" type="text" placeholder="e.g. 90% or 8 gb" />
      </div>
      <div class="row">
        <div class="field" style="flex:1;">
          <label for="sel-double">Precision (<code>double=</code>)</label>
          <select id="sel-double">
            <option value="off">Off (Default)</option>
            <option value="explicit">Explicit</option>
            <option value="both">Both (Explicit + Packager)</option>
            <option value="constraint">Constraint</option>
          </select>
        </div>
        <div class="field" style="flex:1;">
          <label for="sel-outprec">ODB Output Precision</label>
          <select id="sel-outprec">
            <option value="single">Single (default)</option>
            <option value="full">Full (Double)</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="inp-scratch">Scratch Directory (<code>scratch=</code> — optional SSD path)</label>
        <div class="row">
          <input id="inp-scratch" type="text" placeholder="Default system temp dir" />
          <button id="btn-browse-scratch" class="btn">Browse…</button>
        </div>
      </div>
      <div class="field">
        <label for="inp-extra">Extra CLI Flags (optional)</label>
        <input id="inp-extra" type="text" placeholder="e.g. domains=4 standard_parallel=all" />
      </div>
      <div class="chk-row">
        <label><input id="chk-interactive" type="checkbox" checked /> <code>interactive</code> (Live Terminal)</label>
        <label><input id="chk-askdelete" type="checkbox" /> <code>ask_delete=ON</code></label>
      </div>
    </div>
  </div>

  <div class="preview">
    <div style="font-size:10px;opacity:0.7;margin-bottom:4px;text-transform:uppercase;">Live Terminal Command Preview</div>
    <div id="cli-preview">abaqus job=...</div>
    <div class="outputs" id="default-outputs"></div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let currentManifest = null;

    const $ = (id) => document.getElementById(id);
    function esc(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

    function readForm() {
      return {
        job: $('inp-job').value.trim(),
        input: $('inp-input').value.trim(),
        jobType: $('sel-jobtype').value,
        cpus: Math.max(1, parseInt($('inp-cpus').value, 10) || 1),
        mpMode: $('sel-mpmode').value,
        gpus: Math.max(0, parseInt($('inp-gpus').value, 10) || 0),
        memory: $('inp-memory').value.trim() || '90%',
        doublePrecision: $('sel-double').value,
        outputPrecision: $('sel-outprec').value,
        userSubroutine: $('inp-user').value.trim(),
        oldJob: $('inp-oldjob').value.trim(),
        scratch: $('inp-scratch').value.trim(),
        askDelete: $('chk-askdelete').checked,
        interactive: $('chk-interactive').checked,
        extraArgs: $('inp-extra').value.trim(),
        unknownFields: currentManifest && currentManifest.unknownFields ? currentManifest.unknownFields : undefined,
      };
    }

    function pushEdit() {
      currentManifest = readForm();
      vscode.postMessage({ type: 'updateManifest', manifest: currentManifest });
    }

    for (const id of ['inp-job','inp-input','sel-jobtype','inp-user','inp-oldjob','inp-cpus','sel-mpmode','inp-gpus','inp-memory','sel-double','sel-outprec','inp-scratch','inp-extra','chk-interactive','chk-askdelete']) {
      $(id).addEventListener('change', pushEdit);
    }

    $('btn-run').onclick = () => vscode.postMessage({ type: 'runJob' });
    $('btn-datacheck').onclick = () => vscode.postMessage({ type: 'dataCheck' });
    $('btn-raw').onclick = () => vscode.postMessage({ type: 'openRawText' });
    $('btn-browse-inp').onclick = () => vscode.postMessage({ type: 'browseInput' });
    $('btn-browse-user').onclick = () => vscode.postMessage({ type: 'browseUser' });
    $('btn-browse-scratch').onclick = () => vscode.postMessage({ type: 'browseScratch' });

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'browseResult') {
        if (msg.target === 'browseInput') $('inp-input').value = msg.value;
        else if (msg.target === 'browseUser') $('inp-user').value = msg.value;
        else if (msg.target === 'browseScratch') $('inp-scratch').value = msg.value;
        pushEdit();
        return;
      }
      if (msg.type !== 'sync') return;
      currentManifest = msg.manifest;
      $('doc-title').textContent = 'Abaqus Job Studio — ' + msg.fileName;
      $('inp-job').value = msg.manifest.job || '';
      $('inp-input').value = msg.manifest.input || '';
      $('sel-jobtype').value = msg.manifest.jobType || 'analysis';
      $('inp-user').value = msg.manifest.userSubroutine || '';
      $('inp-oldjob').value = msg.manifest.oldJob || '';
      $('inp-cpus').value = String(msg.manifest.cpus ?? 4);
      $('sel-mpmode').value = msg.manifest.mpMode || 'default';
      $('inp-gpus').value = String(msg.manifest.gpus ?? 0);
      $('inp-memory').value = msg.manifest.memory || '90%';
      $('sel-double').value = msg.manifest.doublePrecision || 'off';
      $('sel-outprec').value = msg.manifest.outputPrecision || 'single';
      $('inp-scratch').value = msg.manifest.scratch || '';
      $('inp-extra').value = msg.manifest.extraArgs || '';
      $('chk-interactive').checked = Boolean(msg.manifest.interactive);
      $('chk-askdelete').checked = Boolean(msg.manifest.askDelete);
      $('cli-preview').textContent = msg.cliPreview || '';

      const j = msg.manifest.job || '<job>';
      $('default-outputs').innerHTML = [j + '.odb (Auto-Open 3D)', j + '.sta (Live Progress)', j + '.msg (Diagnostics)', j + '.dat (Print/Errors)']
        .map((label) => '<span class="chip">' + esc(label) + '</span>')
        .join('');

      const issuesHost = $('issues');
      const issues = msg.issues || [];
      issuesHost.innerHTML = issues.map((it) =>
        '<div class="issue ' + (it.severity === 'error' ? 'error' : 'warning') + '">' + esc(it.message) + '</div>'
      ).join('');
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
