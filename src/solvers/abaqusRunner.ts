import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import {
  AbaqusDiagnosticEntry,
  AbaqusExportManifest,
  AbaqusJobType,
  AbaqusStaSummary,
  buildAbaqusCliArgs,
  buildAbaqusTerminateInvocation,
  createDefaultAbaqusExport,
  parseAbaqusExport,
  parseAbaqusMsgDatDiagnostics,
  parseAbaqusStaProgress,
  serializeAbaqusExport,
  validateAbaqusExport,
} from '../parsers/abaqusExportParser.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import {
  expandCommandTemplate,
  isCustomCommandTemplate,
  resolveAbaqusExecutable,
} from './solverRuntimeAdapter.js';

const execFileAsync = promisify(execFile);
const MAX_FULL_LOG_READ_BYTES = 8 * 1024 * 1024;
const TAIL_LOG_READ_BYTES = 4 * 1024 * 1024;

interface AbaqusMonitorPayload {
  type: 'update';
  jobName: string;
  status: 'running' | 'completed' | 'failed';
  increments: AbaqusStaSummary['increments'];
  lastLine: string;
  diagnostics: Array<AbaqusDiagnosticEntry & { source: string }>;
  exitCode?: number;
}

interface AbaqusMonitorHandle {
  panel: vscode.WebviewPanel;
  cwd: string;
  onStop: () => Promise<void>;
  lastPayload?: AbaqusMonitorPayload;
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

export class AbaqusRunner implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('fem-workbench-abaqus');
  private readonly monitorPanels = new Map<string, AbaqusMonitorHandle>();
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

  /**
   * Create a `.export_abaqus` job manifest from an `.inp` file and open it in the graphical Job Studio.
   */
  public async createExportFromInp(inpUri: vscode.Uri): Promise<vscode.Uri> {
    const dir = path.dirname(inpUri.fsPath);
    const inpName = path.basename(inpUri.fsPath);
    const stem = path.basename(inpUri.fsPath, path.extname(inpUri.fsPath));
    const exportPath = path.join(dir, `${stem}.export_abaqus`);

    let exists = false;
    try {
      await fs.access(exportPath);
      exists = true;
    } catch {
      exists = false;
    }

    if (!exists) {
      const manifest = createDefaultAbaqusExport(stem, inpName);
      await fs.writeFile(exportPath, serializeAbaqusExport(manifest), 'utf8');
    }

    const outUri = vscode.Uri.file(exportPath);
    await vscode.commands.executeCommand('vscode.openWith', outUri, 'femWorkbench.abaqusExportForm');
    return outUri;
  }

  /**
   * Execute an Abaqus job from a `.export_abaqus` manifest with live terminal output,
   * live `.sta`/`.msg`/`.dat` progress & diagnostics monitor, graceful `abaqus terminate`,
   * and automatic `.odb` side-by-side 3D Viewer opening on completion.
   */
  public async runJob(exportUri: vscode.Uri, overrideJobType?: AbaqusJobType): Promise<void> {
    const raw = await fs.readFile(exportUri.fsPath, 'utf8');
    const manifest = parseAbaqusExport(raw);
    const effectiveManifest: AbaqusExportManifest = overrideJobType
      ? { ...manifest, jobType: overrideJobType }
      : manifest;
    const issues = validateAbaqusExport(effectiveManifest);
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        `Abaqus .export_abaqus has ${errors.length} validation error(s): ${errors[0].message}`,
        'Run Anyway',
        'Cancel'
      );
      if (choice !== 'Run Anyway') return;
    }

    const cwd = path.dirname(exportUri.fsPath);
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const configuredBin = cfg.get<string>('abaqusPath', '').trim() || 'abaqus';

    let executable = configuredBin;
    let args: string[] = [];
    let shellCommandLine: string | undefined;

    if (isCustomCommandTemplate(configuredBin)) {
      const stem = effectiveManifest.job.trim() || path.basename(exportUri.fsPath, path.extname(exportUri.fsPath));
      shellCommandLine = expandCommandTemplate(configuredBin, {
        file: effectiveManifest.input.trim() || path.basename(exportUri.fsPath),
        stem,
        dir: cwd,
        ranks: effectiveManifest.cpus,
      });
      executable = '';
    } else {
      const resolvedBin = await resolveAbaqusExecutable(configuredBin);
      if (!resolvedBin) {
        const osHint =
          process.platform === 'darwin'
            ? 'SIMULIA Abaqus is native to Windows & Linux only — on macOS, connect to your Linux Abaqus server via VS Code Remote - SSH, or configure a custom wrapper in Settings.'
            : `Configure 'femWorkbench.abaqusPath' to point to your Abaqus executable (e.g. abaqus.bat or /opt/abaqus/Commands/abaqus).`;
        const choice = await vscode.window.showWarningMessage(
          `Abaqus executable '${configuredBin}' was not found on PATH. ${osHint}`,
          'Configure Abaqus Path',
          'Run Anyway',
          'Cancel'
        );
        if (choice === 'Configure Abaqus Path') {
          if (this.onboarding) {
            await this.onboarding.configureSolverRunnerInteractive('abaqus');
          } else {
            await vscode.commands.executeCommand('workbench.action.openSettings', 'femWorkbench.abaqusPath');
          }
          return;
        }
        if (choice !== 'Run Anyway') return;
      } else {
        executable = resolvedBin;
      }
      args = buildAbaqusCliArgs(effectiveManifest, overrideJobType);
    }

    const jobName = effectiveManifest.job.trim() || path.basename(exportUri.fsPath, path.extname(exportUri.fsPath));
    const lckPath = path.join(cwd, `${jobName}.lck`);
    try {
      await fs.access(lckPath);
      const lckChoice = await vscode.window.showWarningMessage(
        `Abaqus lock file '${jobName}.lck' already exists in this folder — Abaqus will abort unless it is removed (ensure no other job '${jobName}' is still running).`,
        'Delete .lck & Run',
        'Run Anyway',
        'Cancel'
      );
      if (lckChoice === 'Delete .lck & Run') {
        try {
          await fs.unlink(lckPath);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          void vscode.window.showErrorMessage(
            `Cannot delete lock file '${jobName}.lck' (another Abaqus process may still hold it): ${msg}`
          );
          return;
        }
      } else if (lckChoice !== 'Run Anyway') {
        return;
      }
    } catch {
      // No stale .lck file — normal path
    }
    const staPath = path.join(cwd, `${jobName}.sta`);
    const msgPath = path.join(cwd, `${jobName}.msg`);
    const datPath = path.join(cwd, `${jobName}.dat`);
    const odbPath = path.join(cwd, `${jobName}.odb`);

    const terminateGracefully = async (): Promise<void> => {
      const inv = buildAbaqusTerminateInvocation(executable, jobName);
      if (!inv) return;
      try {
        void vscode.window.showInformationMessage(`Sending graceful 'abaqus terminate job=${jobName}'...`);
        await execFileAsync(inv.file, inv.args, { cwd, timeout: 10000 });
      } catch {
        // Fallback handled by femTaskRunner 4s execution.terminate() timer
      }
    };

    const monitorHandle = this.openOrRevealMonitor(exportUri, jobName, cwd, terminateGracefully);
    const monitorPanel = monitorHandle.panel;
    let monitorWatcher: { close(): void } | null = null;
    let monitorPollTimer: ReturnType<typeof setInterval> | null = null;
    let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let disposeSub: vscode.Disposable | null = null;
    let refreshInFlight = false;
    let lastStaSummary: AbaqusStaSummary | null = null;
    const lastStatKey = new Map<string, string>();
    const cachedDiags = new Map<string, AbaqusDiagnosticEntry[]>();

    const refreshMonitor = async (finalExitCode?: number): Promise<AbaqusStaSummary | null> => {
      const force = finalExitCode !== undefined;
      if (refreshInFlight && !force) return lastStaSummary;
      refreshInFlight = true;
      try {
        try {
          const st = await fs.stat(staPath);
          const key = `${st.size}:${st.mtimeMs}`;
          if (force || lastStatKey.get(staPath) !== key) {
            lastStatKey.set(staPath, key);
            const staTxt = await readBoundedText(staPath, st.size);
            lastStaSummary = parseAbaqusStaProgress(staTxt);
          }
        } catch {
          lastStaSummary = null;
        }

        const diagEntries: Array<AbaqusDiagnosticEntry & { source: string }> = [];
        const perFileDiags: Array<{ filePath: string; entries: AbaqusDiagnosticEntry[] }> = [];
        for (const [srcLabel, p] of [
          [`${jobName}.msg`, msgPath],
          [`${jobName}.dat`, datPath],
        ] as const) {
          let parsed: AbaqusDiagnosticEntry[] = cachedDiags.get(p) ?? [];
          try {
            const st = await fs.stat(p);
            const key = `${st.size}:${st.mtimeMs}`;
            if (force || lastStatKey.get(p) !== key) {
              lastStatKey.set(p, key);
              const txt = await readBoundedText(p, st.size);
              parsed = parseAbaqusMsgDatDiagnostics(txt);
              cachedDiags.set(p, parsed);
            }
          } catch {
            parsed = [];
            cachedDiags.delete(p);
            lastStatKey.delete(p);
          }
          perFileDiags.push({ filePath: p, entries: parsed });
          for (const d of parsed) diagEntries.push({ ...d, source: srcLabel });
        }

        const payload: AbaqusMonitorPayload = {
          type: 'update',
          jobName,
          status:
            lastStaSummary?.status ??
            (finalExitCode === undefined ? 'running' : finalExitCode === 0 ? 'completed' : 'failed'),
          increments: lastStaSummary?.increments ?? [],
          lastLine: lastStaSummary?.lastLine ?? '',
          diagnostics: diagEntries.slice(0, 60),
          exitCode: finalExitCode,
        };
        monitorHandle.lastPayload = payload;
        try {
          await monitorPanel.webview.postMessage(payload);
        } catch {
          // Panel may have been closed by user
        }
        this.publishDiagnostics(jobName, perFileDiags);
        return lastStaSummary;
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
        if (fname && (fname === `${jobName}.sta` || fname === `${jobName}.msg` || fname === `${jobName}.dat`)) {
          if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
          watchDebounceTimer = setTimeout(() => {
            watchDebounceTimer = null;
            void refreshMonitor();
          }, 300);
        }
      });
    } catch {
      // Polling fallback below covers network/remote filesystems
    }
    monitorPollTimer = setInterval(() => {
      void refreshMonitor();
    }, 2000);
    disposeSub = monitorPanel.onDidDispose(() => cleanupMonitor());

    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', task: 'runAbaqus', file: path.basename(exportUri.fsPath) },
      targetUri: exportUri,
      name: `Abaqus: ${jobName}`,
      cwd,
      executable,
      args,
      shellCommandLine,
      onCleanup: cleanupMonitor,
      onTaskReady: (requestStop) => {
        monitorHandle.onStop = requestStop;
      },
      onRequestStop: async () => {
        await terminateGracefully();
      },
      onDidEndProcess: async (exitCode) => {
        cleanupMonitor();
        const staSummary = await refreshMonitor(exitCode);

        const completedOk =
          exitCode === 0 || (exitCode === undefined && staSummary?.status === 'completed');
        if (!completedOk) {
          void vscode.window.showErrorMessage(
            `Abaqus job '${jobName}' exited with code ${exitCode ?? 'unknown'}. Inspect ${jobName}.sta / ${jobName}.msg / ${jobName}.dat.`
          );
          return;
        }

        const autoOpen = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('autoOpenResults', true);
        if (autoOpen && effectiveManifest.jobType !== 'datacheck') {
          try {
            await fs.access(odbPath);
            await this.viewerProvider.openProgrammaticPanel(vscode.Uri.file(odbPath));
            void vscode.window.showInformationMessage(
              `Abaqus job '${jobName}' completed — opened '${jobName}.odb' in FEM 3D Viewer.`
            );
            return;
          } catch {
            // .odb not produced (e.g. datacheck or custom output)
          }
        }
        void vscode.window.showInformationMessage(`Abaqus job '${jobName}' finished.`);
      },
    });
  }

  private publishDiagnostics(
    jobName: string,
    perFileDiags: Array<{ filePath: string; entries: AbaqusDiagnosticEntry[] }>
  ): void {
    for (const { filePath, entries } of perFileDiags) {
      const uri = vscode.Uri.file(filePath);
      if (entries.length === 0) {
        this.diagnostics.delete(uri);
        continue;
      }
      const list = entries.map((e) => {
        const lineIdx = Math.max(0, e.line - 1);
        const diag = new vscode.Diagnostic(
          new vscode.Range(lineIdx, 0, lineIdx, 200),
          e.message,
          e.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning
        );
        diag.source = `Abaqus (${jobName})`;
        return diag;
      });
      this.diagnostics.set(uri, list);
    }
  }

  private openOrRevealMonitor(
    exportUri: vscode.Uri,
    jobName: string,
    cwd: string,
    onStop: () => Promise<void>
  ): AbaqusMonitorHandle {
    const key = `${exportUri.toString()}::${jobName}`;
    const existing = this.monitorPanels.get(key);
    if (existing) {
      existing.cwd = cwd;
      existing.onStop = onStop;
      existing.lastPayload = undefined;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      return existing;
    }

    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.abaqusMonitor',
      `Abaqus Monitor: ${jobName}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true }
    );
    const handle: AbaqusMonitorHandle = { panel, cwd, onStop };
    panel.webview.html = this.getMonitorHtml(panel.webview, jobName);
    panel.webview.onDidReceiveMessage(async (msg: { type: string; ext?: string }) => {
      if (msg.type === 'ready') {
        if (handle.lastPayload) {
          try {
            await panel.webview.postMessage(handle.lastPayload);
          } catch {
            // Panel disposed
          }
        }
      } else if (msg.type === 'openLog' && (msg.ext === '.sta' || msg.ext === '.msg' || msg.ext === '.dat')) {
        const target = path.join(handle.cwd, `${jobName}${msg.ext}`);
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
          await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
        } catch {
          void vscode.window.showWarningMessage(`File '${jobName}${msg.ext}' does not exist yet.`);
        }
      } else if (msg.type === 'stopJob') {
        await handle.onStop();
      }
    });
    panel.onDidDispose(() => this.monitorPanels.delete(key));
    this.monitorPanels.set(key, handle);
    return handle;
  }

  private getMonitorHtml(webview: vscode.Webview, jobName: string): string {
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
    <div><strong>Abaqus Job Monitor — ${esc(jobName)}</strong> <span id="status-badge" class="badge">Running</span></div>
    <div style="display:flex;gap:6px;">
      <button class="btn" id="btn-sta">Open .sta</button>
      <button class="btn" id="btn-msg">Open .msg</button>
      <button class="btn" id="btn-dat">Open .dat</button>
      <button class="btn danger" id="btn-stop">Stop (terminate)</button>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-lbl">Step / Inc</div><div class="kpi-val" id="kpi-step">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Total Time</div><div class="kpi-val" id="kpi-time">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Inc Size (DT)</div><div class="kpi-val" id="kpi-dt">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Attempts / Iter</div><div class="kpi-val" id="kpi-att">—</div></div>
  </div>
  <svg id="dt-svg" viewBox="0 0 600 170"></svg>
  <table>
    <thead><tr><th>Step</th><th>Inc</th><th>Att</th><th>Equil</th><th>Total Time</th><th>Step Time</th><th>DT</th></tr></thead>
    <tbody id="sta-body"><tr><td colspan="7" style="text-align:center;opacity:0.65;">Waiting for ${esc(jobName)}.sta increments...</td></tr></tbody>
  </table>
  <div id="diag-list" class="diag-list"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('btn-sta').onclick = () => vscode.postMessage({ type: 'openLog', ext: '.sta' });
    document.getElementById('btn-msg').onclick = () => vscode.postMessage({ type: 'openLog', ext: '.msg' });
    document.getElementById('btn-dat').onclick = () => vscode.postMessage({ type: 'openLog', ext: '.dat' });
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
        document.getElementById('kpi-step').textContent = last.step + ' / ' + last.increment;
        document.getElementById('kpi-time').textContent = Number(last.totalTime).toPrecision(4);
        document.getElementById('kpi-dt').textContent = Number(last.incTime).toExponential(2);
        document.getElementById('kpi-att').textContent = last.attempts + ' / ' + last.totalIter;

        const svg = document.getElementById('dt-svg');
        const logs = incs.map((r) => Math.log10(Math.max(1e-12, Math.abs(r.incTime || 1e-12))));
        const mn = Math.min(...logs);
        const mx = Math.max(...logs, mn + 0.5);
        const pts = incs.map((r, idx) => {
          const x = incs.length === 1 ? 300 : 30 + (idx / (incs.length - 1)) * 545;
          const y = 148 - ((logs[idx] - mn) / (mx - mn)) * 124;
          return x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' ');
        svg.innerHTML =
          '<text x="12" y="16" fill="#94a3b8" font-size="10">log10(DT) vs Increment (' + incs.length + ' pts)</text>' +
          '<polyline fill="none" stroke="#38bdf8" stroke-width="2" points="' + pts + '" />';

        const tail = incs.slice(-12).reverse();
        document.getElementById('sta-body').innerHTML = tail.map((r) =>
          '<tr><td>' + r.step + '</td><td>' + r.increment + '</td><td>' + r.attempts + '</td><td>' + r.equilIter + '</td><td>' +
          Number(r.totalTime).toPrecision(4) + '</td><td>' + Number(r.stepTime).toPrecision(4) + '</td><td>' + Number(r.incTime).toExponential(2) + '</td></tr>'
        ).join('');
      }
      const diagHost = document.getElementById('diag-list');
      const diags = msg.diagnostics || [];
      diagHost.innerHTML = diags.map((d) =>
        '<div class="diag ' + (d.severity === 'error' ? 'error' : 'warning') + '"><strong>[' + escHtml(d.source) + ':' + d.line + ']</strong> ' + escHtml(d.message) + '</div>'
      ).join('');
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
