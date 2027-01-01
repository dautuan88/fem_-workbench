import * as zlib from 'node:zlib';
import {
  FieldAssociation,
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import { computeVonMisesFromBuffer, TensorOrdering } from '../webview/caeHelpers.js';

export { computeVonMisesFromBuffer, TensorOrdering };

const VTK_CELL_NAMES: Record<number, string> = {
  1: 'VTK_VERTEX',
  2: 'VTK_POLY_VERTEX',
  3: 'VTK_LINE',
  4: 'VTK_POLY_LINE',
  5: 'VTK_TRIANGLE',
  6: 'VTK_TRIANGLE_STRIP',
  7: 'VTK_POLYGON',
  8: 'VTK_PIXEL',
  9: 'VTK_QUAD',
  10: 'VTK_TETRA',
  11: 'VTK_VOXEL',
  12: 'VTK_HEXAHEDRON',
  13: 'VTK_WEDGE',
  14: 'VTK_PYRAMID',
  21: 'VTK_QUADRATIC_EDGE',
  22: 'VTK_QUADRATIC_TRIANGLE',
  23: 'VTK_QUADRATIC_QUAD',
  24: 'VTK_QUADRATIC_TETRA',
  25: 'VTK_QUADRATIC_HEXAHEDRON',
  26: 'VTK_QUADRATIC_WEDGE',
  27: 'VTK_QUADRATIC_PYRAMID',
  28: 'VTK_BIQUADRATIC_QUAD',
  29: 'VTK_TRIQUADRATIC_HEXAHEDRON',
  30: 'VTK_QUADRATIC_LINEAR_QUAD',
  31: 'VTK_QUADRATIC_LINEAR_WEDGE',
  32: 'VTK_BIQUADRATIC_QUADRATIC_WEDGE',
  33: 'VTK_BIQUADRATIC_QUADRATIC_HEXAHEDRON',
  34: 'VTK_BIQUADRATIC_TRIANGLE',
  35: 'VTK_CUBIC_LINE',
  42: 'VTK_POLYHEDRON',
  60: 'VTK_HIGHER_ORDER_EDGE',
  61: 'VTK_HIGHER_ORDER_TRIANGLE',
  62: 'VTK_HIGHER_ORDER_QUAD',
  64: 'VTK_HIGHER_ORDER_TETRAHEDRON',
  65: 'VTK_HIGHER_ORDER_WEDGE',
  66: 'VTK_HIGHER_ORDER_PYRAMID',
  67: 'VTK_HIGHER_ORDER_HEXAHEDRON',
  68: 'VTK_LAGRANGE_CURVE',
  69: 'VTK_LAGRANGE_TRIANGLE',
  70: 'VTK_LAGRANGE_QUADRILATERAL',
  71: 'VTK_LAGRANGE_TETRAHEDRON',
  72: 'VTK_LAGRANGE_HEXAHEDRON',
  73: 'VTK_LAGRANGE_WEDGE',
  74: 'VTK_LAGRANGE_PYRAMID',
  75: 'VTK_BEZIER_CURVE',
  76: 'VTK_BEZIER_TRIANGLE',
  77: 'VTK_BEZIER_QUADRILATERAL',
  78: 'VTK_BEZIER_TETRAHEDRON',
  79: 'VTK_BEZIER_HEXAHEDRON',
  80: 'VTK_BEZIER_WEDGE',
  81: 'VTK_BEZIER_PYRAMID',
};

const VOLUME_CELL_FACES: Record<number, number[][]> = {
  10: [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3],
  ],
  11: [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ],
  12: [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ],
  13: [
    [0, 1, 2],
    [3, 5, 4],
    [0, 3, 4, 1],
    [1, 4, 5, 2],
    [2, 5, 3, 0],
  ],
  14: [
    [0, 3, 2, 1],
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4],
  ],
};

const QUADRATIC_TO_LINEAR: Record<number, number> = {
  21: 3,
  22: 5,
  23: 9,
  24: 10,
  25: 12,
  26: 13,
  27: 14,
  28: 9,
  29: 12,
  30: 9,
  31: 13,
  32: 13,
  33: 12,
  34: 5,
  35: 3,
  60: 3,
  61: 5,
  62: 9,
  64: 10,
  65: 13,
  66: 14,
  67: 12,
  68: 3,
  69: 5,
  70: 9,
  71: 10,
  72: 12,
  73: 13,
  74: 14,
  75: 3,
  76: 5,
  77: 9,
  78: 10,
  79: 12,
  80: 13,
  81: 14,
};

type NumericTypedArray =
  | Float32Array
  | Float64Array
  | Int32Array
  | Uint32Array
  | Int16Array
  | Uint16Array
  | Int8Array
  | Uint8Array;

export interface CellItem {
  type: number;
  nodes: number[];
}

export interface SurfaceExtractResult {
  polys: Uint32Array;
  lines: Uint32Array;
  surfaceToCell: Uint32Array;
  surfaceVolumePartners?: Int32Array;
  summary: Record<string, number>;
  numVolumeCells: number;
  numSurfaceCells: number;
}

type IndexArray = NumericTypedArray | number[];
type TypeArray = NumericTypedArray | number[];

const UINT32_SENTINEL = 0xffffffff;

function nextPow2(minCap: number): number {
  let cap = 16;
  while (cap < minCap) cap <<= 1;
  return cap;
}

function sortQuadTuple(
  v0: number,
  v1: number,
  v2: number,
  v3: number
): [number, number, number, number, number] {
  let a = v0;
  let b = v1;
  let c = v2;
  let d = v3;
  if (a > b) { const tmp = a; a = b; b = tmp; }
  if (c > d) { const tmp = c; c = d; d = tmp; }
  if (a > c) { const tmp = a; a = c; c = tmp; }
  if (b > d) { const tmp = b; b = d; d = tmp; }
  if (b > c) { const tmp = b; b = c; c = tmp; }
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul((h ^ b) >>> 0, 0xc2b2ae35);
  h = Math.imul((h ^ c) >>> 0, 0x27d4eb2f);
  h = (h ^ d ^ (h >>> 15)) >>> 0;
  return [a, b, c, d, h];
}

export function extractSurfaceAndWireframeFlat(
  conn: IndexArray,
  offsets: IndexArray,
  types: TypeArray | null,
  numCells: number = offsets.length,
  defaultType = 7,
  polyFaces?: IndexArray | null,
  polyFaceOffsets?: IndexArray | null
): SurfaceExtractResult {
  const summary: Record<string, number> = {};
  if (numCells === 0) {
    return {
      polys: new Uint32Array(0),
      lines: new Uint32Array(0),
      surfaceToCell: new Uint32Array(0),
      summary,
      numVolumeCells: 0,
      numSurfaceCells: 0,
    };
  }

  let estVolFaces = 0;
  let estDirectPolysLen = 0;
  let estDirectCount = 0;
  let estEdges = 0;
  let prevOff = 0;
  for (let i = 0; i < numCells; i++) {
    const endOff = Number(offsets[i]);
    const nNodes = endOff - prevOff;
    prevOff = endOff;
    const rawType = types ? Number(types[i]) : defaultType;
    const tName = VTK_CELL_NAMES[rawType] ?? `VTK_TYPE_${rawType}`;
    summary[tName] = (summary[tName] ?? 0) + 1;

    const baseType = QUADRATIC_TO_LINEAR[rawType] ?? rawType;
    if (baseType === 3 && nNodes >= 2) {
      estEdges += 1;
    } else if (baseType === 4 && nNodes >= 2) {
      estEdges += nNodes - 1;
    } else if (baseType === 5 && nNodes >= 3) {
      estDirectPolysLen += 4;
      estDirectCount += 1;
    } else if (baseType === 6 && nNodes >= 3) {
      estDirectPolysLen += (nNodes - 2) * 4;
      estDirectCount += nNodes - 2;
    } else if ((baseType === 8 || baseType === 9) && nNodes >= 4) {
      estDirectPolysLen += 5;
      estDirectCount += 1;
    } else if (baseType === 7 && nNodes >= 3) {
      estDirectPolysLen += 1 + nNodes;
      estDirectCount += 1;
    } else {
      const tpl = VOLUME_CELL_FACES[baseType];
      if (tpl) estVolFaces += tpl.length;
    }
  }

  // Typed open-addressing edge table (zero string allocations)
  let edgeCount = 0;
  let edgeLo = new Uint32Array(Math.max(1, estEdges));
  let edgeHi = new Uint32Array(Math.max(1, estEdges));
  let edgeMask = nextPow2(Math.max(8, estEdges * 2)) - 1;
  let edgeTable = new Int32Array(edgeMask + 1);
  edgeTable.fill(-1);

  const addEdge = (u: number, v: number): void => {
    const lo = u < v ? u : v;
    const hi = u < v ? v : u;
    if (edgeCount >= edgeLo.length) {
      const grow = edgeLo.length * 2;
      const nLo = new Uint32Array(grow);
      const nHi = new Uint32Array(grow);
      nLo.set(edgeLo);
      nHi.set(edgeHi);
      edgeLo = nLo;
      edgeHi = nHi;
    }
    if (edgeCount * 2 >= edgeTable.length) {
      edgeMask = edgeTable.length * 2 - 1;
      edgeTable = new Int32Array(edgeMask + 1);
      edgeTable.fill(-1);
      for (let i = 0; i < edgeCount; i++) {
        let eh = Math.imul(edgeLo[i] ^ 0x9e3779b9, 0x85ebca6b);
        eh = (eh ^ Math.imul(edgeHi[i], 0xc2b2ae35)) >>> 0;
        let sl = eh & edgeMask;
        while (edgeTable[sl] !== -1) sl = (sl + 1) & edgeMask;
        edgeTable[sl] = i;
      }
    }
    let h = Math.imul(lo ^ 0x9e3779b9, 0x85ebca6b);
    h = (h ^ Math.imul(hi, 0xc2b2ae35)) >>> 0;
    let slot = h & edgeMask;
    while (true) {
      const cur = edgeTable[slot];
      if (cur === -1) {
        edgeLo[edgeCount] = lo;
        edgeHi[edgeCount] = hi;
        edgeTable[slot] = edgeCount;
        edgeCount++;
        return;
      }
      if (edgeLo[cur] === lo && edgeHi[cur] === hi) return;
      slot = (slot + 1) & edgeMask;
    }
  };

  // Exact-sized typed direct polygon buffers & typed open-addressing volume face table
  const directPolys = new Uint32Array(estDirectPolysLen);
  const directSrc = new Uint32Array(estDirectCount);
  let directPos = 0;
  let directIdx = 0;

  const faceCap = Math.max(1, estVolFaces);
  const fOrig0 = new Uint32Array(faceCap);
  const fOrig1 = new Uint32Array(faceCap);
  const fOrig2 = new Uint32Array(faceCap);
  const fOrig3 = new Uint32Array(faceCap);
  const fSort0 = new Uint32Array(faceCap);
  const fSort1 = new Uint32Array(faceCap);
  const fSort2 = new Uint32Array(faceCap);
  const fSort3 = new Uint32Array(faceCap);
  const fSrcCell = new Uint32Array(faceCap);
  const fActive = new Uint8Array(faceCap);
  const faceMask = nextPow2(Math.max(16, Math.ceil(faceCap * 1.65))) - 1;
  const faceTable = new Int32Array(faceMask + 1);
  faceTable.fill(-1);
  let faceCount = 0;
  let activeVolFaceCount = 0;
  let activeVolPolysLen = 0;
  let numVolume = 0;

  let start = 0;
  for (let cellIdx = 0; cellIdx < numCells; cellIdx++) {
    const end = Number(offsets[cellIdx]);
    const nNodes = end - start;
    const rawType = types ? Number(types[cellIdx]) : defaultType;
    const baseType = QUADRATIC_TO_LINEAR[rawType] ?? rawType;

    if (baseType === 3 && nNodes >= 2) {
      addEdge(Number(conn[start]), Number(conn[start + 1]));
    } else if (baseType === 4 && nNodes >= 2) {
      for (let k = 0; k < nNodes - 1; k++) {
        addEdge(Number(conn[start + k]), Number(conn[start + k + 1]));
      }
    } else if (baseType === 5 && nNodes >= 3) {
      directPolys[directPos++] = 3;
      directPolys[directPos++] = Number(conn[start]);
      directPolys[directPos++] = Number(conn[start + 1]);
      directPolys[directPos++] = Number(conn[start + 2]);
      directSrc[directIdx++] = cellIdx;
    } else if (baseType === 6 && nNodes >= 3) {
      for (let k = 0; k < nNodes - 2; k++) {
        directPolys[directPos++] = 3;
        directPolys[directPos++] = Number(conn[start + k]);
        directPolys[directPos++] = Number(conn[start + (k % 2 === 0 ? k + 1 : k + 2)]);
        directPolys[directPos++] = Number(conn[start + (k % 2 === 0 ? k + 2 : k + 1)]);
        directSrc[directIdx++] = cellIdx;
      }
    } else if (baseType === 8 && nNodes >= 4) {
      directPolys[directPos++] = 4;
      directPolys[directPos++] = Number(conn[start]);
      directPolys[directPos++] = Number(conn[start + 1]);
      directPolys[directPos++] = Number(conn[start + 3]);
      directPolys[directPos++] = Number(conn[start + 2]);
      directSrc[directIdx++] = cellIdx;
    } else if (baseType === 9 && nNodes >= 4) {
      directPolys[directPos++] = 4;
      directPolys[directPos++] = Number(conn[start]);
      directPolys[directPos++] = Number(conn[start + 1]);
      directPolys[directPos++] = Number(conn[start + 2]);
      directPolys[directPos++] = Number(conn[start + 3]);
      directSrc[directIdx++] = cellIdx;
    } else if (baseType === 7 && nNodes >= 3) {
      directPolys[directPos++] = nNodes;
      for (let k = 0; k < nNodes; k++) {
        directPolys[directPos++] = Number(conn[start + k]);
      }
      directSrc[directIdx++] = cellIdx;
    } else {
      const template = VOLUME_CELL_FACES[baseType];
      if (template) {
        numVolume++;
        for (let t = 0; t < template.length; t++) {
          const lf = template[t];
          const k = lf.length;
          if (k === 3) {
            if (lf[0] >= nNodes || lf[1] >= nNodes || lf[2] >= nNodes) continue;
          } else {
            if (lf[0] >= nNodes || lf[1] >= nNodes || lf[2] >= nNodes || lf[3] >= nNodes) continue;
          }
          const v0 = Number(conn[start + lf[0]]) >>> 0;
          const v1 = Number(conn[start + lf[1]]) >>> 0;
          const v2 = Number(conn[start + lf[2]]) >>> 0;
          const v3 = k === 4 ? (Number(conn[start + lf[3]]) >>> 0) : UINT32_SENTINEL;

          const [a, b, c, d, h] = sortQuadTuple(v0, v1, v2, v3);
          let slot = h & faceMask;

          while (true) {
            const cur = faceTable[slot];
            if (cur === -1) {
              fOrig0[faceCount] = v0;
              fOrig1[faceCount] = v1;
              fOrig2[faceCount] = v2;
              fOrig3[faceCount] = v3;
              fSort0[faceCount] = a;
              fSort1[faceCount] = b;
              fSort2[faceCount] = c;
              fSort3[faceCount] = d;
              fSrcCell[faceCount] = cellIdx;
              fActive[faceCount] = 1;
              faceTable[slot] = faceCount;
              faceCount++;
              activeVolFaceCount++;
              activeVolPolysLen += 1 + k;
              break;
            }
            if (
              fSort0[cur] === a &&
              fSort1[cur] === b &&
              fSort2[cur] === c &&
              fSort3[cur] === d
            ) {
              if (fActive[cur] === 1) {
                fActive[cur] = 0;
                activeVolFaceCount--;
                activeVolPolysLen -= fOrig3[cur] === UINT32_SENTINEL ? 4 : 5;
              }
              break;
            }
            slot = (slot + 1) & faceMask;
          }
        }
      }
    }
    start = end;
  }

  // Suppress exposed 3D volume boundary faces that duplicate explicit direct 2D polygons
  const directPartners = new Int32Array(directIdx);
  directPartners.fill(-1);
  if (directIdx > 0 && activeVolFaceCount > 0) {
    const dCap = Math.max(1, directIdx);
    const d0 = new Uint32Array(dCap);
    const d1 = new Uint32Array(dCap);
    const d2 = new Uint32Array(dCap);
    const d3 = new Uint32Array(dCap);
    const dSurfIdx = new Int32Array(dCap);
    const dMask = nextPow2(Math.max(16, Math.ceil(dCap * 2))) - 1;
    const dTable = new Int32Array(dMask + 1);
    dTable.fill(-1);
    let dCount = 0;
    let dp = 0;
    let curDirectIdx = 0;
    while (dp < directPos) {
      const k = directPolys[dp];
      if (k === 3 || k === 4) {
        const v3 = k === 4 ? directPolys[dp + 4] : UINT32_SENTINEL;
        const [a, b, c, d, h] = sortQuadTuple(
          directPolys[dp + 1],
          directPolys[dp + 2],
          directPolys[dp + 3],
          v3
        );
        let sl = h & dMask;
        while (dTable[sl] !== -1) {
          const cur = dTable[sl];
          if (d0[cur] === a && d1[cur] === b && d2[cur] === c && d3[cur] === d) break;
          sl = (sl + 1) & dMask;
        }
        if (dTable[sl] === -1) {
          d0[dCount] = a;
          d1[dCount] = b;
          d2[dCount] = c;
          d3[dCount] = d;
          dSurfIdx[dCount] = curDirectIdx;
          dTable[sl] = dCount;
          dCount++;
        }
      }
      dp += 1 + k;
      curDirectIdx++;
    }
    if (dCount > 0) {
      for (let i = 0; i < faceCount; i++) {
        if (fActive[i] === 0) continue;
        const [, , , , h] = sortQuadTuple(fSort0[i], fSort1[i], fSort2[i], fSort3[i]);
        let sl = h & dMask;
        while (dTable[sl] !== -1) {
          const cur = dTable[sl];
          if (
            d0[cur] === fSort0[i] &&
            d1[cur] === fSort1[i] &&
            d2[cur] === fSort2[i] &&
            d3[cur] === fSort3[i]
          ) {
            if (directPartners[dSurfIdx[cur]] === -1) {
              directPartners[dSurfIdx[cur]] = fSrcCell[i];
            }
            fActive[i] = 0;
            activeVolFaceCount--;
            activeVolPolysLen -= fOrig3[i] === UINT32_SENTINEL ? 4 : 5;
            break;
          }
          sl = (sl + 1) & dMask;
        }
      }
    }
  }

  const totalSurfaceCells = directIdx + activeVolFaceCount;
  const polys = new Uint32Array(directPos + activeVolPolysLen);
  const surfaceToCell = new Uint32Array(totalSurfaceCells);
  const surfaceVolumePartners = new Int32Array(totalSurfaceCells);
  surfaceVolumePartners.fill(-1);
  if (directIdx > 0) {
    surfaceVolumePartners.set(directPartners, 0);
  }

  if (directPos > 0) {
    polys.set(directPolys.subarray(0, directPos), 0);
    surfaceToCell.set(directSrc.subarray(0, directIdx), 0);
  }

  let wp = directPos;
  let wc = directIdx;
  for (let i = 0; i < faceCount; i++) {
    if (fActive[i] === 0) continue;
    const v3 = fOrig3[i];
    if (v3 === UINT32_SENTINEL) {
      polys[wp++] = 3;
      polys[wp++] = fOrig0[i];
      polys[wp++] = fOrig1[i];
      polys[wp++] = fOrig2[i];
    } else {
      polys[wp++] = 4;
      polys[wp++] = fOrig0[i];
      polys[wp++] = fOrig1[i];
      polys[wp++] = fOrig2[i];
      polys[wp++] = v3;
    }
    surfaceToCell[wc++] = fSrcCell[i];
  }

  const lines = new Uint32Array(edgeCount * 3);
  for (let i = 0; i < edgeCount; i++) {
    lines[i * 3] = 2;
    lines[i * 3 + 1] = edgeLo[i];
    lines[i * 3 + 2] = edgeHi[i];
  }

  // Optional VTK_POLYHEDRON (42) explicit face-stream outer-skin extraction (shared by VTU, MED POE, XDMF Polyhedron)
  if (polyFaces && polyFaceOffsets && polyFaces.length > 0 && polyFaceOffsets.length > 0) {
    const pFaceMap = new Map<string, { verts: number[]; srcCell: number; active: boolean }>();
    let prevEnd = 0;
    let numPolyhedra = 0;
    for (let ci = 0; ci < numCells; ci++) {
      const rawType = types ? Number(types[ci]) : defaultType;
      const fEnd = ci < polyFaceOffsets.length ? Number(polyFaceOffsets[ci]) : -1;
      if (rawType !== 42 || fEnd < 0 || fEnd <= prevEnd) continue;
      numPolyhedra++;
      let p = prevEnd;
      const nFaces = Number(polyFaces[p++]);
      for (let fi = 0; fi < nFaces && p < fEnd; fi++) {
        const nv = Number(polyFaces[p++]);
        if (nv < 3 || p + nv > fEnd) {
          p += Math.max(0, nv);
          continue;
        }
        const verts = new Array<number>(nv);
        for (let vi = 0; vi < nv; vi++) verts[vi] = Number(polyFaces[p++]) >>> 0;
        const key = [...verts].sort((a, b) => a - b).join(',');
        const existing = pFaceMap.get(key);
        if (!existing) {
          pFaceMap.set(key, { verts, srcCell: ci, active: true });
        } else {
          existing.active = false;
        }
      }
      prevEnd = fEnd;
    }

    if (numPolyhedra > 0) {
      // Cross-deduplicate standard 2D direct faces & 3D volume faces against polyhedron faces
      const keepStdMask = new Uint8Array(totalSurfaceCells);
      keepStdMask.fill(1);
      let keptStdCount = totalSurfaceCells;
      let keptStdPolyLen = polys.length;
      if (totalSurfaceCells > 0 && pFaceMap.size > 0) {
        let sp = 0;
        for (let si = 0; si < totalSurfaceCells && sp < polys.length; si++) {
          const nv = polys[sp];
          const verts = new Array<number>(nv);
          for (let k = 0; k < nv; k++) verts[k] = polys[sp + 1 + k];
          const key = verts.sort((a, b) => a - b).join(',');
          const match = pFaceMap.get(key);
          if (match && match.active) {
            match.active = false;
            if (si < directIdx) {
              // Direct 2D face sits on polyhedron boundary -> keep 2D face & record 3D partner
              surfaceVolumePartners[si] = match.srcCell;
            } else {
              // Shared internal interface between standard 3D volume cell & polyhedron -> cancel both
              keepStdMask[si] = 0;
              keptStdCount--;
              keptStdPolyLen -= 1 + nv;
            }
          }
          sp += 1 + nv;
        }
      }

      let extraPolyLen = 0;
      let extraSurfCount = 0;
      const pEdges = new Set<string>();
      const pEdgeList: number[] = [];
      for (const entry of pFaceMap.values()) {
        if (!entry.active) continue;
        extraPolyLen += 1 + entry.verts.length;
        extraSurfCount++;
        const nv = entry.verts.length;
        for (let k = 0; k < nv; k++) {
          const u = entry.verts[k];
          const v = entry.verts[(k + 1) % nv];
          const lo = u < v ? u : v;
          const hi = u < v ? v : u;
          const ek = `${lo},${hi}`;
          if (!pEdges.has(ek)) {
            pEdges.add(ek);
            pEdgeList.push(2, lo, hi);
          }
        }
      }
      if (extraSurfCount > 0 || keptStdCount !== totalSurfaceCells) {
        const mergedPolys = new Uint32Array(keptStdPolyLen + extraPolyLen);
        const mergedSrc = new Uint32Array(keptStdCount + extraSurfCount);
        const mergedPartners = new Int32Array(keptStdCount + extraSurfCount);
        mergedPartners.fill(-1);
        let mp = 0;
        let ms = 0;
        if (keptStdCount === totalSurfaceCells) {
          mergedPolys.set(polys, 0);
          mergedSrc.set(surfaceToCell, 0);
          mergedPartners.set(surfaceVolumePartners, 0);
          mp = polys.length;
          ms = totalSurfaceCells;
        } else {
          let sp = 0;
          for (let si = 0; si < totalSurfaceCells && sp < polys.length; si++) {
            const nv = polys[sp];
            if (keepStdMask[si]) {
              for (let k = 0; k <= nv; k++) mergedPolys[mp++] = polys[sp + k];
              mergedSrc[ms] = surfaceToCell[si];
              mergedPartners[ms] = surfaceVolumePartners[si];
              ms++;
            }
            sp += 1 + nv;
          }
        }
        for (const entry of pFaceMap.values()) {
          if (!entry.active) continue;
          mergedPolys[mp++] = entry.verts.length;
          for (const v of entry.verts) mergedPolys[mp++] = v;
          mergedSrc[ms++] = entry.srcCell;
        }
        const mergedLines = new Uint32Array(lines.length + pEdgeList.length);
        mergedLines.set(lines, 0);
        for (let k = 0; k < pEdgeList.length; k++) mergedLines[lines.length + k] = pEdgeList[k];
        const mergedRes: SurfaceExtractResult = {
          polys: mergedPolys,
          lines: mergedLines,
          surfaceToCell: mergedSrc,
          surfaceVolumePartners: mergedPartners,
          summary,
          numVolumeCells: numVolume + numPolyhedra,
          numSurfaceCells: keptStdCount + extraSurfCount,
        };
        if (typeof process !== 'undefined' && process.env?.FEM_SUBDIVIDE_QUADRATIC === '1') {
          return subdivideQuadraticSurfaceFlat(conn, offsets, types, numCells, mergedRes);
        }
        return mergedRes;
      }
      numVolume += numPolyhedra;
    }
  }

  const baseResult: SurfaceExtractResult = {
    polys,
    lines,
    surfaceToCell,
    surfaceVolumePartners,
    summary,
    numVolumeCells: numVolume,
    numSurfaceCells: totalSurfaceCells,
  };
  if (typeof process !== 'undefined' && process.env?.FEM_SUBDIVIDE_QUADRATIC === '1') {
    return subdivideQuadraticSurfaceFlat(conn, offsets, types, numCells, baseResult);
  }
  return baseResult;
}

const QUADRATIC_TET10_FACES: ReadonlyArray<[number, number, number, number, number, number]> = [
  [0, 2, 1, 6, 5, 4],
  [0, 1, 3, 4, 8, 7],
  [1, 2, 3, 5, 9, 8],
  [2, 0, 3, 6, 7, 9],
];

const QUADRATIC_HEX20_FACES: ReadonlyArray<[number, number, number, number, number, number, number, number]> = [
  [0, 3, 2, 1, 11, 10, 9, 8],
  [4, 5, 6, 7, 12, 13, 14, 15],
  [0, 1, 5, 4, 8, 17, 12, 16],
  [1, 2, 6, 5, 9, 18, 13, 17],
  [2, 3, 7, 6, 10, 19, 14, 18],
  [3, 0, 4, 7, 11, 16, 15, 19],
];

const QUADRATIC_WEDGE15_TRI_FACES: ReadonlyArray<[number, number, number, number, number, number]> = [
  [0, 1, 2, 6, 7, 8],
  [3, 5, 4, 11, 10, 9],
];

const QUADRATIC_WEDGE15_QUAD_FACES: ReadonlyArray<[number, number, number, number, number, number, number, number]> = [
  [0, 3, 4, 1, 12, 9, 13, 6],
  [1, 4, 5, 2, 13, 10, 14, 7],
  [2, 5, 3, 0, 14, 11, 12, 8],
];

const QUADRATIC_PYR13_QUAD_FACES: ReadonlyArray<[number, number, number, number, number, number, number, number]> = [
  [0, 3, 2, 1, 8, 7, 6, 5],
];

const QUADRATIC_PYR13_TRI_FACES: ReadonlyArray<[number, number, number, number, number, number]> = [
  [0, 1, 4, 5, 10, 9],
  [1, 2, 4, 6, 11, 10],
  [2, 3, 4, 7, 12, 11],
  [3, 0, 4, 8, 9, 12],
];

const QUADRATIC_HEX27_FACES: ReadonlyArray<[number, number, number, number, number, number, number, number, number]> = [
  [0, 3, 2, 1, 11, 10, 9, 8, 24],
  [4, 5, 6, 7, 12, 13, 14, 15, 25],
  [0, 1, 5, 4, 8, 17, 12, 16, 22],
  [1, 2, 6, 5, 9, 18, 13, 17, 21],
  [2, 3, 7, 6, 10, 19, 14, 18, 23],
  [3, 0, 4, 7, 11, 16, 15, 19, 20],
];

/**
 * Subdivide exterior 2nd-order curved faces (TRIA6=22, QUAD8=23, TET10=24, HEX20=25, WEDGE15=26, PYR13=27, QUAD9=28, HEX27=29)
 * using their existing mid-edge/face-center nodes (zero new vertices, exact C0 watertight continuity).
 */
export function subdivideQuadraticSurfaceFlat(
  conn: ArrayLike<number>,
  offsets: ArrayLike<number>,
  types: ArrayLike<number> | null,
  numCells: number,
  surf: SurfaceExtractResult
): SurfaceExtractResult {
  if (!types || numCells === 0 || surf.numSurfaceCells === 0) return surf;
  let hasQuad = false;
  for (let i = 0; i < numCells; i++) {
    const t = Number(types[i]);
    if (t === 22 || t === 23 || t === 24 || t === 25 || t === 26 || t === 27 || t === 28 || t === 29) {
      hasQuad = true;
      break;
    }
  }
  if (!hasQuad) return surf;

  const outPolys: number[] = [];
  const outMap: number[] = [];
  const outPartners: number[] = [];
  const { polys, surfaceToCell, surfaceVolumePartners } = surf;
  let p = 0;
  let sIdx = 0;

  const emitTri = (a: number, b: number, c: number, src: number, partner: number): void => {
    outPolys.push(3, a, b, c);
    outMap.push(src);
    outPartners.push(partner);
  };
  const emitQuad = (a: number, b: number, c: number, d: number, src: number, partner: number): void => {
    outPolys.push(4, a, b, c, d);
    outMap.push(src);
    outPartners.push(partner);
  };
  const emitTria6 = (n0: number, n1: number, n2: number, m01: number, m12: number, m20: number, src: number, partner: number): void => {
    emitTri(n0, m01, m20, src, partner);
    emitTri(m01, n1, m12, src, partner);
    emitTri(m20, m12, n2, src, partner);
    emitTri(m01, m12, m20, src, partner);
  };
  const emitQuad8 = (
    n0: number, n1: number, n2: number, n3: number,
    m01: number, m12: number, m23: number, m30: number,
    src: number, partner: number
  ): void => {
    emitTri(n0, m01, m30, src, partner);
    emitTri(m01, n1, m12, src, partner);
    emitTri(m12, n2, m23, src, partner);
    emitTri(m23, n3, m30, src, partner);
    emitQuad(m01, m12, m23, m30, src, partner);
  };

  while (p < polys.length && sIdx < surf.numSurfaceCells) {
    const k = polys[p];
    const src = surfaceToCell[sIdx];
    const partner = surfaceVolumePartners ? surfaceVolumePartners[sIdx] : -1;
    const rawType = src < numCells ? Number(types[src]) : 0;
    const cStart = src > 0 ? Number(offsets[src - 1]) : 0;
    const cEnd = src < numCells ? Number(offsets[src]) : cStart;
    const cLen = cEnd - cStart;
    let subdivided = false;

    if (rawType === 22 && k === 3 && cLen >= 6) {
      emitTria6(
        Number(conn[cStart]), Number(conn[cStart + 1]), Number(conn[cStart + 2]),
        Number(conn[cStart + 3]), Number(conn[cStart + 4]), Number(conn[cStart + 5]),
        src, partner
      );
      subdivided = true;
    } else if (rawType === 28 && k === 4 && cLen >= 9) {
      const n0 = Number(conn[cStart]), n1 = Number(conn[cStart + 1]), n2 = Number(conn[cStart + 2]), n3 = Number(conn[cStart + 3]);
      const m01 = Number(conn[cStart + 4]), m12 = Number(conn[cStart + 5]), m23 = Number(conn[cStart + 6]), m30 = Number(conn[cStart + 7]);
      const ctr = Number(conn[cStart + 8]);
      emitQuad(n0, m01, ctr, m30, src, partner);
      emitQuad(m01, n1, m12, ctr, src, partner);
      emitQuad(ctr, m12, n2, m23, src, partner);
      emitQuad(m30, ctr, m23, n3, src, partner);
      subdivided = true;
    } else if (rawType === 23 && k === 4 && cLen >= 8) {
      emitQuad8(
        Number(conn[cStart]), Number(conn[cStart + 1]), Number(conn[cStart + 2]), Number(conn[cStart + 3]),
        Number(conn[cStart + 4]), Number(conn[cStart + 5]), Number(conn[cStart + 6]), Number(conn[cStart + 7]),
        src, partner
      );
      subdivided = true;
    } else if (rawType === 24 && k === 3 && cLen >= 10) {
      const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3];
      for (const tpl of QUADRATIC_TET10_FACES) {
        const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]);
        if (a === f0 && b === f1 && c === f2) {
          emitTria6(a, b, c, Number(conn[cStart + tpl[3]]), Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), src, partner);
          subdivided = true;
          break;
        }
      }
    } else if (rawType === 25 && k === 4 && cLen >= 20) {
      const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3], f3 = polys[p + 4];
      for (const tpl of QUADRATIC_HEX20_FACES) {
        const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]), d = Number(conn[cStart + tpl[3]]);
        if (a === f0 && b === f1 && c === f2 && d === f3) {
          emitQuad8(
            a, b, c, d,
            Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), Number(conn[cStart + tpl[6]]), Number(conn[cStart + tpl[7]]),
            src, partner
          );
          subdivided = true;
          break;
        }
      }
    } else if (rawType === 26 && cLen >= 15) {
      if (k === 3) {
        const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3];
        for (const tpl of QUADRATIC_WEDGE15_TRI_FACES) {
          const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]);
          if (a === f0 && b === f1 && c === f2) {
            emitTria6(a, b, c, Number(conn[cStart + tpl[3]]), Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), src, partner);
            subdivided = true;
            break;
          }
        }
      } else if (k === 4) {
        const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3], f3 = polys[p + 4];
        for (const tpl of QUADRATIC_WEDGE15_QUAD_FACES) {
          const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]), d = Number(conn[cStart + tpl[3]]);
          if (a === f0 && b === f1 && c === f2 && d === f3) {
            emitQuad8(
              a, b, c, d,
              Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), Number(conn[cStart + tpl[6]]), Number(conn[cStart + tpl[7]]),
              src, partner
            );
            subdivided = true;
            break;
          }
        }
      }
    } else if (rawType === 27 && cLen >= 13) {
      if (k === 4) {
        const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3], f3 = polys[p + 4];
        for (const tpl of QUADRATIC_PYR13_QUAD_FACES) {
          const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]), d = Number(conn[cStart + tpl[3]]);
          if (a === f0 && b === f1 && c === f2 && d === f3) {
            emitQuad8(
              a, b, c, d,
              Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), Number(conn[cStart + tpl[6]]), Number(conn[cStart + tpl[7]]),
              src, partner
            );
            subdivided = true;
            break;
          }
        }
      } else if (k === 3) {
        const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3];
        for (const tpl of QUADRATIC_PYR13_TRI_FACES) {
          const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]);
          if (a === f0 && b === f1 && c === f2) {
            emitTria6(a, b, c, Number(conn[cStart + tpl[3]]), Number(conn[cStart + tpl[4]]), Number(conn[cStart + tpl[5]]), src, partner);
            subdivided = true;
            break;
          }
        }
      }
    } else if (rawType === 29 && k === 4 && cLen >= 27) {
      const f0 = polys[p + 1], f1 = polys[p + 2], f2 = polys[p + 3], f3 = polys[p + 4];
      for (const tpl of QUADRATIC_HEX27_FACES) {
        const a = Number(conn[cStart + tpl[0]]), b = Number(conn[cStart + tpl[1]]), c = Number(conn[cStart + tpl[2]]), d = Number(conn[cStart + tpl[3]]);
        if (a === f0 && b === f1 && c === f2 && d === f3) {
          const m01 = Number(conn[cStart + tpl[4]]), m12 = Number(conn[cStart + tpl[5]]), m23 = Number(conn[cStart + tpl[6]]), m30 = Number(conn[cStart + tpl[7]]);
          const ctr = Number(conn[cStart + tpl[8]]);
          emitQuad(a, m01, ctr, m30, src, partner);
          emitQuad(m01, b, m12, ctr, src, partner);
          emitQuad(ctr, m12, c, m23, src, partner);
          emitQuad(m30, ctr, m23, d, src, partner);
          subdivided = true;
          break;
        }
      }
    }

    if (!subdivided) {
      outPolys.push(k);
      for (let j = 1; j <= k; j++) outPolys.push(polys[p + j]);
      outMap.push(src);
      outPartners.push(partner);
    }
    p += 1 + k;
    sIdx++;
  }

  return {
    ...surf,
    polys: Uint32Array.from(outPolys),
    surfaceToCell: Uint32Array.from(outMap),
    surfaceVolumePartners: Int32Array.from(outPartners),
    numSurfaceCells: outMap.length,
  };
}

export function extractSurfaceAndWireframe(cells: CellItem[]): SurfaceExtractResult {
  let totalConn = 0;
  for (let i = 0; i < cells.length; i++) {
    totalConn += cells[i].nodes.length;
  }
  const conn = new Int32Array(totalConn);
  const offsets = new Int32Array(cells.length);
  const types = new Int32Array(cells.length);
  let cursor = 0;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    types[i] = c.type;
    for (let k = 0; k < c.nodes.length; k++) {
      conn[cursor++] = c.nodes[k];
    }
    offsets[i] = cursor;
  }
  return extractSurfaceAndWireframeFlat(conn, offsets, types, cells.length);
}

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

function parseXmlAttrs(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

export function parseXmlTree(xml: string): XmlNode {
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const root: XmlNode = { tag: '__root__', attrs: {}, text: '', children: [] };
  const stack: XmlNode[] = [root];

  const tokenRe = /<(\/?)([A-Za-z0-9_:-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[5] !== undefined) {
      const top = stack[stack.length - 1];
      if (top) top.text += m[5];
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2];
    const attrStr = m[3] ?? '';
    const isSelfClose = m[4] === '/';

    if (isClose) {
      while (stack.length > 1) {
        const popped = stack.pop()!;
        if (popped.tag === tag) break;
      }
    } else {
      const node: XmlNode = {
        tag,
        attrs: parseXmlAttrs(attrStr),
        text: '',
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      if (!isSelfClose) {
        stack.push(node);
      }
    }
  }
  if (root.children.length === 0) {
    throw new Error('Empty or invalid XML document');
  }
  return root.children[0];
}

function findChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

function findChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((c) => c.tag === tag);
}

function readUintHeader(
  buf: Uint8Array,
  offset: number,
  littleEndian: boolean,
  headerType: string
): { value: number; byteSize: number } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (headerType === 'UInt64') {
    const big = view.getBigUint64(offset, littleEndian);
    return { value: Number(big), byteSize: 8 };
  }
  return { value: view.getUint32(offset, littleEndian), byteSize: 4 };
}

function decompressVtkZlib(
  payload: Uint8Array,
  offset: number,
  littleEndian: boolean,
  headerType: string
): Uint8Array {
  const hSize = headerType === 'UInt64' ? 8 : 4;
  if (offset + 3 * hSize > payload.byteLength) {
    throw new Error('Truncated VTK zlib block header');
  }
  const numBlocks = readUintHeader(payload, offset, littleEndian, headerType).value;
  const tableEnd = offset + (3 + numBlocks) * hSize;
  if (tableEnd > payload.byteLength) {
    throw new Error('Truncated VTK zlib block table');
  }
  const compSizes: number[] = [];
  for (let i = 0; i < numBlocks; i++) {
    compSizes.push(
      readUintHeader(payload, offset + (3 + i) * hSize, littleEndian, headerType).value
    );
  }
  const parts: Buffer[] = [];
  let cursor = tableEnd;
  for (const csize of compSizes) {
    const slice = payload.subarray(cursor, cursor + csize);
    parts.push(zlib.inflateSync(slice));
    cursor += csize;
  }
  return new Uint8Array(Buffer.concat(parts));
}

function decodeInlineBinary(
  b64Text: string,
  compressed: boolean,
  littleEndian: boolean,
  headerType: string
): Uint8Array {
  const cleaned = b64Text.replace(/\s+/g, '');
  if (!cleaned) return new Uint8Array(0);
  const firstPad = cleaned.indexOf('=');
  let raw: Uint8Array;
  if (firstPad !== -1) {
    let endFirst = firstPad;
    while (endFirst < cleaned.length && cleaned[endFirst] === '=') endFirst++;
    if (endFirst < cleaned.length) {
      const b1 = Buffer.from(cleaned.slice(0, endFirst), 'base64');
      const b2 = Buffer.from(cleaned.slice(endFirst), 'base64');
      raw = new Uint8Array(Buffer.concat([b1, b2]));
    } else {
      raw = new Uint8Array(Buffer.from(cleaned, 'base64'));
    }
  } else {
    raw = new Uint8Array(Buffer.from(cleaned, 'base64'));
  }

  if (compressed) {
    return decompressVtkZlib(raw, 0, littleEndian, headerType);
  }
  const hdr = readUintHeader(raw, 0, littleEndian, headerType);
  return raw.subarray(hdr.byteSize, hdr.byteSize + hdr.value);
}

const HOST_LITTLE_ENDIAN =
  new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

function bytesToTypedNumbers(
  raw: Uint8Array,
  vtkType: string,
  littleEndian: boolean
): NumericTypedArray {
  const fastLe = littleEndian && HOST_LITTLE_ENDIAN;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  switch (vtkType) {
    case 'Float32': {
      const n = Math.floor(raw.byteLength / 4);
      if (fastLe) {
        const copy = new Uint8Array(n * 4);
        copy.set(raw.subarray(0, n * 4));
        return new Float32Array(copy.buffer);
      }
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, littleEndian);
      return out;
    }
    case 'Float64': {
      const n = Math.floor(raw.byteLength / 8);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getFloat64(i * 8, littleEndian);
      return out;
    }
    case 'Int32': {
      const n = Math.floor(raw.byteLength / 4);
      if (fastLe) {
        const copy = new Uint8Array(n * 4);
        copy.set(raw.subarray(0, n * 4));
        return new Int32Array(copy.buffer);
      }
      const out = new Int32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt32(i * 4, littleEndian);
      return out;
    }
    case 'UInt32': {
      const n = Math.floor(raw.byteLength / 4);
      if (fastLe) {
        const copy = new Uint8Array(n * 4);
        copy.set(raw.subarray(0, n * 4));
        return new Uint32Array(copy.buffer);
      }
      const out = new Uint32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getUint32(i * 4, littleEndian);
      return out;
    }
    case 'Int64': {
      const n = Math.floor(raw.byteLength / 8);
      const out = new Float64Array(n);
      if (littleEndian) {
        for (let i = 0; i < n; i++) {
          const lo = view.getUint32(i * 8, true);
          const hi = view.getInt32(i * 8 + 4, true);
          out[i] = hi * 4294967296 + lo;
        }
      } else {
        for (let i = 0; i < n; i++) out[i] = Number(view.getBigInt64(i * 8, false));
      }
      return out;
    }
    case 'UInt64': {
      const n = Math.floor(raw.byteLength / 8);
      const out = new Float64Array(n);
      if (littleEndian) {
        for (let i = 0; i < n; i++) {
          const lo = view.getUint32(i * 8, true);
          const hi = view.getUint32(i * 8 + 4, true);
          out[i] = hi * 4294967296 + lo;
        }
      } else {
        for (let i = 0; i < n; i++) out[i] = Number(view.getBigUint64(i * 8, false));
      }
      return out;
    }
    case 'Int16': {
      const n = Math.floor(raw.byteLength / 2);
      if (fastLe) {
        const copy = new Uint8Array(n * 2);
        copy.set(raw.subarray(0, n * 2));
        return new Int16Array(copy.buffer);
      }
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, littleEndian);
      return out;
    }
    case 'UInt16': {
      const n = Math.floor(raw.byteLength / 2);
      if (fastLe) {
        const copy = new Uint8Array(n * 2);
        copy.set(raw.subarray(0, n * 2));
        return new Uint16Array(copy.buffer);
      }
      const out = new Uint16Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getUint16(i * 2, littleEndian);
      return out;
    }
    case 'Int8': {
      return new Int8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    }
    case 'UInt8': {
      const out = new Uint8Array(raw.byteLength);
      out.set(raw);
      return out;
    }
    default:
      throw new Error(`Unsupported VTK DataArray type '${vtkType}'`);
  }
}

function parseAsciiTypedArray(text: string, isFloat: boolean): Float32Array | Int32Array {
  const nLen = text.length;
  let cap = 256;
  let count = 0;
  let fBuf = isFloat ? new Float32Array(cap) : null;
  let iBuf = isFloat ? null : new Int32Array(cap);

  let p = 0;
  while (p < nLen) {
    while (p < nLen && text.charCodeAt(p) <= 32) p++;
    if (p >= nLen) break;
    const start = p;
    while (p < nLen && text.charCodeAt(p) > 32) p++;
    const num = Number(text.slice(start, p));
    if (count === cap) {
      cap *= 2;
      if (fBuf) {
        const next = new Float32Array(cap);
        next.set(fBuf);
        fBuf = next;
      } else if (iBuf) {
        const next = new Int32Array(cap);
        next.set(iBuf);
        iBuf = next;
      }
    }
    if (fBuf) fBuf[count++] = num;
    else if (iBuf) iBuf[count++] = num | 0;
  }

  if (fBuf) return fBuf.subarray(0, count);
  return iBuf!.subarray(0, count);
}

function parseXmlDataArray(
  da: XmlNode,
  appended: Uint8Array | null,
  littleEndian: boolean,
  headerType: string,
  compressor: string
): { values: NumericTypedArray; numComponents: number } {
  const vtkType = da.attrs.type ?? 'Float32';
  const fmt = (da.attrs.format ?? 'ascii').toLowerCase();
  const numComponents = Math.max(1, parseInt(da.attrs.NumberOfComponents ?? '1', 10) || 1);
  const compressed = compressor.includes('ZLib');

  if (fmt === 'ascii') {
    const isFloat = vtkType === 'Float32' || vtkType === 'Float64';
    return { values: parseAsciiTypedArray(da.text, isFloat), numComponents };
  }

  let rawBytes: Uint8Array;
  if (fmt === 'binary') {
    rawBytes = decodeInlineBinary(da.text, compressed, littleEndian, headerType);
  } else if (fmt === 'appended') {
    if (!appended) {
      throw new Error('DataArray uses format="appended", but <AppendedData> was not found');
    }
    const offset = parseInt(da.attrs.offset ?? '0', 10);
    if (compressed) {
      rawBytes = decompressVtkZlib(appended, offset, littleEndian, headerType);
    } else {
      const hdr = readUintHeader(appended, offset, littleEndian, headerType);
      rawBytes = appended.subarray(offset + hdr.byteSize, offset + hdr.byteSize + hdr.value);
    }
  } else {
    throw new Error(`Unsupported VTK XML DataArray format '${fmt}'`);
  }

  return {
    values: bytesToTypedNumbers(rawBytes, vtkType, littleEndian),
    numComponents,
  };
}

function splitXmlAndAppended(raw: Uint8Array): { xmlText: string; appended: Uint8Array | null } {
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  const startIdx = buf.indexOf('<AppendedData');
  if (startIdx === -1) {
    return { xmlText: buf.toString('utf8'), appended: null };
  }
  const tagEnd = buf.indexOf('>', startIdx);
  const endIdx = buf.lastIndexOf('</AppendedData>');
  if (tagEnd === -1 || endIdx === -1) {
    throw new Error('Malformed <AppendedData> section in VTK XML file');
  }
  const tagHeader = buf.subarray(startIdx, tagEnd + 1).toString('utf8');
  const isBase64 = /encoding\s*=\s*["']base64["']/i.test(tagHeader);
  const xmlText =
    buf.subarray(0, startIdx).toString('utf8') +
    buf.subarray(endIdx + '</AppendedData>'.length).toString('utf8');

  const section = buf.subarray(tagEnd + 1, endIdx);
  const underscoreIdx = section.indexOf('_');
  if (underscoreIdx === -1) {
    return { xmlText, appended: new Uint8Array(0) };
  }
  const payload = section.subarray(underscoreIdx + 1);
  if (isBase64) {
    const b64Str = payload.toString('ascii').replace(/\s+/g, '');
    return { xmlText, appended: new Uint8Array(Buffer.from(b64Str, 'base64')) };
  }
  return {
    xmlText,
    appended: new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
  };
}

function toFloat32Array(values: NumericTypedArray | Float64Array | number[]): Float32Array {
  return values instanceof Float32Array ? values : new Float32Array(values);
}

function extractComponentNames(da: XmlNode, nComp: number): string[] {
  const names: string[] = [];
  for (let i = 0; i < nComp; i++) {
    const c = da.attrs[`ComponentName${i}`];
    if (c) names.push(c);
  }
  if (names.length === nComp) return names;
  if (nComp === 1) return ['Value'];
  if (nComp === 3) return ['X', 'Y', 'Z'];
  return Array.from({ length: nComp }, (_, i) => `C${i}`);
}

interface FlatCellChunk {
  conn: IndexArray;
  offsets: IndexArray;
  types: TypeArray | null;
  pointOffset: number;
  defaultType: number;
  polyFaces?: IndexArray | null;
  polyFaceOffsets?: IndexArray | null;
}

export interface RawTagField {
  name: string;
  values: NumericTypedArray | Float64Array | number[];
  numComponents: number;
  isIntegerDtype: boolean;
}

const CONTINUOUS_FIELD_RE =
  /(?:depl|disp|^u$|sigm|stress|strain|cauchy|sigma|^le$|^pe$|eps|sieq|mises|vari|temp|press|^rf$|^cf$|mode|quality_|normals|vectors|vtkghosttype|vtkoriginal)/i;
const EXPLICIT_TAG_FIELD_RE =
  /(?:^elset[_:\s]|^nset[_:\s]|^group[_:\s]|^set[_:\s]|^mask[_:\s]|entityid|physical|geometrical|material|subdomain|region|part|facettag|celltag|nodetag|marker|family|domain|boundary)/i;
const MASK_PREFIX_RE = /^(?:elset|nset|group|set|mask|boundary)[_:\s]+/i;
const LINE_VTK_TYPES = new Set([3, 4, 21, 35, 60, 68, 75]);
const VOL_VTK_TYPES = new Set([10, 11, 12, 13, 14, 24, 25, 26, 27, 29, 31, 32, 33, 42, 64, 65, 66, 67, 71, 72, 73, 74, 78, 79, 80, 81]);
const ZERO_D_VTK_TYPES = new Set([1, 2]);

function isIntegerTypedArray(arr: NumericTypedArray | Float64Array | number[]): boolean {
  return (
    arr instanceof Int8Array ||
    arr instanceof Uint8Array ||
    arr instanceof Int16Array ||
    arr instanceof Uint16Array ||
    arr instanceof Int32Array ||
    arr instanceof Uint32Array
  );
}

function classifyDiscreteArray(
  tf: RawTagField,
  expectedLen: number,
  maxUnique = 64
): { ok: boolean; isMask: boolean; ints: Int32Array } {
  if (tf.numComponents !== 1 || tf.values.length !== expectedLen || expectedLen === 0) {
    return { ok: false, isMask: false, ints: new Int32Array(0) };
  }
  if (CONTINUOUS_FIELD_RE.test(tf.name)) {
    return { ok: false, isMask: false, ints: new Int32Array(0) };
  }
  const explicitName = EXPLICIT_TAG_FIELD_RE.test(tf.name);
  if (!tf.isIntegerDtype && !explicitName) {
    return { ok: false, isMask: false, ints: new Int32Array(0) };
  }

  const ints = new Int32Array(expectedLen);
  const uniq = new Set<number>();
  let hasFinite = false;
  for (let i = 0; i < expectedLen; i++) {
    const v = Number(tf.values[i]);
    if (!Number.isFinite(v)) continue;
    hasFinite = true;
    const r = Math.round(v);
    if (!tf.isIntegerDtype && Math.abs(v - r) > 1e-4) {
      return { ok: false, isMask: false, ints: new Int32Array(0) };
    }
    ints[i] = r;
    uniq.add(r);
    if (uniq.size > maxUnique + 1) {
      return { ok: false, isMask: false, ints: new Int32Array(0) };
    }
  }
  if (!hasFinite) return { ok: false, isMask: false, ints: new Int32Array(0) };
  let nonZeroCount = 0;
  for (const u of uniq) {
    if (u !== 0) nonZeroCount++;
  }
  if (nonZeroCount === 0) return { ok: false, isMask: false, ints };
  const only01 = uniq.size <= 2 && [...uniq].every((u) => u === 0 || u === 1);
  const isMask = only01 && MASK_PREFIX_RE.test(tf.name);
  if (!isMask && nonZeroCount > maxUnique) {
    return { ok: false, isMask: false, ints };
  }
  return { ok: true, isMask, ints };
}

function countVtkCells(arr: number[] | Uint32Array): number {
  let cnt = 0;
  let i = 0;
  while (i < arr.length) {
    const nv = arr[i];
    if (nv <= 0 || i + 1 + nv > arr.length) break;
    cnt++;
    i += 1 + nv;
  }
  return cnt;
}

function extractFeatureEdgesFromPolys(
  points: Float32Array,
  polys: Uint32Array,
  cosThreshold = 0.88,
  maxEdges = 25000
): { lineSegments: number[]; nodeIndices: number[] } {
  const nPts = Math.floor(points.length / 3);
  if (nPts === 0 || polys.length === 0) {
    return { lineSegments: [], nodeIndices: [] };
  }

  // Pass 1: count faces & edge slots cleanly for typed array allocation (zero Map<bigint, number[]> heap alloc)
  let nFaces = 0;
  let nEdgeRefs = 0;
  let pi = 0;
  while (pi < polys.length) {
    const nv = polys[pi];
    if (nv < 3 || pi + 1 + nv > polys.length) break;
    nFaces++;
    nEdgeRefs += nv;
    pi += 1 + nv;
  }
  if (nFaces === 0 || nEdgeRefs === 0) {
    return { lineSegments: [], nodeIndices: [] };
  }

  const faceNormals = new Float32Array(nFaces * 3);
  const edgeKeys = new BigUint64Array(nEdgeRefs);
  const edgeFace = new Int32Array(nEdgeRefs);
  let eCursor = 0;
  let fIdx = 0;
  pi = 0;
  while (pi < polys.length) {
    const nv = polys[pi];
    if (nv < 3 || pi + 1 + nv > polys.length) break;
    const i0 = polys[pi + 1];
    const i1 = polys[pi + 2];
    const i2 = polys[pi + 3];
    const ax = points[i1 * 3] - points[i0 * 3];
    const ay = points[i1 * 3 + 1] - points[i0 * 3 + 1];
    const az = points[i1 * 3 + 2] - points[i0 * 3 + 2];
    const bx = points[i2 * 3] - points[i0 * 3];
    const by = points[i2 * 3 + 1] - points[i0 * 3 + 1];
    const bz = points[i2 * 3 + 2] - points[i0 * 3 + 2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-18) {
      nx /= nl;
      ny /= nl;
      nz /= nl;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    const nOff = fIdx * 3;
    faceNormals[nOff] = nx;
    faceNormals[nOff + 1] = ny;
    faceNormals[nOff + 2] = nz;

    for (let k = 0; k < nv; k++) {
      const a = polys[pi + 1 + k];
      const b = polys[pi + 1 + ((k + 1) % nv)];
      if (a === b || a >= nPts || b >= nPts) continue;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      edgeKeys[eCursor] = (BigInt(lo) << 32n) | BigInt(hi);
      edgeFace[eCursor] = fIdx;
      eCursor++;
    }
    pi += 1 + nv;
    fIdx++;
  }
  if (eCursor === 0) {
    return { lineSegments: [], nodeIndices: [] };
  }

  const order = new Int32Array(eCursor);
  for (let i = 0; i < eCursor; i++) order[i] = i;
  order.sort((a, b) => (edgeKeys[a] < edgeKeys[b] ? -1 : edgeKeys[a] > edgeKeys[b] ? 1 : 0));

  const lineSegments: number[] = [];
  const nodeSet = new Set<number>();
  let keptCount = 0;
  let i = 0;
  while (i < eCursor) {
    const key = edgeKeys[order[i]];
    let j = i + 1;
    while (j < eCursor && edgeKeys[order[j]] === key) j++;
    const mult = j - i;
    let keep = mult !== 2;
    if (!keep) {
      const f1 = edgeFace[order[i]] * 3;
      const f2 = edgeFace[order[i + 1]] * 3;
      const dot = Math.abs(
        faceNormals[f1] * faceNormals[f2] +
          faceNormals[f1 + 1] * faceNormals[f2 + 1] +
          faceNormals[f1 + 2] * faceNormals[f2 + 2]
      );
      if (dot < cosThreshold) keep = true;
    }
    if (keep) {
      keptCount++;
      if (keptCount > maxEdges) {
        return { lineSegments: [], nodeIndices: [] };
      }
      const u = Number(key >> 32n);
      const v = Number(key & 0xffffffffn);
      lineSegments.push(2, u, v);
      nodeSet.add(u);
      nodeSet.add(v);
    }
    i = j;
  }

  return {
    lineSegments,
    nodeIndices: Array.from(nodeSet).sort((a, b) => a - b),
  };
}

function collectCellsLineAndNodes(
  cellIndices: number[],
  conn: IndexArray,
  offsets: IndexArray,
  types: TypeArray | null
): { lineSegments: number[]; nodeIndices: number[] } {
  const lineSegments: number[] = [];
  const nodeSet = new Set<number>();
  for (const ci of cellIndices) {
    const en = Number(offsets[ci]);
    const st = ci > 0 ? Number(offsets[ci - 1]) : 0;
    const ct = types ? Number(types[ci]) : 10;
    if (LINE_VTK_TYPES.has(ct) && en - st >= 2) {
      if (ct === 4 && en - st > 2) {
        for (let p = st; p < en - 1; p++) {
          const a = Number(conn[p]);
          const b = Number(conn[p + 1]);
          lineSegments.push(2, a, b);
          nodeSet.add(a);
          nodeSet.add(b);
        }
      } else {
        const a = Number(conn[st]);
        const b = Number(conn[st + 1]);
        lineSegments.push(2, a, b);
        nodeSet.add(a);
        nodeSet.add(b);
      }
    } else {
      for (let p = st; p < en; p++) nodeSet.add(Number(conn[p]));
    }
  }
  return { lineSegments, nodeIndices: Array.from(nodeSet).sort((a, b) => a - b) };
}

class SurfLookupTs {
  private readonly sortedSrc: Uint32Array;
  private readonly surfIdx: Uint32Array;
  private readonly nSurf: number;

  constructor(surfaceToCell: Uint32Array) {
    this.nSurf = surfaceToCell.length;
    if (this.nSurf === 0) {
      this.sortedSrc = new Uint32Array(0);
      this.surfIdx = new Uint32Array(0);
      return;
    }
    const order = new Uint32Array(this.nSurf);
    for (let i = 0; i < this.nSurf; i++) order[i] = i;
    order.sort((a, b) => surfaceToCell[a] - surfaceToCell[b]);
    this.surfIdx = order;
    this.sortedSrc = new Uint32Array(this.nSurf);
    for (let i = 0; i < this.nSurf; i++) this.sortedSrc[i] = surfaceToCell[order[i]];
  }

  private lowerBound(val: number): number {
    let lo = 0;
    let hi = this.nSurf;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.sortedSrc[mid] < val) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  public lookupCells(matchedCells: number[]): number[] {
    if (this.nSurf === 0 || matchedCells.length === 0) return [];
    const out: number[] = [];
    for (const ci of matchedCells) {
      let pos = this.lowerBound(ci);
      while (pos < this.nSurf && this.sortedSrc[pos] === ci) {
        out.push(this.surfIdx[pos]);
        pos++;
      }
    }
    return out;
  }

  public lookupRange(startCell: number, endCell: number): number[] {
    if (this.nSurf === 0 || endCell <= startCell) return [];
    const lo = this.lowerBound(startCell);
    const hi = this.lowerBound(endCell);
    const out: number[] = [];
    for (let p = lo; p < hi; p++) out.push(this.surfIdx[p]);
    return out;
  }
}

export function extractCellGroupExtrasFlat(
  types: ArrayLike<number>,
  conn: ArrayLike<number>,
  offsets: ArrayLike<number>,
  surfaceToCell: Uint32Array,
  surfaceVolumePartners: Int32Array | undefined,
  matchedCells: Set<number>
): Pick<FwbGroupMeta, 'kind' | 'surfaceCellIndices' | 'lineSegments' | 'nodeIndices' | 'count'> {
  if (matchedCells.size === 0) {
    return { kind: 'element', surfaceCellIndices: [], count: 0 };
  }
  const surfIndices: number[] = [];
  for (let s = 0; s < surfaceToCell.length; s++) {
    const direct = surfaceToCell[s];
    const partner =
      surfaceVolumePartners && s < surfaceVolumePartners.length ? surfaceVolumePartners[s] : -1;
    if (matchedCells.has(direct) || (partner >= 0 && matchedCells.has(partner))) {
      surfIndices.push(s);
    }
  }
  const lineSegments: number[] = [];
  const nodeSet = new Set<number>();
  let has1d = false;
  let only0d = true;
  for (const ci of matchedCells) {
    if (ci < 0 || ci >= offsets.length) continue;
    const vtype = types[ci];
    const start = ci === 0 ? 0 : offsets[ci - 1];
    const end = offsets[ci];
    const len = end - start;
    if (vtype !== 1 && vtype !== 2) {
      only0d = false;
    }
    if (LINE_VTK_TYPES.has(vtype) && len >= 2) {
      has1d = true;
      lineSegments.push(2, conn[start], conn[start + 1]);
      nodeSet.add(conn[start]);
      nodeSet.add(conn[start + 1]);
    } else if (surfIndices.length === 0) {
      for (let pos = start; pos < end; pos++) {
        if (conn[pos] >= 0) nodeSet.add(conn[pos]);
      }
    }
  }
  if (only0d && surfIndices.length === 0 && nodeSet.size > 0) {
    const sorted = [...nodeSet].sort((a, b) => a - b);
    return { kind: 'node', nodeIndices: sorted, count: sorted.length };
  }
  if (has1d && surfIndices.length === 0) {
    const sorted = [...nodeSet].sort((a, b) => a - b);
    return {
      kind: 'line',
      lineSegments,
      nodeIndices: sorted,
      count: Math.floor(lineSegments.length / 3),
    };
  }
  const out: Pick<FwbGroupMeta, 'kind' | 'surfaceCellIndices' | 'lineSegments' | 'nodeIndices' | 'count'> = {
    kind: 'element',
    surfaceCellIndices: surfIndices,
    count: surfIndices.length > 0 ? surfIndices.length : matchedCells.size,
  };
  if (surfIndices.length === 0 && nodeSet.size > 0) {
    out.nodeIndices = [...nodeSet].sort((a, b) => a - b);
  }
  return out;
}

export function extractVtkStyleGroupsTs(
  points: Float32Array,
  conn: IndexArray,
  offsets: IndexArray,
  types: TypeArray | null,
  totalCells: number,
  surfaceToCell: Uint32Array,
  polys: Uint32Array,
  lines: Uint32Array,
  rawPointTags: RawTagField[],
  rawCellTags: RawTagField[],
  pieceCellRanges?: Array<{ name: string; start: number; end: number }>
): FwbGroupMeta[] {
  const groups: FwbGroupMeta[] = [];
  const nPts = Math.floor(points.length / 3);

  // Filter candidate CellData arrays before constructing O(N_surf log N_surf) reverse map
  const cellCandidates: Array<{
    tf: RawTagField;
    matchesSurf: boolean;
    cls: { ok: boolean; isMask: boolean; ints: Int32Array };
  }> = [];
  for (const tf of rawCellTags) {
    const matchesFull = tf.values.length === totalCells;
    const matchesSurf = !matchesFull && tf.values.length === surfaceToCell.length;
    if (!matchesFull && !matchesSurf) continue;
    const cls = classifyDiscreteArray(tf, tf.values.length);
    if (cls.ok) cellCandidates.push({ tf, matchesSurf, cls });
  }

  const hasPieces = Boolean(pieceCellRanges && pieceCellRanges.length > 1);
  const surfLookup =
    hasPieces || cellCandidates.some((c) => !c.matchesSurf)
      ? new SurfLookupTs(surfaceToCell)
      : null;

  if (hasPieces && pieceCellRanges && surfLookup) {
    for (const pr of pieceCellRanges) {
      const sIdx = surfLookup.lookupRange(Math.max(0, pr.start), Math.min(totalCells, pr.end));
      if (sIdx.length > 0) {
        groups.push({
          category: 'PART',
          name: pr.name,
          kind: 'element',
          surfaceCellIndices: sIdx,
          count: sIdx.length,
        });
      }
    }
  }

  const pushCellGroup = (
    cat: string,
    gname: string,
    fieldName: string,
    famId: number | undefined,
    matchedCells: number[]
  ): void => {
    if (matchedCells.length === 0) return;
    const sIdx = surfLookup ? surfLookup.lookupCells(matchedCells) : [];
    const pure1d =
      types !== null &&
      matchedCells.every((ci) => LINE_VTK_TYPES.has(Number(types[ci])));
    const pure0d =
      types !== null &&
      matchedCells.every((ci) => ZERO_D_VTK_TYPES.has(Number(types[ci])));

    const base: Partial<FwbGroupMeta> = {
      category: cat,
      name: gname,
      ...(famId !== undefined ? { familyId: famId, fieldName } : {}),
    };
    if (pure1d) {
      const extra = collectCellsLineAndNodes(matchedCells, conn, offsets, types);
      groups.push({
        ...(base as FwbGroupMeta),
        kind: 'line',
        lineSegments: extra.lineSegments,
        nodeIndices: extra.nodeIndices,
        count: countVtkCells(extra.lineSegments),
      });
    } else if (pure0d) {
      const extra = collectCellsLineAndNodes(matchedCells, conn, offsets, types);
      groups.push({
        ...(base as FwbGroupMeta),
        kind: 'node',
        nodeIndices: extra.nodeIndices,
        count: extra.nodeIndices.length,
      });
    } else {
      const entry: FwbGroupMeta = {
        ...(base as FwbGroupMeta),
        kind: 'element',
        surfaceCellIndices: sIdx,
        count: sIdx.length > 0 ? sIdx.length : matchedCells.length,
      };
      if (sIdx.length === 0) {
        const extra = collectCellsLineAndNodes(matchedCells, conn, offsets, types);
        if (extra.nodeIndices.length > 0) entry.nodeIndices = extra.nodeIndices;
      }
      groups.push(entry);
    }
  };

  for (const { tf, matchesSurf, cls } of cellCandidates) {

    if (cls.isMask) {
      const cleanName = tf.name.replace(MASK_PREFIX_RE, '').trim() || tf.name;
      const matched: number[] = [];
      for (let i = 0; i < cls.ints.length; i++) if (cls.ints[i] !== 0) matched.push(i);
      if (matchesSurf && matched.length > 0) {
        groups.push({
          category: 'ELSET',
          name: cleanName,
          kind: 'element',
          surfaceCellIndices: matched,
          count: matched.length,
        });
      } else {
        pushCellGroup('ELSET', cleanName, tf.name, undefined, matched);
      }
      continue;
    }

    const byId = new Map<number, number[]>();
    for (let i = 0; i < cls.ints.length; i++) {
      const id = cls.ints[i];
      if (id === 0) continue;
      let bucket = byId.get(id);
      if (!bucket) {
        bucket = [];
        byId.set(id, bucket);
      }
      bucket.push(i);
    }
    const cat = /physical/i.test(tf.name) ? 'PHYSICAL' : /mat/i.test(tf.name) ? 'MATERIAL' : 'TAG';
    for (const [id, matched] of Array.from(byId.entries()).sort((a, b) => a[0] - b[0])) {
      const gname = `${tf.name}_${id}`;
      if (matchesSurf) {
        groups.push({
          category: cat,
          name: gname,
          kind: 'element',
          familyId: id,
          fieldName: tf.name,
          surfaceCellIndices: matched,
          count: matched.length,
        });
      } else {
        pushCellGroup(cat, gname, tf.name, id, matched);
      }
    }
  }

  for (const tf of rawPointTags) {
    if (tf.values.length !== nPts) continue;
    const cls = classifyDiscreteArray(tf, nPts);
    if (!cls.ok) continue;
    if (cls.isMask) {
      const cleanName = tf.name.replace(MASK_PREFIX_RE, '').trim() || tf.name;
      const nIdx: number[] = [];
      for (let i = 0; i < cls.ints.length; i++) if (cls.ints[i] !== 0) nIdx.push(i);
      if (nIdx.length > 0) {
        groups.push({
          category: 'NSET',
          name: cleanName,
          kind: 'node',
          fieldName: null,
          nodeIndices: nIdx,
          count: nIdx.length,
        });
      }
      continue;
    }
    const byId = new Map<number, number[]>();
    for (let i = 0; i < cls.ints.length; i++) {
      const id = cls.ints[i];
      if (id === 0) continue;
      let b = byId.get(id);
      if (!b) {
        b = [];
        byId.set(id, b);
      }
      b.push(i);
    }
    const cat = /nset|node/i.test(tf.name) ? 'NSET' : 'PTAG';
    for (const [id, nIdx] of Array.from(byId.entries()).sort((a, b) => a[0] - b[0])) {
      groups.push({
        category: cat,
        name: `${tf.name}_${id}`,
        kind: 'node',
        familyId: id,
        fieldName: tf.name,
        nodeIndices: nIdx,
        count: nIdx.length,
      });
    }
  }

  if (types && totalCells > 0) {
    const lineIds: number[] = [];
    const vertIds: number[] = [];
    let has3d = false;
    let has2d = false;
    for (let ci = 0; ci < totalCells; ci++) {
      const ct = Number(types[ci]);
      if (LINE_VTK_TYPES.has(ct)) lineIds.push(ci);
      else if (ZERO_D_VTK_TYPES.has(ct)) vertIds.push(ci);
      else if (VOL_VTK_TYPES.has(ct)) has3d = true;
      else has2d = true;
    }
    const dimsPresent = (has3d ? 1 : 0) + (has2d ? 1 : 0) + (lineIds.length > 0 ? 1 : 0) + (vertIds.length > 0 ? 1 : 0);
    if (dimsPresent > 1) {
      if (lineIds.length > 0 && !groups.some((g) => g.kind === 'line')) {
        const extra = collectCellsLineAndNodes(lineIds, conn, offsets, types);
        if (extra.lineSegments.length > 0) {
          groups.push({
            category: 'EDGE',
            name: 'Lines_1D',
            kind: 'line',
            lineSegments: extra.lineSegments,
            nodeIndices: extra.nodeIndices,
            count: countVtkCells(extra.lineSegments),
          });
        }
      }
      if (vertIds.length > 0 && !groups.some((g) => g.kind === 'node')) {
        const extra = collectCellsLineAndNodes(vertIds, conn, offsets, types);
        if (extra.nodeIndices.length > 0) {
          groups.push({
            category: 'NODE',
            name: 'Vertices_0D',
            kind: 'node',
            nodeIndices: extra.nodeIndices,
            count: extra.nodeIndices.length,
          });
        }
      }
    }
  }

  const hasLine = groups.some((g) => g.kind === 'line');
  const hasNode = groups.some((g) => g.kind === 'node');

  let featLines: number[] = [];
  let featNodes: number[] = [];
  if (!hasLine || !hasNode) {
    if (polys.length > 0) {
      const fe = extractFeatureEdgesFromPolys(points, polys);
      featLines = fe.lineSegments;
      featNodes = fe.nodeIndices;
    } else if (lines.length > 0 && countVtkCells(lines) <= 25000) {
      const nSet = new Set<number>();
      let li = 0;
      while (li < lines.length) {
        const nv = lines[li];
        if (nv <= 0 || li + 1 + nv > lines.length) break;
        for (let k = 1; k <= nv; k++) nSet.add(lines[li + k]);
        li += 1 + nv;
      }
      featLines = Array.from(lines);
      featNodes = Array.from(nSet).sort((a, b) => a - b);
    }
  }

  if (!hasLine && featLines.length > 0) {
    groups.push({
      category: 'EDGE',
      name: 'Feature_Edges',
      kind: 'line',
      lineSegments: featLines,
      nodeIndices: featNodes,
      count: countVtkCells(featLines),
    });
  }
  if (!hasNode && featNodes.length > 0) {
    groups.push({
      category: 'NODE',
      name: 'Feature_Nodes',
      kind: 'node',
      nodeIndices: featNodes,
      count: featNodes.length,
    });
  }

  return groups;
}

export function compactPointFieldsWithSource(
  fields: ParsedFieldInput[],
  numTotalPoints: number,
  usedSrc: Uint32Array
): ParsedFieldInput[] {
  const usedCount = usedSrc.length;
  return fields.map((f) => {
    if (f.association !== 'point') return f;
    const nc = f.numComponents;
    if (Math.floor(f.data.length / nc) !== numTotalPoints) return f;
    const compactData = new Float32Array(usedCount * nc);
    if (nc === 1) {
      for (let ni = 0; ni < usedCount; ni++) compactData[ni] = f.data[usedSrc[ni]];
    } else if (nc === 3) {
      for (let ni = 0; ni < usedCount; ni++) {
        const src = usedSrc[ni] * 3;
        const dst = ni * 3;
        compactData[dst] = f.data[src];
        compactData[dst + 1] = f.data[src + 1];
        compactData[dst + 2] = f.data[src + 2];
      }
    } else {
      for (let ni = 0; ni < usedCount; ni++) {
        const src = usedSrc[ni] * nc;
        const dst = ni * nc;
        for (let c = 0; c < nc; c++) compactData[dst + c] = f.data[src + c];
      }
    }
    return { ...f, data: compactData };
  });
}

export function toSafeUint32Id(v: number): number {
  return Number.isFinite(v) && v > 0 && v <= 0xffffffff ? Math.trunc(v) : 0;
}

export function toUint32IdArray(labels: ArrayLike<number>): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    out[i] = toSafeUint32Id(labels[i]);
  }
  return out;
}

export function mapSurfaceCellIds(
  numSurfaceCells: number,
  surfaceToCell: ArrayLike<number>,
  getElemId: (cellIdx: number) => number
): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(numSurfaceCells);
  for (let k = 0; k < numSurfaceCells; k++) {
    const cid = surfaceToCell[k] ?? k;
    out[k] = toSafeUint32Id(getElemId(cid));
  }
  return out;
}

export function remapUint32ByUsedSrc(
  ids: Uint32Array<ArrayBuffer>,
  usedSrc?: Uint32Array
): Uint32Array<ArrayBuffer> {
  if (!usedSrc || ids.length === 0) return ids;
  const out = new Uint32Array(usedSrc.length);
  for (let i = 0; i < usedSrc.length; i++) {
    out[i] = ids[usedSrc[i]] ?? 0;
  }
  return out;
}

export function compactSurfaceMesh(
  points: Float32Array,
  polys: Uint32Array,
  lines: Uint32Array,
  fields: ParsedFieldInput[],
  groups?: FwbGroupMeta[]
): {
  points: Float32Array;
  polys: Uint32Array;
  lines: Uint32Array;
  groups: FwbGroupMeta[] | undefined;
  uncompactedNumPoints: number | null;
  usedSrc?: Uint32Array;
} {
  const numTotalPoints = Math.floor(points.length / 3);
  if (numTotalPoints === 0 || (polys.length === 0 && lines.length === 0)) {
    return { points, polys, lines, groups, uncompactedNumPoints: null };
  }

  const remap = new Int32Array(numTotalPoints);
  remap.fill(-1);
  let usedCount = 0;

  let i = 0;
  while (i < polys.length) {
    const n = polys[i];
    if (i + n >= polys.length) break;
    for (let k = 1; k <= n; k++) {
      const v = polys[i + k];
      if (v < numTotalPoints && remap[v] === -1) {
        remap[v] = usedCount++;
      }
    }
    i += 1 + n;
  }

  i = 0;
  while (i < lines.length) {
    const n = lines[i];
    if (i + n >= lines.length) break;
    for (let k = 1; k <= n; k++) {
      const v = lines[i + k];
      if (v < numTotalPoints && remap[v] === -1) {
        remap[v] = usedCount++;
      }
    }
    i += 1 + n;
  }

  if (groups) {
    for (const g of groups) {
      if (g.nodeIndices) {
        for (const v of g.nodeIndices) {
          if (v >= 0 && v < numTotalPoints && remap[v] === -1) remap[v] = usedCount++;
        }
      }
      if (g.lineSegments) {
        let lp = 0;
        while (lp < g.lineSegments.length) {
          const n = g.lineSegments[lp];
          if (n <= 0 || lp + n >= g.lineSegments.length) break;
          for (let k = 1; k <= n; k++) {
            const v = g.lineSegments[lp + k];
            if (v >= 0 && v < numTotalPoints && remap[v] === -1) remap[v] = usedCount++;
          }
          lp += 1 + n;
        }
      }
    }
  }

  if (usedCount === 0 || usedCount >= Math.floor(numTotalPoints * 0.85)) {
    return { points, polys, lines, groups, uncompactedNumPoints: null };
  }

  const usedSrc = new Uint32Array(usedCount);
  for (let oldIdx = 0; oldIdx < numTotalPoints; oldIdx++) {
    const newIdx = remap[oldIdx];
    if (newIdx !== -1) usedSrc[newIdx] = oldIdx;
  }

  const compPts = new Float32Array(usedCount * 3);
  for (let ni = 0; ni < usedCount; ni++) {
    const oi = usedSrc[ni];
    compPts[ni * 3] = points[oi * 3];
    compPts[ni * 3 + 1] = points[oi * 3 + 1];
    compPts[ni * 3 + 2] = points[oi * 3 + 2];
  }

  const compPolys = new Uint32Array(polys);
  i = 0;
  while (i < compPolys.length) {
    const n = compPolys[i];
    if (i + n >= compPolys.length) break;
    for (let k = 1; k <= n; k++) {
      const v = compPolys[i + k];
      if (v < numTotalPoints) compPolys[i + k] = remap[v];
    }
    i += 1 + n;
  }

  const compLines = new Uint32Array(lines);
  i = 0;
  while (i < compLines.length) {
    const n = compLines[i];
    if (i + n >= compLines.length) break;
    for (let k = 1; k <= n; k++) {
      const v = compLines[i + k];
      if (v < numTotalPoints) compLines[i + k] = remap[v];
    }
    i += 1 + n;
  }

  for (let fi = 0; fi < fields.length; fi++) {
    const f = fields[fi];
    if (f.association !== 'point') continue;
    const nc = f.numComponents;
    if (Math.floor(f.data.length / nc) !== numTotalPoints) continue;
    const compactData = new Float32Array(usedCount * nc);
    if (nc === 1) {
      for (let ni = 0; ni < usedCount; ni++) compactData[ni] = f.data[usedSrc[ni]];
    } else if (nc === 3) {
      for (let ni = 0; ni < usedCount; ni++) {
        const src = usedSrc[ni] * 3;
        const dst = ni * 3;
        compactData[dst] = f.data[src];
        compactData[dst + 1] = f.data[src + 1];
        compactData[dst + 2] = f.data[src + 2];
      }
    } else {
      for (let ni = 0; ni < usedCount; ni++) {
        const src = usedSrc[ni] * nc;
        const dst = ni * nc;
        for (let c = 0; c < nc; c++) compactData[dst + c] = f.data[src + c];
      }
    }
    fields[fi] = { ...f, data: compactData };
  }

  const remappedGroups = groups?.map((g) => {
    const out: FwbGroupMeta = { ...g };
    if (g.nodeIndices) {
      const nOut: number[] = [];
      for (const v of g.nodeIndices) {
        if (v >= 0 && v < numTotalPoints && remap[v] >= 0) nOut.push(remap[v]);
      }
      out.nodeIndices = nOut;
    }
    if (g.lineSegments) {
      const lOut: number[] = [];
      let lp = 0;
      while (lp < g.lineSegments.length) {
        const n = g.lineSegments[lp];
        if (n <= 0 || lp + n >= g.lineSegments.length) break;
        let ok = true;
        for (let k = 1; k <= n; k++) {
          const v = g.lineSegments[lp + k];
          if (v < 0 || v >= numTotalPoints || remap[v] < 0) {
            ok = false;
            break;
          }
        }
        if (ok) {
          lOut.push(n);
          for (let k = 1; k <= n; k++) lOut.push(remap[g.lineSegments[lp + k]]);
        }
        lp += 1 + n;
      }
      out.lineSegments = lOut;
    }
    return out;
  });

  return {
    points: compPts,
    polys: compPolys,
    lines: compLines,
    groups: remappedGroups,
    uncompactedNumPoints: numTotalPoints,
    usedSrc,
  };
}

function mergeFlatCellChunks(chunks: FlatCellChunk[]): {
  conn: IndexArray;
  offsets: IndexArray;
  types: Uint8Array;
  totalCells: number;
} {
  if (chunks.length === 1 && chunks[0].pointOffset === 0) {
    const c = chunks[0];
    const n = c.offsets.length;
    const types = new Uint8Array(n);
    if (c.types) {
      for (let i = 0; i < n; i++) types[i] = Number(c.types[i]);
    } else {
      types.fill(c.defaultType);
    }
    return { conn: c.conn, offsets: c.offsets, types, totalCells: n };
  }

  let totalCells = 0;
  let totalConn = 0;
  for (const ch of chunks) {
    totalCells += ch.offsets.length;
    if (ch.offsets.length > 0) {
      totalConn += Number(ch.offsets[ch.offsets.length - 1]);
    }
  }

  const conn = new Int32Array(totalConn);
  const offsets = new Int32Array(totalCells);
  const types = new Uint8Array(totalCells);
  let connCursor = 0;
  let cellCursor = 0;

  for (const ch of chunks) {
    const nCells = ch.offsets.length;
    if (nCells === 0) continue;
    const nConn = Number(ch.offsets[nCells - 1]);
    const pOff = ch.pointOffset;
    for (let i = 0; i < nConn; i++) {
      conn[connCursor + i] = Number(ch.conn[i]) + pOff;
    }
    for (let i = 0; i < nCells; i++) {
      offsets[cellCursor + i] = connCursor + Number(ch.offsets[i]);
      types[cellCursor + i] = ch.types ? Number(ch.types[i]) : ch.defaultType;
    }
    connCursor += nConn;
    cellCursor += nCells;
  }

  return { conn, offsets, types, totalCells };
}

function maybeAddVonMises(fields: ParsedFieldInput[], warnings: string[]): void {
  const hasVm = fields.some((f) => f.name.toLowerCase().includes('mises'));
  if (hasVm) return;
  for (const f of [...fields]) {
    const lname = f.name.toLowerCase();
    if (
      (f.numComponents === 6 || f.numComponents === 9) &&
      (lname.includes('stress') ||
        lname.includes('sigm') ||
        lname.includes('cauchy') ||
        lname.includes('sigma'))
    ) {
      try {
        const vm = computeVonMisesFromBuffer(f.data, f.numComponents, f.componentNames);
        fields.push({
          name: `${f.name}_VonMises`,
          association: f.association,
          numComponents: 1,
          componentNames: ['VonMises'],
          unit: f.unit,
          provenance: 'derived',
          sourceName: f.name,
          data: vm,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Skipped Von Mises derivation for '${f.name}': ${msg}`);
      }
    }
  }
}

export function parseVtkXml(raw: Uint8Array, sourcePath: string): ParsedDatasetInput {
  const { xmlText, appended } = splitXmlAndAppended(raw);
  const root = parseXmlTree(xmlText);
  if (root.tag !== 'VTKFile') {
    throw new Error(`Expected <VTKFile>, found <${root.tag}>`);
  }

  const vtkType = root.attrs.type ?? '';
  const littleEndian = (root.attrs.byte_order ?? 'LittleEndian') !== 'BigEndian';
  const headerType = root.attrs.header_type ?? 'UInt32';
  const compressor = root.attrs.compressor ?? '';

  const container =
    (vtkType ? findChild(root, vtkType) : undefined) ??
    findChild(root, 'UnstructuredGrid') ??
    findChild(root, 'PolyData');
  if (!container) {
    throw new Error(`Unsupported VTK XML dataset type '${vtkType}'`);
  }

  const pieces = findChildren(container, 'Piece');
  if (pieces.length === 0) {
    throw new Error('No <Piece> found in VTK XML document');
  }

  const pointChunks: Float32Array[] = [];
  const cellChunks: FlatCellChunk[] = [];
  const pieceCellRanges: Array<{ name: string; start: number; end: number }> = [];
  let pointOffset = 0;
  let runningCells = 0;

  for (let pidx = 0; pidx < pieces.length; pidx++) {
    const piece = pieces[pidx];
    const ptsNode = findChild(piece, 'Points');
    const ptsDa = ptsNode ? findChild(ptsNode, 'DataArray') : undefined;
    if (!ptsDa) throw new Error('Missing <Points><DataArray>');
    const ptsParsed = parseXmlDataArray(ptsDa, appended, littleEndian, headerType, compressor);
    const pts = toFloat32Array(ptsParsed.values);
    pointChunks.push(pts);
    const pieceStart = runningCells;

    if (container.tag === 'UnstructuredGrid') {
      const cellsNode = findChild(piece, 'Cells');
      if (!cellsNode) throw new Error('Missing <Cells> in UnstructuredGrid');
      const byName: Record<string, XmlNode> = {};
      for (const da of findChildren(cellsNode, 'DataArray')) {
        if (da.attrs.Name) byName[da.attrs.Name] = da;
      }
      const conn = parseXmlDataArray(byName.connectivity, appended, littleEndian, headerType, compressor).values;
      const offsets = parseXmlDataArray(byName.offsets, appended, littleEndian, headerType, compressor).values;
      const types = parseXmlDataArray(byName.types, appended, littleEndian, headerType, compressor).values;
      const polyFaces = byName.faces
        ? parseXmlDataArray(byName.faces, appended, littleEndian, headerType, compressor).values
        : null;
      const polyFaceOffsets = byName.faceoffsets
        ? parseXmlDataArray(byName.faceoffsets, appended, littleEndian, headerType, compressor).values
        : null;
      cellChunks.push({ conn, offsets, types, pointOffset, defaultType: 10, polyFaces, polyFaceOffsets });
      runningCells += offsets.length;
    } else if (container.tag === 'PolyData') {
      const sections: Array<[string, number]> = [
        ['Polys', 7],
        ['Strips', 6],
        ['Lines', 4],
        ['Verts', 1],
      ];
      for (const [secName, ctype] of sections) {
        const sec = findChild(piece, secName);
        if (!sec) continue;
        const byName: Record<string, XmlNode> = {};
        for (const da of findChildren(sec, 'DataArray')) {
          if (da.attrs.Name) byName[da.attrs.Name] = da;
        }
        if (!byName.connectivity || !byName.offsets) continue;
        const offsets = parseXmlDataArray(byName.offsets, appended, littleEndian, headerType, compressor).values;
        if (offsets.length === 0) continue;
        const conn = parseXmlDataArray(byName.connectivity, appended, littleEndian, headerType, compressor).values;
        cellChunks.push({ conn, offsets, types: null, pointOffset, defaultType: ctype });
        runningCells += offsets.length;
      }
    }
    pieceCellRanges.push({ name: `Piece_${pidx}`, start: pieceStart, end: runningCells });
    pointOffset += Math.floor(pts.length / 3);
  }

  let mergedPoints: Float32Array;
  if (pointChunks.length === 1) {
    mergedPoints = pointChunks[0];
  } else {
    const totalFloats = pointChunks.reduce((acc, c) => acc + c.length, 0);
    mergedPoints = new Float32Array(totalFloats);
    let pos = 0;
    for (const c of pointChunks) {
      mergedPoints.set(c, pos);
      pos += c.length;
    }
  }

  const mergedCells = mergeFlatCellChunks(cellChunks);
  let mergedPolyFaces: IndexArray | null = null;
  let mergedPolyFaceOffsets: IndexArray | null = null;
  if (
    cellChunks.length === 1 &&
    cellChunks[0].pointOffset === 0 &&
    cellChunks[0].polyFaces &&
    cellChunks[0].polyFaceOffsets &&
    cellChunks[0].polyFaces.length > 0
  ) {
    mergedPolyFaces = cellChunks[0].polyFaces;
    mergedPolyFaceOffsets = cellChunks[0].polyFaceOffsets;
  } else if (cellChunks.some((ch) => ch.polyFaces && ch.polyFaceOffsets && ch.polyFaces.length > 0)) {
    const faceVals: number[] = [];
    const fOffs = new Int32Array(mergedCells.totalCells);
    fOffs.fill(-1);
    let cCursor = 0;
    for (const ch of cellChunks) {
      const nCells = ch.offsets.length;
      if (ch.polyFaces && ch.polyFaceOffsets && ch.polyFaces.length > 0) {
        let prevEnd = 0;
        const pOff = ch.pointOffset;
        for (let ci = 0; ci < nCells; ci++) {
          const end = ci < ch.polyFaceOffsets.length ? Number(ch.polyFaceOffsets[ci]) : -1;
          if (end >= 0 && end > prevEnd) {
            let p = prevEnd;
            const nFaces = Number(ch.polyFaces[p++]);
            faceVals.push(nFaces);
            for (let fi = 0; fi < nFaces && p < end; fi++) {
              const nv = Number(ch.polyFaces[p++]);
              faceVals.push(nv);
              for (let vi = 0; vi < nv && p < end; vi++) {
                faceVals.push(Number(ch.polyFaces[p++]) + pOff);
              }
            }
            fOffs[cCursor + ci] = faceVals.length;
            prevEnd = end;
          }
        }
      }
      cCursor += nCells;
    }
    if (faceVals.length > 0) {
      mergedPolyFaces = Int32Array.from(faceVals);
      mergedPolyFaceOffsets = fOffs;
    }
  }
  const { polys, lines, surfaceToCell, summary, numVolumeCells, numSurfaceCells } =
    extractSurfaceAndWireframeFlat(
      mergedCells.conn,
      mergedCells.offsets,
      mergedCells.types,
      mergedCells.totalCells,
      10,
      mergedPolyFaces,
      mergedPolyFaceOffsets
    );

  const fields: ParsedFieldInput[] = [];
  const rawPointTags: RawTagField[] = [];
  const rawCellTags: RawTagField[] = [];
  const warnings: string[] = [];
  if (pieces.length > 1) {
    warnings.push(`Merged ${pieces.length} VTK XML pieces; fields loaded from first piece.`);
  }
  const firstPiece = pieces[0];
  const pd = findChild(firstPiece, 'PointData');
  if (pd) {
    for (const da of findChildren(pd, 'DataArray')) {
      const name = da.attrs.Name ?? 'PointScalar';
      const parsed = parseXmlDataArray(da, appended, littleEndian, headerType, compressor);
      rawPointTags.push({
        name,
        values: parsed.values,
        numComponents: parsed.numComponents,
        isIntegerDtype: isIntegerTypedArray(parsed.values),
      });
      fields.push({
        name,
        association: 'point',
        numComponents: parsed.numComponents,
        componentNames: extractComponentNames(da, parsed.numComponents),
        provenance: 'raw',
        sourceName: name,
        data: toFloat32Array(parsed.values),
      });
    }
  }

  const cd = findChild(firstPiece, 'CellData');
  if (cd) {
    for (const da of findChildren(cd, 'DataArray')) {
      const name = da.attrs.Name ?? 'CellScalar';
      const parsed = parseXmlDataArray(da, appended, littleEndian, headerType, compressor);
      rawCellTags.push({
        name,
        values: parsed.values,
        numComponents: parsed.numComponents,
        isIntegerDtype: isIntegerTypedArray(parsed.values),
      });
      const rawArr = toFloat32Array(parsed.values);
      const nc = parsed.numComponents;
      let finalArr = rawArr;
      if (surfaceToCell.length > 0 && Math.floor(rawArr.length / nc) === mergedCells.totalCells) {
        finalArr = new Float32Array(surfaceToCell.length * nc);
        for (let i = 0; i < surfaceToCell.length; i++) {
          const src = surfaceToCell[i] * nc;
          const dst = i * nc;
          for (let c = 0; c < nc; c++) {
            finalArr[dst + c] = rawArr[src + c];
          }
        }
      }
      fields.push({
        name,
        association: 'cell',
        numComponents: nc,
        componentNames: extractComponentNames(da, nc),
        provenance: 'raw',
        sourceName: name,
        data: finalArr,
      });
    }
  }

  const rawXmlGroups = extractVtkStyleGroupsTs(
    mergedPoints,
    mergedCells.conn,
    mergedCells.offsets,
    mergedCells.types,
    mergedCells.totalCells,
    surfaceToCell,
    polys,
    lines,
    rawPointTags,
    rawCellTags,
    pieceCellRanges.length > 1 ? pieceCellRanges : undefined
  );
  const compacted = compactSurfaceMesh(mergedPoints, polys, lines, fields, rawXmlGroups);
  maybeAddVonMises(fields, warnings);

  const format = sourcePath.toLowerCase().endsWith('.vtp') ? 'vtp' : 'vtu';
  const ts: ParsedTimestepInput = {
    index: 0,
    timeValue: 0,
    label: 'Step 0',
    points: compacted.points,
    polys: compacted.polys,
    lines: compacted.lines,
    numVolumeCells,
    numSurfaceCells,
    cellTypesSummary: summary,
    fields,
    metadata:
      compacted.uncompactedNumPoints !== null
        ? { uncompactedNumPoints: compacted.uncompactedNumPoints }
        : undefined,
  };
  return {
    sourcePath,
    format,
    solverHint: 'vtk',
    groups: compacted.groups,
    warnings,
    timesteps: [ts],
  };
}

export function parseLegacyVtk(raw: Uint8Array, sourcePath: string): ParsedDatasetInput {
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  let headerEnd = 0;
  let nl = 0;
  while (headerEnd < buf.length && nl < 4) {
    if (buf[headerEnd] === 0x0a) nl++;
    headerEnd++;
  }
  const headerLines = buf.subarray(0, headerEnd).toString('utf8').split(/\r?\n/);
  if (headerLines.length < 4) {
    throw new Error('Invalid legacy VTK header');
  }
  const encoding = headerLines[2].trim().toUpperCase();
  const datasetType = headerLines[3].trim().toUpperCase();
  if (!datasetType.includes('POLYDATA') && !datasetType.includes('UNSTRUCTURED_GRID')) {
    throw new Error(`Unsupported legacy VTK dataset: ${datasetType}`);
  }
  if (encoding === 'BINARY') {
    throw new Error(
      'Legacy binary .vtk detected: delegate to Python backend (fem-workbench-core) for full attribute decoding.'
    );
  }

  const tokens = buf.subarray(headerEnd).toString('utf8').trim().split(/\s+/);
  let pos = 0;
  let points = new Float32Array(0);
  const polyItems: CellItem[] = [];
  const cellLists: number[][] = [];
  let cellTypes: number[] | null = null;
  const fields: ParsedFieldInput[] = [];

  const parseAttrBlock = (assoc: FieldAssociation, count: number) => {
    while (pos < tokens.length) {
      const kw = tokens[pos].toUpperCase();
      if (kw === 'POINT_DATA' || kw === 'CELL_DATA') return;
      if (kw === 'FIELD') {
        pos += 2;
        const nArrays = parseInt(tokens[pos++], 10);
        for (let a = 0; a < nArrays; a++) {
          const aname = tokens[pos++];
          const ncomp = parseInt(tokens[pos++], 10);
          const ntup = parseInt(tokens[pos++], 10);
          pos++; // datatype
          const arr = new Float32Array(ncomp * ntup);
          for (let k = 0; k < arr.length; k++) arr[k] = parseFloat(tokens[pos++]);
          fields.push({
            name: aname,
            association: assoc,
            numComponents: ncomp,
            componentNames:
              ncomp === 3 ? ['X', 'Y', 'Z'] : Array.from({ length: ncomp }, (_, i) => `C${i}`),
            provenance: 'raw',
            data: arr,
          });
        }
        continue;
      }
      if (kw === 'SCALARS') {
        const aname = tokens[pos + 1];
        pos += 3;
        let ncomp = 1;
        if (
          pos < tokens.length &&
          !/^(LOOKUP_TABLE|SCALARS|VECTORS|TENSORS|NORMALS|POINT_DATA|CELL_DATA)$/i.test(tokens[pos])
        ) {
          const parsed = parseInt(tokens[pos], 10);
          if (!Number.isNaN(parsed)) {
            ncomp = parsed;
            pos++;
          }
        }
        if (pos < tokens.length && tokens[pos].toUpperCase() === 'LOOKUP_TABLE') {
          pos += 2;
        }
        const arr = new Float32Array(count * ncomp);
        for (let k = 0; k < arr.length; k++) arr[k] = parseFloat(tokens[pos++]);
        fields.push({
          name: aname,
          association: assoc,
          numComponents: ncomp,
          componentNames: ncomp === 1 ? ['Value'] : Array.from({ length: ncomp }, (_, i) => `C${i}`),
          provenance: 'raw',
          data: arr,
        });
      } else if (kw === 'VECTORS' || kw === 'NORMALS') {
        const aname = tokens[pos + 1];
        pos += 3;
        const arr = new Float32Array(count * 3);
        for (let k = 0; k < arr.length; k++) arr[k] = parseFloat(tokens[pos++]);
        fields.push({
          name: aname,
          association: assoc,
          numComponents: 3,
          componentNames: ['X', 'Y', 'Z'],
          provenance: 'raw',
          data: arr,
        });
      } else if (kw === 'TENSORS') {
        const aname = tokens[pos + 1];
        pos += 3;
        const arr = new Float32Array(count * 9);
        for (let k = 0; k < arr.length; k++) arr[k] = parseFloat(tokens[pos++]);
        fields.push({
          name: aname,
          association: assoc,
          numComponents: 9,
          componentNames: ['XX', 'XY', 'XZ', 'YX', 'YY', 'YZ', 'ZX', 'ZY', 'ZZ'],
          provenance: 'raw',
          data: arr,
        });
      } else {
        pos++;
      }
    }
  };

  while (pos < tokens.length) {
    const tok = tokens[pos].toUpperCase();
    if (tok === 'POINTS') {
      const npts = parseInt(tokens[pos + 1], 10);
      pos += 3;
      points = new Float32Array(npts * 3);
      for (let k = 0; k < npts * 3; k++) points[k] = parseFloat(tokens[pos++]);
    } else if (tok === 'POLYGONS' || tok === 'LINES' || tok === 'VERTICES' || tok === 'TRIANGLE_STRIPS') {
      const ncells = parseInt(tokens[pos + 1], 10);
      pos += 3;
      const ctype = tok === 'POLYGONS' ? 7 : tok === 'LINES' ? 4 : tok === 'VERTICES' ? 1 : 6;
      for (let c = 0; c < ncells; c++) {
        const cnt = parseInt(tokens[pos++], 10);
        const nodes: number[] = [];
        for (let k = 0; k < cnt; k++) nodes.push(parseInt(tokens[pos++], 10));
        polyItems.push({ type: ctype, nodes });
      }
    } else if (tok === 'CELLS') {
      const ncells = parseInt(tokens[pos + 1], 10);
      pos += 3;
      for (let c = 0; c < ncells; c++) {
        const cnt = parseInt(tokens[pos++], 10);
        const nodes: number[] = [];
        for (let k = 0; k < cnt; k++) nodes.push(parseInt(tokens[pos++], 10));
        cellLists.push(nodes);
      }
    } else if (tok === 'CELL_TYPES') {
      const nt = parseInt(tokens[pos + 1], 10);
      pos += 2;
      cellTypes = [];
      for (let i = 0; i < nt; i++) cellTypes.push(parseInt(tokens[pos++], 10));
    } else if (tok === 'POINT_DATA') {
      const count = parseInt(tokens[pos + 1], 10);
      pos += 2;
      parseAttrBlock('point', count);
    } else if (tok === 'CELL_DATA') {
      const count = parseInt(tokens[pos + 1], 10);
      pos += 2;
      parseAttrBlock('cell', count);
    } else {
      pos++;
    }
  }

  const allCells: CellItem[] =
    cellLists.length > 0
      ? cellLists.map((nodes, i) => ({ type: cellTypes ? cellTypes[i] : 10, nodes }))
      : polyItems;

  const { polys, lines, surfaceToCell, summary, numVolumeCells, numSurfaceCells } =
    extractSurfaceAndWireframe(allCells);

  const remappedFields: ParsedFieldInput[] = fields.map((f) => {
    if (
      f.association === 'cell' &&
      surfaceToCell.length > 0 &&
      Math.floor(f.data.length / f.numComponents) === allCells.length
    ) {
      const nc = f.numComponents;
      const mapped = new Float32Array(surfaceToCell.length * nc);
      for (let i = 0; i < surfaceToCell.length; i++) {
        const src = surfaceToCell[i] * nc;
        const dst = i * nc;
        for (let c = 0; c < nc; c++) mapped[dst + c] = f.data[src + c];
      }
      return { ...f, data: mapped };
    }
    return f;
  });

  const flatConnArr: number[] = [];
  const flatOffsetsArr: number[] = [];
  const flatTypesArr: number[] = [];
  for (const c of allCells) {
    for (const v of c.nodes) flatConnArr.push(v);
    flatOffsetsArr.push(flatConnArr.length);
    flatTypesArr.push(c.type);
  }
  const rawLegacyPtTags: RawTagField[] = fields
    .filter((f) => f.association === 'point')
    .map((f) => ({ name: f.name, values: f.data, numComponents: f.numComponents, isIntegerDtype: false }));
  const rawLegacyCellTags: RawTagField[] = fields
    .filter((f) => f.association === 'cell')
    .map((f) => ({ name: f.name, values: f.data, numComponents: f.numComponents, isIntegerDtype: false }));
  const rawLegacyGroups = extractVtkStyleGroupsTs(
    points,
    new Int32Array(flatConnArr),
    new Int32Array(flatOffsetsArr),
    new Uint8Array(flatTypesArr),
    allCells.length,
    surfaceToCell,
    polys,
    lines,
    rawLegacyPtTags,
    rawLegacyCellTags
  );
  const compacted = compactSurfaceMesh(points, polys, lines, remappedFields, rawLegacyGroups);

  const warnings: string[] = [];
  maybeAddVonMises(remappedFields, warnings);

  return {
    sourcePath,
    format: 'vtk',
    solverHint: 'vtk',
    groups: compacted.groups,
    warnings,
    timesteps: [
      {
        index: 0,
        timeValue: 0,
        label: 'Step 0',
        points: compacted.points,
        polys: compacted.polys,
        lines: compacted.lines,
        numVolumeCells,
        numSurfaceCells,
        cellTypesSummary: summary,
        fields: remappedFields,
        metadata:
          compacted.uncompactedNumPoints !== null
            ? { uncompactedNumPoints: compacted.uncompactedNumPoints }
            : undefined,
      },
    ],
  };
}

function shiftPolyCellIndices(arr: Uint32Array, offset: number): Uint32Array {
  if (arr.length === 0 || offset === 0) return arr;
  const out = new Uint32Array(arr);
  let i = 0;
  while (i < out.length) {
    const n = out[i];
    if (i + 1 + n > out.length) break;
    for (let k = 0; k < n; k++) out[i + 1 + k] += offset;
    i += 1 + n;
  }
  return out;
}

export function mergeParsedTimesteps(parts: ParsedTimestepInput[]): ParsedTimestepInput {
  if (parts.length === 0) {
    throw new Error('Cannot merge zero timestep parts');
  }
  if (parts.length === 1) return parts[0];

  let totalPtsFloats = 0;
  let totalUncompactedPts = 0;
  let anyCompacted = false;
  let totalPolys = 0;
  let totalLines = 0;
  let numVolumeCells = 0;
  let numSurfaceCells = 0;
  const summary: Record<string, number> = {};
  for (const p of parts) {
    const pieceSurfPts = Math.floor(p.points.length / 3);
    const pieceRawPts = p.metadata?.uncompactedNumPoints;
    if (typeof pieceRawPts === 'number' && Number.isFinite(pieceRawPts) && pieceRawPts > pieceSurfPts) {
      totalUncompactedPts += Math.trunc(pieceRawPts);
      anyCompacted = true;
    } else {
      totalUncompactedPts += pieceSurfPts;
    }
    totalPtsFloats += p.points.length;
    totalPolys += p.polys.length;
    totalLines += p.lines.length;
    numVolumeCells += p.numVolumeCells;
    numSurfaceCells += p.numSurfaceCells;
    for (const [k, v] of Object.entries(p.cellTypesSummary)) {
      summary[k] = (summary[k] ?? 0) + v;
    }
  }

  const points = new Float32Array(totalPtsFloats);
  const polys = new Uint32Array(totalPolys);
  const lines = new Uint32Array(totalLines);
  let ptFloatCursor = 0;
  let ptIdxOffset = 0;
  let polyCursor = 0;
  let lineCursor = 0;

  for (const p of parts) {
    points.set(p.points, ptFloatCursor);
    const shiftedPolys = shiftPolyCellIndices(p.polys, ptIdxOffset);
    polys.set(shiftedPolys, polyCursor);
    const shiftedLines = shiftPolyCellIndices(p.lines, ptIdxOffset);
    lines.set(shiftedLines, lineCursor);
    ptFloatCursor += p.points.length;
    ptIdxOffset += Math.floor(p.points.length / 3);
    polyCursor += p.polys.length;
    lineCursor += p.lines.length;
  }

  const commonSpecs = parts[0].fields
    .map((f) => ({ name: f.name, association: f.association }))
    .filter((spec) =>
      parts.every((p) => p.fields.some((f) => f.name === spec.name && f.association === spec.association))
    );

  const mergedFields: ParsedFieldInput[] = commonSpecs.map((spec) => {
    const refs = parts.map((p) => p.fields.find((f) => f.name === spec.name && f.association === spec.association)!);
    const totalLen = refs.reduce((acc, r) => acc + r.data.length, 0);
    const data = new Float32Array(totalLen);
    let cursor = 0;
    for (const r of refs) {
      data.set(r.data, cursor);
      cursor += r.data.length;
    }
    return { ...refs[0], data };
  });

  const mergedMeta: Record<string, unknown> = { ...(parts[0].metadata ?? {}) };
  if (anyCompacted) {
    mergedMeta.uncompactedNumPoints = totalUncompactedPts;
  } else {
    delete mergedMeta.uncompactedNumPoints;
  }

  return {
    ...parts[0],
    points,
    polys,
    lines,
    numVolumeCells,
    numSurfaceCells,
    cellTypesSummary: summary,
    fields: mergedFields,
    metadata: mergedMeta,
  };
}

export function mergeParsedGroups(
  pieces: Array<{ ts: ParsedTimestepInput; groups?: FwbGroupMeta[]; label?: string }>
): FwbGroupMeta[] {
  if (pieces.length === 0) return [];
  if (pieces.length === 1) return pieces[0].groups ?? [];

  const mergedMap = new Map<string, FwbGroupMeta>();
  let ptOffset = 0;
  let surfOffset = 0;

  for (let idx = 0; idx < pieces.length; idx++) {
    const piece = pieces[idx];
    const ts = piece.ts;
    const rankName = piece.label || `Rank_${idx}`;
    const numPts = Math.floor(ts.points.length / 3);

    if (ts.numSurfaceCells > 0) {
      const sIdx: number[] = [];
      for (let s = 0; s < ts.numSurfaceCells; s++) sIdx.push(surfOffset + s);
      mergedMap.set(`PART|${rankName}|element`, {
        category: 'PART',
        name: rankName,
        kind: 'element',
        surfaceCellIndices: sIdx,
        count: ts.numSurfaceCells,
      });
    }

    for (const g of piece.groups ?? []) {
      const cat = g.category ?? 'TAG';
      const name = cat === 'PART' ? `${rankName}:${g.name}` : g.name;
      const kind = g.kind ?? 'element';
      const key = `${cat}|${name}|${kind}`;
      let dst = mergedMap.get(key);
      if (!dst) {
        dst = {
          category: cat,
          name,
          kind,
          ...(g.familyId !== undefined ? { familyId: g.familyId } : {}),
          ...(g.fieldName !== undefined ? { fieldName: g.fieldName } : {}),
          ...(g.surfaceCellIndices ? { surfaceCellIndices: [] } : {}),
          ...(g.nodeIndices ? { nodeIndices: [] } : {}),
          ...(g.lineSegments ? { lineSegments: [] } : {}),
          count: 0,
        };
        mergedMap.set(key, dst);
      }

      if (g.surfaceCellIndices) {
        dst.surfaceCellIndices = dst.surfaceCellIndices ?? [];
        for (const ci of g.surfaceCellIndices) dst.surfaceCellIndices.push(ci + surfOffset);
      }
      if (g.nodeIndices) {
        dst.nodeIndices = dst.nodeIndices ?? [];
        for (const ni of g.nodeIndices) dst.nodeIndices.push(ni + ptOffset);
      }
      if (g.lineSegments) {
        dst.lineSegments = dst.lineSegments ?? [];
        let lp = 0;
        while (lp < g.lineSegments.length) {
          const nv = g.lineSegments[lp];
          if (nv <= 0 || lp + nv >= g.lineSegments.length) break;
          dst.lineSegments.push(nv);
          for (let k = 1; k <= nv; k++) dst.lineSegments.push(g.lineSegments[lp + k] + ptOffset);
          lp += 1 + nv;
        }
      }

      if (kind === 'node') {
        dst.count = dst.nodeIndices?.length ?? 0;
      } else if (kind === 'line') {
        dst.count = countVtkCells(dst.lineSegments ?? []);
      } else {
        const sLen = dst.surfaceCellIndices?.length ?? 0;
        dst.count = sLen > 0 ? sLen : (dst.count ?? 0) + (g.count ?? 0);
      }
    }

    ptOffset += numPts;
    surfOffset += ts.numSurfaceCells;
  }

  return Array.from(mergedMap.values());
}

export function parseVtkFileBuffer(raw: Uint8Array, sourcePath: string): ParsedDatasetInput {
  const lower = sourcePath.toLowerCase();
  if (lower.endsWith('.vtk')) {
    return parseLegacyVtk(raw, sourcePath);
  }
  return parseVtkXml(raw, sourcePath);
}
