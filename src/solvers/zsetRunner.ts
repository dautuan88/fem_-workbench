import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import {
  buildZsetCliArgs,
  createDefaultZsetExport,
  parseZsetExport,
  parseZsetMsgDiagnostics,
  parseZsetMsgProgress,
  serializeZsetExport,
  validateZsetExport,
  ZsetDiagnosticEntry,
  ZsetMsgSummary,
} from '../parsers/zsetExportParser.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import {
  expandCommandTemplate,
  isCustomCommandTemplate,
  resolveZsetExecutable,
} from './solverRuntimeAdapter.js';

const MAX_FULL_LOG_READ_BYTES = 8 * 1024 * 1024;
const TAIL_LOG_READ_BYTES = 4 * 1024 * 1024;

interface ZsetMonitorPayload {
  type: 'update';
  problem: string;
  status: 'running' | 'completed' | 'failed';
  increments: ZsetMsgSummary['increments'];
  lastLine: string;
  diagnostics: ZsetDiagnosticEntry[];
  exitCode?: number;
}

interface ZsetMonitorHandle {
  panel: vscode.WebviewPanel;
  cwd: string;
  onStop: () => Promise<void>;
  lastPayload?: ZsetMonitorPayload;
}

async function readBoundedText(filePath: string, size: number): Promise<string> {
  if (size <= MAX_FULL_LOG_READ_BYTES) {
    return fs.readFile(filePath, 'utf8');
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const readLen = Math.min(size, TAIL_LOG_READ_BYTES);
    const buf = Buffer.allocUnsafe(readLen);
    const { bytesRead } = await fh.read(buf, 0, readLen, size - readLen);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const nl = text.indexOf('\n');
    return nl >= 0 ? text.slice(nl + 1) : text;
  } finally {
    await fh.close();
  }
}

export class ZsetRunner implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('fem-workbench-zset');
  private readonly monitorPanels = new Map<string, ZsetMonitorHandle>();
  private onboarding?: EnvironmentOnboardingManager;

  constructor(private readonly viewerProvider: FemViewerProvider) {}

  public setOnboarding(onboarding: EnvironmentOnboardingManager): void {
    this.onboarding = onboarding;
  }

  public dispose(): void {
    this.diagnostics.dispose();
    for (const h of this.monitorPanels.values()) h.panel.dispose();
    this.monitorPanels.clear();
  }

  public async createExportFromInp(inpUri: vscode.Uri): Promise<vscode.Uri> {
    const dir = path.dirname(inpUri.fsPath);
    const stem = path.basename(inpUri.fsPath, path.extname(inpUri.fsPath));
    const exportPath = path.join(dir, `${stem}.export_zset`);

    let exists = false;
    try {
      await fs.access(exportPath);
      exists = true;
    } catch {
      exists = false;
    }

    if (!exists) {
      const manifest = createDefaultZsetExport(stem);
      await fs.writeFile(exportPath, serializeZsetExport(manifest), 'utf8');
    }
    const targetUri = vscode.Uri.file(exportPath);
    await vscode.commands.executeCommand('vscode.openWith', targetUri, 'femWorkbench.zsetExportForm');
    return targetUri;
  }

  public async runJob(exportUri: vscode.Uri): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    if (cfg.get<string>('operatingMode', 'auto') === 'visualizer-only') {
      void vscode.window.showWarningMessage(
        'Z-set job execution is disabled while femWorkbench.operatingMode is set to "visualizer-only". Switch to Auto Mode in the FEM Status Bar to run solvers.'
      );
      return;
    }

    const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === exportUri.toString());
    if (openDoc?.isDirty) {
      await openDoc.save();
    }

    let rawText = '';
    try {
      rawText = await fs.readFile(exportUri.fsPath, 'utf8');
    } catch (err: unknown) {
      void vscode.window.showErrorMessage(`Cannot read Z-set job file: ${String(err)}`);
      return;
    }

    const manifest = parseZsetExport(rawText);
    const issues = validateZsetExport(manifest);
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      void vscode.window.showErrorMessage(`Z-set job validation failed: ${errors.map((e) => e.message).join(' ')}`);
      return;
    }

    const cwd = path.dirname(exportUri.fsPath);
    const configuredBin = cfg.get<string>('zset.runner', 'Zrun').trim() || 'Zrun';
    const problem = manifest.problem.trim().replace(/\.inp$/i, '');

    let executable = configuredBin;
    let args: string[] = [];
    let shellCommandLine: string | undefined;

    if (isCustomCommandTemplate(configuredBin)) {
      shellCommandLine = expandCommandTemplate(configuredBin, {
        file: `${problem}.inp`,
        stem: problem,
        dir: cwd,
        ranks: manifest.cpus,
      });
      executable = '';
    } else {
      const resolvedBin = await resolveZsetExecutable(configuredBin);
      if (!resolvedBin) {
        const choice = await vscode.window.showWarningMessage(
          `Z-set executable '${configuredBin}' was not found on PATH or $Z7PATH. Configure 'femWorkbench.zset.runner' to point to your Zrun binary.`,
          'Configure Z-set Runner',
          'Run Anyway',
          'Cancel'
        );
        if (choice === 'Configure Z-set Runner') {
          if (this.onboarding) {
            await this.onboarding.configureSolverRunnerInteractive('zset');
          } else {
            await vscode.commands.executeCommand('workbench.action.openSettings', 'femWorkbench.zset.runner');
          }
          return;
        }
        if (choice !== 'Run Anyway') return;
      } else {
        executable = resolvedBin;
      }
      args = buildZsetCliArgs(manifest);
    }

    const msgPath = path.join(cwd, `${problem}.msg`);
    const utPath = path.join(cwd, `${problem}.ut`);

    const monitorHandle = this.openOrRevealMonitor(exportUri, problem, cwd, async () => {});
    const monitorPanel = monitorHandle.panel;
    let monitorWatcher: { close(): void } | null = null;
    let monitorPollTimer: ReturnType<typeof setInterval> | null = null;
    let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let disposeSub: vscode.Disposable | null = null;
    let refreshInFlight = false;
    let lastMsgSummary: ZsetMsgSummary | null = null;
    let lastMsgStatKey = '';
    let cachedDiags: ZsetDiagnosticEntry[] = [];

    const refreshMonitor = async (finalExitCode?: number): Promise<ZsetMsgSummary | null> => {
      const force = finalExitCode !== undefined;
      if (refreshInFlight && !force) return lastMsgSummary;
      refreshInFlight = true;
      try {
        try {
          const st = await fs.stat(msgPath);
          const key = `${st.size}:${st.mtimeMs}`;
          if (force || lastMsgStatKey !== key) {
            lastMsgStatKey = key;
            const txt = await readBoundedText(msgPath, st.size);
            lastMsgSummary = parseZsetMsgProgress(txt);
            cachedDiags = parseZsetMsgDiagnostics(txt);
          }
        } catch {
          lastMsgSummary = null;
          cachedDiags = [];
          lastMsgStatKey = '';
        }

        const computedStatus: 'running' | 'completed' | 'failed' =
          finalExitCode !== undefined
            ? finalExitCode === 0 && lastMsgSummary?.status !== 'failed'
              ? 'completed'
              : 'failed'
            : (lastMsgSummary?.status ?? 'running');
        const payload: ZsetMonitorPayload = {
          type: 'update',
          problem,
          status: computedStatus,
          increments: lastMsgSummary?.increments ?? [],
          lastLine: lastMsgSummary?.lastLine ?? '',
          diagnostics: cachedDiags.slice(0, 60),
          exitCode: finalExitCode,
        };
        monitorHandle.lastPayload = payload;
        try {
          await monitorPanel.webview.postMessage(payload);
        } catch {
          // Panel may have been closed
        }
        this.publishDiagnostics(problem, msgPath, cachedDiags);
        return lastMsgSummary;
      } finally {
        refreshInFlight = false;
      }
    };

    const cleanupMonitor = () => {
      monitorWatcher?.close();
      monitorWatcher = null;
      if (watchDebounceTimer) {
        clearTimeout(watchDebounceTimer);
        watchDebounceTimer = null;
      }
      if (monitorPollTimer) {
        clearInterval(monitorPollTimer);
        monitorPollTimer = null;
      }
      disposeSub?.dispose();
      disposeSub = null;
    };

    try {
      const fsSync = await import('node:fs');
      monitorWatcher = fsSync.watch(cwd, (_evt, fname) => {
        if (fname && fname === `${problem}.msg`) {
          if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
          watchDebounceTimer = setTimeout(() => {
            watchDebounceTimer = null;
            void refreshMonitor();
          }, 300);
        }
      });
    } catch {
      // Polling fallback below covers remote filesystems
    }
    monitorPollTimer = setInterval(() => {
      void refreshMonitor();
    }, 2000);
    disposeSub = monitorPanel.onDidDispose(() => cleanupMonitor());

    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', task: 'runZsetJob', file: path.basename(exportUri.fsPath) },
      targetUri: exportUri,
      name: `Z-set: ${problem}`,
      cwd,
      executable,
      args,
      shellCommandLine,
      onCleanup: cleanupMonitor,
      onTaskReady: (requestStop) => {
        monitorHandle.onStop = requestStop;
      },
      onDidEndProcess: async (exitCode) => {
        cleanupMonitor();
        const summary = await refreshMonitor(exitCode);
        const completedOk = exitCode === 0 || (exitCode === undefined && summary?.status === 'completed');
        if (!completedOk) {
          void vscode.window.showErrorMessage(
            `Z-set job '${problem}' exited with code ${exitCode ?? 'unknown'}. Inspect ${problem}.msg.`
          );
          return;
        }

        const autoOpen = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('autoOpenResults', true);
        if (autoOpen) {
          try {
            await fs.access(utPath);
            await this.viewerProvider.openProgrammaticPanel(vscode.Uri.file(utPath));
            void vscode.window.showInformationMessage(
              `Z-set job '${problem}' completed — opened '${problem}.ut' in FEM 3D Viewer.`
            );
            return;
          } catch {
            // .ut absent (e.g. mesh-only run)
          }
        }
        void vscode.window.showInformationMessage(`Z-set job '${problem}' finished.`);
      },
    });
  }

  private publishDiagnostics(problem: string, msgPath: string, entries: ZsetDiagnosticEntry[]): void {
    const uri = vscode.Uri.file(msgPath);
    if (entries.length === 0) {
      this.diagnostics.delete(uri);
      return;
    }
    const list = entries.map((e) => {
      const lineIdx = Math.max(0, e.line - 1);
      const diag = new vscode.Diagnostic(
        new vscode.Range(lineIdx, 0, lineIdx, 200),
        e.message,
        e.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
      );
      diag.source = `Z-set (${problem})`;
      return diag;
    });
    this.diagnostics.set(uri, list);
  }

  private openOrRevealMonitor(
    exportUri: vscode.Uri,
    problem: string,
    cwd: string,
    onStop: () => Promise<void>
  ): ZsetMonitorHandle {
    const key = `${exportUri.toString()}::${problem}`;
    const existing = this.monitorPanels.get(key);
    if (existing) {
      existing.cwd = cwd;
      existing.onStop = onStop;
      existing.lastPayload = undefined;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      return existing;
    }

    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.zsetMonitor',
      `Z-set Monitor: ${problem}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true }
    );
    const handle: ZsetMonitorHandle = { panel, cwd, onStop };
    panel.webview.html = this.getMonitorHtml(panel.webview, problem);
    panel.webview.onDidReceiveMessage(async (msg: { type: string }) => {
      if (msg.type === 'ready') {
        if (handle.lastPayload) {
          try {
            await panel.webview.postMessage(handle.lastPayload);
          } catch {
            // Disposed
          }
        }
      } else if (msg.type === 'openMsg') {
        const target = path.join(handle.cwd, `${problem}.msg`);
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
          await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
        } catch {
          void vscode.window.showWarningMessage(`File '${problem}.msg' does not exist yet.`);
        }
      } else if (msg.type === 'stopJob') {
        await handle.onStop();
      }
    });
    panel.onDidDispose(() => this.monitorPanels.delete(key));
    this.monitorPanels.set(key, handle);
    return handle;
  }

  private getMonitorHtml(webview: vscode.Webview, problem: string): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    body { margin: 0; padding: 14px; font-family: var(--vscode-font-family, sans-serif); font-size: 12px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); }
    .hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .badge { padding: 3px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: #1e3a5f; color: #93c5fd; }
    .badge.ok { background: #14532d; color: #86efac; }
    .badge.err { background: #7f1d1d; color: #fca5a5; }
    .btn { background: var(--vscode-button-secondaryBackground, #334155); color: var(--vscode-button-secondaryForeground, #fff); border: none; border-radius: 4px; padding: 4px 9px; cursor: pointer; font-size: 11px; }
    .btn.danger { background: #991b1b; color: #fff; }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(90px, 1fr)); gap: 8px; margin-bottom: 12px; }
    .kpi { background: var(--vscode-sideBar-background, rgba(128,128,128,0.1)); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 8px; }
    .kpi-lbl { font-size: 10px; opacity: 0.7; text-transform: uppercase; }
    .kpi-val { font-size: 15px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); margin-top: 2px; }
    svg { width: 100%; height: 170px; background: rgba(15,23,42,0.45); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
    th, td { text-align: right; padding: 4px 6px; border-bottom: 1px solid var(--vscode-panel-border, #334155); }
    th { opacity: 0.75; }
    .diag-list { margin-top: 10px; display: flex; flex-direction: column; gap: 4px; }
    .diag { padding: 5px 8px; border-radius: 4px; font-size: 11px; }
    .diag.error { background: rgba(239,68,68,0.16); border-left: 3px solid #ef4444; }
    .diag.warning { background: rgba(245,158,11,0.16); border-left: 3px solid #f59e0b; }
  </style>
</head>
<body>
  <div class="hdr">
    <div><strong>Z-set Job Monitor — ${esc(problem)}</strong> <span id="status-badge" class="badge">Running</span></div>
    <div style="display:flex;gap:6px;">
      <button class="btn" id="btn-msg">Open .msg</button>
      <button class="btn danger" id="btn-stop">Stop Job</button>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-lbl">Increment</div><div class="kpi-val" id="kpi-inc">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Time</div><div class="kpi-val" id="kpi-time">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Iterations</div><div class="kpi-val" id="kpi-iter">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Residual</div><div class="kpi-val" id="kpi-res">—</div></div>
  </div>
  <svg id="res-svg" viewBox="0 0 600 170"></svg>
  <table>
    <thead><tr><th>Inc</th><th>Time</th><th>DT</th><th>Iter</th><th>Residual</th></tr></thead>
    <tbody id="msg-body"><tr><td colspan="5" style="text-align:center;opacity:0.65;">Waiting for ${esc(problem)}.msg increments...</td></tr></tbody>
  </table>
  <div id="diag-list" class="diag-list"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('btn-msg').onclick = () => vscode.postMessage({ type: 'openMsg' });
    document.getElementById('btn-stop').onclick = () => vscode.postMessage({ type: 'stopJob' });
    function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type !== 'update') return;
      const badge = document.getElementById('status-badge');
      badge.textContent = msg.status === 'completed' ? 'Completed OK' : msg.status === 'failed' ? 'Failed' : 'Running';
      badge.className = 'badge ' + (msg.status === 'completed' ? 'ok' : msg.status === 'failed' ? 'err' : '');
      const incs = msg.increments || [];
      if (incs.length > 0) {
        const last = incs[incs.length - 1];
        document.getElementById('kpi-inc').textContent = String(last.increment);
        document.getElementById('kpi-time').textContent = Number(last.time).toPrecision(4);
        document.getElementById('kpi-iter').textContent = String(last.iterations);
        document.getElementById('kpi-res').textContent = Number(last.residual).toExponential(2);
        const svg = document.getElementById('res-svg');
        const logs = incs.map((r) => Math.log10(Math.max(1e-16, Math.abs(r.residual || 1e-16))));
        const mn = Math.min(...logs);
        const mx = Math.max(...logs, mn + 0.5);
        const pts = incs.map((r, idx) => {
          const x = incs.length === 1 ? 300 : 30 + (idx / (incs.length - 1)) * 545;
          const y = 148 - ((logs[idx] - mn) / (mx - mn)) * 124;
          return x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' ');
        svg.innerHTML =
          '<text x="12" y="16" fill="#94a3b8" font-size="10">log10(Residual) vs Increment (' + incs.length + ' pts)</text>' +
          '<polyline fill="none" stroke="#38bdf8" stroke-width="2" points="' + pts + '" />';
        const tail = incs.slice(-12).reverse();
        document.getElementById('msg-body').innerHTML = tail.map((r) =>
          '<tr><td>' + r.increment + '</td><td>' + Number(r.time).toPrecision(4) + '</td><td>' +
          Number(r.dtime).toExponential(2) + '</td><td>' + r.iterations + '</td><td>' + Number(r.residual).toExponential(2) + '</td></tr>'
        ).join('');
      } else {
        document.getElementById('kpi-inc').textContent = '—';
        document.getElementById('kpi-time').textContent = '—';
        document.getElementById('kpi-iter').textContent = '—';
        document.getElementById('kpi-res').textContent = '—';
        document.getElementById('res-svg').innerHTML = '';
        document.getElementById('msg-body').innerHTML =
          '<tr><td colspan="5" style="text-align:center;opacity:0.65;">Waiting for increments...</td></tr>';
      }
      const diagHost = document.getElementById('diag-list');
      const diags = msg.diagnostics || [];
      diagHost.innerHTML = diags.map((d) =>
        '<div class="diag ' + (d.severity === 'error' ? 'error' : 'warning') + '"><strong>[line ' + d.line + ']</strong> ' + escHtml(d.message) + '</div>'
      ).join('');
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
