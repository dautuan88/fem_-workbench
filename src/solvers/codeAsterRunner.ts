import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { FemViewerProvider } from '../editors/femViewerProvider.js';
import {
  CodeAsterConvergencePoint,
  parseCodeAsterExport,
  parseCodeAsterMessConvergence,
  parseCodeAsterMessDiagnostics,
  validateCodeAsterExport,
} from '../parsers/exportParser.js';

const execFileAsync = promisify(execFile);

export class CodeAsterRunner {
  private readonly diagnosticCollection: vscode.DiagnosticCollection;

  constructor(context: vscode.ExtensionContext) {
    this.diagnosticCollection = vscode.languages.createDiagnosticCollection('femWorkbenchCodeAster');
    context.subscriptions.push(this.diagnosticCollection);
  }

  private async resolveRunner(configured: string): Promise<{ cmd: string; extraArgs: string[] }> {
    const trimmed = configured.trim();
    if (trimmed && trimmed !== 'auto') {
      return { cmd: trimmed, extraArgs: [] };
    }
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    for (const candidate of ['run_aster', 'as_run', 'cave']) {
      try {
        await execFileAsync(whichCmd, [candidate], { timeout: 2000 });
        if (candidate === 'cave') {
          return { cmd: 'cave', extraArgs: ['run'] };
        }
        return { cmd: candidate, extraArgs: [] };
      } catch {
        // Try next runner
      }
    }
    return { cmd: 'run_aster', extraArgs: [] };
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

    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const configuredRunner = cfg.get<string>('codeAster.runner', 'auto');
    const { cmd, extraArgs } = await this.resolveRunner(configuredRunner);
    const cwd = path.dirname(exportUri.fsPath);
    const fileName = path.basename(exportUri.fsPath);

    const exec = new vscode.ShellExecution(cmd, [...extraArgs, fileName], { cwd });
    const task = new vscode.Task(
      { type: 'femWorkbench', solver: 'code_aster', exportFile: exportUri.fsPath },
      vscode.TaskScope.Workspace,
      `Code_Aster: ${fileName}`,
      'FEM Workbench',
      exec
    );

    const execution = await vscode.tasks.executeTask(task);
    const messEntry = manifest.files.find((f) => f.type.toLowerCase() === 'mess');
    const messPath = messEntry ? path.resolve(cwd, messEntry.path) : null;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    if (messPath) {
      const panel = this.getOrCreateConvergencePanel(messPath, fileName);
      pollTimer = setInterval(() => {
        void this.refreshConvergencePanel(panel, messPath);
      }, 1200);
      panel.onDidDispose(() => {
        if (pollTimer) clearInterval(pollTimer);
      });
    }

    const sub = vscode.tasks.onDidEndTaskProcess(async (e) => {
      if (e.execution !== execution) return;
      sub.dispose();
      if (pollTimer) clearInterval(pollTimer);

      // Publish diagnostics and final convergence state from declared .mess log file
      if (messPath) {
        await this.publishMessDiagnostics(messPath);
        await this.openMessConvergenceMonitor(vscode.Uri.file(messPath), fileName);
      }

      if (e.exitCode !== 0) {
        vscode.window.showErrorMessage(
          `Code_Aster study '${fileName}' exited with code ${e.exitCode ?? 'unknown'}. Check terminal & Problems panel.`
        );
        return;
      }

      vscode.window.showInformationMessage(`Code_Aster study '${fileName}' finished.`);
      if (cfg.get<boolean>('autoOpenResults', true)) {
        const rmedEntry = manifest.files.find((f) =>
          ['rmed', 'med'].includes(f.type.toLowerCase()) && f.direction.toUpperCase().includes('R')
        );
        if (rmedEntry) {
          const outUri = vscode.Uri.file(path.resolve(cwd, rmedEntry.path));
          try {
            await vscode.workspace.fs.stat(outUri);
            await vscode.commands.executeCommand('vscode.openWith', outUri, FemViewerProvider.viewType);
          } catch {
            // Output not created
          }
        }
      }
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
      { enableScripts: false }
    );
    this.convergencePanels.set(messPath, panel);
    panel.onDidDispose(() => this.convergencePanels.delete(messPath));
    void this.refreshConvergencePanel(panel, messPath);
    return panel;
  }

  public async openMessConvergenceMonitor(uri: vscode.Uri, label?: string): Promise<void> {
    const panel = this.getOrCreateConvergencePanel(uri.fsPath, label);
    await this.refreshConvergencePanel(panel, uri.fsPath);
  }

  private async refreshConvergencePanel(panel: vscode.WebviewPanel, messPath: string): Promise<void> {
    let text = '';
    try {
      text = await fs.readFile(messPath, 'utf8');
    } catch {
      panel.webview.html = renderConvergenceHtml(path.basename(messPath), [], 'Waiting for .mess log output...');
      return;
    }
    const pts = parseCodeAsterMessConvergence(text);
    const note =
      pts.length === 0
        ? 'No Newton nonlinear (STAT_NON_LINE / THER_NON_LINE) convergence rows found yet in .mess.'
        : `Parsed ${pts.length} Newton iteration(s) from ${path.basename(messPath)}.`;
    panel.webview.html = renderConvergenceHtml(path.basename(messPath), pts, note);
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
  note: string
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

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; margin: 16px; }
  h2 { margin: 0 0 6px; font-size: 16px; color: #38bdf8; }
  .note { font-size: 12px; color: #94a3b8; margin-bottom: 12px; }
  svg { width: 100%; max-width: 720px; background: #0b1120; border: 1px solid rgba(148,163,184,0.22); border-radius: 8px; }
  table { border-collapse: collapse; width: 100%; max-width: 720px; margin-top: 14px; font-size: 12px; font-family: ui-monospace, monospace; }
  th, td { padding: 5px 8px; border-bottom: 1px solid rgba(148,163,184,0.18); text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  th { color: #94a3b8; font-weight: 600; }
</style>
</head>
<body>
  <h2>Code_Aster Newton Convergence: ${escapeHtml(title)}</h2>
  <div class="note">${escapeHtml(note)}</div>
  <svg viewBox="0 0 ${W} ${H}">${svgBody}</svg>
  ${
    points.length > 0
      ? `<table><thead><tr><th>#</th><th>INST</th><th>ITER_GLOB</th><th>RESI_GLOB_RELA</th><th>RESI_GLOB_MAXI</th></tr></thead><tbody>${rowsHtml}</tbody></table>`
      : ''
  }
</body>
</html>`;
}
