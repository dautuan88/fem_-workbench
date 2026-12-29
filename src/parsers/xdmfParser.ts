import * as path from 'node:path';
import type { Dataset, File as H5File } from 'h5wasm';
import {
  FwbGroupMeta,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import type { MedHdf5MultiRunner } from './medHdf5.js';
import {
  compactSurfaceMesh,
  computeVonMisesFromBuffer,
  extractSurfaceAndWireframeFlat,
  extractVtkStyleGroupsTs,
  parseXmlTree,
  RawTagField,
  XmlNode,
} from './vtkParser.js';

const XDMF_TO_VTK: Record<string, [number, number]> = {
  polyvertex: [1, 1],
  polyline: [3, 2],
  triangle: [5, 3],
  quadrilateral: [9, 4],
  tetrahedron: [10, 4],
  hexahedron: [12, 8],
  wedge: [13, 6],
  pyramid: [14, 5],
  edge_3: [21, 3],
  triangle_6: [22, 6],
  tri_6: [22, 6],
  quadrilateral_8: [23, 8],
  quad_8: [23, 8],
  quadrilateral_9: [28, 9],
  quad_9: [28, 9],
  tetrahedron_10: [24, 10],
  tet_10: [24, 10],
  pyramid_13: [27, 13],
  wedge_15: [26, 15],
  wedge_18: [32, 18],
  hexahedron_20: [25, 20],
  hex_20: [25, 20],
  hexahedron_24: [33, 24],
  hex_24: [33, 24],
  hexahedron_27: [29, 27],
  hex_27: [29, 27],
};

const XDMF_MIXED_TO_VTK: Record<number, [number, number]> = {
  1: [1, 1],
  2: [3, 2],
  4: [5, 3],
  5: [9, 4],
  6: [10, 4],
  7: [13, 6],
  8: [12, 8],
  9: [14, 5],
  34: [21, 3],
  35: [28, 9],
  36: [22, 6],
  37: [23, 8],
  38: [24, 10],
  39: [27, 13],
  40: [26, 15],
  41: [32, 18],
  48: [25, 20],
  49: [33, 24],
  50: [29, 27],
};

let cachedMultiRunner: MedHdf5MultiRunner | null = null;
async function getMultiHdf5Runner(): Promise<MedHdf5MultiRunner> {
  if (!cachedMultiRunner) {
    const mod = await import('./medHdf5.js');
    cachedMultiRunner = mod.withMedHdf5Files;
  }
  return cachedMultiRunner;
}

export type ExternalBinaryResolver = (relPath: string) => Promise<Uint8Array>;

function childElements(node: XmlNode, tag: string): XmlNode[] {
  const low = tag.toLowerCase();
  return node.children.filter((c) => c.tag.toLowerCase() === low);
}

function firstChild(node: XmlNode, tag: string): XmlNode | null {
  const low = tag.toLowerCase();
  return node.children.find((c) => c.tag.toLowerCase() === low) ?? null;
}

type XdmfTypedArray = Float32Array | Int32Array;

function toTypedNumeric(raw: unknown, preferInt: boolean): { values: XdmfTypedArray; isInt: boolean } {
  if (!raw) return { values: preferInt ? new Int32Array(0) : new Float32Array(0), isInt: preferInt };
  if (ArrayBuffer.isView(raw)) {
    const isInt = !(raw instanceof Float32Array || raw instanceof Float64Array);
    if (preferInt) {
      if (raw instanceof Int32Array) return { values: raw, isInt: true };
      const src = raw as unknown as ArrayLike<number | bigint>;
      const out = new Int32Array(src.length);
      for (let i = 0; i < src.length; i++) out[i] = Number(src[i]) | 0;
      return { values: out, isInt };
    }
    if (raw instanceof Float32Array) return { values: raw, isInt: false };
    const src = raw as unknown as ArrayLike<number | bigint>;
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = Number(src[i]);
    return { values: out, isInt };
  }
  if (Array.isArray(raw)) {
    const flat: number[] = [];
    const walk = (arr: unknown[]): void => {
      for (const item of arr) {
        if (Array.isArray(item)) walk(item);
        else flat.push(Number(item));
      }
    };
    walk(raw);
    return {
      values: preferInt ? Int32Array.from(flat) : Float32Array.from(flat),
      isInt: preferInt,
    };
  }
  return { values: preferInt ? new Int32Array(0) : new Float32Array(0), isInt: preferInt };
}

function parseXmlNumericTokens(txt: string, asInt: boolean): XdmfTypedArray {
  const tokens = txt.trim().split(/\s+/);
  if (tokens.length === 1 && tokens[0] === '') {
    return asInt ? new Int32Array(0) : new Float32Array(0);
  }
  if (asInt) {
    const out = new Int32Array(tokens.length);
    let n = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i]) out[n++] = parseInt(tokens[i], 10) | 0;
    }
    return n === out.length ? out : out.subarray(0, n);
  }
  const out = new Float32Array(tokens.length);
  let n = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]) out[n++] = parseFloat(tokens[i]);
  }
  return n === out.length ? out : out.subarray(0, n);
}

function collectReferencedH5Paths(node: XmlNode, out: Set<string>): void {
  if (node.tag.toLowerCase() === 'dataitem') {
    const fmt = (node.attrs.Format ?? 'XML').toUpperCase();
    if (fmt === 'HDF') {
      const txt = node.text.trim();
      const colon = txt.indexOf(':');
      if (colon !== -1) {
        out.add(txt.slice(0, colon).trim().replace(/\\/g, '/'));
      }
    }
  }
  for (const ch of node.children) collectReferencedH5Paths(ch, out);
}

function loadDataItem(
  elem: XmlNode,
  h5Files: Map<string, H5File>,
  preferInt = false
): { values: XdmfTypedArray; shape: number[]; isInt: boolean } {
  const fmt = (elem.attrs.Format ?? 'XML').toUpperCase();
  const dimsStr = (elem.attrs.Dimensions ?? '').trim();
  const dims = dimsStr ? dimsStr.split(/\s+/).map((x) => parseInt(x, 10)).filter(Number.isFinite) : [];
  const txt = elem.text.trim();

  if (fmt === 'HDF') {
    const colon = txt.indexOf(':');
    if (colon === -1) throw new Error(`Expected 'file.h5:/dataset' in XDMF DataItem, got '${txt}'`);
    const relH5 = txt.slice(0, colon).trim().replace(/\\/g, '/');
    const h5Path = txt.slice(colon + 1).trim();
    const h5f = h5Files.get(relH5);
    if (!h5f) throw new Error(`Referenced HDF5 file '${relH5}' could not be loaded for XDMF`);
    const ds = h5f.get(h5Path) as Dataset | null;
    if (!ds || ds.type !== 'Dataset') {
      throw new Error(`Missing HDF5 dataset '${h5Path}' in '${relH5}'`);
    }
    const typed = toTypedNumeric(ds.value, preferInt);
    const shape = ds.shape ?? dims;
    return { values: typed.values, shape, isInt: typed.isInt };
  }

  if (fmt === 'XML') {
    const numType = (elem.attrs.NumberType ?? 'Float').toLowerCase();
    const isInt = preferInt || numType.includes('int');
    const values = parseXmlNumericTokens(txt, isInt);
    return { values, shape: dims, isInt };
  }

  throw new Error(`Unsupported XDMF DataItem Format='${fmt}' in zero-Python reader (use HDF or XML; Binary needs the Python backend).`);
}

interface CachedGeom {
  pts: Float32Array;
  conn: Int32Array;
  offsets: Int32Array;
  types: Int32Array;
  numCells: number;
  surf: ReturnType<typeof extractSurfaceAndWireframeFlat>;
}

/**
 * Pure-TS + WebAssembly HDF5 XDMF/FEniCSx reader (static and temporal Grid collections, Zero Python).
 */
export async function parseXdmfBuffer(
  xdmfBytes: Uint8Array,
  sourcePath: string,
  readExternalH5: ExternalBinaryResolver
): Promise<ParsedDatasetInput> {
  const xmlText = new TextDecoder('utf-8').decode(xdmfBytes);
  const root = parseXmlTree(xmlText);
  const xdmfNode = firstChild(root, 'Xdmf') ?? root;
  const domain = firstChild(xdmfNode, 'Domain');
  if (!domain) {
    throw new Error(`Missing <Domain> element in XDMF file '${path.basename(sourcePath)}'`);
  }

  const refH5Names = new Set<string>();
  collectReferencedH5Paths(domain, refH5Names);

  const entries: Array<{ name: string; bytes: Uint8Array }> = [];
  for (const relH5 of refH5Names) {
    const bytes = await readExternalH5(relH5);
    entries.push({ name: relH5, bytes });
  }

  const runWithFiles = async (h5Files: Map<string, H5File>): Promise<ParsedDatasetInput> => {
    const warnings: string[] = [];
    const timesteps: ParsedTimestepInput[] = [];
    let groupsOut: FwbGroupMeta[] = [];
    let cachedGeom: CachedGeom | null = null;

    const parseSingleGrid = (grid: XmlNode, stepIdx: number): void => {
      const timeEl = firstChild(grid, 'Time');
      const tval = timeEl ? parseFloat(timeEl.attrs.Value ?? String(stepIdx)) : stepIdx;

      const geomEl = firstChild(grid, 'Geometry');
      const topoEl = firstChild(grid, 'Topology');
      if (geomEl && topoEl) {
        const gDi = firstChild(geomEl, 'DataItem');
        const tDi = firstChild(topoEl, 'DataItem');
        if (!gDi || !tDi) throw new Error('XDMF Grid missing Geometry/Topology DataItem');

        const ptsLoaded = loadDataItem(gDi, h5Files, false);
        const gtype = (geomEl.attrs.GeometryType ?? 'XYZ').toUpperCase();
        const rawCols =
          ptsLoaded.shape.length >= 2 ? ptsLoaded.shape[1] : gtype === 'XY' ? 2 : 3;
        const nPts = Math.floor(ptsLoaded.values.length / rawCols);
        let pts: Float32Array;
        if (rawCols === 3 && ptsLoaded.values instanceof Float32Array && ptsLoaded.values.length === nPts * 3) {
          pts = ptsLoaded.values;
        } else {
          pts = new Float32Array(nPts * 3);
          for (let p = 0; p < nPts; p++) {
            pts[p * 3] = ptsLoaded.values[p * rawCols];
            pts[p * 3 + 1] = ptsLoaded.values[p * rawCols + 1];
            pts[p * 3 + 2] = rawCols >= 3 ? ptsLoaded.values[p * rawCols + 2] : 0;
          }
        }

        const topoLoaded = loadDataItem(tDi, h5Files, true);
        const flatTopo = topoLoaded.values;
        const ttype = (topoEl.attrs.TopologyType ?? '').trim().toLowerCase();
        let conn: Int32Array;
        let offsets: Int32Array;
        let types: Int32Array;
        let numCells = 0;
        let polyFaces: Int32Array | null = null;
        let polyFaceOffsets: Int32Array | null = null;

        if (ttype === 'mixed') {
          const flatConnTmp: number[] = [];
          const offsetsTmp: number[] = [];
          const typesTmp: number[] = [];
          const pFaceVals: number[] = [];
          const pFaceOffMap = new Map<number, number>();
          let k = 0;
          while (k < flatTopo.length) {
            const code = flatTopo[k++] | 0;
            if (code === 3) {
              // XDMF_POLYGON: [3, nv, v0..v_{nv-1}]
              const nv = k < flatTopo.length ? (flatTopo[k++] | 0) : 0;
              for (let j = 0; j < nv && k < flatTopo.length; j++, k++) flatConnTmp.push(flatTopo[k] | 0);
              offsetsTmp.push(flatConnTmp.length);
              typesTmp.push(7);
              continue;
            }
            if (code === 16) {
              // XDMF_POLYHEDRON: [16, nFaces, nv0, v0.., nv1, ...]
              const nFaces = k < flatTopo.length ? (flatTopo[k++] | 0) : 0;
              pFaceVals.push(nFaces);
              const uniq = new Set<number>();
              for (let fi = 0; fi < nFaces && k < flatTopo.length; fi++) {
                const nv = flatTopo[k++] | 0;
                pFaceVals.push(nv);
                for (let j = 0; j < nv && k < flatTopo.length; j++, k++) {
                  const v = flatTopo[k] | 0;
                  pFaceVals.push(v);
                  uniq.add(v);
                }
              }
              for (const v of uniq) flatConnTmp.push(v);
              pFaceOffMap.set(typesTmp.length, pFaceVals.length);
              offsetsTmp.push(flatConnTmp.length);
              typesTmp.push(42);
              continue;
            }
            const mspec = XDMF_MIXED_TO_VTK[code];
            if (!mspec) throw new Error(`Unsupported XDMF mixed topology cell code ${code} in zero-Python reader.`);
            const [vt, nn] = mspec;
            for (let j = 0; j < nn && k < flatTopo.length; j++, k++) {
              flatConnTmp.push(flatTopo[k] | 0);
            }
            offsetsTmp.push(flatConnTmp.length);
            typesTmp.push(vt);
          }
          conn = Int32Array.from(flatConnTmp);
          offsets = Int32Array.from(offsetsTmp);
          types = Int32Array.from(typesTmp);
          numCells = types.length;
          if (pFaceVals.length > 0) {
            polyFaces = Int32Array.from(pFaceVals);
            polyFaceOffsets = new Int32Array(numCells);
            polyFaceOffsets.fill(-1);
            for (const [ci, fOff] of pFaceOffMap.entries()) polyFaceOffsets[ci] = fOff;
          }
        } else if (ttype === 'polygon') {
          const npe = parseInt(topoEl.attrs.NodesPerElement ?? '0', 10) || (topoLoaded.shape.length >= 2 ? topoLoaded.shape[1] : 0);
          if (npe < 3) throw new Error('XDMF Polygon topology missing NodesPerElement >= 3.');
          numCells = Math.floor(flatTopo.length / npe);
          const totalConn = numCells * npe;
          conn = flatTopo instanceof Int32Array && flatTopo.length === totalConn ? flatTopo : Int32Array.from(flatTopo.subarray(0, totalConn));
          offsets = new Int32Array(numCells);
          types = new Int32Array(numCells);
          types.fill(7);
          for (let ci = 0; ci < numCells; ci++) offsets[ci] = (ci + 1) * npe;
        } else if (ttype === 'polyhedron') {
          const flatConnTmp: number[] = [];
          const offsetsTmp: number[] = [];
          const pFaceVals: number[] = [];
          const pFaceOffs: number[] = [];
          let k = 0;
          while (k < flatTopo.length) {
            const nFaces = flatTopo[k++] | 0;
            pFaceVals.push(nFaces);
            const uniq = new Set<number>();
            for (let fi = 0; fi < nFaces && k < flatTopo.length; fi++) {
              const nv = flatTopo[k++] | 0;
              pFaceVals.push(nv);
              for (let j = 0; j < nv && k < flatTopo.length; j++, k++) {
                const v = flatTopo[k] | 0;
                pFaceVals.push(v);
                uniq.add(v);
              }
            }
            for (const v of uniq) flatConnTmp.push(v);
            offsetsTmp.push(flatConnTmp.length);
            pFaceOffs.push(pFaceVals.length);
          }
          conn = Int32Array.from(flatConnTmp);
          offsets = Int32Array.from(offsetsTmp);
          numCells = offsets.length;
          types = new Int32Array(numCells);
          types.fill(42);
          polyFaces = Int32Array.from(pFaceVals);
          polyFaceOffsets = Int32Array.from(pFaceOffs);
        } else {
          const spec = XDMF_TO_VTK[ttype];
          if (!spec) {
            throw new Error(
              `Unsupported XDMF TopologyType='${topoEl.attrs.TopologyType ?? ''}' in zero-Python reader; select a Python environment (femWorkbench.selectPythonEnvironment) or export VTU/PVD from DOLFINx.`
            );
          }
          const [vt, nn] = spec;
          numCells = Math.floor(flatTopo.length / nn);
          const totalConn = numCells * nn;
          if (flatTopo instanceof Int32Array && flatTopo.length === totalConn) {
            conn = flatTopo;
          } else {
            conn = new Int32Array(totalConn);
            for (let idx = 0; idx < totalConn; idx++) conn[idx] = flatTopo[idx] | 0;
          }
          offsets = new Int32Array(numCells);
          types = new Int32Array(numCells);
          types.fill(vt);
          for (let ci = 0; ci < numCells; ci++) offsets[ci] = (ci + 1) * nn;
        }
        const surf = extractSurfaceAndWireframeFlat(conn, offsets, types, numCells, 10, polyFaces, polyFaceOffsets);
        cachedGeom = { pts, conn, offsets, types, numCells, surf };
      } else if (!cachedGeom) {
        throw new Error('XDMF Grid missing Geometry/Topology');
      }

      const geom = cachedGeom!;
      const numPts = Math.floor(geom.pts.length / 3);
      const fields: ParsedFieldInput[] = [];
      const rawPtTags: RawTagField[] = [];
      const rawCellTags: RawTagField[] = [];

      for (const attr of childElements(grid, 'Attribute')) {
        const name = attr.attrs.Name ?? 'Field';
        const center = (attr.attrs.Center ?? 'Node').toLowerCase();
        const assoc = center === 'cell' ? 'cell' : 'point';
        const di = firstChild(attr, 'DataItem');
        if (!di) continue;
        const loaded = loadDataItem(di, h5Files, false);
        const expectedTuples = assoc === 'cell' ? geom.numCells : numPts;
        const nComp =
          loaded.shape.length >= 2
            ? loaded.shape[1]
            : expectedTuples > 0 && loaded.values.length > expectedTuples && loaded.values.length % expectedTuples === 0
              ? Math.floor(loaded.values.length / expectedTuples)
              : 1;

        if (assoc === 'point') {
          rawPtTags.push({ name, values: loaded.values, numComponents: nComp, isIntegerDtype: loaded.isInt });
        } else {
          rawCellTags.push({ name, values: loaded.values, numComponents: nComp, isIntegerDtype: loaded.isInt });
        }

        let arr: Float32Array =
          loaded.values instanceof Float32Array ? loaded.values : Float32Array.from(loaded.values);
        if (assoc === 'cell' && geom.surf.surfaceToCell.length > 0 && Math.floor(arr.length / nComp) === geom.numCells) {
          const mapped = new Float32Array(geom.surf.surfaceToCell.length * nComp);
          for (let s = 0; s < geom.surf.surfaceToCell.length; s++) {
            const src = geom.surf.surfaceToCell[s];
            for (let c = 0; c < nComp; c++) mapped[s * nComp + c] = arr[src * nComp + c];
          }
          arr = mapped;
        }
        fields.push({
          name,
          association: assoc,
          numComponents: nComp,
          componentNames: Array.from({ length: nComp }, (_, k) => `C${k}`),
          provenance: 'raw',
          sourceName: name,
          data: arr,
        });
      }

      if (stepIdx === 0 && geom.numCells > 0) {
        groupsOut = extractVtkStyleGroupsTs(
          geom.pts,
          geom.conn,
          geom.offsets,
          geom.types,
          geom.numCells,
          geom.surf.surfaceToCell,
          geom.surf.polys,
          geom.surf.lines,
          rawPtTags,
          rawCellTags
        );
      }

      const hasVmis = fields.some((f) => /sieq|mises/i.test(f.name));
      if (!hasVmis) {
        const extraVmis: ParsedFieldInput[] = [];
        for (const f of fields) {
          if (!/stress|sigm/i.test(f.name)) continue;
          if (f.numComponents !== 6 && f.numComponents !== 9 && f.numComponents !== 4) continue;
          const vmis = computeVonMisesFromBuffer(f.data, f.numComponents, f.componentNames, 'auto');
          const dName = `${f.name}_VonMises`;
          extraVmis.push({
            name: dName,
            association: f.association,
            numComponents: 1,
            componentNames: ['VMIS'],
            provenance: 'derived',
            sourceName: f.name,
            data: vmis,
          });
          warnings.push(`Computed derived Von Mises '${dName}' from '${f.name}'.`);
        }
        fields.push(...extraVmis);
      }

      let outPts = geom.pts;
      let outPolys = geom.surf.polys;
      let outLines = geom.surf.lines;
      let uncompacted: number | null = null;
      const compacted = compactSurfaceMesh(
        outPts,
        outPolys,
        outLines,
        fields,
        stepIdx === 0 ? groupsOut : undefined
      );
      if (compacted.uncompactedNumPoints !== null) {
        outPts = compacted.points;
        outPolys = compacted.polys;
        outLines = compacted.lines;
        if (stepIdx === 0 && compacted.groups) groupsOut = compacted.groups;
        uncompacted = compacted.uncompactedNumPoints;
      }

      timesteps.push({
        index: stepIdx,
        timeValue: Number.isFinite(tval) ? tval : stepIdx,
        label: `t = ${Number.isFinite(tval) ? tval : stepIdx}`,
        points: outPts,
        polys: outPolys,
        lines: outLines,
        numVolumeCells: geom.surf.numVolumeCells,
        numSurfaceCells: geom.surf.numSurfaceCells,
        cellTypesSummary: geom.surf.summary,
        fields,
        metadata: uncompacted !== null ? { uncompactedNumPoints: uncompacted } : {},
      });
    };

    for (const g of childElements(domain, 'Grid')) {
      const gtype = g.attrs.GridType ?? 'Uniform';
      if (gtype === 'Collection') {
        for (const sub of childElements(g, 'Grid')) {
          parseSingleGrid(sub, timesteps.length);
        }
      } else {
        parseSingleGrid(g, timesteps.length);
      }
    }

    if (timesteps.length === 0) {
      throw new Error(`No readable <Grid> elements found in '${path.basename(sourcePath)}'`);
    }

    return {
      sourcePath,
      format: 'xdmf',
      solverHint: 'fenicsx',
      groups: groupsOut,
      warnings: [...new Set(warnings)],
      timesteps,
    };
  };

  if (entries.length > 0) {
    const runner = await getMultiHdf5Runner();
    return runner(entries, runWithFiles);
  }
  return runWithFiles(new Map());
}
