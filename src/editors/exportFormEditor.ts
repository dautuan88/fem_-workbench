import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  CodeAsterExportManifest,
  parseCodeAsterExport,
  serializeCodeAsterExport,
  validateCodeAsterExport,
} from '../parsers/exportParser.js';

interface ExportWebviewMessage {
  type: 'ready' | 'updateManifest' | 'runStudy' | 'validateStudy' | 'openRawText' | 'browseFile';
  manifest?: CodeAsterExportManifest;
  rowIndex?: number;
  direction?: string;
}

export class ExportFormEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = 'femWorkbench.exportForm';

  constructor(private readonly context: vscode.ExtensionContext) {}

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new ExportFormEditorProvider(context);
    return vscode.window.registerCustomEditorProvider(ExportFormEditorProvider.viewType, provider, {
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

    const pushState = async () => {
      const manifest = parseCodeAsterExport(document.getText());
      const issues = validateCodeAsterExport(manifest);
      const baseDir = path.dirname(document.uri.fsPath);
      // Also check missing input ('D') files on disk
      for (const f of manifest.files) {
        if (f.direction.toUpperCase() === 'D' && f.path) {
          const full = path.resolve(baseDir, f.path);
          try {
            await fs.access(full);
          } catch {
            issues.push({
              severity: 'warning',
              message: `Input file not found on disk: ${f.path}`,
              line: f.line,
            });
          }
        }
      }
      await webviewPanel.webview.postMessage({
        type: 'sync',
        fileName: path.basename(document.uri.fsPath),
        manifest,
        issues,
      });
    };

    const docSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString() && !applyingEdit) {
        void pushState();
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: ExportWebviewMessage) => {
      if (msg.type === 'ready') {
        await pushState();
      } else if (msg.type === 'updateManifest' && msg.manifest) {
        const nextManifest = msg.manifest;
        const run = editChain.then(async () => {
          const curText = document.getText();
          const nextText = serializeCodeAsterExport(nextManifest);
          if (nextText === curText) return;
          applyingEdit = true;
          try {
            const edit = new vscode.WorkspaceEdit();
            const fullRange = new vscode.Range(
              document.positionAt(0),
              document.positionAt(curText.length)
            );
            edit.replace(document.uri, fullRange, nextText);
            await vscode.workspace.applyEdit(edit);
          } finally {
            applyingEdit = false;
          }
          await pushState();
        });
        editChain = run.catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(`Failed to update .export file: ${message}`);
        });
        await editChain;
      } else if (msg.type === 'runStudy') {
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.runCodeAster', document.uri);
      } else if (msg.type === 'validateStudy') {
        await document.save();
        await vscode.commands.executeCommand('femWorkbench.validateCodeAsterStudy', document.uri);
      } else if (msg.type === 'openRawText') {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      } else if (msg.type === 'browseFile' && typeof msg.rowIndex === 'number') {
        const isOutput = msg.direction?.toUpperCase() === 'R';
        const baseDir = path.dirname(document.uri.fsPath);
        const picked = isOutput
          ? await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(baseDir) })
          : await vscode.window.showOpenDialog({
              canSelectMany: false,
              defaultUri: vscode.Uri.file(baseDir),
            });
        const chosen = Array.isArray(picked) ? picked[0] : picked;
        if (!chosen) return;
        const rel = path.relative(baseDir, chosen.fsPath) || chosen.fsPath;
        await webviewPanel.webview.postMessage({
          type: 'browseResult',
          rowIndex: msg.rowIndex,
          path: rel,
        });
      }
    });

    webviewPanel.onDidDispose(() => {
      docSub.dispose();
      msgSub.dispose();
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      padding: 16px 20px;
      margin: 0;
      font-size: 13px;
    }
    .header {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 12px; margin-bottom: 16px;
    }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    button {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none; border-radius: 4px; padding: 6px 12px; cursor: pointer; font-size: 12px;
    }
    button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button:hover { opacity: 0.92; }
    .card {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px; padding: 14px; margin-bottom: 16px;
      background: var(--vscode-sideBar-background);
    }
    h3 { margin: 0 0 10px 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.85; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
    input, select {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
      border-radius: 4px; padding: 5px 7px; font-size: 12px;
    }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 6px; border-bottom: 1px solid var(--vscode-panel-border); }
    th { font-size: 11px; color: var(--vscode-descriptionForeground); }
    .path-cell { display: flex; gap: 4px; }
    .path-cell input { flex: 1; }
    .issues { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
    .issue { padding: 7px 10px; border-radius: 4px; font-size: 12px; }
    .issue.error { background: rgba(239, 68, 68, 0.16); border: 1px solid rgba(239, 68, 68, 0.5); }
    .issue.warning { background: rgba(245, 158, 11, 0.16); border: 1px solid rgba(245, 158, 11, 0.45); }
    .issue.ok { background: rgba(34, 197, 94, 0.14); border: 1px solid rgba(34, 197, 94, 0.4); }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <strong id="doc-title">Code_Aster Study (.export)</strong>
      <div style="font-size:11px;opacity:0.7;">Graphical Study Editor synced bi-directionally with .export file</div>
    </div>
    <div class="actions">
      <button id="btn-validate" class="secondary">Validate Study</button>
      <button id="btn-raw" class="secondary">Edit Raw Text</button>
      <button id="btn-run">Run Code_Aster Study</button>
    </div>
  </div>

  <div id="issues" class="issues"></div>

  <div class="card">
    <h3>Execution Parameters (P)</h3>
    <div class="grid">
      <label>MPI CPUs (mpi_nbcpu)
        <input id="p-mpi" type="number" min="1" />
      </label>
      <label>Memory MB (memjeveux)
        <input id="p-mem" type="number" min="64" step="64" />
      </label>
      <label>Time Limit min (tpsjob)
        <input id="p-tps" type="number" min="1" />
      </label>
      <label>Mode (mode)
        <select id="p-mode">
          <option value="interactif">interactif</option>
          <option value="batch">batch</option>
        </select>
      </label>
      <label>Version (version)
        <input id="p-ver" type="text" placeholder="stable" />
      </label>
      <label>Server (serveur)
        <input id="p-srv" type="text" placeholder="localhost" />
      </label>
    </div>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <h3 style="margin:0">Study Files & Logical Units (F)</h3>
      <button id="btn-add-file" class="secondary">+ Add File</button>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:110px">Type</th>
          <th>Path</th>
          <th style="width:90px">Direction</th>
          <th style="width:85px">Unit</th>
          <th style="width:65px"></th>
        </tr>
      </thead>
      <tbody id="files-body"></tbody>
    </table>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let state = { parameters: {}, files: [] };

    const pMpi = document.getElementById('p-mpi');
    const pMem = document.getElementById('p-mem');
    const pTps = document.getElementById('p-tps');
    const pMode = document.getElementById('p-mode');
    const pVer = document.getElementById('p-ver');
    const pSrv = document.getElementById('p-srv');
    const filesBody = document.getElementById('files-body');
    const issuesEl = document.getElementById('issues');

    const TYPES = ['comm', 'mmed', 'med', 'rmed', 'mess', 'resu', 'base', 'libr', 'nom'];

    function emitUpdate() {
      state.parameters.mpi_nbcpu = pMpi.value || '1';
      state.parameters.memjeveux = pMem.value || '512.0';
      state.parameters.tpsjob = pTps.value || '15';
      state.parameters.mode = pMode.value || 'interactif';
      if (pVer.value.trim()) state.parameters.version = pVer.value.trim();
      else delete state.parameters.version;
      if (pSrv.value.trim()) state.parameters.serveur = pSrv.value.trim();
      else delete state.parameters.serveur;
      vscode.postMessage({ type: 'updateManifest', manifest: state });
    }

    [pMpi, pMem, pTps, pMode, pVer, pSrv].forEach(el => el.addEventListener('change', emitUpdate));

    document.getElementById('btn-add-file').addEventListener('click', () => {
      state.files.push({ type: 'libr', path: 'data.dat', direction: 'D', unit: 30, line: 0 });
      renderFiles();
      emitUpdate();
    });
    document.getElementById('btn-run').addEventListener('click', () => vscode.postMessage({ type: 'runStudy' }));
    document.getElementById('btn-validate').addEventListener('click', () => vscode.postMessage({ type: 'validateStudy' }));
    document.getElementById('btn-raw').addEventListener('click', () => vscode.postMessage({ type: 'openRawText' }));

    function renderFiles() {
      filesBody.innerHTML = '';
      state.files.forEach((f, idx) => {
        const tr = document.createElement('tr');

        const tdType = document.createElement('td');
        const selType = document.createElement('select');
        const opts = TYPES.includes(f.type) ? TYPES : [f.type, ...TYPES];
        opts.forEach(t => {
          const o = document.createElement('option');
          o.value = t; o.textContent = t;
          selType.appendChild(o);
        });
        selType.value = f.type;
        selType.addEventListener('change', () => { f.type = selType.value; emitUpdate(); });
        tdType.appendChild(selType);

        const tdPath = document.createElement('td');
        const wrap = document.createElement('div');
        wrap.className = 'path-cell';
        const inpPath = document.createElement('input');
        inpPath.value = f.path;
        inpPath.addEventListener('change', () => { f.path = inpPath.value; emitUpdate(); });
        const btnBrowse = document.createElement('button');
        btnBrowse.className = 'secondary';
        btnBrowse.textContent = '...';
        btnBrowse.addEventListener('click', () => vscode.postMessage({ type: 'browseFile', rowIndex: idx, direction: f.direction }));
        wrap.appendChild(inpPath);
        wrap.appendChild(btnBrowse);
        tdPath.appendChild(wrap);

        const tdDir = document.createElement('td');
        const selDir = document.createElement('select');
        ['D', 'R', 'DR'].forEach(d => {
          const o = document.createElement('option');
          o.value = d; o.textContent = d;
          selDir.appendChild(o);
        });
        selDir.value = f.direction;
        selDir.addEventListener('change', () => { f.direction = selDir.value; emitUpdate(); });
        tdDir.appendChild(selDir);

        const tdUnit = document.createElement('td');
        const inpUnit = document.createElement('input');
        inpUnit.type = 'number'; inpUnit.min = '1';
        inpUnit.value = String(f.unit);
        inpUnit.addEventListener('change', () => { f.unit = parseInt(inpUnit.value, 10) || 1; emitUpdate(); });
        tdUnit.appendChild(inpUnit);

        const tdDel = document.createElement('td');
        const btnDel = document.createElement('button');
        btnDel.className = 'secondary';
        btnDel.textContent = 'Remove';
        btnDel.addEventListener('click', () => {
          state.files.splice(idx, 1);
          renderFiles();
          emitUpdate();
        });
        tdDel.appendChild(btnDel);

        tr.append(tdType, tdPath, tdDir, tdUnit, tdDel);
        filesBody.appendChild(tr);
      });
    }

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'sync') {
        document.getElementById('doc-title').textContent = msg.fileName;
        state = msg.manifest;
        pMpi.value = state.parameters.mpi_nbcpu || '1';
        pMem.value = state.parameters.memjeveux || '512.0';
        pTps.value = state.parameters.tpsjob || '15';
        pMode.value = state.parameters.mode || 'interactif';
        pVer.value = state.parameters.version || '';
        pSrv.value = state.parameters.serveur || '';
        renderFiles();

        issuesEl.innerHTML = '';
        if (!msg.issues || msg.issues.length === 0) {
          const ok = document.createElement('div');
          ok.className = 'issue ok';
          ok.textContent = 'Study export configuration valid — no logical unit conflicts or missing entries.';
          issuesEl.appendChild(ok);
        } else {
          msg.issues.forEach(iss => {
            const div = document.createElement('div');
            div.className = 'issue ' + iss.severity;
            div.textContent = (iss.line ? 'Line ' + iss.line + ': ' : '') + iss.message;
            issuesEl.appendChild(div);
          });
        }
      } else if (msg.type === 'browseResult') {
        const f = state.files[msg.rowIndex];
        if (f) {
          f.path = msg.path;
          renderFiles();
          emitUpdate();
        }
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
