import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { parseCalculixFrdText } from '../src/parsers/filFrdParser.js';
import { decodeFwb1, encodeFwb1 } from '../src/parsers/fwbCodec.js';
import { parseAbaqusInpText, parseAnsysCdbText } from '../src/parsers/inpCdbParser.js';
import { parseGmshMshBuffer } from '../src/parsers/mshParser.js';
import { computeVonMisesFromBuffer, parseVtkFileBuffer, remapUint32ByUsedSrc, toUint32IdArray } from '../src/parsers/vtkParser.js';
import { parseZsetGeofText } from '../src/parsers/zsetParser.js';
import { pickNewestGeneratedFemFile, snapshotFemOutputDir } from '../src/solvers/femScriptDetector.js';
import {
  computeAsmeStressLinearization,
  computeAsmeTensorStressLinearization,
  computeGroupSurfaceIntegral,
  computePercentileRange,
  computeSmeshQualityReport,
  computeStressInvariantFromBuffer,
  computeSymmetricRange,
} from '../src/webview/caeHelpers.js';
import { renderLineProfileSvg } from '../src/webview/charts.js';
import { sampleScalarAlongLine, sampleTensorAlongLine } from '../src/webview/filters.js';

function rotateStressTensor3D(
  s: [number, number, number, number, number, number],
  ax: number,
  ay: number,
  az: number
): [number, number, number, number, number, number] {
  const [cx, sx] = [Math.cos(ax), Math.sin(ax)];
  const [cy, sy] = [Math.cos(ay), Math.sin(ay)];
  const [cz, sz] = [Math.cos(az), Math.sin(az)];
  const Rx = [
    [1, 0, 0],
    [0, cx, -sx],
    [0, sx, cx],
  ];
  const Ry = [
    [cy, 0, sy],
    [0, 1, 0],
    [-sy, 0, cy],
  ];
  const Rz = [
    [cz, -sz, 0],
    [sz, cz, 0],
    [0, 0, 1],
  ];
  const mul = (A: number[][], B: number[][]) =>
    A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  const R = mul(Rz, mul(Ry, Rx));
  const RT = [0, 1, 2].map((i) => [0, 1, 2].map((j) => R[j][i]));
  const S = [
    [s[0], s[3], s[5]],
    [s[3], s[1], s[4]],
    [s[5], s[4], s[2]],
  ];
  const Sp = mul(R, mul(S, RT));
  return [Sp[0][0], Sp[1][1], Sp[2][2], Sp[0][1], Sp[1][2], Sp[0][2]];
}

test('3D Stress Tensor Invariants (σ1, σ2, σ3, σm, η, Von Mises) are frame-invariant under arbitrary 3D rotation', () => {
  const base: [number, number, number, number, number, number] = [300, 100, -50, 0, 0, 0];
  const rot = rotateStressTensor3D(base, 0.645, 0.925, 0.506); // ~37°, 53°, 29°
  const buf = new Float32Array([...base, ...rot]);
  const compNames = ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'];

  const s1 = computeStressInvariantFromBuffer(buf, 6, '__principal_1__', compNames);
  const s2 = computeStressInvariantFromBuffer(buf, 6, '__principal_2__', compNames);
  const s3 = computeStressInvariantFromBuffer(buf, 6, '__principal_3__', compNames);
  const sm = computeStressInvariantFromBuffer(buf, 6, '__hydrostatic__', compNames);
  const eta = computeStressInvariantFromBuffer(buf, 6, '__triaxiality__', compNames);
  const vm = computeVonMisesFromBuffer(buf, 6, compNames, 'auto');

  assert.ok(Math.abs(s1[0] - 300) < 1e-2 && Math.abs(s1[1] - 300) < 1e-2, `σ1 mismatch: ${s1}`);
  assert.ok(Math.abs(s2[0] - 100) < 1e-2 && Math.abs(s2[1] - 100) < 1e-2, `σ2 mismatch: ${s2}`);
  assert.ok(Math.abs(s3[0] + 50) < 1e-2 && Math.abs(s3[1] + 50) < 1e-2, `σ3 mismatch: ${s3}`);
  const expectedSm = (300 + 100 - 50) / 3;
  assert.ok(Math.abs(sm[0] - expectedSm) < 1e-2 && Math.abs(sm[1] - expectedSm) < 1e-2);
  const expectedVm = Math.sqrt(0.5 * ((300 - 100) ** 2 + (100 + 50) ** 2 + (-50 - 300) ** 2));
  assert.ok(Math.abs(vm[0] - expectedVm) < 1e-2 && Math.abs(vm[1] - expectedVm) < 1e-2);
  assert.ok(Math.abs(eta[0] - expectedSm / expectedVm) < 1e-3 && Math.abs(eta[1] - expectedSm / expectedVm) < 1e-3);
});

test('Canonical stress states (Hydrostatic, Pure Shear, Uniaxial Tension/Compression) match exact analytical values', () => {
  const compNames = ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'];
  const buf = new Float32Array([
    100, 100, 100, 0, 0, 0, // Pure hydrostatic
    0, 0, 0, 100, 0, 0, // Pure shear
    200, 0, 0, 0, 0, 0, // Uniaxial tension
    -200, 0, 0, 0, 0, 0, // Uniaxial compression
  ]);
  const s1 = computeStressInvariantFromBuffer(buf, 6, '__principal_1__', compNames);
  const s3 = computeStressInvariantFromBuffer(buf, 6, '__principal_3__', compNames);
  const sm = computeStressInvariantFromBuffer(buf, 6, '__hydrostatic__', compNames);
  const eta = computeStressInvariantFromBuffer(buf, 6, '__triaxiality__', compNames);
  const vm = computeVonMisesFromBuffer(buf, 6, compNames, 'auto');

  // 0: Pure hydrostatic -> VM = 0, σm = 100, η = 0 (guarded against 0/0)
  assert.ok(Math.abs(vm[0]) < 1e-4 && Math.abs(sm[0] - 100) < 1e-4 && Math.abs(eta[0]) < 1e-4);
  // 1: Pure shear -> σ1 = 100, σ3 = -100, VM = 100*sqrt(3), σm = 0, η = 0
  assert.ok(Math.abs(s1[1] - 100) < 1e-3 && Math.abs(s3[1] + 100) < 1e-3);
  assert.ok(Math.abs(vm[1] - 100 * Math.sqrt(3)) < 1e-2 && Math.abs(eta[1]) < 1e-4);
  // 2: Uniaxial tension -> η = +1/3
  assert.ok(Math.abs(eta[2] - 1 / 3) < 1e-4);
  // 3: Uniaxial compression -> η = -1/3
  assert.ok(Math.abs(eta[3] + 1 / 3) < 1e-4);
});

test('ASME VIII Div.2 Stress Linearization matches analytical membrane, pure bending, and quadratic peak formulas', () => {
  const N = 101;
  const t = 10;
  const s = Array.from({ length: N }, (_, i) => (i / (N - 1)) * t);

  // 1. Pure membrane: σ(s) = 150
  const mem = computeAsmeStressLinearization(s.map((x) => ({ s: x, value: 150 })));
  assert.ok(mem && Math.abs(mem.membrane - 150) < 1e-3 && Math.abs(mem.bending) < 1e-3 && Math.abs(mem.peakStart) < 1e-3);

  // 2. Pure linear bending: σ(s) = -100 + 200*(s/t)
  const bend = computeAsmeStressLinearization(s.map((x) => ({ s: x, value: -100 + (200 * x) / t })));
  assert.ok(
    bend &&
      Math.abs(bend.membrane) < 1e-3 &&
      Math.abs(bend.bending - 100) < 1e-2 &&
      Math.abs(bend.peakStart) < 1e-2 &&
      Math.abs(bend.peakEnd) < 1e-2
  );

  // 3. Membrane + Bending + Legendre P2 quadratic peak: σ(ξ) = 100 + 60*ξ + 40*(ξ^2 - 1/3), ξ ∈ [-1, 1]
  const quad = computeAsmeStressLinearization(
    s.map((x) => {
      const xi = (2 * x) / t - 1;
      return { s: x, value: 100 + 60 * xi + 40 * (xi * xi - 1 / 3) };
    })
  );
  assert.ok(
    quad &&
      Math.abs(quad.membrane - 100) < 0.2 &&
      Math.abs(quad.bending - 60) < 0.5 &&
      Math.abs(quad.peakStart - (40 * 2) / 3) < 0.5 &&
      Math.abs(quad.peakEnd - (40 * 2) / 3) < 0.5
  );
});

test('Colorbar range helpers: P98 clips singular stress outliers and Symmetric zero-centers (-M, +M)', () => {
  const vals = new Float32Array(101);
  for (let i = 0; i < 100; i++) vals[i] = i;
  vals[100] = 10000;
  const [pLo, pHi] = computePercentileRange(vals, 0.02, 0.98);
  assert.ok(pLo >= 1 && pLo <= 3, `Expected P2 near 2, got ${pLo}`);
  assert.ok(pHi >= 97 && pHi <= 100, `Expected P98 to clip 10000 outlier cleanly, got ${pHi}`);

  const [sLo, sHi] = computeSymmetricRange(new Float32Array([-20, 15, Number.NaN, 80, -5]));
  assert.equal(sLo, -80);
  assert.equal(sHi, 80);

  const [zLo, zHi] = computeSymmetricRange(new Float32Array([0, 0, Number.NaN]));
  assert.equal(zLo, -1);
  assert.equal(zHi, 1);
});

test('ASME VIII Div.2 6-Tensor SCL recovers exact pure-bending Pb=100 (where scalar Von Mises wrongly yields Pb=0)', () => {
  const N = 101;
  const t = 10;
  const samples = Array.from({ length: N }, (_, i) => {
    const s = (i / (N - 1)) * t;
    const sxx = -100 + (200 * s) / t; // Pure bending: -100 -> 0 -> +100
    return { s, tensor: [sxx, 0, 0, 0, 0, 0] as const };
  });
  const res = computeAsmeTensorStressLinearization(samples);
  assert.ok(res, 'Expected valid 6-tensor ASME SCL result');
  assert.ok(Math.abs(res.membrane) < 1e-3, `Expected Pm=0 on pure bending, got ${res.membrane}`);
  assert.ok(Math.abs(res.bending - 100) < 1e-2, `Expected Pb=100 on pure bending, got ${res.bending}`);
  assert.ok(Math.abs(res.pmPlusPbMax - 100) < 1e-2, `Expected Max|Pm+Pb|=100, got ${res.pmPlusPbMax}`);
  assert.ok(Math.abs(res.trescaPmPlusPbMax - 100) < 1e-2, `Expected Tresca=100, got ${res.trescaPmPlusPbMax}`);
  assert.ok(res.peakStart < 1e-2 && res.peakEnd < 1e-2);
});

test('Group Surface Integral computes exact quad Area, Surface Integral, Mean & Nodal Reaction Force Sum + void-gap cutoff', () => {
  // Single 2x3 quad in z=0 plane -> exact area = 6.0; linear field f(x,y)=10+5x+10y -> [10,20,50,40], exact mean=30, integral=180
  const pts = new Float32Array([0, 0, 0, 2, 0, 0, 2, 3, 0, 0, 3, 0]);
  const polys = new Uint32Array([4, 0, 1, 2, 3]);
  const scalars = new Float32Array([10, 20, 50, 40]);
  const rf = new Float32Array([10, -5, 2, 10, -5, 2, 10, -5, 2, 10, -5, 2]);
  const res = computeGroupSurfaceIntegral(pts, polys, new Set([0]), new Set(), scalars, 'point', rf, 3);
  assert.ok(Math.abs(res.surfaceArea - 6.0) < 1e-5, `Expected area 6.0, got ${res.surfaceArea}`);
  assert.ok(res.scalarMean !== null && Math.abs(res.scalarMean - 30.0) < 1e-4);
  assert.ok(res.surfaceIntegral !== null && Math.abs(res.surfaceIntegral - 180.0) < 1e-3);
  assert.deepEqual(res.vectorSum, [40, -20, 8]);
  assert.ok(res.vectorSumMag !== null && Math.abs(res.vectorSumMag - Math.hypot(40, -20, 8)) < 1e-4);

  // Void-gap cutoff: line from x=0 to x=10 across a void where mesh only exists at x in [0,2]
  const line = sampleScalarAlongLine(pts, polys, scalars, 'point', [0, 0, 0], [10, 0, 0], 11, 0.5);
  assert.ok(Number.isFinite(line[0].value), 'Start point on mesh must be finite');
  assert.ok(Number.isNaN(line[10].value), 'Far point in void must emit NaN when maxDistance is set');

  // sampleTensorAlongLine: Code_Aster (XX,YY,ZZ,XY,XZ,YZ) & Voigt (XX,YY,ZZ,YZ,XZ,XY) ordering + void cutoff
  const caTensor = new Float32Array(4 * 6);
  const voigtTensor = new Float32Array(4 * 6);
  for (let i = 0; i < 4; i++) {
    // True tensor: sxx=100, syy=20, szz=0, sxy=50, syz=10, sxz=30
    caTensor.set([100, 20, 0, 50, 30, 10], i * 6); // Code_Aster: XY, XZ, YZ
    voigtTensor.set([100, 20, 0, 10, 30, 50], i * 6); // Voigt: YZ, XZ, XY
  }
  const caLine = sampleTensorAlongLine(pts, polys, caTensor, 6, ['SIXX', 'SIYY', 'SIZZ', 'SIXY', 'SIXZ', 'SIYZ'], 'point', [0, 0, 0], [10, 0, 0], 11, 0.5);
  const voigtLine = sampleTensorAlongLine(pts, polys, voigtTensor, 6, ['XX', 'YY', 'ZZ', 'YZ', 'XZ', 'XY'], 'point', [0, 0, 0], [10, 0, 0], 11, 0.5);
  assert.deepEqual(caLine[0].tensor, [100, 20, 0, 50, 10, 30]);
  assert.deepEqual(voigtLine[0].tensor, [100, 20, 0, 50, 10, 30]);
  assert.ok(Number.isNaN(caLine[10].tensor[0]), 'Far point in void must emit NaN tensor when maxDistance is set');

  // renderLineProfileSvg with interior NaN void gap emits 2 disconnected M-segments and zero "NaN" tokens
  const svgGap = renderLineProfileSvg(
    [
      { s: 0, x: 0, y: 0, z: 0, value: 10 },
      { s: 1, x: 1, y: 0, z: 0, value: 20 },
      { s: 2, x: 2, y: 0, z: 0, value: Number.NaN },
      { s: 3, x: 3, y: 0, z: 0, value: 30 },
      { s: 4, x: 4, y: 0, z: 0, value: 40 },
    ],
    (n) => n.toFixed(1)
  );
  assert.ok(!svgGap.includes('NaN'), `SVG must never contain NaN tokens: ${svgGap}`);
  assert.equal((svgGap.match(/<polyline\b/g) || []).length, 2, `Expected 2 disconnected <polyline> runs across NaN gap: ${svgGap}`);
});

function resolvePythonWithCore(root: string): string | null {
  const candidates = [
    path.join(root, '.venv', 'bin', 'python'),
    path.join(root, '.venv', 'Scripts', 'python.exe'),
    ...(process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']),
  ];
  const pyEnv = { ...process.env, PYTHONPATH: path.join(root, 'python') };
  for (const cand of candidates) {
    if (cand.includes(path.sep) && !fs.existsSync(cand)) continue;
    try {
      execFileSync(cand, ['-c', 'import fem_workbench_core, numpy'], { stdio: 'ignore', env: pyEnv });
      return cand;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

test('Exact numerical cross-check: Zero-Python Pure-TS vs Python fem_workbench_core on real VTU, Abaqus INP & ANSYS CDB', async (t) => {
  const root = process.cwd();
  const pyExe = resolvePythonWithCore(root);
  if (!pyExe) {
    if (process.env.CI === 'true') {
      assert.fail('CI environment must have Python with fem_workbench_core installed for Pure-TS <-> Python cross-check');
    }
    t.skip('Python with fem_workbench_core not installed locally');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-xcheck-'));
  try {
    const loadViaPython = (relPath: string) => {
      const outFwb = path.join(tmpDir, `${path.basename(relPath)}.fwb`);
      execFileSync(
        pyExe,
        ['-m', 'fem_workbench_core.cli', 'load', path.join(root, relPath), '--out', outFwb],
        { env: { ...process.env, PYTHONPATH: path.join(root, 'python') }, stdio: 'pipe' }
      );
      return decodeFwb1(new Uint8Array(fs.readFileSync(outFwb)));
    };

    // 1. cantilever_beam.vtu
    const vtuPath = path.join(root, 'examples/cantilever_beam.vtu');
    const tsVtu = parseVtkFileBuffer(new Uint8Array(fs.readFileSync(vtuPath)), vtuPath);
    const pyVtu = loadViaPython('examples/cantilever_beam.vtu');
    assert.equal(tsVtu.timesteps[0].numVolumeCells, pyVtu.header.timesteps[0].numVolumeCells);
    assert.equal(tsVtu.timesteps[0].numSurfaceCells, pyVtu.header.timesteps[0].numSurfaceCells);
    assert.equal(tsVtu.timesteps[0].points.length / 3, pyVtu.header.timesteps[0].numPoints);
    const tsVm = tsVtu.timesteps[0].fields.find((f) => f.name === 'SIGM_VonMises');
    const pyVm = pyVtu.header.timesteps[0].fields.find((f) => f.name === 'SIGM_VonMises');
    assert.ok(tsVm && pyVm);
    let tsMaxVm = 0;
    for (let i = 0; i < tsVm.data.length; i++) tsMaxVm = Math.max(tsMaxVm, tsVm.data[i]);
    assert.ok(Math.abs(tsMaxVm - pyVm.max) / Math.max(1, pyVm.max) < 1e-3, `VTU VonMises TS=${tsMaxVm} vs Py=${pyVm.max}`);

    // 2. abaqus_bracket.inp
    const inpPath = path.join(root, 'examples/abaqus_bracket.inp');
    const tsInp = await parseAbaqusInpText(fs.readFileSync(inpPath, 'utf8'), inpPath);
    const pyInp = loadViaPython('examples/abaqus_bracket.inp');
    assert.equal(tsInp.timesteps[0].numVolumeCells, pyInp.header.timesteps[0].numVolumeCells);
    assert.equal(tsInp.timesteps[0].numSurfaceCells, pyInp.header.timesteps[0].numSurfaceCells);

    // 3. ansys_beam.cdb
    const cdbPath = path.join(root, 'examples/ansys_beam.cdb');
    const tsCdb = parseAnsysCdbText(fs.readFileSync(cdbPath, 'utf8'), cdbPath);
    const pyCdb = loadViaPython('examples/ansys_beam.cdb');
    assert.equal(tsCdb.timesteps[0].numVolumeCells, pyCdb.header.timesteps[0].numVolumeCells);
    assert.equal(tsCdb.timesteps[0].numSurfaceCells, pyCdb.header.timesteps[0].numSurfaceCells);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeSmeshQualityReport: exact metrics for equilateral triangle, unit square & elongated skewed quad', () => {
  const h = Math.sqrt(3);
  // Cell 0: equilateral triangle (side = 2, area = sqrt(3), AR = 1, angles = 60, skew = 0)
  // Cell 1: unit square (side = 1, area = 1, AR = 1, angles = 90, skew = 0)
  // Cell 2: elongated sheared quad (base 10, height 1, sheared by +4 -> minAngle = 14.04 deg < 20, skew = 0.844 > 0.7)
  const points = new Float32Array([
    0, 0, 0, 2, 0, 0, 1, h, 0, // 0..2: tri
    10, 0, 0, 11, 0, 0, 11, 1, 0, 10, 1, 0, // 3..6: square
    20, 0, 0, 30, 0, 0, 34, 1, 0, 24, 1, 0, // 7..10: bad quad
  ]);
  const polys = new Uint32Array([
    3, 0, 1, 2,
    4, 3, 4, 5, 6,
    4, 7, 8, 9, 10,
  ]);
  const q = computeSmeshQualityReport(points, polys);
  assert.equal(q.cellCount, 3);
  assert.ok(Math.abs(q.perCell.aspectRatio[0] - 1) < 1e-4);
  assert.ok(Math.abs(q.perCell.minAngle[0] - 60) < 1e-3);
  assert.ok(Math.abs(q.perCell.skewness[0]) < 1e-4);
  assert.ok(Math.abs(q.perCell.area[0] - h) < 1e-4);

  assert.ok(Math.abs(q.perCell.aspectRatio[1] - 1) < 1e-4);
  assert.ok(Math.abs(q.perCell.minAngle[1] - 90) < 1e-3);
  assert.ok(Math.abs(q.perCell.skewness[1]) < 1e-4);
  assert.ok(Math.abs(q.perCell.area[1] - 1) < 1e-4);

  assert.ok(
    Math.abs(q.perCell.aspectRatio[2] - 10 / Math.sqrt(17)) < 1e-3,
    `Expected sheared quad AR = 10/sqrt(17), got ${q.perCell.aspectRatio[2]}`
  );
  assert.ok(q.perCell.skewness[2] > 0.8, `Expected sheared quad skewness > 0.8, got ${q.perCell.skewness[2]}`);
  assert.equal(q.aspectRatio.worstCellId, 2);
  assert.equal(q.skewness.worstCellId, 2);
  assert.equal(q.minAngle.worstCellId, 2);
  assert.equal(q.skewness.badCount, 1);
  assert.equal(q.minAngle.badCount, 1);
});

test('computeSmeshQualityReport: concave dart quad, degenerate triangle, 3D tilted triangle & micro-scale invariance', () => {
  // 1. Concave dart quad: p0=(0,0,0), p1=(2,0,0), p2=(0.5,0.5,0), p3=(0,2,0) -> reflex angle ~233.13 deg
  const dartPts = new Float32Array([0, 0, 0, 2, 0, 0, 0.5, 0.5, 0, 0, 2, 0]);
  const dartPolys = new Uint32Array([4, 0, 1, 2, 3]);
  const qDart = computeSmeshQualityReport(dartPts, dartPolys);
  assert.ok(qDart.maxAngle.max > 230 && qDart.maxAngle.max < 236, `Expected reflex angle ~233.13, got ${qDart.maxAngle.max}`);
  assert.equal(qDart.perCell.skewness[0], 1);
  assert.equal(qDart.maxAngle.badCount, 1);
  assert.equal(qDart.skewness.badCount, 1);

  // 2. Degenerate zero-length edge triangle
  const degPts = new Float32Array([0, 0, 0, 0, 0, 0, 1, 0, 0]);
  const degPolys = new Uint32Array([3, 0, 1, 2]);
  const qDeg = computeSmeshQualityReport(degPts, degPolys);
  assert.equal(Number.isFinite(qDeg.perCell.aspectRatio[0]), true);
  assert.equal(qDeg.perCell.minAngle[0], 0);
  assert.equal(qDeg.perCell.skewness[0], 1);
  assert.equal(qDeg.area.badCount, 1);

  // 3. 3D tilted equilateral triangle (1,0,0)-(0,1,0)-(0,0,1): side=sqrt(2), area=sqrt(3)/2
  const tiltPts = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const tiltPolys = new Uint32Array([3, 0, 1, 2]);
  const qTilt = computeSmeshQualityReport(tiltPts, tiltPolys);
  assert.ok(Math.abs(qTilt.perCell.aspectRatio[0] - 1) < 1e-4);
  assert.ok(Math.abs(qTilt.perCell.minAngle[0] - 60) < 1e-3);
  assert.ok(Math.abs(qTilt.perCell.area[0] - Math.sqrt(3) / 2) < 1e-4);

  // 4. Micro-scale MEMS square (1e-5 m side, area = 1e-10 m^2) must NOT be flagged as bad area
  const microPts = new Float32Array([0, 0, 0, 1e-5, 0, 0, 1e-5, 1e-5, 0, 0, 1e-5, 0]);
  const microPolys = new Uint32Array([4, 0, 1, 2, 3]);
  const qMicro = computeSmeshQualityReport(microPts, microPolys);
  assert.equal(qMicro.area.badCount, 0);
  assert.ok(Math.abs(qMicro.perCell.area[0] - 1e-10) < 1e-15);
});

test('Original sparse solver Node & Element IDs survive FWB1 roundtrip across Abaqus INP, ANSYS CDB, Gmsh MSH & Z-set GEOF', async () => {
  // 1. Abaqus .inp with sparse node IDs (101, 205, 309, 412) and element ID 5001
  const inpText = [
    '*NODE',
    '101, 0, 0, 0',
    '205, 2, 0, 0',
    '309, 2, 1, 0',
    '412, 0, 1, 0',
    '*ELEMENT, TYPE=S4',
    '5001, 101, 205, 309, 412',
  ].join('\n');
  const inpDs = await parseAbaqusInpText(inpText, 'sparse.inp');
  const inpDec = decodeFwb1(encodeFwb1(inpDs));
  const inpTs = inpDec.header.timesteps[0];
  assert.ok(inpTs.originalNodeIdsBuffer && inpTs.originalCellIdsBuffer);
  assert.deepEqual(Array.from(inpDec.sliceUint32(inpTs.originalNodeIdsBuffer)), [101, 205, 309, 412]);
  assert.deepEqual(Array.from(inpDec.sliceUint32(inpTs.originalCellIdsBuffer)), [5001]);

  // 2. ANSYS .cdb with sparse node IDs (1010..1040) and element ID 7001
  const cdbText = [
    'NBLOCK,6,SOLID',
    '(3i8,6e20.13)',
    '    1010       0       0 0.0000000000000E+00 0.0000000000000E+00 0.0000000000000E+00',
    '    1020       0       0 1.0000000000000E+00 0.0000000000000E+00 0.0000000000000E+00',
    '    1030       0       0 1.0000000000000E+00 1.0000000000000E+00 0.0000000000000E+00',
    '    1040       0       0 0.0000000000000E+00 1.0000000000000E+00 0.0000000000000E+00',
    'N,R5.3,LOC,       -1,',
    'ET,1,181',
    'EBLOCK,19,SOLID',
    '(19i8)',
    '       1       1       1       1       0       0       0       0       4       0    7001    1010    1020    1030    1040',
    '      -1',
  ].join('\n');
  const cdbDs = parseAnsysCdbText(cdbText, 'sparse.cdb');
  const cdbDec = decodeFwb1(encodeFwb1(cdbDs));
  const cdbTs = cdbDec.header.timesteps[0];
  assert.ok(cdbTs.originalNodeIdsBuffer && cdbTs.originalCellIdsBuffer);
  assert.deepEqual(Array.from(cdbDec.sliceUint32(cdbTs.originalNodeIdsBuffer)), [1010, 1020, 1030, 1040]);
  assert.deepEqual(Array.from(cdbDec.sliceUint32(cdbTs.originalCellIdsBuffer)), [7001]);

  // 3. Gmsh .msh v2.2 with sparse node tags (501..504) and element tag 9001
  const mshText = [
    '$MeshFormat',
    '2.2 0 8',
    '$EndMeshFormat',
    '$Nodes',
    '4',
    '501 0 0 0',
    '502 1 0 0',
    '503 1 1 0',
    '504 0 1 0',
    '$EndNodes',
    '$Elements',
    '1',
    '9001 3 2 1 1 501 502 503 504',
    '$EndElements',
  ].join('\n');
  const mshDs = parseGmshMshBuffer(new TextEncoder().encode(mshText), 'sparse.msh');
  const mshDec = decodeFwb1(encodeFwb1(mshDs));
  const mshTs = mshDec.header.timesteps[0];
  assert.ok(mshTs.originalNodeIdsBuffer && mshTs.originalCellIdsBuffer);
  assert.deepEqual(Array.from(mshDec.sliceUint32(mshTs.originalNodeIdsBuffer)), [501, 502, 503, 504]);
  assert.deepEqual(Array.from(mshDec.sliceUint32(mshTs.originalCellIdsBuffer)), [9001]);

  // 4. Z-set .geof with sparse node IDs (801..804) and element ID 4001
  const geofText = [
    '***geometry',
    '**node',
    '4 3',
    '801 0 0 0',
    '802 1 0 0',
    '803 1 1 0',
    '804 0 1 0',
    '**element',
    '1',
    '4001 c2d4 801 802 803 804',
    '***return',
  ].join('\n');
  const geofRes = parseZsetGeofText(geofText, 'sparse.geof');
  const geofDec = decodeFwb1(encodeFwb1(geofRes));
  const geofTs = geofDec.header.timesteps[0];
  assert.ok(geofTs.originalNodeIdsBuffer && geofTs.originalCellIdsBuffer);
  assert.deepEqual(Array.from(geofDec.sliceUint32(geofTs.originalNodeIdsBuffer)), [801, 802, 803, 804]);
  assert.deepEqual(Array.from(geofDec.sliceUint32(geofTs.originalCellIdsBuffer)), [4001]);

  // 5. CalculiX .frd with sparse node IDs (201..208) and 3D solid hex element ID 6001 (6 exterior faces -> parent 6001)
  const frdText = [
    '    1CUNIT_CUBE',
    '    2C                  8                                     1',
    ' -1       201 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1       202 1.00000E+00 0.00000E+00 0.00000E+00',
    ' -1       203 1.00000E+00 1.00000E+00 0.00000E+00',
    ' -1       204 0.00000E+00 1.00000E+00 0.00000E+00',
    ' -1       205 0.00000E+00 0.00000E+00 1.00000E+00',
    ' -1       206 1.00000E+00 0.00000E+00 1.00000E+00',
    ' -1       207 1.00000E+00 1.00000E+00 1.00000E+00',
    ' -1       208 0.00000E+00 1.00000E+00 1.00000E+00',
    ' -3',
    '    3C                  1                                     1',
    ' -1      6001    1    0    0',
    ' -2       201       202       203       204       205       206       207       208',
    ' -3',
    ' 9999',
  ].join('\n');
  const frdDs = parseCalculixFrdText(frdText, 'sparse.frd');
  const frdDec = decodeFwb1(encodeFwb1(frdDs));
  const frdTs = frdDec.header.timesteps[0];
  assert.ok(frdTs.originalNodeIdsBuffer && frdTs.originalCellIdsBuffer);
  assert.deepEqual(Array.from(frdDec.sliceUint32(frdTs.originalNodeIdsBuffer)), [201, 202, 203, 204, 205, 206, 207, 208]);
  assert.deepEqual(Array.from(frdDec.sliceUint32(frdTs.originalCellIdsBuffer)), [6001, 6001, 6001, 6001, 6001, 6001]);

  // 6. 3D solid compaction (< 85% used nodes) + sparse node/element IDs + uint32 overflow/empty guards
  const compactLines = [
    '*NODE',
    '1001, 0, 0, 0',
    '1002, 1, 0, 0',
    '1003, 1, 1, 0',
    '1004, 0, 1, 0',
    '1005, 0, 0, 1',
    '1006, 1, 0, 1',
    '1007, 1, 1, 1',
    '1008, 0, 1, 1',
  ];
  // Add 10 unused interior/dangling nodes so 8/18 = 44% < 85% triggers compactSurfaceMesh
  for (let u = 0; u < 10; u++) {
    compactLines.push(`${9000 + u}, 0.5, 0.5, 0.5`);
  }
  compactLines.push('*ELEMENT, TYPE=C3D8', '7777, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008');
  const compDs = await parseAbaqusInpText(compactLines.join('\n'), 'compact_solid.inp');
  const compDec = decodeFwb1(encodeFwb1(compDs));
  const compTs = compDec.header.timesteps[0];
  assert.equal(compTs.numPoints, 8, 'Expected compaction to prune 10 unused nodes down to 8');
  assert.ok(compTs.originalNodeIdsBuffer && compTs.originalCellIdsBuffer);
  const compNids = Array.from(compDec.sliceUint32(compTs.originalNodeIdsBuffer));
  const compPts = compDec.sliceFloat32(compTs.pointsBuffer);
  assert.deepEqual([...compNids].sort((a, b) => a - b), [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008]);
  // Verify exact 1-to-1 coordinate alignment after compaction (e.g. node 1004 is at (0,1,0), node 1007 at (1,1,1))
  const idx1004 = compNids.indexOf(1004);
  const idx1007 = compNids.indexOf(1007);
  assert.deepEqual([compPts[idx1004 * 3], compPts[idx1004 * 3 + 1], compPts[idx1004 * 3 + 2]], [0, 1, 0]);
  assert.deepEqual([compPts[idx1007 * 3], compPts[idx1007 * 3 + 1], compPts[idx1007 * 3 + 2]], [1, 1, 1]);
  assert.deepEqual(Array.from(compDec.sliceUint32(compTs.originalCellIdsBuffer)), [7777, 7777, 7777, 7777, 7777, 7777]);

  // 7. uint32 overflow (> 0xFFFFFFFF), negative, zero & empty-buffer safety
  assert.deepEqual(Array.from(toUint32IdArray([0, -5, 4294967297, 4294967295, 42])), [0, 0, 0, 4294967295, 42]);
  assert.equal(remapUint32ByUsedSrc(new Uint32Array(0), new Uint32Array([0, 1])).length, 0);
});

test('snapshotFemOutputDir & pickNewestGeneratedFemFile: depth-2 subdirs, .pvd priority over .vtu shards, .odb/.bp & junk skip', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-snap-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.git'), { recursive: true });
    const before = await snapshotFemOutputDir(tmpDir);

    // Simulate solver writing nested depth-2 results: .pvd collection + newer .vtu MPI rank shard + junk files
    const nested = path.join(tmpDir, 'post_results', 'run_01');
    fs.mkdirSync(nested, { recursive: true });
    const pvdPath = path.join(nested, 'solution.pvd');
    const shardPath = path.join(nested, 'solution_p0_000000.vtu');
    fs.writeFileSync(pvdPath, '<VTKFile type="Collection"/>', 'utf8');
    fs.writeFileSync(shardPath, '<VTKFile type="UnstructuredGrid"/>', 'utf8');
    // Junk files that must be ignored
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'ignored.rmed'), 'junk', 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.git', 'ignored.rmed'), 'junk', 'utf8');
    fs.writeFileSync(path.join(nested, '._solution.rmed'), 'appledouble', 'utf8');

    const after1 = await snapshotFemOutputDir(tmpDir);
    const picked1 = pickNewestGeneratedFemFile(before, after1);
    assert.equal(picked1, pvdPath, 'Expected depth-2 .pvd collection to beat .vtu shard and ignore junk dirs');

    // Verify .bp ADIOS2 directory and in-place child-file overwrite on re-run are detected at Rank 1
    const bpDir = path.join(tmpDir, 'out_adios', 'fields.bp');
    fs.mkdirSync(bpDir, { recursive: true });
    const bpData = path.join(bpDir, 'data.0');
    fs.writeFileSync(bpData, 'ADIOS_RUN_1', 'utf8');
    const after2 = await snapshotFemOutputDir(tmpDir);
    const picked2 = pickNewestGeneratedFemFile(after1, after2);
    assert.equal(picked2, bpDir, 'Expected newly created .bp ADIOS2 directory to be picked');

    // Overwrite existing child file inside .bp without changing directory entry list
    fs.writeFileSync(bpData, 'ADIOS_RUN_2_LONGER_PAYLOAD', 'utf8');
    const after2b = await snapshotFemOutputDir(tmpDir);
    const picked2b = pickNewestGeneratedFemFile(after2, after2b);
    assert.equal(picked2b, bpDir, 'Expected in-place .bp child-file overwrite on re-run to be detected');

    const odbPath = path.join(tmpDir, 'job.odb');
    fs.writeFileSync(odbPath, 'ABAQUS_ODB_STUB', 'utf8');
    const after3 = await snapshotFemOutputDir(tmpDir);
    const picked3 = pickNewestGeneratedFemFile(after2b, after3);
    assert.equal(picked3, odbPath, 'Expected newly created .odb file to be picked');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
