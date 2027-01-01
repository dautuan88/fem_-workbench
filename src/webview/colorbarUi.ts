import type { FwbFieldMeta, FwbTimestepMeta } from '../types/fem.js';
import { ColorScaleMode, getTotalMeshNodeCount } from './caeHelpers.js';

export function escapeWebviewHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'
  );
}

export function formatFieldComponentLabel(field: FwbFieldMeta, activeComponent: string): string {
  if (field.numComponents === 1) return '';
  switch (activeComponent) {
    case '__magnitude__':
      return ' |Mag|';
    case '__von_mises__':
      return ' (VM)';
    case '__principal_1__':
      return ' (σ1)';
    case '__principal_2__':
      return ' (σ2)';
    case '__principal_3__':
      return ' (σ3)';
    case '__hydrostatic__':
      return ' (σm)';
    case '__triaxiality__':
      return ' (η)';
    default:
      return ` [${field.componentNames[parseInt(activeComponent, 10) || 0] ?? activeComponent}]`;
  }
}

export function paintColorbarCanvas(
  canvas: HTMLCanvasElement,
  lut: { getColor: (v: number, rgb: number[]) => void },
  minVal: number,
  maxVal: number,
  colorScale: ColorScaleMode,
  colorBands: number,
  yieldClampEnabled: boolean
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const h = canvas.height;
  const w = canvas.width;
  const rgb = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    if (yieldClampEnabled && y < 7) {
      ctx.fillStyle = 'rgb(240, 36, 36)';
      ctx.fillRect(0, y, w, 1);
      continue;
    }
    let t = 1 - y / Math.max(1, h - 1);
    if (colorBands < 256) {
      t = (Math.floor(Math.min(0.9999, t) * colorBands) + 0.5) / colorBands;
    }
    const v =
      colorScale === 'log10' && minVal > 0 && maxVal > minVal
        ? minVal * Math.pow(maxVal / minVal, t)
        : minVal + t * (maxVal - minVal);
    lut.getColor(v, rgb);
    ctx.fillStyle = `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
    ctx.fillRect(0, y, w, 1);
  }
}

export function buildSmeshInfoTableHtml(
  ts: FwbTimestepMeta,
  bounds: number[],
  formatNum: (v: number) => string
): string {
  const totalNodes = getTotalMeshNodeCount(ts);
  const rows: Array<[string, string]> = [['Nodes', totalNodes.toLocaleString()]];
  if (totalNodes > ts.numPoints) {
    rows.push(['Surface Nodes', ts.numPoints.toLocaleString()]);
  }
  rows.push(
    ['Surface Faces', ts.numSurfaceCells.toLocaleString()],
    ['Volume Elements', ts.numVolumeCells.toLocaleString()]
  );
  if (Array.isArray(bounds) && bounds.length === 6 && bounds.every((v) => Number.isFinite(v)) && bounds[1] >= bounds[0]) {
    rows.push([
      'Box (Lx×Ly×Lz)',
      `${formatNum(bounds[1] - bounds[0])} × ${formatNum(bounds[3] - bounds[2])} × ${formatNum(bounds[5] - bounds[4])}`,
    ]);
  }
  const summary = ts.cellTypesSummary ?? {};
  for (const [rawType, count] of Object.entries(summary)) {
    if (!count) continue;
    rows.push([rawType.replace(/^VTK_/i, ''), Number(count).toLocaleString()]);
  }
  return `<table>${rows
    .map(([k, v]) => `<tr><td>${escapeWebviewHtml(k)}</td><td>${escapeWebviewHtml(v)}</td></tr>`)
    .join('')}</table>`;
}

export function buildGotoBarHtml(
  mode: 'node' | 'element',
  currentId1Based: number | undefined,
  hasOriginalIds: boolean,
  hasFocus: boolean
): string {
  const label = mode === 'node' ? 'Node' : 'Elem';
  const valAttr = currentId1Based && currentId1Based > 0 ? ` value="${currentId1Based}"` : '';
  const placeholder = hasOriginalIds ? 'Solver ID' : '1-based';
  const focusBtn = hasFocus
    ? `<button id="btn-focus-picked" class="fw-btn" style="padding:1px 6px;font-size:10px" title="Center camera on selected ${label}">Focus</button>`
    : '';
  return `
    <div class="fw-goto-bar">
      <span style="font-size:10px;opacity:0.8">${label} ID:</span>
      <input id="inp-goto-id" class="fw-input" type="number" min="1" step="1" placeholder="${placeholder}"${valAttr} />
      <button id="btn-goto-id" class="fw-btn" style="padding:1px 6px;font-size:10px">Go</button>
      ${focusBtn}
    </div>
  `;
}
