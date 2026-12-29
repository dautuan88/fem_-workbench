const QUADRATIC_TO_LINEAR_Q: Record<number, number> = {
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

const HEX_EDGES: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const HEX_CORNERS: Array<[number, number, number, number]> = [
  [0, 1, 3, 4], [1, 2, 0, 5], [2, 3, 1, 6], [3, 0, 2, 7],
  [4, 7, 5, 0], [5, 4, 6, 1], [6, 5, 7, 2], [7, 6, 4, 3],
];

export interface ElementQualityStats {
  sicnMin: number;
  sicnMean: number;
  sicnMax: number;
  aspectRatioMax: number;
  invertedCount: number;
}

export interface ElementQualityResult {
  sicn: Float32Array;
  aspectRatio: Float32Array;
  stats: ElementQualityStats;
}

function edgeLen(pts: Float32Array, a: number, b: number): number {
  const dx = pts[b * 3] - pts[a * 3];
  const dy = pts[b * 3 + 1] - pts[a * 3 + 1];
  const dz = pts[b * 3 + 2] - pts[a * 3 + 2];
  return Math.hypot(dx, dy, dz);
}

function tetDet(pts: Float32Array, p0: number, p1: number, p2: number, p3: number): { det: number; denom: number } {
  const ax = pts[p1 * 3] - pts[p0 * 3];
  const ay = pts[p1 * 3 + 1] - pts[p0 * 3 + 1];
  const az = pts[p1 * 3 + 2] - pts[p0 * 3 + 2];
  const bx = pts[p2 * 3] - pts[p0 * 3];
  const by = pts[p2 * 3 + 1] - pts[p0 * 3 + 1];
  const bz = pts[p2 * 3 + 2] - pts[p0 * 3 + 2];
  const cx = pts[p3 * 3] - pts[p0 * 3];
  const cy = pts[p3 * 3 + 1] - pts[p0 * 3 + 1];
  const cz = pts[p3 * 3 + 2] - pts[p0 * 3 + 2];

  const crx = by * cz - bz * cy;
  const cry = bz * cx - bx * cz;
  const crz = bx * cy - by * cx;
  const det = ax * crx + ay * cry + az * crz;
  const la = Math.hypot(ax, ay, az);
  const lb = Math.hypot(bx, by, bz);
  const lc = Math.hypot(cx, cy, cz);
  return { det, denom: la * lb * lc };
}

/**
 * Compute per-element Scaled Jacobian / SICN and Aspect Ratio directly from flat connectivity buffers.
 */
export function computeElementQualitiesFlat(
  pts: Float32Array,
  conn: ArrayLike<number>,
  offsets: ArrayLike<number>,
  types: ArrayLike<number>,
  numCells: number = offsets.length
): ElementQualityResult {
  const sicn = new Float32Array(numCells);
  const aspectRatio = new Float32Array(numCells);
  sicn.fill(1);
  aspectRatio.fill(1);

  if (numCells === 0 || pts.length === 0) {
    return {
      sicn,
      aspectRatio,
      stats: { sicnMin: 0, sicnMean: 0, sicnMax: 0, aspectRatioMax: 1, invertedCount: 0 },
    };
  }

  let measuredSum = 0;
  let measuredCnt = 0;
  let sicnMin = Infinity;
  let sicnMax = -Infinity;
  let arMax = 1.0;
  let invertedCount = 0;

  let start = 0;
  for (let ci = 0; ci < numCells; ci++) {
    const end = offsets[ci];
    const nNodes = end - start;
    const rawType = types[ci];
    const base = QUADRATIC_TO_LINEAR_Q[rawType] ?? rawType;

    let q = 1.0;
    let ar = 1.0;
    let measured = false;

    if (base === 5 && nNodes >= 3) {
      const a = edgeLen(pts, conn[start], conn[start + 1]);
      const b = edgeLen(pts, conn[start + 1], conn[start + 2]);
      const c = edgeLen(pts, conn[start + 2], conn[start]);
      const ux = pts[conn[start + 1] * 3] - pts[conn[start] * 3];
      const uy = pts[conn[start + 1] * 3 + 1] - pts[conn[start] * 3 + 1];
      const uz = pts[conn[start + 1] * 3 + 2] - pts[conn[start] * 3 + 2];
      const vx = pts[conn[start + 2] * 3] - pts[conn[start] * 3];
      const vy = pts[conn[start + 2] * 3 + 1] - pts[conn[start] * 3 + 1];
      const vz = pts[conn[start + 2] * 3 + 2] - pts[conn[start] * 3 + 2];
      const area = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      const sumSq = a * a + b * b + c * c;
      if (sumSq > 1e-24) {
        q = Math.max(0, Math.min(1, (4 * Math.sqrt(3) * area) / sumSq));
        const rIn = area / Math.max(0.5 * (a + b + c), 1e-15);
        ar = Math.min(Math.max(a, b, c) / Math.max(2 * Math.sqrt(3) * rIn, 1e-15), 1e6);
      } else {
        q = 0;
      }
      measured = true;
    } else if ((base === 8 || base === 9) && nNodes >= 4) {
      const p = [
        conn[start],
        conn[start + 1],
        base === 8 ? conn[start + 3] : conn[start + 2],
        base === 8 ? conn[start + 2] : conn[start + 3],
      ];
      let lmin = Infinity;
      let lmax = 0;
      let minSin = Infinity;
      for (let k = 0; k < 4; k++) {
        const cur = p[k];
        const nxt = p[(k + 1) % 4];
        const prv = p[(k + 3) % 4];
        const len = edgeLen(pts, cur, nxt);
        if (len < lmin) lmin = len;
        if (len > lmax) lmax = len;
        const ux = pts[nxt * 3] - pts[cur * 3];
        const uy = pts[nxt * 3 + 1] - pts[cur * 3 + 1];
        const uz = pts[nxt * 3 + 2] - pts[cur * 3 + 2];
        const vx = pts[prv * 3] - pts[cur * 3];
        const vy = pts[prv * 3 + 1] - pts[cur * 3 + 1];
        const vz = pts[prv * 3 + 2] - pts[cur * 3 + 2];
        const denom = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
        const cr = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        const s = denom > 1e-24 ? cr / denom : 0;
        if (s < minSin) minSin = s;
      }
      q = lmax > 1e-18 ? minSin : 0;
      ar = lmax > 1e-18 ? lmax / Math.max(lmin, 1e-15) : 1;
      measured = true;
    } else if (base === 10 && nNodes >= 4) {
      const p0 = conn[start];
      const p1 = conn[start + 1];
      const p2 = conn[start + 2];
      const p3 = conn[start + 3];
      const lens = [
        edgeLen(pts, p0, p1),
        edgeLen(pts, p0, p2),
        edgeLen(pts, p0, p3),
        edgeLen(pts, p1, p2),
        edgeLen(pts, p1, p3),
        edgeLen(pts, p2, p3),
      ];
      let lmin = Infinity;
      let lmax = 0;
      let sumSq = 0;
      for (const l of lens) {
        if (l < lmin) lmin = l;
        if (l > lmax) lmax = l;
        sumSq += l * l;
      }
      const { det } = tetDet(pts, p0, p1, p2, p3);
      if (lmax > 1e-18 && sumSq > 1e-24) {
        const denom = Math.pow(sumSq, 1.5) / Math.pow(6, 1.5);
        q = Math.max(-1, Math.min(1, (6 * Math.SQRT2 * (det / 6)) / denom));
        ar = lmax / Math.max(lmin, 1e-15);
      } else {
        q = 0;
      }
      measured = true;
    } else if ((base === 11 || base === 12) && nNodes >= 8) {
      const h =
        base === 11
          ? [
              conn[start], conn[start + 1], conn[start + 3], conn[start + 2],
              conn[start + 4], conn[start + 5], conn[start + 7], conn[start + 6],
            ]
          : [
              conn[start], conn[start + 1], conn[start + 2], conn[start + 3],
              conn[start + 4], conn[start + 5], conn[start + 6], conn[start + 7],
            ];
      let lmin = Infinity;
      let lmax = 0;
      for (const [ea, eb] of HEX_EDGES) {
        const l = edgeLen(pts, h[ea], h[eb]);
        if (l < lmin) lmin = l;
        if (l > lmax) lmax = l;
      }
      let minJ = Infinity;
      for (const [c0, c1, c2, c3] of HEX_CORNERS) {
        const { det, denom } = tetDet(pts, h[c0], h[c1], h[c2], h[c3]);
        const j = denom > 1e-24 ? det / denom : 0;
        if (j < minJ) minJ = j;
      }
      q = minJ;
      ar = lmax / Math.max(lmin, 1e-15);
      measured = true;
    } else if ((base === 13 && nNodes >= 6) || (base === 14 && nNodes >= 5)) {
      const tets: Array<[number, number, number, number]> =
        base === 13
          ? [[conn[start], conn[start + 1], conn[start + 2], conn[start + 3]]]
          : [[conn[start], conn[start + 1], conn[start + 2], conn[start + 4]]];
      const [a, b, c, d] = tets[0];
      const { det, denom } = tetDet(pts, a, b, c, d);
      q = denom > 1e-24 ? Math.max(-1, Math.min(1, det / denom)) : 0;
      measured = true;
    }

    sicn[ci] = q;
    aspectRatio[ci] = ar;
    if (measured) {
      measuredSum += q;
      measuredCnt += 1;
      if (q < sicnMin) sicnMin = q;
      if (q > sicnMax) sicnMax = q;
      if (ar > arMax) arMax = ar;
      if (q <= 0) invertedCount += 1;
    }
    start = end;
  }

  return {
    sicn,
    aspectRatio,
    stats: {
      sicnMin: Number((Number.isFinite(sicnMin) ? sicnMin : 0).toFixed(4)),
      sicnMean: Number((measuredCnt > 0 ? measuredSum / measuredCnt : 0).toFixed(4)),
      sicnMax: Number((Number.isFinite(sicnMax) ? sicnMax : 0).toFixed(4)),
      aspectRatioMax: Number(arMax.toFixed(4)),
      invertedCount,
    },
  };
}
