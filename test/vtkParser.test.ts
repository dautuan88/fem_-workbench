import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import * as zlib from 'node:zlib';
import {
  buildAbaqusCliArgs,
  buildAbaqusTerminateInvocation,
  createDefaultAbaqusExport,
  formatAbaqusCliPreview,
  parseAbaqusExport,
  parseAbaqusMsgDatDiagnostics,
  parseAbaqusStaProgress,
  serializeAbaqusExport,
  validateAbaqusExport,
} from '../src/parsers/abaqusExportParser.js';
import { validateCommText } from '../src/parsers/commValidator.js';
import {
  parseCodeAsterExport,
  parseCodeAsterMessConvergence,
  parseCodeAsterMessDiagnostics,
  serializeCodeAsterExport,
  validateCodeAsterExport,
} from '../src/parsers/exportParser.js';
import { decodeFwb1, decodeFwbAny, encodeFwb1 } from '../src/parsers/fwbCodec.js';
import {
  buildGotoBarHtml,
  buildSmeshInfoTableHtml,
  formatFieldComponentLabel,
} from '../src/webview/colorbarUi.js';
import { buildTechnicalReportExport } from '../src/webview/mediaExport.js';
import {
  computeGroupMasksForStep,
  computeWarpedPointsArray,
  displaySparseId,
  getCellVertices,
  resolveCellIndexByDisplayId,
  resolveNodeIndexByDisplayId,
} from '../src/webview/meshGeometryHelpers.js';
import { parseAbaqusFilText, parseCalculixFrdText } from '../src/parsers/filFrdParser.js';
import {
  normalizeCollapsedAbaqusCell,
  parseAbaqusInpText,
  parseAnsysCdbText,
  resolveAbaqusElementType,
} from '../src/parsers/inpCdbParser.js';
import { decodeMedNames, parseMedRmedBuffer } from '../src/parsers/medParser.js';
import { parseGmshMshBuffer } from '../src/parsers/mshParser.js';
import { buildProprietaryOfflineError } from '../src/parsers/proprietaryHandler.js';
import { buildStandaloneOdbToVtuScript } from '../src/solvers/odbToVtuTemplate.js';
import {
  buildMultiCaseSummaryCsv,
  summarizeNormalizedCase,
  summarizeParsedDatasetForCase,
} from '../src/solvers/multiCaseSummary.js';
import {
  detectFemPythonScript,
  pickNewestGeneratedFemFile,
  snapshotFemOutputDir,
} from '../src/solvers/femScriptDetector.js';
import {
  buildCodeAsterContainerArgs,
  buildContainerCommand,
  discoverAbaqusExecutables,
  discoverAnsysExecutables,
  discoverZsetExecutables,
  expandCommandTemplate,
  getExtraExecutableDirs,
  getStandardAbaqusSearchDirs,
  getStandardAnsysSearchDirs,
  getStandardZsetSearchDirs,
  isAutoAbaqusSetting,
  isAutoAnsysSetting,
  isAutoZsetSetting,
  isImageMatchingSolver,
  isValidContainerImageTag,
  parseDockerImagesOutput,
  rankContainerImagesForSolver,
  resolveAbaqusExecutable,
  resolveAnsysExecutable,
  resolveCodeAsterExecution,
  resolveFenicsxExecution,
  resolveSalomeExecution,
  resolveZsetExecutable,
  RuntimeProbes,
  toWslPath,
} from '../src/solvers/solverRuntimeAdapter.js';
import {
  buildPetscOptionsString,
  createDefaultFenicsxStudioConfig,
  parsePetscMonitorOutput,
} from '../src/parsers/fenicsxPetscParser.js';
import {
  buildAnsysCliArgs,
  createDefaultAnsysExport,
  formatAnsysCliPreview,
  parseAnsysExport,
  parseAnsysMntrProgress,
  parseAnsysOutDiagnostics,
  serializeAnsysExport,
  validateAnsysExport,
} from '../src/parsers/ansysExportParser.js';
import {
  buildZsetCliArgs,
  createDefaultZsetExport,
  formatZsetCliPreview,
  parseZsetExport,
  parseZsetMsgDiagnostics,
  parseZsetMsgProgress,
  serializeZsetExport,
  validateZsetExport,
} from '../src/parsers/zsetExportParser.js';
import { parsePvdEntries, parsePvtuPieces } from '../src/parsers/pvdParser.js';
import { parseXdmfBuffer } from '../src/parsers/xdmfParser.js';
import {
  isZsetInpText,
  parseZsetGeofText,
  parseZsetInpDataset,
  parseZsetUtDataset,
} from '../src/parsers/zsetParser.js';
import {
  computeVonMisesFromBuffer,
  extractSurfaceAndWireframe,
  extractSurfaceAndWireframeFlat,
  mergeParsedGroups,
  mergeParsedTimesteps,
  parseVtkFileBuffer,
  subdivideQuadraticSurfaceFlat,
} from '../src/parsers/vtkParser.js';
import { renderLineProfileSvg } from '../src/webview/charts.js';
import {
  buildShrunkPolysAndPoints,
  buildTechnicalReportCsv,
  chooseDefaultComponent,
  chooseDefaultFieldName,
  computeAsmeStressLinearization,
  computeFieldDifference,
  computeHistogramBins,
  computeMinMaxLocations,
  computeSlicePlaneGeometry,
  computeStressInvariantFromBuffer,
  computeSurfaceTopologyDiagnostics,
  extractTopKTuples,
  getCustomColormapPreset,
  getDiagnosticGuide,
  getTotalMeshNodeCount,
  isGmshDatasetHeader,
  isInternalMetadataField,
  mapPolyDataCellToPolyIndex,
  parseViewBookmark,
  serializeViewBookmark,
} from '../src/webview/caeHelpers.js';
import {
  buildCodeAsterCantileverGeo,
  detectMissingCapabilityKind,
  formatSetupGuideMarkdown,
  formatTerminalInstallCommand,
  getCondaEnvPythonPath,
  getCondaSearchBaseDirs,
  getLocalVenvPaths,
  getOpenSourceSolverInstallPlans,
  isFemPythonSource,
  isFenicsxPythonSource,
  isGmshPythonSource,
  isWindowsStorePythonStub,
  normalizeVtkRelativePath,
  resolveDefaultDockerPlatform,
  resolveMpiExecutable,
  selectViewerBackend,
  shouldFallbackToZeroPythonMed,
  summarizeOperatingStatus,
} from '../src/solvers/onboardingHelpers.js';
import {
  evaluateCalculatorExpression,
  FieldLookupEntry,
  filterPolys,
  filterPolysByThreshold,
  findSurfaceCellsTouchingNodes,
  sampleScalarAlongLine,
} from '../src/webview/filters.js';

function packZlibBlock(buf: Buffer): Buffer {
  const comp = zlib.deflateSync(buf);
  const hdr = Buffer.alloc(16);
  hdr.writeUInt32LE(1, 0);
  hdr.writeUInt32LE(buf.length, 4);
  hdr.writeUInt32LE(buf.length, 8);
  hdr.writeUInt32LE(comp.length, 12);
  return Buffer.concat([hdr, comp]);
}

test('pure-TS VTU ASCII parser extracts outer skin, cell data, and Von Mises', () => {
  const vtu = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="5" NumberOfCells="2">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">
          0 0 0  1 0 0  0 1 0  0 0 1  0 0 -1
        </DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">
          0 1 2 3  0 2 1 4
        </DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">
          4 8
        </DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">
          10 10
        </DataArray>
      </Cells>
      <PointData>
        <DataArray type="Float32" Name="DEPL" NumberOfComponents="3" format="ascii">
          0 0 0  0.1 0 0  0 0.2 0  0 0 0.3  0 0 -0.1
        </DataArray>
      </PointData>
      <CellData>
        <DataArray type="Float32" Name="SIGM" NumberOfComponents="6" ComponentName0="SIXX" ComponentName1="SIYY" ComponentName2="SIZZ" ComponentName3="SIXY" ComponentName4="SIXZ" ComponentName5="SIYZ" format="ascii">
          100 0 0 0 0 0  200 0 0 0 0 0
        </DataArray>
      </CellData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;

  const parsed = parseVtkFileBuffer(new TextEncoder().encode(vtu), 'beam.vtu');
  assert.equal(parsed.format, 'vtu');
  assert.equal(parsed.timesteps.length, 1);
  const ts = parsed.timesteps[0];
  assert.equal(ts.numVolumeCells, 2);
  assert.equal(ts.numSurfaceCells, 6);

  const vmField = ts.fields.find((f) => f.name === 'SIGM_VonMises');
  assert.ok(vmField);
  assert.equal(vmField.provenance, 'derived');
  assert.equal(vmField.data.length, 6);

  // Roundtrip through aligned FWB1 binary wire codec
  const bytes = encodeFwb1(parsed);
  const decoded = decodeFwb1(bytes);
  assert.equal(decoded.header.timesteps.length, 1);
  const pts = decoded.sliceFloat32(decoded.header.timesteps[0].pointsBuffer);
  assert.equal(pts.length, 15);
  assert.equal(pts[3], 1);
});

test('pure-TS VTU appended + vtkZLibDataCompressor parser decodes hexahedron', () => {
  const pts = Buffer.from(
    new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1]).buffer
  );
  const conn = Buffer.from(new Int32Array([0, 1, 2, 3, 4, 5, 6, 7]).buffer);
  const offsets = Buffer.from(new Int32Array([8]).buffer);
  const types = Buffer.from(new Uint8Array([12]).buffer);

  const blocks = [packZlibBlock(pts), packZlibBlock(conn), packZlibBlock(offsets), packZlibBlock(types)];
  const byteOffsets: number[] = [];
  let cur = 0;
  for (const b of blocks) {
    byteOffsets.push(cur);
    cur += b.length;
  }

  const head = Buffer.from(
    `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian" compressor="vtkZLibDataCompressor">
  <UnstructuredGrid>
    <Piece NumberOfPoints="8" NumberOfCells="1">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="appended" offset="${byteOffsets[0]}"/>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="appended" offset="${byteOffsets[1]}"/>
        <DataArray type="Int32" Name="offsets" format="appended" offset="${byteOffsets[2]}"/>
        <DataArray type="UInt8" Name="types" format="appended" offset="${byteOffsets[3]}"/>
      </Cells>
    </Piece>
  </UnstructuredGrid>
  <AppendedData encoding="raw">_`,
    'utf8'
  );
  const tail = Buffer.from('\n  </AppendedData>\n</VTKFile>', 'utf8');
  const full = Buffer.concat([head, ...blocks, tail]);

  const parsed = parseVtkFileBuffer(full, 'hex.vtu');
  assert.equal(parsed.timesteps[0].numVolumeCells, 1);
  assert.equal(parsed.timesteps[0].numSurfaceCells, 6);
});

test('legacy ASCII VTK, PVD parser, and tensor Von Mises ordering', () => {
  const vtk = `# vtk DataFile Version 3.0
Test
ASCII
DATASET POLYDATA
POINTS 3 float
0 0 0
1 0 0
0 1 0
POLYGONS 1 4
3 0 1 2
POINT_DATA 3
VECTORS mode1 float
0 0 1  0 0 2  0 0 3
`;
  const parsed = parseVtkFileBuffer(new TextEncoder().encode(vtk), 'plate.vtk');
  assert.equal(parsed.format, 'vtk');
  assert.equal(parsed.timesteps[0].fields[0].name, 'mode1');

  const pvdEntries = parsePvdEntries(`
    <VTKFile type="Collection">
      <Collection>
        <DataSet timestep="1.0" file="s1.vtu"/>
        <DataSet timestep="0.2" file="s0.vtu"/>
      </Collection>
    </VTKFile>
  `);
  assert.deepEqual(
    pvdEntries.map((e) => e.file),
    ['s0.vtu', 's1.vtu']
  );

  // Pure shear tau_xy = 50 -> sqrt(3) * 50
  const caStress = new Float32Array([0, 0, 0, 50, 0, 0]);
  const vm = computeVonMisesFromBuffer(caStress, 6, ['SIXX', 'SIYY', 'SIZZ', 'SIXY', 'SIXZ', 'SIYZ']);
  assert.ok(Math.abs(vm[0] - Math.sqrt(3) * 50) < 1e-4);

  const skin = extractSurfaceAndWireframe([
    { type: 12, nodes: [0, 1, 2, 3, 4, 5, 6, 7] },
  ]);
  assert.equal(skin.numSurfaceCells, 6);
});

test('Code_Aster .export and .mess parsers extract manifest and diagnostics', () => {
  const exportTxt = `
P mpi_nbcpu 2
P memjeveux 1024
F comm study.comm D 1
F mmed mesh.med D 20
F rmed resultats.rmed R 80
F mess message.mess R 6
`;
  const manifest = parseCodeAsterExport(exportTxt);
  assert.equal(manifest.parameters.mpi_nbcpu, '2');
  assert.equal(manifest.files.length, 4);
  assert.equal(manifest.files[2].path, 'resultats.rmed');

  const messTxt = `
   ! <A> <MODELISA4_9>
   !   Some alarm message on element orientation.
   ! <E> <CALCULEL2_63>
   !   Missing boundary condition on group BASE.
`;
  const diags = parseCodeAsterMessDiagnostics(messTxt);
  assert.equal(diags.length, 2);
  assert.equal(diags[0].severity, 'warning');
  assert.equal(diags[1].severity, 'error');
  assert.ok(diags[1].code.includes('CALCULEL2_63'));

  const serialized = serializeCodeAsterExport(manifest);
  assert.ok(serialized.includes('F rmed resultats.rmed R 80'));
  assert.equal(validateCodeAsterExport(manifest).length, 0);

  // Duplicate logical unit detection
  manifest.files.push({ type: 'libr', path: 'dup.dat', direction: 'D', unit: 80, line: 9 });
  const issues = validateCodeAsterExport(manifest);
  assert.ok(issues.some((i) => i.severity === 'error' && i.message.includes('Duplicate logical unit 80')));

  // .comm pre-run validator catches missing FIN() and UNITE mismatch
  const commIssues = validateCommText(
    "DEBUT()\nMAIL = LIRE_MAILLAGE(UNITE=99)\nMO = AFFE_MODELE(MAILLAGE=UNKNOWN_MESH)",
    new Set([1, 20, 80])
  );
  assert.ok(commIssues.some((i) => i.message.includes('FIN()')));
  assert.ok(commIssues.some((i) => i.message.includes('UNKNOWN_MESH')));
  assert.ok(commIssues.some((i) => i.message.includes('UNITE=99')));
});

test('ParaView Calculator, Threshold, and Plot-Over-Line filters work cleanly', () => {
  const pts = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0]);
  const polys = new Uint32Array([3, 0, 1, 3, 3, 1, 2, 3]);
  const depl = new Float32Array([0, 0, 0, 0.003, 0.004, 0, 0.006, 0.008, 0, 0, 0, 0]);

  const fieldMap = new Map<string, FieldLookupEntry>([
    [
      'DEPL',
      {
        meta: {
          name: 'DEPL',
          association: 'point',
          numComponents: 3,
          componentNames: ['DX', 'DY', 'DZ'],
          unit: 'm',
          provenance: 'raw',
          sourceName: 'DEPL',
          numTuples: 4,
          min: 0,
          max: 0.008,
          magnitudeMin: 0,
          magnitudeMax: 0.01,
          buffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
        },
        raw: depl,
      },
    ],
  ]);

  const calc = evaluateCalculatorExpression('mag(DEPL) * 1000', pts, fieldMap);
  assert.equal(calc.association, 'point');
  assert.ok(Math.abs(calc.values[1] - 5.0) < 1e-4);
  assert.ok(Math.abs(calc.values[2] - 10.0) < 1e-4);

  const calcX = evaluateCalculatorExpression('DEPL_DX * 1000 + coordsX', pts, fieldMap);
  assert.ok(Math.abs(calcX.values[1] - 4.0) < 1e-4);

  const thresh = filterPolysByThreshold(polys, calc.values, 'point', 4.0, 20.0);
  // Cell 0 avg = (0 + 5 + 0)/3 = 1.67 (dropped); Cell 1 avg = (5 + 10 + 0)/3 = 5.0 (kept)
  assert.equal(thresh.keptCellIndices.length, 1);
  assert.equal(thresh.keptCellIndices[0], 1);

  const line = sampleScalarAlongLine(pts, polys, calc.values, 'point', [0, 0, 0], [2, 0, 0], 5);
  assert.equal(line.length, 5);
  assert.ok(Math.abs(line[0].value - 0.0) < 1e-4);
  assert.ok(Math.abs(line[2].value - 5.0) < 1e-4);
  assert.ok(Math.abs(line[4].value - 10.0) < 1e-4);
});

test('CAE helpers handle bookmarks, arbitrary slice normals, Min/Max, histograms, and diagnostics', () => {
  const json = serializeViewBookmark({
    version: 1,
    activeFieldName: 'SIGM_VonMises',
    activeComponent: '0',
    colormapName: 'Viridis (matplotlib)',
    colorBands: 12,
    colorScale: 'log10',
    colorUnit: 'MPa',
    yieldClampEnabled: true,
    yieldLimit: 235,
    autoRange: false,
    customMin: 1,
    customMax: 235,
    globalRangeLocked: true,
    representationMode: 'surface',
    opacity: 0.9,
    bgMode: 'light',
    mousePreset: 'gmsh',
    axesEnabled: false,
    deformEnabled: true,
    deformScale: 15,
    sliceMode: 'clip',
    sliceNormal: [1, 0, 1],
    slicePercent: 25,
    sliceFlip: true,
    camera: { position: [10, 0, 0], focalPoint: [0, 0, 0], viewUp: [0, 0, 1] },
  });
  const bm = parseViewBookmark(json);
  assert.equal(bm.colorBands, 12);
  assert.equal(bm.colorScale, 'log10');
  assert.equal(bm.mousePreset, 'gmsh');
  assert.ok(Math.abs(Math.hypot(...bm.sliceNormal) - 1) < 1e-6);

  const geom = computeSlicePlaneGeometry([0, 2, 0, 2, 0, 2], [1, 0, 1], 50, false);
  assert.ok(Math.abs(geom.origin[0] - 1) < 1e-5 && Math.abs(geom.origin[2] - 1) < 1e-5);
  assert.ok(Math.abs(geom.normal[0] - Math.SQRT1_2) < 1e-5);

  const pts = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 2, 2, 0]);
  const polys = new Uint32Array([3, 0, 1, 2, 3, 1, 3, 2]);
  const pointScalars = new Float32Array([5, 42, -3, 10]);
  const mmPt = computeMinMaxLocations(pts, polys, pointScalars, 'point');
  assert.ok(mmPt && mmPt.minVal === -3 && mmPt.maxVal === 42);
  assert.deepEqual(mmPt?.minPos, [0, 2, 0]);
  assert.deepEqual(mmPt?.maxPos, [2, 0, 0]);

  const cellScalars = new Float32Array([100, 250]);
  const mmCell = computeMinMaxLocations(pts, polys, cellScalars, 'cell');
  assert.ok(mmCell && mmCell.minVal === 100 && mmCell.maxVal === 250);

  const hist = computeHistogramBins(new Float32Array([0.05, 0.15, 0.45, 0.8, 0.95]), 5);
  assert.equal(hist.bins.length, 5);
  assert.equal(hist.badSicnCount, 2);

  const odbGuide = getDiagnosticGuide('Failed to load job.odb', 'SIMULIA Abaqus odbAccess');
  assert.ok(odbGuide && odbGuide.commands.length >= 1);
  const rstGuide = getDiagnosticGuide('Cannot visualize file.rst');
  assert.ok(rstGuide && rstGuide.commands.some((c) => c.code.includes('dpf')));
  assert.equal(getDiagnosticGuide('Normal read error'), null);
});

test('Iteration 1 helpers compute surface topology free edges and shrink meshes with scalar mapping', () => {
  // Open single quad: 4 edges counted once -> 4 free edges, not watertight
  const openPts = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]);
  const openPolys = new Uint32Array([4, 0, 1, 2, 3]);
  const topoOpen = computeSurfaceTopologyDiagnostics(openPts, openPolys);
  assert.equal(topoOpen.freeEdgeCount, 4);
  assert.equal(topoOpen.nonManifoldEdgeCount, 0);
  assert.equal(topoOpen.isWatertight, false);
  assert.equal(topoOpen.freeEdgeLines.length, 12);

  // Closed tetrahedron surface: 4 triangles, every edge shared twice -> 0 free edges, watertight
  const tetPts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const tetPolys = new Uint32Array([3, 0, 2, 1, 3, 0, 1, 3, 3, 1, 2, 3, 3, 2, 0, 3]);
  const topoClosed = computeSurfaceTopologyDiagnostics(tetPts, tetPolys);
  assert.equal(topoClosed.freeEdgeCount, 0);
  assert.equal(topoClosed.nonManifoldEdgeCount, 0);
  assert.equal(topoClosed.isWatertight, true);
  assert.equal(topoClosed.freeEdgeLines.length, 0);

  // Element shrink = 0.8 moves vertices 80% toward centroid and preserves point & cell scalars
  const ptScalars = new Float32Array([10, 20, 30, 40]);
  const shrunkPt = buildShrunkPolysAndPoints(openPts, openPolys, ptScalars, 'point', 0.8);
  assert.equal(shrunkPt.points.length, 12);
  // Centroid = (0.5, 0.5, 0); vertex 0 = (0,0,0) -> (0.5 + 0.8*(0 - 0.5)) = 0.1
  assert.ok(Math.abs(shrunkPt.points[0] - 0.1) < 1e-6);
  assert.ok(Math.abs(shrunkPt.points[1] - 0.1) < 1e-6);
  assert.deepEqual(Array.from(shrunkPt.scalars ?? []), [10, 20, 30, 40]);

  const cellScalars = new Float32Array([99.5]);
  const shrunkCell = buildShrunkPolysAndPoints(openPts, openPolys, cellScalars, 'cell', 0.7);
  assert.equal(shrunkCell.scalars?.length, 1);
  assert.equal(shrunkCell.scalars?.[0], 99.5);
});

test('Loops 2-3: FWBZ decodeFwbAny, INCLUDE/POURSUITE validator, .mess convergence, Diff, Top-K Table, and Orbit LOD', async () => {
  // 1. FWBZ zlib payload roundtrip through async decodeFwbAny (uses DecompressionStream('deflate'))
  const rawVtu = `<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
    <UnstructuredGrid><Piece NumberOfPoints="3" NumberOfCells="1">
      <Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0</DataArray></Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">3</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">5</DataArray>
      </Cells>
    </Piece></UnstructuredGrid></VTKFile>`;
  const fwb1 = encodeFwb1(parseVtkFileBuffer(new TextEncoder().encode(rawVtu), 'tri.vtu'));
  const deflated = zlib.deflateSync(fwb1);
  const fwbz = new Uint8Array(8 + deflated.byteLength);
  fwbz.set(Buffer.from('FWBZ', 'ascii'), 0);
  new DataView(fwbz.buffer).setUint32(4, fwb1.byteLength, true);
  fwbz.set(deflated, 8);
  const decodedZ = await decodeFwbAny(fwbz);
  assert.equal(decodedZ.header.timesteps[0].numPoints, 3);

  // 2. POURSUITE + preloaded INCLUDE concepts prevent false undefined-concept warnings
  const poursuiteIssues = validateCommText(
    "POURSUITE()\nRES2 = CALC_CHAMP(RESULTAT=RES1, CRITERES=('SIEQ_NOEU',))\nFIN()",
    undefined,
    { preloadedConcepts: ['RES1'], isContinuationOrInclude: true }
  );
  assert.equal(poursuiteIssues.length, 0);

  // 3. STAT_NON_LINE .mess convergence table parser
  const messLog = `
   INSTANT DE CALCUL :  2.500000000E-01
   |   1     | 3.10000E-01 | 1.50000E+04 |
   |   2     | 1.20000E-07 | 2.10000E-02 |
   INSTANT DE CALCUL :  5.000000000E-01
   |   1     | 9.50000E-08 | 1.10000E-02 |
  `;
  const convPts = parseCodeAsterMessConvergence(messLog);
  assert.equal(convPts.length, 3);
  assert.ok(Math.abs(convPts[0].instant - 0.25) < 1e-6);
  assert.ok(Math.abs(convPts[2].instant - 0.5) < 1e-6);
  assert.ok(convPts[1].resiRela < 1e-6);

  // 4. Field Diff (B - A), Top-K Extreme Rows, and Orbit LOD cell decimation
  const diff = computeFieldDifference(new Float32Array([10, 20, 30]), new Float32Array([12, 15, 30]));
  assert.deepEqual(Array.from(diff ?? []), [2, -5, 0]);
  assert.equal(computeFieldDifference(new Float32Array([1, 2]), new Float32Array([1])), null);

  const pts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const polys = new Uint32Array([3, 0, 1, 2, 3, 1, 3, 2]);
  const topPts = extractTopKTuples(pts, polys, new Float32Array([5, -40, 12, 8]), 'point', 2);
  assert.equal(topPts.length, 2);
  assert.equal(topPts[0].id, 1);
  assert.equal(topPts[0].value, -40);

  const topCells = extractTopKTuples(pts, polys, new Float32Array([100, 250]), 'cell', 5);
  assert.equal(topCells[0].id, 1);
  assert.ok(Math.abs(topCells[0].xyz[0] - 2 / 3) < 1e-5);
});

test('P1/P2: Gmsh vs FEniCSx detection, Code_Aster cantilever .geo, and lazy PVD deferred timestep encoding', async () => {
  assert.equal(isGmshPythonSource('import gmsh\ngmsh.initialize()'), true);
  assert.equal(isFenicsxPythonSource('import gmsh\ngmsh.initialize()'), false);
  assert.equal(isFenicsxPythonSource('from dolfinx import mesh\nimport ufl'), true);
  assert.equal(isGmshPythonSource('from dolfinx import mesh\nimport ufl'), false);

  const geo = buildCodeAsterCantileverGeo();
  assert.ok(geo.includes('Physical Surface("FACE_L"'));
  assert.ok(geo.includes('Physical Surface("FACE_R"'));
  assert.ok(geo.includes('Physical Volume("SOLID"'));

  const pts0 = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const polys0 = new Uint32Array([3, 0, 1, 2]);
  const lazyFwb = encodeFwb1({
    sourcePath: '/tmp/series.pvd',
    format: 'pvd',
    solverHint: 'fenicsx',
    timesteps: [
      {
        index: 0,
        timeValue: 0,
        label: 't=0',
        points: pts0,
        polys: polys0,
        lines: new Uint32Array(0),
        numSurfaceCells: 1,
        numVolumeCells: 1,
        cellTypesSummary: { TRI: 1 },
        fields: [],
      },
      {
        index: 1,
        timeValue: 1,
        label: 't=1',
        points: new Float32Array(0),
        polys: new Uint32Array(0),
        lines: new Uint32Array(0),
        numSurfaceCells: 1,
        numVolumeCells: 1,
        cellTypesSummary: { TRI: 1 },
        fields: [],
        metadata: { deferred: true },
      },
    ],
  });
  const decoded = await decodeFwbAny(lazyFwb);
  assert.equal(decoded.header.timesteps.length, 2);
  assert.equal(decoded.header.timesteps[1].metadata?.deferred, true);
  assert.equal(decoded.header.timesteps[1].numSurfaceCells, 1);
});

test('DOLFINx VTK_LAGRANGE_HEXAHEDRON (72) and .pvtu piece merge', () => {
  const mkPiece = (dx: number, dz: number) => `<VTKFile type="UnstructuredGrid" version="2.2">
    <UnstructuredGrid><Piece NumberOfPoints="8" NumberOfCells="1">
      <PointData><DataArray type="Float64" Name="DEPL" NumberOfComponents="3" format="ascii">0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${dz} 0 0 ${dz} 0 0 ${dz} 0 0 ${dz}</DataArray></PointData>
      <Points><DataArray type="Float64" NumberOfComponents="3" format="ascii">${dx} 0 0 ${dx + 1} 0 0 ${dx + 1} 1 0 ${dx} 1 0 ${dx} 0 1 ${dx + 1} 0 1 ${dx + 1} 1 1 ${dx} 1 1</DataArray></Points>
      <Cells>
        <DataArray type="Int64" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7</DataArray>
        <DataArray type="Int64" Name="offsets" format="ascii">8</DataArray>
        <DataArray type="Int8" Name="types" format="ascii">72</DataArray>
      </Cells>
    </Piece></UnstructuredGrid></VTKFile>`;

  const ds0 = parseVtkFileBuffer(new TextEncoder().encode(mkPiece(0, -1)), 'p0.vtu');
  const ds1 = parseVtkFileBuffer(new TextEncoder().encode(mkPiece(1, -2)), 'p1.vtu');
  assert.equal(ds0.timesteps[0].numVolumeCells, 1);
  assert.equal(ds0.timesteps[0].numSurfaceCells, 6);

  const pvtuXml = `<VTKFile type="PUnstructuredGrid" version="1.0"><PUnstructuredGrid><Piece Source="p0.vtu"/><Piece Source="p1.vtu"/></PUnstructuredGrid></VTKFile>`;
  assert.deepEqual(parsePvtuPieces(pvtuXml), ['p0.vtu', 'p1.vtu']);

  const merged = mergeParsedTimesteps([ds0.timesteps[0], ds1.timesteps[0]]);
  assert.equal(merged.points.length, 48);
  assert.equal(merged.numVolumeCells, 2);
  assert.equal(merged.numSurfaceCells, 12);
  const depl = merged.fields.find((f) => f.name === 'DEPL');
  assert.ok(depl);
  assert.equal(depl.data.length, 48);
  assert.equal(Math.min(...Array.from(depl.data)), -2);
});

test('Environment onboarding helpers: mode detection, venv paths, error classification, and Setup Guide', async () => {
  // 1. Cross-platform & workspace-less local .venv resolution
  const winPaths = getLocalVenvPaths(undefined, 'C:\\Users\\alice\\extStorage', 'win32');
  assert.equal(winPaths.targetKind, 'global-storage');
  assert.ok(winPaths.pythonExecutable.endsWith('Scripts/python.exe') || winPaths.pythonExecutable.endsWith('Scripts\\python.exe'));

  const posixPaths = getLocalVenvPaths('/tmp/fem-project', '/home/alice/.vscode/storage', 'linux');
  assert.equal(posixPaths.targetKind, 'workspace');
  assert.ok(posixPaths.pythonExecutable.endsWith('/tmp/fem-project/.venv/bin/python'));

  // 2. Missing dependency classification
  assert.equal(detectMissingCapabilityKind("Gmsh Python API ('gmsh') is not installed", '.geo'), 'gmsh');
  assert.equal(detectMissingCapabilityKind("Reading .med/.rmed files requires 'h5py'", '.rmed'), 'h5py');
  assert.equal(detectMissingCapabilityKind("No module named 'dolfinx'", '.py'), 'fenicsx');
  assert.equal(detectMissingCapabilityKind('Code_Aster runner run_aster not found', '.export'), 'code_aster');
  assert.equal(detectMissingCapabilityKind('spawn python3 ENOENT', '.inp'), 'python');

  // 3. Operating status summary across restricted / visualizer / solver states
  const offlineSummary = summarizeOperatingStatus(null, 'auto');
  assert.equal(offlineSummary.modeLabel, 'Visualizer Mode');
  assert.equal(offlineSummary.icon, '$(eye)');
  assert.equal(offlineSummary.pythonCoreReady, false);

  const lockedVisualizer = summarizeOperatingStatus(
    {
      pythonExecutable: '/usr/bin/python3',
      pythonVersion: '3.12.0',
      packages: { numpy: { installed: true, version: '2.0.0' }, h5py: { installed: true, version: '3.11.0' } },
      executables: {},
      fenicsxReady: true,
      mpiReady: true,
      gmshReady: true,
    },
    'visualizer-only'
  );
  assert.equal(lockedVisualizer.modeLabel, 'Visualizer Mode');
  assert.ok(lockedVisualizer.tooltipLines.some((l) => l.includes('locked by user setting')));

  const coreOnly = summarizeOperatingStatus(
    {
      pythonExecutable: '/tmp/venv/bin/python',
      pythonVersion: '3.12.0',
      packages: { numpy: { installed: true, version: '2.0.0' }, h5py: { installed: true, version: '3.11.0' } },
      executables: {},
      fenicsxReady: false,
      mpiReady: false,
      gmshReady: false,
    },
    'auto'
  );
  assert.equal(coreOnly.modeLabel, 'Visualizer + Core');

  const fullSolver = summarizeOperatingStatus(
    {
      pythonExecutable: '/opt/conda/envs/fenicsx/bin/python',
      pythonVersion: '3.12.0',
      packages: { numpy: { installed: true, version: '2.0.0' }, h5py: { installed: false, version: null } },
      executables: { mpirun: '/usr/bin/mpirun' },
      fenicsxReady: true,
      mpiReady: true,
      gmshReady: false,
    },
    'auto',
    { available: true, cmd: 'run_aster', extraArgs: [], source: 'path' }
  );
  assert.equal(fullSolver.modeLabel, 'Solver Ready');
  assert.equal(fullSolver.codeAsterReady, true);

  // 4. Honest Setup Guide Markdown generation (with OS support matrix)
  const guide = formatSetupGuideMarkdown(null, 'visualizer-only');
  assert.ok(guide.includes('FEM Workbench — Environment, Solver & Offline Visualizer Guide'));
  assert.ok(guide.includes('Native on Windows, macOS & Linux'));
  assert.ok(guide.includes('Windows requires WSL2'));
  assert.ok(guide.includes('https://fenicsproject.org/download/'));
  assert.ok(guide.includes('https://code-aster.org/'));
  assert.ok(guide.includes('https://gmsh.info/'));
  assert.ok(guide.includes('Remote - SSH'));

  // 5. Cross-platform Conda paths & backslash relative VTK normalization
  assert.equal(getCondaEnvPythonPath('C:\\Users\\alice\\miniconda3\\envs\\fem', 'win32'), 'C:\\Users\\alice\\miniconda3\\envs\\fem\\python.exe');
  assert.equal(getCondaEnvPythonPath('/opt/anaconda3/envs/fem-dolfinx', 'darwin'), '/opt/anaconda3/envs/fem-dolfinx/bin/python');
  const winBases = getCondaSearchBaseDirs('C:\\Users\\alice', 'win32', {
    LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
    ProgramData: 'C:\\ProgramData',
  });
  assert.ok(winBases.some((b) => b.includes('AppData\\Local\\miniconda3\\envs')));
  assert.ok(winBases.some((b) => b.includes('ProgramData\\anaconda3\\envs')));
  const posixBases = getCondaSearchBaseDirs('/Users/alice', 'darwin', {});
  assert.ok(posixBases.includes('/opt/anaconda3/envs'));
  assert.equal(normalizeVtkRelativePath('results\\step_001.vtu '), 'results/step_001.vtu');

  // 6. FEM Python detection (Gmsh vs FEniCSx separation) & Docker Code_Aster command builder
  assert.equal(isFemPythonSource('import dolfinx\nfrom mpi4py import MPI'), true);
  assert.equal(isFenicsxPythonSource('import dolfinx\nfrom mpi4py import MPI'), true);
  assert.equal(isGmshPythonSource('import dolfinx\nfrom mpi4py import MPI'), false);
  assert.equal(isFemPythonSource('import gmsh\ngmsh.initialize()'), true);
  assert.equal(isGmshPythonSource('import gmsh\ngmsh.initialize()'), true);
  assert.equal(isFenicsxPythonSource('import gmsh\ngmsh.initialize()'), false);
  assert.equal(isFemPythonSource('def add(a, b):\n    return a + b\n'), false);

  assert.equal(resolveDefaultDockerPlatform('darwin', 'arm64', ''), 'linux/amd64');
  assert.equal(resolveDefaultDockerPlatform('linux', 'x64', ''), '');
  assert.equal(resolveDefaultDockerPlatform('darwin', 'arm64', 'linux/arm64'), 'linux/arm64');

  // Sibling MPI executable resolution (macOS/Linux Conda + Windows venv + custom path fallback)
  assert.equal(
    await resolveMpiExecutable(
      '/opt/anaconda3/envs/fem-dolfinx/bin/python',
      'mpirun',
      async (p) => p === '/opt/anaconda3/envs/fem-dolfinx/bin/mpirun',
      'darwin'
    ),
    '/opt/anaconda3/envs/fem-dolfinx/bin/mpirun'
  );
  assert.equal(
    await resolveMpiExecutable(
      'C:\\envs\\fem-dolfinx\\python.exe',
      'mpirun',
      async (p) => p === 'C:\\envs\\fem-dolfinx\\mpiexec.exe',
      'win32'
    ),
    'C:\\envs\\fem-dolfinx\\mpiexec.exe'
  );
  assert.equal(
    await resolveMpiExecutable('/usr/bin/python3', '/custom/bin/mpirun', async () => false, 'linux'),
    '/custom/bin/mpirun'
  );
  assert.equal(
    await resolveMpiExecutable('/usr/bin/python3', 'mpirun', async () => false, 'linux'),
    'mpirun'
  );
  // Custom launchers (e.g. srun/orterun) must not be overridden by sibling mpirun, and bare python3 skips '.' CWD probe
  assert.equal(
    await resolveMpiExecutable(
      '/opt/anaconda3/envs/fem-dolfinx/bin/python',
      'srun',
      async (p) => p === '/opt/anaconda3/envs/fem-dolfinx/bin/mpirun',
      'linux'
    ),
    'srun'
  );
  assert.equal(
    await resolveMpiExecutable('python3', 'mpirun', async () => {
      throw new Error('Should not probe CWD for bare python executable');
    }, 'linux'),
    'mpirun'
  );

  const dockerExec = await resolveCodeAsterExecution(
    {
      runner: 'docker',
      dockerImage: 'local/code-aster:latest',
      dockerPlatform: 'linux/amd64',
      workDir: '/tmp/study',
      targetFile: 'demo.export',
      mode: 'export',
      platform: 'darwin',
      arch: 'arm64',
    },
    {
      commandExists: async (c) => c === 'docker',
      fileExists: async () => false,
      detectSingularityEngine: async () => null,
      detectContainerEngine: async () => 'docker',
      containerImageExists: async () => true,
    }
  );
  assert.equal(dockerExec?.executable, 'docker');
  assert.deepEqual(dockerExec?.args, [
    'run',
    '--rm',
    '--platform',
    'linux/amd64',
    '-v',
    '/tmp/study:/work',
    '-w',
    '/work',
    'local/code-aster:latest',
    ...buildCodeAsterContainerArgs('demo.export'),
  ]);

  const caveExec = await resolveCodeAsterExecution(
    {
      runner: 'auto',
      dockerImage: '',
      dockerPlatform: '',
      workDir: '/tmp/study',
      targetFile: 'study.export',
      mode: 'export',
    },
    {
      commandExists: async (c) => c === 'cave',
      fileExists: async () => false,
      detectSingularityEngine: async () => null,
      detectContainerEngine: async () => null,
      containerImageExists: async () => false,
    }
  );
  assert.equal(caveExec?.executable, 'cave');
  assert.deepEqual(caveExec?.args, ['run', 'study.export']);
});

test('P0 scaling: binary VTU with 150,000 hexes parses without stack overflow, compacts vertices, and min-heap Top-K is exact', () => {
  const nx = 60;
  const ny = 50;
  const nz = 50;
  const numPts = (nx + 1) * (ny + 1) * (nz + 1); // 158,661
  const numCells = nx * ny * nz; // 150,000
  const strideX = (ny + 1) * (nz + 1);
  const strideY = nz + 1;

  const pts = new Float32Array(numPts * 3);
  const depl = new Float32Array(numPts * 3);
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      for (let k = 0; k <= nz; k++) {
        const pid = i * strideX + j * strideY + k;
        pts[pid * 3] = i;
        pts[pid * 3 + 1] = j;
        pts[pid * 3 + 2] = k;
        depl[pid * 3] = i * 0.01;
      }
    }
  }

  const conn = new Int32Array(numCells * 8);
  const offsets = new Int32Array(numCells);
  const types = new Uint8Array(numCells);
  const cellPress = new Float32Array(numCells);
  let cIdx = 0;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = 0; k < nz; k++) {
        const n0 = i * strideX + j * strideY + k;
        const base = cIdx * 8;
        conn[base] = n0;
        conn[base + 1] = n0 + strideX;
        conn[base + 2] = n0 + strideX + strideY;
        conn[base + 3] = n0 + strideY;
        conn[base + 4] = n0 + 1;
        conn[base + 5] = n0 + strideX + 1;
        conn[base + 6] = n0 + strideX + strideY + 1;
        conn[base + 7] = n0 + strideY + 1;
        offsets[cIdx] = (cIdx + 1) * 8;
        types[cIdx] = 12;
        cellPress[cIdx] = i + j * 0.1;
        cIdx++;
      }
    }
  }

  const wrapBlock = (typed: ArrayBufferView): Buffer => {
    const body = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(body.length, 0);
    return Buffer.concat([hdr, body]);
  };

  const blocks = [
    wrapBlock(pts),
    wrapBlock(depl),
    wrapBlock(conn),
    wrapBlock(offsets),
    wrapBlock(types),
    wrapBlock(cellPress),
  ];
  const byteOffsets: number[] = [];
  let cursor = 0;
  for (const b of blocks) {
    byteOffsets.push(cursor);
    cursor += b.length;
  }

  const head = Buffer.from(
    `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="${numPts}" NumberOfCells="${numCells}">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="appended" offset="${byteOffsets[0]}"/>
      </Points>
      <PointData>
        <DataArray type="Float32" Name="DEPL" NumberOfComponents="3" format="appended" offset="${byteOffsets[1]}"/>
      </PointData>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="appended" offset="${byteOffsets[2]}"/>
        <DataArray type="Int32" Name="offsets" format="appended" offset="${byteOffsets[3]}"/>
        <DataArray type="UInt8" Name="types" format="appended" offset="${byteOffsets[4]}"/>
      </Cells>
      <CellData>
        <DataArray type="Float32" Name="Pressure" NumberOfComponents="1" format="appended" offset="${byteOffsets[5]}"/>
      </CellData>
    </Piece>
  </UnstructuredGrid>
  <AppendedData encoding="raw">_`,
    'utf8'
  );
  const tail = Buffer.from('\n  </AppendedData>\n</VTKFile>', 'utf8');
  const fullBuf = Buffer.concat([head, ...blocks, tail]);

  const parsed = parseVtkFileBuffer(fullBuf, 'grid_150k.vtu');
  const ts = parsed.timesteps[0];
  assert.equal(ts.numVolumeCells, 150000);
  // 2*(60*50 + 60*50 + 50*50) = 17,000 boundary quads
  assert.equal(ts.numSurfaceCells, 17000);
  // Boundary vertices on 60x50x50 closed quad shell (Euler V = F + 2): 17,002 of 158,661
  assert.equal(ts.points.length / 3, 17002);
  assert.equal(ts.metadata?.uncompactedNumPoints, 158661);
  const deplField = ts.fields.find((f) => f.name === 'DEPL');
  assert.ok(deplField);
  assert.equal(deplField.data.length / 3, 17002);
  const pressField = ts.fields.find((f) => f.name === 'Pressure');
  assert.ok(pressField);
  assert.equal(pressField.data.length, 17000);

  // Verify watertight topology on 17,000-quad skin
  const topo = computeSurfaceTopologyDiagnostics(ts.points, ts.polys);
  assert.equal(topo.isWatertight, true);
  assert.equal(topo.freeEdgeCount, 0);

  // Verify min-heap Top-K matches exact top 25 on 100k scalars
  const nScalars = 100000;
  const bigPts = new Float32Array(nScalars * 3);
  const bigSca = new Float32Array(nScalars);
  for (let i = 0; i < nScalars; i++) {
    bigPts[i * 3] = i;
    bigSca[i] = i === 4242 ? -9999 : (i % 97) * 0.5;
  }
  bigSca[77777] = 5000;
  const top25 = extractTopKTuples(bigPts, new Uint32Array(0), bigSca, 'point', 25);
  assert.equal(top25.length, 25);
  assert.equal(top25[0].id, 4242);
  assert.equal(top25[0].value, -9999);
  assert.equal(top25[1].id, 77777);
  assert.equal(top25[1].value, 5000);
});

test('REX regression: 2D/3D skin dedup, PVTU Point+Cell same-name fields, and SIEQ/metadata defaults', () => {
  const deduped = extractSurfaceAndWireframe([
    { type: 12, nodes: [0, 1, 2, 3, 4, 5, 6, 7] },
    { type: 9, nodes: [0, 1, 2, 3] },
  ]);
  assert.equal(deduped.numVolumeCells, 1);
  assert.equal(deduped.numSurfaceCells, 6);

  const mkPart = (ptOffset: number) => ({
    index: 0,
    timeValue: 0,
    label: 'p',
    points: new Float32Array([ptOffset, 0, 0, ptOffset + 1, 0, 0, ptOffset, 1, 0]),
    polys: new Uint32Array([3, 0, 1, 2]),
    lines: new Uint32Array(0),
    numVolumeCells: 0,
    numSurfaceCells: 1,
    cellTypesSummary: { VTK_TRIANGLE: 1 },
    fields: [
      {
        name: 'vtkGhostType',
        association: 'point' as const,
        numComponents: 1,
        componentNames: ['C0'],
        unit: '',
        provenance: 'raw' as const,
        data: new Float32Array([0, 0, 0]),
      },
      {
        name: 'vtkGhostType',
        association: 'cell' as const,
        numComponents: 1,
        componentNames: ['C0'],
        unit: '',
        provenance: 'raw' as const,
        data: new Float32Array([1]),
      },
    ],
  });
  const merged = mergeParsedTimesteps([mkPart(0), mkPart(2)]);
  assert.equal(merged.fields.filter((f) => f.name === 'vtkGhostType' && f.association === 'point').length, 1);
  assert.equal(merged.fields.filter((f) => f.name === 'vtkGhostType' && f.association === 'cell').length, 1);
  assert.deepEqual(
    Array.from(merged.fields.find((f) => f.association === 'cell')!.data),
    [1, 1]
  );

  assert.equal(
    chooseDefaultComponent({ name: 'r_ep2___SIEQ_NOEU', numComponents: 17, componentNames: ['VMIS', 'TRESCA', 'PRIN_1'] }),
    '0'
  );
  assert.equal(
    chooseDefaultComponent({ name: 'RESU____SIGM_NOEU', numComponents: 6, componentNames: ['SIXX', 'SIYY', 'SIZZ', 'SIXY', 'SIXZ', 'SIYZ'] }),
    '__von_mises__'
  );
  assert.equal(
    chooseDefaultComponent({ name: 'DEPL', numComponents: 3, componentNames: ['DX', 'DY', 'DZ'] }),
    '__magnitude__'
  );
  assert.equal(isInternalMetadataField('vtkOriginalPointIds'), true);
  assert.equal(isInternalMetadataField('MED_ElementFamily'), true);
  assert.equal(isInternalMetadataField('Temperature_K'), false);

  // PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20) + MODELE = AFFE_MODELE(...) must validate cleanly with 0 issues
  const exportManifest = parseCodeAsterExport(
    'F comm code_aster_demo.comm D 1\nF dat mesh.msh D 19\nF rmed resultats.rmed R 80\nF mess code_aster_demo.mess R 6\n'
  );
  const expUnits = new Set(exportManifest.files.map((f) => f.unit));
  const preGmshComm = [
    "DEBUT(LANG='FR')",
    'PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20)',
    "MAIL = LIRE_MAILLAGE(FORMAT='ASTER', UNITE=20)",
    "MODELE = AFFE_MODELE(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', PHENOMENE='MECANIQUE', MODELISATION='3D'))",
    "IMPR_RESU(FORMAT='MED', UNITE=80, RESU=_F(MAILLAGE=MAIL))",
    'FIN()',
  ].join('\n');
  assert.deepEqual(validateCommText(preGmshComm, expUnits), []);

  // Missing UNITE_GMSH (not in .export) or LIRE_MAILLAGE before PRE_GMSH must still report error
  const badGmshIssues = validateCommText(
    "DEBUT()\nPRE_GMSH(UNITE_GMSH=99, UNITE_MAILLAGE=20)\nMAIL = LIRE_MAILLAGE(FORMAT='ASTER', UNITE=20)\nFIN()\n",
    expUnits
  );
  assert.ok(badGmshIssues.some((iss) => iss.severity === 'error' && iss.message.includes('UNITE_GMSH=99')));

  // REX regression: bundled examples/code_aster_demo.export references mesh.msh, so examples/mesh.geo with FACE_L/FACE_R must ship in repo
  const exDir = path.join(process.cwd(), 'examples');
  const meshGeo = fs.readFileSync(path.join(exDir, 'mesh.geo'), 'utf8');
  const demoComm = fs.readFileSync(path.join(exDir, 'code_aster_demo.comm'), 'utf8');
  assert.ok(meshGeo.includes('FACE_L') && meshGeo.includes('FACE_R') && meshGeo.includes('SOLID'));
  assert.ok(demoComm.includes("'FACE_L'") && demoComm.includes("'FACE_R'"));
});

test('REX regression (v0.1.4): ParaView Rainbow RGB stops and multi-group + threshold filtering', () => {
  const rainbow = getCustomColormapPreset('Blue to Red Rainbow');
  assert.ok(rainbow, 'Expected calibrated Blue to Red Rainbow preset');
  assert.equal(rainbow.ColorSpace, 'RGB');
  assert.equal(rainbow.RGBPoints.length, 20);
  // Stop 0.25 -> cyan (0, 1, 1), stop 0.5 -> green (0, 1, 0) [never magenta], stop 0.75 -> yellow (1, 1, 0)
  assert.deepEqual(rainbow.RGBPoints.slice(4, 16), [0.25, 0, 1, 1, 0.5, 0, 1, 0, 0.75, 1, 1, 0]);

  const turbo = getCustomColormapPreset('Turbo');
  assert.ok(turbo && turbo.RGBPoints.length === 17 * 4);

  // Multi-select union across non-contiguous cell groups + independent scalar threshold
  const polys = new Uint32Array([3, 0, 1, 2, 3, 1, 2, 3, 3, 2, 3, 4, 3, 4, 5, 6]);
  const cellScalars = new Float32Array([10, 50, 90, 20]);
  const allowedUnion = new Set<number>([0, 2, 3]);
  const filtered = filterPolys(polys, allowedUnion, {
    scalars: cellScalars,
    association: 'cell',
    minVal: 15,
    maxVal: 100,
  });
  assert.deepEqual(Array.from(filtered.keptCellIndices), [2, 3]);

  const touching = findSurfaceCellsTouchingNodes(polys, [4]);
  assert.deepEqual(Array.from(touching).sort(), [2, 3]);
});

test('REX regression (v0.1.5): Pure-TS VTU/PVTU extracts & merges Node+Element+Line groups with compaction', () => {
  // Include 6 unused interior vertices (points 9..14) so vertex compaction (<85%) genuinely runs
  const taggedVtu = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="16" NumberOfCells="3">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">
          0 0 0  1 0 0  1 1 0  0 1 0  0 0 1  1 0 1  1 1 1  0 1 1
          0.5 0.5 0.5  5 5 5  9 9 9  9 9 9  9 9 9  9 9 9  9 9 9  9 9 9
        </DataArray>
      </Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7  0 1 2 3 4 5 6 8  0 1</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">8 16 18</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">12 12 3</DataArray>
      </Cells>
      <PointData>
        <DataArray type="Int32" Name="NSET_LOAD" format="ascii">0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 0</DataArray>
      </PointData>
      <CellData>
        <DataArray type="Int32" Name="CellEntityIds" format="ascii">10 10 30</DataArray>
      </CellData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;
  const parsed = parseVtkFileBuffer(Buffer.from(taggedVtu, 'utf8'), 'sample_tagged.vtu');
  assert.ok((parsed.timesteps[0].metadata?.uncompactedNumPoints ?? 0) === 16, 'Expected vertex compaction to trigger');
  const groups = parsed.groups ?? [];
  const nset = groups.find((g) => g.name === 'LOAD');
  const line = groups.find((g) => g.name === 'CellEntityIds_30');
  const elem = groups.find((g) => g.name === 'CellEntityIds_10');
  assert.ok(nset && nset.kind === 'node' && nset.nodeIndices?.length === 1);
  const remappedNodeIdx = nset.nodeIndices![0];
  assert.equal(parsed.timesteps[0].points[remappedNodeIdx * 3], 5);
  assert.ok(line && line.kind === 'line' && line.lineSegments?.length === 3 && line.count === 1);
  assert.ok(elem && elem.kind === 'element' && (elem.surfaceCellIndices?.length ?? 0) > 0);

  // Multi-rank PVTU group merger must shift piece 1 surface/point indices and emit Rank/Piece PART groups
  const mergedGrps = mergeParsedGroups([
    { ts: parsed.timesteps[0], groups: parsed.groups, label: 'rank_0' },
    { ts: parsed.timesteps[0], groups: parsed.groups, label: 'rank_1' },
  ]);
  const r0 = mergedGrps.find((g) => g.category === 'PART' && g.name === 'rank_0');
  const r1 = mergedGrps.find((g) => g.category === 'PART' && g.name === 'rank_1');
  const mergedNset = mergedGrps.find((g) => g.name === 'LOAD');
  assert.ok(r0 && r1 && r1.surfaceCellIndices![0] === parsed.timesteps[0].numSurfaceCells);
  assert.equal(mergedNset?.nodeIndices?.length, 2);

  // Cantilever VTU (zero explicit tags) exposes compact Feature_Edges + Feature_Nodes without bloat Exterior_Surface
  const cantBytes = fs.readFileSync(path.join(process.cwd(), 'examples', 'cantilever_beam.vtu'));
  const cantParsed = parseVtkFileBuffer(cantBytes, 'cantilever_beam.vtu');
  const cantGroups = cantParsed.groups ?? [];
  assert.equal(cantGroups.some((g) => g.name === 'Exterior_Surface'), false);
  assert.equal(cantGroups.some((g) => g.kind === 'line'), true);
  assert.equal(cantGroups.some((g) => g.kind === 'node'), true);
});

test('Compatibility hardening (v0.1.6): WebGL/VDI, Python < 3.10, and Linux libGLU diagnostic guides', () => {
  const webgl = getDiagnosticGuide('WebGL context unavailable on host/VDI GPU driver', 'webgl2 null');
  assert.ok(webgl && /WebGL 3D Context Unavailable/i.test(webgl.title));
  assert.ok(webgl.commands.some((c) => c.code.includes('--use-angle=swiftshader')));
  assert.ok(webgl.commands.some((c) => c.code.includes('--ignore-gpu-blocklist')));

  const pyFloor = getDiagnosticGuide('FEM Workbench Python backend requires Python >= 3.10 (detected 3.9.18).');
  assert.ok(pyFloor && /Python >= 3\.10 Runtime Required/i.test(pyFloor.title));

  const libGlu = getDiagnosticGuide('ImportError: libGLU.so.1: cannot open shared object file: No such file or directory');
  assert.ok(libGlu && /Missing Linux System Graphics Libraries/i.test(libGlu.title));
  assert.ok(libGlu.commands.some((c) => c.code.includes('libglu1-mesa')));
});

test('REX v0.1.12: IGES/IGS detection in isGmshDatasetHeader and vtkPolyData cell offset mapping', () => {
  assert.equal(isGmshDatasetHeader({ solverHint: 'cad', format: 'iges' }), true);
  assert.equal(isGmshDatasetHeader({ solverHint: 'cad', format: 'igs' }), true);
  assert.equal(isGmshDatasetHeader({ solverHint: 'abaqus', format: 'inp' }), false);

  assert.equal(mapPolyDataCellToPolyIndex(1081, 0, 160), 921);
  assert.equal(mapPolyDataCellToPolyIndex(159, 0, 160), -1);
  assert.equal(mapPolyDataCellToPolyIndex(5, 2, 3), 0);
  assert.equal(mapPolyDataCellToPolyIndex(-1, 0, 0), -1);
});

test('Zero-Python MED/RMED WASM reader parses mesh, FAS groups, NOEU/ELNO/ELGA fields, Von Mises, and fallback guard', async () => {
  assert.equal(shouldFallbackToZeroPythonMed('Error: spawn python3 ENOENT', '.rmed'), true);
  assert.equal(shouldFallbackToZeroPythonMed("ImportError: No module named 'h5py'", '.med'), true);
  assert.equal(shouldFallbackToZeroPythonMed('Python >= 3.10 is required', '.rmed'), true);
  assert.equal(shouldFallbackToZeroPythonMed('Error: spawn python3 ENOENT', '.inp'), false);
  assert.equal(shouldFallbackToZeroPythonMed('Corrupt file header', '.rmed'), false);

  const { default: h5wasm } = await import('h5wasm');
  const mod = await h5wasm.ready;
  const tmpMed = `/unit_test_zero_py_${Date.now()}.rmed`;
  let medBytes: Uint8Array;
  try {
    const f = new h5wasm.File(tmpMed, 'w');
    const ens = f.create_group('ENS_MAA');
    const mesh = ens.create_group('PIPE');
    mesh.create_attribute('ESP', 3, null, '<i4');
    const noe = mesh.create_group('NOE');
    // 4 nodes in ILC=1 non-interlaced layout: X=[0,1,0,0], Y=[0,0,1,0], Z=[0,0,0,1]
    const coo = noe.create_dataset({
      name: 'COO',
      data: new Float64Array([0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      dtype: '<f8',
    });
    coo.create_attribute('ILC', 1, null, '<i4');
    coo.create_attribute('NBR', 4, null, '<i4');
    noe.create_dataset({ name: 'FAM', data: new Int32Array([1, 0, 0, 0]), dtype: '<i4' });

    const mai = mesh.create_group('MAI');
    // 1x TE4 (cells [0]), 1x TR3 on bottom face [0,2,1] (tests partner inheritance!), 1x SE2 crack front [0,1]
    const te4 = mai.create_group('TE4');
    const te4Nod = te4.create_dataset({ name: 'NOD', data: new Int32Array([1, 2, 3, 4]), dtype: '<i4' });
    te4Nod.create_attribute('ILC', 0, null, '<i4');
    te4.create_dataset({ name: 'FAM', data: new Int32Array([-1]), dtype: '<i4' });

    const tr3 = mai.create_group('TR3');
    const tr3Nod = tr3.create_dataset({ name: 'NOD', data: new Int32Array([1, 3, 2]), dtype: '<i4' });
    tr3Nod.create_attribute('ILC', 0, null, '<i4');
    tr3.create_dataset({ name: 'FAM', data: new Int32Array([-2]), dtype: '<i4' });

    const se2 = mai.create_group('SE2');
    const se2Nod = se2.create_dataset({ name: 'NOD', data: new Int32Array([1, 2]), dtype: '<i4' });
    se2Nod.create_attribute('ILC', 0, null, '<i4');
    se2.create_dataset({ name: 'FAM', data: new Int32Array([-3]), dtype: '<i4' });

    const fas = f.create_group('FAS').create_group('PIPE');
    const fNoe = fas.create_group('NOEUD').create_group('FIX');
    fNoe.create_attribute('NUM', 1, null, '<i4');
    fNoe.create_group('GRO').create_dataset({
      name: 'NOM',
      data: new Uint8Array(Buffer.from('PIN_NODE'.padEnd(80, '\0'), 'ascii')),
      shape: [1, 80],
      dtype: '<B',
    });

    const fEle = fas.create_group('ELEME');
    const gBody = fEle.create_group('F_BODY');
    gBody.create_attribute('NUM', -1, null, '<i4');
    gBody.create_group('GRO').create_dataset({
      name: 'NOM',
      data: new Uint8Array(Buffer.from('VOL_BODY'.padEnd(80, '\0'), 'ascii')),
      shape: [1, 80],
      dtype: '<B',
    });
    const gLine = fEle.create_group('F_LINE');
    gLine.create_attribute('NUM', -3, null, '<i4');
    gLine.create_group('GRO').create_dataset({
      name: 'NOM',
      data: new Uint8Array(Buffer.from('CRACK_FRONT'.padEnd(80, '\0'), 'ascii')),
      shape: [1, 80],
      dtype: '<B',
    });

    const cha = f.create_group('CHA');
    const fDepl = cha.create_group('DEPL');
    fDepl.create_attribute('NCO', 3, null, '<i4');
    fDepl.create_attribute(
      'NOM',
      'DX              DY              DZ              ',
      null,
      'S48'
    );
    const s1 = fDepl.create_group('0000000000000000000100000000000000000001');
    s1.create_attribute('NDT', 1, null, '<i4');
    s1.create_attribute('PDT', 0.25, null, '<f8');
    const noeP = s1.create_group('NOE').create_group('MED_NO_PROFILE_INTERNAL');
    noeP.create_attribute('NBR', 4, null, '<i4');
    noeP.create_dataset({
      name: 'CO',
      data: new Float64Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2]),
      dtype: '<f8',
    }).create_attribute('ILC', 0, null, '<i4');

    const fSigm = cha.create_group('SIGM_ELNO');
    fSigm.create_attribute('NCO', 6, null, '<i4');
    fSigm.create_attribute(
      'NOM',
      'SIXX            SIYY            SIZZ            SIXY            SIXZ            SIYZ            ',
      null,
      'S96'
    );
    const sigStep = fSigm.create_group('0000000000000000000100000000000000000001');
    sigStep.create_attribute('NDT', 1, null, '<i4');
    sigStep.create_attribute('PDT', 0.25, null, '<f8');
    const sigSub = sigStep.create_group('NOE.TE4').create_group('MED_NO_PROFILE_INTERNAL');
    sigSub.create_attribute('NBR', 1, null, '<i4');
    sigSub.create_attribute('NGA', 4, null, '<i4');
    // Uniaxial SIZZ=100 at all 4 element nodes -> VMIS = 100
    sigSub.create_dataset({
      name: 'CO',
      data: new Float64Array([
        0, 0, 100, 0, 0, 0,
        0, 0, 100, 0, 0, 0,
        0, 0, 100, 0, 0, 0,
        0, 0, 100, 0, 0, 0,
      ]),
      dtype: '<f8',
    }).create_attribute('ILC', 0, null, '<i4');

    const fElga = cha.create_group('ENER_ELGA');
    fElga.create_attribute('NCO', 1, null, '<i4');
    fElga.create_attribute('NOM', 'TOTALE          ', null, 'S16');
    const eStep = fElga.create_group('0000000000000000000100000000000000000001');
    eStep.create_attribute('NDT', 1, null, '<i4');
    eStep.create_attribute('PDT', 0.25, null, '<f8');
    const eSub = eStep.create_group('MAI.TE4').create_group('MED_NO_PROFILE_INTERNAL');
    eSub.create_attribute('NBR', 1, null, '<i4');
    eSub.create_attribute('NGA', 4, null, '<i4');
    eSub.create_dataset({ name: 'CO', data: new Float64Array([10, 20, 30, 40]), dtype: '<f8' });

    f.close();
    medBytes = mod.FS.readFile(tmpMed);
  } finally {
    try { mod.FS.unlink(tmpMed); } catch {}
  }

  assert.deepEqual(decodeMedNames('DX              DY              ', 16), ['DX', 'DY']);

  const parsed = await parseMedRmedBuffer(medBytes, 'synthetic_zero_py.rmed');
  assert.equal(parsed.format, 'rmed');
  assert.equal(parsed.solverHint, 'code_aster');
  assert.equal(parsed.timesteps.length, 1);

  const ts = parsed.timesteps[0];
  assert.equal(ts.points.length, 12);
  assert.equal(ts.numVolumeCells, 1);
  assert.equal(ts.numSurfaceCells, 4);
  assert.ok(ts.lines.length >= 3);

  const depl = ts.fields.find((x) => x.name === 'DEPL');
  assert.ok(depl && depl.association === 'point' && depl.numComponents === 3);
  assert.equal(depl.data[3], 1);

  const sigNoeu = ts.fields.find((x) => x.name === 'SIGM_ELNO_NOEU');
  assert.ok(sigNoeu && sigNoeu.provenance === 'extrapolated');
  assert.ok(Math.abs(sigNoeu.data[2] - 100) < 1e-4);

  const vmis = ts.fields.find((x) => x.name === 'SIGM_ELNO_VMIS');
  assert.ok(vmis && vmis.provenance === 'derived');
  // Every boundary triangle (including TR3 partner) should inherit VMIS = 100
  for (const val of vmis.data) {
    assert.ok(Math.abs(val - 100) < 1e-3, `Expected inherited VMIS=100 on all faces, got ${val}`);
  }

  const clouds = (ts.metadata?.elgaClouds as Record<string, { numPoints: number; values: number[] }>) ?? {};
  assert.ok(clouds['ENER_ELGA'] && clouds['ENER_ELGA'].numPoints === 4);

  const pinGrp = (parsed.groups ?? []).find((g) => g.name === 'PIN_NODE');
  const bodyGrp = (parsed.groups ?? []).find((g) => g.name === 'VOL_BODY');
  const lineGrp = (parsed.groups ?? []).find((g) => g.name === 'CRACK_FRONT');
  assert.ok(pinGrp && pinGrp.kind === 'node' && pinGrp.nodeIndices?.length === 1);
  assert.ok(bodyGrp && bodyGrp.kind === 'element' && (bodyGrp.surfaceCellIndices?.length ?? 0) === 4);
  assert.ok(lineGrp && lineGrp.kind === 'line' && lineGrp.lineSegments?.length === 3);

  const roundtrip = decodeFwb1(encodeFwb1(parsed));
  assert.equal(roundtrip.header.timesteps[0].numPoints, 4);
  const encodedClouds = roundtrip.header.timesteps[0].metadata?.elgaClouds as Record<
    string,
    { pointsBuffer?: { byteLength: number }; valuesBuffer?: { byteLength: number }; points?: unknown }
  >;
  assert.ok(encodedClouds?.['ENER_ELGA']?.pointsBuffer?.byteLength === 48);
  assert.ok(encodedClouds?.['ENER_ELGA']?.valuesBuffer?.byteLength === 16);
  assert.equal(encodedClouds?.['ENER_ELGA']?.points, undefined, 'elgaClouds must use binary buffers, not JSON arrays');

  // Verify 4-component 2D/axisymmetric Von Mises tensor fix (no OOB/NaN!)
  const vm2d = computeVonMisesFromBuffer(
    new Float32Array([100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0]),
    4,
    ['SIXX', 'SIYY', 'SIZZ', 'SIXY'],
    'code_aster'
  );
  assert.equal(vm2d.length, 3);
  for (let vi = 0; vi < 3; vi++) {
    assert.ok(Math.abs(vm2d[vi] - 100) < 1e-4, `Expected 100 on 4-component 2D Von Mises, got ${vm2d[vi]}`);
  }

  // Verify invalid HDF5 magic signature throws clean error before calling libhdf5 WASM
  await assert.rejects(
    () => parseMedRmedBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), 'corrupt.rmed'),
    /missing standard HDF5 signature/i
  );

  // If external PIPE_V2 .rmed is present on disk, verify real-world Zero-Python load parity + surface compaction (~1.9 MB)
  const pipeRmed = '/Volumes/AnhTuanDAU/Mesh_pipe_fissure/canalisation_fissuree/v2/results/PIPE_V2_X65_GIRTH_epfm_results.rmed';
  if (fs.existsSync(pipeRmed)) {
    const t0 = performance.now();
    const pipeParsed = await parseMedRmedBuffer(fs.readFileSync(pipeRmed), pipeRmed);
    const dtMs = performance.now() - t0;
    assert.equal(pipeParsed.timesteps[0].points.length / 3, 12826);
    assert.equal(pipeParsed.timesteps[0].metadata?.uncompactedNumPoints, 66265);
    assert.equal(pipeParsed.timesteps[0].numSurfaceCells, 4307);
    assert.equal(pipeParsed.timesteps[0].numVolumeCells, 15492);
    assert.equal((pipeParsed.groups ?? []).length, 27);
    assert.ok(pipeParsed.timesteps[0].fields.some((fld) => fld.name === 'r_ep_pw_DEPL'));
    assert.ok(pipeParsed.timesteps[0].fields.some((fld) => fld.name === 'r_ep_pw_SIGM_NOEU'));
    const fwbBytes = encodeFwb1(pipeParsed);
    assert.ok(fwbBytes.byteLength < 2_200_000, `Expected compacted PIPE_V2 FWB1 < 2.2MB, got ${fwbBytes.byteLength}`);
    assert.ok(dtMs < 5000, `Expected Zero-Python PIPE_V2 RMED parse under 5s, got ${dtMs.toFixed(1)}ms`);
  }
});

test('Zero-Python pre-existing file readers: Abaqus .inp, ANSYS .cdb, Gmsh .msh, XDMF+HDF5, and .odb diagnostics', async () => {
  const inpPath = path.join(process.cwd(), 'examples', 'abaqus_bracket.inp');
  const inpParsed = await parseAbaqusInpText(fs.readFileSync(inpPath, 'utf8'), inpPath);
  assert.equal(inpParsed.format, 'inp');
  assert.equal(inpParsed.timesteps[0].numVolumeCells, 4);
  assert.equal(inpParsed.timesteps[0].numSurfaceCells, 20);
  assert.ok(((inpParsed.metadata?.bcMarkers as unknown[])?.length ?? 0) > 0);
  assert.ok(((inpParsed.metadata?.loadMarkers as unknown[])?.length ?? 0) > 0);
  assert.ok(inpParsed.timesteps[0].fields.some((f) => f.name === 'Quality_SICN'));

  const cdbPath = path.join(process.cwd(), 'examples', 'ansys_beam.cdb');
  const cdbParsed = parseAnsysCdbText(fs.readFileSync(cdbPath, 'utf8'), cdbPath);
  assert.equal(cdbParsed.format, 'cdb');
  assert.equal(cdbParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(cdbParsed.timesteps[0].numSurfaceCells, 6);
  assert.ok(cdbParsed.timesteps[0].fields.some((f) => f.name === 'ANSYS_MatID'));

  const mshAscii = [
    '$MeshFormat',
    '4.1 0 8',
    '$EndMeshFormat',
    '$PhysicalNames',
    '1',
    '3 7 "VOL_ALL"',
    '$EndPhysicalNames',
    '$Entities',
    '0 0 0 1',
    '1 0 0 0 1 1 1 1 7',
    '$EndEntities',
    '$Nodes',
    '1 4 1 4',
    '3 1 0 4',
    '1',
    '2',
    '3',
    '4',
    '0 0 0',
    '1 0 0',
    '0 1 0',
    '0 0 1',
    '$EndNodes',
    '$Elements',
    '1 1 1 1',
    '3 1 4 1',
    '1 1 2 3 4',
    '$EndElements',
  ].join('\n');
  const mshParsed = parseGmshMshBuffer(Buffer.from(mshAscii, 'utf8'), 'unit.msh');
  assert.equal(mshParsed.format, 'msh');
  assert.equal(mshParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(mshParsed.timesteps[0].numSurfaceCells, 4);
  assert.ok(mshParsed.groups?.some((g) => g.name === 'VOL_ALL' && (g.surfaceCellIndices?.length ?? 0) === 4));

  const { default: h5wasm } = await import('h5wasm');
  const h5Mod = await h5wasm.ready;
  const h5Mem = `/xdmf_unit_${Date.now()}.h5`;
  let h5Bytes: Uint8Array;
  try {
    const hf = new h5wasm.File(h5Mem, 'w');
    const meshGrp = hf.create_group('Mesh');
    meshGrp.create_dataset({
      name: 'geometry',
      data: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      shape: [3, 3],
      dtype: '<f8',
    });
    meshGrp.create_dataset({
      name: 'topology',
      data: new Int32Array([0, 1, 2]),
      shape: [1, 3],
      dtype: '<i4',
    });
    hf.create_group('Func').create_dataset({
      name: 'u',
      data: new Float64Array([0, 0, 1, 0, 0, 2, 0, 0, 3]),
      shape: [3, 3],
      dtype: '<f8',
    });
    hf.close();
    h5Bytes = h5Mod.FS.readFile(h5Mem);
  } finally {
    try { h5Mod.FS.unlink(h5Mem); } catch {}
  }
  const xdmfXml = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="M" GridType="Uniform"><Time Value="0.5"/><Topology TopologyType="Triangle" NumberOfElements="1"><DataItem Format="HDF" Dimensions="1 3">data.h5:/Mesh/topology</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="HDF" Dimensions="3 3">data.h5:/Mesh/geometry</DataItem></Geometry><Attribute Name="u" AttributeType="Vector" Center="Node"><DataItem Format="HDF" Dimensions="3 3">data.h5:/Func/u</DataItem></Attribute></Grid></Domain></Xdmf>`;
  const xdmfParsed = await parseXdmfBuffer(Buffer.from(xdmfXml, 'utf8'), 'unit.xdmf', async () => h5Bytes);
  assert.equal(xdmfParsed.format, 'xdmf');
  assert.equal(xdmfParsed.timesteps[0].timeValue, 0.5);
  assert.equal(xdmfParsed.timesteps[0].numSurfaceCells, 1);
  assert.equal(xdmfParsed.timesteps[0].fields[0].data[8], 3);

  const odbDiag = await buildProprietaryOfflineError(path.join(process.cwd(), 'examples', 'fake.odb'), '');
  assert.equal(typeof odbDiag.canInvokePythonBridge, 'boolean');
  assert.ok(odbDiag.canInvokePythonBridge || /\.odb/i.test(odbDiag.errorMessage));
});

test('Zero-Python D1-D5 regressions: binary v4.1 $Entities, numeric group sort, dangling nodes/unknown types, and XDMF unknown topology', async () => {
  // Build a genuine binary Gmsh v4.1 buffer with $Entities (1 volume tag=1, physTag=10; 1 face tag=1, physTag=2)
  const parts: Buffer[] = [];
  const pushStr = (s: string) => parts.push(Buffer.from(s, 'ascii'));
  const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };
  const u64 = (v: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
  const f64 = (...vals: number[]) => {
    const b = Buffer.alloc(vals.length * 8);
    vals.forEach((v, idx) => b.writeDoubleLE(v, idx * 8));
    return b;
  };

  pushStr('$MeshFormat\n4.1 1 8\n');
  parts.push(u32(1));
  pushStr('\n$EndMeshFormat\n');
  pushStr('$PhysicalNames\n2\n2 10 "FACE_TEN"\n2 2 "FACE_TWO"\n$EndPhysicalNames\n');
  pushStr('$Entities\n');
  // 0 pts, 0 curves, 2 surfaces, 1 volume
  parts.push(u64(0), u64(0), u64(2), u64(1));
  // Surface 1 -> phys 10, 0 bounding curves
  parts.push(u32(1), f64(0, 0, 0, 1, 1, 0), u64(1), u32(10), u64(0));
  // Surface 2 -> phys 2, 0 bounding curves
  parts.push(u32(2), f64(0, 0, 0, 1, 1, 0), u64(1), u32(2), u64(0));
  // Volume 1 -> phys 10 (no volume phys name, exercises surface phys matching), 0 bounding surfaces
  parts.push(u32(1), f64(0, 0, 0, 1, 1, 1), u64(0), u64(0));
  pushStr('\n$EndEntities\n');
  pushStr('$Nodes\n');
  parts.push(u64(1), u64(4), u64(1), u64(4));
  parts.push(u32(3), u32(1), u32(0), u64(4));
  parts.push(u64(1), u64(2), u64(3), u64(4));
  parts.push(f64(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1));
  pushStr('\n$EndNodes\n');
  pushStr('$Elements\n');
  // 3 blocks: surf1 tri (1 elem), surf2 tri (1 elem), vol1 tet (1 elem)
  parts.push(u64(3), u64(3), u64(1), u64(3));
  parts.push(u32(2), u32(1), u32(2), u64(1), u64(1), u64(1), u64(2), u64(3));
  parts.push(u32(2), u32(2), u32(2), u64(1), u64(2), u64(1), u64(2), u64(4));
  parts.push(u32(3), u32(1), u32(4), u64(1), u64(3), u64(1), u64(2), u64(3), u64(4));
  pushStr('\n$EndElements\n');

  const binParsed = parseGmshMshBuffer(Buffer.concat(parts), 'bin_v4.msh');
  assert.equal(binParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(binParsed.timesteps[0].numSurfaceCells, 4);
  // D2: numeric sort puts tag 2 ("FACE_TWO") before tag 10 ("FACE_TEN"), and D1 populates both counts = 1
  assert.deepEqual(
    (binParsed.groups ?? []).map((g) => [g.name, g.count]),
    [
      ['FACE_TWO', 1],
      ['FACE_TEN', 1],
    ]
  );

  // D3 + D4: dangling node reference and unsupported element type emit warnings instead of silently corrupting
  const warnMsh = [
    '$MeshFormat', '2.2 0 8', '$EndMeshFormat',
    '$Nodes', '3', '1 0 0 0', '2 1 0 0', '3 0 1 0', '$EndNodes',
    '$Elements', '2',
    '1 2 2 1 1 1 2 999',
    '2 99 2 1 1 1 2 3',
    '$EndElements',
  ].join('\n');
  const warnParsed = parseGmshMshBuffer(Buffer.from(warnMsh, 'utf8'), 'warn.msh');
  assert.ok((warnParsed.warnings ?? []).some((w) => /undefined node id/i.test(w)));
  assert.ok((warnParsed.warnings ?? []).some((w) => /unsupported Gmsh element/i.test(w)));

  // D5: unknown XDMF TopologyType rejects clearly instead of silently misinterpreting as Triangle
  const badXdmf = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="M" GridType="Uniform"><Topology TopologyType="UnknownPoly_99" NumberOfElements="1"><DataItem Format="XML" Dimensions="1 3">0 1 2</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="3 3">0 0 0 1 0 0 0 1 0</DataItem></Geometry></Grid></Domain></Xdmf>`;
  await assert.rejects(
    () => parseXdmfBuffer(Buffer.from(badXdmf, 'utf8'), 'bad.xdmf', async () => new Uint8Array(0)),
    /Unsupported XDMF TopologyType/i
  );
});

test('v0.2.1 element coverage matrix: Abaqus, ANSYS, VTK higher-order/strip, Gmsh, XDMF, MED', async () => {
  // 1. Abaqus resolveAbaqusElementType across 0D/1D/2D/3D families & suffixes
  const abqExpect: Array<[string, number]> = [
    ['MASS', 1], ['ROTARYI', 1], ['SPRING1', 1],
    ['B21', 3], ['B31OS', 3], ['B33', 3], ['PIPE31', 3], ['T3D2T', 3], ['CONN3D2', 3], ['SPRINGA', 3],
    ['B22', 21], ['B32H', 21], ['PIPE32', 21], ['T3D3', 21], ['SAX2', 21],
    ['S3RT', 5], ['STRI3', 5], ['M3D3', 5], ['R3D3', 5], ['CPS3', 5], ['CPE3H', 5], ['CAX3T', 5], ['DC2D3', 5],
    ['S4R5', 9], ['M3D4R', 9], ['R3D4', 9], ['CPE4RHT', 9], ['CPEG4I', 9], ['CAX4RP', 9], ['COH2D4', 9], ['SFM3D4R', 9],
    ['STRI65', 22], ['CPE6M', 22], ['CAX6MT', 22], ['M3D6', 22],
    ['S8R5', 23], ['CPE8RHT', 23], ['CAX8RP', 23], ['M3D8R', 23], ['DC2D8', 23],
    ['S9R5', 28], ['M3D9R', 28],
    ['C3D4T', 10], ['DC3D4', 10], ['AC3D4', 10],
    ['C3D5', 14], ['C3D6', 13], ['SC6R', 13], ['COH3D6', 13],
    ['C3D8RT', 12], ['C3D8RH', 12], ['C3D8I', 12], ['SC8R', 12], ['COH3D8', 12], ['DC3D8', 12], ['CIN3D8', 12],
    ['C3D10MT', 24], ['C3D10HS', 24], ['C3D13', 27], ['C3D15', 26], ['C3D20RT', 25], ['C3D27', 29],
  ];
  for (const [etype, expectedVtk] of abqExpect) {
    const resolved = resolveAbaqusElementType(etype);
    assert.ok(resolved, `Abaqus ${etype} should resolve`);
    assert.equal(resolved[0], expectedVtk, `Abaqus ${etype} should map to VTK ${expectedVtk}`);
  }
  assert.deepEqual(resolveAbaqusElementType('COH2D4P'), [9, 6]);
  assert.deepEqual(resolveAbaqusElementType('COH3D6P'), [13, 9]);
  assert.deepEqual(resolveAbaqusElementType('COH3D8P'), [12, 12]);
  assert.equal(resolveAbaqusElementType('C3D42'), null);

  // 2. Full multi-family Abaqus .inp deck (0D + 1D + 2D + 3D including C3D8RT, C3D10MT, C3D13, C3D27, SC8R, S9R5, COH3D8, B31OS, PIPE31, MASS)
  const nodes27: string[] = [];
  for (let i = 1; i <= 27; i++) {
    const x = (i - 1) % 3;
    const y = Math.floor((i - 1) / 3) % 3;
    const z = Math.floor((i - 1) / 9);
    nodes27.push(`${i}, ${x}.0, ${y}.0, ${z}.0`);
  }
  const abqDeck = [
    '*HEADING',
    'Multi-family element matrix test',
    '*NODE',
    ...nodes27,
    '*ELEMENT, TYPE=MASS, ELSET=E_MASS',
    '1, 1',
    '*ELEMENT, TYPE=B31OS, ELSET=E_BEAM',
    '2, 1, 2',
    '*ELEMENT, TYPE=PIPE31, ELSET=E_PIPE',
    '3, 2, 3',
    '*ELEMENT, TYPE=CONN3D2, ELSET=E_CONN',
    '4, 1, 4',
    '*ELEMENT, TYPE=S4R5, ELSET=E_SHELL4',
    '5, 1, 2, 5, 4',
    '*ELEMENT, TYPE=S9R5, ELSET=E_SHELL9',
    '6, 1, 3, 9, 7, 2, 6, 8, 4, 5',
    '*ELEMENT, TYPE=M3D4R, ELSET=E_MEMB',
    '7, 4, 5, 8, 7',
    '*ELEMENT, TYPE=R3D3, ELSET=E_RIGID',
    '8, 1, 2, 4',
    '*ELEMENT, TYPE=CPE4RHT, ELSET=E_CPE',
    '9, 2, 3, 6, 5',
    '*ELEMENT, TYPE=COH2D4, ELSET=E_COH2D',
    '10, 5, 6, 9, 8',
    '*ELEMENT, TYPE=C3D8RT, ELSET=E_HEX8',
    '11, 1, 2, 5, 4, 10, 11, 14, 13',
    '*ELEMENT, TYPE=SC8R, ELSET=E_CSHELL',
    '12, 2, 3, 6, 5, 11, 12, 15, 14',
    '*ELEMENT, TYPE=COH3D8, ELSET=E_COH3D',
    '13, 4, 5, 8, 7, 13, 14, 17, 16',
    '*ELEMENT, TYPE=C3D10MT, ELSET=E_TET10',
    '14, 1, 3, 7, 19, 2, 5, 4, 10, 11, 13',
    '*ELEMENT, TYPE=C3D13, ELSET=E_PYR13',
    '15, 1, 3, 9, 7, 23, 2, 6, 8, 4, 10, 12, 18, 16',
    '*ELEMENT, TYPE=C3D27, ELSET=E_HEX27',
    '16, 1, 3, 9, 7, 19, 21, 27, 25, 2, 6, 8, 4, 20, 24, 26, 22, 10, 12, 18, 16, 5, 23, 11, 15, 17, 13, 14',
  ].join('\n');
  const abqParsed = await parseAbaqusInpText(abqDeck, 'matrix.inp');
  const abqTotalCells = Object.values(abqParsed.timesteps[0].cellTypesSummary).reduce((a, b) => a + b, 0);
  assert.equal(abqTotalCells, 16);
  assert.equal(abqParsed.timesteps[0].numVolumeCells, 6);
  assert.ok(abqParsed.timesteps[0].numSurfaceCells > 10);
  assert.ok((abqParsed.warnings ?? []).every((w) => !/unsupported/i.test(w)));

  // 3. ANSYS .cdb with MASS21, BEAM189, PLANE183, SOLID186 (20-node hex)
  const cdbLines = [
    '/PREP7',
    'ET,1,21',
    'ET,2,189',
    'ET,3,183',
    'ET,4,186',
    'NBLOCK,3',
    '(1i8,3e20.13)',
    ...Array.from({ length: 20 }, (_, i) => {
      const id = i + 1;
      const x = i % 3;
      const y = Math.floor(i / 3) % 3;
      const z = Math.floor(i / 9);
      return `${String(id).padStart(8)}${x.toFixed(13).padStart(20)}${y.toFixed(13).padStart(20)}${z.toFixed(13).padStart(20)}`;
    }),
    '-1',
    'EBLOCK,19,SOLID',
    '(19i8)',
    ...[
      [1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 1, 1],
      [1, 2, 1, 1, 0, 0, 0, 0, 3, 0, 2, 1, 2, 3],
      [1, 3, 1, 1, 0, 0, 0, 0, 8, 0, 3, 1, 2, 5, 4, 6, 7, 8, 9],
      [1, 4, 1, 1, 0, 0, 0, 0, 20, 0, 4, 1, 2, 5, 4, 10, 11, 14, 13],
      [6, 7, 8, 9, 12, 15, 16, 17, 18, 19, 20, 3],
    ].map((row) => row.map((v) => String(v).padStart(8)).join('')),
    '-1',
  ].join('\n');
  const cdbParsed = parseAnsysCdbText(cdbLines, 'matrix.cdb');
  const cdbTotalCells = Object.values(cdbParsed.timesteps[0].cellTypesSummary).reduce((a, b) => a + b, 0);
  assert.equal(cdbTotalCells, 4);
  assert.equal(cdbParsed.timesteps[0].numVolumeCells, 1);
  assert.ok(cdbParsed.timesteps[0].numSurfaceCells >= 6);

  // 4. VTK .vtu with VTK_TRIANGLE_STRIP (6), BIQUADRATIC_QUAD (28), TRIQUADRATIC_HEX (29), BIQUAD_WEDGE (32), BIQUAD_TRI (34), CUBIC_LINE (35)
  const pts27 = [];
  for (let i = 0; i < 27; i++) pts27.push(i % 3, Math.floor(i / 3) % 3, Math.floor(i / 9));
  const vtuCells = [
    [0, 1, 3, 4, 6], // type 6 (triangle strip -> 3 tris)
    [0, 2, 8, 6, 1, 5, 7, 3, 4], // type 28 (biquad quad -> 1 quad)
    [0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14, 16, 12, 13], // type 29 (triquad hex -> 6 quads)
    [0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15, 10, 14, 12], // type 32 (biquad wedge -> 5 faces)
    [0, 2, 6, 1, 4, 3, 5], // type 34 (biquad tri -> 1 tri)
    [0, 1, 2, 3], // type 35 (cubic line -> 1 edge)
  ];
  const connFlat = vtuCells.flat();
  const offsets: number[] = [];
  let acc = 0;
  for (const c of vtuCells) { acc += c.length; offsets.push(acc); }
  const vtuXml = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="27" NumberOfCells="6">
      <Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">${pts27.join(' ')}</DataArray></Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">${connFlat.join(' ')}</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">${offsets.join(' ')}</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">6 28 29 32 34 35</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;
  const vtuParsed = parseVtkFileBuffer(Buffer.from(vtuXml, 'utf8'), 'higher_order.vtu');
  const vtuTotalCells = Object.values(vtuParsed.timesteps[0].cellTypesSummary).reduce((a, b) => a + b, 0);
  assert.equal(vtuTotalCells, 6);
  assert.equal(vtuParsed.timesteps[0].numVolumeCells, 2);
  // 3 (strip) + 7 (hex27 + wedge18 non-shared faces) + non-coincident 2D faces >= 10
  assert.ok(vtuParsed.timesteps[0].numSurfaceCells >= 10);
  assert.ok(vtuParsed.timesteps[0].lines.length > 0);

  // 5. Gmsh .msh v2.2 with higher-order types 10 (quad9), 12 (hex27), 13 (prism18), 21 (tri10), 26 (cubic line)
  const mshNodes = Array.from({ length: 27 }, (_, i) => `${i + 1} ${i % 3} ${Math.floor(i / 3) % 3} ${Math.floor(i / 9)}`);
  const mshHigher = [
    '$MeshFormat', '2.2 0 8', '$EndMeshFormat',
    '$Nodes', '27', ...mshNodes, '$EndNodes',
    '$Elements', '5',
    '1 26 2 1 1 1 2 3 4',
    '2 10 2 1 1 1 3 9 7 2 6 8 4 5',
    '3 21 2 1 1 1 3 7 2 5 4 6 8 9 10',
    '4 13 2 1 1 1 3 7 19 21 25 2 5 4 20 23 22 10 12 16 11 14 13',
    '5 12 2 1 1 1 3 9 7 19 21 27 25 2 6 8 4 20 24 26 22 10 12 18 16 5 23 11 15 17 13 14',
    '$EndElements',
  ].join('\n');
  const mshParsed = parseGmshMshBuffer(Buffer.from(mshHigher, 'utf8'), 'higher.msh');
  assert.equal(mshParsed.timesteps[0].numVolumeCells, 2); // 3D max_dim keeps hex27 + prism18
  assert.equal(mshParsed.timesteps[0].numSurfaceCells, 7);
  assert.ok((mshParsed.warnings ?? []).every((w) => !/unsupported/i.test(w)));

  // 6. XDMF with Hexahedron_27 & real Mixed stream (codes 35=Quad9, 39=Pyr13, 40=Wedge15, 41=Wedge18, 49=Hex24, 50=Hex27)
  const xdmfHex27 = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="H27" GridType="Uniform"><Topology TopologyType="Hexahedron_27" NumberOfElements="1"><DataItem Format="XML" Dimensions="1 27">0 2 8 6 18 20 26 24 1 5 7 3 19 23 25 21 9 11 17 15 4 22 10 14 16 12 13</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="27 3">${pts27.join(' ')}</DataItem></Geometry></Grid></Domain></Xdmf>`;
  const xdmfParsed = await parseXdmfBuffer(Buffer.from(xdmfHex27, 'utf8'), 'h27.xdmf', async () => new Uint8Array(0));
  assert.equal(xdmfParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(xdmfParsed.timesteps[0].numSurfaceCells, 6);

  const mixedStream = [
    35, 0, 2, 8, 6, 1, 5, 7, 3, 4,
    39, 0, 2, 8, 6, 22, 1, 5, 7, 3, 9, 11, 17, 15,
    40, 0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15,
    41, 0, 2, 6, 18, 20, 24, 1, 4, 3, 19, 22, 21, 9, 11, 15, 10, 14, 12,
    49, 0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14,
    50, 0, 2, 8, 6, 18, 20, 26, 24, 1, 5, 7, 3, 19, 23, 25, 21, 9, 11, 17, 15, 4, 22, 10, 14, 16, 12, 13,
  ];
  const xdmfMixed = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="MIX" GridType="Uniform"><Topology TopologyType="Mixed" NumberOfElements="6"><DataItem Format="XML" Dimensions="${mixedStream.length}">${mixedStream.join(' ')}</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="27 3">${pts27.join(' ')}</DataItem></Geometry></Grid></Domain></Xdmf>`;
  const xdmfMixedParsed = await parseXdmfBuffer(Buffer.from(xdmfMixed, 'utf8'), 'mixed.xdmf', async () => new Uint8Array(0));
  const xdmfMixedTotal = Object.values(xdmfMixedParsed.timesteps[0].cellTypesSummary).reduce((a, b) => a + b, 0);
  assert.equal(xdmfMixedTotal, 6);
  assert.equal(xdmfMixedParsed.timesteps[0].numVolumeCells, 5);
});

test('v0.2.2 Kaizen: Abaqus collapsed cells (C3D8->wedge/pyr/tet, S4->tri) and zero-copy XDMF typed arrays', async () => {
  assert.deepEqual(normalizeCollapsedAbaqusCell(12, [1, 2, 3, 3, 5, 6, 7, 7]), [13, [1, 2, 3, 5, 6, 7]]);
  assert.deepEqual(normalizeCollapsedAbaqusCell(12, [1, 2, 3, 4, 5, 5, 5, 5]), [14, [1, 2, 3, 4, 5]]);
  assert.deepEqual(normalizeCollapsedAbaqusCell(12, [1, 2, 3, 3, 5, 5, 5, 5]), [10, [1, 2, 3, 5]]);
  assert.deepEqual(normalizeCollapsedAbaqusCell(9, [1, 2, 3, 3]), [5, [1, 2, 3]]);

  const collapsedDeck = [
    '*NODE',
    '1, 0.0, 0.0, 0.0',
    '2, 1.0, 0.0, 0.0',
    '3, 0.0, 1.0, 0.0',
    '4, 1.0, 1.0, 0.0',
    '5, 0.0, 0.0, 1.0',
    '6, 1.0, 0.0, 1.0',
    '7, 0.0, 1.0, 1.0',
    '*ELEMENT, TYPE=C3D8R, ELSET=E_WEDGE',
    '1, 1, 2, 3, 3, 5, 6, 7, 7',
    '*ELEMENT, TYPE=C3D8, ELSET=E_PYR',
    '2, 1, 2, 4, 3, 5, 5, 5, 5',
    '*ELEMENT, TYPE=S4R, ELSET=E_TRI',
    '3, 5, 6, 7, 7',
  ].join('\n');
  const parsed = await parseAbaqusInpText(collapsedDeck, 'collapsed.inp');
  assert.equal(parsed.timesteps[0].cellTypesSummary.VTK_WEDGE, 1);
  assert.equal(parsed.timesteps[0].cellTypesSummary.VTK_PYRAMID, 1);
  assert.equal(parsed.timesteps[0].cellTypesSummary.VTK_TRIANGLE, 1);
  assert.equal(parsed.timesteps[0].cellTypesSummary.VTK_HEXAHEDRON, undefined);
  assert.equal(parsed.timesteps[0].cellTypesSummary.VTK_QUAD, undefined);

  // Zero-copy typed-array XDMF verification on 2D XY + scalar Attribute
  const xdmf2d = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="G2D" GridType="Uniform"><Topology TopologyType="Triangle" NumberOfElements="2"><DataItem Format="XML" NumberType="Int" Dimensions="2 3">0 1 2 1 3 2</DataItem></Topology><Geometry GeometryType="XY"><DataItem Format="XML" NumberType="Float" Dimensions="4 2">0 0 1 0 0 1 1 1</DataItem></Geometry><Attribute Name="Temp" AttributeType="Scalar" Center="Node"><DataItem Format="XML" Dimensions="4">10 20 30 40</DataItem></Attribute></Grid></Domain></Xdmf>`;
  const xParsed = await parseXdmfBuffer(Buffer.from(xdmf2d, 'utf8'), 'g2d.xdmf', async () => new Uint8Array(0));
  assert.equal(xParsed.timesteps[0].numSurfaceCells, 2);
  assert.ok(xParsed.timesteps[0].points instanceof Float32Array);
  assert.equal(xParsed.timesteps[0].fields.find((f) => f.name === 'Temp')?.data.length, 4);

  // Field REX (v0.2.2): Abaqus TYPE =U1 (*USER ELEMENT & undeclared U2), multi-line *ELEMENT,\n TYPE = CPE8R, Fortran D exponents, and collapsed crack-tip CPE8R
  const rexDeck = [
    '*USER ELEMENT, NODES=8, TYPE=U1, COORDINATES=2',
    '1, 2',
    '*NODE',
    '1, 0.0D+00, 0.0D+00',
    '2, 2.0D+00, 0.0D+00',
    '3, 2.0D+00, 2.0D+00',
    '4, 0.0D+00, 2.0D+00',
    '5, 1.0D+00, 0.0D+00',
    '6, 2.0D+00, 1.0D+00',
    '7, 1.0D+00, 2.0D+00',
    '8, 0.0D+00, 1.0D+00',
    '9, 4.0D+00, 0.0D+00',
    '10, 4.0D+00, 2.0D+00',
    '11, 3.0D+00, 0.0D+00',
    '12, 4.0D+00, 1.0D+00',
    '13, 3.0D+00, 2.0D+00',
    '*ELEMENT, TYPE =U1, ELSET=E_USER1',
    '1, 1, 2, 3, 4, 5, 6, 7, 8',
    '*ELEMENT, TYPE = U2, ELSET=E_USER2',
    '2, 2, 9, 10, 3',
    '*ELEMENT,',
    ' TYPE = CPE8R, ELSET=E_CPE8R',
    '3, 2, 9, 10, 3, 11, 12, 13, 6',
    '4, 1, 2, 3, 1, 5, 6, 7, 1',
    '*MATERIAL, NAME=STEEL',
    '*ELASTIC',
    '2.1D+05, 3.0D-01',
    '*CLOAD',
    '2, 1, 1.0D+03',
  ].join('\n');
  const rexParsed = await parseAbaqusInpText(rexDeck, 'rex_u1_cpe8r.inp');
  const rexTotal = Object.values(rexParsed.timesteps[0].cellTypesSummary).reduce((a, b) => a + b, 0);
  assert.equal(rexTotal, 4);
  assert.equal(rexParsed.timesteps[0].cellTypesSummary.VTK_QUADRATIC_QUAD, 2); // U1 (8-node 2D) + CPE8R
  assert.equal(rexParsed.timesteps[0].cellTypesSummary.VTK_QUAD, 1); // undeclared 4-node 2D U2
  assert.equal(rexParsed.timesteps[0].cellTypesSummary.VTK_TRIANGLE, 1); // collapsed crack-tip CPE8R
  const rexLoads = (rexParsed.metadata?.loadMarkers as Array<{ vector: number[] }>) ?? [];
  assert.equal(rexLoads.length, 1);
  assert.equal(rexLoads[0].vector[0], 1000);
  const rexMats = (rexParsed.metadata?.materials as Array<{ E: number; nu: number }>) ?? [];
  assert.equal(rexMats[0]?.E, 210000);
  assert.ok((rexParsed.warnings ?? []).every((w) => !/unsupported|skipped/i.test(w)));
});

test('v0.2.3 100% coverage: Abaqus GK/DCC/MAX/PC3D, non-canonical pyramid apex, VTK_POLYHEDRON (42), Gmsh order-4, XDMF Polygon/Polyhedron', async () => {
  // 1. Abaqus specialized families & non-canonical collapsed hex->pyramid apex ordering
  const specMap: Array<[string, [number, number]]> = [
    ['GK3D6', [13, 6]], ['GK3D8', [12, 8]], ['GK3D12M', [26, 12]], ['GK3D18', [25, 18]],
    ['GKPS4', [9, 4]], ['GKPS6', [9, 6]], ['GK3D6L', [9, 6]], ['GK3D2', [3, 2]],
    ['DCC3D8', [12, 8]], ['DCC2D4', [9, 4]], ['DCC1D2', [3, 2]],
    ['MAX1', [3, 2]], ['MAX2', [21, 3]], ['MGAX1', [3, 2]], ['SFMAX2', [21, 3]],
    ['PC3D', [1, 1]], ['CCL12', [12, 12]],
  ];
  for (const [etype, expected] of specMap) {
    assert.deepEqual(resolveAbaqusElementType(etype), expected, `Abaqus ${etype}`);
  }
  assert.deepEqual(normalizeCollapsedAbaqusCell(12, [5, 5, 5, 5, 1, 2, 3, 4]), [14, [1, 2, 3, 4, 5]]);

  // 2. VTK_POLYHEDRON (42): 2 adjacent cube polyhedra sharing 1 internal face (6+6-2 = 10 outer faces)
  const polyPts = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
    2, 0, 0, 2, 1, 0, 2, 0, 1, 2, 1, 1,
  ];
  const cell0Faces = [6, 4, 0, 3, 2, 1, 4, 4, 5, 6, 7, 4, 0, 1, 5, 4, 4, 1, 2, 6, 5, 4, 2, 3, 7, 6, 4, 3, 0, 4, 7];
  const cell1Faces = [6, 4, 1, 2, 9, 8, 4, 5, 10, 11, 6, 4, 1, 8, 10, 5, 4, 8, 9, 11, 10, 4, 9, 2, 6, 11, 4, 2, 1, 5, 6];
  const allFaces = [...cell0Faces, ...cell1Faces];
  const vtuPoly = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="12" NumberOfCells="2">
      <Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">${polyPts.join(' ')}</DataArray></Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7 1 8 9 2 5 10 11 6</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">8 16</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">42 42</DataArray>
        <DataArray type="Int32" Name="faces" format="ascii">${allFaces.join(' ')}</DataArray>
        <DataArray type="Int32" Name="faceoffsets" format="ascii">${cell0Faces.length} ${allFaces.length}</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;
  const parsedPoly = parseVtkFileBuffer(Buffer.from(vtuPoly, 'utf8'), 'polyhedra.vtu');
  assert.equal(parsedPoly.timesteps[0].numVolumeCells, 2);
  assert.equal(parsedPoly.timesteps[0].numSurfaceCells, 10);
  assert.equal(parsedPoly.timesteps[0].cellTypesSummary.VTK_POLYHEDRON, 2);
  assert.ok(parsedPoly.timesteps[0].lines.length > 0);

  // 3. XDMF Polygon & Polyhedron & Mixed (code 3 + code 16)
  const xdmfPoly = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="P" GridType="Uniform"><Topology TopologyType="Polyhedron" NumberOfElements="2"><DataItem Format="XML" Dimensions="${allFaces.length}">${allFaces.join(' ')}</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="12 3">${polyPts.join(' ')}</DataItem></Geometry></Grid></Domain></Xdmf>`;
  const parsedXPoly = await parseXdmfBuffer(Buffer.from(xdmfPoly, 'utf8'), 'poly.xdmf', async () => new Uint8Array(0));
  assert.equal(parsedXPoly.timesteps[0].numVolumeCells, 2);
  assert.equal(parsedXPoly.timesteps[0].numSurfaceCells, 10);

  const mixedPoly = [3, 5, 0, 1, 2, 3, 4, 16, ...cell0Faces];
  const xdmfMixedP = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="MP" GridType="Uniform"><Topology TopologyType="Mixed" NumberOfElements="2"><DataItem Format="XML" Dimensions="${mixedPoly.length}">${mixedPoly.join(' ')}</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="12 3">${polyPts.join(' ')}</DataItem></Geometry></Grid></Domain></Xdmf>`;
  const parsedXMP = await parseXdmfBuffer(Buffer.from(xdmfMixedP, 'utf8'), 'mixed_poly.xdmf', async () => new Uint8Array(0));
  assert.equal(parsedXMP.timesteps[0].numVolumeCells, 1);
  assert.equal(parsedXMP.timesteps[0].numSurfaceCells, 7); // 1 pentagon + 6 polyhedron faces

  // 4. Gmsh order-4 types (23=15-node tri, 27=5-node edge)
  const mshNodes15 = Array.from({ length: 15 }, (_, idx) => `${idx + 1} ${idx % 4} ${Math.floor(idx / 4)} 0`);
  const mshOrd4 = [
    '$MeshFormat', '2.2 0 8', '$EndMeshFormat',
    '$Nodes', '15', ...mshNodes15, '$EndNodes',
    '$Elements', '2',
    '1 27 2 1 1 1 2 3 4 5',
    '2 23 2 1 1 1 4 13 2 3 5 6 7 8 9 10 11 12 14 15',
    '$EndElements',
  ].join('\n');
  const parsedOrd4 = parseGmshMshBuffer(Buffer.from(mshOrd4, 'utf8'), 'order4.msh');
  assert.equal(parsedOrd4.timesteps[0].numSurfaceCells, 1);
  assert.ok((parsedOrd4.warnings ?? []).every((w) => !/unsupported/i.test(w)));

  // 5. Hybrid VTK_HEXAHEDRON (12) + VTK_POLYHEDRON (42) sharing 1 internal face + 2D boundary face on polyhedron
  const hybridVtu = `<?xml version="1.0"?>
<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">
  <UnstructuredGrid>
    <Piece NumberOfPoints="12" NumberOfCells="3">
      <Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">${polyPts.join(' ')}</DataArray></Points>
      <Cells>
        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3 4 5 6 7 1 8 9 2 5 10 11 6 8 9 11 10</DataArray>
        <DataArray type="Int32" Name="offsets" format="ascii">8 16 20</DataArray>
        <DataArray type="UInt8" Name="types" format="ascii">12 42 9</DataArray>
        <DataArray type="Int32" Name="faces" format="ascii">${cell1Faces.join(' ')}</DataArray>
        <DataArray type="Int32" Name="faceoffsets" format="ascii">-1 ${cell1Faces.length} -1</DataArray>
      </Cells>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;
  const parsedHybrid = parseVtkFileBuffer(Buffer.from(hybridVtu, 'utf8'), 'hybrid_hex_poly.vtu');
  assert.equal(parsedHybrid.timesteps[0].numVolumeCells, 2);
  // 6 (hex) + 6 (poly) - 2 (shared interface) = 10 outer faces (the 2D quad replaces 1 outer poly face -> still 10!)
  assert.equal(parsedHybrid.timesteps[0].numSurfaceCells, 10);

  // 6. XDMF Temporal Collection with Polyhedron (step 1 reuses cached geometry)
  const xdmfTempPoly = `<?xml version="1.0"?><Xdmf Version="3.0"><Domain><Grid Name="TimeSeries" GridType="Collection" CollectionType="Temporal"><Grid Name="T0" GridType="Uniform"><Time Value="0.0"/><Topology TopologyType="Polyhedron" NumberOfElements="2"><DataItem Format="XML" Dimensions="${allFaces.length}">${allFaces.join(' ')}</DataItem></Topology><Geometry GeometryType="XYZ"><DataItem Format="XML" Dimensions="12 3">${polyPts.join(' ')}</DataItem></Geometry></Grid><Grid Name="T1" GridType="Uniform"><Time Value="1.0"/></Grid></Grid></Domain></Xdmf>`;
  const parsedXTemp = await parseXdmfBuffer(Buffer.from(xdmfTempPoly, 'utf8'), 'temp_poly.xdmf', async () => new Uint8Array(0));
  assert.equal(parsedXTemp.timesteps.length, 2);
  assert.equal(parsedXTemp.timesteps[0].numVolumeCells, 2);
  assert.equal(parsedXTemp.timesteps[0].numSurfaceCells, 10);
  assert.equal(parsedXTemp.timesteps[1].numVolumeCells, 2);
  assert.equal(parsedXTemp.timesteps[1].numSurfaceCells, 10);

  // 7. Zero-Python TS MED POG + POE end-to-end test via h5wasm
  const h5wasm = (await import('h5wasm')).default;
  const mod = await h5wasm.ready;
  const tmpMedPoly = `/tmp_pog_poe_${Date.now()}.med`;
  let medPolyBytes: Uint8Array;
  try {
    const f = new h5wasm.File(tmpMedPoly, 'w');
    const ens = f.create_group('ENS_MAA').create_group('M').create_group('-0000000000000000001-0000000000000000001');
    const coo = ens.create_group('NOE').create_dataset({
      name: 'COO',
      data: Float64Array.from(polyPts),
      dtype: '<f8',
    });
    coo.create_attribute('ILC', 0, null, '<i4');
    const mai = ens.create_group('MAI');
    const pog = mai.create_group('POG');
    pog.create_dataset({ name: 'IND', data: new Int32Array([1, 6]), dtype: '<i4' });
    pog.create_dataset({ name: 'NOD', data: new Int32Array([1, 2, 3, 4, 5]), dtype: '<i4' });
    const poe = mai.create_group('POE');
    const f1b = [
      [1, 4, 3, 2], [5, 6, 7, 8], [1, 2, 6, 5], [2, 3, 7, 6], [3, 4, 8, 7], [4, 1, 5, 8],
      [2, 3, 10, 9], [6, 11, 12, 7], [2, 9, 11, 6], [9, 10, 12, 11], [10, 3, 7, 12], [3, 2, 6, 7],
    ];
    const infArr = [1];
    const nodArr: number[] = [];
    for (const fv of f1b) {
      nodArr.push(...fv);
      infArr.push(nodArr.length + 1);
    }
    poe.create_dataset({ name: 'IND', data: new Int32Array([1, 7, 13]), dtype: '<i4' });
    poe.create_dataset({ name: 'INF', data: Int32Array.from(infArr), dtype: '<i4' });
    poe.create_dataset({ name: 'NOD', data: Int32Array.from(nodArr), dtype: '<i4' });
    f.close();
    medPolyBytes = mod.FS.readFile(tmpMedPoly);
  } finally {
    try { mod.FS.unlink(tmpMedPoly); } catch {}
  }
  const tsMedPoly = await parseMedRmedBuffer(medPolyBytes, 'ts_pog_poe.med');
  assert.equal(tsMedPoly.timesteps[0].numVolumeCells, 2);
  assert.equal(tsMedPoly.timesteps[0].numSurfaceCells, 11);
});

test('v0.2.4 Zero-Python Abaqus .fil, CalculiX .frd, and 3-tier .odb fallback (SSH -> companion .fil/.frd)', async () => {
  // 1. CalculiX .frd multi-step (t=0.5 & t=1.0, glued negative time, trimmed -1 line) + STRESS_VonMises
  const frdText = [
    '    1CUNIT_CUBE',
    '    2C                  8                                     1',
    ' -1         1 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         2 1.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         3 1.00000E+00 1.00000E+00 0.00000E+00',
    ' -1         4 0.00000E+00 1.00000E+00 0.00000E+00',
    ' -1         5 0.00000E+00 0.00000E+00 1.00000E+00',
    ' -1         6 1.00000E+00 0.00000E+00 1.00000E+00',
    ' -1         7 1.00000E+00 1.00000E+00 1.00000E+00',
    ' -1         8 0.00000E+00 1.00000E+00 1.00000E+00',
    ' -3',
    '    3C                  1                                     1',
    ' -1         1    1    0    0',
    ' -2         1         2         3         4         5         6         7         8',
    ' -3',
    '  100CL  101 5.00000E-01          8                     0    1           1',
    ' -4  DISP        4    1',
    ' -5  D1          1    2    1    0',
    ' -5  D2          1    2    2    0',
    ' -5  D3          1    2    3    0',
    ' -5  ALL         1    2    0    0    1ALL',
    ' -1         1 0.00000E+00 0.00000E+00 0.00000E+00',
    ' -1         2 1.00000E-02 0.00000E+00 0.00000E+00',
    ' -3',
    '  100CL 1001-1.00000E+00          8                     0    1           1',
    ' -4  STRESS      6    1',
    ' -5  SXX         1    4    1    1',
    ' -5  SYY         1    4    2    2',
    ' -5  SZZ         1    4    3    3',
    ' -5  SXY         1    4    1    2',
    ' -5  SYZ         1    4    2    3',
    ' -5  SZX         1    4    3    1',
    ' -1         1 1.00000E+02 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00 0.0',
    ' -3',
    ' 9999',
  ].join('\n');
  const frdParsed = parseCalculixFrdText(frdText, 'cube.frd');
  assert.equal(frdParsed.timesteps.length, 2);
  assert.equal(frdParsed.timesteps[0].timeValue, 0.5);
  assert.equal(frdParsed.timesteps[1].timeValue, -1.0);
  assert.equal(frdParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(frdParsed.timesteps[0].numSurfaceCells, 6);
  const vmFrd = frdParsed.timesteps[1].fields.find((f) => f.name === 'STRESS_VonMises');
  assert.ok(vmFrd && Math.abs(vmFrd.data[0] - 100) < 1e-3);
  assert.throws(() => parseCalculixFrdText('   \n  ', 'empty.frd'), /No valid CalculiX .frd/);

  // 2. Abaqus ASCII .fil reader (*FILE FORMAT, ASCII): 3D 6-comp + 2D 4-comp + binary rejection
  const fmtI = (v: number) => {
    const s = String(v);
    return `I${String(s.length).padStart(2, ' ')}${s}`;
  };
  const fmtD = (v: number) => `D${v.toExponential(15).replace('e', 'D').padStart(22, ' ')}`;
  const fmtA = (s: string) => `A${s.padEnd(8, ' ').slice(0, 8)}`;
  const filRecs = [
    `*${fmtI(6)}${fmtI(1901)}${fmtI(1)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
    `*${fmtI(6)}${fmtI(1901)}${fmtI(2)}${fmtD(1)}${fmtD(0)}${fmtD(0)}`,
    `*${fmtI(6)}${fmtI(1901)}${fmtI(3)}${fmtD(0)}${fmtD(1)}${fmtD(0)}`,
    `*${fmtI(6)}${fmtI(1901)}${fmtI(4)}${fmtD(0)}${fmtD(0)}${fmtD(1)}`,
    `*${fmtI(8)}${fmtI(1900)}${fmtI(1)}${fmtA('C3D4')}${fmtI(1)}${fmtI(2)}${fmtI(3)}${fmtI(4)}`,
    `*${fmtI(4)}${fmtI(2000)}${fmtD(0.5)}${fmtD(0.5)}`,
    `*${fmtI(6)}${fmtI(101)}${fmtI(2)}${fmtD(0.01)}${fmtD(0)}${fmtD(0)}`,
    `*${fmtI(3)}${fmtI(1)}${fmtI(1)}`,
    `*${fmtI(8)}${fmtI(11)}${fmtD(100)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
    `*${fmtI(4)}${fmtI(2000)}${fmtD(1.0)}${fmtD(1.0)}`,
    `*${fmtI(3)}${fmtI(1)}${fmtI(1)}`,
    `*${fmtI(8)}${fmtI(11)}${fmtD(200)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
  ].join('\n');
  const filParsed = parseAbaqusFilText(filRecs, 'tet.fil');
  assert.equal(filParsed.timesteps.length, 2);
  assert.equal(filParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(filParsed.timesteps[0].numSurfaceCells, 4);
  const vmFil = filParsed.timesteps[0].fields.find((f) => f.name === 'S_VonMises');
  assert.ok(vmFil && vmFil.data.length === 4 && Math.abs(vmFil.data[0] - 100) < 1e-3);
  const vmFil2 = filParsed.timesteps[1].fields.find((f) => f.name === 'S_VonMises');
  assert.ok(vmFil2 && Math.abs(vmFil2.data[0] - 200) < 1e-3);

  // 2b. 2D 4-component plane-stress .fil
  const fil2dRecs = [
    `*${fmtI(5)}${fmtI(1901)}${fmtI(1)}${fmtD(0)}${fmtD(0)}`,
    `*${fmtI(5)}${fmtI(1901)}${fmtI(2)}${fmtD(1)}${fmtD(0)}`,
    `*${fmtI(5)}${fmtI(1901)}${fmtI(3)}${fmtD(1)}${fmtD(1)}`,
    `*${fmtI(5)}${fmtI(1901)}${fmtI(4)}${fmtD(0)}${fmtD(1)}`,
    `*${fmtI(8)}${fmtI(1900)}${fmtI(1)}${fmtA('CPE4')}${fmtI(1)}${fmtI(2)}${fmtI(3)}${fmtI(4)}`,
    `*${fmtI(4)}${fmtI(2000)}${fmtD(1.0)}${fmtD(1.0)}`,
    `*${fmtI(3)}${fmtI(1)}${fmtI(1)}`,
    `*${fmtI(6)}${fmtI(11)}${fmtD(100)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
  ].join('\n');
  const fil2d = parseAbaqusFilText(fil2dRecs, 'plane.fil');
  const vm2d = fil2d.timesteps[0].fields.find((f) => f.name === 'S_VonMises');
  assert.ok(vm2d && Math.abs(vm2d.data[0] - 100) < 1e-3);

  // 2c. Binary .fil fast-fail (NUL bytes + random '*')
  assert.throws(() => parseAbaqusFilText('\x00\x01*AAAA*DDDD\x00', 'binary.fil'), /FILE FORMAT, ASCII/);

  // 3. Smart 3-tier .odb routing: SSH host injection rejection, SSH + companion always populated, priority ordering
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-odb-tier-'));
  try {
    const fakeOdb = path.join(tmpDir, 'job1.odb');
    fs.writeFileSync(fakeOdb, 'fake');
    fs.writeFileSync(path.join(tmpDir, 'job1.inp'), '*NODE\n1,0,0,0\n');
    fs.writeFileSync(path.join(tmpDir, 'job1.frd'), frdText);
    fs.writeFileSync(path.join(tmpDir, 'job1.fil'), filRecs);

    const sshDiag = await buildProprietaryOfflineError(fakeOdb, '', 'user@hpc.example.com');
    assert.equal(sshDiag.canInvokePythonBridge, true);
    assert.equal(sshDiag.useRemoteSsh, true);
    assert.equal(sshDiag.resolvedSshHost, 'user@hpc.example.com');
    // companionAutoOpen is still populated for visualizer-only/typescript-only fallback
    assert.equal(sshDiag.companionAutoOpen?.name, 'job1.fil');

    // Flag-injection SSH host must be rejected
    const badSsh = await buildProprietaryOfflineError(fakeOdb, '', '-oProxyCommand=id');
    assert.equal(badSsh.canInvokePythonBridge, false);
    assert.match(badSsh.errorMessage, /Invalid femWorkbench\.abaqusSshHost/);

    // Priority: .fil > .frd > .inp
    const compDiag = await buildProprietaryOfflineError(fakeOdb, '', '');
    assert.equal(compDiag.canInvokePythonBridge, false);
    assert.equal(compDiag.companionAutoOpen?.name, 'job1.fil');
    assert.deepEqual(
      compDiag.companions.map((c) => c.name),
      ['job1.fil', 'job1.frd', 'job1.inp']
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.2.5 REX: .odb default editor priority, standalone odb_to_vtu.py execution + VTU/PVD roundtrip', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const defaultViewer = pkg.contributes.customEditors.find((e: { viewType: string }) => e.viewType === 'femWorkbench.viewer');
  assert.equal(defaultViewer.priority, 'default');
  const pats = defaultViewer.selector.map((s: { filenamePattern: string }) => s.filenamePattern);
  assert.ok(pats.includes('*.odb'));

  const script = buildStandaloneOdbToVtuScript();
  assert.match(script, /from odbAccess import openOdb/);
  assert.doesNotMatch(script, /^\s*import\s+(numpy|vtk|meshio|pyvista)/m);

  // Execute generated odb_to_vtu.py against a stub odbAccess covering:
  // mixed C3D8 (6-comp S) + S4 (4-comp S) + non-canonical collapsed C3D8 pyramid ([1,1,1,1,2,3,4,5]),
  // NODAL (with a None nodeLabel), ELEMENT_NODAL, 1-element tuple field, and special XML chars (" &).
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-odb2vtu-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'odb_to_vtu.py'), script, 'utf8');
    const stubPy = `
class _N:
    def __init__(self, label, coords): self.label, self.coordinates = label, coords
class _E:
    def __init__(self, label, etype, conn): self.label, self.type, self.connectivity = label, etype, conn
class _Inst:
    def __init__(self, name, nodes, elements): self.name, self.nodes, self.elements = name, nodes, elements
class _Val:
    def __init__(self, pos, inst, data, nodeLabel=None, elementLabel=None):
        self.position, self.instance, self.data = pos, inst, data
        self.nodeLabel, self.elementLabel = nodeLabel, elementLabel
class _FO:
    def __init__(self, values): self.values = values
class _Frame:
    def __init__(self, fv, fos): self.frameValue, self.fieldOutputs = fv, fos
class _Step:
    def __init__(self, frames): self.frames = frames
class _Asm:
    def __init__(self, insts): self.instances = insts
class _Odb:
    def __init__(self, insts, steps): self.rootAssembly, self.steps = _Asm(insts), steps
    def close(self): pass

def openOdb(path, readOnly=True):
    i1 = _Inst("PART-1", [
        _N(1, (0,0,0)), _N(2, (1,0,0)), _N(3, (1,1,0)), _N(4, (0,1,0)),
        _N(5, (0,0,1)), _N(6, (1,0,1)), _N(7, (1,1,1)), _N(8, (0,1,1)),
    ], [
        _E(1, "C3D8", (1,2,3,4,5,6,7,8)),
        _E(2, "S4", (1,2,3,4)),
        _E(3, "C3D8", (5,5,5,5,1,2,3,4)),
    ])
    fos = {
        "U": _FO([_Val("NODAL", i1, (0.1, 0.0, 0.0), nodeLabel=2), _Val("NODAL", i1, (0.0, 0.0, 0.0), nodeLabel=None)]),
        "S": _FO([
            _Val("INTEGRATION_POINT", i1, (100.0, 0.0, 0.0, 0.0, 0.0, 0.0), elementLabel=1),
            _Val("INTEGRATION_POINT", i1, (50.0, 0.0, 0.0, 0.0), elementLabel=2),
        ]),
        'EN"A&B': _FO([_Val("ELEMENT_NODAL", i1, (42.0,), elementLabel=1)]),
    }
    return _Odb({"PART-1": i1}, {'Step"1': _Step([_Frame(1.0, fos)])})
`;
    fs.writeFileSync(path.join(tmpDir, 'odbAccess.py'), stubPy, 'utf8');
    const pyBin = fs.existsSync('.venv/bin/python')
      ? path.resolve('.venv/bin/python')
      : fs.existsSync('.venv/Scripts/python.exe')
        ? path.resolve('.venv/Scripts/python.exe')
        : process.platform === 'win32'
          ? 'python'
          : 'python3';
    execFileSync(pyBin, [path.join(tmpDir, 'odb_to_vtu.py'), path.join(tmpDir, 'model.odb'), tmpDir], {
      env: { ...process.env, PYTHONPATH: tmpDir },
      stdio: 'pipe',
    });

    const pvdPath = path.join(tmpDir, 'model.pvd');
    assert.ok(fs.existsSync(pvdPath));
    const pvdEntries = parsePvdEntries(fs.readFileSync(pvdPath, 'utf8'));
    assert.equal(pvdEntries.length, 1);
    const vtuFullPath = path.join(tmpDir, pvdEntries[0].file);
    const vtuBytes = fs.readFileSync(vtuFullPath);
    const parsedVtu = parseVtkFileBuffer(new Uint8Array(vtuBytes), vtuFullPath);
    assert.equal(parsedVtu.timesteps[0].numVolumeCells, 2); // C3D8 + collapsed pyramid
    const vm = parsedVtu.timesteps[0].fields.find((f) => f.name === 'S_VonMises');
    assert.ok(vm && Math.max(...Array.from(vm.data)) > 99.9);
    assert.ok(parsedVtu.timesteps[0].fields.some((f) => f.name === 'EN&quot;A&amp;B' || f.name === 'EN"A&B'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.2.7 Zero-Python Abaqus .inp + .dat (*NODE PRINT / *EL PRINT) multi-increment, SEC PT, and footnote hardening', async () => {
  const inpText = [
    '*NODE',
    '1, 0.0, 0.0, 0.0',
    '2, 1.0, 0.0, 0.0',
    '3, 0.0, 1.0, 0.0',
    '4, 0.0, 0.0, 1.0',
    '*ELEMENT, TYPE=C3D4, ELSET=SOLID',
    '10, 1, 2, 3, 4',
  ].join('\n');

  const datText = [
    '  STEP   1   INCREMENT   1',
    '  THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT TYPE C3D4',
    ' ELEMENT  PT SEC PT FOOT-    S11         S22         S33         S12         S13         S23',
    '                    NOTE',
    '      10   1      1      1.0000E+02  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00',
    ' MAXIMUM                 1.0000E+02',
    '  STEP   1   INCREMENT   2',
    '  THE FOLLOWING TABLE IS PRINTED FOR NODES BELONGING TO NODE SET ALL',
    '',
    '    NODE FOOT-     U1          U2          U3',
    '         NOTE',
    '       1       0.0000E+00  0.0000E+00  0.0000E+00',
    '       2       1.5000D-02  0.0000E+00  0.0000E+00',
    '       1) Footnote line that must NOT match as node 1',
    ' MAXIMUM       1.5000E-02',
    '',
    '  THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT TYPE C3D4',
    '',
    ' ELEMENT  PT SEC PT FOOT-    S11         S22         S33         S12         S13         S23',
    '                    NOTE',
    '      10   1      1      2.0000E+02  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00',
    '      10   2      1      4.0000E+02  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00  0.0000E+00',
    ' MAXIMUM                 4.0000E+02',
  ].join('\n');

  const parsed = await parseAbaqusInpText(inpText, '/fake/job_dat.inp', async (targetPath) =>
    targetPath.endsWith('job_dat.dat') ? datText : null
  );
  const ts = parsed.timesteps[0];
  const uFld = ts.fields.find((f) => f.name === 'U');
  assert.ok(uFld && uFld.association === 'point' && uFld.numComponents === 3);
  assert.ok(Math.abs(uFld.data[3] - 0.015) < 1e-6);
  const sFld = ts.fields.find((f) => f.name === 'S');
  assert.ok(sFld && sFld.association === 'cell' && sFld.numComponents === 6);
  // Must use Increment 2 only: avg(200, 400) = 300 MPa (NOT averaged with Increment 1's 100 MPa)
  const vmFld = ts.fields.find((f) => f.name === 'S_VonMises');
  assert.ok(vmFld && Math.abs(vmFld.data[0] - 300.0) < 1e-3);
  assert.ok((parsed.warnings ?? []).some((w) => w.includes('job_dat.dat')));

  // Binary .dat must be ignored cleanly
  const parsedBin = await parseAbaqusInpText(inpText, '/fake/job_bin.inp', async () => '\x00\x01BINARY\x00');
  assert.equal(parsedBin.timesteps[0].fields.some((f) => f.name === 'S_VonMises'), false);
});

test('v0.2.8 Quadratic curved surface subdivision (TRIA6/QUAD8/QUAD9/TET10/HEX20) and Technical Report CSV export', () => {
  // 1. TRIA6 (22) -> 4 sub-triangles; QUAD8 (23) -> 5 sub-polys (4 tris + 1 quad); QUAD9 (28) -> 4 sub-quads
  const conn2d = new Int32Array([
    0, 1, 2, 3, 4, 5, // TRIA6
    10, 11, 12, 13, 14, 15, 16, 17, // QUAD8
    20, 21, 22, 23, 24, 25, 26, 27, 28, // QUAD9
  ]);
  const off2d = new Int32Array([6, 14, 23]);
  const typ2d = new Int32Array([22, 23, 28]);
  const lin2d = extractSurfaceAndWireframeFlat(conn2d, off2d, typ2d, 3);
  assert.equal(lin2d.numSurfaceCells, 3);
  const sub2d = subdivideQuadraticSurfaceFlat(conn2d, off2d, typ2d, 3, lin2d);
  assert.equal(sub2d.numSurfaceCells, 4 + 5 + 4); // 13 curved sub-polygons

  // 2. TET10 (24) -> 4 faces x 4 sub-tris = 16; HEX20 (25) -> 6 faces x 5 sub-polys = 30
  const connTet10 = new Int32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const linTet10 = extractSurfaceAndWireframeFlat(connTet10, new Int32Array([10]), new Int32Array([24]), 1);
  assert.equal(linTet10.numSurfaceCells, 4);
  const subTet10 = subdivideQuadraticSurfaceFlat(connTet10, new Int32Array([10]), new Int32Array([24]), 1, linTet10);
  assert.equal(subTet10.numSurfaceCells, 16);

  const connHex20 = new Int32Array(Array.from({ length: 20 }, (_, i) => i));
  const linHex20 = extractSurfaceAndWireframeFlat(connHex20, new Int32Array([20]), new Int32Array([25]), 1);
  assert.equal(linHex20.numSurfaceCells, 6);
  const subHex20 = subdivideQuadraticSurfaceFlat(connHex20, new Int32Array([20]), new Int32Array([25]), 1, linHex20);
  assert.equal(subHex20.numSurfaceCells, 30);

  // 3. Hybrid VTK_POLYHEDRON (42) + TET10 (24) with FEM_SUBDIVIDE_QUADRATIC=1
  const prevSubEnv = process.env.FEM_SUBDIVIDE_QUADRATIC;
  process.env.FEM_SUBDIVIDE_QUADRATIC = '1';
  try {
    // Cell 0: TET10 (nodes 0..9), Cell 1: VTK_POLYHEDRON (tetrahedron on nodes 10..13)
    const hybConn = new Int32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    const hybOff = new Int32Array([10, 14]);
    const hybTyp = new Int32Array([24, 42]);
    const pFaces = new Int32Array([4, 3, 10, 12, 11, 3, 10, 11, 13, 3, 11, 12, 13, 3, 12, 10, 13]);
    const pFaceOff = new Int32Array([-1, pFaces.length]);
    const hybRes = extractSurfaceAndWireframeFlat(hybConn, hybOff, hybTyp, 2, 0, pFaces, pFaceOff);
    assert.equal(hybRes.numSurfaceCells, 16 + 4); // 16 subdivided TET10 tris + 4 polyhedron faces
  } finally {
    if (prevSubEnv === undefined) delete process.env.FEM_SUBDIVIDE_QUADRATIC;
    else process.env.FEM_SUBDIVIDE_QUADRATIC = prevSubEnv;
  }

  // 4. Technical Report CSV export: Welford large-offset StdDev, CSV formula injection, empty/NaN, partial-NaN vector
  const csv = buildTechnicalReportCsv({
    fileName: '=HYPERLINK("http://evil"), "v2".rmed',
    format: 'rmed',
    solverHint: 'code_aster',
    timestepLabel: '+1.0',
    numPoints: 100,
    numSurfaceCells: 40,
    numVolumeCells: 80,
    groupsCount: 5,
    bcCount: 4,
    loadCount: 2,
    cellTypesSummary: { VTK_QUADRATIC_HEXAHEDRON: 80 },
    fields: [
      {
        name: 'LargeOffset',
        association: 'point',
        provenance: 'raw',
        numComponents: 1,
        data: new Float32Array([1e6, 1e6 + 1, 1e6 + 2]),
      },
      {
        name: 'PartialNaNVec',
        association: 'point',
        provenance: 'raw',
        numComponents: 3,
        data: new Float32Array([100, NaN, 0, 3, 4, 0]),
      },
      {
        name: 'AllNaN',
        association: 'cell',
        provenance: 'raw',
        numComponents: 1,
        data: new Float32Array([NaN, Infinity]),
      },
    ],
  });
  assert.ok(csv.includes('Metadata,File,"\'=HYPERLINK(""http://evil""), ""v2"".rmed"'));
  assert.ok(csv.includes("Metadata,Timestep,'+1.0"));
  assert.ok(csv.includes('ElementTypes,VTK_QUADRATIC_HEXAHEDRON,80'));
  // Welford StdDev of [1e6, 1e6+1, 1e6+2] = sqrt(2/3) ≈ 0.8164966
  assert.ok(csv.includes('LargeOffset,point,raw,1,1000000,1000002,1000000,1000002,1000001,0.8164966'));
  // PartialNaNVec must ignore [100, NaN, 0] and report only [3, 4, 0] (min=0, max=4, mag=5)
  assert.ok(csv.includes('PartialNaNVec,point,raw,3,0.000000,4.000000,5.000000,5.000000'));
  // AllNaN must emit blank stats, never fabricated zeros
  assert.ok(csv.includes('AllNaN,cell,raw,1,,,,,,,'));
});

test('v0.2.9 WEDGE15/PYR13/HEX27 subdivision, Principal Stresses + Triaxiality, and ASME VIII Div.2 Stress Linearization', () => {
  // 1. WEDGE15 (26): 2 tri faces (x4=8) + 3 quad faces (x5=15) = 23 sub-faces
  const connW15 = new Int32Array(Array.from({ length: 15 }, (_, i) => i));
  const linW15 = extractSurfaceAndWireframeFlat(connW15, new Int32Array([15]), new Int32Array([26]), 1);
  assert.equal(linW15.numSurfaceCells, 5);
  const subW15 = subdivideQuadraticSurfaceFlat(connW15, new Int32Array([15]), new Int32Array([26]), 1, linW15);
  assert.equal(subW15.numSurfaceCells, 23);

  // 2. PYRAMID13 (27): 1 quad base (x5=5) + 4 tri sides (x4=16) = 21 sub-faces
  const connP13 = new Int32Array(Array.from({ length: 13 }, (_, i) => i));
  const linP13 = extractSurfaceAndWireframeFlat(connP13, new Int32Array([13]), new Int32Array([27]), 1);
  assert.equal(linP13.numSurfaceCells, 5);
  const subP13 = subdivideQuadraticSurfaceFlat(connP13, new Int32Array([13]), new Int32Array([27]), 1, linP13);
  assert.equal(subP13.numSurfaceCells, 21);

  // 3. HEX27 (29): 6 quad faces with face-center nodes (x4=24) = 24 sub-quads
  const connH27 = new Int32Array(Array.from({ length: 27 }, (_, i) => i));
  const linH27 = extractSurfaceAndWireframeFlat(connH27, new Int32Array([27]), new Int32Array([29]), 1);
  assert.equal(linH27.numSurfaceCells, 6);
  const subH27 = subdivideQuadraticSurfaceFlat(connH27, new Int32Array([27]), new Int32Array([29]), 1, linH27);
  assert.equal(subH27.numSurfaceCells, 24);

  // 4. Stress invariants: Uniaxial tension, pure shear, hydrostatic pressure
  const stressBuf = new Float32Array([
    100, 0, 0, 0, 0, 0,       // uniaxial tension: s1=100, s2=0, s3=0, sm=33.333, eta=1/3
    0, 0, 0, 50, 0, 0,        // pure shear (XY=50): s1=50, s2=0, s3=-50, sm=0, eta=0
    -200, -200, -200, 0, 0, 0 // pure hydrostatic: s1=s2=s3=-200, sm=-200, eta=0 (no NaN)
  ]);
  const cNames = ['SIXX', 'SIYY', 'SIZZ', 'SIXY', 'SIXZ', 'SIYZ'];
  const s1 = computeStressInvariantFromBuffer(stressBuf, 6, '__principal_1__', cNames);
  const s2 = computeStressInvariantFromBuffer(stressBuf, 6, '__principal_2__', cNames);
  const s3 = computeStressInvariantFromBuffer(stressBuf, 6, '__principal_3__', cNames);
  const sm = computeStressInvariantFromBuffer(stressBuf, 6, '__hydrostatic__', cNames);
  const eta = computeStressInvariantFromBuffer(stressBuf, 6, '__triaxiality__', cNames);

  assert.ok(Math.abs(s1[0] - 100) < 1e-4 && Math.abs(s2[0]) < 1e-4 && Math.abs(s3[0]) < 1e-4);
  assert.ok(Math.abs(sm[0] - 100 / 3) < 1e-4 && Math.abs(eta[0] - 1 / 3) < 1e-4);
  assert.ok(Math.abs(s1[1] - 50) < 1e-4 && Math.abs(s2[1]) < 1e-4 && Math.abs(s3[1] + 50) < 1e-4);
  assert.ok(Math.abs(sm[1]) < 1e-4 && Math.abs(eta[1]) < 1e-4);
  assert.ok(Math.abs(s1[2] + 200) < 1e-4 && Math.abs(s2[2] + 200) < 1e-4 && Math.abs(s3[2] + 200) < 1e-4);
  assert.ok(Math.abs(sm[2] + 200) < 1e-4 && eta[2] === 0 && Number.isFinite(eta[2]));

  // 5. ASME VIII Div.2 Stress Linearization (exact on linear + quadratic peak)
  const linSamples = Array.from({ length: 11 }, (_, i) => {
    const s = i; // t = 10
    const u = (2 * s) / 10 - 1;
    return { s, value: 100 + 60 * u };
  });
  const sclLin = computeAsmeStressLinearization(linSamples);
  assert.ok(sclLin);
  assert.ok(Math.abs(sclLin.thickness - 10) < 1e-9);
  assert.ok(Math.abs(sclLin.membrane - 100) < 1e-9);
  assert.ok(Math.abs(sclLin.bending - 60) < 1e-9);
  assert.ok(Math.abs(sclLin.linStart - 40) < 1e-9 && Math.abs(sclLin.linEnd - 160) < 1e-9);
  assert.ok(sclLin.maxAbsPeak < 1e-9 && Math.abs(sclLin.pmPlusPbMax - 160) < 1e-9);

  const quadSamples = Array.from({ length: 101 }, (_, i) => {
    const s = (i / 100) * 10;
    const u = (2 * s) / 10 - 1;
    return { s, value: 100 + 30 * u * u };
  });
  const sclQuad = computeAsmeStressLinearization(quadSamples);
  assert.ok(sclQuad);
  assert.ok(Math.abs(sclQuad.membrane - 110) < 0.05);
  assert.ok(Math.abs(sclQuad.bending) < 1e-6);
  assert.ok(Math.abs(sclQuad.peakStart - 20) < 0.05 && Math.abs(sclQuad.peakEnd - 20) < 0.05);

  // 6. QA Blocker regressions: Voigt ordering with asymmetric normals & NaN/Inf components
  const voigtBuf = new Float32Array([
    100, 0, 0, 50, 0, 0, // Voigt (xx,yy,zz,yz,xz,xy): syz=50 -> principals MUST be (100, 50, -50), NOT (120.71, 0, -20.71)
    100, 0, 0, Number.NaN, 0, 0, // partial NaN shear -> MUST propagate NaN, never fabricate q or 0
    Number.POSITIVE_INFINITY, 0, 0, 0, 0, 0, // Inf component -> MUST propagate NaN
  ]);
  const voigtNames = ['SXX', 'SYY', 'SZZ', 'SYZ', 'SXZ', 'SXY'];
  const vS1 = computeStressInvariantFromBuffer(voigtBuf, 6, '__principal_1__', voigtNames);
  const vS2 = computeStressInvariantFromBuffer(voigtBuf, 6, '__principal_2__', voigtNames);
  const vS3 = computeStressInvariantFromBuffer(voigtBuf, 6, '__principal_3__', voigtNames);
  const vEta = computeStressInvariantFromBuffer(voigtBuf, 6, '__triaxiality__', voigtNames);
  assert.ok(Math.abs(vS1[0] - 100) < 1e-4 && Math.abs(vS2[0] - 50) < 1e-4 && Math.abs(vS3[0] + 50) < 1e-4);
  assert.ok(Number.isNaN(vS1[1]) && Number.isNaN(vS2[1]) && Number.isNaN(vS3[1]) && Number.isNaN(vEta[1]));
  assert.ok(Number.isNaN(vS1[2]) && Number.isNaN(vEta[2]));

  // 7. Chief Engineer regression: renderLineProfileSvg ASME SCL x1 must align with samples[0].s > 0
  const offsetSamples = [
    { s: 5, x: 5, y: 0, z: 0, value: 40 },
    { s: 10, x: 10, y: 0, z: 0, value: 160 },
  ];
  const offsetScl = computeAsmeStressLinearization(offsetSamples);
  const svg = renderLineProfileSvg(offsetSamples, (n) => n.toFixed(1), offsetScl);
  // padL=52, W=640, padR=14 -> xStart = 52 + (5/10)*(640-52-14) = 52 + 287 = 339.0
  assert.ok(svg.includes('x1="339.0"') && svg.includes('stroke="#f59e0b"'), `Expected aligned x1="339.0" in SVG: ${svg}`);
});

test('v0.2.10 Physics-based backend routing priority, manifest thresholds, and full Zero-Python fallback', () => {
  const base = {
    maxDirectFileSizeMB: 64,
    operatingMode: 'auto' as const,
    backendMode: 'auto' as const,
    pythonNumpyReady: true,
    pythonH5pyReady: true,
    pythonWorkerWarm: false,
  };

  // 1. VTU/VTP/VTK/PVTU: <= 32 MB stays Zero-Python TS; > 32 MB offloads to Python with fallback
  assert.equal(selectViewerBackend({ ...base, ext: '.vtu', effectiveSizeMB: 10 }).backend, 'zero-python-vtk');
  const vtuBig = selectViewerBackend({ ...base, ext: '.vtu', effectiveSizeMB: 40 });
  assert.equal(vtuBig.backend, 'python');
  assert.equal(vtuBig.allowZeroPythonFallback, true);
  assert.equal(selectViewerBackend({ ...base, ext: '.vtu', effectiveSizeMB: 40, pythonNumpyReady: false }).backend, 'zero-python-vtk');

  // 2. PVD preserves Zero-Python Lazy Streaming unless step 0 > 32 MB
  assert.equal(selectViewerBackend({ ...base, ext: '.pvd', effectiveSizeMB: 5 }).reason, 'pvd-lazy-ts');
  assert.equal(selectViewerBackend({ ...base, ext: '.pvd', effectiveSizeMB: 40 }).backend, 'python');

  // 3. HDF5 (.med/.rmed/.xdmf): > 8 MB cold (> 2 MB warm) offloads to native h5py when ready, else h5wasm
  assert.equal(selectViewerBackend({ ...base, ext: '.rmed', effectiveSizeMB: 5 }).backend, 'zero-python-extended');
  assert.equal(selectViewerBackend({ ...base, ext: '.rmed', effectiveSizeMB: 5, pythonWorkerWarm: true }).backend, 'python');
  const xdmfBig = selectViewerBackend({ ...base, ext: '.xdmf', effectiveSizeMB: 12 });
  assert.equal(xdmfBig.backend, 'python');
  assert.equal(xdmfBig.allowZeroPythonFallback, true);
  assert.equal(selectViewerBackend({ ...base, ext: '.rmed', effectiveSizeMB: 12, pythonH5pyReady: false }).backend, 'zero-python-extended');

  // 4. ASCII decks (.inp/.msh/.frd/.cdb): > 16 MB offloads to Python when numpy ready, else TS
  assert.equal(selectViewerBackend({ ...base, ext: '.inp', effectiveSizeMB: 10 }).backend, 'zero-python-extended');
  const inpBig = selectViewerBackend({ ...base, ext: '.inp', effectiveSizeMB: 20 });
  assert.equal(inpBig.backend, 'python');
  assert.equal(inpBig.allowZeroPythonFallback, true);
  assert.equal(selectViewerBackend({ ...base, ext: '.inp', effectiveSizeMB: 20, pythonNumpyReady: false }).backend, 'zero-python-extended');

  // 5. Explicit modes & Python-only formats
  const prefVtu = selectViewerBackend({ ...base, ext: '.vtu', effectiveSizeMB: 1, backendMode: 'python-preferred' });
  assert.equal(prefVtu.backend, 'python');
  assert.equal(prefVtu.allowZeroPythonFallback, true);
  assert.equal(selectViewerBackend({ ...base, ext: '.rmed', effectiveSizeMB: 50, operatingMode: 'visualizer-only' }).backend, 'zero-python-extended');
  assert.equal(selectViewerBackend({ ...base, ext: '.rmed', effectiveSizeMB: 50, backendMode: 'typescript-only' }).backend, 'zero-python-extended');
  const gmshPy = selectViewerBackend({ ...base, ext: '.py', effectiveSizeMB: 0.01 });
  assert.equal(gmshPy.backend, 'python');
  assert.equal(gmshPy.allowZeroPythonFallback, false);
});

test('v0.2.11 Multi-Case Parametric Summary CSV (displacement, Von Mises, principals, triaxiality, injection guard)', () => {
  const row1 = summarizeParsedDatasetForCase('=case_A.rmed', {
    format: 'rmed',
    solverHint: 'code_aster',
    sourcePath: '/tmp/case_A.rmed',
    timesteps: [
      {
        index: 0,
        timeValue: 1.0,
        label: 't=1',
        points: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        polys: new Uint32Array([3, 0, 1, 2]),
        lines: new Uint32Array(0),
        numSurfaceCells: 1,
        numVolumeCells: 0,
        cellTypesSummary: { VTK_TRIANGLE: 1 },
        fields: [
          {
            name: 'DEPL',
            association: 'point',
            provenance: 'raw',
            numComponents: 3,
            componentNames: ['DX', 'DY', 'DZ'],
            data: new Float32Array([0, 0, 0, 3, 4, 0, 0, 0, 0]),
          },
          {
            name: 'SIGM_NOEU',
            association: 'point',
            provenance: 'raw',
            numComponents: 6,
            componentNames: ['SIXX', 'SIYY', 'SIZZ', 'SIXY', 'SIXZ', 'SIYZ'],
            data: new Float32Array([
              100, 0, 0, 0, 0, 0,
              0, 0, 0, 50, 0, 0,
              0, 0, 0, 0, 0, 0,
            ]),
          },
        ],
      },
    ],
  });
  assert.equal(row1.points, 3);
  assert.ok(row1.maxDispMag !== null && Math.abs(row1.maxDispMag - 5) < 1e-5);
  assert.ok(row1.maxVonMises !== null && Math.abs(row1.maxVonMises - 100) < 1e-4);
  assert.ok(row1.maxPrincipalS1 !== null && Math.abs(row1.maxPrincipalS1 - 100) < 1e-4);
  assert.ok(row1.minPrincipalS3 !== null && Math.abs(row1.minPrincipalS3 + 50) < 1e-4);
  assert.ok(row1.maxTriaxiality !== null && Math.abs(row1.maxTriaxiality - 1 / 3) < 1e-4);

  const csv = buildMultiCaseSummaryCsv([row1]);
  assert.ok(csv.includes('CaseFile,Format,Points,SurfaceCells,VolumeCells,Timesteps,MaxDispMag,MaxVonMises,MaxPrincipal_S1,MinPrincipal_S3,MaxTriaxiality,FieldsCount,Status'));
  assert.ok(csv.includes("'=case_A.rmed,rmed,3,1,0,1,5.000000,100.0000,100.0000,-50.00000,0.3333333,2,OK"));

  // SIEQ multi-component fallback + NaN/Inf resilience + empty dataset + leading-space formula & comma/quote CSV escaping
  const rowSieq = summarizeParsedDatasetForCase(' =case, "B".rmed', {
    format: 'rmed',
    solverHint: 'code_aster',
    sourcePath: '/tmp/case_B.rmed',
    timesteps: [
      {
        index: 0,
        timeValue: 0,
        label: 't=0',
        points: new Float32Array([0, 0, 0, 1, 0, 0]),
        polys: new Uint32Array(0),
        lines: new Uint32Array(0),
        numSurfaceCells: 0,
        numVolumeCells: 0,
        cellTypesSummary: {},
        fields: [
          {
            name: 'SIEQ_NOEU',
            association: 'point',
            provenance: 'raw',
            numComponents: 3,
            componentNames: ['TRESCA', 'VMIS', 'PRIN_1'],
            data: new Float32Array([10, Number.NaN, 5, 20, 275.5, Number.POSITIVE_INFINITY]),
          },
        ],
      },
    ],
  });
  assert.equal(rowSieq.maxVonMises, 275.5);
  assert.equal(rowSieq.maxPrincipalS1, null);
  const rowEmpty = summarizeParsedDatasetForCase('empty.vtu', {
    format: 'vtu',
    solverHint: 'vtk',
    sourcePath: '/tmp/empty.vtu',
    timesteps: [],
  });
  assert.equal(rowEmpty.status, 'Empty dataset (0 timesteps)');
  const csv2 = buildMultiCaseSummaryCsv([rowSieq, rowEmpty]);
  assert.ok(csv2.includes(`"' =case, ""B"".rmed",rmed,2,0,0,1,,275.5000,,,,1,OK`));
  assert.ok(csv2.includes('empty.vtu,vtu,0,0,0,0,,,,,,0,Empty dataset (0 timesteps)'));
});

test('v0.3.0 Smart FEM Python Script Detector (gmsh/salome/code_aster/fenicsx/abaqus/ansys) & output snapshot picker', async () => {
  // 1. Auto-detect each solver/mesher cleanly and ignore commented-out imports & docstrings
  assert.equal(detectFemPythonScript('# import salome\nprint("hello")'), null);
  assert.equal(detectFemPythonScript('"""\nimport salome\nimport gmsh\n"""\nprint("plain script")'), null);
  assert.equal(detectFemPythonScript('import gmsh\ngmsh.initialize()')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('import gmsh as gm\ngm.initialize()')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('import os, gmsh as g\ng.initialize()')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('from gmsh.model import occ')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('import pygmsh\nwith pygmsh.geo.Geometry() as g: pass')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('from pygmsh import occ')?.kind, 'gmsh');
  assert.equal(detectFemPythonScript('import sys, salome as sal')?.kind, 'salome');
  assert.equal(detectFemPythonScript('import salome\nfrom salome.smesh import smeshBuilder')?.kind, 'salome');
  assert.equal(detectFemPythonScript('import salome_notebook\nnotebook = salome_notebook.NoteBook()')?.kind, 'salome');
  assert.equal(detectFemPythonScript('from GEOM import geomBuilder\nimport geompy')?.kind, 'salome');
  assert.equal(detectFemPythonScript('import pyzset')?.kind, 'zset_py');
  assert.equal(detectFemPythonScript('from pymapdl import launch_mapdl')?.kind, 'ansys_py');
  assert.equal(detectFemPythonScript('import code_aster\nfrom code_aster.Commands import *')?.kind, 'code_aster_py');
  assert.equal(detectFemPythonScript('from dolfinx import mesh, fem')?.kind, 'fenicsx');
  const abqCae = detectFemPythonScript('from abaqus import *\nmdb.models["Model-1"]');
  assert.equal(abqCae?.kind, 'abaqus_py');
  assert.equal(abqCae?.abaqusUsesCae, true);
  const abqOdb = detectFemPythonScript('from odbAccess import openOdb\nodb = openOdb("a.odb")');
  assert.equal(abqOdb?.kind, 'abaqus_py');
  assert.equal(abqOdb?.abaqusUsesCae, false);
  assert.equal(detectFemPythonScript('from ansys.mapdl.core import launch_mapdl')?.kind, 'ansys_py');
  // Priority: solver wins over helper gmsh import
  assert.equal(detectFemPythonScript('import gmsh\nfrom dolfinx import mesh')?.kind, 'fenicsx');
  // ReDoS / O(N^2) backtracking guard on 15,000 blank lines
  const t0 = performance.now();
  assert.equal(detectFemPythonScript('\n'.repeat(15000) + 'import z'), null);
  assert.ok(performance.now() - t0 < 20, 'detectFemPythonScript must remain linear-time (<20ms) on 15,000 blank lines');

  // 2. Output snapshot diff prioritizes results (.rmed/.vtu) over meshes (.med/.msh) and ignores untouched pre-existing files
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-smart-snap-'));
  try {
    const oldRmed = path.join(tmpDir, 'old.rmed');
    fs.writeFileSync(oldRmed, 'old_data');
    const before = await snapshotFemOutputDir(tmpDir);

    const newMesh = path.join(tmpDir, 'generated.med');
    const resDir = path.join(tmpDir, 'results');
    fs.mkdirSync(resDir, { recursive: true });
    const newRes = path.join(resDir, 'solution.vtu');
    fs.writeFileSync(newMesh, 'mesh_bytes');
    fs.writeFileSync(newRes, 'vtu_result_bytes');
    const after = await snapshotFemOutputDir(tmpDir);

    const picked = pickNewestGeneratedFemFile(before, after);
    assert.equal(picked, newRes, 'Must prioritize newly generated result (.vtu) over mesh (.med) and ignore untouched old.rmed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.4.0 Z-set (ZéBuLoN) Zero-Python parser (.geof, .ut/.node/.ctnod/.integ, Z-set .inp) & Muscat detector', async () => {
  const zDir = path.resolve(process.cwd(), 'test/fixtures/zset');
  const readText = async (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const readBin = async (p: string) => (fs.existsSync(p) ? new Uint8Array(fs.readFileSync(p)) : null);

  // 1. Real Muscat multielements3D.geof covering all 7 3D element families (c3d4/5/6/8/10/15/20) + nsets
  const multiPath = path.join(zDir, 'multielements3D.geof');
  const multiParsed = parseZsetGeofText(fs.readFileSync(multiPath, 'utf8'), multiPath);
  assert.equal(multiParsed.format, 'geof');
  assert.equal(multiParsed.solverHint, 'zset');
  assert.equal(multiParsed.warnings, undefined);
  const mts = multiParsed.timesteps[0];
  assert.equal(mts.points.length / 3, 131);
  assert.ok(mts.numVolumeCells >= 7);
  assert.ok(mts.cellTypesSummary.VTK_QUADRATIC_HEXAHEDRON >= 1);
  assert.ok(mts.cellTypesSummary.VTK_QUADRATIC_TETRA >= 1);
  assert.ok(mts.cellTypesSummary.VTK_QUADRATIC_WEDGE >= 1);
  assert.ok((multiParsed.groups ?? []).some((g) => g.name === 'allnode' && g.kind === 'node'));

  // 2. Real Muscat cube.ut + cube.geof + cube.node + cube.ctnod (4 timesteps, U vector, SIG tensor + Von Mises)
  const utPath = path.join(zDir, 'cube.ut');
  const utText = fs.readFileSync(utPath, 'utf8');
  const utParsed = await parseZsetUtDataset(utText, utPath, readBin, readText);
  assert.equal(utParsed.format, 'ut');
  assert.equal(utParsed.timesteps.length, 4);
  assert.equal(utParsed.timesteps[3].timeValue, 0.2);
  const uField = utParsed.timesteps[3].fields.find((f) => f.name === 'U');
  assert.ok(uField && uField.numComponents === 3 && uField.association === 'point');
  let maxU = 0;
  for (let i = 0; i < uField.data.length; i++) maxU = Math.max(maxU, Math.abs(uField.data[i]));
  assert.ok(maxU > 0, 'Expected non-zero nodal displacement U at t=0.2 in real cube.node');
  const sigField = utParsed.timesteps[3].fields.find((f) => f.name === 'SIG');
  const vmField = utParsed.timesteps[3].fields.find((f) => f.name === 'SIG_VonMises');
  assert.ok(sigField && sigField.numComponents === 6);
  assert.ok(vmField && vmField.numComponents === 1);
  let maxVm = 0;
  for (let i = 0; i < vmField.data.length; i++) maxVm = Math.max(maxVm, vmField.data[i]);
  assert.ok(Number.isFinite(maxVm) && maxVm > 0, 'Expected positive finite SIG_VonMises from real cube.ctnod');

  // 3. Fallback to raw Gauss-point cube.integ when .ctnod is absent (element-averaged cell fields)
  const readBinNoCtnod = async (p: string) => (/\.ctnod$/i.test(p) ? null : readBin(p));
  const utIntegOnly = await parseZsetUtDataset(utText, utPath, readBinNoCtnod, readText);
  const vmCell = utIntegOnly.timesteps[3].fields.find((f) => f.name === 'SIG_VonMises' && f.association === 'cell');
  assert.ok(vmCell && vmCell.data.length === utIntegOnly.timesteps[3].numSurfaceCells);
  let maxVmCell = 0;
  for (let i = 0; i < vmCell.data.length; i++) maxVmCell = Math.max(maxVmCell, vmCell.data[i]);
  assert.ok(Number.isFinite(maxVmCell) && maxVmCell > 0, 'Expected positive finite cell-averaged SIG_VonMises from raw cube.integ');

  // 4. Content sniffing: Z-set .inp vs Abaqus .inp (including Abaqus *** banner comments) + companion resolution + malformed negative counts
  assert.equal(isZsetInpText(fs.readFileSync(path.join(zDir, 'calcul1.inp'), 'utf8')), true);
  assert.equal(isZsetInpText('*HEADING\n*NODE\n1,0,0,0\n*ELEMENT, TYPE=C3D8\n'), false);
  assert.equal(isZsetInpText('***MATERIAL\n*NODE\n1,0,0,0\n*ELEMENT, TYPE=C3D8\n'), false);
  const malformedGeof = parseZsetGeofText('***geometry\n**node -1 3\n**element -5\n***return\n', 'malformed.geof');
  assert.equal(malformedGeof.timesteps[0].points.length, 0);
  const zInpParsed = await parseZsetInpDataset('****calcul\n***mesh\n**file cube.geof\n****return\n', path.join(zDir, 'virtual_deck.inp'), readBin, readText);
  assert.equal(zInpParsed.format, 'geof');
  assert.ok(zInpParsed.timesteps[0].numVolumeCells > 0);

  // 5. Smart Python detector for Muscat/BasicTools/zset + backend routing
  assert.equal(detectFemPythonScript('from Muscat.IO.UtReader import UtReader')?.kind, 'zset_py');
  assert.equal(
    selectViewerBackend({
      ext: '.ut',
      effectiveSizeMB: 50,
      maxDirectFileSizeMB: 64,
      operatingMode: 'auto',
      backendMode: 'python-preferred',
      pythonNumpyReady: true,
      pythonH5pyReady: true,
    }).backend,
    'zero-python-extended'
  );
});

test('v0.5.0 SolverRuntimeAdapter: Native/.deb, Singularity/Apptainer .sif, Docker/Podman & Custom Templates', async () => {
  // 1. WSL path conversion & template expansion
  assert.equal(toWslPath('C:\\Users\\eng\\case_1'), '/mnt/c/Users/eng/case_1');
  assert.equal(toWslPath('/home/eng/case_1'), '/home/eng/case_1');
  assert.equal(
    expandCommandTemplate('wsl -d Ubuntu -- bash -lc "cd \'{wslDir}\' && mpirun -n {ranks} python3 {file}"', {
      file: 'beam.py',
      stem: 'beam',
      dir: 'D:\\FEM\\run1',
      ranks: 8,
    }),
    'wsl -d Ubuntu -- bash -lc "cd \'/mnt/d/FEM/run1\' && mpirun -n 8 python3 beam.py"'
  );
  // Ensure `$` characters in paths/filenames never trigger String.replace special patterns ($&, $1, etc.)
  assert.equal(
    expandCommandTemplate('python3 "{dir}/{file}"', {
      file: 'case_$&_1.py',
      stem: 'case_$&_1',
      dir: '/work/$HOME',
    }),
    'python3 "/work/$HOME/case_$&_1.py"'
  );

  const mkProbes = (opts: Partial<RuntimeProbes> = {}): RuntimeProbes => ({
    commandExists: async () => false,
    fileExists: async () => false,
    detectSingularityEngine: async () => null,
    detectContainerEngine: async () => null,
    containerImageExists: async () => false,
    ...opts,
  });

  // 2. Code_Aster: Native -> Docker/Podman -> Custom Template (Salome-Meca .sif removed in v0.15.0)
  // Linux Docker adds -u uid:gid; Podman and macOS Docker do NOT
  const linuxDocker = buildContainerCommand('docker', 'dolfinx/dolfinx:stable', undefined, '/work/fx', ['python3', 'a.py'], {
    platform: 'linux',
    uid: 1000,
    gid: 1000,
  });
  assert.ok(linuxDocker.args.includes('-u') && linuxDocker.args.includes('1000:1000'));
  const linuxPodman = buildContainerCommand('podman', 'dolfinx/dolfinx:stable', undefined, '/work/fx', ['python3', 'a.py'], {
    platform: 'linux',
    uid: 1000,
    gid: 1000,
  });
  assert.ok(!linuxPodman.args.includes('-u'));
  const macDocker = buildContainerCommand('docker', 'dolfinx/dolfinx:stable', undefined, '/work/fx', ['python3', 'a.py'], {
    platform: 'darwin',
    uid: 501,
    gid: 20,
  });
  assert.ok(!macDocker.args.includes('-u'));

  // Z-set c3d13 quadratic pyramid permutation (apex index 12 -> VTK index 4) & LE float64 auto-detection
  const pyr13Geof = [
    '***geometry',
    '**node 13 3',
    '1 0 0 0',
    '2 0.5 0 0',
    '3 1 0 0',
    '4 1 0.5 0',
    '5 1 1 0',
    '6 0.5 1 0',
    '7 0 1 0',
    '8 0 0.5 0',
    '9 0.25 0.25 0.5',
    '10 0.75 0.25 0.5',
    '11 0.75 0.75 0.5',
    '12 0.25 0.75 0.5',
    '13 0.5 0.5 1',
    '**element 1',
    '1 c3d13 1 2 3 4 5 6 7 8 9 10 11 12 13',
    '***return',
  ].join('\n');
  const pyrParsed = parseZsetGeofText(pyr13Geof, 'pyr13.geof');
  assert.equal(pyrParsed.timesteps[0].numVolumeCells, 1);
  assert.equal(pyrParsed.timesteps[0].numSurfaceCells, 5);
  assert.equal(pyrParsed.timesteps[0].cellTypesSummary.VTK_QUADRATIC_PYRAMID, 1);

  // Z-set little-endian float64 .node auto-detection
  const leNodeBuf = new ArrayBuffer(13 * 8);
  const leView = new DataView(leNodeBuf);
  for (let n = 0; n < 13; n++) leView.setFloat64(n * 8, (n + 1) * 0.25, true);
  const leUtText = '**meshfile pyr13.geof\n**node U1\n**integ\n**element\n1 1 1 1 1.0\n';
  const leUtParsed = await parseZsetUtDataset(
    leUtText,
    '/virtual/pyr13.ut',
    async (p) => (p.endsWith('.node') ? new Uint8Array(leNodeBuf) : null),
    async (p) => (p.endsWith('.geof') ? pyr13Geof : null)
  );
  const u1Le = leUtParsed.timesteps[0].fields.find((f) => f.name === 'U1');
  assert.ok(u1Le && Math.abs(u1Le.data[0] - 0.25) < 1e-5);
  assert.ok((leUtParsed.warnings ?? []).some((w) => /little-endian/i.test(w)));

  const caPodman = await resolveCodeAsterExecution(
    {
      runner: 'auto',
      dockerImage: 'local/code-aster:latest',
      dockerPlatform: '',
      workDir: '/work/study',
      targetFile: 'pipe.export',
      mode: 'export',
      platform: 'linux',
      arch: 'x64',
    },
    mkProbes({
      detectContainerEngine: async () => 'podman',
      containerImageExists: async (eng, img) => eng === 'podman' && img === 'local/code-aster:latest',
    })
  );
  assert.equal(caPodman?.runtimeKind, 'podman');
  assert.equal(caPodman?.executable, 'podman');

  // 3. Salome runs via Docker/Podman or Native `salome` (Salome-Meca .sif removed in v0.15.0)
  const salDocker = await resolveSalomeExecution(
    {
      runner: 'auto',
      dockerImage: 'simvia/salome:latest',
      workDir: '/work/mesh',
      scriptName: 'build_pipe.py',
    },
    mkProbes({
      detectContainerEngine: async () => 'docker',
      containerImageExists: async (_eng, tag) => tag === 'simvia/salome:latest',
    })
  );
  assert.equal(salDocker?.runtimeKind, 'docker');
  assert.equal(salDocker?.executable, 'docker');
  assert.deepEqual(salDocker?.args.slice(-4), ['salome', '-t', '--shutdown-servers=1', 'build_pipe.py']);

  // 4. FEniCSx MPI in Docker container (dolfinx/dolfinx:stable) when native DOLFINx absent
  const fxDockerMpi = await resolveFenicsxExecution(
    {
      runner: 'auto',
      customCommand: '',
      singularityImage: '',
      dockerImage: 'dolfinx/dolfinx:stable',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: true,
      ranks: 4,
      mpiCommand: 'mpirun',
      workDir: '/work/fx',
      scriptName: 'elasticity.py',
    },
    mkProbes({
      detectContainerEngine: async () => 'docker',
      containerImageExists: async (eng, img) => eng === 'docker' && img === 'dolfinx/dolfinx:stable',
    })
  );
  assert.equal(fxDockerMpi?.runtimeKind, 'docker');
  assert.deepEqual(fxDockerMpi?.args.slice(-5), ['mpirun', '-n', '4', 'python3', 'elasticity.py']);

  // 5. FEniCSx Custom Command Template overrides everything
  const fxCustom = await resolveFenicsxExecution(
    {
      runner: 'auto',
      customCommand: 'module load fenicsx && mpirun -n {ranks} python3 {file}',
      singularityImage: '',
      dockerImage: '',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: true,
      ranks: 6,
      mpiCommand: 'mpirun',
      workDir: '/hpc/job',
      scriptName: 'solve.py',
    },
    mkProbes()
  );
  assert.equal(fxCustom?.runtimeKind, 'custom-template');
  assert.equal(fxCustom?.shellCommandLine, 'module load fenicsx && mpirun -n 6 python3 solve.py');
});

test('v0.8.0 solver discovery: extra GUI PATH dirs, Docker image/tag parsing, ranking, and auto-fallback', async () => {
  // 1. Extra GUI PATH dirs cover macOS Docker Desktop & Homebrew, Linux /usr/local/bin, and Windows Docker/Podman
  const macDirs = getExtraExecutableDirs('darwin', '/Users/alice', {});
  assert.ok(macDirs.includes('/Applications/Docker.app/Contents/Resources/bin'));
  assert.ok(macDirs.includes('/opt/homebrew/bin'));
  assert.ok(macDirs.includes('/usr/local/bin'));
  const winDirs = getExtraExecutableDirs('win32', 'C:\\Users\\alice', {
    ProgramFiles: 'C:\\Program Files',
    LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
  });
  assert.ok(winDirs.some((d) => d.includes('Docker\\Docker\\resources\\bin')));
  assert.ok(winDirs.some((d) => d.includes('RedHat\\Podman')));

  // 2. Parse `docker images` output (filters <none>, dedupes, preserves repo:tag and size)
  const rawDockerOut = [
    'local/code-aster:latest\t2.18GB',
    'aster-dev:v17.2\t3.17GB',
    '<none>:<none>\t120MB',
    'simvia/salome:9.16.0\t5.02GB',
    'dolfinx/dolfinx:v0.9.0\t1.07GB',
    'dolfinx/dolfinx:stable\t1.07GB',
    'alpine:latest\t26.6MB',
    'local/code-aster:latest\t2.18GB',
  ].join('\n');
  const parsedImgs = parseDockerImagesOutput(rawDockerOut);
  assert.equal(parsedImgs.length, 6);
  assert.equal(parsedImgs[0].repository, 'local/code-aster');
  assert.equal(parsedImgs[0].tag, 'latest');
  assert.equal(parsedImgs[0].size, '2.18GB');

  // 3. Solver matching & ranking puts preferred tag first, then matching solver images, then unrelated images
  assert.equal(isImageMatchingSolver('aster-dev:v17.2', 'code_aster'), true);
  assert.equal(isImageMatchingSolver('simvia/salome:9.16.0', 'salome'), true);
  assert.equal(isImageMatchingSolver('dolfinx/dolfinx:v0.9.0', 'fenicsx'), true);
  assert.equal(isImageMatchingSolver('alpine:latest', 'fenicsx'), false);

  const rankedFx = rankContainerImagesForSolver(parsedImgs, 'fenicsx', 'dolfinx/dolfinx:v0.9.0');
  assert.equal(rankedFx[0].ref, 'dolfinx/dolfinx:v0.9.0');
  assert.equal(rankedFx[0].matchesSolver, true);
  assert.equal(rankedFx[1].ref, 'dolfinx/dolfinx:stable');
  assert.equal(rankedFx[rankedFx.length - 1].matchesSolver, false);

  // 4. Auto-fallback picks locally installed Salome & FEniCSx & Code_Aster images even when default tag differs
  //    AND uses resolved absolute docker binary path (for macOS GUI VS Code missing PATH)
  const mkProbes = (images = parsedImgs): RuntimeProbes => ({
    commandExists: async (cmd) => cmd === 'docker',
    resolveCommand: async (cmd) => (cmd === 'docker' ? '/Applications/Docker.app/Contents/Resources/bin/docker' : null),
    fileExists: async () => false,
    detectSingularityEngine: async () => null,
    detectContainerEngine: async () => 'docker',
    containerImageExists: async () => false,
    listContainerImages: async () => images,
  });

  const salAuto = await resolveSalomeExecution(
    {
      runner: 'auto',
      dockerImage: '',
      workDir: '/work/mesh',
      scriptName: 'gen_pipe.py',
      platform: 'darwin',
      arch: 'arm64',
    },
    mkProbes()
  );
  assert.equal(salAuto?.runtimeKind, 'docker');
  assert.equal(salAuto?.executable, '/Applications/Docker.app/Contents/Resources/bin/docker');
  assert.ok(salAuto?.args.includes('simvia/salome:9.16.0'));
  assert.ok(salAuto?.args.includes('linux/amd64'));
  assert.ok(salAuto?.args.includes('--shutdown-servers=1'));

  const caAuto = await resolveCodeAsterExecution(
    {
      runner: 'auto',
      dockerImage: 'nonexistent/aster:99',
      dockerPlatform: '',
      workDir: '/work/study',
      targetFile: 'pipe.export',
      mode: 'export',
      platform: 'linux',
      arch: 'x64',
    },
    mkProbes()
  );
  assert.equal(caAuto?.runtimeKind, 'docker');
  assert.ok(caAuto?.args.includes('aster-dev:v17.2') || caAuto?.args.includes('local/code-aster:latest'));

  const fxAuto = await resolveFenicsxExecution(
    {
      runner: 'auto',
      customCommand: '',
      singularityImage: '',
      dockerImage: 'dolfinx/dolfinx:missing-tag',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: false,
      ranks: 1,
      mpiCommand: 'mpirun',
      workDir: '/work/fx',
      scriptName: 'solve.py',
      platform: 'darwin',
    },
    mkProbes()
  );
  assert.equal(fxAuto?.runtimeKind, 'docker');
  assert.equal(fxAuto?.executable, '/Applications/Docker.app/Contents/Resources/bin/docker');
  assert.ok(fxAuto?.args.includes('dolfinx/dolfinx:stable') || fxAuto?.args.includes('dolfinx/dolfinx:v0.9.0'));

  // 5. Chief Engineer REX regressions:
  // (a) FEniCSx runner='singularity' falls back to apptainer on Apptainer-only HPC systems
  const sifApptainer = await resolveFenicsxExecution(
    {
      runner: 'singularity',
      customCommand: '',
      singularityImage: '/opt/sif/dolfinx.sif',
      dockerImage: '',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: false,
      ranks: 1,
      mpiCommand: 'mpirun',
      workDir: '/hpc/case',
      scriptName: 'solve.py',
    },
    {
      commandExists: async (cmd) => cmd === 'apptainer',
      resolveCommand: async (cmd) => (cmd === 'apptainer' ? '/usr/bin/apptainer' : null),
      fileExists: async (p) => p === '/opt/sif/dolfinx.sif',
      detectSingularityEngine: async () => 'apptainer',
      detectContainerEngine: async () => null,
      containerImageExists: async () => false,
    }
  );
  assert.equal(sifApptainer?.runtimeKind, 'singularity');
  assert.equal(sifApptainer?.executable, '/usr/bin/apptainer');

  // (b) Full-path cave binary still passes ['run', 'study.export']
  const caveFull = await resolveCodeAsterExecution(
    {
      runner: '/opt/aster/bin/cave',
      dockerImage: '',
      dockerPlatform: '',
      workDir: '/work',
      targetFile: 'study.export',
      mode: 'export',
    },
    {
      commandExists: async (cmd) => cmd === '/opt/aster/bin/cave',
      resolveCommand: async (cmd) => (cmd === '/opt/aster/bin/cave' ? '/opt/aster/bin/cave' : null),
      fileExists: async () => false,
      detectSingularityEngine: async () => null,
      detectContainerEngine: async () => null,
      containerImageExists: async () => false,
    }
  );
  assert.equal(caveFull?.runtimeKind, 'native');
  assert.equal(caveFull?.executable, '/opt/aster/bin/cave');
  assert.deepEqual(caveFull?.args, ['run', 'study.export']);

  // (c) Explicit runner='docker' allows unpulled Docker Hub image tag & rejects flag-injection tags
  assert.equal(isValidContainerImageTag('dolfinx/dolfinx:v0.9.0'), true);
  assert.equal(isValidContainerImageTag('--privileged'), false);
  assert.equal(isValidContainerImageTag('bad image:tag'), false);
  assert.throws(() => buildContainerCommand('docker', '--privileged', undefined, '/work', ['python3']));

  const explicitUnpulled = await resolveFenicsxExecution(
    {
      runner: 'docker',
      customCommand: '',
      singularityImage: '',
      dockerImage: 'dolfinx/dolfinx:v0.9.0',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: false,
      ranks: 1,
      mpiCommand: 'mpirun',
      workDir: '/work/fx',
      scriptName: 'solve.py',
    },
    mkProbes([])
  );
  assert.equal(explicitUnpulled?.runtimeKind, 'docker');
  assert.ok(explicitUnpulled?.args.includes('dolfinx/dolfinx:v0.9.0'));

  const rejectedInjection = await resolveFenicsxExecution(
    {
      runner: 'docker',
      customCommand: '',
      singularityImage: '',
      dockerImage: '--privileged',
      pythonExecutable: 'python3',
      nativeDolfinxReady: false,
      useMpi: false,
      ranks: 1,
      mpiCommand: 'mpirun',
      workDir: '/work/fx',
      scriptName: 'solve.py',
    },
    mkProbes([])
  );
  assert.equal(rejectedInjection, null);

  // 6. v0.8.1 Guided Open-Source Solver Install Plans + Updated Setup Guide
  const macPlans = getOpenSourceSolverInstallPlans('darwin', 'arm64');
  assert.equal(macPlans.length, 4);
  assert.equal(macPlans.find((p) => p.id === 'fenicsx_docker')?.command, 'docker pull dolfinx/dolfinx:stable');
  assert.equal(
    macPlans.find((p) => p.id === 'salome_docker')?.command,
    'docker pull --platform linux/amd64 simvia/salome:latest'
  );
  assert.equal(
    macPlans.find((p) => p.id === 'code_aster_docker')?.command,
    'docker pull --platform linux/amd64 simvia/code_aster:stable'
  );
  const linuxPlans = getOpenSourceSolverInstallPlans('linux', 'x64');
  assert.equal(linuxPlans.find((p) => p.id === 'salome_docker')?.command, 'docker pull simvia/salome:latest');
  assert.equal(linuxPlans.find((p) => p.id === 'code_aster_docker')?.command, 'docker pull simvia/code_aster:stable');
  assert.equal(isImageMatchingSolver('simvia/code_aster:stable', 'code_aster'), true);
  assert.equal(isImageMatchingSolver('simvia/code_aster:18.1.0', 'code_aster'), true);
  const guideMd = formatSetupGuideMarkdown(null, 'auto');
  assert.ok(
    guideMd.includes('simvia/salome:latest') &&
      guideMd.includes('simvia/code_aster:stable') &&
      !guideMd.includes('simvia/code-aster') &&
      guideMd.includes('femWorkbench.installOpenSourceSolver')
  );

  // Chief Engineer REX: safe terminal quoting across Windows PowerShell, cmd.exe, and POSIX shells
  const fxPlan = macPlans.find((p) => p.id === 'fenicsx_docker')!;
  assert.equal(
    formatTerminalInstallCommand(fxPlan, 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe', 'win32', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'),
    '& "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe" pull dolfinx/dolfinx:stable'
  );
  assert.equal(
    formatTerminalInstallCommand(fxPlan, 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe', 'win32', 'C:\\Windows\\System32\\cmd.exe'),
    '"C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe" pull dolfinx/dolfinx:stable'
  );
  assert.equal(
    formatTerminalInstallCommand(fxPlan, '/Applications/My Docker/bin/docker', 'darwin', '/bin/zsh'),
    `'/Applications/My Docker/bin/docker' pull dolfinx/dolfinx:stable`
  );
  assert.equal(
    formatTerminalInstallCommand(fxPlan, '/opt/homebrew/bin/podman', 'darwin', '/bin/zsh'),
    '/opt/homebrew/bin/podman pull dolfinx/dolfinx:stable'
  );

  // 7. v0.8.2 Windows hardening: omit fenicsx_conda on win32, discover condabin on win32, filter Store stub
  const winPlans = getOpenSourceSolverInstallPlans('win32', 'x64');
  assert.equal(winPlans.some((p) => p.id === 'fenicsx_conda'), false);
  assert.equal(winPlans.some((p) => p.id === 'fenicsx_docker'), true);
  assert.equal(winPlans.some((p) => p.id === 'salome_docker'), true);
  assert.equal(winPlans.some((p) => p.id === 'code_aster_docker'), true);

  const winExtraDirs = getExtraExecutableDirs('win32', 'C:\\Users\\alice', {
    ProgramFiles: 'C:\\Program Files',
    LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
    ProgramData: 'C:\\ProgramData',
  });
  assert.ok(winExtraDirs.includes('C:\\Users\\alice\\miniforge3\\condabin'));
  assert.ok(winExtraDirs.includes('C:\\ProgramData\\miniconda3\\condabin'));

  assert.equal(
    isWindowsStorePythonStub('C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe'),
    true
  );
  assert.equal(
    isWindowsStorePythonStub('C:\\Users\\alice\\AppData\\Local\\Microsoft\\WindowsApps\\python3.12.exe'),
    true
  );
  assert.equal(isWindowsStorePythonStub('C:\\Python312\\python.exe'), false);

  // 8. v0.14.0 REX locks: pure-mesh No Field default, Rainbow default, Linux Code_Aster Docker Spack activation + UID env
  assert.equal(isInternalMetadataField('Quality_SICN'), true);
  assert.equal(isInternalMetadataField('Quality_AspectRatio'), true);
  assert.equal(isInternalMetadataField('Quality_Gamma'), true);
  assert.equal(
    chooseDefaultFieldName([
      { name: 'Quality_SICN' },
      { name: 'Quality_AspectRatio' },
      { name: 'Abaqus_Elset' },
      { name: 'ANSYS_MatID' },
      { name: 'MED_ElementFamily' },
      { name: 'Gmsh_PhysicalID' },
    ]),
    '__solid__'
  );
  assert.equal(chooseDefaultFieldName([]), '__solid__');
  assert.equal(
    chooseDefaultFieldName([{ name: 'Quality_SICN' }, { name: 'Temperature' }]),
    'Temperature'
  );
  assert.equal(
    chooseDefaultFieldName([{ name: 'RESU____DEPL' }, { name: 'SIGM_VonMises' }]),
    'SIGM_VonMises'
  );
  const defaultBm = parseViewBookmark(JSON.stringify({ version: 1, activeFieldName: '__solid__' }));
  assert.equal(defaultBm?.colormapName, 'Blue to Red Rainbow');
  assert.equal(defaultBm?.representationMode, 'surfaceEdges');

  const linuxAsterExec = await resolveCodeAsterExecution(
    {
      runner: 'docker',
      dockerImage: 'simvia/code_aster:stable',
      dockerPlatform: '',
      workDir: '/home/eng/study',
      targetFile: 'beam case.export',
      mode: 'export',
      platform: 'linux',
      arch: 'x64',
    },
    mkProbes([{ ref: 'simvia/code_aster:stable', repository: 'simvia/code_aster', tag: 'stable', size: '2.1GB' }])
  );
  assert.ok(linuxAsterExec, 'Expected Linux Code_Aster Docker resolution');
  assert.equal(linuxAsterExec.runtimeKind, 'docker');
  const expectedInner = buildCodeAsterContainerArgs('beam case.export');
  assert.deepEqual(linuxAsterExec.args.slice(-expectedInner.length), expectedInner);
  assert.ok(
    expectedInner[2].includes('_f="$1"; shift;') &&
      expectedInner[2].includes('/opt/activate.sh') &&
      expectedInner[2].includes('exec run_aster "$_f"')
  );
  // Explicit uid/gid so this Linux Docker env assertion is deterministic on Windows CI too
  const linuxAsterWithUid = buildContainerCommand(
    'docker',
    'simvia/code_aster:stable',
    undefined,
    '/home/eng/study',
    expectedInner,
    { platform: 'linux', uid: 1001, gid: 1001 }
  );
  assert.ok(linuxAsterWithUid.args.includes('1001:1001'));
  assert.ok(linuxAsterWithUid.args.includes('HOME=/tmp'));
  assert.ok(linuxAsterWithUid.args.includes('TMPDIR=/tmp'));
  assert.ok(linuxAsterWithUid.args.includes('USER=fem'));
  assert.ok(linuxAsterWithUid.args.includes('LOGNAME=fem'));

  // Priority ranking: official simvia/code_aster > code-aster > generic aster-* dev images (no salome_meca)
  const rankedAster = rankContainerImagesForSolver(
    [
      { ref: 'aster-dev:latest', repository: 'aster-dev', tag: 'latest', size: '1GB' },
      { ref: 'local/code-aster:latest', repository: 'local/code-aster', tag: 'latest', size: '2GB' },
      { ref: 'simvia/code_aster:18.1.0', repository: 'simvia/code_aster', tag: '18.1.0', size: '2GB' },
    ],
    'code_aster',
    'simvia/code_aster:stable'
  );
  assert.equal(rankedAster[0].ref, 'simvia/code_aster:18.1.0');
  assert.equal(rankedAster[1].ref, 'local/code-aster:latest');
  assert.equal(rankedAster[2].ref, 'aster-dev:latest');
  assert.equal(isImageMatchingSolver('salome_meca:2024', 'code_aster'), false);
  assert.equal(isImageMatchingSolver('salome_meca:2024', 'salome'), false);
  assert.ok(!/salome[_ -]meca/i.test(guideMd), 'Setup guide must not reference removed Salome-Meca .sif workflow');

  // 9. v0.16.0 REX: True total mesh node count (before surface compaction) across UI helper, CSV summary & PVTU merge
  assert.equal(getTotalMeshNodeCount({ numPoints: 290, metadata: { uncompactedNumPoints: 425 } }), 425);
  assert.equal(getTotalMeshNodeCount({ numPoints: 24, metadata: {} }), 24);
  assert.equal(getTotalMeshNodeCount({ numPoints: 24, metadata: { uncompactedNumPoints: 10 } }), 24);

  const vtuPath = path.resolve(process.cwd(), 'examples', 'cantilever_beam.vtu');
  const vtuXml = fs.readFileSync(vtuPath, 'utf8');
  const rawPtsMatch = /NumberOfPoints="(\d+)"/.exec(vtuXml);
  const rawCellsMatch = /NumberOfCells="(\d+)"/.exec(vtuXml);
  assert.ok(rawPtsMatch && rawCellsMatch, 'Expected NumberOfPoints & NumberOfCells in cantilever_beam.vtu');
  const groundTruthPts = Number(rawPtsMatch[1]);
  const groundTruthCells = Number(rawCellsMatch[1]);
  assert.equal(groundTruthPts, 425);
  assert.equal(groundTruthCells, 256);
  const parsedBeam = parseVtkFileBuffer(Buffer.from(vtuXml, 'utf8'), vtuPath);
  const beamTs = parsedBeam.timesteps[0];
  assert.equal(Math.floor(beamTs.points.length / 3), 290, 'Surface skin should compact to 290 exterior nodes');
  assert.equal(
    getTotalMeshNodeCount({ numPoints: Math.floor(beamTs.points.length / 3), metadata: beamTs.metadata }),
    groundTruthPts,
    'getTotalMeshNodeCount must recover exact 425 raw nodes'
  );
  const beamCaseSummary = summarizeParsedDatasetForCase('cantilever_beam.vtu', parsedBeam);
  assert.equal(beamCaseSummary.points, groundTruthPts, 'Multi-case summary must report true total 425 nodes');
  assert.equal(beamCaseSummary.volumeCells, groundTruthCells);

  // Also verify live VS Code command path: encodeFwb1 -> decodeFwbAny -> summarizeNormalizedCase
  const beamFwb = encodeFwb1(parsedBeam);
  const beamDecoded = await decodeFwbAny(beamFwb);
  const beamDecodedTs = beamDecoded.header.timesteps[0];
  assert.equal(beamDecodedTs.numPoints, 290);
  const beamFwbSummary = summarizeNormalizedCase('cantilever_beam.vtu', beamDecoded.header.format, 1, {
    numPoints: beamDecodedTs.numPoints,
    numSurfaceCells: beamDecodedTs.numSurfaceCells,
    numVolumeCells: beamDecodedTs.numVolumeCells,
    metadata: beamDecodedTs.metadata,
    fields: beamDecodedTs.fields.map((f) => ({
      name: f.name,
      numComponents: f.numComponents,
      componentNames: f.componentNames,
      data: beamDecoded.sliceFloat32(f.buffer),
    })),
  });
  assert.equal(beamFwbSummary.points, groundTruthPts, 'Decoded FWB1 multi-case summary must report true total 425 nodes');

  // PVTU multi-piece merge must sum uncompactedNumPoints across all pieces (not keep piece 0 only)
  const mergedPvtuTs = mergeParsedTimesteps([
    {
      index: 0,
      timeValue: 0,
      label: 'Step 0',
      points: new Float32Array(30),
      polys: new Uint32Array(0),
      lines: new Uint32Array(0),
      numVolumeCells: 8,
      numSurfaceCells: 6,
      cellTypesSummary: { VTK_HEXAHEDRON: 8 },
      fields: [],
      metadata: { uncompactedNumPoints: 27 },
    },
    {
      index: 0,
      timeValue: 0,
      label: 'Step 0',
      points: new Float32Array(30),
      polys: new Uint32Array(0),
      lines: new Uint32Array(0),
      numVolumeCells: 8,
      numSurfaceCells: 6,
      cellTypesSummary: { VTK_HEXAHEDRON: 8 },
      fields: [],
      metadata: { uncompactedNumPoints: 27 },
    },
  ]);
  assert.equal(mergedPvtuTs.metadata?.uncompactedNumPoints, 54);
});

test('v0.17.0 Abaqus Job Studio (.export_abaqus): parser, serializer, validator, CLI builder, .sta & .msg/.dat', () => {
  const def = createDefaultAbaqusExport('bracket_run', 'abaqus_bracket.inp');
  def.userSubroutine = 'umat_steel.for';
  def.cpus = 8;
  def.mpMode = 'threads';
  def.gpus = 1;
  def.memory = '16 gb';
  def.doublePrecision = 'explicit';
  def.outputPrecision = 'full';
  def.scratch = '/scratch/abq';
  def.extraArgs = 'domains=4 "standard_parallel=all"';

  const serialized = serializeAbaqusExport(def);
  const parsed = parseAbaqusExport(serialized);
  assert.deepEqual(parsed, def);
  assert.equal(validateAbaqusExport(parsed).filter((i) => i.severity === 'error').length, 0);

  const cliArgs = buildAbaqusCliArgs(parsed);
  assert.deepEqual(cliArgs, [
    'job=bracket_run',
    'input=abaqus_bracket.inp',
    'user=umat_steel.for',
    'scratch=/scratch/abq',
    'cpus=8',
    'mp_mode=threads',
    'gpus=1',
    'memory=16 gb',
    'double=explicit',
    'output_precision=full',
    'interactive',
    'ask_delete=OFF',
    'domains=4',
    'standard_parallel=all',
  ]);
  const datacheckArgs = buildAbaqusCliArgs(parsed, 'datacheck');
  assert.ok(datacheckArgs.includes('datacheck'));
  const preview = formatAbaqusCliPreview('abaqus', parsed);
  assert.ok(preview.includes('job=bracket_run') && preview.includes('"memory=16 gb"') && preview.includes('ask_delete=OFF'));

  // Validation catches invalid job name, missing input, and background/ask_delete warnings
  const bad = parseAbaqusExport('job = bad name\ninput =\ncpus = 0\ninteractive = OFF\nask_delete = ON\n');
  const badIssues = validateAbaqusExport(bad);
  assert.ok(badIssues.some((i) => i.severity === 'error' && i.field === 'job'));
  assert.ok(badIssues.some((i) => i.severity === 'error' && i.field === 'input'));
  assert.ok(badIssues.some((i) => i.severity === 'error' && i.field === 'cpus'));
  assert.ok(badIssues.some((i) => i.severity === 'warning' && i.field === 'interactive'));
  assert.ok(badIssues.some((i) => i.severity === 'warning' && i.field === 'askDelete'));

  // Parse realistic Abaqus/Standard .sta status output (including failed attempt 1U + completion)
  const staSample = [
    'Abaqus/Standard 2024',
    'SUMMARY OF JOB INFORMATION:',
    ' STEP  INC ATT SEVERE EQUIL TOTAL  TOTAL      STEP       INC OF',
    '               DISCON ITERS ITERS  TIME/FREQ  TIME/LPF   TIME/LPF',
    '   1     1   1U    0     5     5  0.00       0.00       0.2500',
    '   1     1   2     0     3     3  0.0625     0.0625     0.0625',
    '   1     2   1     0     2     2  0.1563     0.1563     0.09375',
    '   1     3   1     0     2     2  1.00       1.00       0.8438',
    ' THE ANALYSIS HAS COMPLETED SUCCESSFULLY',
  ].join('\n');
  const sta = parseAbaqusStaProgress(staSample);
  assert.equal(sta.status, 'completed');
  assert.equal(sta.increments.length, 4);
  assert.equal(sta.increments[0].attempts, 1);
  assert.equal(sta.increments[3].totalTime, 1.0);
  assert.ok(Math.abs(sta.increments[3].incTime - 0.8438) < 1e-6);

  const failedSta = parseAbaqusStaProgress('   1     1   5U    0     5     5  0.00       0.00       1e-5\n THE ANALYSIS HAS NOT BEEN COMPLETED\n');
  assert.equal(failedSta.status, 'failed');

  // Parse .msg / .dat ***ERROR & ***WARNING blocks
  const msgSample = [
    ' ***WARNING: THE SYSTEM MATRIX HAS 2 NEGATIVE EIGENVALUES.',
    '             CHECK BOUNDARY CONDITIONS.',
    '',
    ' ***ERROR: TOO MANY ATTEMPTS MADE FOR THIS INCREMENT',
  ].join('\n');
  const diags = parseAbaqusMsgDatDiagnostics(msgSample);
  assert.equal(diags.length, 2);
  assert.equal(diags[0].severity, 'warning');
  assert.equal(diags[0].line, 1);
  assert.ok(diags[0].message.includes('NEGATIVE EIGENVALUES') && diags[0].message.includes('BOUNDARY CONDITIONS'));
  assert.equal(diags[1].severity, 'error');
  assert.equal(diags[1].line, 4);

  // REX regression: quoted extra_args ("a=1" "b=2" and "foo bar"), unknown keys round-trip, CRLF, spaces in paths
  const crlfText = [
    'job = my_job',
    'input = "my models/plate 1.inp"',
    'user = "sub routines/umat v2.for"',
    'scratch = "/tmp/my scratch"',
    'extra_args = "a=1" "b=2" "foo bar"',
    'custom_site_queue = hpc_gpu_01',
  ].join('\r\n');
  const parsedEdge = parseAbaqusExport(crlfText);
  assert.equal(parsedEdge.input, 'my models/plate 1.inp');
  assert.equal(parsedEdge.userSubroutine, 'sub routines/umat v2.for');
  assert.equal(parsedEdge.scratch, '/tmp/my scratch');
  assert.equal(parsedEdge.extraArgs, '"a=1" "b=2" "foo bar"');
  assert.deepEqual(parsedEdge.unknownFields, { custom_site_queue: 'hpc_gpu_01' });

  const edgeArgs = buildAbaqusCliArgs(parsedEdge);
  assert.ok(edgeArgs.includes('input=my models/plate 1.inp'));
  assert.ok(edgeArgs.includes('user=sub routines/umat v2.for'));
  assert.ok(edgeArgs.includes('scratch=/tmp/my scratch'));
  assert.ok(edgeArgs.includes('a=1') && edgeArgs.includes('b=2') && edgeArgs.includes('foo bar'));

  const reserializedEdge = serializeAbaqusExport(parsedEdge);
  assert.ok(reserializedEdge.includes('custom_site_queue = hpc_gpu_01'));
  assert.equal(parseAbaqusExport(reserializedEdge).extraArgs, '"a=1" "b=2" "foo bar"');

  // CRLF .sta and .msg parsing
  assert.equal(parseAbaqusStaProgress(staSample.replace(/\n/g, '\r\n')).increments.length, 4);
  assert.equal(parseAbaqusMsgDatDiagnostics(msgSample.replace(/\n/g, '\r\n')).length, 2);

  // Cross-platform graceful terminate invocation (Windows .bat -> cmd.exe, Linux direct, invalid job rejected)
  assert.deepEqual(buildAbaqusTerminateInvocation('C:\\SIMULIA\\Commands\\abaqus.bat', 'bracket_1', 'win32'), {
    file: 'cmd.exe',
    args: ['/d', '/c', 'C:\\SIMULIA\\Commands\\abaqus.bat', 'terminate', 'job=bracket_1'],
  });
  assert.deepEqual(buildAbaqusTerminateInvocation('/opt/abaqus/Commands/abaqus', 'bracket_1', 'linux'), {
    file: '/opt/abaqus/Commands/abaqus',
    args: ['terminate', 'job=bracket_1'],
  });
  assert.equal(buildAbaqusTerminateInvocation('/opt/abaqus/Commands/abaqus', 'bad; rm -rf /', 'linux'), null);
  assert.equal(buildAbaqusTerminateInvocation('', 'bracket_1', 'linux'), null);
});

test('v0.17.1 Abaqus Auto-Discovery & Version Ranking (Windows + Linux standard SIMULIA dirs)', async () => {
  const winDirs = getStandardAbaqusSearchDirs('win32', 'C:\\Users\\eng', {
    ProgramFiles: 'C:\\Program Files',
    SIMULIA_HOME: 'F:\\SIMULIA',
  });
  assert.ok(winDirs.includes('F:\\SIMULIA\\Commands'));
  assert.ok(winDirs.includes('C:\\SIMULIA\\Commands'));
  assert.ok(winDirs.includes('C:\\Program Files\\Dassault Systemes\\SIMULIA\\Commands'));

  const linDirs = getStandardAbaqusSearchDirs('linux', '/home/eng', { SIMULIA_HOME: '/apps/SIMULIA' });
  assert.ok(linDirs.includes('/apps/SIMULIA/Commands'));
  assert.ok(linDirs.includes('/opt/SIMULIA/Commands'));
  assert.ok(linDirs.includes('/opt/abaqus/Commands'));
  assert.ok(linDirs.includes('/home/eng/SIMULIA/Commands'));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fem-abq-disc-'));
  try {
    const cmdDir = path.join(tmpRoot, 'Commands');
    fs.mkdirSync(cmdDir, { recursive: true });
    const abq6141 = path.join(cmdDir, 'abq6141');
    const abq2022 = path.join(cmdDir, 'abq2022');
    const abq2025 = path.join(cmdDir, 'abq2025');
    const abqCanon = path.join(cmdDir, 'abaqus');
    const unrelated = path.join(cmdDir, 'README.txt');
    const explicitBin = path.join(tmpRoot, 'custom_abaqus');
    for (const f of [abq6141, abq2022, abq2025, abqCanon, unrelated, explicitBin]) {
      fs.writeFileSync(f, '#!/bin/sh\n', { mode: 0o755 });
    }

    const found = await discoverAbaqusExecutables({
      platform: 'linux',
      pathCandidates: [],
      extraDirs: [cmdDir],
      envVars: {},
    });
    assert.deepEqual(
      found.map((c) => path.basename(c.path)),
      ['abaqus', 'abq2025', 'abq2022', 'abq6141']
    );

    assert.equal(isAutoAbaqusSetting(''), true);
    assert.equal(isAutoAbaqusSetting('abaqus'), true);
    assert.equal(isAutoAbaqusSetting('AUTO'), true);
    assert.equal(isAutoAbaqusSetting(explicitBin), false);

    // Explicit user path always takes priority over auto-discovery
    const resolvedExplicit = await resolveAbaqusExecutable(explicitBin, {
      platform: 'linux',
      pathCandidates: [],
      extraDirs: [cmdDir],
      envVars: {},
    });
    assert.equal(resolvedExplicit, explicitBin);

    // Empty / 'abaqus' / 'auto' all fall back to top auto-discovered SIMULIA launcher
    for (const autoVal of ['', 'abaqus', 'auto']) {
      const resolvedAuto = await resolveAbaqusExecutable(autoVal, {
        platform: 'linux',
        pathCandidates: [],
        extraDirs: [cmdDir],
        envVars: {},
      });
      assert.equal(resolvedAuto, abqCanon);
    }

    // Windows .bat discovery & ranking (abaqus.bat > abq2025hf2.bat > abq2024.bat)
    const winDir = path.join(tmpRoot, 'WinCommands');
    fs.mkdirSync(winDir, { recursive: true });
    for (const name of ['abq2024.bat', 'abq2025hf2.bat', 'abaqus.bat', 'notes.txt']) {
      fs.writeFileSync(path.join(winDir, name), '@echo off\r\n');
    }
    const winFound = await discoverAbaqusExecutables({
      platform: 'win32',
      pathCandidates: [],
      extraDirs: [winDir],
      envVars: {},
    });
    assert.deepEqual(
      winFound.map((c) => path.win32.basename(c.path)),
      ['abaqus.bat', 'abq2025hf2.bat', 'abq2024.bat']
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('v0.18.0 Chief Engineer Hardening: safe template quoting, .rst/.rth not default editor, AWP_ROOT251', async () => {
  // Space-containing paths are auto-quoted without double-quoting already-quoted placeholders
  const expanded = expandCommandTemplate('cd {dir} && abaqus job={stem} input="{file}" cpus={ranks}', {
    file: 'my bracket 1.inp',
    stem: 'my bracket 1',
    dir: '/tmp/my project dir',
    ranks: 8,
  });
  assert.equal(
    expanded,
    'cd "/tmp/my project dir" && abaqus job="my bracket 1" input="my bracket 1.inp" cpus=8'
  );
  // Composite quoted placeholders & nested bash -lc quotes must never emit nested double-quotes
  assert.equal(
    expandCommandTemplate('python3 "{dir}/{file}"', {
      file: 'my file.py',
      stem: 'my file',
      dir: '/tmp/my dir',
    }),
    'python3 "/tmp/my dir/my file.py"'
  );
  assert.equal(
    expandCommandTemplate('wsl -d Ubuntu -- bash -lc "cd \'{wslDir}\' && python3 {file}"', {
      file: 'my file.py',
      stem: 'my file',
      dir: 'C:\\My Models',
    }),
    'wsl -d Ubuntu -- bash -lc "cd \'/mnt/c/My Models\' && python3 my file.py"'
  );

  // package.json must not hijack *.rst / *.rth at default priority
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
    contributes: { customEditors: Array<{ viewType: string; selector: Array<{ filenamePattern: string }> }> };
  };
  const viewerEd = pkg.contributes.customEditors.find((e) => e.viewType === 'femWorkbench.viewer');
  assert.ok(viewerEd);
  const pats = viewerEd.selector.map((s) => s.filenamePattern);
  assert.equal(pats.includes('*.rst'), false);
  assert.equal(pats.includes('*.rth'), false);

  // ANSYS .rst never invokes the dead-end Python bridge even if AWP_ROOT251 is present
  const prev251 = process.env.AWP_ROOT251;
  try {
    process.env.AWP_ROOT251 = '/opt/ansys_inc/v251';
    const diag = await buildProprietaryOfflineError('/tmp/fake_model.rst', '');
    assert.equal(diag.canInvokePythonBridge, false);
  } finally {
    if (prev251 === undefined) delete process.env.AWP_ROOT251;
    else process.env.AWP_ROOT251 = prev251;
  }
});

test('v0.19.0 Z-set Job Studio (.export_zset): parser, serializer, CLI builder, .msg monitor & Z7PATH discovery', async () => {
  const def = createDefaultZsetExport('zset_cube.inp');
  def.cpus = 8;
  def.solver = 'mumps';
  def.memory = '4096';
  def.restart = true;
  def.verbose = true;
  def.extraArgs = '-d 2 "custom arg"';
  def.unknownFields = { site_queue: 'fem_cluster' };

  const text = serializeZsetExport(def);
  const parsed = parseZsetExport(text.replace(/\n/g, '\r\n'));
  assert.deepEqual(parsed, def);
  assert.equal(validateZsetExport(parsed).length, 0);

  const cliArgs = buildZsetCliArgs(parsed);
  assert.deepEqual(cliArgs, ['-p', '8', '-S', 'mumps', '-m', '4096', '-r', '-v', '-d', '2', 'custom arg', 'zset_cube']);
  const preview = formatZsetCliPreview('Zrun', parsed);
  assert.ok(preview.includes('Zrun -p 8 -S mumps -m 4096 -r -v') && preview.endsWith('zset_cube'));

  const badIssues = validateZsetExport(parseZsetExport('problem = bad name\ncpus = 0\n'));
  assert.ok(badIssues.some((i) => i.field === 'problem' && i.severity === 'error'));
  assert.ok(badIssues.some((i) => i.field === 'cpus' && i.severity === 'error'));

  const msgSample = [
    'INCREMENT 1 TIME = 0.5 DTIME = 0.5',
    '  ITER 1 RESIDUAL = 1.2e-2',
    '  ITER 2 RESIDUAL = 3.4e-7',
    'WARNING: LARGE STRAIN INCREMENT DETECTED',
    'INCREMENT 2 TIME = 1.0 DTIME = 0.5',
    '  ITER 1 RESIDUAL = 4.5e-8',
    'JOB FINISHED',
  ].join('\r\n');
  const prog = parseZsetMsgProgress(msgSample);
  assert.equal(prog.status, 'completed');
  assert.equal(prog.increments.length, 2);
  assert.equal(prog.increments[0].iterations, 2);
  assert.ok(Math.abs(prog.increments[1].residual - 4.5e-8) < 1e-12);
  const diags = parseZsetMsgDiagnostics(msgSample);
  assert.equal(diags.length, 1);
  assert.equal(diags[0].severity, 'warning');
  assert.equal(diags[0].line, 4);

  // Z7PATH auto-discovery
  const dirs = getStandardZsetSearchDirs('linux', '/home/eng', { Z7PATH: '/opt/Z9.2' });
  assert.ok(dirs.includes('/opt/Z9.2/bin'));
  assert.equal(isAutoZsetSetting(''), true);
  assert.equal(isAutoZsetSetting('Zrun'), true);
  assert.equal(isAutoZsetSetting('/custom/Zrun'), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fem-zset-disc-'));
  try {
    const binDir = path.join(tmpRoot, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeZrun = path.join(binDir, 'Zrun');
    fs.writeFileSync(fakeZrun, '#!/bin/sh\n', { mode: 0o755 });
    const found = await discoverZsetExecutables({
      platform: 'linux',
      pathCandidates: [],
      extraDirs: [binDir],
      envVars: { Z7PATH: tmpRoot },
    });
    assert.equal(found.length, 1);
    assert.equal(found[0].source, 'env');
    assert.equal(await resolveZsetExecutable('Zrun', { platform: 'linux', pathCandidates: [], extraDirs: [binDir], envVars: { Z7PATH: tmpRoot } }), fakeZrun);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('v0.20.0 ANSYS MAPDL Job Studio (.export_ansys): parser, CLI builder, .mntr/.out & AWP_ROOTxxx discovery', async () => {
  const def = createDefaultAnsysExport('ansys_beam', 'ansys_beam.cdb');
  def.np = 8;
  def.mode = 'smp';
  def.memory = '8192';
  def.dbMemory = '2048';
  def.license = 'ansys';
  def.gpus = 1;
  def.extraArgs = '-s noread "custom opt"';
  def.unknownFields = { hpc_account: 'mech_proj' };

  const text = serializeAnsysExport(def);
  const parsed = parseAnsysExport(text.replace(/\n/g, '\r\n'));
  assert.deepEqual(parsed, def);
  assert.equal(validateAnsysExport(parsed).length, 0);

  const cliArgs = buildAnsysCliArgs(parsed);
  assert.deepEqual(cliArgs, [
    '-b',
    '-j',
    'ansys_beam',
    '-i',
    'ansys_beam.cdb',
    '-o',
    'ansys_beam.out',
    '-np',
    '8',
    '-smp',
    '-m',
    '8192',
    '-db',
    '2048',
    '-p',
    'ansys',
    '-acc',
    'nvidia',
    '-na',
    '1',
    '-s',
    'noread',
    'custom opt',
  ]);
  const preview = formatAnsysCliPreview('ansys251', parsed);
  assert.ok(preview.includes('ansys251 -b -j ansys_beam -i ansys_beam.cdb') && preview.includes('-acc nvidia -na 1'));

  const mntrSample = [
    'SOLUTION MONITORING INFO IS WRITTEN TO FILE= ansys_beam.mntr',
    '    1     1     1     2     2   0.500000E+00   0.500000E+00',
    '    1     2     1     1     3   0.100000E+01   0.500000E+00',
    'SOLUTION IS DONE',
  ].join('\r\n');
  const mntr = parseAnsysMntrProgress(mntrSample);
  assert.equal(mntr.status, 'completed');
  assert.equal(mntr.substeps.length, 2);
  assert.equal(mntr.substeps[1].cumIter, 3);
  assert.ok(Math.abs(mntr.substeps[1].time - 1.0) < 1e-6);

  const outSample = [
    ' *** WARNING ***                         CP =       0.422   TIME= 12:00:01',
    ' Element 12 shape warning.',
    '',
    ' *** ERROR ***                           CP =       0.800   TIME= 12:00:02',
    ' Insufficient memory.',
  ].join('\r\n');
  const diags = parseAnsysOutDiagnostics(outSample);
  assert.equal(diags.length, 2);
  assert.equal(diags[0].severity, 'warning');
  assert.equal(diags[1].severity, 'error');

  // AWP_ROOTxxx auto-discovery (newest version ranked first)
  const dirs = getStandardAnsysSearchDirs('linux', { AWP_ROOT241: '/opt/ansys/v241', AWP_ROOT252: '/opt/ansys/v252' });
  assert.equal(dirs[0], '/opt/ansys/v252/ansys/bin');
  assert.equal(dirs[1], '/opt/ansys/v241/ansys/bin');
  assert.equal(isAutoAnsysSetting(''), true);
  assert.equal(isAutoAnsysSetting('ansys'), true);
  assert.equal(isAutoAnsysSetting('/custom/ansys251'), false);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fem-ansys-disc-'));
  try {
    const binDir = path.join(tmpRoot, 'ansys', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const a241 = path.join(binDir, 'ansys241');
    const a252 = path.join(binDir, 'ansys252');
    fs.writeFileSync(a241, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(a252, '#!/bin/sh\n', { mode: 0o755 });
    const found = await discoverAnsysExecutables({
      platform: 'linux',
      pathCandidates: [],
      extraDirs: [binDir],
      envVars: { AWP_ROOT252: tmpRoot },
    });
    assert.deepEqual(
      found.map((c) => path.basename(c.path)),
      ['ansys252', 'ansys241']
    );
    assert.equal(found[0].source, 'env');
    assert.equal(await resolveAnsysExecutable('ansys', { platform: 'linux', pathCandidates: [], extraDirs: [binDir], envVars: { AWP_ROOT252: tmpRoot } }), a252);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('v0.21.0 FEniCSx Run & PETSc Studio: PETSC_OPTIONS builder & SNES/KSP monitor parser', () => {
  const cfg = createDefaultFenicsxStudioConfig('dolfinx/dolfinx:stable', 4);
  cfg.kspType = 'cg';
  cfg.pcType = 'lu';
  cfg.luSolver = 'mumps';
  cfg.extraPetscOptions = '-ksp_rtol 1e-10';
  const opts = buildPetscOptionsString(cfg, '.fwb_petsc_monitor.log');
  assert.equal(
    opts,
    '-ksp_type cg -pc_type lu -pc_factor_mat_solver_type mumps -snes_monitor ascii:.fwb_petsc_monitor.log -ksp_monitor ascii:.fwb_petsc_monitor.log -ksp_rtol 1e-10'
  );

  const sample = [
    '  0 SNES Function norm 1.500000000000e+00',
    '    0 KSP Residual norm 1.500000000000e+00',
    '    1 KSP Residual norm 2.340000000000e-05',
    '  1 SNES Function norm 1.200000000000e-06',
    '  2 SNES Function norm 3.100000000000e-12',
    '  Nonlinear solve converged due to CONVERGED_FNORM_RELATIVE iterations 2',
  ].join('\n');
  const parsed = parsePetscMonitorOutput(sample);
  assert.equal(parsed.status, 'completed');
  assert.equal(parsed.snes.length, 3);
  assert.equal(parsed.ksp.length, 2);
  assert.ok(Math.abs(parsed.snes[2].norm - 3.1e-12) < 1e-16);
  assert.equal(parsePetscMonitorOutput('Linear solve did not converge due to DIVERGED_ITS').status, 'failed');
});

test('v0.21.1 P0: ANSYS .rst never invokes dead-end Python bridge even with AWP_ROOT env set', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-rst-p0-'));
  const prev = process.env.AWP_ROOT252;
  try {
    process.env.AWP_ROOT252 = tmpDir;
    const rstPath = path.join(tmpDir, 'model.rst');
    const vtuPath = path.join(tmpDir, 'model.vtu');
    fs.writeFileSync(rstPath, Buffer.from('FAKE_RST'));
    fs.writeFileSync(vtuPath, '<VTKFile type="UnstructuredGrid"></VTKFile>');
    const res = await buildProprietaryOfflineError(rstPath, '');
    assert.equal(res.canInvokePythonBridge, false);
    assert.equal(res.companionAutoOpen?.path, vtuPath);
    assert.match(res.errorMessage, /ANSYS \.rst.*PyDPF/i);
  } finally {
    if (prev === undefined) delete process.env.AWP_ROOT252;
    else process.env.AWP_ROOT252 = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.23.0 Webview modular helpers: meshGeometryHelpers, colorbarUi & mediaExport', async () => {
  const polys = new Uint32Array([3, 0, 1, 2, 4, 2, 3, 4, 5]);
  assert.deepEqual(getCellVertices(polys, 0), [0, 1, 2]);
  assert.deepEqual(getCellVertices(polys, 1), [2, 3, 4, 5]);
  assert.deepEqual(getCellVertices(polys, 99), []);

  const origNodeIds = new Uint32Array([101, 202, 303]);
  assert.equal(displaySparseId(origNodeIds, 1), 202);
  assert.equal(displaySparseId(null, 1), 2);
  const nCache = new Map<number, number>();
  assert.equal(resolveNodeIndexByDisplayId(origNodeIds, nCache, 3, 303), 2);
  assert.equal(resolveNodeIndexByDisplayId(origNodeIds, nCache, 3, 999), -1);

  const origCellIds = new Uint32Array([10, 20]);
  const cCache = new Map<number, number>();
  assert.equal(resolveCellIndexByDisplayId(origCellIds, null, cCache, 2, 20), 1);

  const warped = computeWarpedPointsArray(
    new Float32Array([0, 0, 0, 1, 2, 3]),
    new Float32Array([1, 0, -1, 0, 2, 0]),
    2,
    3,
    10
  );
  assert.deepEqual(Array.from(warped), [10, 0, -10, 1, 22, 3]);

  const masks = computeGroupMasksForStep({
    selectedGroupKeys: new Set(['g1']),
    groupMetaByKey: new Map([
      ['g1', { name: 'Top', kind: 'element', surfaceCellIndices: [1], nodeIndices: [2, 3] }],
    ]),
    polys,
    isVolumeSlice: false,
    isolateNodeGroupCells: false,
    getFieldData: () => null,
  });
  assert.deepEqual(Array.from(masks.allowedCells ?? []), [1]);

  assert.equal(
    formatFieldComponentLabel(
      {
        name: 'SIG',
        association: 'point',
        provenance: 'raw',
        numComponents: 6,
        numTuples: 2,
        componentNames: ['SXX', 'SYY', 'SZZ', 'SXY', 'SYZ', 'SXZ'],
        unit: 'MPa',
        sourceName: 'SIG',
        min: 0,
        max: 100,
        magnitudeMin: 0,
        magnitudeMax: 100,
        buffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
      },
      '__von_mises__'
    ),
    ' (VM)'
  );
  assert.ok(buildGotoBarHtml('node', 42, true, true).includes('value="42"'));

  const enc = encodeFwb1({
    sourcePath: '/tmp/test_beam.vtu',
    format: 'vtu',
    solverHint: 'fenicsx',
    warnings: [],
    timesteps: [
      {
        index: 0,
        timeValue: 0,
        label: 't=0',
        points: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        polys: new Uint32Array([3, 0, 1, 2]),
        lines: new Uint32Array(0),
        numSurfaceCells: 1,
        numVolumeCells: 0,
        cellTypesSummary: { VTK_TRIANGLE: 1 },
        fields: [],
      },
    ],
  });
  const dec = await decodeFwbAny(enc);
  const tbl = buildSmeshInfoTableHtml(dec.header.timesteps[0], [0, 1, 0, 1, 0, 0], (v) => v.toFixed(1));
  assert.ok(tbl.includes('TRIANGLE') && tbl.includes('1.0 × 1.0 × 0.0'));
  const rep = buildTechnicalReportExport(dec, dec.header.timesteps[0], 'test_beam.vtu');
  assert.equal(rep.suggestedName, 'test_beam_technical_report.csv');
  assert.ok(rep.csvContent.includes('test_beam.vtu'));
});
