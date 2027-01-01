import * as path from 'node:path';
import {
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import { buildAbaqusDatFields } from './abaqusDatParser.js';
import { computeElementQualitiesFlat } from './qualityTs.js';
import {
  compactSurfaceMesh,
  extractCellGroupExtrasFlat,
  extractSurfaceAndWireframeFlat,
  mapSurfaceCellIds,
  remapUint32ByUsedSrc,
  toUint32IdArray,
} from './vtkParser.js';

const ABAQUS_EXACT_TO_VTK: Record<string, [number, number]> = {
  MASS: [1, 1], ROTARYI: [1, 1], SPRING1: [1, 1], DASHPOT1: [1, 1], HEATCAP: [1, 1], AC1D1: [1, 1], JOINTC: [1, 1], PC3D: [1, 1],
  SPRINGA: [3, 2], SPRING2: [3, 2], DASHPOTA: [3, 2], DASHPOT2: [3, 2], GAPUNI: [3, 2],
  FRAME2D: [3, 2], FRAME3D: [3, 2], ITSCYL: [3, 2], FLUID2: [3, 2], FP2D2: [3, 2], FP3D2: [3, 2],
  RB2D2: [3, 2], R2D2: [3, 2], RAX2: [3, 2], CONN2D2: [3, 2], CONN3D2: [3, 2],
  GK3D2: [3, 2], GK3D2N: [3, 2], GK2D2: [3, 2], GK2D2N: [3, 2],
  DCC1D2: [3, 2], DCC1D2D: [3, 2],
  MAX1: [3, 2], MGAX1: [3, 2], SFMAX1: [3, 2], SFMGAX1: [3, 2],
  MAX2: [21, 3], MGAX2: [21, 3], SFMAX2: [21, 3], SFMGAX2: [21, 3],
  STRI3: [5, 3], STRI65: [22, 6],
  GK3D4L: [9, 4], GK3D4LN: [9, 4], GKPS4: [9, 4], GKPS4N: [9, 4], GKPE4: [9, 4], GKPE4N: [9, 4], GKAX4: [9, 4], GKAX4N: [9, 4],
  GK3D6L: [9, 6], GK3D6LN: [9, 6], GKPS6: [9, 6], GKPS6N: [9, 6], GKPE6: [9, 6], GKPE6N: [9, 6], GKAX6: [9, 6], GKAX6N: [9, 6],
  DCC2D4: [9, 4], DCC2D4D: [9, 4], DCCAX4: [9, 4], DCCAX4D: [9, 4],
  GK3D6: [13, 6], GK3D6N: [13, 6], GK3D8: [12, 8], GK3D8N: [12, 8],
  GK3D12M: [26, 12], GK3D12MN: [26, 12], GK3D18: [25, 18], GK3D18N: [25, 18],
  DCC3D8: [12, 8], DCC3D8D: [12, 8],
  CCL9: [13, 9], CCL12: [12, 12], CCL18: [26, 18], CCL24: [25, 24],
  CIN3D8: [12, 8], CIN3D12R: [26, 12], CIN3D18R: [25, 18],
  COH2D4P: [9, 6], COHAX4P: [9, 6], COH3D6P: [13, 9], COH3D8P: [12, 12],
};

const ABAQUS_3D_NODE_MAP: Record<number, number> = {
  4: 10, 5: 14, 6: 13, 8: 12, 10: 24, 13: 27, 15: 26, 20: 25, 27: 29,
};

const ABAQUS_2D_NODE_MAP: Record<number, number> = {
  3: 5, 4: 9, 6: 22, 8: 23, 9: 28,
};

export function resolveAbaqusElementType(rawType: string): [number, number] | null {
  const t = rawType.trim().toUpperCase();
  if (!t) return null;
  if (ABAQUS_EXACT_TO_VTK[t]) return ABAQUS_EXACT_TO_VTK[t];

  const m3d = t.match(/^(?:C3D|DC3D|AC3D|Q3D|EMC3D|CIN3D|COH3D|SC)(27|20|15|13|10|8|6|5|4)(?:[A-Z][A-Z0-9]*)?$/);
  if (m3d) {
    const n = parseInt(m3d[1], 10);
    const vt = ABAQUS_3D_NODE_MAP[n];
    if (vt) return [vt, n];
  }

  const m2d = t.match(
    /^(?:CPS|CPEG|CPE|CAX|CGAX|DC2D|DCAX|AC2D|COH2D|COHAX|CINPE|CINPS|CINAX|M3D|R3D|SFM3D|DS|F3D|Q2D|S)(3|4|6|8|9)(?:[A-Z][A-Z0-9]*)?$/
  );
  if (m2d) {
    const n = parseInt(m2d[1], 10);
    const vt = ABAQUS_2D_NODE_MAP[n];
    if (vt) return [vt, n];
  }

  if (/^(?:B22|B32|PIPE22|PIPE32|T2D3|T3D3|DC1D3|SAX2|SAXA2|ELBOW32)[A-Z0-9]*$/.test(t)) {
    return [21, 3];
  }
  if (/^(?:B21|B23|B31|B33|PIPE21|PIPE31|T2D2|T3D2|DC1D2|SAX1|SAXA1|ELBOW31)[A-Z0-9]*$/.test(t)) {
    return [3, 2];
  }
  return null;
}

export function normalizeCollapsedAbaqusCell(vtype: number, nids: number[]): [number, number[]] {
  if (vtype === 23 && nids.length >= 4) {
    const corners: number[] = [];
    for (let i = 0; i < 4; i++) {
      if (!corners.includes(nids[i])) corners.push(nids[i]);
    }
    if (corners.length === 3) return [5, corners];
    return [vtype, nids];
  }
  if (vtype !== 12 && vtype !== 13 && vtype !== 9) return [vtype, nids];
  const unique: number[] = [];
  for (let i = 0; i < nids.length; i++) {
    const id = nids[i];
    if (!unique.includes(id)) unique.push(id);
  }
  if (unique.length === nids.length) return [vtype, nids];
  if (vtype === 12) {
    if (unique.length === 4) return [10, unique];
    if (unique.length === 5) {
      const hexFaces: number[][] = [
        [0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
      ];
      for (const f of hexFaces) {
        const base = f.map((idx) => nids[idx]);
        if (new Set(base).size === 4) {
          const apex = unique.find((u) => !base.includes(u));
          if (apex !== undefined) return [14, [...base, apex]];
        }
      }
      return [14, unique];
    }
    if (unique.length === 6) return [13, unique];
  } else if (vtype === 13) {
    if (unique.length === 4) return [10, unique];
    if (unique.length === 5) {
      const wedgeQuads: number[][] = [[0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]];
      for (const f of wedgeQuads) {
        const base = f.map((idx) => nids[idx]);
        if (new Set(base).size === 4) {
          const apex = unique.find((u) => !base.includes(u));
          if (apex !== undefined) return [14, [...base, apex]];
        }
      }
      return [14, unique];
    }
  } else if (vtype === 9 && unique.length === 3) {
    return [5, unique];
  }
  return [vtype, nids];
}

function inferUserElementVtkType(numNodes: number, coordsDim: number): number {
  const is2d = coordsDim === 2;
  switch (numNodes) {
    case 1: return 1;
    case 2: return 3;
    case 3: return 5;
    case 4: return is2d ? 9 : 10;
    case 5: return 14;
    case 6: return is2d ? 22 : 13;
    case 8: return is2d ? 23 : 12;
    case 9: return 28;
    case 10: return 24;
    case 13: return 27;
    case 15: return 26;
    case 18: return 32;
    case 20: return 25;
    case 27: return 29;
    default: return numNodes >= 3 ? 7 : 3;
  }
}

function parseAbaqusFloat(s: string): number {
  return Number(s.replace(/[dD](?=[+-]?\d)/g, 'e'));
}

const ABAQUS_FACE_NODES: Record<number, Record<string, number[]>> = {
  12: { S1: [0, 1, 2, 3], S2: [4, 5, 6, 7], S3: [0, 1, 5, 4], S4: [1, 2, 6, 5], S5: [2, 3, 7, 6], S6: [3, 0, 4, 7] },
  13: { S1: [0, 1, 2], S2: [3, 4, 5], S3: [0, 1, 4, 3], S4: [1, 2, 5, 4], S5: [2, 0, 3, 5] },
  10: { S1: [0, 1, 2], S2: [0, 1, 3], S3: [1, 2, 3], S4: [2, 0, 3] },
  14: { S1: [0, 1, 2, 3], S2: [0, 1, 4], S3: [1, 2, 4], S4: [2, 3, 4], S5: [3, 0, 4] },
};
ABAQUS_FACE_NODES[25] = ABAQUS_FACE_NODES[12];
ABAQUS_FACE_NODES[29] = ABAQUS_FACE_NODES[12];
ABAQUS_FACE_NODES[26] = ABAQUS_FACE_NODES[13];
ABAQUS_FACE_NODES[24] = ABAQUS_FACE_NODES[10];
ABAQUS_FACE_NODES[27] = ABAQUS_FACE_NODES[14];

function parseKeywordLine(line: string): [string, Record<string, string>] {
  const parts = line
    .slice(1)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const kw = (parts[0] ?? '').toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const eq = parts[i].indexOf('=');
    if (eq !== -1) {
      params[parts[i].slice(0, eq).trim().toUpperCase()] = parts[i].slice(eq + 1).trim();
    } else {
      params[parts[i].toUpperCase()] = 'TRUE';
    }
  }
  return [kw, params];
}

function applyInstanceTransform(
  xyz: [number, number, number],
  trans: [number, number, number],
  rot: number[] | null
): [number, number, number] {
  let x = xyz[0];
  let y = xyz[1];
  let z = xyz[2];
  if (rot && rot.length >= 7) {
    const [x1, y1, z1, x2, y2, z2, angleDeg] = rot;
    let ax = x2 - x1;
    let ay = y2 - y1;
    let az = z2 - z1;
    const norm = Math.hypot(ax, ay, az);
    if (norm > 1e-15 && Math.abs(angleDeg) > 1e-15) {
      ax /= norm;
      ay /= norm;
      az /= norm;
      const theta = (angleDeg * Math.PI) / 180;
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      const vx = x - x1;
      const vy = y - y1;
      const vz = z - z1;
      const cx = ay * vz - az * vy;
      const cy = az * vx - ax * vz;
      const cz = ax * vy - ay * vx;
      const dot = ax * vx + ay * vy + az * vz;
      x = x1 + vx * c + cx * s + ax * dot * (1 - c);
      y = y1 + vy * c + cy * s + ay * dot * (1 - c);
      z = z1 + vz * c + cz * s + az * dot * (1 - c);
    }
  }
  return [x + trans[0], y + trans[1], z + trans[2]];
}

export type IncludeTextResolver = (targetPath: string) => Promise<string | null> | string | null;

async function expandInpLines(
  text: string,
  filePath: string,
  readInclude: IncludeTextResolver | undefined,
  visited: Set<string>,
  depth: number,
  warnings: string[]
): Promise<string[]> {
  const norm = path.normalize(filePath);
  if (visited.has(norm)) {
    warnings.push(`Cyclic *INCLUDE '${path.basename(filePath)}' ignored.`);
    return [];
  }
  const branchVisited = new Set(visited);
  branchVisited.add(norm);
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const stripped = raw.trim();
    if (stripped.startsWith('*')) {
      const [kw, params] = parseKeywordLine(stripped);
      if (kw === 'INCLUDE') {
        const incRaw = (params.INPUT ?? '').trim().replace(/^["']|["']$/g, '');
        if (!incRaw) {
          warnings.push('Encountered *INCLUDE without INPUT filename; skipped.');
          continue;
        }
        if (depth >= 8) {
          warnings.push(`*INCLUDE nesting limit (8) exceeded for '${incRaw}'; skipped.`);
          continue;
        }
        const resolved = path.join(path.dirname(norm), incRaw.replace(/\\/g, '/'));
        const subText = readInclude ? await readInclude(resolved) : null;
        if (subText === null) {
          warnings.push(`External *INCLUDE '${incRaw}' not found; skipped.`);
          continue;
        }
        const subLines = await expandInpLines(
          subText,
          resolved,
          readInclude,
          branchVisited,
          depth + 1,
          warnings
        );
        out.push(...subLines);
        continue;
      }
    }
    out.push(raw);
  }
  return out;
}

/**
 * Pure-TS Zero-Python Abaqus `.inp` deck reader (parts, instances, sets, surfaces, *BOUNDARY/*CLOAD).
 */
export async function parseAbaqusInpText(
  text: string,
  sourcePath: string,
  readInclude?: IncludeTextResolver
): Promise<ParsedDatasetInput> {
  const warnings: string[] = [];
  const lines = await expandInpLines(text, sourcePath, readInclude, new Set(), 0, warnings);

  interface PartBucket {
    nodes: Map<number, [number, number, number]>;
    elements: Array<[number, number, number[], string]>;
    nsets: Map<string, Set<number | string>>;
    elsets: Map<string, Set<number | string>>;
    surfaces: Map<string, { type: string; entries: Array<[string, string]> }>;
  }
  const makeBucket = (): PartBucket => ({
    nodes: new Map(),
    elements: [],
    nsets: new Map(),
    elsets: new Map(),
    surfaces: new Map(),
  });

  const parts = new Map<string, PartBucket>();
  let currentPartName = '__GLOBAL__';
  parts.set(currentPartName, makeBucket());

  const instances: Array<{
    name: string;
    part: string;
    translation: [number, number, number];
    rotation: number[] | null;
  }> = [];
  const materials: Array<{ name: string; E: number | null; nu: number | null }> = [];
  const rawBoundaries: Array<[string, string]> = [];
  const rawCloads: Array<[string, number, number]> = [];
  const unsupportedKws = new Set<string>();
  const userElements = new Map<string, { nodes: number; coords: number }>();

  let i = 0;
  const nLines = lines.length;
  while (i < nLines) {
    let rawLine = lines[i].trim();
    i++;
    if (!rawLine || rawLine.startsWith('**') || !rawLine.startsWith('*')) continue;

    // Join Abaqus multi-line keyword continuations (lines ending with ',')
    while (rawLine.endsWith(',') && i < nLines) {
      const nextTrim = lines[i].trim();
      if (!nextTrim || nextTrim.startsWith('**')) {
        i++;
        continue;
      }
      if (nextTrim.startsWith('*')) break;
      rawLine += ' ' + nextTrim;
      i++;
    }

    const [kw, params] = parseKeywordLine(rawLine);

    if (kw === 'USER ELEMENT') {
      const uType = (params.TYPE ?? '').trim().toUpperCase();
      const uNodes = parseInt(params.NODES ?? '0', 10);
      const uCoords = parseInt(params.COORDINATES ?? '3', 10) || 3;
      if (uType && Number.isFinite(uNodes) && uNodes > 0) {
        userElements.set(uType, { nodes: uNodes, coords: uCoords });
      }
    } else if (kw === 'PART') {
      currentPartName = params.NAME ?? 'PART_1';
      if (!parts.has(currentPartName)) parts.set(currentPartName, makeBucket());
    } else if (kw === 'END PART') {
      currentPartName = '__GLOBAL__';
    } else if (kw === 'ASSEMBLY') {
      currentPartName = '__ASSEMBLY__';
      if (!parts.has(currentPartName)) parts.set(currentPartName, makeBucket());
    } else if (kw === 'END ASSEMBLY') {
      currentPartName = '__GLOBAL__';
    } else if (kw === 'INSTANCE') {
      const instName = params.NAME ?? `INST_${instances.length + 1}`;
      const partRef = params.PART ?? '__GLOBAL__';
      const transLines: number[][] = [];
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        transLines.push(
          dl
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
            .map(parseAbaqusFloat)
        );
      }
      const trans: [number, number, number] =
        transLines.length >= 1 && transLines[0].length >= 3
          ? [transLines[0][0], transLines[0][1], transLines[0][2]]
          : [0, 0, 0];
      const rot = transLines.length >= 2 && transLines[1].length >= 7 ? transLines[1].slice(0, 7) : null;
      instances.push({ name: instName, part: partRef, translation: trans, rotation: rot });
    } else if (kw === 'NODE') {
      const nsetName = params.NSET;
      const target = parts.get(currentPartName)!;
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const vals = dl
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map(parseAbaqusFloat);
        if (vals.length >= 3 && Number.isFinite(vals[0]) && Number.isFinite(vals[1]) && Number.isFinite(vals[2])) {
          const nid = Math.trunc(vals[0]);
          const zVal = vals.length >= 4 && Number.isFinite(vals[3]) ? vals[3] : 0;
          target.nodes.set(nid, [vals[1], vals[2], zVal]);
          if (nsetName) {
            let ns = target.nsets.get(nsetName);
            if (!ns) {
              ns = new Set();
              target.nsets.set(nsetName, ns);
            }
            ns.add(nid);
          }
        }
      }
    } else if (kw === 'ELEMENT') {
      const abqType = (params.TYPE ?? 'C3D4').trim().toUpperCase();
      let resolvedElem = resolveAbaqusElementType(abqType);
      const elsetName = params.ELSET ?? '';
      const target = parts.get(currentPartName)!;

      // Support Abaqus *USER ELEMENT (U1, U2, ..., UEL) via declaration or inferred data-line node count
      if (!resolvedElem && (/^U\d+$/.test(abqType) || abqType === 'UEL' || userElements.has(abqType))) {
        const decl = userElements.get(abqType);
        if (decl) {
          resolvedElem = [inferUserElementVtkType(decl.nodes, decl.coords), decl.nodes];
        } else {
          // Infer node count from first element record (handling comma-continuation lines)
          let probeIdx = i;
          const probeInts: number[] = [];
          while (probeIdx < nLines && !lines[probeIdx].trim().startsWith('*')) {
            const pl = lines[probeIdx].trim();
            probeIdx++;
            if (!pl || pl.startsWith('**')) continue;
            const pvals = pl
              .replace(/,+$/, '')
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
              .map((x) => parseInt(x, 10))
              .filter(Number.isFinite);
            probeInts.push(...pvals);
            if (!pl.endsWith(',') && probeInts.length >= 2) break;
          }
          if (probeInts.length >= 2) {
            const inferredN = probeInts.length - 1;
            let isPlanar2d = target.nodes.size > 0;
            for (const [, xyz] of target.nodes) {
              if (Math.abs(xyz[2]) > 1e-9) {
                isPlanar2d = false;
                break;
              }
            }
            resolvedElem = [inferUserElementVtkType(inferredN, isPlanar2d ? 2 : 3), inferredN];
          }
        }
      }

      if (!resolvedElem) {
        warnings.push(`Unsupported Abaqus element TYPE=${abqType}; skipped.`);
        while (i < nLines && !lines[i].trim().startsWith('*')) i++;
        continue;
      }
      const [vtype, expN] = resolvedElem;
      let bufInts: number[] = [];
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const vals = dl
          .replace(/,+$/, '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => parseInt(x, 10))
          .filter(Number.isFinite);
        bufInts.push(...vals);
        while (bufInts.length >= 1 + expN) {
          const eid = bufInts[0];
          const rawNids = bufInts.slice(1, 1 + expN);
          bufInts = bufInts.slice(1 + expN);
          const [normType, normNids] = normalizeCollapsedAbaqusCell(vtype, rawNids);
          target.elements.push([eid, normType, normNids, elsetName]);
          if (elsetName) {
            let es = target.elsets.get(elsetName);
            if (!es) {
              es = new Set();
              target.elsets.set(elsetName, es);
            }
            es.add(eid);
          }
        }
      }
    } else if (kw === 'NSET' || kw === 'ELSET') {
      const setName = params[kw] ?? 'SET';
      const isGen = 'GENERATE' in params;
      const instRef = (params.INSTANCE ?? '').trim();
      const target = parts.get(currentPartName)!;
      const bucket = kw === 'NSET' ? target.nsets : target.elsets;
      let s = bucket.get(setName);
      if (!s) {
        s = new Set();
        bucket.set(setName, s);
      }
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const toks = dl
          .replace(/,+$/, '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (isGen && toks.length >= 2) {
          const startId = parseInt(toks[0], 10);
          const endId = parseInt(toks[1], 10);
          const step = Math.max(1, toks.length >= 3 ? parseInt(toks[2], 10) : 1);
          for (let v = startId; v <= endId; v += step) {
            s.add(instRef ? `${instRef.toUpperCase()}.${v}` : v);
          }
        } else {
          for (const tok of toks) {
            if (/^\d+$/.test(tok)) {
              s.add(instRef ? `${instRef.toUpperCase()}.${tok}` : parseInt(tok, 10));
            } else if (instRef && !tok.includes('.')) {
              s.add(`${instRef.toUpperCase()}.${tok.toUpperCase()}`);
            }
          }
        }
      }
    } else if (kw === 'SURFACE') {
      const surfName = params.NAME ?? 'SURFACE';
      const surfType = (params.TYPE ?? 'ELEMENT').toUpperCase();
      const target = parts.get(currentPartName)!;
      const entries: Array<[string, string]> = [];
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const toks = dl
          .replace(/,+$/, '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (toks.length > 0) entries.push([toks[0], toks[1] ?? '']);
      }
      target.surfaces.set(surfName, { type: surfType, entries });
    } else if (kw === 'MATERIAL') {
      materials.push({ name: params.NAME ?? 'Material', E: null, nu: null });
    } else if (kw === 'ELASTIC' && materials.length > 0) {
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const vals = dl
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map(parseAbaqusFloat);
        if (vals.length >= 2) {
          materials[materials.length - 1].E = vals[0];
          materials[materials.length - 1].nu = vals[1];
        }
      }
    } else if (kw === 'BOUNDARY') {
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const toks = dl
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (toks.length > 0) {
          rawBoundaries.push([toks[0], toks.length > 1 ? toks.slice(1).join(', ') : 'FIXED']);
        }
      }
    } else if (kw === 'CLOAD') {
      while (i < nLines && !lines[i].trim().startsWith('*')) {
        const dl = lines[i].trim();
        i++;
        if (!dl || dl.startsWith('**')) continue;
        const toks = dl
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (toks.length >= 3) {
          const dof = Math.trunc(parseAbaqusFloat(toks[1]));
          const mag = parseAbaqusFloat(toks[2]);
          if (Number.isFinite(dof) && Number.isFinite(mag)) {
            rawCloads.push([toks[0], dof, mag]);
          } else {
            warnings.push(`Skipped parametric/non-numeric *CLOAD line '${dl}'.`);
          }
        }
      }
    } else if (['EQUATION', 'TIE', 'COUPLING', 'RIGID BODY'].includes(kw)) {
      unsupportedKws.add(kw);
    }
  }

  if (unsupportedKws.size > 0) {
    warnings.push(
      `Abaqus constraint keywords ignored for mesh preview: ${[...unsupportedKws].sort().join(', ')}.`
    );
  }

  const ptsFlat: number[] = [];
  const nodeLabels: number[] = [];
  const cellsList: Array<{ vtype: number; nodes: number[] }> = [];
  const elemLabels: number[] = [];
  const cellElsetIds: number[] = [];
  const cellPartIds: number[] = [];
  const elsetNameToId = new Map<string, number>();
  const groups: FwbGroupMeta[] = [];
  const nodeLookup = new Map<string, number>();
  const nsetLookup = new Map<string, number[]>();
  const elsetLookup = new Map<string, number[]>();
  const elemIdLookup = new Map<string, number>();
  const groupElemIndices = new Map<string, Set<number>>();
  const rawElemSurfaces = new Map<string, Array<[number, string]>>();

  const addMeshBlock = (
    partData: PartBucket,
    partIdx: number,
    instLabel: string,
    trans: [number, number, number] = [0, 0, 0],
    rot: number[] | null = null
  ) => {
    const nidToIdx = new Map<number, number>();
    if (partData.nodes.size > 0) {
      const ptOffset = ptsFlat.length / 3;
      const sortedNids = [...partData.nodes.keys()].sort((a, b) => a - b);
      sortedNids.forEach((nid, idx) => {
        const gidx = ptOffset + idx;
        nidToIdx.set(nid, gidx);
        const [tx, ty, tz] = applyInstanceTransform(partData.nodes.get(nid)!, trans, rot);
        ptsFlat.push(tx, ty, tz);
        nodeLabels.push(nid);
        if (instLabel) nodeLookup.set(`${instLabel.toUpperCase()}.${nid}`, gidx);
        if (!nodeLookup.has(String(nid))) nodeLookup.set(String(nid), gidx);
      });
    }

    const eidToElsetNames = new Map<number, string[]>();
    const eidToElsetId = new Map<number, number>();
    for (const [esName, eids] of partData.elsets.entries()) {
      const fullName = instLabel ? `${instLabel}:${esName}` : esName;
      if (!elsetNameToId.has(fullName)) {
        const fid = elsetNameToId.size + 1;
        elsetNameToId.set(fullName, fid);
        groups.push({
          category: 'ELSET',
          name: fullName,
          kind: 'element',
          familyId: fid,
          fieldName: 'Abaqus_Elset',
        });
      }
      const esId = elsetNameToId.get(fullName)!;
      for (const eid of eids) {
        if (typeof eid === 'number') {
          eidToElsetId.set(eid, esId);
          let arr = eidToElsetNames.get(eid);
          if (!arr) {
            arr = [];
            eidToElsetNames.set(eid, arr);
          }
          arr.push(fullName);
        } else if (typeof eid === 'string' && elemIdLookup.has(eid)) {
          const cidx = elemIdLookup.get(eid)!;
          const gKey = `ELSET|${fullName}`;
          let set = groupElemIndices.get(gKey);
          if (!set) {
            set = new Set();
            groupElemIndices.set(gKey, set);
          }
          set.add(cidx);
          for (const k of [fullName.toUpperCase(), esName.toUpperCase()]) {
            let list = elsetLookup.get(k);
            if (!list) {
              list = [];
              elsetLookup.set(k, list);
            }
            list.push(cidx);
          }
        }
      }
    }

    for (const [nsName, nidSet] of partData.nsets.entries()) {
      const fullNs = instLabel ? `${instLabel}:${nsName}` : nsName;
      const gSet = new Set<number>();
      for (const refN of nidSet) {
        if (typeof refN === 'number') {
          if (nidToIdx.has(refN)) gSet.add(nidToIdx.get(refN)!);
          else if (nodeLookup.has(String(refN))) gSet.add(nodeLookup.get(String(refN))!);
        } else if (nodeLookup.has(refN)) {
          gSet.add(nodeLookup.get(refN)!);
        } else if (nsetLookup.has(refN)) {
          for (const g of nsetLookup.get(refN)!) gSet.add(g);
        }
      }
      const gIndices = [...gSet].sort((a, b) => a - b);
      if (gIndices.length > 0) {
        groups.push({
          category: 'NSET',
          name: fullNs,
          kind: 'node',
          fieldName: null,
          nodeIndices: gIndices,
          count: gIndices.length,
        });
      }
      if (instLabel) {
        nsetLookup.set(`${instLabel.toUpperCase()}.${nsName.toUpperCase()}`, gIndices);
        nsetLookup.set(`${instLabel.toUpperCase()}:${nsName.toUpperCase()}`, gIndices);
      }
      const prev = nsetLookup.get(nsName.toUpperCase()) ?? [];
      nsetLookup.set(nsName.toUpperCase(), [...prev, ...gIndices]);
    }

    const localEidToCell = new Map<number, number>();
    for (const [eid, vtype, nids] of partData.elements) {
      if (!nids.every((n) => nidToIdx.has(n))) continue;
      const mapped = nids.map((n) => nidToIdx.get(n)!);
      const cellIdx = cellsList.length;
      cellsList.push({ vtype, nodes: mapped });
      elemLabels.push(eid);
      localEidToCell.set(eid, cellIdx);
      if (!elemIdLookup.has(String(eid))) elemIdLookup.set(String(eid), cellIdx);
      if (instLabel) elemIdLookup.set(`${instLabel.toUpperCase()}.${eid}`, cellIdx);

      for (const esFull of eidToElsetNames.get(eid) ?? []) {
        const gKey = `ELSET|${esFull}`;
        let set = groupElemIndices.get(gKey);
        if (!set) {
          set = new Set();
          groupElemIndices.set(gKey, set);
        }
        set.add(cellIdx);
        const shortEs = esFull.split(':').pop()!.toUpperCase();
        for (const k of [
          esFull.toUpperCase(),
          instLabel ? `${instLabel.toUpperCase()}.${shortEs}` : shortEs,
        ]) {
          let list = elsetLookup.get(k);
          if (!list) {
            list = [];
            elsetLookup.set(k, list);
          }
          list.push(cellIdx);
        }
      }
      if (instLabel) {
        const pKey = `PART|${instLabel}`;
        let pSet = groupElemIndices.get(pKey);
        if (!pSet) {
          pSet = new Set();
          groupElemIndices.set(pKey, pSet);
        }
        pSet.add(cellIdx);
      }
      cellElsetIds.push(eidToElsetId.get(eid) ?? 0);
      cellPartIds.push(partIdx);
    }

    for (const [sname, sdata] of partData.surfaces.entries()) {
      const fullSn = instLabel && instLabel !== 'ASSEMBLY' ? `${instLabel}:${sname}` : sname;
      if (sdata.type === 'NODE') {
        const sNodes = new Set<number>();
        for (const [ref] of sdata.entries) {
          const rk = instLabel ? `${instLabel.toUpperCase()}.${ref.toUpperCase()}` : ref.toUpperCase();
          if (nsetLookup.has(rk)) for (const v of nsetLookup.get(rk)!) sNodes.add(v);
          else if (nsetLookup.has(ref.toUpperCase())) for (const v of nsetLookup.get(ref.toUpperCase())!) sNodes.add(v);
          else if (/^\d+$/.test(ref) && nidToIdx.has(parseInt(ref, 10))) sNodes.add(nidToIdx.get(parseInt(ref, 10))!);
          else if (nodeLookup.has(ref.toUpperCase())) sNodes.add(nodeLookup.get(ref.toUpperCase())!);
        }
        if (sNodes.size > 0) {
          const sorted = [...sNodes].sort((a, b) => a - b);
          groups.push({ category: 'SURFACE', name: fullSn, kind: 'node', fieldName: null, nodeIndices: sorted, count: sorted.length });
        }
      } else {
        const pairs: Array<[number, string]> = [];
        for (const [ref, ftok] of sdata.entries) {
          const rk = instLabel ? `${instLabel.toUpperCase()}.${ref.toUpperCase()}` : ref.toUpperCase();
          const ru = ref.toUpperCase();
          const cids =
            /^\d+$/.test(ref) && localEidToCell.has(parseInt(ref, 10))
              ? [localEidToCell.get(parseInt(ref, 10))!]
              : elemIdLookup.has(ru)
                ? [elemIdLookup.get(ru)!]
                : elsetLookup.get(rk) ??
                  elsetLookup.get(instLabel ? `${instLabel}:${ref}`.toUpperCase() : ru) ??
                  elsetLookup.get(ru) ??
                  [];
          for (const ci of cids) pairs.push([ci, ftok]);
        }
        if (pairs.length > 0) {
          const prev = rawElemSurfaces.get(fullSn) ?? [];
          prev.push(...pairs);
          rawElemSurfaces.set(fullSn, prev);
        }
      }
    }
  };

  if (instances.length > 0) {
    instances.forEach((inst, idx) => {
      const pdata = parts.get(inst.part);
      if (pdata) {
        addMeshBlock(pdata, idx + 1, inst.name, inst.translation, inst.rotation);
        groups.push({ category: 'PART', name: inst.name, familyId: idx + 1, fieldName: 'Abaqus_Part' });
      }
    });
  }
  const glob = parts.get('__GLOBAL__')!;
  if (glob.nodes.size > 0 || glob.elements.length > 0 || glob.nsets.size > 0 || glob.elsets.size > 0) {
    addMeshBlock(glob, 0, '');
  }
  const assem = parts.get('__ASSEMBLY__');
  if (assem && (assem.nodes.size > 0 || assem.elements.length > 0 || assem.nsets.size > 0 || assem.elsets.size > 0)) {
    addMeshBlock(assem, 0, 'ASSEMBLY');
  }

  let pts: Float32Array = Float32Array.from(ptsFlat);
  const totalNodes = Math.floor(pts.length / 3);
  const resolveTarget = (ref: string): number[] => {
    const k = ref.trim().toUpperCase();
    if (nsetLookup.has(k)) return nsetLookup.get(k)!;
    if (nodeLookup.has(k)) return [nodeLookup.get(k)!];
    return [];
  };

  const bcMarkers: Array<{ xyz: [number, number, number]; label: string }> = [];
  const seenBc = new Set<number>();
  for (const [ref, dofLabel] of rawBoundaries) {
    for (const gidx of resolveTarget(ref)) {
      if (seenBc.has(gidx) || gidx >= totalNodes) continue;
      seenBc.add(gidx);
      bcMarkers.push({
        xyz: [Number(pts[gidx * 3].toFixed(6)), Number(pts[gidx * 3 + 1].toFixed(6)), Number(pts[gidx * 3 + 2].toFixed(6))],
        label: `*BOUNDARY ${ref} (${dofLabel})`,
      });
      if (bcMarkers.length >= 400) break;
    }
    if (bcMarkers.length >= 400) break;
  }

  const loadVecs = new Map<number, [number, number, number]>();
  const loadLabels = new Map<number, string[]>();
  for (const [ref, dof, mag] of rawCloads) {
    for (const gidx of resolveTarget(ref)) {
      if (gidx >= totalNodes) continue;
      let vec = loadVecs.get(gidx);
      if (!vec) {
        vec = [0, 0, 0];
        loadVecs.set(gidx, vec);
      }
      if (dof >= 1 && dof <= 3) vec[dof - 1] += mag;
      const lbl = loadLabels.get(gidx) ?? [];
      lbl.push(`${ref} DOF${dof}=${mag}`);
      loadLabels.set(gidx, lbl);
    }
  }
  const loadMarkers: Array<{ xyz: [number, number, number]; vector: [number, number, number]; label: string }> = [];
  for (const [gidx, vec] of loadVecs.entries()) {
    loadMarkers.push({
      xyz: [Number(pts[gidx * 3].toFixed(6)), Number(pts[gidx * 3 + 1].toFixed(6)), Number(pts[gidx * 3 + 2].toFixed(6))],
      vector: [Number(vec[0].toFixed(6)), Number(vec[1].toFixed(6)), Number(vec[2].toFixed(6))],
      label: `*CLOAD ${(loadLabels.get(gidx) ?? []).join('; ')}`,
    });
    if (loadMarkers.length >= 400) break;
  }

  let totalConnLen = 0;
  for (const c of cellsList) totalConnLen += c.nodes.length;
  const flatConn = new Int32Array(totalConnLen);
  const flatOffsets = new Int32Array(cellsList.length);
  const flatTypes = new Int32Array(cellsList.length);
  let cur = 0;
  for (let ci = 0; ci < cellsList.length; ci++) {
    for (const nid of cellsList[ci].nodes) flatConn[cur++] = nid;
    flatOffsets[ci] = cur;
    flatTypes[ci] = cellsList[ci].vtype;
  }

  const surf = extractSurfaceAndWireframeFlat(flatConn, flatOffsets, flatTypes, cellsList.length);
  for (const grp of groups) {
    const cat = String(grp.category ?? '');
    if (cat === 'ELSET' || cat === 'PART') {
      const cset = groupElemIndices.get(`${cat}|${grp.name}`);
      if (cset) {
        Object.assign(
          grp,
          extractCellGroupExtrasFlat(
            flatTypes,
            flatConn,
            flatOffsets,
            surf.surfaceToCell,
            surf.surfaceVolumePartners,
            cset
          )
        );
      }
    }
  }

  if (rawElemSurfaces.size > 0 && surf.polys.length > 0) {
    const polyFaceLookup = new Map<string, number[]>();
    let pPtr = 0;
    let sIdx = 0;
    while (pPtr < surf.polys.length) {
      const nv = surf.polys[pPtr];
      if (nv <= 0 || pPtr + 1 + nv > surf.polys.length) break;
      const fn: number[] = [];
      for (let k = 1; k <= nv; k++) fn.push(surf.polys[pPtr + k]);
      fn.sort((a, b) => a - b);
      const fk = fn.join(',');
      const arr = polyFaceLookup.get(fk) ?? [];
      arr.push(sIdx);
      polyFaceLookup.set(fk, arr);
      pPtr += 1 + nv;
      sIdx++;
    }
    for (const [sname, pairs] of rawElemSurfaces.entries()) {
      const matched = new Set<number>();
      for (const [ci, rawTok] of pairs) {
        let ftok = rawTok.trim().toUpperCase();
        if (ftok.startsWith('FACE') && /^\d+$/.test(ftok.slice(4))) ftok = `S${ftok.slice(4)}`;
        if (ci < 0 || ci >= cellsList.length) continue;
        const { vtype, nodes } = cellsList[ci];
        const ftbl = ABAQUS_FACE_NODES[vtype];
        if (ftbl && ftbl[ftok]) {
          const loc = ftbl[ftok];
          if (Math.max(...loc) < nodes.length) {
            const key = loc.map((k) => nodes[k]).sort((a, b) => a - b).join(',');
            for (const si of polyFaceLookup.get(key) ?? []) matched.add(si);
          }
        } else if ([5, 9, 22, 23, 28, 34].includes(vtype)) {
          const nc = vtype === 5 || vtype === 22 || vtype === 34 ? 3 : 4;
          const key = nodes.slice(0, nc).sort((a, b) => a - b).join(',');
          for (const si of polyFaceLookup.get(key) ?? []) matched.add(si);
        } else if (!ftok && ftbl) {
          for (const loc of Object.values(ftbl)) {
            if (Math.max(...loc) < nodes.length) {
              const key = loc.map((k) => nodes[k]).sort((a, b) => a - b).join(',');
              for (const si of polyFaceLookup.get(key) ?? []) matched.add(si);
            }
          }
        }
      }
      if (matched.size > 0) {
        const sorted = [...matched].sort((a, b) => a - b);
        groups.push({ category: 'SURFACE', name: sname, kind: 'element', surfaceCellIndices: sorted, count: sorted.length });
      }
    }
  }

  const qRes = computeElementQualitiesFlat(pts, flatConn, flatOffsets, flatTypes, cellsList.length);
  const fields: ParsedFieldInput[] = [];
  if (cellsList.length > 0) {
    const mapArr = (arr: Float32Array): Float32Array => {
      if (surf.surfaceToCell.length === 0) return arr;
      const out = new Float32Array(surf.surfaceToCell.length);
      for (let k = 0; k < surf.surfaceToCell.length; k++) out[k] = arr[surf.surfaceToCell[k]];
      return out;
    };
    fields.push({
      name: 'Abaqus_Elset',
      association: 'cell',
      numComponents: 1,
      componentNames: ['ElsetID'],
      provenance: 'raw',
      data: mapArr(Float32Array.from(cellElsetIds)),
    });
    if (cellPartIds.some((v) => v !== 0)) {
      fields.push({
        name: 'Abaqus_Part',
        association: 'cell',
        numComponents: 1,
        componentNames: ['PartID'],
        provenance: 'raw',
        data: mapArr(Float32Array.from(cellPartIds)),
      });
    }
    fields.push(
      {
        name: 'Quality_SICN',
        association: 'cell',
        numComponents: 1,
        componentNames: ['SICN'],
        provenance: 'derived',
        data: mapArr(qRes.sicn),
      },
      {
        name: 'Quality_AspectRatio',
        association: 'cell',
        numComponents: 1,
        componentNames: ['AspectRatio'],
        provenance: 'derived',
        data: mapArr(qRes.aspectRatio),
      }
    );
  }

  // Automatic Abaqus .inp + .dat (*NODE PRINT / *EL PRINT) ASCII results pairing
  if (readInclude && /\.inp$/i.test(sourcePath)) {
    const datPath = sourcePath.replace(/\.inp$/i, '.dat');
    const datText = await readInclude(datPath);
    if (datText) {
      const datName = datPath.split(/[\\/]/).pop() || 'results.dat';
      const { fields: datFields, attachedNames } = buildAbaqusDatFields(
        datText,
        datName,
        Math.floor(pts.length / 3),
        surf.numSurfaceCells,
        nodeLabels,
        elemLabels,
        surf.surfaceToCell
      );
      if (datFields.length > 0) {
        fields.push(...datFields);
        warnings.unshift(`Attached Abaqus .dat ASCII results (${attachedNames.join(', ')}) from '${datName}'.`);
      }
    }
  }

  let polysOut = surf.polys;
  let linesOut = surf.lines;
  let outGroups = groups;
  let uncompacted: number | null = null;
  let originalNodeIds = toUint32IdArray(nodeLabels);
  const originalCellIds = mapSurfaceCellIds(surf.numSurfaceCells, surf.surfaceToCell, (cid) => elemLabels[cid] ?? cid + 1);
  const compacted = compactSurfaceMesh(pts, polysOut, linesOut, fields, outGroups);
  if (compacted.uncompactedNumPoints !== null) {
    pts = compacted.points;
    polysOut = compacted.polys;
    linesOut = compacted.lines;
    outGroups = compacted.groups ?? outGroups;
    uncompacted = compacted.uncompactedNumPoints;
    originalNodeIds = remapUint32ByUsedSrc(originalNodeIds, compacted.usedSrc);
  }

  const ts: ParsedTimestepInput = {
    index: 0,
    timeValue: 0,
    label: 'Abaqus Input Mesh',
    points: pts,
    polys: polysOut,
    lines: linesOut,
    originalNodeIds,
    originalCellIds,
    numVolumeCells: surf.numVolumeCells,
    numSurfaceCells: surf.numSurfaceCells,
    cellTypesSummary: surf.summary,
    fields,
    metadata: uncompacted !== null ? { uncompactedNumPoints: uncompacted } : {},
  };

  return {
    sourcePath,
    format: 'inp',
    solverHint: 'abaqus',
    groups: outGroups,
    warnings,
    metadata: { materials, qualityStats: qRes.stats, bcMarkers, loadMarkers },
    timesteps: [ts],
  };
}

function parseFortranFormat(fmtLine: string): Array<[number, string, number]> {
  const inner = fmtLine.trim().replace(/^\(|\)$/g, '');
  const items: Array<[number, string, number]> = [];
  const re = /(\d*)([iIeEfFgG])(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    items.push([m[1] ? parseInt(m[1], 10) : 1, m[2].toLowerCase(), parseInt(m[3], 10)]);
  }
  return items;
}

function sliceFortranLine(line: string, spec: Array<[number, string, number]>): string[] {
  const out: string[] = [];
  let pos = 0;
  for (const [cnt, , width] of spec) {
    for (let k = 0; k < cnt; k++) {
      out.push(pos >= line.length ? '' : line.slice(pos, pos + width).trim());
      pos += width;
    }
  }
  return out;
}

const ANSYS_1D_ROUTINES = new Set([3, 4, 8, 10, 14, 44, 116, 180, 188, 189, 288, 289]);
const ANSYS_2D_ROUTINES = new Set([42, 47, 55, 63, 77, 82, 93, 110, 141, 152, 154, 170, 174, 181, 182, 183, 281]);

function inferAnsysVtkCell(nodeIds: number[], etRoutine: number | undefined): [number, number[]] {
  const unique: number[] = [];
  for (const nid of nodeIds) {
    if (nid > 0 && !unique.includes(nid)) unique.push(nid);
  }
  if (etRoutine === 21 || unique.length === 1) return [1, unique.slice(0, 1)];
  if ((etRoutine !== undefined && ANSYS_1D_ROUTINES.has(etRoutine)) || unique.length === 2) {
    if ((etRoutine === 189 || etRoutine === 289) && unique.length >= 3) return [21, unique.slice(0, 3)];
    return [3, unique.slice(0, 2)];
  }
  if (etRoutine !== undefined && ANSYS_2D_ROUTINES.has(etRoutine)) {
    if (unique.length === 3) return [5, unique];
    if (unique.length === 4) return [9, unique];
    if (unique.length === 6) return [22, unique];
    if (unique.length === 8) return [23, unique];
    if (unique.length >= 9) return [28, unique.slice(0, 9)];
  }
  if (unique.length === 3) return [5, unique];
  if (unique.length === 4) return [10, unique];
  if (unique.length === 5) return [14, unique];
  if (unique.length === 6) return [13, unique];
  if (unique.length === 8) return [12, unique];
  if (unique.length === 9) return [28, unique];
  if (unique.length === 10) return [24, unique];
  if (unique.length === 13) return [27, unique];
  if (unique.length === 15) return [26, unique];
  if (unique.length === 18) return [32, unique];
  if (unique.length === 20) return [25, unique];
  if (unique.length === 27) return [29, unique];
  return unique.length >= 3 ? [5, unique.slice(0, 3)] : [3, unique];
}

/**
 * Pure-TS Zero-Python ANSYS `.cdb` / `.dat` ASCII archive reader (NBLOCK, EBLOCK, CMBLOCK, ET, D/F).
 */
export function parseAnsysCdbText(text: string, sourcePath: string): ParsedDatasetInput {
  const lines = text.split(/\r?\n/);
  const nodes = new Map<number, [number, number, number]>();
  const elements: Array<[number, number, number, number, number[]]> = [];
  const etMap = new Map<number, number>();
  const components: FwbGroupMeta[] = [];
  const elemCompMap = new Map<number, number[]>();
  const nodeCompMap = new Map<string, number[]>();
  const rawDBcs: Array<[string, string]> = [];
  const rawFLoads: Array<[string, number, number]> = [];
  const warnings: string[] = [];

  let i = 0;
  const nLines = lines.length;
  while (i < nLines) {
    const line = lines[i].trim();
    i++;
    if (!line || line.startsWith('!') || line.startsWith('/')) continue;
    const upper = line.toUpperCase();

    if (upper.startsWith('ET,')) {
      const parts = line.split(',').map((x) => x.trim());
      if (parts.length >= 3) {
        const tid = parseInt(parts[1], 10);
        const m = parts[2].match(/(\d+)/);
        if (Number.isFinite(tid) && m) etMap.set(tid, parseInt(m[1], 10));
      }
    } else if (upper.startsWith('D,')) {
      const parts = line.split(',').map((x) => x.trim());
      if (parts.length >= 3 && parts[1]) {
        rawDBcs.push([parts[1].toUpperCase(), parts[2] ? parts[2].toUpperCase() : 'ALL']);
      }
    } else if (upper.startsWith('F,')) {
      const parts = line.split(',').map((x) => x.trim());
      if (parts.length >= 4 && parts[1]) {
        const dofIdx = ({ FX: 1, FY: 2, FZ: 3 } as Record<string, number>)[parts[2].toUpperCase()] ?? 0;
        const val = Number(parts[3]);
        if (dofIdx > 0 && Number.isFinite(val)) {
          rawFLoads.push([parts[1].toUpperCase(), dofIdx, val]);
        } else if (dofIdx > 0) {
          warnings.push(`Skipped parametric/non-numeric APDL load '${line}'.`);
        }
      }
    } else if (upper.startsWith('NBLOCK')) {
      const parts = line.split(',').map((x) => x.trim());
      const isSolid = parts.length >= 3 && parts[2].toUpperCase().includes('SOLID');
      const spec = i < nLines && lines[i].trim().startsWith('(') ? parseFortranFormat(lines[i++]) : [];
      while (i < nLines) {
        const nl = lines[i++];
        const stripped = nl.trim();
        if (!stripped) continue;
        if (stripped.startsWith('-1') || stripped.startsWith('N,')) break;
        const toks =
          spec.length > 0 && !stripped.includes(',')
            ? sliceFortranLine(nl, spec)
            : stripped.split(',').map((x) => x.trim()).filter(Boolean);
        if (toks.length === 0) continue;
        const nid = parseInt(toks[0], 10);
        const offset =
          isSolid || (toks.length >= 6 && !toks[1].includes('.') && !toks[2].includes('.')) ? 3 : 1;
        if (toks.length >= offset + 2) {
          nodes.set(nid, [
            parseFloat(toks[offset] || '0'),
            parseFloat(toks[offset + 1] || '0'),
            toks.length > offset + 2 ? parseFloat(toks[offset + 2] || '0') : 0,
          ]);
        }
      }
    } else if (upper.startsWith('EBLOCK')) {
      const parts = line.split(',').map((x) => x.trim());
      const isSolid = parts.length >= 3 && parts[2].toUpperCase().includes('SOLID');
      const spec = i < nLines && lines[i].trim().startsWith('(') ? parseFortranFormat(lines[i++]) : [];
      while (i < nLines) {
        const el = lines[i++];
        const stripped = el.trim();
        if (!stripped) continue;
        if (stripped.startsWith('-1')) break;
        const toks = (
          spec.length > 0 && !stripped.includes(',')
            ? sliceFortranLine(el, spec)
            : stripped.split(',').map((x) => x.trim())
        )
          .filter(Boolean)
          .map((x) => parseInt(x, 10));
        if (toks.length === 0) continue;

        let eid = 0;
        let etId = 1;
        let matId = 1;
        let nids: number[] = [];
        if (isSolid && toks.length >= 11) {
          matId = toks[0];
          etId = toks[1];
          const nNodes = toks[8];
          eid = toks[10];
          nids = toks.slice(11);
          while (nids.length < nNodes && i < nLines) {
            const nxt = lines[i++];
            const more = (
              spec.length > 0 && !nxt.trim().includes(',')
                ? sliceFortranLine(nxt, spec)
                : nxt.split(',').map((x) => x.trim())
            )
              .filter(Boolean)
              .map((x) => parseInt(x, 10));
            nids.push(...more);
          }
          nids = nids.slice(0, nNodes);
        } else if (toks.length >= 6) {
          eid = toks[0];
          etId = toks[1];
          matId = toks[2];
          nids = toks.slice(5);
        } else {
          continue;
        }
        const [vtype, cleanNids] = inferAnsysVtkCell(nids, etMap.get(etId));
        elements.push([eid, matId, etId, vtype, cleanNids]);
      }
    } else if (upper.startsWith('CMBLOCK')) {
      const parts = line.split(',').map((x) => x.trim());
      const cname = parts[1] ?? `CM_${components.length + 1}`;
      const ckind = (parts[2] ?? 'ELEM').toUpperCase();
      const nItems = parts[3] && /^\d+$/.test(parts[3]) ? parseInt(parts[3], 10) : 0;
      const spec = i < nLines && lines[i].trim().startsWith('(') ? parseFortranFormat(lines[i++]) : [];
      const expanded: number[] = [];
      while (i < nLines && (nItems === 0 || expanded.length < nItems)) {
        const cl = lines[i];
        const stripped = cl.trim();
        if (!stripped || stripped.startsWith('!')) {
          i++;
          continue;
        }
        if (
          stripped === '-1' ||
          stripped.startsWith('/') ||
          stripped.startsWith('*') ||
          stripped.startsWith('(') ||
          /^[A-Za-z_][A-Za-z0-9_]*\s*(?:,|$)/.test(stripped)
        ) {
          break;
        }
        i++;
        const toks =
          spec.length > 0 && !stripped.includes(',')
            ? sliceFortranLine(cl, spec).filter(Boolean)
            : stripped.split(',').map((x) => x.trim()).filter(Boolean);
        const parsedInts: number[] = [];
        let bad = false;
        for (const t of toks) {
          if (!/^-?\d+$/.test(t)) {
            bad = true;
            break;
          }
          parsedInts.push(parseInt(t, 10));
        }
        if (bad) {
          i--;
          warnings.push(`Stopped CMBLOCK '${cname}' early at non-integer line: '${stripped}'`);
          break;
        }
        for (const val of parsedInts) {
          if (val < 0 && expanded.length > 0) {
            for (let x = expanded[expanded.length - 1] + 1; x <= -val; x++) expanded.push(x);
          } else if (val > 0) {
            expanded.push(val);
          }
        }
      }
      if (ckind === 'ELEM') {
        const compId = components.filter((g) => g.category === 'ELEM').length + 1;
        components.push({ category: ckind, name: cname, familyId: compId, fieldName: 'ANSYS_Component' });
        for (const eid of expanded) {
          const arr = elemCompMap.get(eid) ?? [];
          arr.push(compId);
          elemCompMap.set(eid, arr);
        }
      } else {
        components.push({ category: ckind, name: cname, fieldName: null });
        if (ckind === 'NODE') nodeCompMap.set(cname.toUpperCase(), expanded);
      }
    }
  }

  const sortedNids = [...nodes.keys()].sort((a, b) => a - b);
  const nidToIdx = new Map<number, number>();
  let pts: Float32Array = new Float32Array(sortedNids.length * 3);
  sortedNids.forEach((nid, idx) => {
    nidToIdx.set(nid, idx);
    const [x, y, z] = nodes.get(nid)!;
    pts[idx * 3] = x;
    pts[idx * 3 + 1] = y;
    pts[idx * 3 + 2] = z;
  });
  const totalNodes = sortedNids.length;

  const resolveNodes = (target: string): number[] => {
    if (nodeCompMap.has(target)) {
      return nodeCompMap.get(target)!.filter((n) => nidToIdx.has(n)).map((n) => nidToIdx.get(n)!);
    }
    if (/^\d+$/.test(target) && nidToIdx.has(parseInt(target, 10))) {
      return [nidToIdx.get(parseInt(target, 10))!];
    }
    return [];
  };

  const bcMarkers: Array<{ xyz: [number, number, number]; label: string }> = [];
  const seenBc = new Set<number>();
  for (const [target, lab] of rawDBcs) {
    for (const gidx of resolveNodes(target)) {
      if (seenBc.has(gidx) || gidx >= totalNodes) continue;
      seenBc.add(gidx);
      bcMarkers.push({
        xyz: [Number(pts[gidx * 3].toFixed(6)), Number(pts[gidx * 3 + 1].toFixed(6)), Number(pts[gidx * 3 + 2].toFixed(6))],
        label: `D ${target} (${lab})`,
      });
      if (bcMarkers.length >= 400) break;
    }
    if (bcMarkers.length >= 400) break;
  }

  const loadVecs = new Map<number, [number, number, number]>();
  const loadLabels = new Map<number, string[]>();
  const dofNames: Record<number, string> = { 1: 'FX', 2: 'FY', 3: 'FZ' };
  for (const [target, dofIdx, val] of rawFLoads) {
    for (const gidx of resolveNodes(target)) {
      if (gidx >= totalNodes) continue;
      let v = loadVecs.get(gidx);
      if (!v) {
        v = [0, 0, 0];
        loadVecs.set(gidx, v);
      }
      v[dofIdx - 1] += val;
      const l = loadLabels.get(gidx) ?? [];
      l.push(`${target} ${dofNames[dofIdx] ?? 'F'}=${val}`);
      loadLabels.set(gidx, l);
    }
  }
  const loadMarkers: Array<{ xyz: [number, number, number]; vector: [number, number, number]; label: string }> = [];
  for (const [gidx, vec] of loadVecs.entries()) {
    loadMarkers.push({
      xyz: [Number(pts[gidx * 3].toFixed(6)), Number(pts[gidx * 3 + 1].toFixed(6)), Number(pts[gidx * 3 + 2].toFixed(6))],
      vector: [Number(vec[0].toFixed(6)), Number(vec[1].toFixed(6)), Number(vec[2].toFixed(6))],
      label: 'F ' + (loadLabels.get(gidx) ?? []).join('; '),
    });
    if (loadMarkers.length >= 400) break;
  }

  for (const comp of components) {
    if (comp.category === 'NODE') {
      const list = [...new Set((nodeCompMap.get(comp.name.toUpperCase()) ?? []).filter((n) => nidToIdx.has(n)).map((n) => nidToIdx.get(n)!))].sort((a, b) => a - b);
      comp.kind = 'node';
      comp.nodeIndices = list;
      comp.count = list.length;
    }
  }

  const validElems = elements.filter(([, , , , nids]) => nids.every((n) => nidToIdx.has(n)));
  let totalConnLen = 0;
  for (const [, , , , nids] of validElems) totalConnLen += nids.length;
  const flatConn = new Int32Array(totalConnLen);
  const flatOffsets = new Int32Array(validElems.length);
  const flatTypes = new Int32Array(validElems.length);
  const matIds = new Float32Array(validElems.length);
  const etIds = new Float32Array(validElems.length);
  const compIds = new Float32Array(validElems.length);
  const elemCompCells = new Map<number, Set<number>>();

  let cur = 0;
  validElems.forEach(([eid, matId, etId, vtype, nids], cellIdx) => {
    for (const n of nids) flatConn[cur++] = nidToIdx.get(n)!;
    flatOffsets[cellIdx] = cur;
    flatTypes[cellIdx] = vtype;
    matIds[cellIdx] = matId;
    etIds[cellIdx] = etId;
    const cids = elemCompMap.get(eid) ?? [];
    compIds[cellIdx] = cids.length > 0 ? cids[cids.length - 1] : 0;
    for (const cid of cids) {
      let s = elemCompCells.get(cid);
      if (!s) {
        s = new Set();
        elemCompCells.set(cid, s);
      }
      s.add(cellIdx);
    }
  });

  const surf = extractSurfaceAndWireframeFlat(flatConn, flatOffsets, flatTypes, validElems.length);
  for (const comp of components) {
    if (comp.category === 'ELEM' && comp.familyId !== undefined) {
      const cset = elemCompCells.get(comp.familyId) ?? new Set<number>();
      Object.assign(
        comp,
        extractCellGroupExtrasFlat(
          flatTypes,
          flatConn,
          flatOffsets,
          surf.surfaceToCell,
          surf.surfaceVolumePartners,
          cset
        )
      );
    }
  }

  const qRes = computeElementQualitiesFlat(pts, flatConn, flatOffsets, flatTypes, validElems.length);
  const fields: ParsedFieldInput[] = [];
  if (validElems.length > 0) {
    const mapArr = (arr: Float32Array): Float32Array => {
      if (surf.surfaceToCell.length === 0) return arr;
      const out = new Float32Array(surf.surfaceToCell.length);
      for (let k = 0; k < surf.surfaceToCell.length; k++) out[k] = arr[surf.surfaceToCell[k]];
      return out;
    };
    fields.push(
      { name: 'ANSYS_MatID', association: 'cell', numComponents: 1, componentNames: ['MatID'], provenance: 'raw', data: mapArr(matIds) },
      { name: 'ANSYS_ElemType', association: 'cell', numComponents: 1, componentNames: ['TypeID'], provenance: 'raw', data: mapArr(etIds) }
    );
    if (compIds.some((v) => v !== 0)) {
      fields.push({ name: 'ANSYS_Component', association: 'cell', numComponents: 1, componentNames: ['ComponentID'], provenance: 'raw', data: mapArr(compIds) });
    }
    fields.push(
      { name: 'Quality_SICN', association: 'cell', numComponents: 1, componentNames: ['SICN'], provenance: 'derived', data: mapArr(qRes.sicn) },
      { name: 'Quality_AspectRatio', association: 'cell', numComponents: 1, componentNames: ['AspectRatio'], provenance: 'derived', data: mapArr(qRes.aspectRatio) }
    );
  }

  let polysOut = surf.polys;
  let linesOut = surf.lines;
  let outGroups = components;
  let uncompacted: number | null = null;
  let originalNodeIds = toUint32IdArray(sortedNids);
  const originalCellIds = mapSurfaceCellIds(surf.numSurfaceCells, surf.surfaceToCell, (cid) => validElems[cid]?.[0] ?? cid + 1);
  const compacted = compactSurfaceMesh(pts, polysOut, linesOut, fields, outGroups);
  if (compacted.uncompactedNumPoints !== null) {
    pts = compacted.points;
    polysOut = compacted.polys;
    linesOut = compacted.lines;
    outGroups = compacted.groups ?? outGroups;
    uncompacted = compacted.uncompactedNumPoints;
    originalNodeIds = remapUint32ByUsedSrc(originalNodeIds, compacted.usedSrc);
  }

  const ts: ParsedTimestepInput = {
    index: 0,
    timeValue: 0,
    label: 'ANSYS CDB Mesh',
    points: pts,
    polys: polysOut,
    lines: linesOut,
    originalNodeIds,
    originalCellIds,
    numVolumeCells: surf.numVolumeCells,
    numSurfaceCells: surf.numSurfaceCells,
    cellTypesSummary: surf.summary,
    fields,
    metadata: uncompacted !== null ? { uncompactedNumPoints: uncompacted } : {},
  };

  return {
    sourcePath,
    format: 'cdb',
    solverHint: 'ansys',
    groups: outGroups,
    warnings,
    metadata: { elementTypes: Object.fromEntries(etMap), qualityStats: qRes.stats, bcMarkers, loadMarkers },
    timesteps: [ts],
  };
}
