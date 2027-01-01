import {
  FwbBufferRef,
  FwbFieldMeta,
  FwbHeader,
  FwbTimestepMeta,
  ParsedDatasetInput,
} from '../types/fem.js';

const MAGIC = 'FWB1';
const MAGIC_ZLIB = 'FWBZ';

export function computeFieldStats(
  data: Float32Array,
  numComponents: number
): { min: number; max: number; magnitudeMin: number; magnitudeMax: number } {
  if (data.length === 0) {
    return { min: 0, max: 0, magnitudeMin: 0, magnitudeMax: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min)) {
    return { min: 0, max: 0, magnitudeMin: 0, magnitudeMax: 0 };
  }
  if (numComponents <= 1) {
    return { min, max, magnitudeMin: min, magnitudeMax: max };
  }

  let magMin = Infinity;
  let magMax = -Infinity;
  const tuples = Math.floor(data.length / numComponents);
  for (let t = 0; t < tuples; t++) {
    let sumSq = 0;
    const base = t * numComponents;
    let valid = true;
    for (let c = 0; c < numComponents; c++) {
      const v = data[base + c];
      if (!Number.isFinite(v)) {
        valid = false;
        break;
      }
      sumSq += v * v;
    }
    if (valid) {
      const mag = Math.sqrt(sumSq);
      if (mag < magMin) magMin = mag;
      if (mag > magMax) magMax = mag;
    }
  }
  if (!Number.isFinite(magMin)) {
    magMin = 0;
    magMax = 0;
  }
  return { min, max, magnitudeMin: magMin, magnitudeMax: magMax };
}

export function computeBounds(points: Float32Array): [number, number, number, number, number, number] {
  if (points.length < 3) {
    return [0, 0, 0, 0, 0, 0];
  }
  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  let zmin = Infinity;
  let zmax = -Infinity;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i];
    const y = points[i + 1];
    const z = points[i + 2];
    if (x < xmin) xmin = x;
    if (x > xmax) xmax = x;
    if (y < ymin) ymin = y;
    if (y > ymax) ymax = y;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  }
  return [xmin, xmax, ymin, ymax, zmin, zmax];
}

export function encodeFwb1(dataset: ParsedDatasetInput): Uint8Array {
  const binaryChunks: Uint8Array[] = [];
  let offset = 0;
  const isHostLittleEndian = new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

  const appendTyped = (
    arr: Float32Array | Uint32Array,
    dtype: 'float32' | 'uint32'
  ): FwbBufferRef => {
    let viewBytes: Uint8Array;
    if (isHostLittleEndian) {
      viewBytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    } else {
      viewBytes = new Uint8Array(arr.length * 4);
      const dv = new DataView(viewBytes.buffer);
      if (dtype === 'float32') {
        for (let i = 0; i < arr.length; i++) dv.setFloat32(i * 4, arr[i], true);
      } else {
        for (let i = 0; i < arr.length; i++) dv.setUint32(i * 4, arr[i] >>> 0, true);
      }
    }
    const ref: FwbBufferRef = {
      byteOffset: offset,
      byteLength: viewBytes.byteLength,
      dtype,
    };
    if (viewBytes.byteLength > 0) {
      binaryChunks.push(viewBytes);
      offset += viewBytes.byteLength;
    }
    return ref;
  };

  const timestepsMeta: FwbTimestepMeta[] = dataset.timesteps.map((ts) => {
    const numPoints = Math.floor(ts.points.length / 3);
    const pointsBuffer = appendTyped(ts.points, 'float32');
    const polysBuffer = appendTyped(ts.polys, 'uint32');
    const linesBuffer = appendTyped(ts.lines, 'uint32');
    const originalNodeIdsBuffer =
      ts.originalNodeIds && ts.originalNodeIds.length === numPoints && numPoints > 0
        ? appendTyped(ts.originalNodeIds, 'uint32')
        : undefined;
    const originalCellIdsBuffer =
      ts.originalCellIds && ts.originalCellIds.length === ts.numSurfaceCells && ts.numSurfaceCells > 0
        ? appendTyped(ts.originalCellIds, 'uint32')
        : undefined;

    const fieldsMeta: FwbFieldMeta[] = ts.fields.map((f) => {
      const buffer = appendTyped(f.data, 'float32');
      const stats = computeFieldStats(f.data, f.numComponents);
      const numTuples =
        f.numComponents > 0 ? Math.floor(f.data.length / f.numComponents) : f.data.length;
      return {
        name: f.name,
        association: f.association,
        numComponents: f.numComponents,
        componentNames: f.componentNames,
        unit: f.unit ?? '',
        provenance: f.provenance,
        sourceName: f.sourceName ?? f.name,
        numTuples,
        min: stats.min,
        max: stats.max,
        magnitudeMin: stats.magnitudeMin,
        magnitudeMax: stats.magnitudeMax,
        metadata: f.metadata ?? {},
        buffer,
      };
    });

    let encodedMeta: Record<string, unknown> = ts.metadata ? { ...ts.metadata } : {};
    const rawClouds = encodedMeta.elgaClouds as
      | Record<
          string,
          {
            label?: string;
            nga?: number;
            numPoints?: number;
            points?: Float32Array | number[];
            values?: Float32Array | number[];
            pointsBuffer?: FwbBufferRef;
            valuesBuffer?: FwbBufferRef;
          }
        >
      | undefined;
    if (rawClouds && typeof rawClouds === 'object') {
      const binClouds: Record<string, Record<string, unknown>> = {};
      for (const [k, cloud] of Object.entries(rawClouds)) {
        if (!cloud || typeof cloud !== 'object') continue;
        const ptsArr =
          cloud.points instanceof Float32Array
            ? cloud.points
            : Array.isArray(cloud.points)
              ? Float32Array.from(cloud.points)
              : null;
        const valsArr =
          cloud.values instanceof Float32Array
            ? cloud.values
            : Array.isArray(cloud.values)
              ? Float32Array.from(cloud.values)
              : null;
        if (ptsArr && valsArr) {
          binClouds[k] = {
            label: cloud.label ?? k,
            nga: cloud.nga ?? 1,
            numPoints: cloud.numPoints ?? Math.floor(ptsArr.length / 3),
            pointsBuffer: appendTyped(ptsArr, 'float32'),
            valuesBuffer: appendTyped(valsArr, 'float32'),
          };
        } else {
          binClouds[k] = cloud as Record<string, unknown>;
        }
      }
      encodedMeta = { ...encodedMeta, elgaClouds: binClouds };
    }

    return {
      index: ts.index,
      timeValue: ts.timeValue,
      label: ts.label,
      numPoints: Math.floor(ts.points.length / 3),
      numSurfaceCells: ts.numSurfaceCells,
      numVolumeCells: ts.numVolumeCells,
      cellTypesSummary: ts.cellTypesSummary,
      bounds: computeBounds(ts.points),
      pointsBuffer,
      polysBuffer,
      linesBuffer,
      ...(originalNodeIdsBuffer ? { originalNodeIdsBuffer } : {}),
      ...(originalCellIdsBuffer ? { originalCellIdsBuffer } : {}),
      fields: fieldsMeta,
      metadata: encodedMeta,
    };
  });

  const header: FwbHeader = {
    version: 1,
    sourcePath: dataset.sourcePath,
    format: dataset.format,
    solverHint: dataset.solverHint,
    coordinateSystem: dataset.coordinateSystem ?? 'cartesian',
    groups: dataset.groups ?? [],
    warnings: dataset.warnings ?? [],
    metadata: dataset.metadata ?? {},
    timesteps: timestepsMeta,
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(header));
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const headerLen = jsonBytes.byteLength + pad;
  const totalLen = 8 + headerLen + offset;

  const out = new Uint8Array(totalLen);
  out[0] = MAGIC.charCodeAt(0);
  out[1] = MAGIC.charCodeAt(1);
  out[2] = MAGIC.charCodeAt(2);
  out[3] = MAGIC.charCodeAt(3);
  new DataView(out.buffer).setUint32(4, headerLen, true);
  out.set(jsonBytes, 8);
  for (let i = 0; i < pad; i++) {
    out[8 + jsonBytes.byteLength + i] = 0x20;
  }

  let cursor = 8 + headerLen;
  for (const chunk of binaryChunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

export interface DecodedFwbPayload {
  header: FwbHeader;
  binaryBaseOffset: number;
  buffer: ArrayBuffer;
  sliceFloat32(ref: FwbBufferRef): Float32Array;
  sliceUint32(ref: FwbBufferRef): Uint32Array;
}

export function decodeFwb1(bytes: Uint8Array): DecodedFwbPayload {
  if (bytes.byteLength < 8) {
    throw new Error('FWB1 payload too short');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== MAGIC) {
    throw new Error(`Invalid FWB magic '${magic}', expected '${MAGIC}'`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(4, true);
  const binaryBase = 8 + headerLen;
  if (binaryBase > bytes.byteLength) {
    throw new Error('Corrupt FWB1 header length');
  }

  const headerJson = new TextDecoder().decode(bytes.subarray(8, binaryBase));
  const header = JSON.parse(headerJson) as FwbHeader;

  // Ensure an aligned ArrayBuffer backing if bytes came from a non-4-byte-aligned subarray
  let alignedBuf: ArrayBuffer;
  let baseOffset: number;
  if (bytes.byteOffset % 4 === 0) {
    alignedBuf = bytes.buffer as ArrayBuffer;
    baseOffset = bytes.byteOffset + binaryBase;
  } else {
    const copy = new Uint8Array(bytes.byteLength - binaryBase);
    copy.set(bytes.subarray(binaryBase));
    alignedBuf = copy.buffer;
    baseOffset = 0;
  }

  return {
    header,
    binaryBaseOffset: baseOffset,
    buffer: alignedBuf,
    sliceFloat32(ref: FwbBufferRef): Float32Array {
      if (ref.byteLength === 0) return new Float32Array(0);
      return new Float32Array(alignedBuf, baseOffset + ref.byteOffset, ref.byteLength / 4);
    },
    sliceUint32(ref: FwbBufferRef): Uint32Array {
      if (ref.byteLength === 0) return new Uint32Array(0);
      return new Uint32Array(alignedBuf, baseOffset + ref.byteOffset, ref.byteLength / 4);
    },
  };
}

/**
 * Decode either raw `FWB1` or zlib-compressed `FWBZ` payloads (works in Node 20+ and VS Code Webviews).
 */
export async function decodeFwbAny(bytes: Uint8Array): Promise<DecodedFwbPayload> {
  if (bytes.byteLength < 8) {
    throw new Error('FWB payload too short');
  }
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic === MAGIC) {
    return decodeFwb1(bytes);
  }
  if (magic !== MAGIC_ZLIB) {
    throw new Error(`Invalid FWB magic '${magic}', expected '${MAGIC}' or '${MAGIC_ZLIB}'`);
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is unavailable in this runtime to decode FWBZ payloads');
  }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const payloadSlice = new Uint8Array(bytes.byteLength - 8);
  payloadSlice.set(bytes.subarray(8));
  void writer.write(payloadSlice).then(() => writer.close());
  const inflatedBuf = await new Response(ds.readable).arrayBuffer();
  return decodeFwb1(new Uint8Array(inflatedBuf));
}
