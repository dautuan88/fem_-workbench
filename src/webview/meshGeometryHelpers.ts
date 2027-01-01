import type { FwbGroupMeta } from '../types/fem.js';
import { findSurfaceCellsTouchingNodes } from './filters.js';

export function getCellVertices(polys: Uint32Array, targetCellIdx: number): number[] {
  let ptr = 0;
  let c = 0;
  while (ptr < polys.length) {
    const n = polys[ptr++];
    if (c === targetCellIdx) {
      const verts: number[] = [];
      for (let k = 0; k < n && ptr + k < polys.length; k++) {
        verts.push(polys[ptr + k]);
      }
      return verts;
    }
    ptr += n;
    c++;
  }
  return [];
}

export function displaySparseId(origIds: Uint32Array | null, idx0: number): number {
  if (origIds && idx0 >= 0 && idx0 < origIds.length && origIds[idx0] > 0) {
    return origIds[idx0];
  }
  return idx0 + 1;
}

export function resolveNodeIndexByDisplayId(
  origNodeIds: Uint32Array | null,
  cache: Map<number, number>,
  numPoints: number,
  displayId: number
): number {
  if (origNodeIds && origNodeIds.length === numPoints) {
    if (cache.size === 0) {
      for (let i = 0; i < origNodeIds.length; i++) {
        const id = origNodeIds[i];
        if (id > 0 && !cache.has(id)) cache.set(id, i);
      }
    }
    return cache.get(displayId) ?? -1;
  }
  return displayId >= 1 && displayId <= numPoints ? displayId - 1 : -1;
}

export function resolveCellIndexByDisplayId(
  origCellIds: Uint32Array | null,
  activeCellToSourceCell: Uint32Array | Int32Array | null,
  cache: Map<number, number>,
  numSurfaceCells: number,
  displayId: number
): number {
  if (origCellIds && origCellIds.length === numSurfaceCells) {
    if (activeCellToSourceCell) {
      for (let rc = 0; rc < activeCellToSourceCell.length; rc++) {
        const sc = activeCellToSourceCell[rc];
        if (origCellIds[sc] === displayId) return sc;
      }
    }
    if (cache.size === 0) {
      for (let i = 0; i < origCellIds.length; i++) {
        const id = origCellIds[i];
        if (id > 0 && !cache.has(id)) cache.set(id, i);
      }
    }
    return cache.get(displayId) ?? -1;
  }
  return displayId >= 1 && displayId <= numSurfaceCells ? displayId - 1 : -1;
}

export function computeWarpedPointsArray(
  basePts: Float32Array,
  dispArr: Float32Array,
  numPoints: number,
  numComponents: number,
  effScale: number,
  outBuf?: Float32Array
): Float32Array {
  const warped = outBuf && outBuf.length === basePts.length ? outBuf : new Float32Array(basePts.length);
  for (let i = 0; i < numPoints; i++) {
    warped[i * 3] = basePts[i * 3] + effScale * (dispArr[i * numComponents] ?? 0);
    warped[i * 3 + 1] = basePts[i * 3 + 1] + effScale * (dispArr[i * numComponents + 1] ?? 0);
    warped[i * 3 + 2] = basePts[i * 3 + 2] + effScale * (numComponents >= 3 ? dispArr[i * numComponents + 2] ?? 0 : 0);
  }
  return warped;
}

export interface GroupMaskResult {
  allowedCells: Set<number> | null;
  highlightedNodes: Set<number>;
  highlightedLineSegs: number[];
  interiorElementFallback: boolean;
}

export function computeGroupMasksForStep(params: {
  selectedGroupKeys: ReadonlySet<string>;
  groupMetaByKey: ReadonlyMap<string, FwbGroupMeta>;
  polys: Uint32Array;
  isVolumeSlice: boolean;
  isolateNodeGroupCells: boolean;
  getFieldData: (fieldName: string) => Float32Array | null;
}): GroupMaskResult {
  const {
    selectedGroupKeys,
    groupMetaByKey,
    polys,
    isVolumeSlice,
    isolateNodeGroupCells,
    getFieldData,
  } = params;
  const highlightedNodes = new Set<number>();
  const highlightedLineSegs: number[] = [];
  if (selectedGroupKeys.size === 0) {
    return { allowedCells: null, highlightedNodes, highlightedLineSegs, interiorElementFallback: false };
  }

  let filterCellsActive = false;
  const allowedCells = new Set<number>();
  const fieldCache = new Map<string, Float32Array | null>();
  const getScalarField = (name: string): Float32Array | null => {
    if (fieldCache.has(name)) return fieldCache.get(name)!;
    const arr = getFieldData(name);
    fieldCache.set(name, arr);
    return arr;
  };

  const nodeSetForIsolation = new Set<number>();
  const fallbackElemNodes = new Set<number>();
  for (const key of selectedGroupKeys) {
    const g = groupMetaByKey.get(key);
    if (!g) continue;
    if (g.lineSegments && g.lineSegments.length > 0) {
      for (let i = 0; i < g.lineSegments.length; i++) highlightedLineSegs.push(g.lineSegments[i]);
    }
    if (g.nodeIndices && g.nodeIndices.length > 0) {
      for (const nid of g.nodeIndices) {
        if (g.kind === 'element') {
          fallbackElemNodes.add(nid);
        } else {
          highlightedNodes.add(nid);
          if (g.kind === 'node') nodeSetForIsolation.add(nid);
        }
      }
    } else if (g.kind === 'node' && g.fieldName) {
      const arr = getScalarField(g.fieldName);
      const fams = new Set(g.familyIds ?? (typeof g.familyId === 'number' ? [g.familyId] : []));
      if (arr && fams.size > 0) {
        for (let i = 0; i < arr.length; i++) {
          if (fams.has(Math.round(arr[i]))) {
            highlightedNodes.add(i);
            nodeSetForIsolation.add(i);
          }
        }
      }
    }

    if (g.kind === 'element' && !isVolumeSlice) {
      filterCellsActive = true;
      if (g.surfaceCellIndices && g.surfaceCellIndices.length > 0) {
        for (const ci of g.surfaceCellIndices) allowedCells.add(ci);
      } else if (g.fieldName) {
        const arr = getScalarField(g.fieldName);
        const fams = new Set(g.familyIds ?? (typeof g.familyId === 'number' ? [g.familyId] : []));
        if (arr && fams.size > 0) {
          for (let ci = 0; ci < arr.length; ci++) {
            if (fams.has(Math.round(arr[ci]))) allowedCells.add(ci);
          }
        }
      }
    }
  }

  if (!isVolumeSlice && isolateNodeGroupCells && nodeSetForIsolation.size > 0) {
    filterCellsActive = true;
    for (const ci of findSurfaceCellsTouchingNodes(polys, nodeSetForIsolation)) {
      allowedCells.add(ci);
    }
  }

  let interiorElementFallback = false;
  if (filterCellsActive && allowedCells.size === 0 && fallbackElemNodes.size > 0) {
    interiorElementFallback = true;
    for (const nid of fallbackElemNodes) highlightedNodes.add(nid);
  }

  return {
    allowedCells: filterCellsActive ? allowedCells : null,
    highlightedNodes,
    highlightedLineSegs,
    interiorElementFallback,
  };
}
