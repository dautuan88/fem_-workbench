import type { ParsedFieldInput } from '../types/fem.js';
import { computeVonMisesFromBuffer } from '../webview/caeHelpers.js';

export interface AbaqusDatParsedTables {
  nodalFields: Map<string, { compNames: string[]; values: Map<number, number[]> }>;
  elementFields: Map<string, { compNames: string[]; sums: Map<number, number[]>; counts: Map<number, number> }>;
  tableCount: number;
}

function parseFortranFloat(tok: string): number {
  const cleaned = tok.replace(/[dD](?=[+-]?\d)/g, 'e');
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : NaN;
}

function groupNameFromColumns(cols: string[]): string {
  if (cols.length === 0) return 'DAT_Field';
  const upper = cols.map((c) => c.toUpperCase());
  if (upper.every((c) => /^U[123]$/.test(c))) return 'U';
  if (upper.every((c) => /^UR[123]$/.test(c))) return 'UR';
  if (upper.every((c) => /^RF[123]$/.test(c))) return 'RF';
  if (upper.every((c) => /^CF[123]$/.test(c))) return 'CF';
  if (upper.every((c) => /^NT\d*$/.test(c))) return 'NT';
  if (upper.every((c) => /^S(11|22|33|12|13|23)$/.test(c))) return 'S';
  if (upper.every((c) => /^E(11|22|33|12|13|23)$/.test(c))) return 'E';
  if (upper.every((c) => /^LE(11|22|33|12|13|23)$/.test(c))) return 'LE';
  if (upper.every((c) => /^PE(11|22|33|12|13|23)$/.test(c))) return 'PE';
  if (upper.length === 1) return upper[0];
  return upper[0].replace(/\d+$/, '') || 'DAT_Field';
}

function parseElementHeader(toks: string[]): { headerCols: string[]; skipCols: number } {
  // toks[0] is 'ELEMENT'; count leading metadata columns (PT, SEC PT, LOC, FOOT-, NOTE)
  let idx = 1;
  let numericMetaCols = 0;
  while (idx < toks.length) {
    const u = toks[idx].toUpperCase();
    if (u === 'PT') {
      numericMetaCols++;
      idx++;
    } else if (u === 'SEC' && idx + 1 < toks.length && toks[idx + 1].toUpperCase() === 'PT') {
      numericMetaCols++;
      idx += 2;
    } else if (u === 'LOC' || u === 'FOOT-' || u === 'FOOT' || u === 'NOTE') {
      idx++;
    } else {
      break;
    }
  }
  const headerCols = toks
    .slice(idx)
    .filter((t) => !/^(?:FOOT-?|NOTE|LOC|PT|SEC)$/i.test(t));
  return { headerCols, skipCols: 1 + numericMetaCols };
}

/**
 * Zero-Python Abaqus `.dat` ASCII results table parser (*NODE PRINT / *EL PRINT).
 * On multi-increment files, consistently retains the final increment's nodal and element fields
 * (never averaging element stresses across different time increments).
 */
export function parseAbaqusDatTables(text: string): AbaqusDatParsedTables {
  const nodalFields = new Map<string, { compNames: string[]; values: Map<number, number[]> }>();
  const elementFields = new Map<
    string,
    { compNames: string[]; sums: Map<number, number[]>; counts: Map<number, number> }
  >();
  let tableCount = 0;

  if (!text || text.slice(0, 4096).includes('\0')) {
    return { nodalFields, elementFields, tableCount: 0 };
  }

  const lines = text.split(/\r?\n/);
  const nLines = lines.length;
  let i = 0;
  let currentIncKey = '';
  let lastTableIncKey = '';

  while (i < nLines) {
    const line = lines[i];
    const upper = line.toUpperCase();
    const incMatch = /\bSTEP\s+(\d+)\s+INCREMENT\s+(\d+)\b/.exec(upper) || /\bINCREMENT\s+(\d+)\s+SUMMARY\b/.exec(upper);
    if (incMatch) {
      currentIncKey = incMatch[0];
    }

    const isNodeTable = upper.includes('THE FOLLOWING TABLE IS PRINTED FOR NODES');
    const isElemTable =
      upper.includes('THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT') ||
      upper.includes('THE FOLLOWING TABLE IS PRINTED FOR ELEMENTS');
    i++;
    if (!isNodeTable && !isElemTable) continue;

    // Scan forward up to 12 lines for the column header line starting with NODE or ELEMENT
    let headerCols: string[] = [];
    let skipCols = 1;
    let foundHeader = false;
    const scanLimit = Math.min(nLines, i + 12);
    while (i < scanLimit) {
      const trimmed = lines[i].trim();
      i++;
      if (!trimmed) continue;
      const toks = trimmed.split(/\s+/);
      const first = toks[0].toUpperCase();
      if (isNodeTable && first === 'NODE') {
        headerCols = toks
          .slice(1)
          .filter((t) => !/^(?:FOOT-?|NOTE)$/i.test(t));
        skipCols = 1;
        foundHeader = headerCols.length > 0;
        break;
      }
      if (isElemTable && first === 'ELEMENT') {
        const parsedHdr = parseElementHeader(toks);
        headerCols = parsedHdr.headerCols;
        skipCols = parsedHdr.skipCols;
        foundHeader = headerCols.length > 0;
        break;
      }
    }
    if (!foundHeader) continue;

    // Skip optional secondary header lines (e.g. "NOTE", dashes)
    while (i < nLines) {
      const t = lines[i].trim();
      if (!t || /^NOTE$/i.test(t) || /^-+$/.test(t)) {
        i++;
        continue;
      }
      break;
    }

    const fieldName = groupNameFromColumns(headerCols);
    const nComp = headerCols.length;
    const tableNodal = new Map<number, number[]>();
    const tableElemSums = new Map<number, number[]>();
    const tableElemCounts = new Map<number, number>();
    let parsedRows = 0;

    while (i < nLines) {
      const raw = lines[i].trim();
      if (!raw) {
        i++;
        if (parsedRows > 0) break;
        continue;
      }
      const up = raw.toUpperCase();
      if (
        up.startsWith('MAXIMUM') ||
        up.startsWith('MINIMUM') ||
        up.startsWith('THE FOLLOWING TABLE') ||
        up.startsWith('STEP ') ||
        up.startsWith('INCREMENT ') ||
        up.startsWith('ANALYSIS ')
      ) {
        break;
      }
      i++;

      const toks = raw.split(/\s+/);
      if (!/^\d+$/.test(toks[0])) {
        if (parsedRows > 0) break;
        continue;
      }
      const id = parseInt(toks[0], 10);
      if (id <= 0) continue;

      const vals: number[] = [];
      for (let k = skipCols; k < toks.length && vals.length < nComp; k++) {
        const fv = parseFortranFloat(toks[k]);
        if (Number.isFinite(fv)) vals.push(fv);
      }
      if (vals.length < nComp) continue;
      parsedRows++;

      if (isNodeTable) {
        tableNodal.set(id, vals);
      } else {
        const prev = tableElemSums.get(id) ?? new Array<number>(nComp).fill(0);
        for (let c = 0; c < nComp; c++) prev[c] += vals[c];
        tableElemSums.set(id, prev);
        tableElemCounts.set(id, (tableElemCounts.get(id) ?? 0) + 1);
      }
    }

    if (parsedRows > 0) {
      // If we entered a new increment, clear previous increment's accumulated fields
      if (currentIncKey && currentIncKey !== lastTableIncKey) {
        nodalFields.clear();
        elementFields.clear();
        lastTableIncKey = currentIncKey;
      }
      tableCount++;
      if (isNodeTable) {
        let nf = nodalFields.get(fieldName);
        if (!nf) {
          nf = { compNames: [...headerCols], values: new Map() };
          nodalFields.set(fieldName, nf);
        }
        for (const [nid, vals] of tableNodal.entries()) nf.values.set(nid, vals);
      } else {
        let ef = elementFields.get(fieldName);
        if (!ef) {
          ef = { compNames: [...headerCols], sums: new Map(), counts: new Map() };
          elementFields.set(fieldName, ef);
        }
        // Replace per-element sums/counts for IDs in this table (handles repeated tables for same element in new increment even without STEP header)
        for (const [eid, sums] of tableElemSums.entries()) {
          ef.sums.set(eid, sums);
          ef.counts.set(eid, tableElemCounts.get(eid) ?? 1);
        }
      }
    }
  }

  return { nodalFields, elementFields, tableCount };
}

/**
 * Build ParsedFieldInput[] from Abaqus `.dat` ASCII results for attachment onto an `.inp` mesh
 * prior to surface compaction.
 */
export function buildAbaqusDatFields(
  datText: string,
  datName: string,
  nPts: number,
  nSurf: number,
  nodeLabels: number[],
  elemLabels: number[],
  surfaceToCell: ArrayLike<number>
): { fields: ParsedFieldInput[]; attachedNames: string[] } {
  const parsed = parseAbaqusDatTables(datText);
  if (parsed.tableCount === 0) return { fields: [], attachedNames: [] };

  const nElem = elemLabels.length;
  const nodeIdToIdx = new Map<number, number>();
  for (let k = 0; k < nodeLabels.length && k < nPts; k++) {
    if (!nodeIdToIdx.has(nodeLabels[k])) nodeIdToIdx.set(nodeLabels[k], k);
  }
  const elemIdToIdx = new Map<number, number>();
  for (let k = 0; k < nElem; k++) {
    if (!elemIdToIdx.has(elemLabels[k])) elemIdToIdx.set(elemLabels[k], k);
  }

  const outFields: ParsedFieldInput[] = [];
  const attachedNames: string[] = [];

  for (const [fname, nf] of parsed.nodalFields.entries()) {
    const nComp = nf.compNames.length;
    const arr = new Float32Array(nPts * nComp);
    let matched = 0;
    for (const [nid, vals] of nf.values.entries()) {
      const pi = nodeIdToIdx.get(nid);
      if (pi === undefined) continue;
      matched++;
      for (let c = 0; c < nComp; c++) arr[pi * nComp + c] = vals[c];
    }
    if (matched === 0) continue;
    outFields.push({
      name: fname,
      association: 'point',
      numComponents: nComp,
      componentNames: nf.compNames,
      provenance: 'raw',
      sourceName: `${datName}:${fname}`,
      data: arr,
    });
    attachedNames.push(fname);
  }

  for (const [fname, ef] of parsed.elementFields.entries()) {
    const nComp = ef.compNames.length;
    const volArr = new Float32Array(nElem * nComp);
    let matched = 0;
    for (const [eid, sums] of ef.sums.entries()) {
      const ci = elemIdToIdx.get(eid);
      const cnt = ef.counts.get(eid) ?? 1;
      if (ci === undefined || cnt <= 0) continue;
      matched++;
      for (let c = 0; c < nComp; c++) volArr[ci * nComp + c] = sums[c] / cnt;
    }
    if (matched === 0) continue;

    const surfArr = new Float32Array(nSurf * nComp);
    for (let s = 0; s < nSurf; s++) {
      const ci = s < surfaceToCell.length ? surfaceToCell[s] : s;
      if (ci >= 0 && ci < nElem) {
        for (let c = 0; c < nComp; c++) surfArr[s * nComp + c] = volArr[ci * nComp + c];
      }
    }
    outFields.push({
      name: fname,
      association: 'cell',
      numComponents: nComp,
      componentNames: ef.compNames,
      provenance: 'cell_averaged_from_elga',
      sourceName: `${datName}:${fname}`,
      data: surfArr,
    });
    attachedNames.push(fname);

    if (/^(?:s|stress)$/i.test(fname) && (nComp === 4 || nComp === 6)) {
      const vm = computeVonMisesFromBuffer(surfArr, nComp, ef.compNames, 'auto');
      outFields.push({
        name: `${fname}_VonMises`,
        association: 'cell',
        numComponents: 1,
        componentNames: ['VonMises'],
        provenance: 'derived',
        sourceName: `${datName}:${fname}`,
        data: vm,
      });
      attachedNames.push(`${fname}_VonMises`);
    }
  }

  return { fields: outFields, attachedNames };
}
