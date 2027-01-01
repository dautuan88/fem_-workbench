import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';

export const MAX_FULL_LOG_READ_BYTES = 8 * 1024 * 1024;
export const TAIL_LOG_READ_BYTES = 4 * 1024 * 1024;

/**
 * Read a solver log file safely with bounded memory (full read up to 8 MiB,
 * otherwise tail-read the last 4 MiB aligned to the first newline).
 */
export async function readBoundedLogText(filePath: string, size: number): Promise<string> {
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

export function createWebviewNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  );
}

/**
 * Shared CSS for live solver convergence monitor webviews (Abaqus, Z-set, ANSYS MAPDL).
 */
export const JOB_MONITOR_SHARED_CSS = `
  body { margin: 0; padding: 14px; font-family: var(--vscode-font-family, sans-serif); font-size: 12px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); }
  .hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  .badge { padding: 3px 8px; border-radius: 99px; font-size: 11px; font-weight: 600; background: #1e3a5f; color: #93c5fd; }
  .badge.ok { background: #14532d; color: #86efac; }
  .badge.err { background: #7f1d1d; color: #fca5a5; }
  .btn { background: var(--vscode-button-secondaryBackground, #334155); color: var(--vscode-button-secondaryForeground, #fff); border: none; border-radius: 4px; padding: 4px 9px; cursor: pointer; font-size: 11px; }
  .btn.danger { background: #991b1b; color: #fff; }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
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
`;
