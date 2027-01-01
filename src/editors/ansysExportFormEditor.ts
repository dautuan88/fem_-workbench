import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  AnsysExportManifest,
  formatAnsysCliPreview,
  parseAnsysExport,
  serializeAnsysExport,
  validateAnsysExport,
} from '../parsers/ansysExportParser.js';
import { isAutoAnsysSetting, resolveAnsysExecutable } from '../solvers/solverRuntimeAdapter.js';

interface AnsysExportWebviewMessage {
  type: 'ready' | 'updateManifest' | 'runJob' | 'openRawText' | 'browseInput';
  manifest?: AnsysExportManifest;
}

export class AnsysExportFormEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'femWorkbench.ansysExportForm';

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      AnsysExportFormEditorProvider.viewType,
      new AnsysExportFormEditorProvider(context),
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
      const manifest = parseAnsysExport(document.getText());
      const issues = validateAnsysExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);

      if (manifest.input.trim()) {
        const fullInp = path.isAbsolute(manifest.input.trim())
          ? manifest.input.trim()
          : path.join(baseDir, manifest.input.trim());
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

      const configuredBin = vscode.workspace
        .getConfiguration('femWorkbench')
        .get<string>('ansys.runner', '')
        .trim();
      let ansysBin: string;
      if (isAutoAnsysSetting(configuredBin)) {
        if (cachedAutoBin === undefined) {
          cachedAutoBin = await resolveAnsysExecutable('');
        }
        ansysBin = cachedAutoBin || 'ansys';
      } else {
        ansysBin = configuredBin;
      }
      const cliPreview = formatAnsysCliPreview(ansysBin, manifest);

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
      if (e.affectsConfiguration('femWorkbench.ansys.runner')) {
        cachedAutoBin = undefined;
        void pushState();
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: AnsysExportWebviewMessage) => {
      if (msg.type === 'ready') {
        await pushState();
      } else if (msg.type === 'updateManifest' && msg.manifest) {
        const nextManifest = msg.manifest;
        const run = editChain.then(async () => {
          const curText = document.getText();
          const nextText = serializeAnsysExport(nextManifest);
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
          void vscode.window.showErrorMessage(`Failed to update .export_ansys file: ${message}`);
        });
        await editChain;
      } else if (msg.type === 'runJob') {
        await editChain;
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.runAnsysJob', document.uri);
      } else if (msg.type === 'openRawText') {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      } else if (msg.type === 'browseInput') {
        const baseDir = path.dirname(document.uri.fsPath);
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          defaultUri: vscode.Uri.file(baseDir),
          filters: { 'ANSYS Input Deck': ['dat', 'cdb', 'mac', 'inp'] },
        });
        if (!picked || picked.length === 0) return;
        const rel = path.relative(baseDir, picked[0].fsPath) || picked[0].fsPath;
        await webviewPanel.webview.postMessage({ type: 'browseResult', value: rel });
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
    <div><strong id="doc-title">ANSYS MAPDL Job Studio</strong> <span style="opacity:0.7;">(.export_ansys — Batch CLI)</span></div>
    <div class="row">
      <button class="btn primary" id="btn-run">▶ Run ANSYS Job</button>
      <button class="btn" id="btn-raw">Open Raw Text</button>
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <h3>Job & Files</h3>
      <div class="field">
        <label for="inp-job">Job Name (-j)</label>
        <input id="inp-job" type="text" placeholder="ansys_beam" />
      </div>
      <div class="field">
        <label for="inp-input">Input Deck (-i: .dat / .cdb / .mac)</label>
        <div class="row">
          <input id="inp-input" type="text" placeholder="ansys_beam.cdb" />
          <button class="btn" id="btn-browse">Browse</button>
        </div>
      </div>
      <div class="field">
        <label for="inp-output">Output Log (-o)</label>
        <input id="inp-output" type="text" placeholder="ansys_beam.out" />
      </div>
      <div class="field">
        <label for="inp-license">License Product (-p, optional)</label>
        <input id="inp-license" type="text" placeholder="e.g. ansys, mech_2, aa_r" />
      </div>
    </div>
    <div class="card">
      <h3>Parallelism & Memory</h3>
      <div class="row">
        <div class="field" style="flex:1;">
          <label for="inp-np">CPUs (-np)</label>
          <input id="inp-np" type="number" min="1" step="1" value="4" />
        </div>
        <div class="field" style="flex:1;">
          <label for="sel-mode">Parallel Mode</label>
          <select id="sel-mode">
            <option value="dmp">DMP (-dis, Distributed)</option>
            <option value="smp">SMP (-smp, Shared)</option>
          </select>
        </div>
      </div>
      <div class="row">
        <div class="field" style="flex:1;">
          <label for="inp-mem">Workspace (-m, MB)</label>
          <input id="inp-mem" type="text" placeholder="e.g. 4096" />
        </div>
        <div class="field" style="flex:1;">
          <label for="inp-db">Database (-db, MB)</label>
          <input id="inp-db" type="text" placeholder="e.g. 1024" />
        </div>
      </div>
      <div class="field">
        <label for="inp-gpus">NVIDIA GPUs (-acc nvidia -na)</label>
        <input id="inp-gpus" type="number" min="0" step="1" value="0" />
      </div>
      <div class="field">
        <label for="inp-extra">Extra MAPDL Flags</label>
        <input id="inp-extra" type="text" placeholder="e.g. -s noread" />
      </div>
    </div>
  </div>
  <div class="preview">
    <div style="opacity:0.65;margin-bottom:4px;">LIVE ANSYS MAPDL CLI COMMAND PREVIEW</div>
    <div id="cli-preview">ansys -b ...</div>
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
        job: $('inp-job').value.trim(),
        input: $('inp-input').value.trim(),
        output: $('inp-output').value.trim(),
        np: Math.max(1, parseInt($('inp-np').value, 10) || 1),
        mode: $('sel-mode').value,
        memory: $('inp-mem').value.trim(),
        dbMemory: $('inp-db').value.trim(),
        license: $('inp-license').value.trim(),
        gpus: Math.max(0, parseInt($('inp-gpus').value, 10) || 0),
        extraArgs: $('inp-extra').value.trim(),
        unknownFields: currentManifest && currentManifest.unknownFields ? currentManifest.unknownFields : undefined,
      };
    }

    function pushEdit() {
      currentManifest = readForm();
      vscode.postMessage({ type: 'updateManifest', manifest: currentManifest });
    }

    for (const id of ['inp-job','inp-input','inp-output','inp-license','inp-np','sel-mode','inp-mem','inp-db','inp-gpus','inp-extra']) {
      $(id).addEventListener('change', pushEdit);
    }
    $('btn-run').onclick = () => vscode.postMessage({ type: 'runJob' });
    $('btn-raw').onclick = () => vscode.postMessage({ type: 'openRawText' });
    $('btn-browse').onclick = () => vscode.postMessage({ type: 'browseInput' });

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'browseResult') {
        $('inp-input').value = msg.value;
        pushEdit();
        return;
      }
      if (msg.type !== 'sync') return;
      currentManifest = msg.manifest;
      $('doc-title').textContent = 'ANSYS MAPDL Job Studio — ' + msg.fileName;
      $('inp-job').value = msg.manifest.job || '';
      $('inp-input').value = msg.manifest.input || '';
      $('inp-output').value = msg.manifest.output || '';
      $('inp-license').value = msg.manifest.license || '';
      $('inp-np').value = String(msg.manifest.np ?? 4);
      $('sel-mode').value = msg.manifest.mode || 'dmp';
      $('inp-mem').value = msg.manifest.memory || '';
      $('inp-db').value = msg.manifest.dbMemory || '';
      $('inp-gpus').value = String(msg.manifest.gpus ?? 0);
      $('inp-extra').value = msg.manifest.extraArgs || '';
      $('cli-preview').textContent = msg.cliPreview || '';
      const j = msg.manifest.job || '<job>';
      const out = msg.manifest.output || (j + '.out');
      $('default-outputs').innerHTML = [j + '.mntr (Live Substeps)', out + ' (Diagnostics)', j + '.rst (MAPDL Results)', '*.vtu / *.cdb (Auto-Open 3D)']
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
