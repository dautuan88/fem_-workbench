import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import {
  AnsysDiagnosticEntry,
  AnsysMntrSummary,
  buildAnsysCliArgs,
  createDefaultAnsysExport,
  parseAnsysExport,
  parseAnsysMntrProgress,
  parseAnsysOutDiagnostics,
  serializeAnsysExport,
  validateAnsysExport,
} from '../parsers/ansysExportParser.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { pickNewestGeneratedFemFile, snapshotFemOutputDir } from './femScriptDetector.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import {
  createWebviewNonce,
  escapeHtml,
  JOB_MONITOR_SHARED_CSS,
  readBoundedLogText as readBoundedText,
} from './jobMonitorBase.js';
import {
  expandCommandTemplate,
  isCustomCommandTemplate,
  resolveAnsysExecutable,
} from './solverRuntimeAdapter.js';

interface AnsysMonitorPayload {
  type: 'update';
  jobName: string;
  status: 'running' | 'completed' | 'failed';
  substeps: AnsysMntrSummary['substeps'];
  lastLine: string;
  diagnostics: AnsysDiagnosticEntry[];
  exitCode?: number;
}

interface AnsysMonitorHandle {
  panel: vscode.WebviewPanel;
  cwd: string;
  outputFile: string;
  onStop: () => Promise<void>;
  lastPayload?: AnsysMonitorPayload;
}

export class AnsysRunner implements vscode.Disposable {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('fem-workbench-ansys');
  private readonly monitorPanels = new Map<string, AnsysMonitorHandle>();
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

  public async createExportFromInput(inputUri: vscode.Uri): Promise<vscode.Uri> {
    const dir = path.dirname(inputUri.fsPath);
    const fileName = path.basename(inputUri.fsPath);
    const stem = path.basename(inputUri.fsPath, path.extname(inputUri.fsPath));
    const exportPath = path.join(dir, `${stem}.export_ansys`);

    let exists = false;
    try {
      await fs.access(exportPath);
      exists = true;
    } catch {
      exists = false;
    }

    if (!exists) {
      const manifest = createDefaultAnsysExport(stem, fileName);
      await fs.writeFile(exportPath, serializeAnsysExport(manifest), 'utf8');
    }
    const targetUri = vscode.Uri.file(exportPath);
    await vscode.commands.executeCommand('vscode.openWith', targetUri, 'femWorkbench.ansysExportForm');
    return targetUri;
  }

  public async runJob(exportUri: vscode.Uri): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    if (cfg.get<string>('operatingMode', 'auto') === 'visualizer-only') {
      void vscode.window.showWarningMessage(
        'ANSYS job execution is disabled while femWorkbench.operatingMode is set to "visualizer-only". Switch to Auto Mode in the FEM Status Bar to run solvers.'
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
      void vscode.window.showErrorMessage(`Cannot read ANSYS job file: ${String(err)}`);
      return;
    }

    const manifest = parseAnsysExport(rawText);
    const issues = validateAnsysExport(manifest);
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      void vscode.window.showErrorMessage(`ANSYS job validation failed: ${errors.map((e) => e.message).join(' ')}`);
      return;
    }

    const cwd = path.dirname(exportUri.fsPath);
    const configuredBin = cfg.get<string>('ansys.runner', '').trim() || 'ansys';
    const jobName = manifest.job.trim() || path.basename(exportUri.fsPath, path.extname(exportUri.fsPath));
    const outputFile = manifest.output.trim() || `${jobName}.out`;

    let executable = configuredBin;
    let args: string[] = [];
    let shellCommandLine: string | undefined;

    if (isCustomCommandTemplate(configuredBin)) {
      shellCommandLine = expandCommandTemplate(configuredBin, {
        file: manifest.input.trim() || path.basename(exportUri.fsPath),
        stem: jobName,
        dir: cwd,
        ranks: manifest.np,
      });
      executable = '';
    } else {
      const resolvedBin = await resolveAnsysExecutable(configuredBin);
      if (!resolvedBin) {
        const osHint =
          process.platform === 'darwin'
            ? 'ANSYS MAPDL is native to Windows & Linux only — on macOS, connect via VS Code Remote - SSH or configure a custom template.'
            : `Configure 'femWorkbench.ansys.runner' to point to your MAPDL binary (e.g. ANSYS242.exe or /usr/ansys_inc/v242/ansys/bin/ansys242).`;
        const choice = await vscode.window.showWarningMessage(
          `ANSYS MAPDL executable '${configuredBin}' was not found on PATH or AWP_ROOTxxx. ${osHint}`,
          'Configure ANSYS Runner',
          'Run Anyway',
          'Cancel'
        );
        if (choice === 'Configure ANSYS Runner') {
          if (this.onboarding) {
            await this.onboarding.configureSolverRunnerInteractive('ansys');
          } else {
            await vscode.commands.executeCommand('workbench.action.openSettings', 'femWorkbench.ansys.runner');
          }
          return;
        }
        if (choice !== 'Run Anyway') return;
      } else {
        executable = resolvedBin;
      }
      args = buildAnsysCliArgs(manifest);
    }

    const mntrPath = path.join(cwd, `${jobName}.mntr`);
    const outPath = path.isAbsolute(outputFile) ? outputFile : path.join(cwd, outputFile);
    const abtPath = path.join(cwd, `${jobName}.abt`);
    const beforeSnap = await snapshotFemOutputDir(cwd);

    // Graceful ANSYS MAPDL stop: write `<job>.abt` with `nonlinear` so solver saves clean .rst before exit
    const requestGracefulAbort = async (): Promise<void> => {
      try {
        await fs.writeFile(abtPath, 'nonlinear\n', 'utf8');
        void vscode.window.showInformationMessage(`Created graceful abort signal '${jobName}.abt' for ANSYS MAPDL...`);
      } catch {
        // Fallback 4s task kill handled by femTaskRunner
      }
    };

    const monitorHandle = this.openOrRevealMonitor(exportUri, jobName, cwd, outputFile, requestGracefulAbort);
    const monitorPanel = monitorHandle.panel;
    let monitorWatcher: { close(): void } | null = null;
    let monitorPollTimer: ReturnType<typeof setInterval> | null = null;
    let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let disposeSub: vscode.Disposable | null = null;
    let refreshInFlight = false;
    let lastMntrSummary: AnsysMntrSummary | null = null;
    const lastStatKey = new Map<string, string>();
    let cachedDiags: AnsysDiagnosticEntry[] = [];

    const refreshMonitor = async (
      finalExitCode?: number,
      isFinal = false
    ): Promise<{ summary: AnsysMntrSummary | null; status: 'running' | 'completed' | 'failed' }> => {
      const force = isFinal || finalExitCode !== undefined;
      if (refreshInFlight && !force) return { summary: lastMntrSummary, status: lastMntrSummary?.status ?? 'running' };
      refreshInFlight = true;
      try {
        try {
          const st = await fs.stat(mntrPath);
          const key = `${st.size}:${st.mtimeMs}`;
          if (force || lastStatKey.get(mntrPath) !== key) {
            lastStatKey.set(mntrPath, key);
            const txt = await readBoundedText(mntrPath, st.size);
            lastMntrSummary = parseAnsysMntrProgress(txt);
          }
        } catch {
          lastMntrSummary = null;
        }

        try {
          const st = await fs.stat(outPath);
          const key = `${st.size}:${st.mtimeMs}`;
          if (force || lastStatKey.get(outPath) !== key) {
            lastStatKey.set(outPath, key);
            const txt = await readBoundedText(outPath, st.size);
            cachedDiags = parseAnsysOutDiagnostics(txt);
          }
        } catch {
          cachedDiags = [];
          lastStatKey.delete(outPath);
        }

        const computedStatus: 'running' | 'completed' | 'failed' = force
          ? (finalExitCode === 0 && lastMntrSummary?.status !== 'failed') ||
            (finalExitCode === undefined && lastMntrSummary?.status === 'completed')
            ? 'completed'
            : 'failed'
          : (lastMntrSummary?.status ?? 'running');

        const payload: AnsysMonitorPayload = {
          type: 'update',
          jobName,
          status: computedStatus,
          substeps: lastMntrSummary?.substeps ?? [],
          lastLine: lastMntrSummary?.lastLine ?? '',
          diagnostics: cachedDiags.slice(0, 60),
          exitCode: finalExitCode,
        };
        monitorHandle.lastPayload = payload;
        try {
          await monitorPanel.webview.postMessage(payload);
        } catch {
          // Disposed
        }
        this.publishDiagnostics(jobName, outPath, cachedDiags);
        return { summary: lastMntrSummary, status: computedStatus };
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
        if (fname && (fname === `${jobName}.mntr` || fname === outputFile)) {
          if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
          watchDebounceTimer = setTimeout(() => {
            watchDebounceTimer = null;
            void refreshMonitor();
          }, 300);
        }
      });
    } catch {
      // Polling fallback below
    }
    monitorPollTimer = setInterval(() => {
      void refreshMonitor();
    }, 2000);
    disposeSub = monitorPanel.onDidDispose(() => cleanupMonitor());

    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', task: 'runAnsysJob', file: path.basename(exportUri.fsPath) },
      targetUri: exportUri,
      name: `ANSYS: ${jobName}`,
      cwd,
      executable,
      args,
      shellCommandLine,
      onCleanup: cleanupMonitor,
      onTaskReady: (requestStop) => {
        monitorHandle.onStop = requestStop;
      },
      onRequestStop: async () => {
        await requestGracefulAbort();
      },
      onDidEndProcess: async (exitCode) => {
        cleanupMonitor();
        monitorHandle.onStop = async () => {};
        const { status } = await refreshMonitor(exitCode, true);
        const completedOk = status === 'completed';
        if (!completedOk) {
          void vscode.window.showErrorMessage(
            `ANSYS job '${jobName}' exited with code ${exitCode ?? 'unknown'}. Inspect ${outputFile} / ${jobName}.mntr.`
          );
          return;
        }

        const autoOpen = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('autoOpenResults', true);
        if (autoOpen) {
          const afterSnap = await snapshotFemOutputDir(cwd);
          const newest = pickNewestGeneratedFemFile(beforeSnap, afterSnap);
          if (newest) {
            await this.viewerProvider.openProgrammaticPanel(vscode.Uri.file(newest));
            void vscode.window.showInformationMessage(
              `ANSYS job '${jobName}' completed — opened '${path.basename(newest)}' in FEM 3D Viewer.`
            );
            return;
          }
        }
        void vscode.window.showInformationMessage(`ANSYS job '${jobName}' finished.`);
      },
    });
  }

  private publishDiagnostics(jobName: string, outPath: string, entries: AnsysDiagnosticEntry[]): void {
    const uri = vscode.Uri.file(outPath);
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
      diag.source = `ANSYS (${jobName})`;
      return diag;
    });
    this.diagnostics.set(uri, list);
  }

  private openOrRevealMonitor(
    exportUri: vscode.Uri,
    jobName: string,
    cwd: string,
    outputFile: string,
    onStop: () => Promise<void>
  ): AnsysMonitorHandle {
    const key = `${exportUri.toString()}::${jobName}`;
    const existing = this.monitorPanels.get(key);
    if (existing) {
      existing.cwd = cwd;
      existing.outputFile = outputFile;
      existing.onStop = onStop;
      const resetPayload: AnsysMonitorPayload = {
        type: 'update',
        jobName,
        status: 'running',
        substeps: [],
        lastLine: '',
        diagnostics: [],
      };
      existing.lastPayload = resetPayload;
      existing.panel.reveal(vscode.ViewColumn.Beside, true);
      void existing.panel.webview.postMessage(resetPayload);
      return existing;
    }

    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.ansysMonitor',
      `ANSYS Monitor: ${jobName}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true }
    );
    const handle: AnsysMonitorHandle = { panel, cwd, outputFile, onStop };
    panel.webview.html = this.getMonitorHtml(panel.webview, jobName);
    panel.webview.onDidReceiveMessage(async (msg: { type: string; which?: string }) => {
      if (msg.type === 'ready') {
        if (handle.lastPayload) {
          try {
            await panel.webview.postMessage(handle.lastPayload);
          } catch {
            // Disposed
          }
        }
      } else if (msg.type === 'openLog') {
        const target =
          msg.which === 'mntr'
            ? path.join(handle.cwd, `${jobName}.mntr`)
            : path.isAbsolute(handle.outputFile)
              ? handle.outputFile
              : path.join(handle.cwd, handle.outputFile);
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
          await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
        } catch {
          void vscode.window.showWarningMessage(`File '${path.basename(target)}' does not exist yet.`);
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
    const nonce = createWebviewNonce();
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>${JOB_MONITOR_SHARED_CSS}</style>
</head>
<body>
  <div class="hdr">
    <div><strong>ANSYS MAPDL Monitor — ${escapeHtml(jobName)}</strong> <span id="status-badge" class="badge">Running</span></div>
    <div style="display:flex;gap:6px;">
      <button class="btn" id="btn-mntr">Open .mntr</button>
      <button class="btn" id="btn-out">Open .out</button>
      <button class="btn danger" id="btn-stop">Stop (.abt)</button>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-lbl">Step / Substep</div><div class="kpi-val" id="kpi-step">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Time / Freq</div><div class="kpi-val" id="kpi-time">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Time Inc (DT)</div><div class="kpi-val" id="kpi-dt">—</div></div>
    <div class="kpi"><div class="kpi-lbl">Cum Iter</div><div class="kpi-val" id="kpi-iter">—</div></div>
  </div>
  <svg id="dt-svg" viewBox="0 0 600 170"></svg>
  <table>
    <thead><tr><th>LS</th><th>Sub</th><th>Att</th><th>Iter</th><th>Cum</th><th>Time</th><th>DT</th></tr></thead>
    <tbody id="mntr-body"><tr><td colspan="7" style="text-align:center;opacity:0.65;">Waiting for ${escapeHtml(jobName)}.mntr substeps...</td></tr></tbody>
  </table>
  <div id="diag-list" class="diag-list"></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('btn-mntr').onclick = () => vscode.postMessage({ type: 'openLog', which: 'mntr' });
    document.getElementById('btn-out').onclick = () => vscode.postMessage({ type: 'openLog', which: 'out' });
    document.getElementById('btn-stop').onclick = () => vscode.postMessage({ type: 'stopJob' });
    function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type !== 'update') return;
      const badge = document.getElementById('status-badge');
      badge.textContent = msg.status === 'completed' ? 'Completed OK' : msg.status === 'failed' ? 'Failed' : 'Running';
      badge.className = 'badge ' + (msg.status === 'completed' ? 'ok' : msg.status === 'failed' ? 'err' : '');
      const stopBtn = document.getElementById('btn-stop');
      if (stopBtn) stopBtn.disabled = msg.status !== 'running';
      const subs = msg.substeps || [];
      if (subs.length > 0) {
        const last = subs[subs.length - 1];
        document.getElementById('kpi-step').textContent = last.loadStep + ' / ' + last.substep;
        document.getElementById('kpi-time').textContent = Number(last.time).toPrecision(4);
        document.getElementById('kpi-dt').textContent = Number(last.dtime).toExponential(2);
        document.getElementById('kpi-iter').textContent = String(last.cumIter);
        const svg = document.getElementById('dt-svg');
        const logs = subs.map((r) => Math.log10(Math.max(1e-12, Math.abs(r.dtime || 1e-12))));
        const mn = Math.min(...logs);
        const mx = Math.max(...logs, mn + 0.5);
        const pts = subs.map((r, idx) => {
          const x = subs.length === 1 ? 300 : 30 + (idx / (subs.length - 1)) * 545;
          const y = 148 - ((logs[idx] - mn) / (mx - mn)) * 124;
          return x.toFixed(1) + ',' + y.toFixed(1);
        }).join(' ');
        svg.innerHTML =
          '<text x="12" y="16" fill="#94a3b8" font-size="10">log10(DT) vs Substep (' + subs.length + ' pts)</text>' +
          '<polyline fill="none" stroke="#38bdf8" stroke-width="2" points="' + pts + '" />';
        const tail = subs.slice(-12).reverse();
        document.getElementById('mntr-body').innerHTML = tail.map((r) =>
          '<tr><td>' + r.loadStep + '</td><td>' + r.substep + '</td><td>' + r.attempts + '</td><td>' + r.iter + '</td><td>' +
          r.cumIter + '</td><td>' + Number(r.time).toPrecision(4) + '</td><td>' + Number(r.dtime).toExponential(2) + '</td></tr>'
        ).join('');
      } else {
        document.getElementById('kpi-step').textContent = '—';
        document.getElementById('kpi-time').textContent = '—';
        document.getElementById('kpi-dt').textContent = '—';
        document.getElementById('kpi-iter').textContent = '—';
        document.getElementById('dt-svg').innerHTML = '';
        document.getElementById('mntr-body').innerHTML =
          '<tr><td colspan="7" style="text-align:center;opacity:0.65;">Waiting for substeps...</td></tr>';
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
