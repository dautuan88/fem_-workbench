import type { DecodedFwbPayload } from '../parsers/fwbCodec.js';
import type { FwbTimestepMeta } from '../types/fem.js';
import { buildTechnicalReportCsv, getTotalMeshNodeCount } from './caeHelpers.js';

export function buildTechnicalReportExport(
  payload: DecodedFwbPayload,
  ts: FwbTimestepMeta,
  displayFilename: string
): { suggestedName: string; csvContent: string } {
  const hdr = payload.header;
  const fields = Object.values(ts.fields).map((f) => ({
    name: f.name,
    association: f.association,
    provenance: f.provenance,
    numComponents: f.numComponents,
    componentNames: f.componentNames,
    data: payload.sliceFloat32(f.buffer),
  }));
  const meta = (hdr.metadata ?? {}) as Record<string, unknown>;
  const bcCount = Array.isArray(meta.bcMarkers) ? meta.bcMarkers.length : 0;
  const loadCount = Array.isArray(meta.loadMarkers) ? meta.loadMarkers.length : 0;
  const csvContent = buildTechnicalReportCsv({
    fileName: displayFilename || hdr.sourcePath || 'fem-model',
    format: hdr.format,
    solverHint: hdr.solverHint,
    timestepLabel: ts.label,
    numPoints: getTotalMeshNodeCount(ts),
    numSurfaceCells: ts.numSurfaceCells,
    numVolumeCells: ts.numVolumeCells,
    groupsCount: hdr.groups?.length ?? 0,
    bcCount,
    loadCount,
    cellTypesSummary: ts.cellTypesSummary ?? {},
    fields,
  });
  const base = (displayFilename || 'fem-model').replace(/\.[^.]+$/, '');
  return { suggestedName: `${base}_technical_report.csv`, csvContent };
}

export interface ScreenshotOverlayOptions {
  mode: 'report' | 'report4x' | 'transparent';
  effectiveScale: number;
  titleText: string;
  showColorbar: boolean;
  colorbarTitle: string;
  colorbarCanvas: HTMLCanvasElement;
  tickMax: string;
  tickMid: string;
  tickMin: string;
}

export async function compositeReportScreenshot(
  rawPngDataUrl: string,
  opts: ScreenshotOverlayOptions
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = rawPngDataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawPngDataUrl;

  if (opts.mode === 'report' || opts.mode === 'report4x') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  } else {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const uiScale = Math.max(0.75, opts.effectiveScale / 2);
  const pad = Math.round(24 * uiScale);
  const cardW = Math.min(Math.round(280 * uiScale), Math.floor(canvas.width * 0.3));
  const cardH = Math.min(Math.round(220 * uiScale), Math.max(120, canvas.height - 2 * pad));
  const cardX = canvas.width - cardW - pad;
  const cardY = pad;
  const tickMaxW = Math.max(40, cardW - Math.round(60 * uiScale));

  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = Math.max(2, Math.round(2 * uiScale));
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.strokeRect(cardX, cardY, cardW, cardH);

  ctx.fillStyle = '#0f172a';
  ctx.font = `bold ${Math.round(18 * uiScale)}px sans-serif`;
  ctx.fillText(
    opts.titleText || 'FEM Result',
    cardX + Math.round(14 * uiScale),
    cardY + Math.round(26 * uiScale),
    cardW - Math.round(28 * uiScale)
  );
  if (opts.showColorbar) {
    ctx.font = `600 ${Math.round(15 * uiScale)}px sans-serif`;
    ctx.fillText(
      opts.colorbarTitle,
      cardX + Math.round(14 * uiScale),
      cardY + Math.round(50 * uiScale),
      cardW - Math.round(28 * uiScale)
    );
    const barH = Math.max(40, cardH - Math.round(84 * uiScale));
    ctx.drawImage(
      opts.colorbarCanvas,
      cardX + Math.round(16 * uiScale),
      cardY + Math.round(64 * uiScale),
      Math.round(24 * uiScale),
      barH
    );
    ctx.font = `${Math.round(14 * uiScale)}px monospace`;
    ctx.fillText(opts.tickMax, cardX + Math.round(50 * uiScale), cardY + Math.round(76 * uiScale), tickMaxW);
    ctx.fillText(
      opts.tickMid,
      cardX + Math.round(50 * uiScale),
      cardY + Math.round(64 * uiScale) + Math.round(barH / 2),
      tickMaxW
    );
    ctx.fillText(opts.tickMin, cardX + Math.round(50 * uiScale), cardY + Math.round(64 * uiScale) + barH, tickMaxW);
  }
  return canvas.toDataURL('image/png');
}
