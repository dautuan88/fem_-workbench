import * as zlib from 'node:zlib';
import {
  FieldAssociation,
  ParsedDatasetInput,
  ParsedFieldInput,
  ParsedTimestepInput,
} from '../types/fem.js';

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

export type TensorOrdering = 'auto' | 'code_aster' | 'vtk' | 'voigt' | 'full9';

export function computeVonMisesFromBuffer(
  data: Float32Array,
  numComponents: number,
  componentNames: string[] = [],
  ordering: TensorOrdering = 'auto'
): Float32Array {
  let resolved: TensorOrdering = ordering;
  if (resolved === 'auto') {
    if (numComponents === 9) {
      resolved = 'full9';
    } else if (numComponents === 6) {
      const upper = componentNames.map((c) => c.trim().toUpperCase());
      if (upper.length >= 6 && (upper[4].endsWith('XZ') || upper[4].includes('SIXZ'))) {
        resolved = 'code_aster';
      } else if (upper.length >= 6 && (upper[3].endsWith('YZ') || upper[3].includes('SIYZ'))) {
        resolved = 'voigt';
      } else {
        resolved = 'vtk';
      }
    } else {
      throw new Error(`Expected 6 or 9 tensor components, got ${numComponents}`);
    }
  }

  const n = Math.floor(data.length / numComponents);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const b = i * numComponents;
    let sxx = 0;
    let syy = 0;
    let szz = 0;
    let sxy = 0;
    let syz = 0;
    let sxz = 0;

    if (resolved === 'full9') {
      sxx = data[b];
      syy = data[b + 4];
      szz = data[b + 8];
      sxy = 0.5 * (data[b + 1] + data[b + 3]);
      sxz = 0.5 * (data[b + 2] + data[b + 6]);
      syz = 0.5 * (data[b + 5] + data[b + 7]);
    } else if (resolved === 'code_aster') {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
      sxz = data[b + 4];
      syz = data[b + 5];
    } else if (resolved === 'voigt') {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      syz = data[b + 3];
      sxz = data[b + 4];
      sxy = data[b + 5];
    } else {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
      syz = data[b + 4];
      sxz = data[b + 5];
    }

    const vmSq =
      0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) +
      3 * (sxy * sxy + syz * syz + sxz * sxz);
    out[i] = Math.sqrt(Math.max(0, vmSq));
  }
  return out;
}

export interface CellItem {
  type: number;
  nodes: number[];
}

export function extractSurfaceAndWireframe(cells: CellItem[]): {
  polys: Uint32Array;
  lines: Uint32Array;
  surfaceToCell: Uint32Array;
  summary: Record<string, number>;
  numVolumeCells: number;
  numSurfaceCells: number;
} {
  const summary: Record<string, number> = {};
  let numVolume = 0;

  const directFaces: Array<{ face: number[]; cellIdx: number }> = [];
  const faceMap = new Map<string, { face: number[]; cellIdx: number } | null>();
  const edgeKeys = new Set<string>();
  const edges: Array<[number, number]> = [];

  for (let cellIdx = 0; cellIdx < cells.length; cellIdx++) {
    const { type, nodes } = cells[cellIdx];
    const tName = VTK_CELL_NAMES[type] ?? `VTK_TYPE_${type}`;
    summary[tName] = (summary[tName] ?? 0) + 1;

    const baseType = QUADRATIC_TO_LINEAR[type] ?? type;

    if (baseType === 3 && nodes.length >= 2) {
      const a = Math.min(nodes[0], nodes[1]);
      const b = Math.max(nodes[0], nodes[1]);
      const key = `${a}_${b}`;
      if (!edgeKeys.has(key)) {
        edgeKeys.add(key);
        edges.push([a, b]);
      }
      continue;
    }
    if (baseType === 4 && nodes.length >= 2) {
      for (let k = 0; k < nodes.length - 1; k++) {
        const a = Math.min(nodes[k], nodes[k + 1]);
        const b = Math.max(nodes[k], nodes[k + 1]);
        const key = `${a}_${b}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push([a, b]);
        }
      }
      continue;
    }

    if (baseType === 5 || baseType === 7 || baseType === 8 || baseType === 9) {
      let face: number[];
      if (baseType === 8 && nodes.length >= 4) {
        face = [nodes[0], nodes[1], nodes[3], nodes[2]];
      } else if (baseType === 5) {
        face = nodes.slice(0, 3);
      } else if (baseType === 9) {
        face = nodes.slice(0, 4);
      } else {
        face = nodes;
      }
      if (face.length >= 3) {
        directFaces.push({ face, cellIdx });
      }
      continue;
    }

    const template = VOLUME_CELL_FACES[baseType];
    if (template) {
      numVolume++;
      for (const localFace of template) {
        let valid = true;
        const face: number[] = [];
        for (const li of localFace) {
          if (li >= nodes.length) {
            valid = false;
            break;
          }
          face.push(nodes[li]);
        }
        if (!valid) continue;
        const sorted = [...face].sort((a, b) => a - b);
        const key = sorted.join(',');
        if (faceMap.has(key)) {
          faceMap.set(key, null); // shared interior face cancels out
        } else {
          faceMap.set(key, { face, cellIdx });
        }
      }
    }
  }

  const emitted: Array<{ face: number[]; cellIdx: number }> = [...directFaces];
  for (const v of faceMap.values()) {
    if (v !== null) emitted.push(v);
  }

  let polyLen = 0;
  for (const item of emitted) {
    polyLen += 1 + item.face.length;
  }
  const polys = new Uint32Array(polyLen);
  const surfaceToCell = new Uint32Array(emitted.length);
  let p = 0;
  for (let i = 0; i < emitted.length; i++) {
    const { face, cellIdx } = emitted[i];
    polys[p++] = face.length;
    for (const v of face) polys[p++] = v;
    surfaceToCell[i] = cellIdx;
  }

  const lines = new Uint32Array(edges.length * 3);
  let lp = 0;
  for (const [a, b] of edges) {
    lines[lp++] = 2;
    lines[lp++] = a;
    lines[lp++] = b;
  }

  return {
    polys,
    lines,
    surfaceToCell,
    summary,
    numVolumeCells: numVolume,
    numSurfaceCells: emitted.length,
  };
}

interface XmlNode {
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

function parseXmlTree(xml: string): XmlNode {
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

function bytesToTypedNumbers(
  raw: Uint8Array,
  vtkType: string,
  littleEndian: boolean
): number[] | Float32Array {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  switch (vtkType) {
    case 'Float32': {
      const n = Math.floor(raw.byteLength / 4);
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
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt32(i * 4, littleEndian);
      return out;
    }
    case 'UInt32': {
      const n = Math.floor(raw.byteLength / 4);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getUint32(i * 4, littleEndian);
      return out;
    }
    case 'Int64': {
      const n = Math.floor(raw.byteLength / 8);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = Number(view.getBigInt64(i * 8, littleEndian));
      return out;
    }
    case 'UInt64': {
      const n = Math.floor(raw.byteLength / 8);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = Number(view.getBigUint64(i * 8, littleEndian));
      return out;
    }
    case 'Int16': {
      const n = Math.floor(raw.byteLength / 2);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, littleEndian);
      return out;
    }
    case 'UInt16': {
      const n = Math.floor(raw.byteLength / 2);
      const out: number[] = new Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getUint16(i * 2, littleEndian);
      return out;
    }
    case 'Int8': {
      const out: number[] = new Array(raw.byteLength);
      for (let i = 0; i < raw.byteLength; i++) out[i] = view.getInt8(i);
      return out;
    }
    case 'UInt8': {
      const out: number[] = new Array(raw.byteLength);
      for (let i = 0; i < raw.byteLength; i++) out[i] = raw[i];
      return out;
    }
    default:
      throw new Error(`Unsupported VTK DataArray type '${vtkType}'`);
  }
}

function parseXmlDataArray(
  da: XmlNode,
  appended: Uint8Array | null,
  littleEndian: boolean,
  headerType: string,
  compressor: string
): { values: Float32Array | number[]; numComponents: number } {
  const vtkType = da.attrs.type ?? 'Float32';
  const fmt = (da.attrs.format ?? 'ascii').toLowerCase();
  const numComponents = Math.max(1, parseInt(da.attrs.NumberOfComponents ?? '1', 10) || 1);
  const compressed = compressor.includes('ZLib');

  if (fmt === 'ascii') {
    const tokens = da.text.trim();
    if (!tokens) return { values: new Float32Array(0), numComponents };
    const parts = tokens.split(/\s+/);
    if (vtkType === 'Float32' || vtkType === 'Float64') {
      const out = new Float32Array(parts.length);
      for (let i = 0; i < parts.length; i++) out[i] = parseFloat(parts[i]);
      return { values: out, numComponents };
    }
    const out: number[] = new Array(parts.length);
    for (let i = 0; i < parts.length; i++) out[i] = parseInt(parts[i], 10);
    return { values: out, numComponents };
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

function toFloat32Array(values: Float32Array | number[]): Float32Array {
  return values instanceof Float32Array ? values : Float32Array.from(values);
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

function buildCellsFromConnectivity(
  conn: number[] | Float32Array,
  offsets: number[] | Float32Array,
  types: number[] | Float32Array | null,
  pointOffset: number,
  defaultType: number
): CellItem[] {
  const out: CellItem[] = [];
  let start = 0;
  for (let i = 0; i < offsets.length; i++) {
    const end = Number(offsets[i]);
    const nodes: number[] = [];
    for (let k = start; k < end; k++) {
      nodes.push(Number(conn[k]) + pointOffset);
    }
    out.push({
      type: types ? Number(types[i]) : defaultType,
      nodes,
    });
    start = end;
  }
  return out;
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
  const allCells: CellItem[] = [];
  let pointOffset = 0;

  for (const piece of pieces) {
    const ptsNode = findChild(piece, 'Points');
    const ptsDa = ptsNode ? findChild(ptsNode, 'DataArray') : undefined;
    if (!ptsDa) throw new Error('Missing <Points><DataArray>');
    const ptsParsed = parseXmlDataArray(ptsDa, appended, littleEndian, headerType, compressor);
    const pts = toFloat32Array(ptsParsed.values);
    pointChunks.push(pts);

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
      allCells.push(...buildCellsFromConnectivity(conn, offsets, types, pointOffset, 10));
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
        allCells.push(...buildCellsFromConnectivity(conn, offsets, null, pointOffset, ctype));
      }
    }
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

  const { polys, lines, surfaceToCell, summary, numVolumeCells, numSurfaceCells } =
    extractSurfaceAndWireframe(allCells);

  const fields: ParsedFieldInput[] = [];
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
      const rawArr = toFloat32Array(parsed.values);
      const nc = parsed.numComponents;
      let finalArr = rawArr;
      if (surfaceToCell.length > 0 && Math.floor(rawArr.length / nc) === allCells.length) {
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

  maybeAddVonMises(fields, warnings);

  const format = sourcePath.toLowerCase().endsWith('.vtp') ? 'vtp' : 'vtu';
  const ts: ParsedTimestepInput = {
    index: 0,
    timeValue: 0,
    label: 'Step 0',
    points: mergedPoints,
    polys,
    lines,
    numVolumeCells,
    numSurfaceCells,
    cellTypesSummary: summary,
    fields,
  };
  return {
    sourcePath,
    format,
    solverHint: 'vtk',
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

  const warnings: string[] = [];
  maybeAddVonMises(remappedFields, warnings);

  return {
    sourcePath,
    format: 'vtk',
    solverHint: 'vtk',
    warnings,
    timesteps: [
      {
        index: 0,
        timeValue: 0,
        label: 'Step 0',
        points,
        polys,
        lines,
        numVolumeCells,
        numSurfaceCells,
        cellTypesSummary: summary,
        fields: remappedFields,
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
  let totalPolys = 0;
  let totalLines = 0;
  let numVolumeCells = 0;
  let numSurfaceCells = 0;
  const summary: Record<string, number> = {};
  for (const p of parts) {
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

  const commonNames = parts[0].fields
    .map((f) => f.name)
    .filter((name) => parts.every((p) => p.fields.some((f) => f.name === name)));

  const mergedFields: ParsedFieldInput[] = commonNames.map((name) => {
    const refs = parts.map((p) => p.fields.find((f) => f.name === name)!);
    const totalLen = refs.reduce((acc, r) => acc + r.data.length, 0);
    const data = new Float32Array(totalLen);
    let cursor = 0;
    for (const r of refs) {
      data.set(r.data, cursor);
      cursor += r.data.length;
    }
    return { ...refs[0], data };
  });

  return {
    ...parts[0],
    points,
    polys,
    lines,
    numVolumeCells,
    numSurfaceCells,
    cellTypesSummary: summary,
    fields: mergedFields,
  };
}

export function parseVtkFileBuffer(raw: Uint8Array, sourcePath: string): ParsedDatasetInput {
  const lower = sourcePath.toLowerCase();
  if (lower.endsWith('.vtk')) {
    return parseLegacyVtk(raw, sourcePath);
  }
  return parseVtkXml(raw, sourcePath);
}
