import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  formatZsetCliPreview,
  parseZsetExport,
  serializeZsetExport,
  validateZsetExport,
  ZsetExportManifest,
} from '../parsers/zsetExportParser.js';
import { isAutoZsetSetting, resolveZsetExecutable } from '../solvers/solverRuntimeAdapter.js';

interface ZsetExportWebviewMessage {
  type: 'ready' | 'updateManifest' | 'runJob' | 'openRawText' | 'browseProblem';
  manifest?: ZsetExportManifest;
}

export class ZsetExportFormEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'femWorkbench.zsetExportForm';

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      ZsetExportFormEditorProvider.viewType,
      new ZsetExportFormEditorProvider(context),
      { webviewOptions: { retainContextWhenHidden: true } }
    );
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    };
    webviewPanel.webview.html = this.getHtml(webviewPanel.webview);

    let applyingEdit = false;
    let editChain: Promise<void> = Promise.resolve();
    let cachedAutoBin: string | null | undefined = undefined;

    const pushState = async () => {
      const manifest = parseZsetExport(document.getText());
      const issues = validateZsetExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);
      const stem = manifest.problem.trim().replace(/\.inp$/i, '');

      if (stem) {
        try {
          await fs.access(path.join(baseDir, `${stem}.inp`));
        } catch {
          issues.push({
            severity: 'warning',
            field: 'problem',
            message: `Z-set input file not found on disk: ${stem}.inp`,
          });
        }
      }

      const configuredBin = vscode.workspace
        .getConfiguration('femWorkbench')
        .get<string>('zset.runner', 'Zrun')
        .trim();
      let zrunBin: string;
      if (isAutoZsetSetting(configuredBin)) {
        if (cachedAutoBin === undefined) {
          cachedAutoBin = await resolveZsetExecutable('');
        }
        zrunBin = cachedAutoBin || 'Zrun';
      } else {
        zrunBin = configuredBin;
      }
      const cliPreview = formatZsetCliPreview(zrunBin, manifest);

      await webviewPanel.webview.postMessage({
        type: 'sync',
        fileName: path.basename(document.uri.fsPath),
        manifest,
        issues,
        cliPreview,
      });
    };

    const docSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString() && !applyingEdit) {
        void pushState();
      }
    });

    const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('femWorkbench.zset.runner')) {
        cachedAutoBin = undefined;
        void pushState();
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: ZsetExportWebviewMessage) => {
      if (msg.type === 'ready') {
        await pushState();
      } else if (msg.type === 'updateManifest' && msg.manifest) {
        const nextManifest = msg.manifest;
        const run = editChain.then(async () => {
          const curText = document.getText();
          const nextText = serializeZsetExport(nextManifest);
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
          void vscode.window.showErrorMessage(`Failed to update .export_zset file: ${message}`);
        });
        await editChain;
      } else if (msg.type === 'runJob') {
        await editChain;
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.runZsetJob', document.uri);
      } else if (msg.type === 'openRawText') {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      } else if (msg.type === 'browseProblem') {
        const baseDir = path.dirname(document.uri.fsPath);
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          defaultUri: vscode.Uri.file(baseDir),
          filters: { 'Z-set Input Deck': ['inp'] },
        });
        if (!picked || picked.length === 0) return;
        const stem = path.basename(picked[0].fsPath, path.extname(picked[0].fsPath));
        await webviewPanel.webview.postMessage({ type: 'browseResult', value: stem });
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
    .card h3 { margin: 0 0 10px 0; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.85; }
    .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 9px; }
    .field label { font-size: 11px; opacity: 0.8; }
    .row { display: flex; gap: 6px; align-items: center; }
    input[type="text"], input[type="number"], select {
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, #475569); border-radius: 4px; padding: 5px 7px; font-size: 12px; width: 100%; box-sizing: border-box;
    }
    .chk { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
    .preview { margin-top: 14px; background: rgba(15,23,42,0.55); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 10px; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; word-break: break-all; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .chip { background: rgba(56,189,248,0.14); border: 1px solid rgba(56,189,248,0.35); color: #7dd3fc; border-radius: 99px; padding: 2px 8px; font-size: 11px; font-family: var(--vscode-editor-font-family, monospace); }
    .issues { margin-top: 10px; display: flex; flex-direction: column; gap: 5px; }
    .issue { padding: 6px 9px; border-radius: 4px; font-size: 11px; }
    .issue.error { background: rgba(239,68,68,0.16); border-left: 3px solid #ef4444; }
    .issue.warning { background: rgba(245,158,11,0.16); border-left: 3px solid #f59e0b; }
  </style>
</head>
<body>
  <div class="topbar">
    <div><strong id="doc-title">Z-set Job Studio</strong> <span style="opacity:0.7;">(.export_zset — Zrun CLI)</span></div>
    <div class="row">
      <button class="btn primary" id="btn-run">▶ Run Z-set Job</button>
      <button class="btn" id="btn-raw">Open Raw Text</button>
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <h3>Problem & Input</h3>
      <div class="field">
        <label for="inp-problem">Problem Stem (&lt;stem&gt;.inp / &lt;stem&gt;.geof)</label>
        <div class="row">
          <input id="inp-problem" type="text" placeholder="zset_cube" />
          <button class="btn" id="btn-browse">Browse</button>
        </div>
      </div>
      <div class="field">
        <label for="sel-solver">Linear Solver (-S)</label>
        <select id="sel-solver">
          <option value="default">Default (from .inp)</option>
          <option value="mumps">mumps (Direct Sparse)</option>
          <option value="dd_fetidp">dd_fetidp (FETI-DP Domain Decomposition)</option>
          <option value="iterative">iterative (PCG / GMRES)</option>
        </select>
      </div>
      <div class="field">
        <label for="inp-extra">Extra Zrun Flags</label>
        <input id="inp-extra" type="text" placeholder="e.g. -d 2" />
      </div>
    </div>
    <div class="card">
      <h3>Compute & Execution</h3>
      <div class="field">
        <label for="inp-cpus">CPUs / Partitions (-p)</label>
        <input id="inp-cpus" type="number" min="1" step="1" value="4" />
      </div>
      <div class="field">
        <label for="inp-memory">Memory Limit (-m, MB, optional)</label>
        <input id="inp-memory" type="text" placeholder="e.g. 4096" />
      </div>
      <label class="chk"><input id="chk-restart" type="checkbox" /> Restart from previous calculation (-r)</label>
      <label class="chk"><input id="chk-verbose" type="checkbox" /> Verbose solver output (-v)</label>
    </div>
  </div>
  <div class="preview">
    <div style="opacity:0.65;margin-bottom:4px;">LIVE ZRUN CLI COMMAND PREVIEW</div>
    <div id="cli-preview">Zrun ...</div>
    <div class="chips" id="default-outputs"></div>
  </div>
  <div class="issues" id="issues"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    let currentManifest = null;

    function readForm() {
      return {
        problem: $('inp-problem').value.trim().replace(/\\.inp$/i, ''),
        cpus: Math.max(1, parseInt($('inp-cpus').value, 10) || 1),
        solver: $('sel-solver').value,
        memory: $('inp-memory').value.trim(),
        restart: $('chk-restart').checked,
        verbose: $('chk-verbose').checked,
        extraArgs: $('inp-extra').value.trim(),
        unknownFields: currentManifest && currentManifest.unknownFields ? currentManifest.unknownFields : undefined,
      };
    }

    function pushEdit() {
      currentManifest = readForm();
      vscode.postMessage({ type: 'updateManifest', manifest: currentManifest });
    }

    for (const id of ['inp-problem','sel-solver','inp-extra','inp-cpus','inp-memory','chk-restart','chk-verbose']) {
      $(id).addEventListener('change', pushEdit);
    }
    $('btn-run').onclick = () => vscode.postMessage({ type: 'runJob' });
    $('btn-raw').onclick = () => vscode.postMessage({ type: 'openRawText' });
    $('btn-browse').onclick = () => vscode.postMessage({ type: 'browseProblem' });

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'browseResult') {
        $('inp-problem').value = msg.value;
        pushEdit();
        return;
      }
      if (msg.type !== 'sync') return;
      currentManifest = msg.manifest;
      $('doc-title').textContent = 'Z-set Job Studio — ' + msg.fileName;
      $('inp-problem').value = msg.manifest.problem || '';
      $('sel-solver').value = msg.manifest.solver || 'default';
      $('inp-extra').value = msg.manifest.extraArgs || '';
      $('inp-cpus').value = String(msg.manifest.cpus ?? 4);
      $('inp-memory').value = msg.manifest.memory || '';
      $('chk-restart').checked = Boolean(msg.manifest.restart);
      $('chk-verbose').checked = Boolean(msg.manifest.verbose);
      $('cli-preview').textContent = msg.cliPreview || '';
      const p = msg.manifest.problem || '<problem>';
      $('default-outputs').innerHTML = [p + '.ut (Zero-Python 3D Auto-Open)', p + '.msg (Live Convergence)', p + '.node (Nodal Results)']
        .map((label) => '<span class="chip">' + esc(label) + '</span>')
        .join('');
      $('issues').innerHTML = (msg.issues || []).map((it) =>
        '<div class="issue ' + (it.severity === 'error' ? 'error' : 'warning') + '">' + esc(it.message) + '</div>'
      ).join('');
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
