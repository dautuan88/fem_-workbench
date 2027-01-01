import {
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';
import {
  normalizeCollapsedAbaqusCell,
  resolveAbaqusElementType,
} from './inpCdbParser.js';
import {
  compactSurfaceMesh,
  computeVonMisesFromBuffer,
  extractSurfaceAndWireframeFlat,
  mapSurfaceCellIds,
  remapUint32ByUsedSrc,
  toUint32IdArray,
} from './vtkParser.js';

// CalculiX .frd element type code -> [vtkType, numNodes]
const FRD_TO_VTK: Record<number, [number, number]> = {
  1: [12, 8],  // C3D8 / HE8
  2: [13, 6],  // C3D6 / PE6
  3: [10, 4],  // C3D4 / TE4
  4: [25, 20], // C3D20 / HE20
  5: [26, 15], // C3D15 / PE15
  6: [24, 10], // C3D10 / TE10
  7: [5, 3],   // S3 / TR3
  8: [22, 6],  // S6 / TR6
  9: [9, 4],   // S4 / QU4
  10: [23, 8], // S8 / QU8
  11: [3, 2],  // B31 / SE2
  12: [21, 3], // B32 / SE3
};

/**
 * Pure-TS Zero-Python CalculiX `.frd` ASCII results reader (multi-step, nodal fields + auto Von Mises).
 */
export function parseCalculixFrdText(text: string, sourcePath: string): ParsedDatasetInput {
  if (text.slice(0, 4096).includes('\0')) {
    throw new Error(
      `CalculiX .frd file '${sourcePath}' appears to be binary (NUL bytes detected). Export ASCII .frd results for Zero-Python viewing.`
    );
  }
  const lines = text.split(/\r?\n/);
  const nLines = lines.length;
  const warnings: string[] = [];

  const nodes = new Map<number, [number, number, number]>();
  const elements: Array<{ eid: number; vtype: number; nids: number[] }> = [];

  interface FrdStepBlock {
    timeValue: number;
    label: string;
    fields: Map<string, { compNames: string[]; values: Map<number, number[]> }>;
  }
  const steps: FrdStepBlock[] = [];
  const stepKeyToIdx = new Map<string, number>();

  let i = 0;
  while (i < nLines) {
    const raw = lines[i];
    const trimmed = raw.trim();
    i++;
    if (!trimmed) continue;

    // 2C: Nodal coordinates block
    if (/^\s*2C/i.test(raw)) {
      while (i < nLines) {
        const dl = lines[i];
        i++;
        if (dl.trim().startsWith('-3')) break;
        if (!dl.startsWith(' -1')) continue;
        // CalculiX fixed format: ' -1' (3) + nid (10) + x (12) + y (12) + z (12), or whitespace fallback
        let nid = NaN;
        let x = NaN;
        let y = NaN;
        let z = 0;
        if (dl.length >= 37) {
          nid = parseInt(dl.slice(3, 13).trim(), 10);
          x = parseFloat(dl.slice(13, 25).trim());
          y = parseFloat(dl.slice(25, 37).trim());
          z = dl.length >= 49 ? parseFloat(dl.slice(37, 49).trim()) : 0;
        }
        if (!Number.isFinite(nid) || !Number.isFinite(x) || !Number.isFinite(y)) {
          const toks = dl.trim().split(/\s+/);
          if (toks.length >= 4) {
            nid = parseInt(toks[1], 10);
            x = parseFloat(toks[2]);
            y = parseFloat(toks[3]);
            z = toks.length >= 5 ? parseFloat(toks[4]) : 0;
          }
        }
        if (Number.isFinite(nid) && Number.isFinite(x) && Number.isFinite(y)) {
          nodes.set(nid, [x, y, Number.isFinite(z) ? z : 0]);
        }
      }
      continue;
    }

    // 3C: Element connectivity block
    if (/^\s*3C/i.test(raw)) {
      while (i < nLines) {
        const dl = lines[i];
        i++;
        if (dl.trim().startsWith('-3')) break;
        if (!dl.startsWith(' -1')) continue;
        const hdrToks = dl.trim().split(/\s+/);
        if (hdrToks.length < 3) continue;
        const eid = parseInt(hdrToks[1], 10);
        const ccxType = parseInt(hdrToks[2], 10);
        const spec = FRD_TO_VTK[ccxType];
        const rawNids: number[] = [];
        while (i < nLines && lines[i].startsWith(' -2')) {
          const nLine = lines[i];
          i++;
          // Node IDs are 10-char columns starting at col 3 (or whitespace-separated)
          const body = nLine.slice(3).trim();
          for (const tok of body.split(/\s+/)) {
            const v = parseInt(tok, 10);
            if (Number.isFinite(v)) rawNids.push(v);
          }
        }
        if (!spec) {
          warnings.push(`Unsupported CalculiX .frd element type ${ccxType}; skipped.`);
          continue;
        }
        const [vtype, expN] = spec;
        if (rawNids.length >= expN) {
          const [normType, normNids] = normalizeCollapsedAbaqusCell(vtype, rawNids.slice(0, expN));
          elements.push({ eid, vtype: normType, nids: normNids });
        }
      }
      continue;
    }

    // 100C: Nodal result block
    if (/^\s*100C/i.test(raw)) {
      const fmtCode = raw.length >= 75 ? raw.slice(70, 76).trim() : '';
      if (fmtCode === '2' || fmtCode === '3') {
        throw new Error(
          `CalculiX .frd file '${sourcePath}' uses binary result format (code ${fmtCode}). Only ASCII .frd format (code 1) is supported.`
        );
      }
      // Parse step time from fixed Fortran columns 12..24 first, falling back to whitespace tokenization
      let tVal = steps.length;
      let parsedTime = NaN;
      if (raw.length >= 24) {
        const fixedSeg = raw.slice(12, 24).trim();
        if (fixedSeg) {
          parsedTime = parseFloat(fixedSeg);
        }
      }
      if (!Number.isFinite(parsedTime)) {
        const tToks = raw.trim().split(/\s+/);
        if (tToks.length >= 3) {
          parsedTime = parseFloat(tToks[2]);
        }
      }
      if (Number.isFinite(parsedTime)) tVal = parsedTime;
      const stepKey = tVal.toExponential(6);
      let stepIdx = stepKeyToIdx.get(stepKey);
      if (stepIdx === undefined) {
        stepIdx = steps.length;
        stepKeyToIdx.set(stepKey, stepIdx);
        steps.push({ timeValue: tVal, label: `t = ${tVal}`, fields: new Map() });
      }

      let fieldName = 'Field';
      const compNames: string[] = [];
      const valMap = new Map<number, number[]>();

      while (i < nLines) {
        const dl = lines[i];
        i++;
        if (dl.trim().startsWith('-3')) break;
        if (dl.startsWith(' -4')) {
          const toks = dl.trim().split(/\s+/);
          if (toks.length >= 2) fieldName = toks[1];
        } else if (dl.startsWith(' -5')) {
          const toks = dl.trim().split(/\s+/);
          if (toks.length >= 2) {
            const cname = toks[1];
            // Skip CalculiX synthetic 'ALL' magnitude component (menu=0/calc=1) when actual components exist
            if (cname.toUpperCase() !== 'ALL') {
              compNames.push(cname);
            }
          }
        } else if (dl.startsWith(' -1')) {
          let nid = NaN;
          const vals: number[] = [];
          if (dl.length >= 14) {
            nid = parseInt(dl.slice(3, 13).trim(), 10);
            for (let col = 13; col < dl.length; col += 12) {
              const seg = dl.slice(col, col + 12).trim();
              if (!seg) break;
              const fv = parseFloat(seg);
              if (Number.isFinite(fv)) vals.push(fv);
            }
          }
          if (!Number.isFinite(nid) || vals.length === 0) {
            const toks = dl.trim().split(/\s+/);
            if (toks.length >= 3) {
              nid = parseInt(toks[1], 10);
              vals.length = 0;
              for (let k = 2; k < toks.length; k++) {
                const fv = parseFloat(toks[k]);
                if (Number.isFinite(fv)) vals.push(fv);
              }
            }
          }
          if (Number.isFinite(nid) && vals.length > 0) {
            valMap.set(nid, vals);
          }
        }
      }

      if (valMap.size > 0) {
        const nComp = compNames.length > 0 ? compNames.length : valMap.values().next().value!.length;
        const finalNames =
          compNames.length === nComp
            ? compNames
            : Array.from({ length: nComp }, (_, k) => `C${k}`);
        steps[stepIdx].fields.set(fieldName, { compNames: finalNames, values: valMap });
      }
    }
  }

  if (nodes.size === 0) {
    throw new Error(
      `No valid CalculiX .frd nodal blocks (2C) found in '${sourcePath}'. Verify the file is a non-empty ASCII .frd results deck.`
    );
  }

  return buildFemDatasetFromParsedResults(sourcePath, 'frd', 'abaqus', nodes, elements, steps, warnings);
}

interface FilToken {
  kind: 'I' | 'D' | 'A';
  intVal?: number;
  numVal?: number;
  strVal?: string;
}

function* iterateAbaqusFilRecords(text: string): Generator<FilToken[]> {
  // Stream one record at a time without materializing all tokens in memory (O(single_record) RAM).
  const len = text.length;
  let pos = 0;

  const readChars = (count: number): string => {
    let out = '';
    while (pos < len && out.length < count) {
      const ch = text[pos++];
      if (ch === '\r' || ch === '\n') continue;
      out += ch;
    }
    return out;
  };

  const peekNonNewline = (): string => {
    while (pos < len && (text[pos] === '\r' || text[pos] === '\n')) pos++;
    return pos < len ? text[pos] : '';
  };

  while (pos < len) {
    const star = text.indexOf('*', pos);
    if (star === -1) break;
    pos = star + 1;
    const rec: FilToken[] = [];
    while (pos < len) {
      const ch = peekNonNewline();
      if (!ch || ch === '*') break;
      pos++;
      if (ch === 'I') {
        const wRaw = readChars(2).trim();
        const width = parseInt(wRaw, 10);
        if (!Number.isFinite(width) || width <= 0 || width > 32) break;
        const rawInt = readChars(width).trim();
        const iv = parseInt(rawInt, 10);
        rec.push({ kind: 'I', intVal: Number.isFinite(iv) ? iv : 0, numVal: Number.isFinite(iv) ? iv : 0 });
      } else if (ch === 'D') {
        const rawD = readChars(22).trim();
        const dv = Number(rawD.replace(/[dD](?=[+-]?\d)/g, 'e'));
        rec.push({ kind: 'D', numVal: Number.isFinite(dv) ? dv : 0 });
      } else if (ch === 'A') {
        const rawA = readChars(8);
        rec.push({ kind: 'A', strVal: rawA.trim() });
      }
    }
    if (rec.length >= 2) yield rec;
  }
}

/**
 * Pure-TS Zero-Python Abaqus ASCII `.fil` results reader (*FILE FORMAT, ASCII).
 */
export function parseAbaqusFilText(text: string, sourcePath: string): ParsedDatasetInput {
  const head = text.slice(0, 4096);
  if (head.includes('\0') || !/\*I/.test(head.replace(/\r?\n/g, ''))) {
    throw new Error(
      `No ASCII Abaqus .fil records found in '${sourcePath}'. Binary .fil files must be generated with '*FILE FORMAT, ASCII' in Abaqus.`
    );
  }
  const warnings: string[] = [];

  const nodes = new Map<number, [number, number, number]>();
  const elements: Array<{ eid: number; vtype: number; nids: number[] }> = [];

  interface FilStep {
    timeValue: number;
    label: string;
    fields: Map<string, { compNames: string[]; values: Map<number, number[]> }>;
    cellFields: Map<string, { compNames: string[]; sums: Map<number, number[]>; counts: Map<number, number> }>;
  }
  const steps: FilStep[] = [];
  const ensureStep = (tVal = 0): FilStep => {
    if (steps.length === 0) {
      steps.push({ timeValue: tVal, label: `t = ${tVal}`, fields: new Map(), cellFields: new Map() });
    }
    return steps[steps.length - 1];
  };

  let activeElemId = -1;
  let recordCount = 0;
  for (const rec of iterateAbaqusFilRecords(text)) {
    recordCount++;
    const key = rec[1]?.intVal ?? 0;

    if (key === 1901 && rec.length >= 5) {
      // Node definition: [len, 1901, nid, x, y, (z)]
      const nid = rec[2].intVal ?? 0;
      const x = rec[3].numVal ?? 0;
      const y = rec[4].numVal ?? 0;
      const z = rec.length >= 6 ? (rec[5].numVal ?? 0) : 0;
      if (nid > 0) nodes.set(nid, [x, y, z]);
    } else if (key === 1900 && rec.length >= 5) {
      // Element definition: [len, 1900, eid, etype(A8), n1, n2, ...]
      const eid = rec[2].intVal ?? 0;
      const etype = (rec[3].strVal ?? '').trim().toUpperCase();
      const rawNids: number[] = [];
      for (let k = 4; k < rec.length; k++) {
        if (rec[k].kind === 'I' && (rec[k].intVal ?? 0) > 0) rawNids.push(rec[k].intVal!);
      }
      const resolved = resolveAbaqusElementType(etype);
      if (resolved && rawNids.length >= resolved[1]) {
        const [normType, normNids] = normalizeCollapsedAbaqusCell(resolved[0], rawNids.slice(0, resolved[1]));
        elements.push({ eid, vtype: normType, nids: normNids });
      } else if (!resolved && etype) {
        warnings.push(`Unsupported Abaqus .fil element TYPE=${etype}; skipped.`);
      }
    } else if (key === 2000 && rec.length >= 4) {
      // Increment start: [len, 2000, totalTime, stepTime, ...]
      activeElemId = -1;
      const totalTime = rec[2].numVal ?? steps.length;
      steps.push({
        timeValue: totalTime,
        label: `t = ${totalTime}`,
        fields: new Map(),
        cellFields: new Map(),
      });
    } else if (key === 1 && rec.length >= 3) {
      // Element header record: [len, 1, eid, ...]
      activeElemId = rec[2].intVal ?? -1;
    } else if ((key === 101 || key === 104 || key === 201) && rec.length >= 4) {
      // Nodal output: 101=U, 104=RF, 201=NT
      const st = ensureStep(0);
      const fname = key === 101 ? 'U' : key === 104 ? 'RF' : 'NT';
      const nid = rec[2].intVal ?? 0;
      const vals: number[] = [];
      for (let k = 3; k < rec.length; k++) vals.push(rec[k].numVal ?? 0);
      if (nid > 0 && vals.length > 0) {
        let f = st.fields.get(fname);
        if (!f) {
          const cnames =
            fname === 'NT'
              ? ['NT11']
              : vals.length >= 3
                ? [`${fname}1`, `${fname}2`, `${fname}3`]
                : Array.from({ length: vals.length }, (_, idx) => `${fname}${idx + 1}`);
          f = { compNames: cnames, values: new Map() };
          st.fields.set(fname, f);
        }
        f.values.set(nid, vals.slice(0, f.compNames.length));
      }
    } else if ((key === 11 || key === 21 || key === 22) && rec.length >= 3 && activeElemId > 0) {
      // Element stress (11=S), total strain (21=E), plastic strain (22=PE)
      const st = ensureStep(0);
      const fname = key === 11 ? 'S' : key === 21 ? 'E' : 'PE';
      const vals: number[] = [];
      for (let k = 2; k < rec.length; k++) vals.push(rec[k].numVal ?? 0);
      if (vals.length > 0) {
        let cf = st.cellFields.get(fname);
        if (!cf) {
          const cnames =
            vals.length === 6
              ? [`${fname}11`, `${fname}22`, `${fname}33`, `${fname}12`, `${fname}13`, `${fname}23`]
              : vals.length === 4
                ? [`${fname}11`, `${fname}22`, `${fname}33`, `${fname}12`]
                : Array.from({ length: vals.length }, (_, idx) => `${fname}${idx + 1}`);
          cf = { compNames: cnames, sums: new Map(), counts: new Map() };
          st.cellFields.set(fname, cf);
        }
        const nComp = cf.compNames.length;
        const prev = cf.sums.get(activeElemId) ?? new Array<number>(nComp).fill(0);
        for (let c = 0; c < nComp && c < vals.length; c++) prev[c] += vals[c];
        cf.sums.set(activeElemId, prev);
        cf.counts.set(activeElemId, (cf.counts.get(activeElemId) ?? 0) + 1);
      }
    }
  }

  if (recordCount === 0 || nodes.size === 0) {
    throw new Error(
      `No valid ASCII Abaqus .fil nodes/records found in '${sourcePath}'. Binary .fil files must be generated with '*FILE FORMAT, ASCII' in Abaqus.`
    );
  }

  return buildFemDatasetFromParsedResults(sourcePath, 'fil', 'abaqus', nodes, elements, steps, warnings);
}

function buildFemDatasetFromParsedResults(
  sourcePath: string,
  format: 'frd' | 'fil',
  solverHint: 'abaqus',
  nodes: Map<number, [number, number, number]>,
  elements: Array<{ eid: number; vtype: number; nids: number[] }>,
  steps: Array<{
    timeValue: number;
    label: string;
    fields: Map<string, { compNames: string[]; values: Map<number, number[]> }>;
    cellFields?: Map<string, { compNames: string[]; sums: Map<number, number[]>; counts: Map<number, number> }>;
  }>,
  warnings: string[]
): ParsedDatasetInput {
  const sortedNids = [...nodes.keys()].sort((a, b) => a - b);
  const nidToIdx = new Map<number, number>();
  const basePts = new Float32Array(sortedNids.length * 3);
  for (let idx = 0; idx < sortedNids.length; idx++) {
    const nid = sortedNids[idx];
    nidToIdx.set(nid, idx);
    const [x, y, z] = nodes.get(nid)!;
    basePts[idx * 3] = x;
    basePts[idx * 3 + 1] = y;
    basePts[idx * 3 + 2] = z;
  }

  const validElems = elements.filter((e) => e.nids.every((n) => nidToIdx.has(n)));
  const eidToCellIdx = new Map<number, number>();
  let totalConn = 0;
  for (const e of validElems) totalConn += e.nids.length;
  const flatConn = new Int32Array(totalConn);
  const flatOffsets = new Int32Array(validElems.length);
  const flatTypes = new Int32Array(validElems.length);
  let cur = 0;
  for (let ci = 0; ci < validElems.length; ci++) {
    const e = validElems[ci];
    eidToCellIdx.set(e.eid, ci);
    for (const nid of e.nids) flatConn[cur++] = nidToIdx.get(nid)!;
    flatOffsets[ci] = cur;
    flatTypes[ci] = e.vtype;
  }

  const surf = extractSurfaceAndWireframeFlat(flatConn, flatOffsets, flatTypes, validElems.length);
  const baseOriginalNodeIds = toUint32IdArray(sortedNids);
  const originalCellIds = mapSurfaceCellIds(surf.numSurfaceCells, surf.surfaceToCell, (cid) => validElems[cid]?.eid ?? cid + 1);
  const effectiveSteps =
    steps.length > 0 ? steps : [{ timeValue: 0, label: 't = 0', fields: new Map(), cellFields: new Map() }];

  const timesteps: ParsedTimestepInput[] = [];
  for (let sIdx = 0; sIdx < effectiveSteps.length; sIdx++) {
    const st = effectiveSteps[sIdx];
    const fields: ParsedFieldInput[] = [];

    for (const [fname, fspec] of st.fields.entries()) {
      const nComp = fspec.compNames.length;
      const arr = new Float32Array(sortedNids.length * nComp);
      for (const [nid, vals] of fspec.values.entries()) {
        const ptIdx = nidToIdx.get(nid);
        if (ptIdx === undefined) continue;
        for (let c = 0; c < nComp && c < vals.length; c++) {
          arr[ptIdx * nComp + c] = vals[c];
        }
      }
      fields.push({
        name: fname,
        association: 'point',
        numComponents: nComp,
        componentNames: fspec.compNames,
        provenance: 'raw',
        sourceName: fname,
        data: arr,
      });
    }

    if (st.cellFields) {
      for (const [fname, cf] of st.cellFields.entries()) {
        const nComp = cf.compNames.length;
        const cellArr = new Float32Array(validElems.length * nComp);
        for (const [eid, sumArr] of cf.sums.entries()) {
          const ci = eidToCellIdx.get(eid);
          const cnt = cf.counts.get(eid) ?? 1;
          if (ci === undefined || cnt <= 0) continue;
          for (let c = 0; c < nComp; c++) {
            cellArr[ci * nComp + c] = sumArr[c] / cnt;
          }
        }
        let outArr = cellArr;
        if (surf.surfaceToCell.length > 0 && validElems.length > 0) {
          const mapped = new Float32Array(surf.surfaceToCell.length * nComp);
          for (let si = 0; si < surf.surfaceToCell.length; si++) {
            const src = surf.surfaceToCell[si];
            for (let c = 0; c < nComp; c++) mapped[si * nComp + c] = cellArr[src * nComp + c];
          }
          outArr = mapped;
        }
        fields.push({
          name: fname,
          association: 'cell',
          numComponents: nComp,
          componentNames: cf.compNames,
          provenance: 'raw',
          sourceName: fname,
          data: outArr,
        });
      }
    }

    // Auto-derive Von Mises for 4/6-component stress tensors
    const hasVmis = fields.some((f) => /mises/i.test(f.name));
    if (!hasVmis) {
      for (const f of [...fields]) {
        if (!/^(?:s|stress|sigm)/i.test(f.name)) continue;
        if (f.numComponents !== 6 && f.numComponents !== 4) continue;
        const vm = computeVonMisesFromBuffer(f.data, f.numComponents, f.componentNames, 'auto');
        fields.push({
          name: `${f.name}_VonMises`,
          association: f.association,
          numComponents: 1,
          componentNames: ['VonMises'],
          provenance: 'derived',
          sourceName: f.name,
          data: vm,
        });
      }
    }

    let ptsOut: Float32Array = basePts;
    let polysOut = surf.polys;
    let linesOut = surf.lines;
    let uncompacted: number | null = null;
    let originalNodeIds = baseOriginalNodeIds;
    const compacted = compactSurfaceMesh(ptsOut, polysOut, linesOut, fields);
    if (compacted.uncompactedNumPoints !== null) {
      ptsOut = compacted.points;
      polysOut = compacted.polys;
      linesOut = compacted.lines;
      uncompacted = compacted.uncompactedNumPoints;
      originalNodeIds = remapUint32ByUsedSrc(baseOriginalNodeIds, compacted.usedSrc);
    }

    timesteps.push({
      index: sIdx,
      timeValue: st.timeValue,
      label: st.label,
      points: ptsOut,
      polys: polysOut,
      lines: linesOut,
      originalNodeIds,
      originalCellIds,
      numVolumeCells: surf.numVolumeCells,
      numSurfaceCells: surf.numSurfaceCells,
      cellTypesSummary: surf.summary,
      fields,
      metadata: uncompacted !== null ? { uncompactedNumPoints: uncompacted } : {},
    });
  }

  return {
    sourcePath,
    format,
    solverHint,
    groups: [],
    warnings: [...new Set(warnings)],
    timesteps,
  };
}
