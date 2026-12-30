import { FieldAssociation, FwbFieldMeta } from '../types/fem.js';

export interface FieldLookupEntry {
  meta: FwbFieldMeta;
  raw: Float32Array;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

function tokenizeExpression(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[0-9.eE+-]/.test(expr[j])) {
        if ((expr[j] === '+' || expr[j] === '-') && j > i && expr[j - 1] !== 'e' && expr[j - 1] !== 'E') {
          break;
        }
        j++;
      }
      const num = parseFloat(expr.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`Invalid number '${expr.slice(i, j)}'`);
      tokens.push({ type: 'num', value: num });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[A-Za-z0-9_:]/.test(expr[j])) j++;
      tokens.push({ type: 'ident', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in formula`);
  }
  return tokens;
}

/**
 * Evaluate a safe ParaView-style Calculator expression (no eval/Function, strict Webview CSP safe).
 * Supports +, -, *, /, ^, parentheses, functions (sqrt, abs, sin, cos, tan, log, exp, min, max, mag),
 * and field references such as `Temperature_K`, `DEPL_0`, `DEPL_DX`, `SIGM_SIXX`, or `coordsX`/`coordsY`/`coordsZ`.
 */
export function evaluateCalculatorExpression(
  expression: string,
  points: Float32Array,
  fields: Map<string, FieldLookupEntry>,
  preferredAssociation?: FieldAssociation
): { values: Float32Array; association: FieldAssociation } {
  const tokens = tokenizeExpression(expression);
  if (tokens.length === 0) throw new Error('Formula cannot be empty');

  // Determine target association & tuple count from referenced identifiers
  let assoc: FieldAssociation = preferredAssociation ?? 'point';
  let count = Math.floor(points.length / 3);

  const resolveVariable = (name: string): { arr: Float32Array; assoc: FieldAssociation } => {
    if (name === 'coordsX' || name === 'X') {
      const out = new Float32Array(Math.floor(points.length / 3));
      for (let i = 0; i < out.length; i++) out[i] = points[i * 3];
      return { arr: out, assoc: 'point' };
    }
    if (name === 'coordsY' || name === 'Y') {
      const out = new Float32Array(Math.floor(points.length / 3));
      for (let i = 0; i < out.length; i++) out[i] = points[i * 3 + 1];
      return { arr: out, assoc: 'point' };
    }
    if (name === 'coordsZ' || name === 'Z') {
      const out = new Float32Array(Math.floor(points.length / 3));
      for (let i = 0; i < out.length; i++) out[i] = points[i * 3 + 2];
      return { arr: out, assoc: 'point' };
    }

    const direct = fields.get(name);
    if (direct) {
      if (direct.meta.numComponents === 1) {
        return { arr: direct.raw, assoc: direct.meta.association };
      }
      // Multi-component field used directly evaluates to its magnitude
      const n = direct.meta.numTuples;
      const nc = direct.meta.numComponents;
      const mag = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let s = 0;
        const b = i * nc;
        for (let c = 0; c < nc; c++) s += direct.raw[b + c] ** 2;
        mag[i] = Math.sqrt(s);
      }
      return { arr: mag, assoc: direct.meta.association };
    }

    // Support FIELD_compIdx or FIELD_compName (e.g. DEPL_0, DEPL_DX, SIGM_SIXX)
    const lastUnder = name.lastIndexOf('_');
    if (lastUnder > 0) {
      const prefix = name.slice(0, lastUnder);
      const suffix = name.slice(lastUnder + 1);
      const base = fields.get(prefix);
      if (base) {
        let compIdx = /^\d+$/.test(suffix) ? parseInt(suffix, 10) : -1;
        if (compIdx < 0) {
          compIdx = base.meta.componentNames.findIndex(
            (cn) => cn.toUpperCase() === suffix.toUpperCase()
          );
        }
        if (compIdx >= 0 && compIdx < base.meta.numComponents) {
          const n = base.meta.numTuples;
          const nc = base.meta.numComponents;
          const out = new Float32Array(n);
          for (let i = 0; i < n; i++) out[i] = base.raw[i * nc + compIdx];
          return { arr: out, assoc: base.meta.association };
        }
      }
    }
    throw new Error(`Unknown variable or field '${name}'`);
  };

  // Pre-pass to detect tuple count from any referenced field
  const funcs = new Set(['sqrt', 'abs', 'sin', 'cos', 'tan', 'log', 'exp', 'min', 'max', 'mag']);
  for (const tok of tokens) {
    if (tok.type === 'ident' && !funcs.has(tok.value) && tok.value !== 'pi') {
      const resolved = resolveVariable(tok.value);
      assoc = resolved.assoc;
      count = resolved.arr.length;
      break;
    }
  }

  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const peekOp = (): string | null => {
    const t = tokens[pos];
    return t?.type === 'op' ? t.value : null;
  };
  const consume = (): Token => tokens[pos++];

  const toVec = (val: Float32Array | number): Float32Array => {
    if (val instanceof Float32Array) {
      if (val.length !== count) {
        throw new Error(`Field length mismatch (${val.length} vs ${count}); cannot mix point and cell fields in one formula.`);
      }
      return val;
    }
    const out = new Float32Array(count);
    out.fill(val);
    return out;
  };

  const applyBinary = (
    a: Float32Array | number,
    b: Float32Array | number,
    fn: (x: number, y: number) => number
  ): Float32Array | number => {
    if (typeof a === 'number' && typeof b === 'number') return fn(a, b);
    const va = toVec(a);
    const vb = toVec(b);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = fn(va[i], vb[i]);
    return out;
  };

  const applyUnary = (
    a: Float32Array | number,
    fn: (x: number) => number
  ): Float32Array | number => {
    if (typeof a === 'number') return fn(a);
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = fn(a[i]);
    return out;
  };

  const parseExpr = (): Float32Array | number => parseAddSub();

  const parseAddSub = (): Float32Array | number => {
    let left = parseMulDiv();
    while (peekOp() === '+' || peekOp() === '-') {
      const op = peekOp()!;
      consume();
      const right = parseMulDiv();
      left = applyBinary(left, right, op === '+' ? (x, y) => x + y : (x, y) => x - y);
    }
    return left;
  };

  const parseMulDiv = (): Float32Array | number => {
    let left = parsePower();
    while (peekOp() === '*' || peekOp() === '/') {
      const op = peekOp()!;
      consume();
      const right = parsePower();
      left = applyBinary(
        left,
        right,
        op === '*' ? (x, y) => x * y : (x, y) => (y === 0 ? 0 : x / y)
      );
    }
    return left;
  };

  const parsePower = (): Float32Array | number => {
    let left = parseUnary();
    if (peekOp() === '^') {
      consume();
      const right = parsePower();
      left = applyBinary(left, right, (x, y) => Math.pow(x, y));
    }
    return left;
  };

  const parseUnary = (): Float32Array | number => {
    if (peekOp() === '-') {
      consume();
      return applyUnary(parseUnary(), (x) => -x);
    }
    if (peekOp() === '+') {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): Float32Array | number => {
    const tok = peek();
    if (!tok) throw new Error('Unexpected end of expression');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'lparen') {
      consume();
      const val = parseExpr();
      if (peek()?.type !== 'rparen') throw new Error('Missing closing parenthesis');
      consume();
      return val;
    }
    if (tok.type === 'ident') {
      consume();
      if (tok.value === 'pi') return Math.PI;
      if (peek()?.type === 'lparen') {
        consume();
        const args: Array<Float32Array | number> = [];
        if (peek()?.type !== 'rparen') {
          args.push(parseExpr());
          while (peek()?.type === 'comma') {
            consume();
            args.push(parseExpr());
          }
        }
        if (peek()?.type !== 'rparen') throw new Error(`Missing ')' for ${tok.value}(...)`);
        consume();
        if (tok.value === 'sqrt') return applyUnary(args[0], (x) => Math.sqrt(Math.max(0, x)));
        if (tok.value === 'abs') return applyUnary(args[0], Math.abs);
        if (tok.value === 'sin') return applyUnary(args[0], Math.sin);
        if (tok.value === 'cos') return applyUnary(args[0], Math.cos);
        if (tok.value === 'tan') return applyUnary(args[0], Math.tan);
        if (tok.value === 'log') return applyUnary(args[0], (x) => (x > 0 ? Math.log(x) : 0));
        if (tok.value === 'exp') return applyUnary(args[0], Math.exp);
        if (tok.value === 'mag') return args[0];
        if (tok.value === 'min') return applyBinary(args[0], args[1], Math.min);
        if (tok.value === 'max') return applyBinary(args[0], args[1], Math.max);
        throw new Error(`Unknown function '${tok.value}'`);
      }
      const resolved = resolveVariable(tok.value);
      if (resolved.arr.length !== count) {
        throw new Error(`Cannot mix point and cell fields in one formula (${tok.value})`);
      }
      return resolved.arr;
    }
    throw new Error('Unexpected token in expression');
  };

  const result = parseExpr();
  if (pos < tokens.length) throw new Error('Trailing unexpected tokens in formula');
  return { values: toVec(result), association: assoc };
}

export interface ScalarThresholdSpec {
  scalars: Float32Array;
  association: FieldAssociation;
  minVal: number;
  maxVal: number;
}

/**
 * Single-pass polygon filter supporting both explicit surface-cell isolation (multi-select
 * Physical Groups / Sets) and independent Scalar Threshold bounds.
 */
export function filterPolys(
  polys: Uint32Array,
  allowedCellMask?: Uint8Array | Set<number> | null,
  threshold?: ScalarThresholdSpec | null
): { filteredPolys: Uint32Array; keptCellIndices: Uint32Array } {
  const outPolys: number[] = [];
  const keptCells: number[] = [];
  let ptr = 0;
  let cellIdx = 0;

  while (ptr < polys.length) {
    const n = polys[ptr];
    const start = ptr + 1;
    const end = start + n;
    ptr = end;

    let keep = true;
    if (allowedCellMask) {
      keep = allowedCellMask instanceof Set ? allowedCellMask.has(cellIdx) : allowedCellMask[cellIdx] === 1;
    }

    if (keep && threshold) {
      let val = NaN;
      if (threshold.association === 'point') {
        let sum = 0;
        let cnt = 0;
        for (let k = start; k < end; k++) {
          const s = threshold.scalars[polys[k]];
          if (Number.isFinite(s)) {
            sum += s;
            cnt++;
          }
        }
        val = cnt > 0 ? sum / cnt : NaN;
      } else {
        val = cellIdx < threshold.scalars.length ? threshold.scalars[cellIdx] : NaN;
      }
      keep = Number.isFinite(val) && val >= threshold.minVal && val <= threshold.maxVal;
    }

    if (keep) {
      outPolys.push(n);
      for (let k = start; k < end; k++) outPolys.push(polys[k]);
      keptCells.push(cellIdx);
    }
    cellIdx++;
  }

  return {
    filteredPolys: Uint32Array.from(outPolys),
    keptCellIndices: Uint32Array.from(keptCells),
  };
}

/**
 * Find all surface cell indices whose vertices include at least one point in nodeIndices.
 */
export function findSurfaceCellsTouchingNodes(
  polys: Uint32Array,
  nodeIndices: Iterable<number>
): Set<number> {
  const nodeSet = nodeIndices instanceof Set ? nodeIndices : new Set(nodeIndices);
  const kept = new Set<number>();
  if (nodeSet.size === 0 || polys.length === 0) return kept;
  let ptr = 0;
  let cellIdx = 0;
  while (ptr < polys.length) {
    const n = polys[ptr];
    const start = ptr + 1;
    const end = start + n;
    ptr = end;
    for (let k = start; k < end; k++) {
      if (nodeSet.has(polys[k])) {
        kept.add(cellIdx);
        break;
      }
    }
    cellIdx++;
  }
  return kept;
}

/**
 * Filter surface polygons keeping only cells whose active scalar (cell or point-averaged)
 * falls inside [minVal, maxVal].
 */
export function filterPolysByThreshold(
  polys: Uint32Array,
  scalars: Float32Array,
  association: FieldAssociation,
  minVal: number,
  maxVal: number
): { filteredPolys: Uint32Array; keptCellIndices: Uint32Array } {
  return filterPolys(polys, null, { scalars, association, minVal, maxVal });
}

export interface LineSample {
  s: number;
  x: number;
  y: number;
  z: number;
  value: number;
}

/**
 * ParaView-style Plot Over Line sampler: evaluates scalar values along segment p0 -> p1
 * by finding nearest mesh points (or cell centroids) within a geometric radius.
 */
export function sampleScalarAlongLine(
  points: Float32Array,
  polys: Uint32Array,
  scalars: Float32Array,
  association: FieldAssociation,
  p0: [number, number, number],
  p1: [number, number, number],
  numStations = 64,
  maxDistance?: number
): LineSample[] {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  if (len === 0 || points.length === 0 || scalars.length === 0) return [];

  let sampleCoords = points;
  if (association !== 'point') {
    // Compute surface cell centroids for cell/gauss/elno fields
    const centroids: number[] = [];
    let ptr = 0;
    while (ptr < polys.length) {
      const n = polys[ptr++];
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = 0; k < n; k++) {
        const pid = polys[ptr++];
        cx += points[pid * 3];
        cy += points[pid * 3 + 1];
        cz += points[pid * 3 + 2];
      }
      if (n > 0) centroids.push(cx / n, cy / n, cz / n);
    }
    sampleCoords = Float32Array.from(centroids);
  }

  const nItems = Math.min(Math.floor(sampleCoords.length / 3), scalars.length);
  const maxDistSq = maxDistance && maxDistance > 0 ? maxDistance * maxDistance : Infinity;
  const out: LineSample[] = [];
  for (let i = 0; i < numStations; i++) {
    const t = i / Math.max(1, numStations - 1);
    const qx = p0[0] + t * (p1[0] - p0[0]);
    const qy = p0[1] + t * (p1[1] - p0[1]);
    const qz = p0[2] + t * (p1[2] - p0[2]);

    let bestDistSq = Infinity;
    let bestVal = Number.NaN;
    for (let k = 0; k < nItems; k++) {
      const dx = sampleCoords[k * 3] - qx;
      const dy = sampleCoords[k * 3 + 1] - qy;
      const dz = sampleCoords[k * 3 + 2] - qz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestVal = scalars[k];
      }
    }
    out.push({ s: t * len, x: qx, y: qy, z: qz, value: bestDistSq <= maxDistSq ? bestVal : Number.NaN });
  }
  return out;
}

export interface TensorLineSample {
  s: number;
  tensor: [number, number, number, number, number, number];
}

/**
 * Samples a 6-component (or 4/9-component) symmetric stress tensor along segment p0 -> p1
 * in canonical [sxx, syy, szz, sxy, syz, sxz] order for true ASME VIII Div.2 tensor linearization.
 */
export function sampleTensorAlongLine(
  points: Float32Array,
  polys: Uint32Array,
  rawTensor: Float32Array,
  numComponents: number,
  componentNames: string[],
  association: FieldAssociation,
  p0: [number, number, number],
  p1: [number, number, number],
  numStations = 64,
  maxDistance?: number
): TensorLineSample[] {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  if (len === 0 || points.length === 0 || (numComponents !== 4 && numComponents !== 6 && numComponents !== 9)) {
    return [];
  }

  let sampleCoords = points;
  if (association !== 'point') {
    const centroids: number[] = [];
    let ptr = 0;
    while (ptr < polys.length) {
      const n = polys[ptr++];
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = 0; k < n; k++) {
        const pid = polys[ptr++];
        cx += points[pid * 3];
        cy += points[pid * 3 + 1];
        cz += points[pid * 3 + 2];
      }
      if (n > 0) centroids.push(cx / n, cy / n, cz / n);
    }
    sampleCoords = Float32Array.from(centroids);
  }

  const upperNames = componentNames.map((n) => n.toUpperCase());
  const isCodeAster =
    numComponents === 6 &&
    upperNames.length >= 6 &&
    (upperNames[4].includes('XZ') || upperNames[4].includes('13')) &&
    (upperNames[5].includes('YZ') || upperNames[5].includes('23'));
  const isVoigt =
    numComponents === 6 &&
    upperNames.length >= 6 &&
    (upperNames[3].includes('YZ') || upperNames[3].includes('23')) &&
    (upperNames[5].includes('XY') || upperNames[5].includes('12'));

  const nItems = Math.min(Math.floor(sampleCoords.length / 3), Math.floor(rawTensor.length / numComponents));
  const maxDistSq = maxDistance && maxDistance > 0 ? maxDistance * maxDistance : Infinity;
  const out: TensorLineSample[] = [];
  for (let i = 0; i < numStations; i++) {
    const t = i / Math.max(1, numStations - 1);
    const qx = p0[0] + t * (p1[0] - p0[0]);
    const qy = p0[1] + t * (p1[1] - p0[1]);
    const qz = p0[2] + t * (p1[2] - p0[2]);

    let bestDistSq = Infinity;
    let bestIdx = -1;
    for (let k = 0; k < nItems; k++) {
      const dx = sampleCoords[k * 3] - qx;
      const dy = sampleCoords[k * 3 + 1] - qy;
      const dz = sampleCoords[k * 3 + 2] - qz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = k;
      }
    }
    if (bestIdx < 0 || bestDistSq > maxDistSq) {
      out.push({ s: t * len, tensor: [Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN] });
      continue;
    }
    const b = bestIdx * numComponents;
    let tensor: [number, number, number, number, number, number];
    if (numComponents === 4) {
      tensor = [rawTensor[b], rawTensor[b + 1], rawTensor[b + 2], rawTensor[b + 3], 0, 0];
    } else if (numComponents === 9) {
      tensor = [
        rawTensor[b],
        rawTensor[b + 4],
        rawTensor[b + 8],
        0.5 * (rawTensor[b + 1] + rawTensor[b + 3]),
        0.5 * (rawTensor[b + 5] + rawTensor[b + 7]),
        0.5 * (rawTensor[b + 2] + rawTensor[b + 6]),
      ];
    } else if (isCodeAster) {
      tensor = [rawTensor[b], rawTensor[b + 1], rawTensor[b + 2], rawTensor[b + 3], rawTensor[b + 5], rawTensor[b + 4]];
    } else if (isVoigt) {
      tensor = [rawTensor[b], rawTensor[b + 1], rawTensor[b + 2], rawTensor[b + 5], rawTensor[b + 3], rawTensor[b + 4]];
    } else {
      tensor = [rawTensor[b], rawTensor[b + 1], rawTensor[b + 2], rawTensor[b + 3], rawTensor[b + 4], rawTensor[b + 5]];
    }
    out.push({ s: t * len, tensor });
  }
  return out;
}
