import {
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import { computeElementQualitiesFlat } from './qualityTs.js';
import {
  compactSurfaceMesh,
  extractSurfaceAndWireframeFlat,
  mapSurfaceCellIds,
  remapUint32ByUsedSrc,
  toUint32IdArray,
} from './vtkParser.js';

const GMSH_TO_VTK: Record<number, [number, number]> = {
  1: [3, 2],
  2: [5, 3],
  3: [9, 4],
  4: [10, 4],
  5: [12, 8],
  6: [13, 6],
  7: [14, 5],
  8: [21, 3],
  9: [22, 6],
  10: [28, 9],
  11: [24, 10],
  12: [29, 27],
  13: [32, 18],
  14: [27, 14],
  15: [1, 1],
  16: [23, 8],
  17: [25, 20],
  18: [26, 15],
  19: [27, 13],
  20: [69, 9],
  21: [69, 10],
  22: [69, 12],
  23: [69, 15],
  24: [69, 15],
  25: [69, 21],
  26: [35, 4],
  27: [68, 5],
  28: [68, 6],
  29: [71, 20],
  30: [71, 35],
  31: [71, 56],
  36: [70, 16],
  37: [70, 25],
  38: [70, 36],
  90: [73, 40],
  91: [73, 75],
  92: [72, 64],
  93: [72, 125],
};

function readLine(buf: Uint8Array, pos: number): [string, number] {
  const nl = buf.indexOf(10, pos);
  const end = nl === -1 ? buf.length : nl;
  const line = Buffer.from(buf.buffer, buf.byteOffset + pos, end - pos)
    .toString('utf8')
    .trim();
  return [line, end + 1];
}

function vtkDim(vtype: number): number {
  if ([10, 12, 13, 14, 24, 25, 26, 27, 29, 31, 32, 33, 64, 65, 66, 67, 71, 72, 73, 74, 78, 79, 80, 81].includes(vtype)) return 3;
  if ([5, 9, 22, 23, 28, 30, 34, 61, 62, 69, 70, 76, 77].includes(vtype)) return 2;
  if ([3, 4, 21, 35, 60, 68, 75].includes(vtype)) return 1;
  return 0;
}

/**
 * Pure-TS Zero-Python Gmsh `.msh` (v2.2 & v4.1, ASCII + little-endian binary) parser.
 */
export function parseGmshMshBuffer(raw: Uint8Array, sourcePath: string): ParsedDatasetInput {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const ensureBytes = (offset: number, need: number, section: string): void => {
    if (offset < 0 || need < 0 || offset + need > raw.length) {
      throw new Error(
        `Truncated binary Gmsh .msh in ${section} (need ${need} bytes at offset ${offset}, file size ${raw.length}).`
      );
    }
  };
  let pos = 0;
  let version = 4.1;
  let isBinary = false;

  const physicalNames = new Map<string, string>();
  const entityToPhysical = new Map<string, number[]>();
  const nodeIdToIdx = new Map<number, number>();
  const nodeTags: number[] = [];
  const coords: number[] = [];

  const cellNodesList: number[][] = [];
  const cellTypesList: number[] = [];
  const elemTags: number[] = [];
  const elemPhysTags: number[] = [];
  const elemEntityTags: number[] = [];
  const elemDims: number[] = [];

  let missingNodeRefs = 0;
  let skippedUnknownElems = 0;
  const nodeIdx = (nid: number): number => {
    const v = nodeIdToIdx.get(nid);
    if (v === undefined) {
      missingNodeRefs++;
      return 0;
    }
    return v;
  };

  while (pos < raw.length) {
    const [line, nextPos] = readLine(raw, pos);
    pos = nextPos;
    if (!line) continue;

    if (line === '$MeshFormat') {
      const [fmtLine, p2] = readLine(raw, pos);
      pos = p2;
      const parts = fmtLine.split(/\s+/);
      version = parseFloat(parts[0] || '4.1');
      isBinary = parseInt(parts[1] || '0', 10) === 1;
      if (isBinary) {
        ensureBytes(pos, 4, '$MeshFormat');
        const endianVal = view.getInt32(pos, true);
        if (endianVal !== 1) {
          throw new Error('Unsupported big-endian binary Gmsh .msh file.');
        }
        pos += 4;
        while (pos < raw.length && (raw[pos] === 13 || raw[pos] === 10)) pos++;
      }
      while (pos < raw.length) {
        const [endTag, pEnd] = readLine(raw, pos);
        pos = pEnd;
        if (endTag === '$EndMeshFormat') break;
      }
    } else if (line === '$PhysicalNames') {
      const [cntLine, p2] = readLine(raw, pos);
      pos = p2;
      const nPhys = parseInt(cntLine, 10) || 0;
      for (let k = 0; k < nPhys; k++) {
        const [pLine, pN] = readLine(raw, pos);
        pos = pN;
        const m = pLine.match(/^(\d+)\s+(-?\d+)\s+"?(.*?)"?$/);
        if (m) {
          physicalNames.set(`${m[1]}:${m[2]}`, m[3].trim());
        }
      }
      while (pos < raw.length) {
        const [endTag, pEnd] = readLine(raw, pos);
        pos = pEnd;
        if (endTag === '$EndPhysicalNames') break;
      }
    } else if (line === '$Entities') {
      if (isBinary && version >= 4.0) {
        ensureBytes(pos, 32, '$Entities');
        const counts = [0, 8, 16, 24].map((o) => Number(view.getBigUint64(pos + o, true)));
        pos += 32;
        for (let dim = 0; dim < 4; dim++) {
          for (let k = 0; k < counts[dim]; k++) {
            const boxBytes = dim === 0 ? 24 : 48;
            ensureBytes(pos, 4 + boxBytes + 8, '$Entities');
            const etag = view.getInt32(pos, true);
            pos += 4 + boxBytes;
            const numPhys = Number(view.getBigUint64(pos, true));
            pos += 8;
            ensureBytes(pos, 4 * numPhys, '$Entities');
            const pIds: number[] = [];
            for (let pi = 0; pi < numPhys; pi++) {
              pIds.push(view.getInt32(pos, true));
              pos += 4;
            }
            if (dim > 0) {
              ensureBytes(pos, 8, '$Entities');
              const numBound = Number(view.getBigUint64(pos, true));
              ensureBytes(pos + 8, 4 * numBound, '$Entities');
              pos += 8 + 4 * numBound;
            }
            if (pIds.length > 0) entityToPhysical.set(`${dim}:${etag}`, pIds);
          }
        }
        while (pos < raw.length) {
          const [endTag, pEnd] = readLine(raw, pos);
          pos = pEnd;
          if (endTag === '$EndEntities') break;
        }
        continue;
      }
      const [cntLine, p2] = readLine(raw, pos);
      pos = p2;
      const [nPts, nCurv, nSurf, nVol] = cntLine.split(/\s+/).map((x) => parseInt(x, 10) || 0);
      const dimsCount: Array<[number, number]> = [
        [0, nPts],
        [1, nCurv],
        [2, nSurf],
        [3, nVol],
      ];
      for (const [dim, cnt] of dimsCount) {
        for (let k = 0; k < cnt; k++) {
          const [eLine, pN] = readLine(raw, pos);
          pos = pN;
          const vals = eLine.split(/\s+/);
          const etag = parseInt(vals[0], 10);
          const idxAfterBox = dim === 0 ? 4 : 7;
          const numPhys = parseInt(vals[idxAfterBox] || '0', 10) || 0;
          if (numPhys > 0) {
            const pIds: number[] = [];
            for (let pi = 0; pi < numPhys; pi++) {
              pIds.push(parseInt(vals[idxAfterBox + 1 + pi], 10));
            }
            entityToPhysical.set(`${dim}:${etag}`, pIds);
          }
        }
      }
      while (pos < raw.length) {
        const [endTag, pEnd] = readLine(raw, pos);
        pos = pEnd;
        if (endTag === '$EndEntities') break;
      }
    } else if (line === '$Nodes') {
      if (version < 4.0) {
        const [nLine, p2] = readLine(raw, pos);
        pos = p2;
        const nNodes = parseInt(nLine, 10) || 0;
        for (let k = 0; k < nNodes; k++) {
          if (isBinary) {
            ensureBytes(pos, 28, '$Nodes');
            const nid = view.getInt32(pos, true);
            const x = view.getFloat64(pos + 4, true);
            const y = view.getFloat64(pos + 12, true);
            const z = view.getFloat64(pos + 20, true);
            pos += 28;
            nodeIdToIdx.set(nid, coords.length / 3);
            nodeTags.push(nid);
            coords.push(x, y, z);
          } else {
            const [nStr, pN] = readLine(raw, pos);
            pos = pN;
            const parts = nStr.split(/\s+/);
            const nid = parseInt(parts[0], 10);
            nodeIdToIdx.set(nid, coords.length / 3);
            nodeTags.push(nid);
            coords.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
          }
        }
      } else {
        if (isBinary) {
          ensureBytes(pos, 32, '$Nodes');
          const nBlocks = Number(view.getBigUint64(pos, true));
          pos += 32;
          for (let b = 0; b < nBlocks; b++) {
            ensureBytes(pos, 20, '$Nodes');
            const nInBlock = Number(view.getBigUint64(pos + 12, true));
            pos += 20;
            ensureBytes(pos, nInBlock * 32, '$Nodes');
            const blockIds: number[] = [];
            for (let k = 0; k < nInBlock; k++) {
              blockIds.push(Number(view.getBigUint64(pos, true)));
              pos += 8;
            }
            for (let k = 0; k < nInBlock; k++) {
              const x = view.getFloat64(pos, true);
              const y = view.getFloat64(pos + 8, true);
              const z = view.getFloat64(pos + 16, true);
              pos += 24;
              nodeIdToIdx.set(blockIds[k], coords.length / 3);
              nodeTags.push(blockIds[k]);
              coords.push(x, y, z);
            }
          }
        } else {
          const [hdr, p2] = readLine(raw, pos);
          pos = p2;
          const nBlocks = parseInt(hdr.split(/\s+/)[0] || '0', 10) || 0;
          for (let b = 0; b < nBlocks; b++) {
            const [bhdr, p3] = readLine(raw, pos);
            pos = p3;
            const nInBlock = parseInt(bhdr.split(/\s+/)[3] || '0', 10) || 0;
            const blockIds: number[] = [];
            for (let k = 0; k < nInBlock; k++) {
              const [idLine, pN] = readLine(raw, pos);
              pos = pN;
              blockIds.push(parseInt(idLine, 10));
            }
            for (let k = 0; k < nInBlock; k++) {
              const [cLine, pN] = readLine(raw, pos);
              pos = pN;
              const cp = cLine.split(/\s+/);
              nodeIdToIdx.set(blockIds[k], coords.length / 3);
              nodeTags.push(blockIds[k]);
              coords.push(parseFloat(cp[0]), parseFloat(cp[1]), parseFloat(cp[2]));
            }
          }
        }
      }
      while (pos < raw.length) {
        const [endTag, pEnd] = readLine(raw, pos);
        pos = pEnd;
        if (endTag === '$EndNodes') break;
      }
    } else if (line === '$Elements') {
      if (version < 4.0) {
        const [nLine, p2] = readLine(raw, pos);
        pos = p2;
        const nElems = parseInt(nLine, 10) || 0;
        if (isBinary) {
          let readElems = 0;
          while (readElems < nElems && pos < raw.length) {
            ensureBytes(pos, 12, '$Elements');
            const etype = view.getInt32(pos, true);
            const nInGrp = view.getInt32(pos + 4, true);
            const nTags = view.getInt32(pos + 8, true);
            pos += 12;
            const spec = GMSH_TO_VTK[etype];
            if (!spec) throw new Error(`Unsupported binary Gmsh v2 element type ${etype}`);
            const [vtype, nNodes] = spec;
            ensureBytes(pos, nInGrp * (1 + nTags + nNodes) * 4, '$Elements');
            for (let k = 0; k < nInGrp; k++) {
              const eid = view.getInt32(pos, true);
              pos += 4;
              let ptag = 0;
              let etag = 0;
              for (let t = 0; t < nTags; t++) {
                const tv = view.getInt32(pos, true);
                pos += 4;
                if (t === 0) ptag = tv;
                if (t === 1) etag = tv;
              }
              const nodes: number[] = [];
              for (let ni = 0; ni < nNodes; ni++) {
                nodes.push(nodeIdx(view.getInt32(pos, true)));
                pos += 4;
              }
              cellNodesList.push(nodes);
              cellTypesList.push(vtype);
              elemTags.push(eid);
              elemPhysTags.push(ptag);
              elemEntityTags.push(etag);
              elemDims.push(vtkDim(vtype));
              readElems++;
            }
          }
        } else {
          for (let k = 0; k < nElems; k++) {
            const [eLine, pN] = readLine(raw, pos);
            pos = pN;
            const vals = eLine.split(/\s+/).map((x) => parseInt(x, 10));
            const eid = vals[0];
            const etype = vals[1];
            const nTags = vals[2] || 0;
            const ptag = nTags >= 1 ? vals[3] : 0;
            const etag = nTags >= 2 ? vals[4] : 0;
            const spec2 = GMSH_TO_VTK[etype];
            if (!spec2) {
              skippedUnknownElems++;
              continue;
            }
            const vtype = spec2[0];
            const nodes = vals.slice(3 + nTags).map((nid) => nodeIdx(nid));
            cellNodesList.push(nodes);
            cellTypesList.push(vtype);
            elemTags.push(eid);
            elemPhysTags.push(ptag);
            elemEntityTags.push(etag);
            elemDims.push(vtkDim(vtype));
          }
        }
      } else {
        if (isBinary) {
          ensureBytes(pos, 32, '$Elements');
          const nBlocks = Number(view.getBigUint64(pos, true));
          pos += 32;
          for (let b = 0; b < nBlocks; b++) {
            ensureBytes(pos, 20, '$Elements');
            const edim = view.getInt32(pos, true);
            const etag = view.getInt32(pos + 4, true);
            const etype = view.getInt32(pos + 8, true);
            const nInBlock = Number(view.getBigUint64(pos + 12, true));
            pos += 20;
            const spec = GMSH_TO_VTK[etype];
            if (!spec) throw new Error(`Unsupported binary Gmsh v4 element type ${etype}`);
            const [vtype, nNodes] = spec;
            ensureBytes(pos, nInBlock * (1 + nNodes) * 8, '$Elements');
            const ptag = entityToPhysical.get(`${edim}:${etag}`)?.[0] ?? 0;
            for (let k = 0; k < nInBlock; k++) {
              const eid = Number(view.getBigUint64(pos, true));
              pos += 8;
              const nodes: number[] = [];
              for (let ni = 0; ni < nNodes; ni++) {
                nodes.push(nodeIdx(Number(view.getBigUint64(pos, true))));
                pos += 8;
              }
              cellNodesList.push(nodes);
              cellTypesList.push(vtype);
              elemTags.push(eid);
              elemPhysTags.push(ptag);
              elemEntityTags.push(etag);
              elemDims.push(edim);
            }
          }
        } else {
          const [hdr, p2] = readLine(raw, pos);
          pos = p2;
          const nBlocks = parseInt(hdr.split(/\s+/)[0] || '0', 10) || 0;
          for (let b = 0; b < nBlocks; b++) {
            const [bhdr, p3] = readLine(raw, pos);
            pos = p3;
            const bp = bhdr.split(/\s+/).map((x) => parseInt(x, 10));
            const [edim, etag, etype, nInBlock] = bp;
            const spec2 = GMSH_TO_VTK[etype];
            const vtype = spec2 ? spec2[0] : 0;
            const ptag = entityToPhysical.get(`${edim}:${etag}`)?.[0] ?? 0;
            for (let k = 0; k < nInBlock; k++) {
              const [eLine, pN] = readLine(raw, pos);
              pos = pN;
              if (!spec2) {
                skippedUnknownElems++;
                continue;
              }
              const vals = eLine.split(/\s+/).map((x) => parseInt(x, 10));
              const eid = vals[0];
              const nodes = vals.slice(1).map((nid) => nodeIdx(nid));
              cellNodesList.push(nodes);
              cellTypesList.push(vtype);
              elemTags.push(eid);
              elemPhysTags.push(ptag);
              elemEntityTags.push(etag);
              elemDims.push(edim);
            }
          }
        }
      }
      while (pos < raw.length) {
        const [endTag, pEnd] = readLine(raw, pos);
        pos = pEnd;
        if (endTag === '$EndElements') break;
      }
    }
  }

  let pts: Float32Array = Float32Array.from(coords);
  let maxDim = 2;
  if (elemDims.length > 0) {
    maxDim = 0;
    for (const d of elemDims) if (d > maxDim) maxDim = d;
  }

  const surfaceFacePhys = new Map<string, number>();
  for (let i = 0; i < elemDims.length; i++) {
    if (elemDims[i] === 2 && elemPhysTags[i] !== 0) {
      const vt = cellTypesList[i];
      const nids = cellNodesList[i];
      const nCorner =
        vt === 5 || vt === 22 || vt === 34 || vt === 61 || vt === 69 || vt === 76
          ? 3
          : vt === 9 || vt === 23 || vt === 28 || vt === 30 || vt === 62 || vt === 70 || vt === 77
            ? 4
            : nids.length;
      if (nids.length >= nCorner && nCorner >= 3) {
        const key = nids
          .slice(0, nCorner)
          .sort((a, b) => a - b)
          .join(',');
        surfaceFacePhys.set(key, elemPhysTags[i]);
      }
    }
  }

  const primaryIndices: number[] = [];
  for (let i = 0; i < elemDims.length; i++) {
    if (maxDim === 3 ? elemDims[i] === 3 : elemDims[i] === maxDim) {
      primaryIndices.push(i);
    }
  }
  const activeIndices =
    primaryIndices.length > 0 ? primaryIndices : elemDims.map((_, idx) => idx);

  let totalConnLen = 0;
  for (const idx of activeIndices) totalConnLen += cellNodesList[idx].length;
  const flatConn = new Int32Array(totalConnLen);
  const flatOffsets = new Int32Array(activeIndices.length);
  const flatTypes = new Int32Array(activeIndices.length);
  const physForCells = new Float32Array(activeIndices.length);
  const entForCells = new Float32Array(activeIndices.length);

  let cursor = 0;
  for (let ci = 0; ci < activeIndices.length; ci++) {
    const srcIdx = activeIndices[ci];
    const nodes = cellNodesList[srcIdx];
    for (let k = 0; k < nodes.length; k++) flatConn[cursor++] = nodes[k];
    flatOffsets[ci] = cursor;
    flatTypes[ci] = cellTypesList[srcIdx];
    physForCells[ci] = elemPhysTags[srcIdx];
    entForCells[ci] = elemEntityTags[srcIdx];
  }

  const surf = extractSurfaceAndWireframeFlat(
    flatConn,
    flatOffsets,
    flatTypes,
    activeIndices.length
  );

  // Append 1D curve segments into wireframe lines
  const curveLines: number[] = [];
  for (let i = 0; i < elemDims.length; i++) {
    if (elemDims[i] === 1 && cellNodesList[i].length >= 2) {
      curveLines.push(2, cellNodesList[i][0], cellNodesList[i][1]);
    }
  }
  let linesOut = surf.lines;
  if (curveLines.length > 0) {
    const mergedLines = new Uint32Array(surf.lines.length + curveLines.length);
    mergedLines.set(surf.lines, 0);
    mergedLines.set(curveLines, surf.lines.length);
    linesOut = mergedLines;
  }

  const surfPhysArr = new Float32Array(surf.numSurfaceCells);
  if (surfaceFacePhys.size > 0 && surf.polys.length > 0) {
    let pPtr = 0;
    let sIdx = 0;
    while (pPtr < surf.polys.length) {
      const n = surf.polys[pPtr];
      const fNodes: number[] = [];
      for (let k = 1; k <= n; k++) fNodes.push(surf.polys[pPtr + k]);
      fNodes.sort((a, b) => a - b);
      surfPhysArr[sIdx] = surfaceFacePhys.get(fNodes.join(',')) ?? 0;
      pPtr += 1 + n;
      sIdx++;
    }
  }

  const qRes = computeElementQualitiesFlat(pts, flatConn, flatOffsets, flatTypes, activeIndices.length);
  const fields: ParsedFieldInput[] = [];
  let mappedPhys: Float32Array = new Float32Array(0);
  if (activeIndices.length > 0) {
    const mapCellArr = (src: Float32Array): Float32Array => {
      if (surf.surfaceToCell.length === 0) return src;
      const out = new Float32Array(surf.surfaceToCell.length);
      for (let i = 0; i < surf.surfaceToCell.length; i++) out[i] = src[surf.surfaceToCell[i]];
      return out;
    };
    mappedPhys = mapCellArr(physForCells);
    fields.push(
      {
        name: 'Quality_SICN',
        association: 'cell',
        numComponents: 1,
        componentNames: ['SICN'],
        provenance: 'derived',
        data: mapCellArr(qRes.sicn),
      },
      {
        name: 'Quality_AspectRatio',
        association: 'cell',
        numComponents: 1,
        componentNames: ['AspectRatio'],
        provenance: 'derived',
        data: mapCellArr(qRes.aspectRatio),
      },
      {
        name: 'Gmsh_PhysicalID',
        association: 'cell',
        numComponents: 1,
        componentNames: ['PhysicalID'],
        provenance: 'raw',
        data: mappedPhys,
      }
    );
    if (surfPhysArr.some((v) => v !== 0)) {
      fields.push({
        name: 'Gmsh_SurfacePhysicalID',
        association: 'cell',
        numComponents: 1,
        componentNames: ['SurfacePhysicalID'],
        provenance: 'raw',
        data: surfPhysArr,
      });
    }
    fields.push({
      name: 'Gmsh_EntityTag',
      association: 'cell',
      numComponents: 1,
      componentNames: ['EntityTag'],
      provenance: 'raw',
      data: mapCellArr(entForCells),
    });
  }

  const hasSurfPhys = surfPhysArr.some((v) => v !== 0);
  const dimLabels: Record<number, string> = { 0: 'Point', 1: 'Curve', 2: 'Surface', 3: 'Volume' };
  const groups: FwbGroupMeta[] = [];
  for (const [key, name] of [...physicalNames.entries()].sort((a, b) => {
    const [ad, at] = a[0].split(':').map(Number);
    const [bd, bt] = b[0].split(':').map(Number);
    return ad - bd || at - bt;
  })) {
    const [dimStr, tagStr] = key.split(':');
    const dim = parseInt(dimStr, 10);
    const tag = parseInt(tagStr, 10);
    const fieldName =
      dim === 3 || (dim === 2 && maxDim < 3)
        ? 'Gmsh_PhysicalID'
        : dim === 2 && hasSurfPhys
          ? 'Gmsh_SurfacePhysicalID'
          : null;
    if (dim === 3 || (dim === 2 && maxDim < 3)) {
      const sIdx: number[] = [];
      for (let i = 0; i < mappedPhys.length; i++) if (mappedPhys[i] === tag) sIdx.push(i);
      groups.push({ category: dimLabels[dim] ?? `Dim${dim}`, name, familyId: tag, fieldName, kind: 'element', surfaceCellIndices: sIdx, count: sIdx.length });
    } else if (dim === 2) {
      const sIdx: number[] = [];
      for (let i = 0; i < surfPhysArr.length; i++) if (surfPhysArr[i] === tag) sIdx.push(i);
      groups.push({ category: 'Surface', name, familyId: tag, fieldName, kind: 'element', surfaceCellIndices: sIdx, count: sIdx.length });
    } else if (dim === 1) {
      const lSegs: number[] = [];
      const nSet = new Set<number>();
      for (let i = 0; i < elemDims.length; i++) {
        if (elemDims[i] === 1 && elemPhysTags[i] === tag && cellNodesList[i].length >= 2) {
          const [a, b] = cellNodesList[i];
          lSegs.push(2, a, b);
          nSet.add(a);
          nSet.add(b);
        }
      }
      groups.push({ category: 'Curve', name, familyId: tag, fieldName: null, kind: 'line', lineSegments: lSegs, nodeIndices: [...nSet].sort((a, b) => a - b), count: lSegs.length / 3 });
    } else {
      const nSet = new Set<number>();
      for (let i = 0; i < elemDims.length; i++) {
        if (elemDims[i] === 0 && elemPhysTags[i] === tag) {
          for (const v of cellNodesList[i]) nSet.add(v);
        }
      }
      const sorted = [...nSet].sort((a, b) => a - b);
      groups.push({ category: 'Point', name, familyId: tag, fieldName: null, kind: 'node', nodeIndices: sorted, count: sorted.length });
    }
  }

  const warnings: string[] = [];
  if (missingNodeRefs > 0) {
    warnings.push(`Gmsh mesh references ${missingNodeRefs} undefined node id(s); those were mapped to node 0 (corrupt or truncated file?).`);
  }
  if (skippedUnknownElems > 0) {
    warnings.push(`Skipped ${skippedUnknownElems} element(s) of unsupported Gmsh element types.`);
  }
  if (qRes.stats.invertedCount > 0) {
    warnings.push(`Detected ${qRes.stats.invertedCount} inverted/negative-Jacobian element(s) in Gmsh mesh.`);
  }

  let polysOut = surf.polys;
  let outGroups = groups;
  let uncompacted: number | null = null;
  let originalNodeIds = toUint32IdArray(nodeTags);
  const originalCellIds = mapSurfaceCellIds(surf.numSurfaceCells, surf.surfaceToCell, (cid) => {
    const srcIdx = activeIndices[cid] ?? cid;
    return elemTags[srcIdx] ?? cid + 1;
  });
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
    timeValue: 0.0,
    label: 'Gmsh Mesh',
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
    format: 'msh',
    solverHint: 'gmsh',
    groups: outGroups,
    warnings,
    metadata: { meshFormatVersion: version, qualityStats: qRes.stats },
    timesteps: [ts],
  };
}
