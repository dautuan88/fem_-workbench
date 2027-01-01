import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  buildPetscOptionsString,
  createDefaultFenicsxStudioConfig,
  FenicsxStudioConfig,
  parsePetscMonitorOutput,
  PetscMonitorSummary,
} from '../parsers/fenicsxPetscParser.js';
import { FenicsxRunner } from './fenicsxRunner.js';

interface StudioHandle {
  panel: vscode.WebviewPanel;
  scriptUri: vscode.Uri;
  config: FenicsxStudioConfig;
  running: boolean;
  onStop: () => Promise<void>;
  lastMonitorPayload?: Record<string, unknown>;
}

const PETSC_MONITOR_FILENAME = '.fwb_petsc_monitor.log';

/**
 * Interactive FEniCSx Run & PETSc Studio panel attached directly to any DOLFINx `.py` script
 * (zero redundant `.export_fenicsx` files). Controls Native vs Docker runtime, MPI ranks,
 * `PETSC_OPTIONS` presets (`-ksp_type`, `-pc_type`, MUMPS, `-snes_monitor`, `-ksp_monitor`),
 * and renders a live PETSc convergence curve while auto-opening generated `.pvd`/`.xdmf` results.
 */
export class FenicsxStudioPanel implements vscode.Disposable {
  private readonly panels = new Map<string, StudioHandle>();

  constructor(private readonly fenicsxRunner: FenicsxRunner) {}

  public dispose(): void {
    for (const h of this.panels.values()) h.panel.dispose();
    this.panels.clear();
  }

  public async openOrReveal(scriptUri: vscode.Uri): Promise<void> {
    const key = scriptUri.toString();
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Beside, false);
      return;
    }

    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const defaultConfig = createDefaultFenicsxStudioConfig(
      cfg.get<string>('fenicsx.dockerImage', 'dolfinx/dolfinx:stable'),
      cfg.get<number>('fenicsx.mpiProcesses', 4)
    );
    const scriptName = path.basename(scriptUri.fsPath);
    const panel = vscode.window.createWebviewPanel(
      'femWorkbench.fenicsxStudio',
      `FEniCSx Studio: ${scriptName}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true }
    );

    const handle: StudioHandle = {
      panel,
      scriptUri,
      config: defaultConfig,
      running: false,
      onStop: async () => {},
    };
    panel.webview.html = this.getHtml(panel.webview, scriptName);
    panel.webview.onDidReceiveMessage(async (msg: { type: string; config?: FenicsxStudioConfig }) => {
      if (msg.type === 'ready') {
        await panel.webview.postMessage({
          type: 'syncConfig',
          config: handle.config,
          petscPreview: buildPetscOptionsString(handle.config),
        });
        if (handle.lastMonitorPayload) {
          await panel.webview.postMessage(handle.lastMonitorPayload);
        }
      } else if (msg.type === 'updateConfig' && msg.config) {
        handle.config = { ...handle.config, ...msg.config };
        await panel.webview.postMessage({
          type: 'petscPreview',
          petscPreview: buildPetscOptionsString(handle.config),
        });
      } else if (msg.type === 'run') {
        if (msg.config) handle.config = { ...handle.config, ...msg.config };
        await this.runFromStudio(handle);
      } else if (msg.type === 'stop') {
        await handle.onStop();
      }
    });
    panel.onDidDispose(() => this.panels.delete(key));
    this.panels.set(key, handle);
  }

  private async runFromStudio(handle: StudioHandle): Promise<void> {
    if (handle.running) return;
    handle.running = true;
    const cwd = path.dirname(handle.scriptUri.fsPath);
    const monitorPath = path.join(cwd, PETSC_MONITOR_FILENAME);
    await fs.unlink(monitorPath).catch(() => {});

    const resetPayload = {
      type: 'monitorUpdate',
      status: 'running',
      snes: [],
      ksp: [],
      lastLine: 'Launching FEniCSx simulation...',
    };
    handle.lastMonitorPayload = resetPayload;
    void handle.panel.webview.postMessage(resetPayload);

    let watcher: { close(): void } | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let disposeSub: vscode.Disposable | null = null;
    let inFlight = false;
    let lastStatKey = '';
    let lastSummary: PetscMonitorSummary | null = null;

    const refresh = async (finalExitCode?: number, isFinal = false) => {
      const force = isFinal || finalExitCode !== undefined;
      if (inFlight && !force) return;
      inFlight = true;
      try {
        try {
          const st = await fs.stat(monitorPath);
          const key = `${st.size}:${st.mtimeMs}`;
          if (force || lastStatKey !== key) {
            lastStatKey = key;
            const txt = await fs.readFile(monitorPath, 'utf8');
            lastSummary = parsePetscMonitorOutput(txt);
          }
        } catch {
          // Monitor file may not exist if script doesn't invoke PETSc KSP/SNES
        }

        const status: 'running' | 'completed' | 'failed' = force
          ? finalExitCode === 0 && lastSummary?.status !== 'failed'
            ? 'completed'
            : 'failed'
          : 'running';
        const payload = {
          type: 'monitorUpdate',
          status,
          snes: lastSummary?.snes ?? [],
          ksp: lastSummary?.ksp ?? [],
          lastLine: lastSummary?.lastLine ?? (status === 'completed' ? 'Simulation completed.' : ''),
        };
        handle.lastMonitorPayload = payload;
        try {
          await handle.panel.webview.postMessage(payload);
        } catch {
          // Disposed
        }
      } finally {
        inFlight = false;
      }
    };

    const cleanup = () => {
      watcher?.close();
      watcher = null;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      disposeSub?.dispose();
      disposeSub = null;
    };

    try {
      const fsSync = await import('node:fs');
      watcher = fsSync.watch(cwd, (_evt, fname) => {
        if (fname === PETSC_MONITOR_FILENAME) {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void refresh();
          }, 250);
        }
      });
    } catch {
      // Polling fallback below
    }
    pollTimer = setInterval(() => {
      void refresh();
    }, 1000);
    disposeSub = handle.panel.onDidDispose(() => cleanup());

    await this.fenicsxRunner.runSimulationWithStudioConfig(handle.scriptUri, handle.config, {
      monitorLogFile: PETSC_MONITOR_FILENAME,
      onTaskReady: (requestStop) => {
        handle.onStop = requestStop;
      },
      onFinished: async (exitCode) => {
        cleanup();
        handle.running = false;
        handle.onStop = async () => {};
        await refresh(exitCode, true);
        await fs.unlink(monitorPath).catch(() => {});
      },
    });
  }

  private getHtml(webview: vscode.Webview, scriptName: string): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    body { margin: 0; padding: 14px; font-family: var(--vscode-font-family, sans-serif); font-size: 12px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); }
    .hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border, #334155); margin-bottom: 12px; }
    .badge { padding: 3px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: #1e3a5f; color: #93c5fd; }
    .badge.ok { background: #14532d; color: #86efac; }
    .badge.err { background: #7f1d1d; color: #fca5a5; }
    .btn { background: var(--vscode-button-secondaryBackground, #334155); color: var(--vscode-button-secondaryForeground, #fff); border: none; border-radius: 4px; padding: 5px 10px; cursor: pointer; font-size: 12px; }
    .btn.primary { background: var(--vscode-button-background, #0ea5e9); color: var(--vscode-button-foreground, #fff); font-weight: 600; }
    .btn.danger { background: #991b1b; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; margin-bottom: 12px; }
    .card { background: var(--vscode-sideBar-background, rgba(128,128,128,0.08)); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 10px; }
    .card h3 { margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.85; }
    .field { display: flex; flex-direction: column; gap: 3px; margin-bottom: 8px; }
    .field label { font-size: 11px; opacity: 0.8; }
    .row { display: flex; gap: 6px; align-items: center; }
    input[type="text"], input[type="number"], select {
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, #475569); border-radius: 4px; padding: 4px 7px; font-size: 12px; width: 100%; box-sizing: border-box;
    }
    .chk { display: flex; align-items: center; gap: 6px; margin: 5px 0; }
    .preview { background: rgba(15,23,42,0.55); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 8px 10px; font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; margin-bottom: 12px; word-break: break-all; }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(80px, 1fr)); gap: 8px; margin-bottom: 10px; }
    .kpi { background: var(--vscode-sideBar-background, rgba(128,128,128,0.1)); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; padding: 7px; }
    .kpi-lbl { font-size: 10px; opacity: 0.7; text-transform: uppercase; }
    .kpi-val { font-size: 14px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); margin-top: 2px; }
    svg { width: 100%; height: 160px; background: rgba(15,23,42,0.45); border: 1px solid var(--vscode-panel-border, #334155); border-radius: 6px; }
  </style>
</head>
<body>
  <div class="hdr">
    <div><strong>FEniCSx Run & PETSc Studio — ${esc(scriptName)}</strong> <span id="status-badge" class="badge">Idle</span></div>
    <div class="row">
      <button class="btn primary" id="btn-run">▶ Run FEniCSx</button>
      <button class="btn danger" id="btn-stop" disabled>Stop</button>
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <h3>Runtime & MPI</h3>
      <div class="field">
        <label for="sel-runtime">Execution Runtime</label>
        <select id="sel-runtime">
          <option value="auto">Auto (Native Conda/venv → Docker)</option>
          <option value="native">Native Python / Conda</option>
          <option value="docker">Docker (dolfinx/dolfinx)</option>
        </select>
      </div>
      <div class="field">
        <label for="inp-docker">Docker Image</label>
        <input id="inp-docker" type="text" value="dolfinx/dolfinx:stable" />
      </div>
      <div class="row">
        <label class="chk" style="flex:1;"><input id="chk-mpi" type="checkbox" /> Run with MPI</label>
        <div class="field" style="width:90px;margin:0;">
          <label for="inp-ranks">Ranks (-np)</label>
          <input id="inp-ranks" type="number" min="1" value="4" />
        </div>
      </div>
    </div>
    <div class="card">
      <h3>PETSc Solver Presets (PETSC_OPTIONS)</h3>
      <div class="row">
        <div class="field" style="flex:1;">
          <label for="sel-ksp">KSP Solver</label>
          <select id="sel-ksp">
            <option value="default">Script Default</option>
            <option value="cg">cg (SPD)</option>
            <option value="gmres">gmres (General)</option>
            <option value="bcgs">bcgs (BiCGSTAB)</option>
            <option value="preonly">preonly (Direct LU)</option>
          </select>
        </div>
        <div class="field" style="flex:1;">
          <label for="sel-pc">Preconditioner</label>
          <select id="sel-pc">
            <option value="default">Script Default</option>
            <option value="lu">lu (Direct)</option>
            <option value="hypre">hypre (BoomerAMG)</option>
            <option value="gamg">gamg (AMG)</option>
            <option value="ilu">ilu</option>
            <option value="jacobi">jacobi</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="sel-lu">Direct LU Backend (when PC = lu)</label>
        <select id="sel-lu">
          <option value="default">Default</option>
          <option value="mumps">mumps</option>
          <option value="superlu_dist">superlu_dist</option>
          <option value="petsc">petsc</option>
        </select>
      </div>
      <div class="row">
        <label class="chk"><input id="chk-snes" type="checkbox" checked /> -snes_monitor</label>
        <label class="chk"><input id="chk-ksp" type="checkbox" checked /> -ksp_monitor</label>
      </div>
      <div class="field" style="margin-bottom:0;">
        <label for="inp-extra">Extra PETSC_OPTIONS</label>
        <input id="inp-extra" type="text" placeholder="e.g. -ksp_rtol 1e-10" />
      </div>
    </div>
  </div>
  <div class="preview">
    <div style="opacity:0.65;margin-bottom:3px;">LIVE PETSC_OPTIONS PREVIEW</div>
    <div id="petsc-preview">-snes_monitor -ksp_monitor</div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-lbl">SNES Iter</div><div class="kpi-val" id="kpi-snes-it">—</div></div>
    <div class="kpi"><div class="kpi-lbl">SNES Norm</div><div class="kpi-val" id="kpi-snes-norm">—</div></div>
    <div class="kpi"><div class="kpi-lbl">KSP Iter</div><div class="kpi-val" id="kpi-ksp-it">—</div></div>
    <div class="kpi"><div class="kpi-lbl">KSP Residual</div><div class="kpi-val" id="kpi-ksp-norm">—</div></div>
  </div>
  <svg id="petsc-svg" viewBox="0 0 600 160"></svg>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);
    function readCfg() {
      return {
        runtime: $('sel-runtime').value,
        dockerImage: $('inp-docker').value.trim() || 'dolfinx/dolfinx:stable',
        useMpi: $('chk-mpi').checked,
        ranks: Math.max(1, parseInt($('inp-ranks').value, 10) || 1),
        kspType: $('sel-ksp').value,
        pcType: $('sel-pc').value,
        luSolver: $('sel-lu').value,
        snesMonitor: $('chk-snes').checked,
        kspMonitor: $('chk-ksp').checked,
        extraPetscOptions: $('inp-extra').value.trim(),
      };
    }
    for (const id of ['sel-runtime','inp-docker','chk-mpi','inp-ranks','sel-ksp','sel-pc','sel-lu','chk-snes','chk-ksp','inp-extra']) {
      $(id).addEventListener('change', () => vscode.postMessage({ type: 'updateConfig', config: readCfg() }));
    }
    $('btn-run').onclick = () => vscode.postMessage({ type: 'run', config: readCfg() });
    $('btn-stop').onclick = () => vscode.postMessage({ type: 'stop' });

    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (msg.type === 'syncConfig' && msg.config) {
        const c = msg.config;
        $('sel-runtime').value = c.runtime || 'auto';
        $('inp-docker').value = c.dockerImage || 'dolfinx/dolfinx:stable';
        $('chk-mpi').checked = Boolean(c.useMpi);
        $('inp-ranks').value = String(c.ranks ?? 4);
        $('sel-ksp').value = c.kspType || 'default';
        $('sel-pc').value = c.pcType || 'default';
        $('sel-lu').value = c.luSolver || 'default';
        $('chk-snes').checked = Boolean(c.snesMonitor);
        $('chk-ksp').checked = Boolean(c.kspMonitor);
        $('inp-extra').value = c.extraPetscOptions || '';
        $('petsc-preview').textContent = msg.petscPreview || '(none)';
      } else if (msg.type === 'petscPreview') {
        $('petsc-preview').textContent = msg.petscPreview || '(none)';
      } else if (msg.type === 'monitorUpdate') {
        const badge = $('status-badge');
        badge.textContent = msg.status === 'completed' ? 'Completed OK' : msg.status === 'failed' ? 'Failed' : 'Running';
        badge.className = 'badge ' + (msg.status === 'completed' ? 'ok' : msg.status === 'failed' ? 'err' : '');
        $('btn-stop').disabled = msg.status !== 'running';
        $('btn-run').disabled = msg.status === 'running';

        const snes = msg.snes || [];
        const ksp = msg.ksp || [];
        $('kpi-snes-it').textContent = snes.length ? String(snes[snes.length - 1].iter) : '—';
        $('kpi-snes-norm').textContent = snes.length ? Number(snes[snes.length - 1].norm).toExponential(2) : '—';
        $('kpi-ksp-it').textContent = ksp.length ? String(ksp[ksp.length - 1].iter) : '—';
        $('kpi-ksp-norm').textContent = ksp.length ? Number(ksp[ksp.length - 1].norm).toExponential(2) : '—';

        const series = snes.length > 0 ? snes : ksp;
        const label = snes.length > 0 ? 'SNES Function Norm' : 'KSP Residual Norm';
        const svg = $('petsc-svg');
        if (series.length > 0) {
          const logs = series.map((p) => Math.log10(Math.max(1e-16, Math.abs(p.norm || 1e-16))));
          const mn = Math.min(...logs);
          const mx = Math.max(...logs, mn + 0.5);
          const pts = series.map((p, idx) => {
            const x = series.length === 1 ? 300 : 30 + (idx / (series.length - 1)) * 545;
            const y = 140 - ((logs[idx] - mn) / (mx - mn)) * 116;
            return x.toFixed(1) + ',' + y.toFixed(1);
          }).join(' ');
          svg.innerHTML =
            '<text x="12" y="16" fill="#94a3b8" font-size="10">log10(' + label + ') (' + series.length + ' pts)</text>' +
            '<polyline fill="none" stroke="#38bdf8" stroke-width="2" points="' + pts + '" />';
        } else {
          svg.innerHTML = '<text x="12" y="16" fill="#94a3b8" font-size="10">Waiting for PETSc SNES/KSP monitor output...</text>';
        }
      }
    });
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
  }
}
