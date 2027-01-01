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
import {
  createDocumentEditQueue,
  createExportFormNonce,
  EXPORT_FORM_SHARED_CSS,
  fileExistsOnDisk,
} from './exportFormBase.js';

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

    let cachedAutoBin: string | null | undefined = undefined;

    const pushState = async () => {
      const manifest = parseAnsysExport(document.getText());
      const issues = validateAnsysExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);

      if (manifest.input.trim()) {
        const fullInp = path.isAbsolute(manifest.input.trim())
          ? manifest.input.trim()
          : path.join(baseDir, manifest.input.trim());
        if (!(await fileExistsOnDisk(fullInp))) {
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

    const editQueue = createDocumentEditQueue(document, pushState);

    const docSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString() && !editQueue.isApplying()) {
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
        try {
          await editQueue.enqueueReplace(serializeAnsysExport(msg.manifest));
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to update .export_ansys file: ${message}`);
        }
      } else if (msg.type === 'runJob') {
        await editQueue.flush();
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
