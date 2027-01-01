import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import {
  CodeAsterConvergencePoint,
  parseCodeAsterExport,
  parseCodeAsterMessConvergence,
  parseCodeAsterMessDiagnostics,
  validateCodeAsterExport,
} from '../parsers/exportParser.js';
import type { PythonBridge } from '../backend/pythonBridge.js';
import { EnvironmentOnboardingManager } from './environmentOnboarding.js';
import { executeTrackedFemTask } from './femTaskRunner.js';
import { pickNewestGeneratedFemFile, snapshotFemOutputDir } from './femScriptDetector.js';
import {
  CodeAsterRunnerAvailability,
  resolveDefaultDockerPlatform,
} from './onboardingHelpers.js';
import {
  DEFAULT_CODE_ASTER_DOCKER_IMAGE,
  isCustomCommandTemplate,
  resolveCodeAsterExecution,
  ResolvedSolverCommand,
} from './solverRuntimeAdapter.js';

export class CodeAsterRunner {
  private readonly diagnosticCollection: vscode.DiagnosticCollection;

  constructor(
    context: vscode.ExtensionContext,
    private onboarding?: EnvironmentOnboardingManager,
    private pythonBridge?: PythonBridge
  ) {
    this.diagnosticCollection = vscode.languages.createDiagnosticCollection('femWorkbenchCodeAster');
    context.subscriptions.push(this.diagnosticCollection);
  }

  public setOnboarding(onboarding: EnvironmentOnboardingManager): void {
    this.onboarding = onboarding;
  }

  public async inspectRunnerAvailability(): Promise<CodeAsterRunnerAvailability> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const configured = cfg.get<string>('codeAster.runner', 'auto').trim();
    const singularityImage = cfg.get<string>('codeAster.singularityImage', '').trim();
    const dockerImage = cfg.get<string>('codeAster.dockerImage', DEFAULT_CODE_ASTER_DOCKER_IMAGE).trim() || DEFAULT_CODE_ASTER_DOCKER_IMAGE;
    const dockerPlatform = resolveDefaultDockerPlatform(
      process.platform,
      process.arch,
      cfg.get<string>('codeAster.dockerPlatform', '')
    );

    if (isCustomCommandTemplate(configured)) {
      return { available: true, cmd: configured, extraArgs: [], source: 'configured' };
    }

    const resolved = await resolveCodeAsterExecution({
      runner: configured,
      singularityImage,
      dockerImage,
      dockerPlatform,
      workDir: '.',
      targetFile: 'study.export',
      mode: 'export',
    });
    if (resolved) {
      if (resolved.runtimeKind === 'singularity') {
        return {
          available: true,
          cmd: resolved.executable,
          extraArgs: [],
          source: 'singularity',
          singularityImage,
        };
      }
      if (resolved.runtimeKind === 'docker' || resolved.runtimeKind === 'podman') {
        const matchedImg = /\(([^)]+)\)$/.exec(resolved.label)?.[1] ?? dockerImage;
        return {
          available: true,
          cmd: resolved.executable,
          extraArgs: [],
          source: resolved.runtimeKind,
          dockerImage: matchedImg,
          dockerPlatform,
        };
      }
      return {
        available: true,
        cmd: resolved.executable,
        extraArgs: resolved.args[0] === 'run' ? ['run'] : [],
        source: configured === 'auto' ? 'path' : 'configured',
      };
    }

    return { available: false, cmd: 'run_aster', extraArgs: [], source: 'missing' };
  }

  public async runStudy(exportUri: vscode.Uri): Promise<void> {
    const contentBytes = await vscode.workspace.fs.readFile(exportUri);
    const content = new TextDecoder('utf-8').decode(contentBytes);
    const manifest = parseCodeAsterExport(content);
    const issues = validateCodeAsterExport(manifest);
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length > 0) {
      const choice = await vscode.window.showWarningMessage(
        `Code_Aster .export has ${errors.length} validation error(s): ${errors[0].message}`,
        'Run Anyway',
        'Cancel'
      );
      if (choice !== 'Run Anyway') return;
    }

    const cwd = path.dirname(exportUri.fsPath);
    const operatingMode = vscode.workspace.getConfiguration('femWorkbench').get<string>('operatingMode', 'auto');
    if (this.pythonBridge && operatingMode !== 'visualizer-only') {
      for (const entry of manifest.files) {
        if (entry.direction.toUpperCase() !== 'D' || !/\.(med|msh)$/i.test(entry.path)) continue;
        const meshPath = path.resolve(cwd, entry.path);
        const geoCand = meshPath.replace(/\.(med|msh)$/i, '.geo');
        let hasMesh = false;
        try {
          await fs.access(meshPath);
          hasMesh = true;
        } catch {
          hasMesh = false;
        }
        if (hasMesh) continue;

        let hasSiblingGeo = false;
        try {
          await fs.access(geoCand);
          hasSiblingGeo = true;
        } catch {
          hasSiblingGeo = false;
        }
        if (!hasSiblingGeo) continue;

        try {
          await this.pythonBridge.runGmshPayload(geoCand, {
            meshDim: 3,
            exportPath: meshPath,
            mshVersion2: /\.msh$/i.test(meshPath),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const choice = await vscode.window.showWarningMessage(
            `Auto-meshing '${path.basename(geoCand)}' failed (${msg}). Continue running Code_Aster anyway?`,
            'Run Anyway',
            'Cancel'
          );
          if (choice !== 'Run Anyway') return;
        }
      }
    }

    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const fileName = path.basename(exportUri.fsPath);
    const runner = cfg.get<string>('codeAster.runner', 'auto').trim();
    const singularityImage = cfg.get<string>('codeAster.singularityImage', '').trim();
    const dockerImage = cfg.get<string>('codeAster.dockerImage', DEFAULT_CODE_ASTER_DOCKER_IMAGE).trim() || DEFAULT_CODE_ASTER_DOCKER_IMAGE;
    const dockerPlatform = resolveDefaultDockerPlatform(
      process.platform,
      process.arch,
      cfg.get<string>('codeAster.dockerPlatform', '')
    );
    const resolved = await resolveCodeAsterExecution({
      runner,
      singularityImage,
      dockerImage,
      dockerPlatform,
      workDir: cwd,
      targetFile: fileName,
      mode: 'export',
    });

    if (!resolved && this.onboarding) {
      await this.onboarding.promptMissingDependency('code_aster', fileName, {
        onRunAnyway: () => this.executeStudyTask(exportUri, null, manifest),
        onConfiguredRetry: () => this.runStudy(exportUri),
      });
      return;
    }

    await this.executeStudyTask(exportUri, resolved, manifest);
  }

  private async executeStudyTask(
    exportUri: vscode.Uri,
    resolved: ResolvedSolverCommand | null,
    manifest: ReturnType<typeof parseCodeAsterExport>
  ): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const cwd = path.dirname(exportUri.fsPath);
    const fileName = path.basename(exportUri.fsPath);

    const messEntry = manifest.files.find((f) => f.type.toLowerCase() === 'mess');
    const messPath = messEntry ? path.resolve(cwd, messEntry.path) : null;
    const beforeSnap = await snapshotFemOutputDir(cwd);
    let livePollTimer: ReturnType<typeof setInterval> | undefined;

    await executeTrackedFemTask({
      definition: { type: 'femWorkbench', solver: 'code_aster', exportFile: exportUri.fsPath },
      targetUri: exportUri,
      name: `Code_Aster: ${fileName}`,
      cwd,
      executable: resolved?.executable || 'run_aster',
      args: resolved ? resolved.args : [fileName],
      shellCommandLine: resolved?.shellCommandLine,
      onDidStart: () => {
        if (!messPath) return;
        const panel = this.getOrCreateConvergencePanel(messPath, fileName);
        void this.refreshConvergencePanel(panel, messPath);
        // Periodic 2s live poll supplements fs.watch (which can lag on Docker/network bind-mounts)
        livePollTimer = setInterval(() => {
          if (this.convergencePanels.get(messPath) !== panel) {
            if (livePollTimer) {
              clearInterval(livePollTimer);
              livePollTimer = undefined;
            }
            return;
          }
          void this.refreshConvergencePanel(panel, messPath);
        }, 2000);
      },
      onCleanup: () => {
        if (livePollTimer) {
          clearInterval(livePollTimer);
          livePollTimer = undefined;
        }
      },
      onStartError: (err) => {
        vscode.window.showErrorMessage(`Failed to start Code_Aster task: ${String(err)}`);
      },
      onDidEndProcess: async (exitCode) => {
        if (messPath) {
          await this.publishMessDiagnostics(messPath);
          await this.openMessConvergenceMonitor(vscode.Uri.file(messPath), fileName);
        }
        if (exitCode !== 0) {
          vscode.window.showErrorMessage(
            `Code_Aster study '${fileName}' exited with code ${exitCode ?? 'unknown'}. Check terminal & Problems panel.`
          );
          return;
        }
        vscode.window.showInformationMessage(`Code_Aster study '${fileName}' finished.`);
        const autoOpenNow = vscode.workspace
          .getConfiguration('femWorkbench')
          .get<boolean>('autoOpenResults', true);
        if (autoOpenNow) {
          let openedPath: string | null = null;
          const rmedEntry = manifest.files.find(
            (f) => ['rmed', 'med'].includes(f.type.toLowerCase()) && f.direction.toUpperCase().includes('R')
          );
          if (rmedEntry) {
            const candidate = path.resolve(cwd, rmedEntry.path);
            try {
              const st = await fs.stat(candidate);
              if (st.size > 0) openedPath = candidate;
            } catch {
              // Output not at declared path; fall back to snapshot scan
            }
          }
          if (!openedPath) {
            const afterSnap = await snapshotFemOutputDir(cwd);
            openedPath = pickNewestGeneratedFemFile(beforeSnap, afterSnap);
          }
          if (openedPath && path.extname(openedPath).toLowerCase() !== '.bp') {
            await vscode.commands.executeCommand(
              'vscode.openWith',
              vscode.Uri.file(openedPath),
              FemViewerProvider.viewType,
              vscode.ViewColumn.Beside
            );
          }
        }
      },
    });
  }

  private convergencePanels = new Map<string, vscode.WebviewPanel>();

  private getOrCreateConvergencePanel(messPath: string, label?: string): vscode.WebviewPanel {
    const existing = this.convergencePanels.get(messPath);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      return existing;
    }
    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.convergence',
      `Convergence: ${label ?? path.basename(messPath)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true }
    );
    this.convergencePanels.set(messPath, panel);

    const msgSub = panel.webview.onDidReceiveMessage(async (msg: { type?: string; line?: number }) => {
      if (msg.type === 'revealMessLine' && typeof msg.line === 'number') {
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(messPath));
          const ln = Math.max(0, Math.min(doc.lineCount - 1, msg.line - 1));
          const pos = new vscode.Position(ln, 0);
          const ed = await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
          ed.selection = new vscode.Selection(pos, pos);
          ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        } catch {
          // .mess unreadable
        }
      }
    });

    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(messPath)), path.basename(messPath))
    );
    let tailTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleRefresh = () => {
      if (tailTimer) clearTimeout(tailTimer);
      tailTimer = setTimeout(() => {
        tailTimer = undefined;
        void this.refreshConvergencePanel(panel, messPath);
      }, 500);
    };
    const chSub = watcher.onDidChange(scheduleRefresh);
    const crSub = watcher.onDidCreate(scheduleRefresh);

    panel.onDidDispose(() => {
      if (tailTimer) clearTimeout(tailTimer);
      chSub.dispose();
      crSub.dispose();
      watcher.dispose();
      msgSub.dispose();
      this.convergencePanels.delete(messPath);
    });
    return panel;
  }

  public async openMessConvergenceMonitor(uri: vscode.Uri, label?: string): Promise<void> {
    const panel = this.getOrCreateConvergencePanel(uri.fsPath, label);
    await this.refreshConvergencePanel(panel, uri.fsPath);
  }

  private async refreshConvergencePanel(panel: vscode.WebviewPanel, messPath: string): Promise<void> {
    if (this.convergencePanels.get(messPath) !== panel) return;
    let text = '';
    try {
      text = await fs.readFile(messPath, 'utf8');
    } catch {
      if (this.convergencePanels.get(messPath) !== panel) return;
      try {
        panel.webview.html = renderConvergenceHtml(path.basename(messPath), [], 'Waiting for .mess log output...');
      } catch {
        // Panel disposed while reading
      }
      return;
    }
    if (this.convergencePanels.get(messPath) !== panel) return;
    const pts = parseCodeAsterMessConvergence(text);
    const alarms = parseCodeAsterMessDiagnostics(text);
    const note =
      pts.length === 0
        ? `No Newton nonlinear convergence rows yet in ${path.basename(messPath)} (live tail active · ${alarms.length} diagnostic(s)).`
        : `Parsed ${pts.length} Newton iteration(s) from ${path.basename(messPath)} (live tail active · ${alarms.length} diagnostic(s)).`;
    try {
      panel.webview.html = renderConvergenceHtml(path.basename(messPath), pts, note, alarms);
    } catch {
      // Panel disposed concurrently
    }
  }

  public async publishMessDiagnostics(messPath: string): Promise<void> {
    try {
      const text = await fs.readFile(messPath, 'utf8');
      const items = parseCodeAsterMessDiagnostics(text);
      const uri = vscode.Uri.file(messPath);
      const diags = items.map((d) => {
        const line = Math.max(0, d.lineInMess - 1);
        const range = new vscode.Range(line, 0, line, 200);
        const sev =
          d.severity === 'error'
            ? vscode.DiagnosticSeverity.Error
            : vscode.DiagnosticSeverity.Warning;
        const diag = new vscode.Diagnostic(range, `[${d.code}] ${d.message}`, sev);
        diag.source = 'Code_Aster (.mess)';
        return diag;
      });
      this.diagnosticCollection.set(uri, diags);
    } catch {
      // No .mess file readable
    }
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderConvergenceHtml(
  title: string,
  points: CodeAsterConvergencePoint[],
  note: string,
  alarms: Array<{ severity: string; code: string; message: string; lineInMess: number }> = []
): string {
  const W = 680;
  const H = 240;
  const padL = 58;
  const padR = 18;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  let svgBody = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#94a3b8" font-size="13">${escapeHtml(note)}</text>`;
  if (points.length > 0) {
    const logs = points.map((p) => Math.log10(Math.max(1e-16, p.resiRela)));
    const minLog = Math.floor(Math.min(...logs, -6));
    const maxLog = Math.ceil(Math.max(...logs, 0));
    const spanLog = Math.max(1, maxLog - minLog);
    const polyPts = points
      .map((p, idx) => {
        const x = padL + (points.length > 1 ? (idx / (points.length - 1)) * plotW : plotW / 2);
        const lv = Math.log10(Math.max(1e-16, p.resiRela));
        const y = padT + (1 - (lv - minLog) / spanLog) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const yTol =
      padT + (1 - Math.max(0, Math.min(1, (-6 - minLog) / spanLog))) * plotH;
    svgBody = `
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="rgba(148,163,184,0.3)" />
      <line x1="${padL}" y1="${yTol.toFixed(1)}" x2="${padL + plotW}" y2="${yTol.toFixed(1)}" stroke="#22c55e" stroke-dasharray="4 3" stroke-width="1" />
      <text x="${padL + 4}" y="${Math.max(12, yTol - 4).toFixed(1)}" fill="#4ade80" font-size="10">Target 1e-6</text>
      <polyline fill="none" stroke="#38bdf8" stroke-width="2" points="${polyPts}" />
      <text x="6" y="${padT + 10}" fill="#cbd5e1" font-size="10" font-family="monospace">1e${maxLog}</text>
      <text x="6" y="${padT + plotH}" fill="#cbd5e1" font-size="10" font-family="monospace">1e${minLog}</text>
      <text x="${padL}" y="${H - 6}" fill="#94a3b8" font-size="10" font-family="monospace">Iter #1</text>
      <text x="${padL + plotW - 60}" y="${H - 6}" fill="#94a3b8" font-size="10" font-family="monospace">Iter #${points.length}</text>
    `;
  }

  const rowsHtml = points
    .slice(-40)
    .reverse()
    .map(
      (p) =>
        `<tr><td>${p.stepIndex}</td><td>${p.instant}</td><td>${p.iter}</td><td>${p.resiRela.toExponential(3)}</td><td>${p.resiMaxi.toExponential(3)}</td></tr>`
    )
    .join('');

  const alarmsHtml =
    alarms.length > 0
      ? `<div class="alarms"><h3>Code_Aster Diagnostics (${alarms.length})</h3>${alarms
          .slice(0, 30)
          .map(
            (a) =>
              `<button class="alarm-item ${a.severity === 'error' ? 'err' : 'warn'}" data-line="${a.lineInMess}"><strong>[${escapeHtml(a.code)}]</strong> L${a.lineInMess}: ${escapeHtml(a.message)}</button>`
          )
          .join('')}</div>`
      : '';

  const nonce = crypto.randomBytes(16).toString('base64');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; margin: 16px; }
  h2 { margin: 0 0 6px; font-size: 16px; color: #38bdf8; }
  h3 { margin: 14px 0 6px; font-size: 13px; color: #fbbf24; }
  .note { font-size: 12px; color: #94a3b8; margin-bottom: 12px; }
  svg { width: 100%; max-width: 720px; background: #0b1120; border: 1px solid rgba(148,163,184,0.22); border-radius: 8px; }
  table { border-collapse: collapse; width: 100%; max-width: 720px; margin-top: 14px; font-size: 12px; font-family: ui-monospace, monospace; }
  th, td { padding: 5px 8px; border-bottom: 1px solid rgba(148,163,184,0.18); text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  th { color: #94a3b8; font-weight: 600; }
  .alarms { max-width: 720px; display: flex; flex-direction: column; gap: 4px; }
  .alarm-item { text-align: left; cursor: pointer; border-radius: 4px; padding: 5px 8px; font-size: 11px; font-family: ui-monospace, monospace; border: 1px solid rgba(148,163,184,0.22); background: #1e293b; color: #e2e8f0; }
  .alarm-item.err { border-color: rgba(248,113,113,0.5); color: #fecaca; }
  .alarm-item.warn { border-color: rgba(251,191,36,0.4); color: #fde68a; }
  .alarm-item:hover { background: #334155; }
</style>
</head>
<body>
  <h2>Code_Aster Newton Convergence: ${escapeHtml(title)}</h2>
  <div class="note">${escapeHtml(note)}</div>
  <svg viewBox="0 0 ${W} ${H}">${svgBody}</svg>
  ${alarmsHtml}
  ${
    points.length > 0
      ? `<table><thead><tr><th>#</th><th>INST</th><th>ITER_GLOB</th><th>RESI_GLOB_RELA</th><th>RESI_GLOB_MAXI</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
      : ''
  }
  <script nonce="${nonce}">
    const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    document.querySelectorAll('.alarm-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const line = parseInt(btn.getAttribute('data-line') || '1', 10);
        if (vscode && Number.isFinite(line)) vscode.postMessage({ type: 'revealMessLine', line });
      });
    });
  </script>
</body>
</html>`;
}
