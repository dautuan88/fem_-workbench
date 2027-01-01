import * as path from 'node:path';
import {
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import { computeElementQualitiesFlat } from './qualityTs.js';
import {
  compactPointFieldsWithSource,
  compactSurfaceMesh,
  computeVonMisesFromBuffer,
  extractSurfaceAndWireframeFlat,
  mapSurfaceCellIds,
  remapUint32ByUsedSrc,
  toUint32IdArray,
} from './vtkParser.js';

interface ZsetElementSpec {
  vtkType: number;
  numNodes: number;
  /** Permutation: vtkNode[i] = zsetNode[perm[i]] (Muscat/ZsetTools convention). */
  perm?: number[];
  /** Number of Gauss integration points used in .integ files. */
  ngp: number;
}

const PERM_BAR3 = [0, 2, 1];
const PERM_TRI6 = [0, 2, 4, 1, 3, 5];
const PERM_QUAD8 = [0, 2, 4, 6, 1, 3, 5, 7];
const PERM_TET10 = [2, 0, 1, 9, 5, 3, 4, 8, 6, 7];
const PERM_PYR13 = [0, 2, 4, 6, 12, 1, 3, 5, 7, 8, 9, 10, 11];
const PERM_WEDGE15 = [0, 2, 4, 9, 11, 13, 1, 3, 5, 10, 12, 14, 6, 7, 8];
const PERM_HEX20 = [0, 2, 4, 6, 12, 14, 16, 18, 1, 3, 5, 7, 13, 15, 17, 19, 8, 9, 10, 11];

/**
 * Exact Z-set -> VTK element type, node permutation, and integration point table
 * verified against Safran Muscat (ZsetTools.py / ZsetCatalog.py).
 */
const ZSET_ELEMENT_SPECS: Record<string, ZsetElementSpec> = {
  // 0D / 1D
  l2d1: { vtkType: 1, numNodes: 1, ngp: 1 },
  l2d2: { vtkType: 3, numNodes: 2, ngp: 2 },
  l3d2: { vtkType: 3, numNodes: 2, ngp: 2 },
  line: { vtkType: 3, numNodes: 2, ngp: 2 },
  l2d3: { vtkType: 21, numNodes: 3, perm: PERM_BAR3, ngp: 3 },
  l3d3: { vtkType: 21, numNodes: 3, perm: PERM_BAR3, ngp: 3 },
  quad: { vtkType: 21, numNodes: 3, perm: PERM_BAR3, ngp: 3 },
  // 2D triangles & shells
  t3: { vtkType: 5, numNodes: 3, ngp: 1 },
  c2d3: { vtkType: 5, numNodes: 3, ngp: 1 },
  cax3: { vtkType: 5, numNodes: 3, ngp: 1 },
  s3d3: { vtkType: 5, numNodes: 3, ngp: 1 },
  s3d3r: { vtkType: 5, numNodes: 3, ngp: 1 },
  t6: { vtkType: 22, numNodes: 6, perm: PERM_TRI6, ngp: 3 },
  c2d6: { vtkType: 22, numNodes: 6, perm: PERM_TRI6, ngp: 3 },
  cax6: { vtkType: 22, numNodes: 6, perm: PERM_TRI6, ngp: 3 },
  s3d6: { vtkType: 22, numNodes: 6, perm: PERM_TRI6, ngp: 3 },
  // 2D quads & shells
  q4: { vtkType: 9, numNodes: 4, ngp: 4 },
  quad4: { vtkType: 9, numNodes: 4, ngp: 4 },
  c2d4: { vtkType: 9, numNodes: 4, ngp: 4 },
  c2d4r: { vtkType: 9, numNodes: 4, ngp: 1 },
  cax4: { vtkType: 9, numNodes: 4, ngp: 4 },
  cax4r: { vtkType: 9, numNodes: 4, ngp: 1 },
  s3d4: { vtkType: 9, numNodes: 4, ngp: 4 },
  s3d4r: { vtkType: 9, numNodes: 4, ngp: 1 },
  q8: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 9 },
  c2d8: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 9 },
  c2d8r: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 4 },
  cax8: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 9 },
  cax8r: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 4 },
  s3d8: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 9 },
  s3d8r: { vtkType: 23, numNodes: 8, perm: PERM_QUAD8, ngp: 4 },
  // 3D linear solids
  c3d4: { vtkType: 10, numNodes: 4, ngp: 1 },
  c3d4r: { vtkType: 10, numNodes: 4, ngp: 1 },
  c3d5: { vtkType: 14, numNodes: 5, ngp: 5 },
  c3d6: { vtkType: 13, numNodes: 6, ngp: 6 },
  c3d6r: { vtkType: 13, numNodes: 6, ngp: 2 },
  c3d8: { vtkType: 12, numNodes: 8, ngp: 8 },
  c3d8r: { vtkType: 12, numNodes: 8, ngp: 1 },
  // 3D quadratic solids
  c3d10: { vtkType: 24, numNodes: 10, perm: PERM_TET10, ngp: 4 },
  c3d10r: { vtkType: 24, numNodes: 10, perm: PERM_TET10, ngp: 4 },
  c3d10_4: { vtkType: 24, numNodes: 10, perm: PERM_TET10, ngp: 4 },
  c3d13: { vtkType: 27, numNodes: 13, perm: PERM_PYR13, ngp: 5 },
  c3d15: { vtkType: 26, numNodes: 15, perm: PERM_WEDGE15, ngp: 6 },
  c3d15r: { vtkType: 26, numNodes: 15, perm: PERM_WEDGE15, ngp: 6 },
  c3d20: { vtkType: 25, numNodes: 20, perm: PERM_HEX20, ngp: 27 },
  c3d20r: { vtkType: 25, numNodes: 20, perm: PERM_HEX20, ngp: 8 },
};

const ZSET_INP_4STAR_RE = /^[ \t]*\*{4}(?:calcul|simulate|mesh|post_processing)\b/im;
const ZSET_INP_RE =
  /^[ \t]*(?:\*{4}(?:calcul|simulate|mesh|post_processing)\b|\*{3}(?:geometry|mesh|behavior|behaviour|material|bc|resolution|output|table)\b)/im;

/**
 * Sniff whether an `.inp` file is a Z-set (ZéBuLoN) input deck rather than an Abaqus `.inp` deck.
 * Z-set decks use 3- or 4-star keywords (`****calcul`, `***mesh`, `****simulate`), whereas Abaqus uses 1-star (`*NODE`).
 */
export function isZsetInpText(text: string): boolean {
  const sample = text.slice(0, 8000);
  // Standard Abaqus decks contain *NODE / *ELEMENT / *PART; require explicit 4-star Z-set header if present
  // so Abaqus decorative `***MATERIAL` comments never false-positive.
  if (/^[ \t]*\*(?:NODE|ELEMENT|HEADING|PART)\b/im.test(sample)) {
    return ZSET_INP_4STAR_RE.test(sample);
  }
  return ZSET_INP_RE.test(sample);
}

export interface ZsetGeofParsedInternal {
  dataset: ParsedDatasetInput;
  nbNodes: number;
  nbElements: number;
  ipPerElement: Int32Array;
  surfaceToCell: Uint32Array;
  usedSrc?: Uint32Array;
  basePolys: Uint32Array;
  baseLines: Uint32Array;
  basePoints: Float32Array;
  baseGroups?: FwbGroupMeta[];
  baseSummary: Record<string, number>;
  numSurfaceCells: number;
  numVolumeCells: number;
  uncompactedNumPoints: number | null;
}

function stripZsetComment(line: string, commentChar = '%'): string {
  const idx = line.indexOf(commentChar);
  return (idx >= 0 ? line.slice(0, idx) : line).trim();
}

function lookupZsetElement(rawType: string): ZsetElementSpec | null {
  const key = rawType.toLowerCase();
  if (key in ZSET_ELEMENT_SPECS) return ZSET_ELEMENT_SPECS[key];
  // Strip common Z-set integration / thermal / axisymmetric suffixes (_th, _axi, _dp, _cp, etc.)
  const base = key.replace(/(?:_th|_axi|_dp|_cp|_3d|_2d|_m|_t|_l)$/i, '');
  if (base in ZSET_ELEMENT_SPECS) return ZSET_ELEMENT_SPECS[base];
  return null;
}

/**
 * Parse a Z-set `.geof` ASCII mesh file into FEM Workbench's `ParsedDatasetInput`
 * (plus internal mapping metadata for `.ut`/`.node`/`.ctnod`/`.integ` results).
 */
export function parseZsetGeofInternal(text: string, sourcePath: string): ZsetGeofParsedInternal {
  const lines = text.split(/\r?\n/);
  const warnings: string[] = [];

  let i = 0;
  let nbNodes = 0;
  let dim = 3;
  const nodeIdToIdx = new Map<number, number>();
  const nodeLabels: number[] = [];
  let points = new Float32Array(0);

  let nbElements = 0;
  const elemIdToIdx = new Map<number, number>();
  const elemLabels: number[] = [];
  const connList: number[] = [];
  const offsetsList: number[] = [];
  const typesList: number[] = [];
  const ipList: number[] = [];

  const nsets = new Map<string, number[]>();
  const elsets = new Map<string, number[]>();
  const fasets = new Map<string, number[][]>();
  const lisets = new Map<string, number[][]>();

  const nextCleanLine = (): string | null => {
    while (i < lines.length) {
      const s = stripZsetComment(lines[i++], '%');
      if (s.length > 0) return s;
    }
    return null;
  };

  let curLine = nextCleanLine();
  while (curLine !== null) {
    const lower = curLine.toLowerCase();

    if (lower.startsWith('***return') || lower.startsWith('****return')) {
      break;
    }

    if (lower.startsWith('**node')) {
      const parts = curLine.split(/\s+/);
      const headerLine = parts.length >= 3 ? parts.slice(1) : (nextCleanLine() ?? '').split(/\s+/);
      nbNodes = Math.max(0, Number.parseInt(headerLine[0] ?? '0', 10) || 0);
      dim = Math.max(1, Number.parseInt(headerLine[1] ?? '3', 10) || 3);
      points = new Float32Array(nbNodes * 3);
      let readCount = 0;
      let interrupted: string | null = null;
      while (readCount < nbNodes) {
        const ln = nextCleanLine();
        if (ln === null || ln.startsWith('*')) {
          interrupted = ln;
          break;
        }
        const tok = ln.split(/\s+/);
        if (tok.length < 3) continue;
        const nid = Number.parseInt(tok[0], 10);
        const x = Number.parseFloat(tok[1]);
        const y = Number.parseFloat(tok[2]);
        const z = dim >= 3 && tok.length >= 4 ? Number.parseFloat(tok[3]) : 0;
        nodeIdToIdx.set(nid, readCount);
        nodeLabels.push(nid);
        points[readCount * 3] = Number.isFinite(x) ? x : 0;
        points[readCount * 3 + 1] = Number.isFinite(y) ? y : 0;
        points[readCount * 3 + 2] = Number.isFinite(z) ? z : 0;
        readCount++;
      }
      if (readCount !== nbNodes) {
        nbNodes = readCount;
        points = points.subarray(0, readCount * 3);
      }
      curLine = interrupted !== null ? interrupted : nextCleanLine();
      continue;
    }

    if (lower.startsWith('**element')) {
      const parts = curLine.split(/\s+/);
      const countTok = parts.length >= 2 ? parts[1] : (nextCleanLine() ?? '0').split(/\s+/)[0];
      nbElements = Math.max(0, Number.parseInt(countTok ?? '0', 10) || 0);
      const unknownTypes = new Set<string>();
      let readCount = 0;
      let interrupted: string | null = null;
      while (readCount < nbElements) {
        const ln = nextCleanLine();
        if (ln === null || ln.startsWith('*')) {
          interrupted = ln;
          break;
        }
        const tok = ln.split(/\s+/);
        if (tok.length < 3) continue;
        const eid = Number.parseInt(tok[0], 10);
        const rawType = tok[1];
        const spec = lookupZsetElement(rawType);
        const nodeToks = tok.slice(2);
        // Handle multi-line element connectivity if wrapped
        while (spec && nodeToks.length < spec.numNodes) {
          const cont = nextCleanLine();
          if (cont === null || cont.startsWith('*')) {
            interrupted = cont;
            break;
          }
          nodeToks.push(...cont.split(/\s+/));
        }
        if (interrupted !== null) break;
        if (!spec) {
          unknownTypes.add(rawType);
          readCount++;
          continue;
        }
        const mapped: number[] = [];
        let valid = true;
        for (let k = 0; k < spec.numNodes; k++) {
          const rawId = Number.parseInt(nodeToks[k] ?? '', 10);
          const idx = nodeIdToIdx.get(rawId);
          if (idx === undefined) {
            valid = false;
            break;
          }
          mapped.push(idx);
        }
        if (!valid) {
          readCount++;
          continue;
        }
        const elemIdx = typesList.length;
        elemIdToIdx.set(eid, elemIdx);
        elemLabels.push(eid);
        if (spec.perm) {
          for (let k = 0; k < spec.numNodes; k++) {
            connList.push(mapped[spec.perm[k]]);
          }
        } else {
          for (let k = 0; k < spec.numNodes; k++) {
            connList.push(mapped[k]);
          }
        }
        offsetsList.push(connList.length);
        typesList.push(spec.vtkType);
        ipList.push(spec.ngp);
        readCount++;
        if (interrupted !== null) break;
      }
      if (unknownTypes.size > 0) {
        warnings.push(`Z-set .geof: skipped unsupported element type(s): ${[...unknownTypes].join(', ')}`);
      }
      nbElements = typesList.length;
      curLine = interrupted !== null ? interrupted : nextCleanLine();
      continue;
    }

    if (lower.startsWith('**nset')) {
      const name = curLine.slice(6).trim() || `nset_${nsets.size + 1}`;
      const ids: number[] = [];
      let ln = nextCleanLine();
      while (ln !== null && !ln.startsWith('*')) {
        for (const t of ln.split(/\s+/)) {
          const id = Number.parseInt(t, 10);
          if (Number.isFinite(id)) {
            const idx = nodeIdToIdx.get(id);
            if (idx !== undefined) ids.push(idx);
          }
        }
        ln = nextCleanLine();
      }
      if (ids.length > 0) nsets.set(name, ids);
      curLine = ln;
      continue;
    }

    if (lower.startsWith('**elset')) {
      const name = curLine.slice(7).trim() || `elset_${elsets.size + 1}`;
      const ids: number[] = [];
      let ln = nextCleanLine();
      while (ln !== null && !ln.startsWith('*')) {
        for (const t of ln.split(/\s+/)) {
          const id = Number.parseInt(t, 10);
          if (Number.isFinite(id)) {
            const idx = elemIdToIdx.get(id);
            if (idx !== undefined) ids.push(idx);
          }
        }
        ln = nextCleanLine();
      }
      if (ids.length > 0) elsets.set(name, ids);
      curLine = ln;
      continue;
    }

    if (lower.startsWith('**faset')) {
      const name = curLine.slice(7).trim() || `faset_${fasets.size + 1}`;
      const faces: number[][] = [];
      let ln = nextCleanLine();
      while (ln !== null && !ln.startsWith('*')) {
        const tok = ln.split(/\s+/);
        if (tok.length >= 4) {
          const spec = lookupZsetElement(tok[0]);
          const rawNodes = tok.slice(1).map((t) => nodeIdToIdx.get(Number.parseInt(t, 10)));
          if (rawNodes.every((v): v is number => v !== undefined)) {
            if (spec?.perm && rawNodes.length >= spec.numNodes) {
              const corners = spec.vtkType === 22 ? 3 : spec.vtkType === 23 ? 4 : rawNodes.length;
              faces.push(spec.perm.slice(0, corners).map((p) => rawNodes[p]));
            } else {
              faces.push(rawNodes);
            }
          }
        }
        ln = nextCleanLine();
      }
      if (faces.length > 0) fasets.set(name, faces);
      curLine = ln;
      continue;
    }

    if (lower.startsWith('**liset')) {
      const name = curLine.slice(7).trim() || `liset_${lisets.size + 1}`;
      const segs: number[][] = [];
      let ln = nextCleanLine();
      while (ln !== null && !ln.startsWith('*')) {
        const tok = ln.split(/\s+/);
        if (tok.length >= 3) {
          const rawNodes = tok.slice(1).map((t) => nodeIdToIdx.get(Number.parseInt(t, 10)));
          if (rawNodes.every((v): v is number => v !== undefined)) {
            segs.push([rawNodes[0], rawNodes[rawNodes.length - 1]]);
          }
        }
        ln = nextCleanLine();
      }
      if (segs.length > 0) lisets.set(name, segs);
      curLine = ln;
      continue;
    }

    curLine = nextCleanLine();
  }

  const conn = new Uint32Array(connList);
  const offsets = new Uint32Array(offsetsList);
  const types = new Uint8Array(typesList);
  const ipPerElement = new Int32Array(ipList);

  const extracted = extractSurfaceAndWireframeFlat(conn, offsets, types, types.length);
  const fields: ParsedFieldInput[] = [];

  // Compute element quality on surface-mapped cells for immediate mesh inspection
  if (extracted.numSurfaceCells > 0 && types.length > 0) {
    const q = computeElementQualitiesFlat(points, conn, offsets, types, types.length);
    const surfAr = new Float32Array(extracted.numSurfaceCells);
    for (let s = 0; s < extracted.numSurfaceCells; s++) {
      surfAr[s] = q.aspectRatio[extracted.surfaceToCell[s]] ?? 1;
    }
    fields.push({
      name: 'Quality_AspectRatio',
      association: 'cell',
      provenance: 'derived',
      numComponents: 1,
      componentNames: ['AspectRatio'],
      data: surfAr,
    });
  }

  // Build FEM Workbench groups (elset, nset, faset, liset)
  const groups: FwbGroupMeta[] = [];
  const surfByCell = new Map<number, number[]>();
  for (let s = 0; s < extracted.surfaceToCell.length; s++) {
    const c = extracted.surfaceToCell[s];
    let arr = surfByCell.get(c);
    if (!arr) {
      arr = [];
      surfByCell.set(c, arr);
    }
    arr.push(s);
  }
  for (const [name, elemIndices] of elsets) {
    const surfIndices: number[] = [];
    for (const c of elemIndices) {
      const sArr = surfByCell.get(c);
      if (sArr) surfIndices.push(...sArr);
    }
    if (surfIndices.length > 0) {
      groups.push({
        category: 'Element Set',
        name,
        kind: 'element',
        surfaceCellIndices: surfIndices,
        count: surfIndices.length,
      });
    }
  }
  for (const [name, nodeIndices] of nsets) {
    groups.push({
      category: 'Node Set',
      name,
      kind: 'node',
      nodeIndices,
      count: nodeIndices.length,
    });
  }
  for (const [name, faces] of fasets) {
    const nodeSet = new Set<number>();
    for (const f of faces) {
      for (const n of f) nodeSet.add(n);
    }
    if (nodeSet.size > 0) {
      const arr = [...nodeSet];
      groups.push({
        category: 'Face Set',
        name: `faset:${name}`,
        kind: 'node',
        nodeIndices: arr,
        count: arr.length,
      });
    }
  }
  for (const [name, segs] of lisets) {
    const nodeSet = new Set<number>();
    for (const s of segs) {
      for (const n of s) nodeSet.add(n);
    }
    if (nodeSet.size > 0) {
      const arr = [...nodeSet];
      groups.push({
        category: 'Line Set',
        name: `liset:${name}`,
        kind: 'node',
        nodeIndices: arr,
        count: arr.length,
      });
    }
  }

  const compacted = compactSurfaceMesh(
    points,
    extracted.polys,
    extracted.lines,
    fields,
    groups.length > 0 ? groups : undefined
  );
  const originalNodeIds = remapUint32ByUsedSrc(toUint32IdArray(nodeLabels), compacted.usedSrc);
  const originalCellIds = mapSurfaceCellIds(extracted.numSurfaceCells, extracted.surfaceToCell, (cid) => elemLabels[cid] ?? cid + 1);

  const timestep: ParsedTimestepInput = {
    index: 0,
    timeValue: 0,
    label: 'Mesh (.geof)',
    points: compacted.points,
    polys: compacted.polys,
    lines: compacted.lines,
    originalNodeIds,
    originalCellIds,
    numSurfaceCells: extracted.numSurfaceCells,
    numVolumeCells: extracted.numVolumeCells,
    cellTypesSummary: extracted.summary,
    fields,
    metadata: compacted.uncompactedNumPoints !== null ? { uncompactedNumPoints: compacted.uncompactedNumPoints } : {},
  };

  const dataset: ParsedDatasetInput = {
    format: 'geof',
    solverHint: 'zset',
    sourcePath,
    groups: compacted.groups,
    timesteps: [timestep],
    warnings: warnings.length > 0 ? warnings : undefined,
  };

  return {
    dataset,
    nbNodes,
    nbElements,
    ipPerElement,
    surfaceToCell: extracted.surfaceToCell,
    usedSrc: compacted.usedSrc,
    basePolys: compacted.polys,
    baseLines: compacted.lines,
    basePoints: compacted.points,
    baseGroups: compacted.groups,
    baseSummary: extracted.summary,
    numSurfaceCells: extracted.numSurfaceCells,
    numVolumeCells: extracted.numVolumeCells,
    uncompactedNumPoints: compacted.uncompactedNumPoints,
  };
}

export function parseZsetGeofText(text: string, sourcePath: string): ParsedDatasetInput {
  return parseZsetGeofInternal(text, sourcePath).dataset;
}

export interface ZsetUtHeader {
  meshFile: string;
  nodeVars: string[];
  integVars: string[];
  elementVars: string[];
  times: number[];
}

export function parseZsetUtHeader(utText: string): ZsetUtHeader {
  let meshFile = '';
  let nodeVars: string[] = [];
  let integVars: string[] = [];
  let elementVars: string[] = [];
  const times: number[] = [];

  const lines = utText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = stripZsetComment(lines[i], '#');
    if (!ln) continue;
    const lower = ln.toLowerCase();
    if (lower.startsWith('**meshfile')) {
      const tok = ln.split(/\s+/);
      if (tok.length >= 2) {
        meshFile = tok.slice(1).join(' ').trim();
      } else {
        while (i + 1 < lines.length) {
          const next = stripZsetComment(lines[++i], '#');
          if (next) {
            meshFile = next;
            break;
          }
        }
      }
      continue;
    }
    if (lower.startsWith('**node')) {
      nodeVars = ln.split(/\s+/).slice(1);
      continue;
    }
    if (lower.startsWith('**integ')) {
      integVars = ln.split(/\s+/).slice(1);
      continue;
    }
    if (lower.startsWith('**element')) {
      elementVars = ln.split(/\s+/).slice(1);
      continue;
    }
    const tok = ln.split(/\s+/);
    if (tok.length >= 5) {
      const tVal = Number.parseFloat(tok[4]);
      if (Number.isFinite(tVal)) {
        times.push(tVal);
      }
    }
  }
  return { meshFile, nodeVars, integVars, elementVars, times };
}

interface ZsetBinaryLayout {
  bytesPerValue: 4 | 8;
  littleEndian: boolean;
}

function detectZsetBinaryLayout(bytes: Uint8Array, expectedValues: number): ZsetBinaryLayout {
  const bytesPerValue: 4 | 8 = expectedValues > 0 && bytes.byteLength === expectedValues * 8 ? 8 : 4;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleCount = Math.min(256, Math.floor(bytes.byteLength / bytesPerValue));
  let beBad = 0;
  let leBad = 0;
  for (let i = 0; i < sampleCount; i++) {
    const off = i * bytesPerValue;
    const beVal = bytesPerValue === 8 ? view.getFloat64(off, false) : view.getFloat32(off, false);
    const leVal = bytesPerValue === 8 ? view.getFloat64(off, true) : view.getFloat32(off, true);
    if (!Number.isFinite(beVal) || (beVal !== 0 && (Math.abs(beVal) > 1e25 || Math.abs(beVal) < 1e-25))) {
      beBad++;
    }
    if (!Number.isFinite(leVal) || (leVal !== 0 && (Math.abs(leVal) > 1e25 || Math.abs(leVal) < 1e-25))) {
      leBad++;
    }
  }
  const littleEndian = sampleCount > 0 && beBad > sampleCount * 0.2 && leBad < beBad * 0.25;
  return { bytesPerValue, littleEndian };
}

function readZsetFloatSlice(
  bytes: Uint8Array,
  valueOffset: number,
  count: number,
  layout: ZsetBinaryLayout
): Float32Array {
  const out = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const step = layout.bytesPerValue;
  const maxVals = Math.floor(bytes.byteLength / step);
  const safeCount = Math.min(count, Math.max(0, maxVals - valueOffset));
  for (let k = 0; k < safeCount; k++) {
    const byteOff = (valueOffset + k) * step;
    out[k] = step === 8 ? view.getFloat64(byteOff, layout.littleEndian) : view.getFloat32(byteOff, layout.littleEndian);
  }
  return out;
}

function appendDerivedZsetTensorsAndVectors(
  fields: ParsedFieldInput[],
  scalarMap: Map<string, Float32Array>,
  association: 'point' | 'cell',
  count: number
): void {
  // Combine U1/U2/(U3) -> 3-component displacement vector U (enables 3D Warp / Deformed Shape)
  const u1 = scalarMap.get('u1');
  const u2 = scalarMap.get('u2');
  const u3 = scalarMap.get('u3');
  if (association === 'point' && (u1 || u2 || u3)) {
    const vec = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      vec[i * 3] = u1 ? u1[i] : 0;
      vec[i * 3 + 1] = u2 ? u2[i] : 0;
      vec[i * 3 + 2] = u3 ? u3[i] : 0;
    }
    fields.unshift({
      name: 'U',
      association: 'point',
      provenance: 'raw',
      numComponents: 3,
      componentNames: ['U1', 'U2', 'U3'],
      data: vec,
    });
  }

  // Combine symmetric 6-component stress & strain tensors (sig11..sig31 -> SIG, eto11..eto31 -> ETO)
  const tensorPrefixes: Array<{ prefix: string; outName: string }> = [
    { prefix: 'sig', outName: 'SIG' },
    { prefix: 'eto', outName: 'ETO' },
    { prefix: 'ein', outName: 'EIN' },
  ];
  for (const { prefix, outName } of tensorPrefixes) {
    const s11 = scalarMap.get(`${prefix}11`);
    const s22 = scalarMap.get(`${prefix}22`);
    const s33 = scalarMap.get(`${prefix}33`);
    const s12 = scalarMap.get(`${prefix}12`);
    const s23 = scalarMap.get(`${prefix}23`);
    const s31 = scalarMap.get(`${prefix}31`) ?? scalarMap.get(`${prefix}13`);
    if (s11 && s22 && s33 && s12) {
      const tBuf = new Float32Array(count * 6);
      for (let i = 0; i < count; i++) {
        tBuf[i * 6] = s11[i];
        tBuf[i * 6 + 1] = s22[i];
        tBuf[i * 6 + 2] = s33[i];
        tBuf[i * 6 + 3] = s12[i];
        tBuf[i * 6 + 4] = s23 ? s23[i] : 0;
        tBuf[i * 6 + 5] = s31 ? s31[i] : 0;
      }
      fields.push({
        name: outName,
        association,
        provenance: 'raw',
        numComponents: 6,
        componentNames: ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'],
        data: tBuf,
      });
      if (outName === 'SIG') {
        const vm = computeVonMisesFromBuffer(tBuf, 6, ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'], 'auto');
        fields.push({
          name: 'SIG_VonMises',
          association,
          provenance: 'derived',
          numComponents: 1,
          componentNames: ['VonMises'],
          data: vm,
        });
      }
    }
  }
}

/**
 * Parse a Z-set `.ut` / `.utp` multi-timestep result manifest together with its companion
 * `.geof` mesh and binary big-endian float32 `.node`, `.ctnod`, and/or `.integ` result files.
 */
export async function parseZsetUtDataset(
  utText: string,
  utPath: string,
  readBinary: (targetPath: string) => Promise<Uint8Array | null>,
  readText: (targetPath: string) => Promise<string | null>
): Promise<ParsedDatasetInput> {
  const header = parseZsetUtHeader(utText);
  const utDir = path.dirname(utPath);
  const isParallel = utPath.toLowerCase().endsWith('.utp');
  const postfix = isParallel ? 'p' : '';
  const basePath = utPath.replace(/\.utp?$/i, '');

  const meshRel = header.meshFile || `${path.basename(basePath)}.geof`;
  const meshPath = path.isAbsolute(meshRel) ? meshRel : path.resolve(utDir, meshRel);
  const geofText = await readText(meshPath);
  if (!geofText) {
    throw new Error(
      `Z-set .ut file '${path.basename(utPath)}' references mesh '${meshRel}', which could not be read at '${meshPath}'.`
    );
  }

  const geof = parseZsetGeofInternal(geofText, meshPath);
  const warnings = [...(geof.dataset.warnings ?? [])];

  const nodeBytes = header.nodeVars.length > 0 ? await readBinary(`${basePath}.node${postfix}`) : null;
  const ctnodBytes = header.integVars.length > 0 ? await readBinary(`${basePath}.ctnod${postfix}`) : null;
  const integBytes =
    header.integVars.length > 0 && !ctnodBytes ? await readBinary(`${basePath}.integ${postfix}`) : null;

  if (header.nodeVars.length > 0 && !nodeBytes) {
    warnings.push(`Z-set: companion '${path.basename(basePath)}.node${postfix}' not found; nodal fields skipped.`);
  }
  if (header.integVars.length > 0 && !ctnodBytes && !integBytes) {
    warnings.push(
      `Z-set: neither '${path.basename(basePath)}.ctnod${postfix}' nor '${path.basename(basePath)}.integ${postfix}' was found; integration fields skipped.`
    );
  }

  const totalIpPerStep = geof.ipPerElement.reduce((acc, v) => acc + Math.max(0, v), 0);
  const numSteps = Math.max(1, header.times.length);
  const nodeLayout = nodeBytes
    ? detectZsetBinaryLayout(nodeBytes, numSteps * header.nodeVars.length * geof.nbNodes)
    : null;
  const ctnodLayout = ctnodBytes
    ? detectZsetBinaryLayout(ctnodBytes, numSteps * header.integVars.length * geof.nbNodes)
    : null;
  const integLayout = integBytes
    ? detectZsetBinaryLayout(integBytes, numSteps * totalIpPerStep * header.integVars.length)
    : null;
  if (nodeLayout?.littleEndian || ctnodLayout?.littleEndian || integLayout?.littleEndian) {
    warnings.push('Z-set: auto-detected little-endian binary result layout (instead of classic big-endian XDR).');
  }
  const timesteps: ParsedTimestepInput[] = [];

  for (let tIdx = 0; tIdx < numSteps; tIdx++) {
    const timeValue = header.times[tIdx] ?? 0;
    const rawPointFields: ParsedFieldInput[] = [];
    const pointScalarMap = new Map<string, Float32Array>();
    const cellFields: ParsedFieldInput[] = [];
    const cellScalarMap = new Map<string, Float32Array>();

    // 1. Nodal fields (.node)
    if (nodeBytes && nodeLayout && header.nodeVars.length > 0 && geof.nbNodes > 0) {
      const nVars = header.nodeVars.length;
      const stepBase = tIdx * nVars * geof.nbNodes;
      for (let v = 0; v < nVars; v++) {
        const name = header.nodeVars[v];
        const arr = readZsetFloatSlice(nodeBytes, stepBase + v * geof.nbNodes, geof.nbNodes, nodeLayout);
        pointScalarMap.set(name.toLowerCase(), arr);
        rawPointFields.push({
          name,
          association: 'point',
          provenance: 'raw',
          numComponents: 1,
          componentNames: [name],
          data: arr,
        });
      }
    }

    // 2. Nodal-extrapolated integration fields (.ctnod, preferred when present)
    if (ctnodBytes && ctnodLayout && header.integVars.length > 0 && geof.nbNodes > 0) {
      const nVars = header.integVars.length;
      const stepBase = tIdx * nVars * geof.nbNodes;
      for (let v = 0; v < nVars; v++) {
        const name = header.integVars[v];
        const arr = readZsetFloatSlice(ctnodBytes, stepBase + v * geof.nbNodes, geof.nbNodes, ctnodLayout);
        pointScalarMap.set(name.toLowerCase(), arr);
        rawPointFields.push({
          name,
          association: 'point',
          provenance: 'raw',
          numComponents: 1,
          componentNames: [name],
          data: arr,
        });
      }
    } else if (integBytes && integLayout && header.integVars.length > 0 && geof.nbElements > 0 && totalIpPerStep > 0) {
      // 3. Raw Gauss-point integration fields (.integ) -> average per element and map to surface cells
      const nVars = header.integVars.length;
      const stepFloatBase = tIdx * totalIpPerStep * nVars;
      const view = new DataView(integBytes.buffer, integBytes.byteOffset, integBytes.byteLength);
      const stepBytes = integLayout.bytesPerValue;
      const maxVals = Math.floor(integBytes.byteLength / stepBytes);
      const elemAvgs: Float32Array[] = Array.from({ length: nVars }, () => new Float32Array(geof.nbElements));

      let cursor = stepFloatBase;
      for (let el = 0; el < geof.nbElements; el++) {
        const nip = Math.max(0, geof.ipPerElement[el]);
        for (let v = 0; v < nVars; v++) {
          let sum = 0;
          for (let gp = 0; gp < nip; gp++) {
            const pos = cursor + gp;
            if (pos < maxVals) {
              const byteOff = pos * stepBytes;
              sum +=
                stepBytes === 8
                  ? view.getFloat64(byteOff, integLayout.littleEndian)
                  : view.getFloat32(byteOff, integLayout.littleEndian);
            }
          }
          elemAvgs[v][el] = nip > 0 ? sum / nip : 0;
          cursor += nip;
        }
      }

      const nSurf = geof.numSurfaceCells;
      for (let v = 0; v < nVars; v++) {
        const name = header.integVars[v];
        const surfArr = new Float32Array(nSurf);
        const src = elemAvgs[v];
        for (let s = 0; s < nSurf; s++) {
          surfArr[s] = src[geof.surfaceToCell[s]] ?? 0;
        }
        cellScalarMap.set(name.toLowerCase(), surfArr);
        cellFields.push({
          name,
          association: 'cell',
          provenance: 'raw',
          numComponents: 1,
          componentNames: [name],
          data: surfArr,
        });
      }
    }

    appendDerivedZsetTensorsAndVectors(rawPointFields, pointScalarMap, 'point', geof.nbNodes);
    if (cellFields.length > 0) {
      appendDerivedZsetTensorsAndVectors(cellFields, cellScalarMap, 'cell', geof.numSurfaceCells);
    }

    const compactedPointsFields = geof.usedSrc
      ? compactPointFieldsWithSource(rawPointFields, geof.nbNodes, geof.usedSrc)
      : rawPointFields;

    timesteps.push({
      index: tIdx,
      timeValue,
      label: `t = ${timeValue}`,
      points: geof.basePoints,
      polys: geof.basePolys,
      lines: geof.baseLines,
      originalNodeIds: geof.dataset.timesteps[0]?.originalNodeIds,
      originalCellIds: geof.dataset.timesteps[0]?.originalCellIds,
      numSurfaceCells: geof.numSurfaceCells,
      numVolumeCells: geof.numVolumeCells,
      cellTypesSummary: geof.baseSummary,
      fields: [...compactedPointsFields, ...cellFields],
      metadata: geof.uncompactedNumPoints !== null ? { uncompactedNumPoints: geof.uncompactedNumPoints } : {},
    });
  }

  return {
    format: 'ut',
    solverHint: 'zset',
    sourcePath: utPath,
    groups: geof.baseGroups,
    timesteps,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

/**
 * Open a Z-set `.inp` control deck in the 3D Viewer by resolving its companion `.ut` result
 * (if already computed) or its referenced `**file <mesh.geof>` geometry file.
 */
export async function parseZsetInpDataset(
  inpText: string,
  inpPath: string,
  readBinary: (targetPath: string) => Promise<Uint8Array | null>,
  readText: (targetPath: string) => Promise<string | null>
): Promise<ParsedDatasetInput> {
  const dir = path.dirname(inpPath);
  const stem = path.basename(inpPath, path.extname(inpPath));

  // 1. Prefer sibling <stem>.ut results if the simulation has already been run
  const utCandidate = path.join(dir, `${stem}.ut`);
  const utText = await readText(utCandidate);
  if (utText) {
    return parseZsetUtDataset(utText, utCandidate, readBinary, readText);
  }

  // 2. Otherwise resolve `**file <mesh.geof>` inside ***mesh
  const meshMatch = /\*\*file[ \t]+([^\s%]+)/i.exec(inpText);
  const candidates: string[] = [];
  if (meshMatch && meshMatch[1]) {
    const raw = meshMatch[1].replace(/["']/g, '');
    candidates.push(path.isAbsolute(raw) ? raw : path.resolve(dir, raw));
    if (!raw.toLowerCase().endsWith('.geof')) {
      candidates.push(path.isAbsolute(raw) ? `${raw}.geof` : path.resolve(dir, `${raw}.geof`));
    }
  }
  candidates.push(path.join(dir, `${stem}.geof`));

  for (const cand of candidates) {
    const geofText = await readText(cand);
    if (geofText) {
      return parseZsetGeofText(geofText, cand);
    }
  }

  throw new Error(
    `Z-set input deck '${path.basename(inpPath)}' does not have a readable companion .ut or .geof file (checked: ${candidates.map((c) => path.basename(c)).join(', ')}).`
  );
}
