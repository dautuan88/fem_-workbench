import { FieldAssociation } from '../types/fem.js';

export type MousePreset = 'paraview' | 'gmsh' | 'abaqus' | 'macTrackpad';
export type ColorScaleMode = 'linear' | 'log10';

export interface ViewBookmark {
  version: 1;
  activeFieldName: string;
  activeComponent: string;
  colormapName: string;
  colorBands: number;
  colorScale: ColorScaleMode;
  colorUnit: string;
  yieldClampEnabled: boolean;
  yieldLimit: number;
  autoRange: boolean;
  customMin: number;
  customMax: number;
  globalRangeLocked: boolean;
  representationMode: 'surface' | 'surfaceEdges' | 'wireframe' | 'points';
  opacity: number;
  bgMode: 'slate' | 'light' | 'navy';
  mousePreset: MousePreset;
  axesEnabled: boolean;
  deformEnabled: boolean;
  deformScale: number;
  sliceMode: 'off' | 'clip' | 'slice' | 'volumeSlice';
  sliceNormal: [number, number, number];
  slicePercent: number;
  sliceFlip: boolean;
  camera?: {
    position: [number, number, number];
    focalPoint: [number, number, number];
    viewUp: [number, number, number];
  };
}

export function serializeViewBookmark(bookmark: ViewBookmark): string {
  return JSON.stringify(bookmark, null, 2) + '\n';
}

export function parseViewBookmark(raw: string): ViewBookmark {
  const parsed = JSON.parse(raw) as Partial<ViewBookmark>;
  if (!parsed || parsed.version !== 1 || typeof parsed.activeFieldName !== 'string') {
    throw new Error('Invalid .fwb-view.json bookmark format (expected version 1).');
  }
  return {
    version: 1,
    activeFieldName: parsed.activeFieldName,
    activeComponent: typeof parsed.activeComponent === 'string' ? parsed.activeComponent : '__magnitude__',
    colormapName: typeof parsed.colormapName === 'string' ? parsed.colormapName : 'Blue to Red Rainbow',
    colorBands: typeof parsed.colorBands === 'number' && parsed.colorBands >= 0 ? parsed.colorBands : 256,
    colorScale: parsed.colorScale === 'log10' ? 'log10' : 'linear',
    colorUnit: typeof parsed.colorUnit === 'string' ? parsed.colorUnit : '',
    yieldClampEnabled: Boolean(parsed.yieldClampEnabled),
    yieldLimit: typeof parsed.yieldLimit === 'number' && Number.isFinite(parsed.yieldLimit) ? parsed.yieldLimit : 250,
    autoRange: parsed.autoRange !== false,
    customMin: typeof parsed.customMin === 'number' && Number.isFinite(parsed.customMin) ? parsed.customMin : 0,
    customMax: typeof parsed.customMax === 'number' && Number.isFinite(parsed.customMax) ? parsed.customMax : 1,
    globalRangeLocked: Boolean(parsed.globalRangeLocked),
    representationMode:
      parsed.representationMode === 'surface' ||
      parsed.representationMode === 'wireframe' ||
      parsed.representationMode === 'points'
        ? parsed.representationMode
        : 'surfaceEdges',
    opacity: typeof parsed.opacity === 'number' ? Math.max(0.1, Math.min(1, parsed.opacity)) : 1.0,
    bgMode: parsed.bgMode === 'light' || parsed.bgMode === 'navy' ? parsed.bgMode : 'slate',
    mousePreset:
      parsed.mousePreset === 'gmsh' ||
      parsed.mousePreset === 'abaqus' ||
      parsed.mousePreset === 'macTrackpad'
        ? parsed.mousePreset
        : 'paraview',
    axesEnabled: parsed.axesEnabled !== false,
    deformEnabled: Boolean(parsed.deformEnabled),
    deformScale: typeof parsed.deformScale === 'number' && Number.isFinite(parsed.deformScale) ? parsed.deformScale : 1.0,
    sliceMode:
      parsed.sliceMode === 'clip' ||
      parsed.sliceMode === 'slice' ||
      parsed.sliceMode === 'volumeSlice'
        ? parsed.sliceMode
        : 'off',
    sliceNormal:
      Array.isArray(parsed.sliceNormal) && parsed.sliceNormal.length === 3
        ? normalizeVec3(parsed.sliceNormal[0], parsed.sliceNormal[1], parsed.sliceNormal[2])
        : [0, 0, 1],
    slicePercent: typeof parsed.slicePercent === 'number' ? Math.max(0, Math.min(100, parsed.slicePercent)) : 50,
    sliceFlip: Boolean(parsed.sliceFlip),
    camera: parsed.camera,
  };
}

export function normalizeVec3(nx: number, ny: number, nz: number): [number, number, number] {
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len <= 1e-12) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

/**
 * Compute plane origin & orthonormal corner vectors covering a bounding box for arbitrary normals.
 */
export function computeSlicePlaneGeometry(
  bounds: readonly number[],
  normalInput: [number, number, number],
  percent: number,
  flip: boolean
): {
  origin: [number, number, number];
  normal: [number, number, number];
  quadOrigin: [number, number, number];
  quadPoint1: [number, number, number];
  quadPoint2: [number, number, number];
} {
  const unit = normalizeVec3(normalInput[0], normalInput[1], normalInput[2]);
  const sign = flip ? -1 : 1;
  const normal: [number, number, number] = [unit[0] * sign, unit[1] * sign, unit[2] * sign];

  const cx = 0.5 * (bounds[0] + bounds[1]);
  const cy = 0.5 * (bounds[2] + bounds[3]);
  const cz = 0.5 * (bounds[4] + bounds[5]);

  // Project box corners onto unit normal so offset 0..100% spans exact extent along arbitrary normal
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const x of [bounds[0], bounds[1]]) {
    for (const y of [bounds[2], bounds[3]]) {
      for (const z of [bounds[4], bounds[5]]) {
        const s = (x - cx) * unit[0] + (y - cy) * unit[1] + (z - cz) * unit[2];
        if (s < sMin) sMin = s;
        if (s > sMax) sMax = s;
      }
    }
  }
  const frac = Math.max(0, Math.min(100, percent)) / 100;
  const sPos = sMin + frac * (sMax - sMin);
  const origin: [number, number, number] = [
    cx + sPos * unit[0],
    cy + sPos * unit[1],
    cz + sPos * unit[2],
  ];

  // Build orthonormal tangent basis u, v orthogonal to unit normal
  const ref: [number, number, number] = Math.abs(unit[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uRaw: [number, number, number] = [
    ref[1] * unit[2] - ref[2] * unit[1],
    ref[2] * unit[0] - ref[0] * unit[2],
    ref[0] * unit[1] - ref[1] * unit[0],
  ];
  const u = normalizeVec3(uRaw[0], uRaw[1], uRaw[2]);
  const v: [number, number, number] = [
    unit[1] * u[2] - unit[2] * u[1],
    unit[2] * u[0] - unit[0] * u[2],
    unit[0] * u[1] - unit[1] * u[0],
  ];

  const halfSpan = Math.max(1e-3, Math.hypot(bounds[1] - bounds[0], bounds[3] - bounds[2], bounds[5] - bounds[4]) * 0.62);
  const quadOrigin: [number, number, number] = [
    origin[0] - halfSpan * (u[0] + v[0]),
    origin[1] - halfSpan * (u[1] + v[1]),
    origin[2] - halfSpan * (u[2] + v[2]),
  ];
  const quadPoint1: [number, number, number] = [
    quadOrigin[0] + 2 * halfSpan * u[0],
    quadOrigin[1] + 2 * halfSpan * u[1],
    quadOrigin[2] + 2 * halfSpan * u[2],
  ];
  const quadPoint2: [number, number, number] = [
    quadOrigin[0] + 2 * halfSpan * v[0],
    quadOrigin[1] + 2 * halfSpan * v[1],
    quadOrigin[2] + 2 * halfSpan * v[2],
  ];

  return { origin, normal, quadOrigin, quadPoint1, quadPoint2 };
}

export interface MinMaxLocations {
  minVal: number;
  maxVal: number;
  minPos: [number, number, number];
  maxPos: [number, number, number];
}

export function computeMinMaxLocations(
  points: Float32Array,
  polys: Uint32Array,
  scalars: Float32Array,
  assoc: FieldAssociation
): MinMaxLocations | null {
  if (points.length === 0 || scalars.length === 0) return null;
  let minVal = Infinity;
  let maxVal = -Infinity;
  let minPos: [number, number, number] = [0, 0, 0];
  let maxPos: [number, number, number] = [0, 0, 0];

  if (assoc === 'point') {
    const count = Math.min(Math.floor(points.length / 3), scalars.length);
    for (let i = 0; i < count; i++) {
      const val = scalars[i];
      if (!Number.isFinite(val)) continue;
      if (val < minVal) {
        minVal = val;
        minPos = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
      }
      if (val > maxVal) {
        maxVal = val;
        maxPos = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
      }
    }
  } else {
    let ptr = 0;
    let cellIdx = 0;
    while (ptr < polys.length && cellIdx < scalars.length) {
      const n = polys[ptr++];
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = 0; k < n; k++) {
        const pid = polys[ptr++];
        cx += points[pid * 3] ?? 0;
        cy += points[pid * 3 + 1] ?? 0;
        cz += points[pid * 3 + 2] ?? 0;
      }
      if (n > 0) {
        const val = scalars[cellIdx];
        if (Number.isFinite(val)) {
          const pos: [number, number, number] = [cx / n, cy / n, cz / n];
          if (val < minVal) {
            minVal = val;
            minPos = pos;
          }
          if (val > maxVal) {
            maxVal = val;
            maxPos = pos;
          }
        }
      }
      cellIdx++;
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return null;
  return { minVal, maxVal, minPos, maxPos };
}

export interface HistogramSummary {
  min: number;
  max: number;
  bins: Array<{ from: number; to: number; count: number; frac: number }>;
  badSicnCount: number;
}

export type TensorOrdering = 'auto' | 'code_aster' | 'vtk' | 'voigt' | 'full9';

function resolveTensorOrdering(
  numComponents: number,
  componentNames: string[],
  ordering: TensorOrdering
): TensorOrdering {
  if (numComponents !== 4 && numComponents !== 6 && numComponents !== 9) {
    throw new Error(`Expected 4, 6, or 9 tensor components, got ${numComponents}`);
  }
  if (ordering !== 'auto') return ordering;
  if (numComponents === 9) return 'full9';
  if (numComponents === 4) return 'vtk';
  const upper = componentNames.map((c) => c.trim().toUpperCase());
  // Check Voigt (xx,yy,zz,yz,xz,xy) BEFORE Code_Aster (xx,yy,zz,xy,xz,yz) since both have XZ/13 at index 4
  if (
    upper.length >= 6 &&
    (upper[3].endsWith('YZ') || upper[3].endsWith('23') || upper[3].includes('SIYZ'))
  ) {
    return 'voigt';
  }
  if (
    upper.length >= 6 &&
    (upper[4].endsWith('XZ') || upper[4].endsWith('13') || upper[4].includes('SIXZ'))
  ) {
    return 'code_aster';
  }
  return 'vtk';
}

export function computeVonMisesFromBuffer(
  data: Float32Array,
  numComponents: number,
  componentNames: string[] = [],
  ordering: TensorOrdering = 'auto'
): Float32Array {
  const resolved = resolveTensorOrdering(numComponents, componentNames, ordering);
  if (numComponents === 4) {
    const n = Math.floor(data.length / 4);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const b = i * 4;
      const sxx = data[b];
      const syy = data[b + 1];
      const szz = data[b + 2];
      const sxy = data[b + 3];
      const vmSq =
        0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) + 3 * (sxy * sxy);
      out[i] = Math.sqrt(Math.max(0, vmSq));
    }
    return out;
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

export function computeHistogramBins(values: Float32Array, numBins = 10): HistogramSummary {
  let min = Infinity;
  let max = -Infinity;
  let badSicnCount = 0;
  let validCount = 0;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    validCount++;
    if (v < 0.2) badSicnCount++;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  if (validCount === 0) {
    return { min: 0, max: 1, bins: [], badSicnCount: 0 };
  }
  const span = max > min ? max - min : 1e-6;
  const counts = new Array<number>(numBins).fill(0);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    const norm = Math.max(0, Math.min(0.999999, (v - min) / span));
    counts[Math.floor(norm * numBins)]++;
  }
  const peak = Math.max(1, ...counts);
  const bins = counts.map((c, idx) => ({
    from: min + (idx / numBins) * span,
    to: min + ((idx + 1) / numBins) * span,
    count: c,
    frac: c / peak,
  }));
  return { min, max, bins, badSicnCount };
}

export interface DiagnosticGuide {
  title: string;
  explanation: string;
  commands: Array<{ label: string; code: string }>;
}

export function getDiagnosticGuide(message: string, details?: string): DiagnosticGuide | null {
  const combined = `${message}\n${details ?? ''}`;
  if (/\.odb\b|SIMULIA Abaqus|odbAccess/i.test(combined)) {
    return {
      title: 'Abaqus Binary Result (.odb) Requires Abaqus Python Runtime',
      explanation:
        'Abaqus .odb files use a closed proprietary format. If Abaqus is installed locally or on your Remote SSH host, set `femWorkbench.abaqusPath` (or add `abaqus` to PATH) and reload to open .odb directly with all NSET / ELSET / SURFACE groups & fields. Otherwise, open a companion .inp/.vtu or export via `abaqus python`:',
      commands: [
        {
          label: 'Inspect steps & export displacement/stress via abaqus python',
          code: 'abaqus python -c "from odbAccess import openOdb; odb=openOdb(\'job.odb\', readOnly=True); print(list(odb.steps.keys()))"',
        },
        {
          label: 'Set custom Abaqus executable path in VS Code Settings',
          code: 'femWorkbench.abaqusPath',
        },
      ],
    };
  }
  if (/\.rst\b|\.rth\b|ANSYS|dpf/i.test(combined)) {
    return {
      title: 'ANSYS Binary Result (.rst/.rth) Requires ANSYS / PyDPF Runtime',
      explanation:
        'ANSYS binary result files require the local ANSYS installation or ansys-dpf-core runtime. For offline viewing without ANSYS, open the .cdb/.dat archive or export VTK via PyDPF:',
      commands: [
        {
          label: 'Export ANSYS .rst mesh + displacement to VTK using ansys-dpf-core',
          code: 'python -c "import ansys.dpf.core as dpf; m=dpf.Model(\'file.rst\'); m.metadata.meshed_region.grid.save(\'out.vtu\')"',
        },
        {
          label: 'Export MAPDL ASCII mesh (.cdb) inside ANSYS APDL',
          code: 'CDWRITE, ALL, model, cdb',
        },
      ],
    };
  }
  if (/adios2|\.bp\b/i.test(combined)) {
    return {
      title: 'ADIOS2 (.bp) Archive Requires adios2 Python Package',
      explanation:
        'Select your FEniCSx / DOLFINx Conda or Docker Python environment (which includes adios2), or write XDMF/VTU from DOLFINx:',
      commands: [
        {
          label: 'Write XDMF/HDF5 in DOLFINx for cross-platform viewing',
          code: 'with dolfinx.io.XDMFFile(mesh.comm, "out.xdmf", "w") as xdmf:\n    xdmf.write_mesh(mesh)\n    xdmf.write_function(uh)',
        },
      ],
    };
  }
  if (/webgl|opengl|vdi gpu|getcontext\(['"]?webgl/i.test(combined)) {
    return {
      title: 'WebGL 3D Context Unavailable (VDI / GPU Driver)',
      explanation:
        'The 3D viewport could not acquire a WebGL/WebGL2 context (common on remote Citrix/RDP sessions, headless VMs, or blocklisted GPUs). Enable WebGL or launch VS Code with software Angle/SwiftShader.',
      commands: [
        { label: 'Launch VS Code with software SwiftShader WebGL', code: 'code --enable-webgl --use-angle=swiftshader' },
        { label: 'Launch VS Code ignoring old GPU blocklist', code: 'code --enable-webgl --ignore-gpu-blocklist' },
      ],
    };
  }
  if (/requires python\s*>=?\s*3\.10|python\s*3\.[0-9]\b.*not supported/i.test(combined)) {
    return {
      title: 'Python >= 3.10 Runtime Required',
      explanation:
        'FEM Workbench Python backend requires Python 3.10 or newer (detected an older system Python). Select a Conda/venv Python 3.10+ interpreter.',
      commands: [
        { label: 'Create a Python 3.12 Conda environment', code: 'conda create -n fem-workbench python=3.12 numpy h5py gmsh -y' },
        { label: 'Open FEM Workbench Environment Selector', code: 'FEM Workbench: Check FEM Environments' },
      ],
    };
  }
  if (/libglu\.so|libxrender\.so|libxft\.so|libfontconfig\.so|cannot open shared object file/i.test(combined)) {
    return {
      title: 'Missing Linux System Graphics Libraries',
      explanation:
        'Linux server / LTS desktops without GUI X11 libraries need OpenGL/X11 runtime packages for Gmsh or VTK.',
      commands: [
        {
          label: 'Install Ubuntu / Debian headless graphics runtime',
          code: 'sudo apt-get update && sudo apt-get install -y libglu1-mesa libxrender1 libxft2 libxcursor1 libxinerama1',
        },
      ],
    };
  }
  return null;
}

export interface TopologyDiagnostics {
  freeEdgeLines: Uint32Array;
  freeEdgeCount: number;
  nonManifoldEdgeCount: number;
  isWatertight: boolean;
  totalBoundaryEdges: number;
}

export function computeSurfaceTopologyDiagnostics(
  points: Float32Array,
  polys: Uint32Array
): TopologyDiagnostics {
  if (points.length === 0 || polys.length === 0) {
    return {
      freeEdgeLines: new Uint32Array(0),
      freeEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      isWatertight: false,
      totalBoundaryEdges: 0,
    };
  }

  let estEdges = 0;
  let scan = 0;
  while (scan < polys.length) {
    const n = polys[scan];
    if (scan + n >= polys.length) break;
    estEdges += n;
    scan += n + 1;
  }

  let cap = 16;
  const targetCap = Math.max(16, Math.ceil(estEdges * 1.5));
  while (cap < targetCap) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap);
  table.fill(-1);
  const maxUnique = Math.max(1, estEdges);
  const edgeLo = new Uint32Array(maxUnique);
  const edgeHi = new Uint32Array(maxUnique);
  const edgeRawA = new Uint32Array(maxUnique);
  const edgeRawB = new Uint32Array(maxUnique);
  const edgeCounts = new Uint32Array(maxUnique);
  let uniqueEdges = 0;

  let idx = 0;
  while (idx < polys.length) {
    const n = polys[idx];
    if (idx + n >= polys.length) break;
    for (let k = 0; k < n; k++) {
      const a = polys[idx + 1 + k];
      const b = polys[idx + 1 + ((k + 1) % n)];
      if (a === b) continue;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      let h = Math.imul(lo ^ 0x9e3779b9, 0x85ebca6b);
      h = (h ^ Math.imul(hi, 0xc2b2ae35)) >>> 0;
      let slot = h & mask;
      while (true) {
        const cur = table[slot];
        if (cur === -1) {
          edgeLo[uniqueEdges] = lo;
          edgeHi[uniqueEdges] = hi;
          edgeRawA[uniqueEdges] = a;
          edgeRawB[uniqueEdges] = b;
          edgeCounts[uniqueEdges] = 1;
          table[slot] = uniqueEdges;
          uniqueEdges += 1;
          break;
        }
        if (edgeLo[cur] === lo && edgeHi[cur] === hi) {
          edgeCounts[cur] += 1;
          break;
        }
        slot = (slot + 1) & mask;
      }
    }
    idx += n + 1;
  }

  let freeEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let emittedCount = 0;
  for (let i = 0; i < uniqueEdges; i++) {
    const cnt = edgeCounts[i];
    if (cnt === 1) {
      freeEdgeCount += 1;
      emittedCount += 1;
    } else if (cnt > 2) {
      nonManifoldEdgeCount += 1;
      emittedCount += 1;
    }
  }

  const freeEdgeLines = new Uint32Array(emittedCount * 3);
  let wp = 0;
  for (let i = 0; i < uniqueEdges; i++) {
    const cnt = edgeCounts[i];
    if (cnt === 1 || cnt > 2) {
      freeEdgeLines[wp++] = 2;
      freeEdgeLines[wp++] = edgeRawA[i];
      freeEdgeLines[wp++] = edgeRawB[i];
    }
  }

  return {
    freeEdgeLines,
    freeEdgeCount,
    nonManifoldEdgeCount,
    isWatertight: uniqueEdges > 0 && freeEdgeCount === 0 && nonManifoldEdgeCount === 0,
    totalBoundaryEdges: uniqueEdges,
  };
}

export interface ShrunkMeshData {
  points: Float32Array;
  polys: Uint32Array;
  scalars: Float32Array | null;
}

export function buildShrunkPolysAndPoints(
  points: Float32Array,
  polys: Uint32Array,
  scalars: Float32Array | null,
  assoc: FieldAssociation,
  shrinkFactor: number
): ShrunkMeshData {
  const f = Math.max(0.1, Math.min(1.0, shrinkFactor));
  if (f >= 0.9999 || points.length === 0 || polys.length === 0) {
    return { points, polys, scalars };
  }

  let totalCorners = 0;
  let numCells = 0;
  let scanIdx = 0;
  while (scanIdx < polys.length) {
    const n = polys[scanIdx];
    if (scanIdx + n >= polys.length) break;
    totalCorners += n;
    numCells += 1;
    scanIdx += n + 1;
  }
  if (totalCorners === 0 || numCells === 0) {
    return { points, polys, scalars };
  }

  const outPoints = new Float32Array(totalCorners * 3);
  const outPolys = new Uint32Array(polys.length);
  let outScalars: Float32Array | null = null;
  if (scalars && scalars.length > 0) {
    outScalars = new Float32Array(assoc === 'point' ? totalCorners : numCells);
  }

  let readIdx = 0;
  let outPolyIdx = 0;
  let outPtIdx = 0;
  let cellIdx = 0;
  while (readIdx < polys.length) {
    const n = polys[readIdx];
    if (readIdx + n >= polys.length) break;

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < n; k++) {
      const vid = polys[readIdx + 1 + k];
      cx += points[vid * 3] ?? 0;
      cy += points[vid * 3 + 1] ?? 0;
      cz += points[vid * 3 + 2] ?? 0;
    }
    cx /= n;
    cy /= n;
    cz /= n;

    outPolys[outPolyIdx++] = n;
    for (let k = 0; k < n; k++) {
      const vid = polys[readIdx + 1 + k];
      const px = points[vid * 3] ?? 0;
      const py = points[vid * 3 + 1] ?? 0;
      const pz = points[vid * 3 + 2] ?? 0;
      outPoints[outPtIdx * 3] = cx + f * (px - cx);
      outPoints[outPtIdx * 3 + 1] = cy + f * (py - cy);
      outPoints[outPtIdx * 3 + 2] = cz + f * (pz - cz);
      if (outScalars && assoc === 'point') {
        outScalars[outPtIdx] = vid < scalars!.length ? scalars![vid] : 0;
      }
      outPolys[outPolyIdx++] = outPtIdx;
      outPtIdx += 1;
    }

    if (outScalars && assoc !== 'point') {
      outScalars[cellIdx] = cellIdx < scalars!.length ? scalars![cellIdx] : 0;
    }

    cellIdx += 1;
    readIdx += n + 1;
  }

  return { points: outPoints, polys: outPolys, scalars: outScalars };
}

export function computeFieldDifference(
  primary: Float32Array,
  secondary: Float32Array
): Float32Array | null {
  if (primary.length === 0 || primary.length !== secondary.length) return null;
  const out = new Float32Array(primary.length);
  for (let i = 0; i < primary.length; i++) {
    out[i] = secondary[i] - primary[i];
  }
  return out;
}

export interface ExtremeTupleRow {
  id: number;
  value: number;
  absValue: number;
  xyz: [number, number, number];
}

export function extractTopKTuples(
  points: Float32Array,
  polys: Uint32Array,
  scalars: Float32Array,
  assoc: FieldAssociation,
  limit = 25
): ExtremeTupleRow[] {
  if (points.length === 0 || scalars.length === 0 || limit <= 0) return [];
  const heap: ExtremeTupleRow[] = [];

  const siftUp = (i: number) => {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].absValue <= heap[i].absValue) break;
      const tmp = heap[parent];
      heap[parent] = heap[i];
      heap[i] = tmp;
      i = parent;
    }
  };

  const siftDown = (i: number) => {
    const n = heap.length;
    while (true) {
      let smallest = i;
      const l = i * 2 + 1;
      const r = l + 1;
      if (l < n && heap[l].absValue < heap[smallest].absValue) smallest = l;
      if (r < n && heap[r].absValue < heap[smallest].absValue) smallest = r;
      if (smallest === i) break;
      const tmp = heap[i];
      heap[i] = heap[smallest];
      heap[smallest] = tmp;
      i = smallest;
    }
  };

  const tryPush = (
    id: number,
    value: number,
    absValue: number,
    x: number,
    y: number,
    z: number
  ) => {
    if (heap.length < limit) {
      heap.push({ id, value, absValue, xyz: [x, y, z] });
      siftUp(heap.length - 1);
    } else if (absValue > heap[0].absValue) {
      heap[0] = { id, value, absValue, xyz: [x, y, z] };
      siftDown(0);
    }
  };

  if (assoc === 'point') {
    const count = Math.min(Math.floor(points.length / 3), scalars.length);
    for (let i = 0; i < count; i++) {
      const val = scalars[i];
      if (!Number.isFinite(val)) continue;
      const absVal = Math.abs(val);
      if (heap.length === limit && absVal <= heap[0].absValue) continue;
      tryPush(i, val, absVal, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
    }
  } else {
    let idx = 0;
    let cellIdx = 0;
    while (idx < polys.length && cellIdx < scalars.length) {
      const n = polys[idx];
      if (idx + n >= polys.length) break;
      const val = scalars[cellIdx];
      if (n > 0 && Number.isFinite(val)) {
        const absVal = Math.abs(val);
        if (heap.length < limit || absVal > heap[0].absValue) {
          let sx = 0;
          let sy = 0;
          let sz = 0;
          for (let k = 0; k < n; k++) {
            const vid = polys[idx + 1 + k];
            sx += points[vid * 3] ?? 0;
            sy += points[vid * 3 + 1] ?? 0;
            sz += points[vid * 3 + 2] ?? 0;
          }
          tryPush(cellIdx, val, absVal, sx / n, sy / n, sz / n);
        }
      }
      cellIdx++;
      idx += n + 1;
    }
  }

  heap.sort((a, b) => b.absValue - a.absValue);
  return heap;
}

const INTERNAL_METADATA_FIELD_RE = /^(?:vtk|med_elementfamily|med_nodefamily|gmsh_|abaqus_|ansys_|zset_elset|quality_)/i;

export function isInternalMetadataField(fieldName: string): boolean {
  return INTERNAL_METADATA_FIELD_RE.test(fieldName);
}

/**
 * Return the true total node count of a FEM mesh timestep before exterior-surface compaction.
 * Falls back to `ts.numPoints` when no interior/unused nodes were compacted out.
 */
export function getTotalMeshNodeCount(ts: {
  numPoints: number;
  metadata?: Record<string, unknown>;
}): number {
  const raw = ts.metadata?.uncompactedNumPoints;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > ts.numPoints) {
    return Math.trunc(raw);
  }
  return ts.numPoints;
}

/**
 * Pick the default field when opening a FEM file:
 * - Simulation result files: prioritize Von Mises / Stress / Displacement / any physical field.
 * - Pure mesh files (only quality/group/family/material metadata or zero fields): '__solid__' (Solid Geometry / No Field).
 */
export function chooseDefaultFieldName(fields: ReadonlyArray<{ name: string }>): string {
  const preferred =
    fields.find((f) => f.name.toLowerCase().includes('mises') || f.name.toLowerCase().includes('sieq')) ??
    fields.find((f) => f.name.toLowerCase().includes('sigm') || f.name.toLowerCase().includes('stress')) ??
    fields.find((f) => f.name.toLowerCase().includes('depl') || f.name.toLowerCase() === 'u') ??
    fields.find((f) => !isInternalMetadataField(f.name));
  return preferred ? preferred.name : '__solid__';
}

/**
 * Pick a physically meaningful default component key for multi-component fields:
 * - Scalars (<=1): '0'
 * - Vectors (2..3): '__magnitude__'
 * - Stress tensors (6/9): '__von_mises__'
 * - Compound equivalent/internal criteria (e.g. Code_Aster SIEQ_NOEU [VMIS, TRESCA, ...], VARI_NOEU): primary scalar ('0' / VMIS)
 */
export function chooseDefaultComponent(field: {
  name: string;
  numComponents: number;
  componentNames: string[];
}): string {
  if (field.numComponents <= 1) return '0';
  if (field.numComponents <= 3) return '__magnitude__';
  if (
    (field.numComponents === 6 || field.numComponents === 9) &&
    /sigm|sief|stress|sigma|cauchy/i.test(field.name)
  ) {
    return '__von_mises__';
  }
  const vmisIdx = field.componentNames.findIndex((c) => /^(?:vmis|mises|von_?mises|seqv|eqv)$/i.test(c.trim()));
  return vmisIdx >= 0 ? String(vmisIdx) : '0';
}

export interface CustomColormapPreset {
  Name: string;
  ColorSpace: 'RGB';
  RGBPoints: number[];
}

/**
 * Calibrated ParaView-faithful colormap overrides.
 * Fixes vtk.js's built-in "Blue to Red Rainbow" HSV hue wrap bug (which passes through magenta
 * instead of cyan/green/yellow) and adds smooth high-contrast "Turbo" for FEM contours.
 */
export function getCustomColormapPreset(name: string): CustomColormapPreset | null {
  if (name === 'Blue to Red Rainbow') {
    return {
      Name: 'Blue to Red Rainbow',
      ColorSpace: 'RGB',
      RGBPoints: [
        0.0, 0.0, 0.0, 1.0,
        0.25, 0.0, 1.0, 1.0,
        0.5, 0.0, 1.0, 0.0,
        0.75, 1.0, 1.0, 0.0,
        1.0, 1.0, 0.0, 0.0,
      ],
    };
  }
  if (name === 'Turbo') {
    return {
      Name: 'Turbo',
      ColorSpace: 'RGB',
      RGBPoints: [
        0.0, 0.18995, 0.07176, 0.23217,
        0.0625, 0.25107, 0.25237, 0.63374,
        0.125, 0.27419, 0.45199, 0.9308,
        0.1875, 0.22014, 0.64844, 0.9852,
        0.25, 0.10435, 0.81657, 0.84079,
        0.3125, 0.10986, 0.92776, 0.63274,
        0.375, 0.28995, 0.97996, 0.44089,
        0.4375, 0.51772, 0.99993, 0.31339,
        0.5, 0.64362, 0.98999, 0.23356,
        0.5625, 0.80695, 0.93446, 0.20073,
        0.625, 0.93179, 0.82241, 0.22563,
        0.6875, 0.98924, 0.66979, 0.20037,
        0.75, 0.99582, 0.49405, 0.12771,
        0.8125, 0.95547, 0.33301, 0.05981,
        0.875, 0.8693, 0.19309, 0.02521,
        0.9375, 0.72793, 0.09285, 0.00821,
        1.0, 0.4796, 0.01583, 0.01055,
      ],
    };
  }
  return null;
}

const GMSH_FORMATS = new Set(['msh', 'geo', 'py', 'step', 'stp', 'brep', 'iges', 'igs']);

/** Returns true when a dataset header represents a Gmsh script/mesh or CAD geometry editable in Gmsh Studio. */
export function isGmshDatasetHeader(h: { solverHint: string; format: string }): boolean {
  return h.solverHint === 'gmsh' || GMSH_FORMATS.has(h.format.toLowerCase());
}

/** Maps a vtkPolyData flat cell index (verts -> lines -> polys) to the 0-based surface polygon index. */
export function mapPolyDataCellToPolyIndex(rawCellId: number, numVerts: number, numLines: number): number {
  const polyOffset = Math.max(0, numVerts) + Math.max(0, numLines);
  return rawCellId >= polyOffset ? rawCellId - polyOffset : -1;
}

export interface TechnicalReportFieldInput {
  name: string;
  association: string;
  provenance?: string;
  numComponents: number;
  componentNames?: string[];
  data: Float32Array;
}

export interface TechnicalReportInput {
  fileName: string;
  format: string;
  solverHint: string;
  timestepLabel: string;
  numPoints: number;
  numSurfaceCells: number;
  numVolumeCells: number;
  groupsCount: number;
  bcCount: number;
  loadCount: number;
  cellTypesSummary: Record<string, number>;
  fields: TechnicalReportFieldInput[];
}

function csvCell(val: string | number): string {
  if (typeof val === 'number') return String(val);
  let s = String(val);
  // Neutralize CSV/Excel formula injection (=, +, @, tab, CR, or non-numeric leading '-')
  if (/^[=+@\t\r]/.test(s) || (s.startsWith('-') && !/^-\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s))) {
    s = `'${s}`;
  }
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Build an engineering summary CSV report (metadata, element breakdown, and per-field Min/Max/Mean/StdDev/P95). */
export function buildTechnicalReportCsv(input: TechnicalReportInput): string {
  const rows: string[] = [];
  rows.push('Section,Key,Value');
  rows.push(`Metadata,File,${csvCell(input.fileName)}`);
  rows.push(`Metadata,Format,${csvCell(input.format)}`);
  rows.push(`Metadata,Solver,${csvCell(input.solverHint)}`);
  rows.push(`Metadata,Timestep,${csvCell(input.timestepLabel)}`);
  rows.push(`Mesh,Points,${input.numPoints}`);
  rows.push(`Mesh,SurfaceCells,${input.numSurfaceCells}`);
  rows.push(`Mesh,VolumeCells,${input.numVolumeCells}`);
  rows.push(`Mesh,Groups,${input.groupsCount}`);
  rows.push(`Mesh,BoundaryConditions,${input.bcCount}`);
  rows.push(`Mesh,Loads,${input.loadCount}`);
  for (const [ctype, count] of Object.entries(input.cellTypesSummary).sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push(`ElementTypes,${csvCell(ctype)},${count}`);
  }

  rows.push('');
  rows.push('Field,Association,Provenance,Components,Min,Max,MagMin,MagMax,Mean,StdDev,P95');
  for (const f of input.fields) {
    const nc = Math.max(1, f.numComponents);
    const nTuples = Math.floor(f.data.length / nc);
    if (nTuples === 0) {
      rows.push([csvCell(f.name), csvCell(f.association), csvCell(f.provenance ?? 'raw'), nc, '', '', '', '', '', '', ''].join(','));
      continue;
    }

    let cMin = Infinity;
    let cMax = -Infinity;
    let mMin = Infinity;
    let mMax = -Infinity;
    // Welford's online algorithm avoids catastrophic cancellation on large DC offsets
    let mean = 0;
    let m2 = 0;
    const mags = new Float64Array(nTuples);
    let finiteCount = 0;

    for (let i = 0; i < nTuples; i++) {
      let val: number;
      if (nc === 1) {
        val = f.data[i];
        if (!Number.isFinite(val)) continue;
        if (val < cMin) cMin = val;
        if (val > cMax) cMax = val;
      } else {
        let sq = 0;
        let tMin = Infinity;
        let tMax = -Infinity;
        let ok = true;
        for (let c = 0; c < nc; c++) {
          const v = f.data[i * nc + c];
          if (!Number.isFinite(v)) {
            ok = false;
            break;
          }
          if (v < tMin) tMin = v;
          if (v > tMax) tMax = v;
          sq += v * v;
        }
        if (!ok) continue;
        if (tMin < cMin) cMin = tMin;
        if (tMax > cMax) cMax = tMax;
        val = Math.sqrt(sq);
      }
      if (val < mMin) mMin = val;
      if (val > mMax) mMax = val;
      mags[finiteCount] = val;
      finiteCount++;
      const delta = val - mean;
      mean += delta / finiteCount;
      m2 += delta * (val - mean);
    }

    if (finiteCount === 0) {
      rows.push([csvCell(f.name), csvCell(f.association), csvCell(f.provenance ?? 'raw'), nc, '', '', '', '', '', '', ''].join(','));
      continue;
    }
    const variance = Math.max(0, m2 / finiteCount);
    const stdDev = Math.sqrt(variance);
    const sorted = mags.subarray(0, finiteCount).sort();
    const p95Idx = Math.min(finiteCount - 1, Math.floor(0.95 * (finiteCount - 1)));
    const p95 = sorted[p95Idx];

    rows.push(
      [
        csvCell(f.name),
        csvCell(f.association),
        csvCell(f.provenance ?? 'raw'),
        nc,
        cMin.toPrecision(7),
        cMax.toPrecision(7),
        mMin.toPrecision(7),
        mMax.toPrecision(7),
        mean.toPrecision(7),
        stdDev.toPrecision(7),
        p95.toPrecision(7),
      ].join(',')
    );
  }
  return rows.join('\n') + '\n';
}

export type StressInvariantMode =
  | '__von_mises__'
  | '__principal_1__'
  | '__principal_2__'
  | '__principal_3__'
  | '__hydrostatic__'
  | '__triaxiality__';

export function isStressInvariantMode(mode: string): mode is StressInvariantMode {
  return (
    mode === '__von_mises__' ||
    mode === '__principal_1__' ||
    mode === '__principal_2__' ||
    mode === '__principal_3__' ||
    mode === '__hydrostatic__' ||
    mode === '__triaxiality__'
  );
}

/**
 * Analytic symmetric 3x3 stress tensor invariants:
 * - Von Mises equivalent stress (sigma_eq)
 * - Principal stresses sigma_1 >= sigma_2 >= sigma_3 (Smith 1961 / trigonometric closed form)
 * - Hydrostatic (mean) stress sigma_m = (sxx + syy + szz) / 3
 * - Stress Triaxiality eta = sigma_m / sigma_eq (0 when sigma_eq ~ 0)
 */
export function computeStressInvariantFromBuffer(
  data: Float32Array,
  numComponents: number,
  mode: StressInvariantMode,
  componentNames: string[] = [],
  ordering: TensorOrdering = 'auto'
): Float32Array {
  const resolved = resolveTensorOrdering(numComponents, componentNames, ordering);
  if (mode === '__von_mises__') {
    return computeVonMisesFromBuffer(data, numComponents, componentNames, resolved);
  }

  const n = Math.floor(data.length / numComponents);
  const out = new Float32Array(n);
  const TWO_PI_OVER_3 = (2 * Math.PI) / 3;

  for (let i = 0; i < n; i++) {
    const b = i * numComponents;
    let sxx = 0;
    let syy = 0;
    let szz = 0;
    let sxy = 0;
    let syz = 0;
    let sxz = 0;

    if (numComponents === 4) {
      sxx = data[b];
      syy = data[b + 1];
      szz = data[b + 2];
      sxy = data[b + 3];
    } else if (resolved === 'full9') {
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

    if (
      !Number.isFinite(sxx) ||
      !Number.isFinite(syy) ||
      !Number.isFinite(szz) ||
      !Number.isFinite(sxy) ||
      !Number.isFinite(syz) ||
      !Number.isFinite(sxz)
    ) {
      out[i] = Number.NaN;
      continue;
    }

    const q = (sxx + syy + szz) / 3;
    if (mode === '__hydrostatic__') {
      out[i] = q;
      continue;
    }

    const dxx = sxx - q;
    const dyy = syy - q;
    const dzz = szz - q;
    const p1 = sxy * sxy + sxz * sxz + syz * syz;
    const p2 = dxx * dxx + dyy * dyy + dzz * dzz + 2 * p1;
    const p = Math.sqrt(Math.max(0, p2 / 6));

    if (mode === '__triaxiality__') {
      const vm = 3 * p;
      const scale = Math.max(1, Math.abs(q));
      out[i] = vm > 1e-12 * scale ? q / vm : 0;
      continue;
    }

    let s1 = q;
    let s2 = q;
    let s3 = q;
    if (p > 1e-15 * Math.max(1, Math.abs(q))) {
      const invP = 1 / p;
      const b00 = dxx * invP;
      const b11 = dyy * invP;
      const b22 = dzz * invP;
      const b01 = sxy * invP;
      const b02 = sxz * invP;
      const b12 = syz * invP;
      const detB =
        b00 * (b11 * b22 - b12 * b12) -
        b01 * (b01 * b22 - b12 * b02) +
        b02 * (b01 * b12 - b11 * b02);
      const r = Math.max(-1, Math.min(1, 0.5 * detB));
      const phi = Math.acos(r) / 3;
      s1 = q + 2 * p * Math.cos(phi);
      s3 = q + 2 * p * Math.cos(phi + TWO_PI_OVER_3);
      s2 = 3 * q - s1 - s3;
    }

    out[i] = mode === '__principal_1__' ? s1 : mode === '__principal_2__' ? s2 : s3;
  }

  return out;
}

export interface AsmeLinearizationResult {
  thickness: number;
  membrane: number;
  bending: number;
  linStart: number;
  linEnd: number;
  peakStart: number;
  peakEnd: number;
  maxAbsPeak: number;
  pmPlusPbMax: number;
}

/**
 * ASME BPVC Section VIII Div.2 Part 5 Stress Linearization along a Stress Classification Line (SCL).
 * Integrates piecewise-linear stress samples exactly over s in [s0, s0 + t]:
 *   Pm = (1/t) * integral(sigma(s) ds)
 *   Pb = (6/t^2) * integral(sigma(s) * (s - s0 - t/2) ds)
 *   sigma_lin(s) = Pm + Pb * 2*(s - s0 - t/2)/t
 */
export function computeAsmeStressLinearization(
  samples: ReadonlyArray<{ s: number; value: number }>
): AsmeLinearizationResult | null {
  if (samples.length < 2) return null;
  const s0 = samples[0].s;
  const sEnd = samples[samples.length - 1].s;
  const t = sEnd - s0;
  if (!Number.isFinite(t) || t <= 1e-12) return null;

  let intSigma = 0;
  let intMoment = 0;
  const halfT = 0.5 * t;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (!Number.isFinite(a.s) || !Number.isFinite(b.s) || !Number.isFinite(a.value) || !Number.isFinite(b.value)) {
      continue;
    }
    const h = b.s - a.s;
    if (h <= 0) continue;
    intSigma += 0.5 * (a.value + b.value) * h;
    const xa = a.s - s0 - halfT;
    const xb = b.s - s0 - halfT;
    intMoment += (h / 6) * (a.value * (2 * xa + xb) + b.value * (xa + 2 * xb));
  }

  const membrane = intSigma / t;
  const bending = (6 * intMoment) / (t * t);
  const linStart = membrane - bending;
  const linEnd = membrane + bending;
  const peakStart = samples[0].value - linStart;
  const peakEnd = samples[samples.length - 1].value - linEnd;
  let maxAbsPeak = 0;
  for (const pt of samples) {
    if (!Number.isFinite(pt.s) || !Number.isFinite(pt.value)) continue;
    const u = ((pt.s - s0) / t) * 2 - 1; // [-1, +1]
    const linVal = membrane + bending * u;
    const pk = Math.abs(pt.value - linVal);
    if (pk > maxAbsPeak) maxAbsPeak = pk;
  }

  return {
    thickness: t,
    membrane,
    bending,
    linStart,
    linEnd,
    peakStart,
    peakEnd,
    maxAbsPeak,
    pmPlusPbMax: Math.max(Math.abs(linStart), Math.abs(linEnd)),
  };
}

/**
 * Computes a fast percentile range [pLow, pHigh] (default P2–P98) to clip singular FEA stress
 * outliers (e.g. re-entrant corners or rigid point loads) without O(N log N) sorting on 1M+ nodes.
 */
export function computePercentileRange(
  values: Float32Array,
  lowPct = 0.02,
  highPct = 0.98,
  maxSamples = 20000
): [number, number] {
  const n = values.length;
  if (n === 0) return [0, 1];
  const stride = n > maxSamples ? Math.ceil(n / maxSamples) : 1;
  const sample: number[] = [];
  for (let i = 0; i < n; i += stride) {
    const v = values[i];
    if (Number.isFinite(v)) sample.push(v);
  }
  if (sample.length === 0) return [0, 1];
  sample.sort((a, b) => a - b);
  const loIdx = Math.max(0, Math.min(sample.length - 1, Math.floor(lowPct * (sample.length - 1))));
  const hiIdx = Math.max(loIdx, Math.min(sample.length - 1, Math.ceil(highPct * (sample.length - 1))));
  let lo = sample[loIdx];
  let hi = sample[hiIdx];
  if (hi <= lo) {
    lo = sample[0];
    hi = sample[sample.length - 1];
  }
  if (hi <= lo) {
    hi = lo + 1e-6;
  }
  return [lo, hi];
}

/**
 * Computes a zero-centered symmetric range [-M, +M] where M = max(|min|, |max|),
 * ideal for signed stress components, displacements, and Diff (B - A) fields.
 */
export function computeSymmetricRange(values: Float32Array): [number, number] {
  let maxAbs = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
    }
  }
  if (maxAbs <= 0) return [-1, 1];
  return [-maxAbs, maxAbs];
}

export interface AsmeTensorLinearizationResult extends AsmeLinearizationResult {
  mode: 'tensor6';
  membraneTensor: [number, number, number, number, number, number];
  bendingTensor: [number, number, number, number, number, number];
  trescaPm: number;
  trescaPmPlusPbMax: number;
}

function tensorVonMises(t: readonly [number, number, number, number, number, number]): number {
  const [sxx, syy, szz, sxy, syz, sxz] = t;
  const d1 = sxx - syy;
  const d2 = syy - szz;
  const d3 = szz - sxx;
  return Math.sqrt(Math.max(0, 0.5 * (d1 * d1 + d2 * d2 + d3 * d3 + 6 * (sxy * sxy + syz * syz + sxz * sxz))));
}

function tensorTresca(t: readonly [number, number, number, number, number, number]): number {
  const buf = new Float32Array([t[0], t[1], t[2], t[3], t[4], t[5]]);
  const s1 = computeStressInvariantFromBuffer(buf, 6, '__principal_1__', ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'])[0];
  const s3 = computeStressInvariantFromBuffer(buf, 6, '__principal_3__', ['XX', 'YY', 'ZZ', 'XY', 'YZ', 'XZ'])[0];
  return Math.abs(s1 - s3);
}

/**
 * True ASME BPVC Section VIII Div.2 Part 5 Stress Linearization on a 6-component symmetric
 * stress tensor [sxx, syy, szz, sxy, syz, sxz]: linearizes each component independently along
 * the SCL, then evaluates Von Mises & Tresca equivalents of Pm, Pb, Pm±Pb, and Peak F tensors.
 * Fixes the scalar-Von-Mises bug where pure bending yielded Pb = 0.
 */
export function computeAsmeTensorStressLinearization(
  samples: ReadonlyArray<{ s: number; tensor: readonly [number, number, number, number, number, number] }>
): AsmeTensorLinearizationResult | null {
  const valid = samples.filter(
    (pt) => Number.isFinite(pt.s) && pt.tensor.every((v) => Number.isFinite(v))
  );
  if (valid.length < 2) return null;
  const s0 = valid[0].s;
  const sEnd = valid[valid.length - 1].s;
  const t = sEnd - s0;
  if (!Number.isFinite(t) || t <= 1e-12) return null;

  // Preserve NaN void gaps inside [s0, sEnd] so computeAsmeStressLinearization skips void segments
  // rather than trapezoidally bridging across holes/cavities.
  const firstValidIdx = samples.findIndex((pt) => Number.isFinite(pt.s) && pt.tensor.every((v) => Number.isFinite(v)));
  let lastValidIdx = samples.length - 1;
  while (
    lastValidIdx > firstValidIdx &&
    !(Number.isFinite(samples[lastValidIdx].s) && samples[lastValidIdx].tensor.every((v) => Number.isFinite(v)))
  ) {
    lastValidIdx--;
  }
  const bounded = samples.slice(firstValidIdx, lastValidIdx + 1);

  const pm: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const pb: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const linStartT: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const linEndT: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const peakStartT: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const peakEndT: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];

  for (let c = 0; c < 6; c++) {
    const compRes = computeAsmeStressLinearization(bounded.map((pt) => ({ s: pt.s, value: pt.tensor[c] })));
    if (!compRes) return null;
    pm[c] = compRes.membrane;
    pb[c] = compRes.bending;
    linStartT[c] = compRes.linStart;
    linEndT[c] = compRes.linEnd;
    peakStartT[c] = compRes.peakStart;
    peakEndT[c] = compRes.peakEnd;
  }

  const membrane = tensorVonMises(pm);
  const bending = tensorVonMises(pb);
  const linStart = tensorVonMises(linStartT);
  const linEnd = tensorVonMises(linEndT);
  const peakStart = tensorVonMises(peakStartT);
  const peakEnd = tensorVonMises(peakEndT);
  const trescaPm = tensorTresca(pm);
  const trescaPmPlusPbMax = Math.max(tensorTresca(linStartT), tensorTresca(linEndT));

  let maxAbsPeak = 0;
  for (const pt of valid) {
    const u = ((pt.s - s0) / t) * 2 - 1;
    const pkT: [number, number, number, number, number, number] = [
      pt.tensor[0] - (pm[0] + pb[0] * u),
      pt.tensor[1] - (pm[1] + pb[1] * u),
      pt.tensor[2] - (pm[2] + pb[2] * u),
      pt.tensor[3] - (pm[3] + pb[3] * u),
      pt.tensor[4] - (pm[4] + pb[4] * u),
      pt.tensor[5] - (pm[5] + pb[5] * u),
    ];
    const pkVm = tensorVonMises(pkT);
    if (pkVm > maxAbsPeak) maxAbsPeak = pkVm;
  }

  return {
    mode: 'tensor6',
    thickness: t,
    membrane,
    bending,
    linStart,
    linEnd,
    peakStart,
    peakEnd,
    maxAbsPeak,
    pmPlusPbMax: Math.max(linStart, linEnd),
    membraneTensor: pm,
    bendingTensor: pb,
    trescaPm,
    trescaPmPlusPbMax,
  };
}

export interface GroupIntegralSummary {
  surfaceArea: number;
  cellCount: number;
  nodeCount: number;
  scalarMin: number | null;
  scalarMax: number | null;
  scalarMean: number | null;
  surfaceIntegral: number | null;
  vectorSum: [number, number, number] | null;
  vectorSumMag: number | null;
}

/**
 * Computes exact surface area, area-weighted mean, surface integral, min/max, and nodal
 * 3D vector sum (e.g. reaction forces FORC_NODA / RF) on selected Physical Groups.
 */
export function computeGroupSurfaceIntegral(
  points: Float32Array,
  polys: Uint32Array,
  selectedCellIndices: ReadonlySet<number> | null,
  selectedNodeIndices: ReadonlySet<number>,
  scalars: Float32Array,
  association: 'point' | 'cell' | 'gauss' | 'elno' | 'field',
  vectorData?: Float32Array,
  vectorNumComponents = 0
): GroupIntegralSummary {
  let surfaceArea = 0;
  let cellCount = 0;
  let intScalar = 0;
  let sMin = Infinity;
  let sMax = -Infinity;
  const touchedNodes = new Set<number>();

  if (selectedCellIndices && selectedCellIndices.size > 0 && polys.length > 0) {
    let ptr = 0;
    let ci = 0;
    while (ptr < polys.length) {
      const n = polys[ptr++];
      if (n <= 0 || ptr + n > polys.length) break;
      if (selectedCellIndices.has(ci)) {
        cellCount++;
        const i0 = polys[ptr];
        const x0 = points[i0 * 3];
        const y0 = points[i0 * 3 + 1];
        const z0 = points[i0 * 3 + 2];
        let cellArea = 0;
        let cellIntScalar = 0;
        const v0 = association === 'point' && i0 < scalars.length ? scalars[i0] : Number.NaN;
        for (let k = 0; k < n; k++) {
          const pid = polys[ptr + k];
          touchedNodes.add(pid);
          if (association === 'point' && pid < scalars.length && Number.isFinite(scalars[pid])) {
            const v = scalars[pid];
            if (v < sMin) sMin = v;
            if (v > sMax) sMax = v;
          }
          if (k >= 1 && k + 1 < n) {
            const ia = polys[ptr + k];
            const ib = polys[ptr + k + 1];
            const ax = points[ia * 3] - x0;
            const ay = points[ia * 3 + 1] - y0;
            const az = points[ia * 3 + 2] - z0;
            const bx = points[ib * 3] - x0;
            const by = points[ib * 3 + 1] - y0;
            const bz = points[ib * 3 + 2] - z0;
            const cx = ay * bz - az * by;
            const cy = az * bx - ax * bz;
            const cz = ax * by - ay * bx;
            const triArea = 0.5 * Math.hypot(cx, cy, cz);
            cellArea += triArea;
            if (association === 'point' && ia < scalars.length && ib < scalars.length) {
              const va = scalars[ia];
              const vb = scalars[ib];
              if (Number.isFinite(v0) && Number.isFinite(va) && Number.isFinite(vb)) {
                cellIntScalar += ((v0 + va + vb) / 3) * triArea;
              }
            }
          }
        }
        surfaceArea += cellArea;
        if (association === 'point') {
          intScalar += cellIntScalar;
        } else if (ci < scalars.length && Number.isFinite(scalars[ci])) {
          const v = scalars[ci];
          intScalar += v * cellArea;
          if (v < sMin) sMin = v;
          if (v > sMax) sMax = v;
        }
      }
      ptr += n;
      ci++;
    }
  }

  for (const nid of selectedNodeIndices) {
    touchedNodes.add(nid);
  }

  let nodalSum = 0;
  let nodalCnt = 0;
  if (cellCount === 0 && touchedNodes.size > 0 && association === 'point' && scalars.length > 0) {
    for (const nid of touchedNodes) {
      if (nid < scalars.length && Number.isFinite(scalars[nid])) {
        const v = scalars[nid];
        nodalSum += v;
        nodalCnt++;
        if (v < sMin) sMin = v;
        if (v > sMax) sMax = v;
      }
    }
  }

  let vectorSum: [number, number, number] | null = null;
  let vectorSumMag: number | null = null;
  if (vectorData && (vectorNumComponents === 2 || vectorNumComponents === 3) && touchedNodes.size > 0) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let validVecs = 0;
    for (const nid of touchedNodes) {
      const b = nid * vectorNumComponents;
      if (b + vectorNumComponents <= vectorData.length) {
        const vx = vectorData[b];
        const vy = vectorData[b + 1];
        const vz = vectorNumComponents >= 3 ? vectorData[b + 2] : 0;
        if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
          sx += vx;
          sy += vy;
          sz += vz;
          validVecs++;
        }
      }
    }
    if (validVecs > 0) {
      vectorSum = [sx, sy, sz];
      vectorSumMag = Math.hypot(sx, sy, sz);
    }
  }

  const hasScalar = Number.isFinite(sMin) && Number.isFinite(sMax);
  const scalarMean =
    surfaceArea > 0 && hasScalar
      ? intScalar / surfaceArea
      : nodalCnt > 0
        ? nodalSum / nodalCnt
        : null;

  return {
    surfaceArea,
    cellCount,
    nodeCount: touchedNodes.size,
    scalarMin: hasScalar ? sMin : null,
    scalarMax: hasScalar ? sMax : null,
    scalarMean,
    surfaceIntegral: surfaceArea > 0 && hasScalar ? intScalar : null,
    vectorSum,
    vectorSumMag,
  };
}

export type SmeshQualityMetricKey = 'aspectRatio' | 'minAngle' | 'skewness' | 'area';

export interface SmeshMetricSummary {
  min: number;
  mean: number;
  max: number;
  worstCellId: number;
  badCount: number;
  thresholdLabel: string;
}

export interface SmeshQualityReport {
  cellCount: number;
  aspectRatio: SmeshMetricSummary;
  minAngle: SmeshMetricSummary;
  maxAngle: SmeshMetricSummary;
  skewness: SmeshMetricSummary;
  area: SmeshMetricSummary;
  perCell: {
    aspectRatio: Float32Array;
    minAngle: Float32Array;
    skewness: Float32Array;
    area: Float32Array;
  };
}

/**
 * Pure-TS SALOME SMESH-style surface mesh quality controls (Zero-Python):
 * Aspect Ratio (Lmax/Lmin), Min/Max Interior Angle (deg), Equiangular Skewness (0..1), and Face Area.
 */
export function computeSmeshQualityReport(points: Float32Array, polys: Uint32Array): SmeshQualityReport {
  // Count valid polygons first for exact Float32Array allocation
  let cellCount = 0;
  let ptr = 0;
  while (ptr < polys.length) {
    const n = polys[ptr];
    if (n < 3 || ptr + n >= polys.length) break;
    cellCount++;
    ptr += 1 + n;
  }

  const arArr = new Float32Array(cellCount);
  const minAngArr = new Float32Array(cellCount);
  const skewArr = new Float32Array(cellCount);
  const areaArr = new Float32Array(cellCount);

  let arMin = Infinity, arMax = -Infinity, arSum = 0, arWorst = -1, arBad = 0;
  let minAngMin = Infinity, minAngMax = -Infinity, minAngSum = 0, minAngWorst = -1, minAngBad = 0;
  let maxAngMin = Infinity, maxAngMax = -Infinity, maxAngSum = 0, maxAngWorst = -1, maxAngBad = 0;
  let skewMin = Infinity, skewMax = -Infinity, skewSum = 0, skewWorst = -1, skewBad = 0;
  let areaMin = Infinity, areaMax = -Infinity, areaSum = 0, areaWorst = -1, areaBad = 0;

  const RAD2DEG = 180 / Math.PI;
  ptr = 0;
  for (let ci = 0; ci < cellCount; ci++) {
    const n = polys[ptr];
    let minEdge = Infinity;
    let maxEdge = 0;
    let cellMinAng = 180;
    let cellMaxAng = 0;
    let nxSum = 0;
    let nySum = 0;
    let nzSum = 0;
    const i0 = polys[ptr + 1] * 3;
    const x0 = points[i0] ?? 0;
    const y0 = points[i0 + 1] ?? 0;
    const z0 = points[i0 + 2] ?? 0;

    // Pass 1: exact 3D polygon vector area & reference normal (winding-invariant for reflex check)
    for (let k = 1; k + 1 < n; k++) {
      const i1 = polys[ptr + 1 + k] * 3;
      const i2 = polys[ptr + 1 + k + 1] * 3;
      const ax = (points[i1] ?? 0) - x0;
      const ay = (points[i1 + 1] ?? 0) - y0;
      const az = (points[i1 + 2] ?? 0) - z0;
      const bx = (points[i2] ?? 0) - x0;
      const by = (points[i2 + 1] ?? 0) - y0;
      const bz = (points[i2 + 2] ?? 0) - z0;
      nxSum += ay * bz - az * by;
      nySum += az * bx - ax * bz;
      nzSum += ax * by - ay * bx;
    }
    const normalMag = Math.hypot(nxSum, nySum, nzSum);
    const area = 0.5 * normalMag;

    // Pass 2: edge lengths & interior angles (including reflex > 180 deg angles on concave quads/polygons)
    for (let k = 0; k < n; k++) {
      const iPrev = polys[ptr + 1 + ((k + n - 1) % n)] * 3;
      const iCur = polys[ptr + 1 + k] * 3;
      const iNext = polys[ptr + 1 + ((k + 1) % n)] * 3;
      const cx = points[iCur] ?? 0;
      const cy = points[iCur + 1] ?? 0;
      const cz = points[iCur + 2] ?? 0;
      const nx = points[iNext] ?? 0;
      const ny = points[iNext + 1] ?? 0;
      const nz = points[iNext + 2] ?? 0;
      const px = points[iPrev] ?? 0;
      const py = points[iPrev + 1] ?? 0;
      const pz = points[iPrev + 2] ?? 0;

      const ex = nx - cx;
      const ey = ny - cy;
      const ez = nz - cz;
      const edgeLen = Math.hypot(ex, ey, ez);
      if (edgeLen < minEdge) minEdge = edgeLen;
      if (edgeLen > maxEdge) maxEdge = edgeLen;

      const ux = px - cx;
      const uy = py - cy;
      const uz = pz - cz;
      const uLen = Math.hypot(ux, uy, uz);
      if (uLen > 1e-15 && edgeLen > 1e-15) {
        const cosA = Math.max(-1, Math.min(1, (ux * ex + uy * ey + uz * ez) / (uLen * edgeLen)));
        let ang = Math.acos(cosA) * RAD2DEG;
        if (n > 3 && normalMag > 1e-24) {
          const rnx = ey * uz - ez * uy;
          const rny = ez * ux - ex * uz;
          const rnz = ex * uy - ey * ux;
          if (rnx * nxSum + rny * nySum + rnz * nzSum < 0) {
            ang = 360 - ang;
          }
        }
        if (ang < cellMinAng) cellMinAng = ang;
        if (ang > cellMaxAng) cellMaxAng = ang;
      } else {
        cellMinAng = 0;
        cellMaxAng = 180;
      }
    }

    const ar = minEdge > 1e-15 ? maxEdge / minEdge : 1e6;
    const idealAng = ((n - 2) * 180) / n;
    const skew = Math.max(
      0,
      Math.min(
        1,
        Math.max((cellMaxAng - idealAng) / Math.max(1e-6, 180 - idealAng), (idealAng - cellMinAng) / Math.max(1e-6, idealAng))
      )
    );

    arArr[ci] = ar;
    minAngArr[ci] = cellMinAng;
    skewArr[ci] = skew;
    areaArr[ci] = area;

    if (ar < arMin) arMin = ar;
    if (ar > arMax) { arMax = ar; arWorst = ci; }
    arSum += ar;
    if (ar > 5.0) arBad++;

    if (cellMinAng < minAngMin) { minAngMin = cellMinAng; minAngWorst = ci; }
    if (cellMinAng > minAngMax) minAngMax = cellMinAng;
    minAngSum += cellMinAng;
    if (cellMinAng < 20.0) minAngBad++;

    if (cellMaxAng < maxAngMin) maxAngMin = cellMaxAng;
    if (cellMaxAng > maxAngMax) { maxAngMax = cellMaxAng; maxAngWorst = ci; }
    maxAngSum += cellMaxAng;
    if (cellMaxAng > 140.0) maxAngBad++;

    if (skew < skewMin) skewMin = skew;
    if (skew > skewMax) { skewMax = skew; skewWorst = ci; }
    skewSum += skew;
    if (skew > 0.7) skewBad++;

    if (area < areaMin) { areaMin = area; areaWorst = ci; }
    if (area > areaMax) areaMax = area;
    areaSum += area;
    if (area <= 1e-24) areaBad++;

    ptr += 1 + n;
  }

  const mk = (min: number, sum: number, max: number, worstCellId: number, badCount: number, thresholdLabel: string): SmeshMetricSummary => ({
    min: cellCount > 0 ? min : 0,
    mean: cellCount > 0 ? sum / cellCount : 0,
    max: cellCount > 0 ? max : 0,
    worstCellId,
    badCount,
    thresholdLabel,
  });

  return {
    cellCount,
    aspectRatio: mk(arMin, arSum, arMax, arWorst, arBad, '> 5.0'),
    minAngle: mk(minAngMin, minAngSum, minAngMax, minAngWorst, minAngBad, '< 20°'),
    maxAngle: mk(maxAngMin, maxAngSum, maxAngMax, maxAngWorst, maxAngBad, '> 140°'),
    skewness: mk(skewMin, skewSum, skewMax, skewWorst, skewBad, '> 0.70'),
    area: mk(areaMin, areaSum, areaMax, areaWorst, areaBad, '≤ 0'),
    perCell: {
      aspectRatio: arArr,
      minAngle: minAngArr,
      skewness: skewArr,
      area: areaArr,
    },
  };
}



