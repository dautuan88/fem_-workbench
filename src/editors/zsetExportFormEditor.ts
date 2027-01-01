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
import {
  createDocumentEditQueue,
  createExportFormNonce,
  EXPORT_FORM_SHARED_CSS,
  fileExistsOnDisk,
} from './exportFormBase.js';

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

    let cachedAutoBin: string | null | undefined = undefined;

    const pushState = async () => {
      const manifest = parseZsetExport(document.getText());
      const issues = validateZsetExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);
      const stem = manifest.problem.trim().replace(/\.inp$/i, '');

      if (stem && !(await fileExistsOnDisk(path.join(baseDir, `${stem}.inp`)))) {
        issues.push({
          severity: 'warning',
          field: 'problem',
          message: `Z-set input file not found on disk: ${stem}.inp`,
        });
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

    const editQueue = createDocumentEditQueue(document, pushState);

    const docSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString() && !editQueue.isApplying()) {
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
        try {
          await editQueue.enqueueReplace(serializeZsetExport(msg.manifest));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to update .export_zset file: ${message}`);
        }
      } else if (msg.type === 'runJob') {
        await editQueue.flush();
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
    const nonce = createExportFormNonce();
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>${EXPORT_FORM_SHARED_CSS}</style>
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
