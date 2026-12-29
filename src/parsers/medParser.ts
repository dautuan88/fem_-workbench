import type { Attribute, Dataset, File as H5File, Group } from 'h5wasm';
import {
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import type { MedHdf5Runner } from './medHdf5.js';
import {
  compactPointFieldsWithSource,
  compactSurfaceMesh,
  computeVonMisesFromBuffer,
  extractCellGroupExtrasFlat,
  extractSurfaceAndWireframeFlat,
} from './vtkParser.js';

const MED_TO_VTK: Record<string, number> = {
  PO1: 1,
  SE2: 3,
  SE3: 21,
  SE4: 35,
  TR3: 5,
  TR6: 22,
  TR7: 34,
  QU4: 9,
  QU8: 23,
  QU9: 28,
  TE4: 10,
  T10: 24,
  PE6: 13,
  P15: 26,
  P18: 32,
  PY5: 14,
  P13: 27,
  HE8: 12,
  H20: 25,
  H27: 29,
  POG: 7,
  POE: 42,
};

const MED_NODES_PER_ELEM: Record<string, number> = {
  PO1: 1,
  SE2: 2,
  SE3: 3,
  SE4: 4,
  TR3: 3,
  TR6: 6,
  TR7: 7,
  QU4: 4,
  QU8: 8,
  QU9: 9,
  TE4: 4,
  T10: 10,
  PE6: 6,
  P15: 15,
  P18: 18,
  PY5: 5,
  P13: 13,
  HE8: 8,
  H20: 20,
  H27: 27,
};

const LINE_VTK_TYPES = new Set([3, 4, 21, 35, 60, 68, 75]);

let cachedMedRunner: MedHdf5Runner | null = null;

async function getMedHdf5Runner(): Promise<MedHdf5Runner> {
  if (!cachedMedRunner) {
    const mod = await import('./medHdf5.js');
    cachedMedRunner = mod.withMedHdf5File;
  }
  return cachedMedRunner;
}

function asGroup(entity: unknown): Group | null {
  if (!entity || typeof entity !== 'object') return null;
  const candidate = entity as Partial<Group>;
  return candidate.type === 'Group' && typeof candidate.get === 'function' && typeof candidate.keys === 'function'
    ? (entity as Group)
    : null;
}

function asDataset(entity: unknown): Dataset | null {
  if (!entity || typeof entity !== 'object') return null;
  const candidate = entity as Partial<Dataset>;
  return candidate.type === 'Dataset' ? (entity as Dataset) : null;
}

function getGroupChild(grp: Group, name: string): Group | null {
  try {
    return asGroup(grp.get(name));
  } catch {
    return null;
  }
}

function getDatasetChild(grp: Group, name: string): Dataset | null {
  try {
    return asDataset(grp.get(name));
  } catch {
    return null;
  }
}

function safeKeys(grp: Group): string[] {
  try {
    return grp.keys();
  } catch {
    return [];
  }
}

function readAttrRaw(holder: { attrs: Record<string, Attribute> }, name: string): unknown {
  try {
    const attr = holder.attrs?.[name];
    return attr ? attr.value : undefined;
  } catch {
    return undefined;
  }
}

function scalarNumber(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  if (typeof raw === 'bigint') return Number(raw);
  if (ArrayBuffer.isView(raw)) {
    const typed = raw as unknown as ArrayLike<number | bigint>;
    return typed.length > 0 ? Number(typed[0]) : fallback;
  }
  if (Array.isArray(raw)) {
    return raw.length > 0 ? scalarNumber(raw[0], fallback) : fallback;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function decodeByteSliceAscii(bytes: ArrayLike<number | bigint>): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const code = Number(bytes[i]) & 0xff;
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

export function decodeMedNames(raw: unknown, width = 16): string[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw === 'string') {
    const clean = raw.replace(/\0+$/g, '');
    const out: string[] = [];
    for (let i = 0; i < clean.length; i += width) {
      const part = clean.slice(i, i + width).replace(/\0/g, '').trim();
      if (part) out.push(part);
    }
    return out;
  }
  if (raw instanceof Uint8Array || raw instanceof Int8Array) {
    let text = '';
    for (let i = 0; i < raw.length; i++) {
      const code = raw[i] & 0xff;
      text += code === 0 ? ' ' : String.fromCharCode(code);
    }
    const out: string[] = [];
    for (let i = 0; i < text.length; i += width) {
      const part = text.slice(i, i + width).trim();
      if (part) out.push(part);
    }
    return out;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return [];
    const first = raw[0];
    // h5wasm decodes libmed Array<char, 80> datasets as arrays of numeric byte arrays
    if (
      typeof first === 'number' ||
      typeof first === 'bigint' ||
      Array.isArray(first) ||
      ArrayBuffer.isView(first)
    ) {
      if (typeof first === 'number' || typeof first === 'bigint') {
        const s = decodeByteSliceAscii(raw as Array<number | bigint>);
        return s ? [s] : [];
      }
      const out: string[] = [];
      for (const row of raw) {
        if (Array.isArray(row) || ArrayBuffer.isView(row)) {
          const s = decodeByteSliceAscii(row as ArrayLike<number | bigint>);
          if (s) out.push(s);
        }
      }
      return out;
    }
    return raw.map((item) => String(item).replace(/\0/g, '').trim()).filter(Boolean);
  }
  return [String(raw).replace(/\0/g, '').trim()].filter(Boolean);
}

function readAttrString(holder: { attrs: Record<string, Attribute> }, name: string): string {
  const raw = readAttrRaw(holder, name);
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw.replace(/\0/g, '').trim();
  const names = decodeMedNames(raw, 256);
  return names[0] ?? '';
}

function toFlatFloat64(raw: unknown): Float64Array {
  if (!raw) return new Float64Array(0);
  if (raw instanceof Float64Array) return raw;
  if (ArrayBuffer.isView(raw)) {
    const src = raw as unknown as ArrayLike<number | bigint>;
    const out = new Float64Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = Number(src[i]);
    return out;
  }
  if (Array.isArray(raw)) {
    const flat: number[] = [];
    const stack: unknown[] = [...raw];
    // Flatten arbitrarily nested JSON-like arrays cleanly iteratively
    const collect = (arr: unknown[]): void => {
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (Array.isArray(v)) collect(v);
        else flat.push(Number(v));
      }
    };
    collect(stack);
    return Float64Array.from(flat);
  }
  return new Float64Array(0);
}

function toFlatInt32(raw: unknown): Int32Array {
  if (!raw) return new Int32Array(0);
  if (raw instanceof Int32Array) return raw;
  if (ArrayBuffer.isView(raw)) {
    const src = raw as unknown as ArrayLike<number | bigint>;
    const out = new Int32Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = Number(src[i]);
    return out;
  }
  if (Array.isArray(raw)) {
    const flat: number[] = [];
    const collect = (arr: unknown[]): void => {
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (Array.isArray(v)) collect(v);
        else flat.push(Number(v));
      }
    };
    collect(raw);
    return Int32Array.from(flat);
  }
  return new Int32Array(0);
}

function reshapeMedArray(
  raw: unknown,
  shape: number[] | null,
  numItems: number,
  numComp: number,
  ilc: number
): Float32Array {
  const flat = toFlatFloat64(raw);
  if (numItems <= 0 || numComp <= 0 || flat.length === 0) {
    return new Float32Array(0);
  }
  const out = new Float32Array(numItems * numComp);
  if (numComp === 1) {
    const count = Math.min(numItems, flat.length);
    for (let i = 0; i < count; i++) out[i] = flat[i];
    return out;
  }

  // Respect explicit 2D dataset shape before falling back to ILC interlace flag
  if (shape && shape.length === 2) {
    const [r, c] = shape;
    if (r === numItems && c === numComp) {
      const n = Math.min(out.length, flat.length);
      for (let i = 0; i < n; i++) out[i] = flat[i];
      return out;
    }
    if (r === numComp && c === numItems) {
      for (let item = 0; item < numItems; item++) {
        for (let comp = 0; comp < numComp; comp++) {
          out[item * numComp + comp] = flat[comp * numItems + item];
        }
      }
      return out;
    }
  }

  if (ilc === 0) {
    const n = Math.min(out.length, flat.length);
    for (let i = 0; i < n; i++) out[i] = flat[i];
    return out;
  }
  // ILC = 1 (default in MED): non-interlaced component-major layout -> transpose to tuple-interleaved
  const stride = Math.floor(flat.length / numComp);
  const items = Math.min(numItems, stride);
  for (let item = 0; item < items; item++) {
    for (let comp = 0; comp < numComp; comp++) {
      out[item * numComp + comp] = flat[comp * stride + item];
    }
  }
  return out;
}

function findMedProfileCo(container: Group): { profGrp: Group; coDs: Dataset } | null {
  const direct = getDatasetChild(container, 'CO');
  if (direct) return { profGrp: container, coDs: direct };

  const pflName = readAttrString(container, 'PFL');
  if (pflName) {
    const pGrp = getGroupChild(container, pflName);
    const pCo = pGrp ? getDatasetChild(pGrp, 'CO') : null;
    if (pGrp && pCo) return { profGrp: pGrp, coDs: pCo };
  }

  const noProf = getGroupChild(container, 'MED_NO_PROFILE_INTERNAL');
  const noProfCo = noProf ? getDatasetChild(noProf, 'CO') : null;
  if (noProf && noProfCo) return { profGrp: noProf, coDs: noProfCo };

  for (const key of safeKeys(container).sort()) {
    const child = getGroupChild(container, key);
    const childCo = child ? getDatasetChild(child, 'CO') : null;
    if (child && childCo) return { profGrp: child, coDs: childCo };
  }
  return null;
}

function computeElgaPointPositions(
  pts: Float32Array,
  conn: Int32Array,
  cellStart: number,
  cellLen: number,
  nga: number
): Float32Array {
  const out = new Float32Array(nga * 3);
  if (cellLen <= 0 || nga <= 0) return out;

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let k = 0; k < cellLen; k++) {
    const nid = conn[cellStart + k];
    cx += pts[nid * 3];
    cy += pts[nid * 3 + 1];
    cz += pts[nid * 3 + 2];
  }
  cx /= cellLen;
  cy /= cellLen;
  cz /= cellLen;

  if (nga === 1 || cellLen <= 1) {
    out[0] = cx;
    out[1] = cy;
    out[2] = cz;
    return out;
  }

  const alpha = cellLen === 4 && nga === 4 ? 0.4472136 : 0.5773503;
  if (nga === cellLen) {
    for (let k = 0; k < nga; k++) {
      const nid = conn[cellStart + k];
      out[k * 3] = cx + alpha * (pts[nid * 3] - cx);
      out[k * 3 + 1] = cy + alpha * (pts[nid * 3 + 1] - cy);
      out[k * 3 + 2] = cz + alpha * (pts[nid * 3 + 2] - cz);
    }
    return out;
  }

  for (let k = 0; k < nga; k++) {
    const v0 = conn[cellStart + (k % cellLen)];
    const v1 = conn[cellStart + ((k + 1) % cellLen)];
    const scale = 0.35 + 0.35 * (Math.floor(k / cellLen) % 2);
    const tx = 0.65 * pts[v0 * 3] + 0.35 * pts[v1 * 3];
    const ty = 0.65 * pts[v0 * 3 + 1] + 0.35 * pts[v1 * 3 + 1];
    const tz = 0.65 * pts[v0 * 3 + 2] + 0.35 * pts[v1 * 3 + 2];
    out[k * 3] = cx + scale * (tx - cx);
    out[k * 3 + 1] = cy + scale * (ty - cy);
    out[k * 3 + 2] = cz + scale * (tz - cz);
  }
  return out;
}

interface RawMedGroupSpec extends FwbGroupMeta {
  category: 'NOEUD' | 'ELEME';
}

interface MedMeshData {
  pts: Float32Array;
  numPoints: number;
  conn: Int32Array;
  offsets: Int32Array;
  types: Int32Array;
  numCells: number;
  typeRanges: Map<string, [number, number]>;
  cellFamilies: Int32Array;
  nodeFamilies: Int32Array;
  groups: RawMedGroupSpec[];
  polyFaces?: Int32Array | null;
  polyFaceOffsets?: Int32Array | null;
}

function readMedMesh(meshRoot: Group, rootFasGrp: Group | null): MedMeshData {
  let meshGrp: Group = meshRoot;
  if (!getGroupChild(meshGrp, 'NOE')) {
    const stepKeys = safeKeys(meshGrp)
      .filter((k) => getGroupChild(meshGrp, k) !== null)
      .sort();
    if (stepKeys.length === 0) {
      throw new Error('No NOE node group found in MED mesh');
    }
    const lastStep = getGroupChild(meshGrp, stepKeys[stepKeys.length - 1]);
    if (!lastStep) {
      throw new Error('No NOE node group found in MED mesh');
    }
    meshGrp = lastStep;
  }

  const noe = getGroupChild(meshGrp, 'NOE');
  const cooDs = noe ? getDatasetChild(noe, 'COO') : null;
  if (!noe || !cooDs) {
    throw new Error('Missing NOE/COO node coordinates in MED mesh');
  }

  const cooRaw = toFlatFloat64(cooDs.value);
  const cooIlc = scalarNumber(readAttrRaw(cooDs, 'ILC'), 1);
  const esp = scalarNumber(readAttrRaw(meshGrp, 'ESP'), 0);
  const nbrAttr = scalarNumber(readAttrRaw(cooDs, 'NBR'), 0);
  let dim = esp || (nbrAttr > 0 ? Math.round(cooRaw.length / nbrAttr) : 0);
  if (dim !== 2 && dim !== 3) {
    dim = cooRaw.length % 3 === 0 ? 3 : 2;
  }

  const cooShape = cooDs.shape;
  const numPoints =
    nbrAttr > 0
      ? nbrAttr
      : cooShape && cooShape.length === 2
        ? cooShape[0] === dim
          ? cooShape[1]
          : cooShape[0]
        : Math.floor(cooRaw.length / dim);

  const pts = new Float32Array(numPoints * 3);
  if (cooShape && cooShape.length === 2 && cooShape[0] === numPoints && cooShape[1] === dim) {
    for (let i = 0; i < numPoints; i++) {
      pts[i * 3] = cooRaw[i * dim];
      pts[i * 3 + 1] = cooRaw[i * dim + 1];
      pts[i * 3 + 2] = dim === 3 ? cooRaw[i * dim + 2] : 0;
    }
  } else if (cooShape && cooShape.length === 2 && cooShape[0] === dim && cooShape[1] === numPoints) {
    for (let i = 0; i < numPoints; i++) {
      pts[i * 3] = cooRaw[i];
      pts[i * 3 + 1] = cooRaw[numPoints + i];
      pts[i * 3 + 2] = dim === 3 ? cooRaw[2 * numPoints + i] : 0;
    }
  } else if (cooIlc === 0) {
    for (let i = 0; i < numPoints; i++) {
      pts[i * 3] = cooRaw[i * dim];
      pts[i * 3 + 1] = cooRaw[i * dim + 1];
      pts[i * 3 + 2] = dim === 3 ? cooRaw[i * dim + 2] : 0;
    }
  } else {
    for (let i = 0; i < numPoints; i++) {
      pts[i * 3] = cooRaw[i];
      pts[i * 3 + 1] = cooRaw[numPoints + i];
      pts[i * 3 + 2] = dim === 3 ? cooRaw[2 * numPoints + i] : 0;
    }
  }

  const typeRanges = new Map<string, [number, number]>();
  interface MaiChunk {
    mtype: string;
    vtype: number;
    nPerElem: number;
    nelems: number;
    conn: Int32Array;
    cellLens?: Int32Array;
    fam: Int32Array | null;
  }
  const chunks: MaiChunk[] = [];
  let totalCells = 0;
  let totalConnLen = 0;
  const poeFaceStreams: Array<{ cellIndex: number; stream: number[] }> = [];

  const mai = getGroupChild(meshGrp, 'MAI');
  if (mai) {
    for (const mtype of safeKeys(mai).sort()) {
      const sub = getGroupChild(mai, mtype);
      const nodDs = sub ? getDatasetChild(sub, 'NOD') : null;
      if (!sub || !nodDs) continue;

      const nodRaw = toFlatInt32(nodDs.value);
      const famDs = getDatasetChild(sub, 'FAM');
      const famArr = famDs ? toFlatInt32(famDs.value) : null;

      // Variable-node MED_POLYGON (POG): IND (1-based start offsets into NOD) + NOD
      if (mtype === 'POG') {
        const indDs = getDatasetChild(sub, 'IND');
        if (!indDs) continue;
        const ind = toFlatInt32(indDs.value);
        if (ind.length < 2) continue;
        const nelems = ind.length - 1;
        const connVals: number[] = [];
        const lens = new Int32Array(nelems);
        for (let e = 0; e < nelems; e++) {
          const s0 = Math.max(0, ind[e] - 1);
          const s1 = Math.min(nodRaw.length, ind[e + 1] - 1);
          lens[e] = Math.max(0, s1 - s0);
          for (let k = s0; k < s1; k++) connVals.push(nodRaw[k] - 1);
        }
        typeRanges.set(mtype, [totalCells, nelems]);
        chunks.push({ mtype, vtype: 7, nPerElem: 0, nelems, conn: Int32Array.from(connVals), cellLens: lens, fam: famArr });
        totalCells += nelems;
        totalConnLen += connVals.length;
        continue;
      }

      // Variable-face MED_POLYHEDRON (POE): IND (face offsets) + INF (node offsets per face) + NOD
      if (mtype === 'POE') {
        const indDs = getDatasetChild(sub, 'IND');
        const infDs = getDatasetChild(sub, 'INF');
        if (!indDs || !infDs) continue;
        const ind = toFlatInt32(indDs.value);
        const inf = toFlatInt32(infDs.value);
        if (ind.length < 2 || inf.length < 2) continue;
        const nelems = ind.length - 1;
        const connVals: number[] = [];
        const lens = new Int32Array(nelems);
        for (let e = 0; e < nelems; e++) {
          const fStart = Math.max(0, ind[e] - 1);
          const fEnd = Math.min(inf.length - 1, ind[e + 1] - 1);
          const nFaces = Math.max(0, fEnd - fStart);
          const stream: number[] = [nFaces];
          const uniqVerts = new Set<number>();
          for (let f = fStart; f < fEnd; f++) {
            const n0 = Math.max(0, inf[f] - 1);
            const n1 = Math.min(nodRaw.length, inf[f + 1] - 1);
            const nv = Math.max(0, n1 - n0);
            stream.push(nv);
            for (let k = n0; k < n1; k++) {
              const v = nodRaw[k] - 1;
              stream.push(v);
              uniqVerts.add(v);
            }
          }
          poeFaceStreams.push({ cellIndex: totalCells + e, stream });
          lens[e] = uniqVerts.size;
          for (const v of uniqVerts) connVals.push(v);
        }
        typeRanges.set(mtype, [totalCells, nelems]);
        chunks.push({ mtype, vtype: 42, nPerElem: 0, nelems, conn: Int32Array.from(connVals), cellLens: lens, fam: famArr });
        totalCells += nelems;
        totalConnLen += connVals.length;
        continue;
      }

      const nodIlc = scalarNumber(readAttrRaw(nodDs, 'ILC'), 1);
      const nPerElem = MED_NODES_PER_ELEM[mtype] ?? (scalarNumber(readAttrRaw(nodDs, 'NNO'), 0) || 3);
      if (nPerElem <= 0 || nodRaw.length < nPerElem) continue;

      const nodShape = nodDs.shape;
      const nelems = Math.floor(nodRaw.length / nPerElem);
      const conn = new Int32Array(nelems * nPerElem);

      const isRowMajor =
        (nodShape && nodShape.length === 2 && nodShape[0] === nelems && nodShape[1] === nPerElem) ||
        (!(nodShape && nodShape.length === 2 && nodShape[0] === nPerElem && nodShape[1] === nelems) &&
          nodIlc === 0);

      if (isRowMajor) {
        for (let i = 0; i < nelems * nPerElem; i++) {
          conn[i] = nodRaw[i] - 1;
        }
      } else {
        for (let e = 0; e < nelems; e++) {
          for (let k = 0; k < nPerElem; k++) {
            conn[e * nPerElem + k] = nodRaw[k * nelems + e] - 1;
          }
        }
      }

      const vtype = MED_TO_VTK[mtype] ?? 7;

      typeRanges.set(mtype, [totalCells, nelems]);
      chunks.push({ mtype, vtype, nPerElem, nelems, conn, fam: famArr });
      totalCells += nelems;
      totalConnLen += nelems * nPerElem;
    }
  }

  const flatConn = new Int32Array(totalConnLen);
  const flatOffsets = new Int32Array(totalCells);
  const flatTypes = new Int32Array(totalCells);
  const cellFamilies = new Int32Array(totalCells);

  let connCursor = 0;
  let cellCursor = 0;
  for (const ch of chunks) {
    flatConn.set(ch.conn, connCursor);
    for (let e = 0; e < ch.nelems; e++) {
      connCursor += ch.cellLens ? ch.cellLens[e] : ch.nPerElem;
      flatOffsets[cellCursor] = connCursor;
      flatTypes[cellCursor] = ch.vtype;
      cellFamilies[cellCursor] = ch.fam && e < ch.fam.length ? ch.fam[e] : 0;
      cellCursor++;
    }
  }

  let polyFaces: Int32Array | null = null;
  let polyFaceOffsets: Int32Array | null = null;
  if (poeFaceStreams.length > 0) {
    const fVals: number[] = [];
    const fOffs = new Int32Array(totalCells);
    fOffs.fill(-1);
    for (const item of poeFaceStreams) {
      for (const v of item.stream) fVals.push(v);
      fOffs[item.cellIndex] = fVals.length;
    }
    polyFaces = Int32Array.from(fVals);
    polyFaceOffsets = fOffs;
  }

  const nodeFamDs = getDatasetChild(noe, 'FAM');
  const nodeFamilies = nodeFamDs ? toFlatInt32(nodeFamDs.value) : new Int32Array(0);

  const groups: RawMedGroupSpec[] = [];
  const fasGrp = rootFasGrp ?? getGroupChild(meshGrp, 'FAS');
  if (fasGrp) {
    for (const cat of ['NOEUD', 'ELEME'] as const) {
      const catGrp = getGroupChild(fasGrp, cat);
      if (!catGrp) continue;
      const logicalFams = new Map<string, Set<number>>();
      for (const gname of safeKeys(catGrp).sort()) {
        const fg = getGroupChild(catGrp, gname);
        if (!fg) continue;
        const famNum = scalarNumber(readAttrRaw(fg, 'NUM'), 0);
        if (famNum === 0) continue;

        let targetNames: string[] = [];
        const gro = getGroupChild(fg, 'GRO');
        const nomDs = gro ? getDatasetChild(gro, 'NOM') : null;
        if (nomDs) {
          targetNames = decodeMedNames(nomDs.value, 80);
        }
        if (targetNames.length === 0) {
          targetNames = [gname];
        }
        for (const lname of targetNames) {
          let set = logicalFams.get(lname);
          if (!set) {
            set = new Set<number>();
            logicalFams.set(lname, set);
          }
          set.add(famNum);
        }
      }

      for (const lname of [...logicalFams.keys()].sort()) {
        const fams = [...(logicalFams.get(lname) ?? [])].sort((a, b) => a - b);
        groups.push({
          category: cat,
          name: lname,
          kind: cat === 'NOEUD' ? 'node' : 'element',
          familyId: fams[0],
          familyIds: fams,
          groupNames: [lname],
          fieldName: cat === 'ELEME' ? 'MED_ElementFamily' : 'MED_NodeFamily',
        });
      }
    }
  }

  return {
    pts,
    numPoints,
    conn: flatConn,
    offsets: flatOffsets,
    types: flatTypes,
    numCells: totalCells,
    typeRanges,
    cellFamilies,
    nodeFamilies,
    groups,
    polyFaces,
    polyFaceOffsets,
  };
}

function enrichMedGroup(
  grp: RawMedGroupSpec,
  mesh: MedMeshData,
  surfaceToCell: Uint32Array,
  surfaceVolumePartners: Int32Array | undefined
): FwbGroupMeta {
  const fams = grp.familyIds && grp.familyIds.length > 0 ? grp.familyIds : grp.familyId !== undefined ? [grp.familyId] : [];
  if (fams.length === 0) return { ...grp };
  const famSet = new Set(fams);

  if (grp.category === 'NOEUD') {
    if (mesh.nodeFamilies.length !== mesh.numPoints) return { ...grp };
    const nodeIndices: number[] = [];
    for (let i = 0; i < mesh.numPoints; i++) {
      if (famSet.has(mesh.nodeFamilies[i])) nodeIndices.push(i);
    }
    return {
      ...grp,
      kind: 'node',
      nodeIndices,
      count: nodeIndices.length,
    };
  }

  if (mesh.cellFamilies.length !== mesh.numCells) return { ...grp };
  const matchedCells = new Set<number>();
  for (let c = 0; c < mesh.numCells; c++) {
    if (famSet.has(mesh.cellFamilies[c])) matchedCells.add(c);
  }
  return {
    ...grp,
    ...extractCellGroupExtrasFlat(
      mesh.types,
      mesh.conn,
      mesh.offsets,
      surfaceToCell,
      surfaceVolumePartners,
      matchedCells
    ),
  };
}

function appendDerivedVonMisesMed(fields: ParsedFieldInput[], warnings: string[]): void {
  const hasSieq = fields.some((f) => {
    const lo = f.name.toLowerCase();
    return lo.includes('sieq') || lo.includes('mises');
  });
  if (hasSieq) return;

  const extra: ParsedFieldInput[] = [];
  for (const field of fields) {
    const lo = field.name.toLowerCase();
    if (!lo.includes('sigm')) continue;
    if (field.numComponents !== 4 && field.numComponents !== 6 && field.numComponents !== 9) continue;
    const vmis = computeVonMisesFromBuffer(
      field.data,
      field.numComponents,
      field.componentNames,
      'code_aster'
    );
    const derivedName = `${field.name}_VMIS`;
    extra.push({
      name: derivedName,
      association: field.association === 'gauss' || field.association === 'elno' ? 'cell' : field.association,
      numComponents: 1,
      componentNames: ['VMIS'],
      unit: field.unit ?? '',
      provenance: 'derived',
      sourceName: field.name,
      data: vmis,
      metadata: {
        derivedFrom: field.name,
        formula: 'Von Mises equivalent stress (Code_Aster Voigt)',
      },
    });
    warnings.push(
      `Computed derived Von Mises field '${derivedName}' from stress tensor '${field.name}'.`
    );
  }
  fields.push(...extra);
}

/**
 * Pure-Node/WASM Zero-Python parser for Code_Aster / Salome-Meca `.med` and `.rmed` HDF5 files.
 */
export async function parseMedRmedBuffer(
  bytes: Uint8Array,
  sourcePath: string
): Promise<ParsedDatasetInput> {
  const runner = await getMedHdf5Runner();
  const ext = sourcePath.toLowerCase().endsWith('.rmed') ? 'rmed' : 'med';

  return runner(bytes, (file: H5File) => {
    const warnings: string[] = [];
    const ensMaa = getGroupChild(file, 'ENS_MAA');
    if (!ensMaa) {
      throw new Error(`Missing ENS_MAA group in MED/RMED file '${sourcePath}'.`);
    }

    const meshNames = safeKeys(ensMaa).sort();
    if (meshNames.length === 0) {
      throw new Error(`No meshes found under /ENS_MAA in '${sourcePath}'.`);
    }
    const meshName = meshNames[0];
    if (meshNames.length > 1) {
      warnings.push(`Multiple meshes in MED file ${JSON.stringify(meshNames)}; loaded '${meshName}'.`);
    }

    const meshGrp = getGroupChild(ensMaa, meshName);
    if (!meshGrp) {
      throw new Error(`Failed to open mesh '${meshName}' under /ENS_MAA in '${sourcePath}'.`);
    }

    const fasRoot = getGroupChild(file, 'FAS');
    const rootFasGrp = fasRoot ? getGroupChild(fasRoot, meshName) : null;
    const mesh = readMedMesh(meshGrp, rootFasGrp);

    const surf = extractSurfaceAndWireframeFlat(
      mesh.conn,
      mesh.offsets,
      mesh.types,
      mesh.numCells,
      7,
      mesh.polyFaces,
      mesh.polyFaceOffsets
    );
    const enrichedGroups = mesh.groups.map((g) =>
      enrichMedGroup(g, mesh, surf.surfaceToCell, surf.surfaceVolumePartners)
    );

    const hasElemFam = mesh.cellFamilies.length === mesh.numCells && mesh.cellFamilies.some((v) => v !== 0);
    const hasNodeFam = mesh.nodeFamilies.length === mesh.numPoints && mesh.nodeFamilies.some((v) => v !== 0);

    const makeElemFamField = (): ParsedFieldInput => {
      const len = surf.surfaceToCell.length > 0 ? surf.surfaceToCell.length : mesh.numCells;
      const arr = new Float32Array(len);
      if (surf.surfaceToCell.length > 0) {
        for (let i = 0; i < surf.surfaceToCell.length; i++) {
          arr[i] = mesh.cellFamilies[surf.surfaceToCell[i]];
        }
      } else {
        arr.set(mesh.cellFamilies);
      }
      return {
        name: 'MED_ElementFamily',
        association: 'cell',
        numComponents: 1,
        componentNames: ['FamilyID'],
        provenance: 'raw',
        sourceName: 'MED_ElementFamily',
        data: arr,
      };
    };

    const makeNodeFamField = (): ParsedFieldInput => {
      const arr = new Float32Array(mesh.numPoints);
      arr.set(mesh.nodeFamilies);
      return {
        name: 'MED_NodeFamily',
        association: 'point',
        numComponents: 1,
        componentNames: ['FamilyID'],
        provenance: 'raw',
        sourceName: 'MED_NodeFamily',
        data: arr,
      };
    };

    interface StepBucket {
      ndt: number;
      pdt: number;
      fields: ParsedFieldInput[];
      elgaClouds: Record<string, Record<string, unknown>>;
    }
    const stepBuckets = new Map<string, StepBucket>();
    const getBucket = (ndt: number, pdt: number): StepBucket => {
      const key = `${ndt}|${pdt}`;
      let b = stepBuckets.get(key);
      if (!b) {
        b = { ndt, pdt, fields: [], elgaClouds: {} };
        stepBuckets.set(key, b);
      }
      return b;
    };

    const cha = getGroupChild(file, 'CHA');
    if (cha) {
      for (const fieldName of safeKeys(cha).sort()) {
        const fgrp = getGroupChild(cha, fieldName);
        if (!fgrp) continue;
        const nComp = Math.max(1, scalarNumber(readAttrRaw(fgrp, 'NCO'), 1));
        const compNames = decodeMedNames(readAttrRaw(fgrp, 'NOM'), 16).slice(0, nComp);
        const compUnits = decodeMedNames(readAttrRaw(fgrp, 'UNI'), 16);
        const unit = compUnits[0] ?? '';

        for (const stepKey of safeKeys(fgrp).sort()) {
          const sgrp = getGroupChild(fgrp, stepKey);
          if (!sgrp) continue;
          const ndt = scalarNumber(readAttrRaw(sgrp, 'NDT'), 0);
          const pdt = scalarNumber(readAttrRaw(sgrp, 'PDT'), ndt);
          const bucket = getBucket(ndt, pdt);

          // Nodal field
          const noeGrp = getGroupChild(sgrp, 'NOE');
          const resolvedNoe = noeGrp ? findMedProfileCo(noeGrp) : null;
          if (noeGrp && resolvedNoe) {
            const { profGrp, coDs } = resolvedNoe;
            const nbr = scalarNumber(
              readAttrRaw(profGrp, 'NBR'),
              scalarNumber(readAttrRaw(noeGrp, 'NBR'), mesh.numPoints)
            );
            const coIlc = scalarNumber(
              readAttrRaw(coDs, 'ILC'),
              scalarNumber(readAttrRaw(profGrp, 'ILC'), 1)
            );
            const arr = reshapeMedArray(coDs.value, coDs.shape, nbr, nComp, coIlc);
            bucket.fields.push({
              name: fieldName,
              association: 'point',
              numComponents: nComp,
              componentNames: compNames,
              unit,
              provenance: 'raw',
              sourceName: fieldName,
              data: arr,
            });
          }

          // Element / ELNO / ELGA fields
          let cellFull: Float32Array | null = null;
          let elgaOrElnoKind: 'gauss' | 'elno' | null = null;
          let maxNga = 1;
          let elnoNodeSum: Float64Array | null = null;
          let elnoNodeCnt: Int32Array | null = null;
          const gaussPtsChunks: Float32Array[] = [];
          const gaussValsChunks: Float32Array[] = [];
          let totalGaussCollected = 0;

          for (const subKey of safeKeys(sgrp).sort()) {
            if (!subKey.startsWith('MAI.') && !subKey.startsWith('NOE.')) continue;
            const dotPos = subKey.indexOf('.');
            const mtype = subKey.slice(dotPos + 1);
            const range = mesh.typeRanges.get(mtype);
            if (!range) continue;

            const [startC, countC] = range;
            const subGrp = getGroupChild(sgrp, subKey);
            const resolvedSub = subGrp ? findMedProfileCo(subGrp) : null;
            if (!subGrp || !resolvedSub) continue;

            const isElnoGrp = subKey.startsWith('NOE.') || fieldName.toUpperCase().includes('ELNO');
            const { profGrp, coDs } = resolvedSub;
            const nga = Math.max(
              1,
              scalarNumber(readAttrRaw(profGrp, 'NGA'), scalarNumber(readAttrRaw(subGrp, 'NGA'), 1))
            );
            const nbr = scalarNumber(
              readAttrRaw(profGrp, 'NBR'),
              scalarNumber(readAttrRaw(subGrp, 'NBR'), countC)
            );
            maxNga = Math.max(maxNga, nga);
            const coIlc = scalarNumber(
              readAttrRaw(coDs, 'ILC'),
              scalarNumber(readAttrRaw(profGrp, 'ILC'), 1)
            );

            let elemAvg: Float32Array;
            if (nga > 1 || fieldName.toUpperCase().includes('ELGA')) {
              const totalPts = nbr * nga;
              const reshaped = reshapeMedArray(coDs.value, coDs.shape, totalPts, nComp, coIlc);
              elemAvg = new Float32Array(nbr * nComp);
              for (let e = 0; e < nbr; e++) {
                const baseE = e * nga * nComp;
                for (let c = 0; c < nComp; c++) {
                  let acc = 0;
                  for (let g = 0; g < nga; g++) {
                    acc += reshaped[baseE + g * nComp + c];
                  }
                  elemAvg[e * nComp + c] = acc / nga;
                }
              }

              if (isElnoGrp) {
                elgaOrElnoKind = 'elno';
                const expectedNno =
                  startC < mesh.numCells
                    ? mesh.offsets[startC] - (startC === 0 ? 0 : mesh.offsets[startC - 1])
                    : 0;
                if (expectedNno === nga && mesh.numPoints > 0) {
                  if (!elnoNodeSum) elnoNodeSum = new Float64Array(mesh.numPoints * nComp);
                  if (!elnoNodeCnt) elnoNodeCnt = new Int32Array(mesh.numPoints);
                  const lim = Math.min(nbr, mesh.numCells - startC);
                  for (let ei = 0; ei < lim; ei++) {
                    const ci = startC + ei;
                    const cStart = ci === 0 ? 0 : mesh.offsets[ci - 1];
                    const cLen = mesh.offsets[ci] - cStart;
                    if (cLen !== nga) continue;
                    const baseE = ei * nga * nComp;
                    for (let k = 0; k < nga; k++) {
                      const nid = mesh.conn[cStart + k];
                      if (nid >= 0 && nid < mesh.numPoints) {
                        elnoNodeCnt[nid] += 1;
                        for (let c = 0; c < nComp; c++) {
                          elnoNodeSum[nid * nComp + c] += reshaped[baseE + k * nComp + c];
                        }
                      }
                    }
                  }
                }
              } else {
                elgaOrElnoKind = 'gauss';
                const elemLimit = Math.min(nbr, mesh.numCells - startC);
                if (totalGaussCollected < 20000 && elemLimit > 0) {
                  const keepElems = Math.min(
                    elemLimit,
                    Math.max(1, Math.floor((20000 - totalGaussCollected) / nga))
                  );
                  const gPts = new Float32Array(keepElems * nga * 3);
                  for (let ei = 0; ei < keepElems; ei++) {
                    const ci = startC + ei;
                    const cStart = ci === 0 ? 0 : mesh.offsets[ci - 1];
                    const cLen = mesh.offsets[ci] - cStart;
                    const gp = computeElgaPointPositions(mesh.pts, mesh.conn, cStart, cLen, nga);
                    gPts.set(gp, ei * nga * 3);
                  }
                  gaussPtsChunks.push(gPts);
                  gaussValsChunks.push(reshaped.subarray(0, keepElems * nga * nComp));
                  totalGaussCollected += keepElems * nga;
                }
              }
            } else {
              elemAvg = reshapeMedArray(coDs.value, coDs.shape, nbr, nComp, coIlc);
            }

            if (!cellFull) {
              cellFull = new Float32Array(mesh.numCells * nComp);
              cellFull.fill(Number.NaN);
            }
            const copyElems = Math.min(nbr, mesh.numCells - startC);
            if (copyElems > 0) {
              cellFull.set(elemAvg.subarray(0, copyElems * nComp), startC * nComp);
            }
          }

          if (cellFull) {
            let mapped: Float32Array;
            if (surf.surfaceToCell.length > 0) {
              const sLen = surf.surfaceToCell.length;
              mapped = new Float32Array(sLen * nComp);
              const partners = surf.surfaceVolumePartners;
              for (let s = 0; s < sLen; s++) {
                const src = surf.surfaceToCell[s];
                let hasNan = false;
                for (let c = 0; c < nComp; c++) {
                  const val = cellFull[src * nComp + c];
                  mapped[s * nComp + c] = val;
                  if (Number.isNaN(val)) hasNan = true;
                }
                if (hasNan && partners && partners[s] >= 0) {
                  const pIdx = partners[s];
                  for (let c = 0; c < nComp; c++) {
                    mapped[s * nComp + c] = cellFull[pIdx * nComp + c];
                  }
                }
              }
            } else {
              mapped = cellFull;
            }

            let prov: ParsedFieldInput['provenance'] = 'raw';
            let assoc: ParsedFieldInput['association'] = 'cell';
            if (elgaOrElnoKind === 'gauss') {
              prov = 'cell_averaged_from_elga';
              assoc = 'gauss';
              warnings.push(
                `Field '${fieldName}' contains Gauss-point (ELGA, NGA=${maxNga}) values; averaged per element for surface rendering (exact Gauss point cloud also preserved).`
              );
            } else if (elgaOrElnoKind === 'elno') {
              prov = 'cell_averaged_from_elno';
              assoc = 'elno';
              warnings.push(
                `Field '${fieldName}' contains ELNO element-node values (NGA=${maxNga}); averaged per element and extrapolated to <field>_NOEU.`
              );
            }

            bucket.fields.push({
              name: fieldName,
              association: assoc,
              numComponents: nComp,
              componentNames: compNames,
              unit,
              provenance: prov,
              sourceName: fieldName,
              data: mapped,
              metadata: { nga: maxNga },
            });

            if (elnoNodeSum && elnoNodeCnt && elnoNodeCnt.some((c) => c > 0)) {
              const extrap = new Float32Array(mesh.numPoints * nComp);
              for (let n = 0; n < mesh.numPoints; n++) {
                const cnt = elnoNodeCnt[n];
                if (cnt > 0) {
                  for (let c = 0; c < nComp; c++) {
                    extrap[n * nComp + c] = elnoNodeSum[n * nComp + c] / cnt;
                  }
                }
              }
              bucket.fields.push({
                name: `${fieldName}_NOEU`,
                association: 'point',
                numComponents: nComp,
                componentNames: compNames,
                unit,
                provenance: 'extrapolated',
                sourceName: fieldName,
                data: extrap,
                metadata: { nga: maxNga },
              });
            }

            if (gaussPtsChunks.length > 0 && gaussValsChunks.length > 0) {
              const totalGPts = gaussPtsChunks.reduce((acc, ch) => acc + Math.floor(ch.length / 3), 0);
              const flatPts = new Float32Array(totalGPts * 3);
              const flatRaw = new Float32Array(totalGPts * nComp);
              let pOff = 0;
              let vOff = 0;
              for (let i = 0; i < gaussPtsChunks.length; i++) {
                flatPts.set(gaussPtsChunks[i], pOff);
                flatRaw.set(gaussValsChunks[i], vOff);
                pOff += gaussPtsChunks[i].length;
                vOff += gaussValsChunks[i].length;
              }

              let gScalar: Float32Array;
              let scalarLabel: string;
              if (compNames[0]?.toUpperCase() === 'VMIS') {
                gScalar = new Float32Array(totalGPts);
                for (let i = 0; i < totalGPts; i++) gScalar[i] = flatRaw[i * nComp];
                scalarLabel = `${fieldName} (Gauss VMIS)`;
              } else if (fieldName.toLowerCase().includes('sigm') && (nComp === 4 || nComp === 6 || nComp === 9)) {
                gScalar = computeVonMisesFromBuffer(
                  flatRaw,
                  nComp,
                  compNames,
                  compNames.length === 0 ? 'code_aster' : 'auto'
                );
                scalarLabel = `${fieldName} (Gauss VMIS)`;
              } else if (nComp > 1) {
                gScalar = new Float32Array(totalGPts);
                for (let i = 0; i < totalGPts; i++) {
                  let sq = 0;
                  for (let c = 0; c < nComp; c++) {
                    const v = flatRaw[i * nComp + c];
                    sq += v * v;
                  }
                  gScalar[i] = Math.sqrt(sq);
                }
                scalarLabel = `${fieldName} (Gauss |Mag|)`;
              } else {
                gScalar = flatRaw;
                scalarLabel = fieldName;
              }

              bucket.elgaClouds[fieldName] = {
                label: scalarLabel,
                nga: maxNga,
                numPoints: totalGPts,
                points: flatPts,
                values: gScalar,
              };
            }
          }
        }
      }
    }

    const timesteps: ParsedTimestepInput[] = [];
    if (stepBuckets.size === 0) {
      const meshFields: ParsedFieldInput[] = [];
      if (hasElemFam) meshFields.push(makeElemFamField());
      if (hasNodeFam) meshFields.push(makeNodeFamField());
      timesteps.push({
        index: 0,
        timeValue: 0.0,
        label: 'Mesh',
        points: mesh.pts,
        polys: surf.polys,
        lines: surf.lines,
        numVolumeCells: surf.numVolumeCells,
        numSurfaceCells: surf.numSurfaceCells,
        cellTypesSummary: surf.summary,
        fields: meshFields,
      });
    } else {
      const sorted = [...stepBuckets.values()].sort((a, b) => a.ndt - b.ndt || a.pdt - b.pdt);
      sorted.forEach((b, idx) => {
        if (hasElemFam) b.fields.push(makeElemFamField());
        if (hasNodeFam) b.fields.push(makeNodeFamField());
        appendDerivedVonMisesMed(b.fields, warnings);
        timesteps.push({
          index: idx,
          timeValue: b.pdt,
          label: `Step ${b.ndt} (t=${b.pdt})`,
          points: mesh.pts,
          polys: surf.polys,
          lines: surf.lines,
          numVolumeCells: surf.numVolumeCells,
          numSurfaceCells: surf.numSurfaceCells,
          cellTypesSummary: surf.summary,
          fields: b.fields,
          metadata: Object.keys(b.elgaClouds).length > 0 ? { elgaClouds: b.elgaClouds } : {},
        });
      });
    }

    // Compact interior volume nodes across shared surface geometry & per-step point fields (parity with Python schema.py)
    let outGroups = enrichedGroups;
    if (timesteps.length > 0) {
      const firstFields = [...timesteps[0].fields];
      const compacted = compactSurfaceMesh(
        mesh.pts,
        surf.polys,
        surf.lines,
        firstFields,
        enrichedGroups
      );
      if (compacted.uncompactedNumPoints !== null) {
        outGroups = compacted.groups ?? enrichedGroups;
        timesteps[0] = {
          ...timesteps[0],
          points: compacted.points,
          polys: compacted.polys,
          lines: compacted.lines,
          fields: firstFields,
          metadata: {
            ...(timesteps[0].metadata ?? {}),
            uncompactedNumPoints: compacted.uncompactedNumPoints,
          },
        };
        const usedSrc = compacted.usedSrc;
        for (let si = 1; si < timesteps.length; si++) {
          const ts = timesteps[si];
          const cFields = usedSrc
            ? compactPointFieldsWithSource(ts.fields, compacted.uncompactedNumPoints, usedSrc)
            : ts.fields;
          timesteps[si] = {
            ...ts,
            points: compacted.points,
            polys: compacted.polys,
            lines: compacted.lines,
            fields: cFields,
            metadata: {
              ...(ts.metadata ?? {}),
              uncompactedNumPoints: compacted.uncompactedNumPoints,
            },
          };
        }
      }
    }

    const dedupWarnings = [...new Set(warnings)];
    return {
      sourcePath,
      format: ext,
      solverHint: 'code_aster',
      groups: outGroups,
      warnings: dedupWarnings,
      timesteps,
    };
  });
}
