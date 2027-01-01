import { ParsedDatasetInput } from '../types/fem.js';
import { getTotalMeshNodeCount } from '../webview/caeHelpers.js';

export interface MultiCaseSummaryRow {
  caseFile: string;
  format: string;
  points: number;
  surfaceCells: number;
  volumeCells: number;
  timesteps: number;
  maxDispMag: number | null;
  maxVonMises: number | null;
  maxPrincipalS1: number | null;
  minPrincipalS3: number | null;
  maxTriaxiality: number | null;
  fieldsCount: number;
  status: string;
}

export interface NormalizedCaseField {
  name: string;
  numComponents: number;
  componentNames?: string[];
  data: Float32Array;
}

export interface NormalizedCaseStep {
  numPoints: number;
  numSurfaceCells: number;
  numVolumeCells: number;
  metadata?: Record<string, unknown>;
  fields: NormalizedCaseField[];
}

function maxFinite(arr: Float32Array): number | null {
  let mx = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (Number.isFinite(v) && v > mx) mx = v;
  }
  return Number.isFinite(mx) ? mx : null;
}

function maxVectorMag(data: Float32Array, nc: number): number | null {
  if (nc <= 0) return null;
  const n = Math.floor(data.length / nc);
  let mx = -Infinity;
  for (let i = 0; i < n; i++) {
    let sq = 0;
    let ok = true;
    const base = i * nc;
    for (let c = 0; c < nc; c++) {
      const v = data[base + c];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      sq += v * v;
    }
    if (ok) {
      const m = Math.sqrt(sq);
      if (m > mx) mx = m;
    }
  }
  return Number.isFinite(mx) ? mx : null;
}

/**
 * Single-pass, zero-allocation stress tensor extrema reduction (Von Mises, sigma1, sigma3, triaxiality).
 * Uses Smith (1961) closed-form 3x3 symmetric eigenvalues with Voigt-before-Code_Aster auto-ordering.
 */
function reduceStressTensorExtrema(
  data: Float32Array,
  nc: number,
  componentNames: string[] = []
): {
  maxVonMises: number | null;
  maxPrincipalS1: number | null;
  minPrincipalS3: number | null;
  maxTriaxiality: number | null;
} {
  if (nc !== 4 && nc !== 6 && nc !== 9) {
    return { maxVonMises: null, maxPrincipalS1: null, minPrincipalS3: null, maxTriaxiality: null };
  }

  let ordering: 'full9' | 'voigt' | 'code_aster' | 'vtk' = 'vtk';
  if (nc === 9) {
    ordering = 'full9';
  } else if (nc === 6) {
    const upper = componentNames.map((c) => c.trim().toUpperCase());
    if (upper.length >= 6 && (upper[3].endsWith('YZ') || upper[3].endsWith('23') || upper[3].includes('SIYZ'))) {
      ordering = 'voigt';
    } else if (upper.length >= 6 && (upper[4].endsWith('XZ') || upper[4].endsWith('13') || upper[4].includes('SIXZ'))) {
      ordering = 'code_aster';
    }
  }

  const n = Math.floor(data.length / nc);
  const TWO_PI_OVER_3 = (2 * Math.PI) / 3;
  let maxVm = -Infinity;
  let maxS1 = -Infinity;
  let minS3 = Infinity;
  let maxEta = -Infinity;

  for (let i = 0; i < n; i++) {
    const b = i * nc;
    let sxx = 0;
    let syy = 0;
    let szz = 0;
    let sxy = 0;
    let syz = 0;
    let sxz = 0;

    if (nc === 4) {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
    } else if (ordering === 'full9') {
      sxx = data[b];
      syy = data[b + 4];
      szz = data[b + 8];
      sxy = 0.5 * (data[b + 1] + data[b + 3]);
      sxz = 0.5 * (data[b + 2] + data[b + 6]);
      syz = 0.5 * (data[b + 5] + data[b + 7]);
    } else if (ordering === 'voigt') {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      syz = data[b + 3];
      sxz = data[b + 4];
      sxy = data[b + 5];
    } else if (ordering === 'code_aster') {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
      sxz = data[b + 4];
      syz = data[b + 5];
    } else {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
      syz = data[b + 4];
      sxz = data[b + 5];
    }

    if (
      !Number.isFinite(sxx) ||
      !Number.isFinite(syy) ||
      !Number.isFinite(szz) ||
      !Number.isFinite(sxy) ||
      !Number.isFinite(syz) ||
      !Number.isFinite(sxz)
    ) {
      continue;
    }

    const q = (sxx + syy + szz) / 3;
    const dxx = sxx - q;
    const dyy = syy - q;
    const dzz = szz - q;
    const p1 = sxy * sxy + sxz * sxz + syz * syz;
    const p2 = dxx * dxx + dyy * dyy + dzz * dzz + 2 * p1;
    const p = Math.sqrt(Math.max(0, p2 / 6));
    const vm = 3 * p;
    const scale = Math.max(1, Math.abs(q));
    const eta = vm > 1e-12 * scale ? q / vm : 0;

    let s1 = q;
    let s3 = q;
    if (p > 1e-15 * scale) {
      const invP = 1 / p;
      const b00 = dxx * invP;
      const b11 = dyy * invP;
      const b22 = dzz * invP;
      const b01 = sxy * invP;
      const b02 = sxz * invP;
      const b12 = syz * invP;
      const detB =
        b00 * (b11 * b22 - b12 * b12) -
        b01 * (b01 * b22 - b12 * b02) +
        b02 * (b01 * b12 - b11 * b02);
      const r = Math.max(-1, Math.min(1, 0.5 * detB));
      const phi = Math.acos(r) / 3;
      s1 = q + 2 * p * Math.cos(phi);
      s3 = q + 2 * p * Math.cos(phi + TWO_PI_OVER_3);
    }

    if (vm > maxVm) maxVm = vm;
    if (s1 > maxS1) maxS1 = s1;
    if (s3 < minS3) minS3 = s3;
    if (eta > maxEta) maxEta = eta;
  }

  return {
    maxVonMises: Number.isFinite(maxVm) ? maxVm : null,
    maxPrincipalS1: Number.isFinite(maxS1) ? maxS1 : null,
    minPrincipalS3: Number.isFinite(minS3) ? minS3 : null,
    maxTriaxiality: Number.isFinite(maxEta) ? maxEta : null,
  };
}

function isDisplacementField(name: string, nc: number): boolean {
  if (nc < 2 || nc > 3) return false;
  const u = name.toUpperCase();
  return u === 'U' || u === 'DEPL' || u === 'DISP' || u.includes('DEPL') || u.includes('DISP') || u.endsWith('_U');
}

function isStressTensorField(name: string, nc: number): boolean {
  if (nc !== 4 && nc !== 6 && nc !== 9) return false;
  const u = name.toUpperCase();
  return u === 'S' || u === 'SIGM' || u === 'STRESS' || u.includes('SIGM') || u.includes('STRESS');
}

function isVonMisesScalarField(name: string, nc: number): boolean {
  const u = name.toUpperCase();
  if (nc === 1 && (u.includes('VONMISES') || u.includes('VON_MISES') || u.includes('VMIS'))) return true;
  if (nc >= 1 && u.includes('SIEQ')) return true;
  return false;
}

export function summarizeNormalizedCase(
  caseFile: string,
  format: string,
  timestepsCount: number,
  finalStep: NormalizedCaseStep
): MultiCaseSummaryRow {
  let maxDispMag: number | null = null;
  let maxVonMises: number | null = null;
  let maxPrincipalS1: number | null = null;
  let minPrincipalS3: number | null = null;
  let maxTriaxiality: number | null = null;

  // 1. Displacement magnitude
  const dispField = finalStep.fields.find((f) => isDisplacementField(f.name, f.numComponents));
  if (dispField) {
    maxDispMag = maxVectorMag(dispField.data, dispField.numComponents);
  }

  // 2. Single-pass zero-allocation stress tensor invariants (VM, sigma1, sigma3, triaxiality)
  const tensorField = finalStep.fields.find((f) => isStressTensorField(f.name, f.numComponents));
  if (tensorField) {
    const ext = reduceStressTensorExtrema(
      tensorField.data,
      tensorField.numComponents,
      tensorField.componentNames ?? []
    );
    maxVonMises = ext.maxVonMises;
    maxPrincipalS1 = ext.maxPrincipalS1;
    minPrincipalS3 = ext.minPrincipalS3;
    maxTriaxiality = ext.maxTriaxiality;
  }

  // 3. Dedicated Von Mises / SIEQ field fallback if no 4/6/9 stress tensor was present (zero allocation)
  if (maxVonMises === null) {
    const vmField = finalStep.fields.find((f) => isVonMisesScalarField(f.name, f.numComponents));
    if (vmField) {
      if (vmField.numComponents === 1) {
        maxVonMises = maxFinite(vmField.data);
      } else if (vmField.numComponents > 1) {
        const vmisIdx = Math.max(
          0,
          (vmField.componentNames ?? []).findIndex((c) => c.toUpperCase().includes('VMIS'))
        );
        const n = Math.floor(vmField.data.length / vmField.numComponents);
        let mx = -Infinity;
        for (let i = 0; i < n; i++) {
          const v = vmField.data[i * vmField.numComponents + vmisIdx];
          if (Number.isFinite(v) && v > mx) mx = v;
        }
        maxVonMises = Number.isFinite(mx) ? mx : null;
      }
    }
  }

  return {
    caseFile,
    format,
    points: getTotalMeshNodeCount(finalStep),
    surfaceCells: finalStep.numSurfaceCells,
    volumeCells: finalStep.numVolumeCells,
    timesteps: timestepsCount,
    maxDispMag,
    maxVonMises,
    maxPrincipalS1,
    minPrincipalS3,
    maxTriaxiality,
    fieldsCount: finalStep.fields.length,
    status: 'OK',
  };
}

export function summarizeParsedDatasetForCase(caseFile: string, ds: ParsedDatasetInput): MultiCaseSummaryRow {
  const step = ds.timesteps[ds.timesteps.length - 1];
  if (!step) {
    return {
      caseFile,
      format: ds.format,
      points: 0,
      surfaceCells: 0,
      volumeCells: 0,
      timesteps: 0,
      maxDispMag: null,
      maxVonMises: null,
      maxPrincipalS1: null,
      minPrincipalS3: null,
      maxTriaxiality: null,
      fieldsCount: 0,
      status: 'Empty dataset (0 timesteps)',
    };
  }
  return summarizeNormalizedCase(caseFile, ds.format, ds.timesteps.length, {
    numPoints: Math.floor(step.points.length / 3),
    numSurfaceCells: step.numSurfaceCells,
    numVolumeCells: step.numVolumeCells,
    metadata: step.metadata,
    fields: step.fields.map((f) => ({
      name: f.name,
      numComponents: f.numComponents,
      componentNames: f.componentNames,
      data: f.data,
    })),
  });
}

function escapeCsv(val: string): string {
  const s = /^\s*[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function fmtOpt(v: number | null): string {
  return v !== null && Number.isFinite(v) ? v.toPrecision(7) : '';
}

export function buildMultiCaseSummaryCsv(rows: ReadonlyArray<MultiCaseSummaryRow>): string {
  const lines = [
    'CaseFile,Format,Points,SurfaceCells,VolumeCells,Timesteps,MaxDispMag,MaxVonMises,MaxPrincipal_S1,MinPrincipal_S3,MaxTriaxiality,FieldsCount,Status',
  ];
  for (const r of rows) {
    lines.push(
      [
        escapeCsv(r.caseFile),
        escapeCsv(r.format),
        r.points,
        r.surfaceCells,
        r.volumeCells,
        r.timesteps,
        fmtOpt(r.maxDispMag),
        fmtOpt(r.maxVonMises),
        fmtOpt(r.maxPrincipalS1),
        fmtOpt(r.minPrincipalS3),
        fmtOpt(r.maxTriaxiality),
        r.fieldsCount,
        escapeCsv(r.status),
      ].join(',')
    );
  }
  return lines.join('\n') + '\n';
}
