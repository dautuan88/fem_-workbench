import '@kitware/vtk.js/Rendering/OpenGL/Profiles/Geometry.js';
import '@kitware/vtk.js/Rendering/OpenGL/Profiles/Glyph.js';

import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray.js';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray.js';
import vtkPoints from '@kitware/vtk.js/Common/Core/Points.js';
import vtkPlane from '@kitware/vtk.js/Common/DataModel/Plane.js';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData.js';
import vtkClipPolyData from '@kitware/vtk.js/Filters/Core/ClipPolyData.js';
import vtkCutter from '@kitware/vtk.js/Filters/Core/Cutter.js';
import vtkOutlineFilter from '@kitware/vtk.js/Filters/General/OutlineFilter.js';
import vtkArrowSource from '@kitware/vtk.js/Filters/Sources/ArrowSource.js';
import vtkLineSource from '@kitware/vtk.js/Filters/Sources/LineSource.js';
import vtkPlaneSource from '@kitware/vtk.js/Filters/Sources/PlaneSource.js';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource.js';
import vtkGestureCameraManipulator from '@kitware/vtk.js/Interaction/Manipulators/GestureCameraManipulator.js';
import vtkMouseCameraTrackballPanManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballPanManipulator.js';
import vtkMouseCameraTrackballRotateManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballRotateManipulator.js';
import vtkMouseCameraTrackballZoomManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomManipulator.js';
import vtkMouseCameraTrackballZoomToMouseManipulator from '@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomToMouseManipulator.js';
import vtkInteractorStyleManipulator from '@kitware/vtk.js/Interaction/Style/InteractorStyleManipulator.js';
import vtkOrientationMarkerWidget from '@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget.js';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor.js';
import vtkAxesActor from '@kitware/vtk.js/Rendering/Core/AxesActor.js';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction.js';
import { Scale as LutScale } from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/Constants.js';
import vtkColorMaps from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/ColorMaps.js';
import vtkGlyph3DMapper from '@kitware/vtk.js/Rendering/Core/Glyph3DMapper.js';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper.js';
import { ColorMode, ScalarMode } from '@kitware/vtk.js/Rendering/Core/Mapper/Constants.js';
import vtkCellPicker from '@kitware/vtk.js/Rendering/Core/CellPicker.js';
import vtkPointPicker from '@kitware/vtk.js/Rendering/Core/PointPicker.js';
import { Representation } from '@kitware/vtk.js/Rendering/Core/Property/Constants.js';
import vtkGenericRenderWindow from '@kitware/vtk.js/Rendering/Misc/GenericRenderWindow.js';

import { DecodedFwbPayload, decodeFwb1, decodeFwbAny } from '../parsers/fwbCodec.js';
import {
  FieldAssociation,
  FwbBufferRef,
  FwbFieldMeta,
  FwbGroupMeta,
  FwbTimestepMeta,
  HostToWebviewMessage,
  WebviewToHostMessage,
} from '../types/fem.js';
import {
  AsmeLinearizationResult,
  buildShrunkPolysAndPoints,
  buildTechnicalReportCsv,
  chooseDefaultComponent,
  chooseDefaultFieldName,
  ColorScaleMode,
  computeAsmeStressLinearization,
  computeAsmeTensorStressLinearization,
  computeFieldDifference,
  computeGroupSurfaceIntegral,
  computeHistogramBins,
  computeMinMaxLocations,
  computePercentileRange,
  computeSlicePlaneGeometry,
  computeSmeshQualityReport,
  computeStressInvariantFromBuffer,
  computeSurfaceTopologyDiagnostics,
  computeSymmetricRange,
  extractTopKTuples,
  ExtremeTupleRow,
  getCustomColormapPreset,
  getDiagnosticGuide,
  getTotalMeshNodeCount,
  isGmshDatasetHeader,
  isInternalMetadataField,
  isStressInvariantMode,
  mapPolyDataCellToPolyIndex,
  MousePreset,
  normalizeVec3,
  parseViewBookmark,
  serializeViewBookmark,
  SmeshQualityMetricKey,
  SmeshQualityReport,
  TopologyDiagnostics,
  ViewBookmark,
} from './caeHelpers.js';
import {
  buildWebviewShellHtml,
  COLORMAP_CHOICES,
  extremeRowsToCsv,
  renderLineProfileSvg,
  renderQualityHistogramSvg,
  renderTimeSeriesSvg,
} from './charts.js';
import {
  evaluateCalculatorExpression,
  FieldLookupEntry,
  filterPolys,
  filterPolysByThreshold,
  findSurfaceCellsTouchingNodes,
  LineSample,
  sampleScalarAlongLine,
  sampleTensorAlongLine,
} from './filters.js';

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
};

const vscode = acquireVsCodeApi();

function computeScalarArray(
  field: FwbFieldMeta,
  raw: Float32Array,
  componentMode: string
): Float32Array {
  const n = field.numTuples;
  const nc = field.numComponents;
  if (nc === 1) return raw;

  if (componentMode === '__magnitude__') {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      const base = i * nc;
      for (let c = 0; c < nc; c++) {
        const v = raw[base + c];
        s += v * v;
      }
      out[i] = Math.sqrt(s);
    }
    return out;
  }

  if (isStressInvariantMode(componentMode) && (nc === 4 || nc === 6 || nc === 9)) {
    return computeStressInvariantFromBuffer(raw, nc, componentMode, field.componentNames);
  }

  const idx = Math.max(0, Math.min(nc - 1, parseInt(componentMode, 10) || 0));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = raw[i * nc + idx];
  }
  return out;
}

function arrayMinMax(arr: Float32Array): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min)) return [0, 1];
  if (min === max) return [min, min + 1e-9];
  return [min, max];
}

function formatNum(v: number): string {
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e4 || a < 1e-2) return v.toExponential(3);
  return v.toPrecision(4);
}

interface CustomCalcField {
  meta: FwbFieldMeta;
  data: Float32Array;
}

class FemWebviewApp {
  private payload: DecodedFwbPayload | null = null;
  private slicePayload: DecodedFwbPayload | null = null;
  private comparePayload: DecodedFwbPayload | null = null;
  private compareVisible = false;
  private compareLinkCamera = true;
  private compareDiffEnabled = false;
  private compareGrw: ReturnType<typeof vtkGenericRenderWindow.newInstance> | null = null;
  private comparePolyData = vtkPolyData.newInstance();
  private compareMapper = vtkMapper.newInstance();
  private compareActor = vtkActor.newInstance();
  private isSyncingCompareCam = false;
  private tableVisible = false;
  private lastExtremeRows: ExtremeTupleRow[] = [];
  private elgaCloudEnabled = false;
  private subdivideQuadraticEnabled = false;
  private asmeSclEnabled = false;
  private lastAsmeScl: AsmeLinearizationResult | null = null;
  private activeMediaRecorder: MediaRecorder | null = null;
  private activeRecordingStream: MediaStream | null = null;
  private recordingAborted = false;
  private recordingAutoStopTimer: ReturnType<typeof setTimeout> | null = null;
  private lodEnabled = false;
  private lodActive = false;
  private lastPickedPointId: number | null = null;
  private lastTimeSamples: Array<{ timeValue: number; label: string; value: number; xyz: [number, number, number] }> = [];
  private customFields: CustomCalcField[] = [];
  private activeStep = 0;
  private activeFieldName = '__solid__';
  private activeComponent = '__magnitude__';
  private colormapName = 'Blue to Red Rainbow';
  private autoRange = true;
  private customMin = 0;
  private customMax = 1;
  private colorBands = 256;
  private colorScale: ColorScaleMode = 'linear';
  private colorUnit = '';
  private yieldClampEnabled = false;
  private yieldLimit = 250;
  private globalRangeLocked = false;
  private representationMode: 'surface' | 'surfaceEdges' | 'wireframe' | 'points' = 'surfaceEdges';
  private opacity = 1.0;
  private bgMode: 'slate' | 'light' | 'navy' = 'slate';
  private mousePreset: MousePreset = 'paraview';
  private focusHud = false;
  private sidebarTab: 'all' | 'model' | 'color' | 'filters' | 'gmsh' = 'all';
  private sourceVisible = true;
  private outlineEnabled = false;
  private deformEnabled = false;
  private undeformedGhostEnabled = false;
  private deformFieldName = '';
  private deformScale = 1.0;
  private loadedSourcePath: string | null = null;
  private activeFieldMeta: FwbFieldMeta | null = null;
  private warpPtsScratch: Float32Array | null = null;
  private ghostGeomKey: string | null = null;
  private warpHarmonicEnabled = false;
  private harmonicPhase = Math.PI / 2;
  private harmonicTimer: number | null = null;
  private shrinkFactor = 1.0;
  private freeEdgesEnabled = false;
  private pickCadEnabled = false;
  private activeCellToSourceCell: Uint32Array | null = null;
  private showBcSymbols = true;
  private thresholdEnabled = false;
  private threshMin = -Infinity;
  private threshMax = Infinity;
  private sliceMode: 'off' | 'clip' | 'slice' | 'volumeSlice' = 'off';
  private sliceAxis: 'x' | 'y' | 'z' | 'diag' | 'custom' = 'z';
  private sliceNormal: [number, number, number] = [0, 0, 1];
  private slicePercent = 50;
  private sliceFlip = false;
  private slicePreviewEnabled = true;
  private glyphEnabled = false;
  private glyphFieldName = '';
  private glyphStride = 2;
  private glyphScale = 1.0;
  private plotLineEnabled = false;
  private plotAxis: 'x' | 'y' | 'z' | 'picked' | 'overTime' = 'x';
  private pickedLinePts: Array<[number, number, number]> = [];
  private lastLineSamples: LineSample[] = [];
  private probeEnabled = false;
  private elemInfoEnabled = false;
  private measureEnabled = false;
  private measurePts: Array<{ id: number; pos: [number, number, number] }> = [];
  private parallelProjection = false;
  private showNodeIds = false;
  private showElemIds = false;
  private idOverlayHasPixels = false;
  private activeQualityMetric: SmeshQualityMetricKey | 'off' = 'off';
  private cachedSmeshQuality: SmeshQualityReport | null = null;
  private cachedSmeshQualityKey: string | null = null;
  private preShrinkRenderPoints: Float32Array = new Float32Array(0);
  private preShrinkRenderPolys: Uint32Array = new Uint32Array(0);
  private activeOriginalNodeIds: Uint32Array | null = null;
  private activeOriginalCellIds: Uint32Array | null = null;
  private origNodeIdToIdx = new Map<number, number>();
  private origCellIdToSrcCell = new Map<number, number>();
  private minMaxPinsEnabled = false;
  private minMaxWorldPts: {
    minPos: [number, number, number];
    maxPos: [number, number, number];
    minVal: number;
    maxVal: number;
  } | null = null;
  private axesEnabled = true;
  private cachedTopoKey: string | null = null;
  private cachedTopoResult: TopologyDiagnostics | null = null;
  private volumeSliceDebounceTimer: number | null = null;
  private playTimer: number | null = null;
  private playFps = 2;
  private playBounce = false;
  private playDirection: 1 | -1 = 1;

  private activeRenderPoints: Float32Array = new Float32Array(0);
  private activeRenderPolys: Uint32Array = new Uint32Array(0);
  private activeRenderScalars: Float32Array = new Float32Array(0);
  private activeRenderAssoc: FieldAssociation = 'point';

  private transferChunks = new Map<
    string,
    { total: number; buffer: Uint8Array; kind: 'dataset' | 'slice' | 'compare' | 'timestep'; timestepIndex?: number }
  >();
  private lazyStepPayloads = new Map<number, DecodedFwbPayload>();
  private pendingTimesteps = new Set<number>();
  private selectedGroupKeys = new Set<string>();
  private isolateNodeGroupCells = false;
  private groupFilterText = '';
  private groupMetaByKey = new Map<string, FwbGroupMeta>();

  // VTK pipeline objects
  private webglFailed = false;
  private grw?: ReturnType<typeof vtkGenericRenderWindow.newInstance>;
  private polyData = vtkPolyData.newInstance();
  private mapper = vtkMapper.newInstance();
  private actor = vtkActor.newInstance();
  private lut = vtkColorTransferFunction.newInstance();
  private compareLut = vtkColorTransferFunction.newInstance();
  private groupNodesPolyData = vtkPolyData.newInstance();
  private groupNodesMapper = vtkMapper.newInstance();
  private groupNodesActor = vtkActor.newInstance();
  private groupLinesPolyData = vtkPolyData.newInstance();
  private groupLinesMapper = vtkMapper.newInstance();
  private groupLinesActor = vtkActor.newInstance();
  private plane = vtkPlane.newInstance();
  private clipper = vtkClipPolyData.newInstance();
  private cutter = vtkCutter.newInstance();
  private outlineFilter = vtkOutlineFilter.newInstance();
  private outlineMapper = vtkMapper.newInstance();
  private outlineActor = vtkActor.newInstance();
  private ghostPolyData = vtkPolyData.newInstance();
  private ghostMapper = vtkMapper.newInstance();
  private ghostActor = vtkActor.newInstance();
  private cadPtsPolyData = vtkPolyData.newInstance();
  private cadPtsMapper = vtkMapper.newInstance();
  private cadPtsActor = vtkActor.newInstance();
  private cadLinesPolyData = vtkPolyData.newInstance();
  private cadLinesMapper = vtkMapper.newInstance();
  private cadLinesActor = vtkActor.newInstance();
  private glyphPolyData = vtkPolyData.newInstance();
  private arrowSource = vtkArrowSource.newInstance();
  private glyphMapper = vtkGlyph3DMapper.newInstance();
  private glyphActor = vtkActor.newInstance();
  private slicePlaneSource = vtkPlaneSource.newInstance();
  private slicePreviewMapper = vtkMapper.newInstance();
  private slicePreviewActor = vtkActor.newInstance();
  private measureLineSource = vtkLineSource.newInstance();
  private measureMapper = vtkMapper.newInstance();
  private measureActor = vtkActor.newInstance();
  private measureNodeASource = vtkSphereSource.newInstance({ thetaResolution: 18, phiResolution: 18 });
  private measureNodeAMapper = vtkMapper.newInstance();
  private measureNodeAActor = vtkActor.newInstance();
  private measureNodeBSource = vtkSphereSource.newInstance({ thetaResolution: 18, phiResolution: 18 });
  private measureNodeBMapper = vtkMapper.newInstance();
  private measureNodeBActor = vtkActor.newInstance();
  private probeNodeSource = vtkSphereSource.newInstance({ thetaResolution: 18, phiResolution: 18 });
  private probeNodeMapper = vtkMapper.newInstance();
  private probeNodeActor = vtkActor.newInstance();
  private probeElemPolyData = vtkPolyData.newInstance();
  private probeElemMapper = vtkMapper.newInstance();
  private probeElemActor = vtkActor.newInstance();
  private pickLineSource = vtkLineSource.newInstance();
  private pickLineMapper = vtkMapper.newInstance();
  private pickLineActor = vtkActor.newInstance();
  private freeEdgesPolyData = vtkPolyData.newInstance();
  private freeEdgesMapper = vtkMapper.newInstance();
  private freeEdgesActor = vtkActor.newInstance();
  private bcPtsPolyData = vtkPolyData.newInstance();
  private bcPtsMapper = vtkMapper.newInstance();
  private bcPtsActor = vtkActor.newInstance();
  private loadGlyphPolyData = vtkPolyData.newInstance();
  private loadArrowSource = vtkArrowSource.newInstance();
  private loadGlyphMapper = vtkGlyph3DMapper.newInstance();
  private loadGlyphActor = vtkActor.newInstance();
  private elgaCloudPolyData = vtkPolyData.newInstance();
  private elgaCloudMapper = vtkMapper.newInstance();
  private elgaCloudActor = vtkActor.newInstance();
  private orientationWidget: ReturnType<typeof vtkOrientationMarkerWidget.newInstance> | null = null;
  private pointPicker = vtkPointPicker.newInstance();
  private cellPicker = vtkCellPicker.newInstance();

  private showCadCurves = true;
  private showCadPoints = true;
  private gmshMeshDim = 3;
  private gmshRefineSteps = 0;

  // DOM elements
  private elViewport!: HTMLElement;
  private elSidebar!: HTMLElement;
  private elStatusOverlay!: HTMLElement;
  private elFilename!: HTMLElement;
  private elSolverBadge!: HTMLElement;
  private elStats!: HTMLElement;
  private elWarnings!: HTMLElement;
  private elGmshSection!: HTMLElement;
  private elQualitySection!: HTMLElement;
  private elQualitySectionTitle!: HTMLElement;
  private elQualityMetricsWrap!: HTMLElement;
  private elQualityHist!: SVGSVGElement;
  private elBtnIsolateBadQ!: HTMLButtonElement;
  private elAutoRemesh!: HTMLInputElement;
  private elGmshQualitySummary!: HTMLElement;
  private elGmshRecombine!: HTMLInputElement;
  private elGmshOrder!: HTMLSelectElement;
  private elGmshSizeFactor!: HTMLInputElement;
  private elGmshAlgo2d!: HTMLSelectElement;
  private elGmshAlgo3d!: HTMLSelectElement;
  private elGmshSmooth!: HTMLInputElement;
  private elGmshCurvature!: HTMLInputElement;
  private elGmshOptimize!: HTMLSelectElement;
  private elGmshBtnPickCad!: HTMLButtonElement;
  private elGmshCadInspector!: HTMLElement;
  private elGmshEntitiesList!: HTMLElement;
  private elBtnGmshQGamma!: HTMLButtonElement;
  private elBtnFreeEdges!: HTMLButtonElement;
  private elTopoStatus!: HTMLElement;
  private elShrinkRange!: HTMLInputElement;
  private elShrinkLabel!: HTMLElement;
  private elWarpHarmonic!: HTMLInputElement;
  private elWarpPlayBtn!: HTMLButtonElement;
  private elBcLoadBar!: HTMLElement;
  private elBcLoadBadge!: HTMLElement;
  private elChkBcSymbols!: HTMLInputElement;
  private elGmshExportFmt!: HTMLSelectElement;
  private elChkCadCurves!: HTMLInputElement;
  private elChkCadPoints!: HTMLInputElement;
  private elGroupsSection!: HTMLElement;
  private elGroupChips!: HTMLElement;
  private elGroupIntegralBar!: HTMLElement;
  private elGroupsSummary!: HTMLElement;
  private elBtnGroupsClear!: HTMLButtonElement;
  private elGroupNodeOptRow!: HTMLElement;
  private elChkGroupIsolateNodes!: HTMLInputElement;
  private elGroupFilter!: HTMLInputElement;
  private elChkSubdivideQuad!: HTMLInputElement;
  private elChkAsmeScl!: HTMLInputElement;
  private elAsmeSclBar!: HTMLElement;
  private elBtnRecordWebm!: HTMLButtonElement;
  private elBtnTimeRecord!: HTMLButtonElement;
  private elFieldSelect!: HTMLSelectElement;
  private elCompSelect!: HTMLSelectElement;
  private elCmapSelect!: HTMLSelectElement;
  private elCmapBands!: HTMLSelectElement;
  private elCmapScale!: HTMLSelectElement;
  private elColorUnit!: HTMLInputElement;
  private elYieldClamp!: HTMLInputElement;
  private elYieldLimit!: HTMLInputElement;
  private elMousePreset!: HTMLSelectElement;
  private elGlobalRange!: HTMLInputElement;
  private elTimeBounce!: HTMLInputElement;
  private elSidebarResizer!: HTMLElement;
  private elRoot!: HTMLElement;
  private elBtnExitFocus!: HTMLButtonElement;
  private elTabBtnGmsh!: HTMLButtonElement;
  private elAutoRange!: HTMLInputElement;
  private elRangeMin!: HTMLInputElement;
  private elRangeMax!: HTMLInputElement;
  private elDeformField!: HTMLSelectElement;
  private elDeformEnabled!: HTMLInputElement;
  private elChkUndeformedGhost!: HTMLInputElement;
  private elDeformScale!: HTMLInputElement;
  private elSliceSubControls!: HTMLElement;
  private elSliceCustomNormalRow!: HTMLElement;
  private elThreshEnabled!: HTMLInputElement;
  private elThreshMin!: HTMLInputElement;
  private elThreshMax!: HTMLInputElement;
  private elSliceMode!: HTMLSelectElement;
  private elSliceAxis!: HTMLSelectElement;
  private elSliceNx!: HTMLInputElement;
  private elSliceNy!: HTMLInputElement;
  private elSliceNz!: HTMLInputElement;
  private elSlicePreview!: HTMLInputElement;
  private elSlicePercent!: HTMLInputElement;
  private elSliceFlip!: HTMLInputElement;
  private elAccWarp!: HTMLDetailsElement;
  private elAccThresh!: HTMLDetailsElement;
  private elAccSlice!: HTMLDetailsElement;
  private elAccGlyph!: HTMLDetailsElement;
  private elGlyphEnabled!: HTMLInputElement;
  private elGlyphField!: HTMLSelectElement;
  private elGlyphStride!: HTMLInputElement;
  private elGlyphScale!: HTMLInputElement;
  private elCalcName!: HTMLInputElement;
  private elCalcExpr!: HTMLInputElement;
  private elCalcError!: HTMLElement;
  private elPlotAxis!: HTMLSelectElement;
  private elChartDrawer!: HTMLElement;
  private elChartSvg!: SVGSVGElement;
  private elChartTitle!: HTMLElement;
  private elColorbar!: HTMLElement;
  private elColorbarTitle!: HTMLElement;
  private elColorbarSub!: HTMLElement;
  private elColorbarCanvas!: HTMLCanvasElement;
  private elTickMax!: HTMLElement;
  private elTickMid!: HTMLElement;
  private elTickMin!: HTMLElement;
  private elProbeCard!: HTMLElement;
  private elMeasureCard!: HTMLElement;
  private elPinMax!: HTMLElement;
  private elPinMin!: HTMLElement;
  private elTimebar!: HTMLElement;
  private elTimeSlider!: HTMLInputElement;
  private elTimeLabel!: HTMLElement;
  private elPlayBtn!: HTMLButtonElement;
  private elComparePane!: HTMLElement;
  private elCompareTitle!: HTMLElement;
  private elCompareViewport!: HTMLElement;
  private elChkCompareLink!: HTMLInputElement;
  private elChkCompareDiff!: HTMLInputElement;
  private elTableDrawer!: HTMLElement;
  private elTableTitle!: HTMLElement;
  private elExtremeTableBody!: HTMLElement;
  private elChkLod!: HTMLInputElement;
  private elChkElgaCloud!: HTMLInputElement;
  private elChkOutline!: HTMLInputElement;

  constructor(root: HTMLElement) {
    this.buildDom(root);
    this.initVtk();
    this.bindEvents();
    window.addEventListener('message', (ev) => this.handleMessage(ev.data as HostToWebviewMessage));
    vscode.postMessage({ type: 'ready' });
  }

  private buildDom(root: HTMLElement): void {
    root.innerHTML = buildWebviewShellHtml();

    this.elRoot = root.querySelector('#fw-root')!;
    this.elViewport = root.querySelector('#viewport')!;
    this.elSidebar = root.querySelector('#sidebar')!;
    this.elSidebarResizer = root.querySelector('#sidebar-resizer')!;
    this.elBtnExitFocus = root.querySelector('#btn-exit-focus')!;
    this.elTabBtnGmsh = root.querySelector('#tab-btn-gmsh')!;
    this.elStatusOverlay = root.querySelector('#status-overlay')!;
    this.elFilename = root.querySelector('#lbl-filename')!;
    this.elSolverBadge = root.querySelector('#lbl-solver')!;
    this.elStats = root.querySelector('#lbl-stats')!;
    this.elWarnings = root.querySelector('#warnings-box')!;
    this.elGmshSection = root.querySelector('#gmsh-section')!;
    this.elQualitySection = root.querySelector('#quality-section')!;
    this.elQualitySectionTitle = root.querySelector('#quality-section-title')!;
    this.elQualityMetricsWrap = root.querySelector('#quality-metrics-wrap')!;
    this.elQualityHist = root.querySelector('#quality-histogram')!;
    this.elBtnIsolateBadQ = root.querySelector('#btn-isolate-bad-q')!;
    this.elAutoRemesh = root.querySelector('#chk-gmsh-autoremesh')!;
    this.elGmshQualitySummary = root.querySelector('#gmsh-quality-summary')!;
    this.elGmshRecombine = root.querySelector('#chk-gmsh-recombine')!;
    this.elGmshOrder = root.querySelector('#sel-gmsh-order')!;
    this.elGmshSizeFactor = root.querySelector('#inp-gmsh-size')!;
    this.elGmshAlgo2d = root.querySelector('#sel-gmsh-algo2d')!;
    this.elGmshAlgo3d = root.querySelector('#sel-gmsh-algo3d')!;
    this.elGmshSmooth = root.querySelector('#inp-gmsh-smooth')!;
    this.elGmshCurvature = root.querySelector('#chk-gmsh-curvature')!;
    this.elGmshOptimize = root.querySelector('#sel-gmsh-optimize')!;
    this.elGmshBtnPickCad = root.querySelector('#btn-gmsh-pick-cad')!;
    this.elGmshCadInspector = root.querySelector('#gmsh-cad-inspector')!;
    this.elGmshEntitiesList = root.querySelector('#gmsh-entities-list')!;
    this.elBtnGmshQGamma = root.querySelector('#btn-gmsh-q-gamma')!;
    this.elBtnFreeEdges = root.querySelector('#btn-free-edges')!;
    this.elTopoStatus = root.querySelector('#lbl-topo-status')!;
    this.elShrinkRange = root.querySelector('#rng-shrink')!;
    this.elShrinkLabel = root.querySelector('#lbl-shrink')!;
    this.elWarpHarmonic = root.querySelector('#chk-warp-harmonic')!;
    this.elWarpPlayBtn = root.querySelector('#btn-warp-play')!;
    this.elBcLoadBar = root.querySelector('#bc-load-bar')!;
    this.elBcLoadBadge = root.querySelector('#bc-load-badge')!;
    this.elChkBcSymbols = root.querySelector('#chk-bc-symbols')!;
    this.elGmshExportFmt = root.querySelector('#sel-gmsh-export')!;
    this.elChkCadCurves = root.querySelector('#chk-cad-curves')!;
    this.elChkCadPoints = root.querySelector('#chk-cad-points')!;
    this.elGroupsSection = root.querySelector('#groups-section')!;
    this.elGroupChips = root.querySelector('#group-chips')!;
    this.elGroupIntegralBar = root.querySelector('#group-integral-bar')!;
    this.elGroupsSummary = root.querySelector('#lbl-groups-summary')!;
    this.elBtnGroupsClear = root.querySelector('#btn-groups-clear')!;
    this.elGroupNodeOptRow = root.querySelector('#group-node-opt-row')!;
    this.elChkGroupIsolateNodes = root.querySelector('#chk-group-isolate-nodes')!;
    this.elGroupFilter = root.querySelector('#inp-group-filter')!;
    this.elChkSubdivideQuad = root.querySelector('#chk-subdivide-quad')!;
    this.elChkAsmeScl = root.querySelector('#chk-asme-scl')!;
    this.elAsmeSclBar = root.querySelector('#asme-scl-bar')!;
    this.elBtnRecordWebm = root.querySelector('#btn-record-webm')!;
    this.elBtnTimeRecord = root.querySelector('#btn-time-record')!;
    this.elFieldSelect = root.querySelector('#sel-field')!;
    this.elCompSelect = root.querySelector('#sel-comp')!;
    this.elCmapSelect = root.querySelector('#sel-cmap')!;
    this.elCmapBands = root.querySelector('#sel-cmap-bands')!;
    this.elCmapScale = root.querySelector('#sel-cmap-scale')!;
    this.elColorUnit = root.querySelector('#inp-color-unit')!;
    this.elYieldClamp = root.querySelector('#chk-yield-clamp')!;
    this.elYieldLimit = root.querySelector('#inp-yield-limit')!;
    this.elMousePreset = root.querySelector('#sel-mouse-preset')!;
    this.elAutoRange = root.querySelector('#chk-autorange')!;
    this.elRangeMin = root.querySelector('#inp-min')!;
    this.elRangeMax = root.querySelector('#inp-max')!;
    this.elDeformField = root.querySelector('#sel-deform-field')!;
    this.elDeformEnabled = root.querySelector('#chk-deform')!;
    this.elChkUndeformedGhost = root.querySelector('#chk-undeformed-ghost')!;
    this.elDeformScale = root.querySelector('#inp-deform-scale')!;
    this.elSliceSubControls = root.querySelector('#slice-sub-controls')!;
    this.elSliceCustomNormalRow = root.querySelector('#slice-custom-normal-row')!;
    this.elThreshEnabled = root.querySelector('#chk-thresh')!;
    this.elThreshMin = root.querySelector('#inp-thresh-min')!;
    this.elThreshMax = root.querySelector('#inp-thresh-max')!;
    this.elSliceMode = root.querySelector('#sel-slice-mode')!;
    this.elSliceAxis = root.querySelector('#sel-slice-axis')!;
    this.elSliceNx = root.querySelector('#inp-slice-nx')!;
    this.elSliceNy = root.querySelector('#inp-slice-ny')!;
    this.elSliceNz = root.querySelector('#inp-slice-nz')!;
    this.elSlicePreview = root.querySelector('#chk-slice-preview')!;
    this.elSlicePercent = root.querySelector('#rng-slice-pos')!;
    this.elSliceFlip = root.querySelector('#chk-slice-flip')!;
    this.elAccWarp = root.querySelector('#acc-warp')!;
    this.elAccThresh = root.querySelector('#acc-thresh')!;
    this.elAccSlice = root.querySelector('#acc-slice')!;
    this.elAccGlyph = root.querySelector('#acc-glyph')!;
    this.elGlyphEnabled = root.querySelector('#chk-glyph')!;
    this.elGlyphField = root.querySelector('#sel-glyph-field')!;
    this.elGlyphStride = root.querySelector('#inp-glyph-stride')!;
    this.elGlyphScale = root.querySelector('#inp-glyph-scale')!;
    this.elCalcName = root.querySelector('#inp-calc-name')!;
    this.elCalcExpr = root.querySelector('#inp-calc-expr')!;
    this.elCalcError = root.querySelector('#calc-error')!;
    this.elPlotAxis = root.querySelector('#sel-plot-axis')!;
    this.elChartDrawer = root.querySelector('#chart-drawer')!;
    this.elChartSvg = root.querySelector('#chart-svg')!;
    this.elChartTitle = root.querySelector('#chart-title')!;
    this.elColorbar = root.querySelector('#colorbar')!;
    this.elColorbarTitle = root.querySelector('#cb-title')!;
    this.elColorbarSub = root.querySelector('#cb-sub')!;
    this.elColorbarCanvas = root.querySelector('#cb-canvas')!;
    this.elTickMax = root.querySelector('#cb-max')!;
    this.elTickMid = root.querySelector('#cb-mid')!;
    this.elTickMin = root.querySelector('#cb-min')!;
    this.elProbeCard = root.querySelector('#probe-card')!;
    this.elMeasureCard = root.querySelector('#measure-card')!;
    this.elPinMax = root.querySelector('#pin-max')!;
    this.elPinMin = root.querySelector('#pin-min')!;
    this.elTimebar = root.querySelector('#timebar')!;
    this.elTimeSlider = root.querySelector('#rng-step')!;
    this.elTimeLabel = root.querySelector('#lbl-time')!;
    this.elPlayBtn = root.querySelector('#btn-play')!;
    this.elGlobalRange = root.querySelector('#chk-global-range')!;
    this.elTimeBounce = root.querySelector('#chk-time-bounce')!;
    this.elComparePane = root.querySelector('#compare-pane')!;
    this.elCompareTitle = root.querySelector('#lbl-compare-title')!;
    this.elCompareViewport = root.querySelector('#compare-viewport')!;
    this.elChkCompareLink = root.querySelector('#chk-compare-link')!;
    this.elChkCompareDiff = root.querySelector('#chk-compare-diff')!;
    this.elTableDrawer = root.querySelector('#table-drawer')!;
    this.elTableTitle = root.querySelector('#table-title')!;
    this.elExtremeTableBody = root.querySelector('#extreme-table-body')!;
    this.elChkLod = root.querySelector('#chk-lod')!;
    this.elChkElgaCloud = root.querySelector('#chk-elga-cloud')!;
    this.elChkOutline = root.querySelector('#chk-outline')!;

    for (const name of COLORMAP_CHOICES) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      this.elCmapSelect.appendChild(opt);
    }
    this.elCmapSelect.value = this.colormapName;
  }

  private initVtk(): void {
    try {
      const probe = document.createElement('canvas');
      const hasWebGl = Boolean(
        probe.getContext('webgl2') || probe.getContext('webgl') || probe.getContext('experimental-webgl')
      );
      if (!hasWebGl) {
        throw new Error('WebGL context unavailable on host/VDI GPU driver');
      }
      const grw = vtkGenericRenderWindow.newInstance({ background: [0.06, 0.09, 0.16] });
      grw.setContainer(this.elViewport);
      grw.resize();
      this.grw = grw;
    } catch (err) {
      this.webglFailed = true;
      this.grw = undefined;
      const details = err instanceof Error ? err.message : String(err);
      this.showError('WebGL context unavailable on host/VDI GPU driver', details);
      return;
    }

    const renderer = this.grw.getRenderer();

    this.mapper.setInputData(this.polyData);
    this.mapper.setLookupTable(this.lut);
    this.mapper.setUseLookupTableScalarRange(true);
    this.mapper.setColorModeToMapScalars();
    this.mapper.setInterpolateScalarsBeforeMapping(true);

    this.actor.setMapper(this.mapper);
    const prop = this.actor.getProperty();
    prop.setEdgeVisibility(true);
    prop.setEdgeColor(0.12, 0.16, 0.24);
    prop.setLineWidth(1.5);
    prop.setPointSize(5);
    prop.setAmbient(0.24);
    prop.setDiffuse(0.76);
    prop.setSpecular(0.08);
    prop.setSpecularPower(20);
    renderer.addActor(this.actor);

    // Highlighted selected Physical Node Groups actor (bright gold points)
    this.groupNodesMapper.setInputData(this.groupNodesPolyData);
    this.groupNodesMapper.setScalarVisibility(false);
    this.groupNodesActor.setMapper(this.groupNodesMapper);
    this.groupNodesActor.getProperty().setColor(1.0, 0.78, 0.14);
    this.groupNodesActor.getProperty().setRepresentation(Representation.POINTS);
    this.groupNodesActor.getProperty().setPointSize(7);
    this.groupNodesActor.setVisibility(false);
    renderer.addActor(this.groupNodesActor);

    // Highlighted selected 1D Line / Crack-Front Groups actor (bright neon cyan lines)
    this.groupLinesMapper.setInputData(this.groupLinesPolyData);
    this.groupLinesMapper.setScalarVisibility(false);
    this.groupLinesActor.setMapper(this.groupLinesMapper);
    this.groupLinesActor.getProperty().setColor(0.15, 0.88, 0.98);
    this.groupLinesActor.getProperty().setLineWidth(4.5);
    this.groupLinesActor.setVisibility(false);
    renderer.addActor(this.groupLinesActor);

    this.pointPicker.setTolerance(0.05);

    // Outline filter actor (ParaView Bounding Box)
    this.outlineFilter.setInputData(this.polyData);
    this.outlineMapper.setInputConnection(this.outlineFilter.getOutputPort());
    this.outlineActor.setMapper(this.outlineMapper);
    this.outlineActor.getProperty().setColor(0.55, 0.8, 0.98);
    this.outlineActor.setVisibility(false);
    renderer.addActor(this.outlineActor);

    // Undeformed Ghost Wireframe overlay actor (compare deformed vs undeformed shape)
    this.ghostMapper.setInputData(this.ghostPolyData);
    this.ghostMapper.setScalarVisibility(false);
    this.ghostActor.setMapper(this.ghostMapper);
    this.ghostActor.getProperty().setRepresentation(Representation.WIREFRAME);
    this.ghostActor.getProperty().setColor(0.65, 0.74, 0.86);
    this.ghostActor.getProperty().setOpacity(0.28);
    this.ghostActor.getProperty().setLineWidth(1.0);
    this.ghostActor.setVisibility(false);
    renderer.addActor(this.ghostActor);

    // CAD Curve / 1D Wireframe overlay actor (Gmsh geometry curves)
    this.cadLinesMapper.setInputData(this.cadLinesPolyData);
    this.cadLinesActor.setMapper(this.cadLinesMapper);
    this.cadLinesActor.getProperty().setColor(0.22, 0.74, 0.97);
    this.cadLinesActor.getProperty().setLineWidth(2.4);
    this.cadLinesActor.setVisibility(false);
    renderer.addActor(this.cadLinesActor);

    // CAD Points overlay actor (Gmsh 0D vertices)
    this.cadPtsMapper.setInputData(this.cadPtsPolyData);
    this.cadPtsActor.setMapper(this.cadPtsMapper);
    this.cadPtsActor.getProperty().setColor(0.98, 0.65, 0.15);
    this.cadPtsActor.getProperty().setPointSize(7);
    this.cadPtsActor.getProperty().setRepresentation(Representation.POINTS);
    this.cadPtsActor.setVisibility(false);
    renderer.addActor(this.cadPtsActor);

    // Free boundary & non-manifold edges overlay actor
    this.freeEdgesMapper.setInputData(this.freeEdgesPolyData);
    this.freeEdgesActor.setMapper(this.freeEdgesMapper);
    this.freeEdgesActor.getProperty().setColor(0.96, 0.25, 0.68);
    this.freeEdgesActor.getProperty().setLineWidth(3.0);
    this.freeEdgesActor.setVisibility(false);
    renderer.addActor(this.freeEdgesActor);

    // Abaqus/ANSYS fixed BC points overlay (*BOUNDARY / D,)
    this.bcPtsMapper.setInputData(this.bcPtsPolyData);
    this.bcPtsActor.setMapper(this.bcPtsMapper);
    this.bcPtsActor.getProperty().setColor(0.97, 0.28, 0.28);
    this.bcPtsActor.getProperty().setPointSize(11);
    this.bcPtsActor.getProperty().setRepresentation(Representation.POINTS);
    this.bcPtsActor.setVisibility(false);
    renderer.addActor(this.bcPtsActor);

    // Abaqus/ANSYS concentrated load 3D arrow glyphs (*CLOAD / F,)
    this.loadGlyphMapper.setInputData(this.loadGlyphPolyData, 0);
    this.loadGlyphMapper.setSourceConnection(this.loadArrowSource.getOutputPort());
    this.loadGlyphMapper.setOrient(true);
    this.loadGlyphMapper.setOrientationArray('vectors');
    this.loadGlyphMapper.setOrientationModeToDirection();
    this.loadGlyphMapper.setScaling(true);
    this.loadGlyphMapper.setScaleArray('vectors');
    this.loadGlyphMapper.setScaleModeToScaleByMagnitude();
    this.loadGlyphMapper.setScalarVisibility(false);
    this.loadGlyphActor.setMapper(this.loadGlyphMapper);
    this.loadGlyphActor.getProperty().setColor(0.2, 0.85, 0.48);
    this.loadGlyphActor.setVisibility(false);
    renderer.addActor(this.loadGlyphActor);

    // Code_Aster ELGA unsmoothed Gauss point cloud actor
    this.elgaCloudMapper.setInputData(this.elgaCloudPolyData);
    this.elgaCloudMapper.setLookupTable(this.lut);
    this.elgaCloudMapper.setUseLookupTableScalarRange(true);
    this.elgaCloudMapper.setColorMode(ColorMode.MAP_SCALARS);
    this.elgaCloudMapper.setScalarMode(ScalarMode.USE_POINT_DATA);
    this.elgaCloudActor.setMapper(this.elgaCloudMapper);
    this.elgaCloudActor.getProperty().setRepresentation(Representation.POINTS);
    this.elgaCloudActor.getProperty().setPointSize(9);
    this.elgaCloudActor.setVisibility(false);
    renderer.addActor(this.elgaCloudActor);

    // Glyph3DMapper + ArrowSource actor (ParaView Vector Arrows)
    this.glyphMapper.setInputData(this.glyphPolyData, 0);
    this.glyphMapper.setSourceConnection(this.arrowSource.getOutputPort());
    this.glyphMapper.setOrient(true);
    this.glyphMapper.setOrientationArray('vectors');
    this.glyphMapper.setOrientationModeToDirection();
    this.glyphMapper.setScaling(true);
    this.glyphMapper.setScaleArray('vectors');
    this.glyphMapper.setScaleModeToScaleByMagnitude();
    this.glyphMapper.setLookupTable(this.lut);
    this.glyphMapper.setUseLookupTableScalarRange(true);
    this.glyphMapper.setScalarMode(ScalarMode.USE_POINT_DATA);
    this.glyphActor.setMapper(this.glyphMapper);
    this.glyphActor.setVisibility(false);
    renderer.addActor(this.glyphActor);

    // Interactive Slice / Clip preview quad gizmo (sleek 1x1 perimeter frame instead of 10x10 checkerboard grid)
    this.slicePlaneSource.set({ xResolution: 1, yResolution: 1 });
    this.slicePreviewMapper.setInputConnection(this.slicePlaneSource.getOutputPort());
    this.slicePreviewActor.setMapper(this.slicePreviewMapper);
    this.slicePreviewActor.getProperty().setColor(0.22, 0.74, 0.97);
    this.slicePreviewActor.getProperty().setOpacity(0.06);
    this.slicePreviewActor.getProperty().setEdgeVisibility(true);
    this.slicePreviewActor.getProperty().setEdgeColor(0.22, 0.74, 0.97);
    this.slicePreviewActor.getProperty().setLineWidth(1.5);
    this.slicePreviewActor.setUseBounds(false);
    this.slicePreviewActor.setVisibility(false);
    renderer.addActor(this.slicePreviewActor);

    // 2-point Distance measurement line + glowing 3D Node A / Node B markers
    this.measureMapper.setInputConnection(this.measureLineSource.getOutputPort());
    this.measureActor.setMapper(this.measureMapper);
    this.measureActor.getProperty().setColor(0.98, 0.8, 0.14);
    this.measureActor.getProperty().setAmbient(1.0);
    this.measureActor.getProperty().setDiffuse(0.0);
    this.measureActor.getProperty().setLineWidth(3.5);
    this.measureActor.setUseBounds(false);
    this.measureActor.setVisibility(false);
    renderer.addActor(this.measureActor);

    const setupGlowSphere = (
      src: ReturnType<typeof vtkSphereSource.newInstance>,
      map: ReturnType<typeof vtkMapper.newInstance>,
      act: ReturnType<typeof vtkActor.newInstance>,
      rgb: [number, number, number]
    ) => {
      map.setInputConnection(src.getOutputPort());
      act.setMapper(map);
      act.getProperty().setColor(rgb[0], rgb[1], rgb[2]);
      act.getProperty().setAmbient(1.0);
      act.getProperty().setDiffuse(0.0);
      act.getProperty().setSpecular(0.0);
      act.setUseBounds(false);
      act.setVisibility(false);
      renderer.addActor(act);
    };
    setupGlowSphere(this.measureNodeASource, this.measureNodeAMapper, this.measureNodeAActor, [1.0, 0.84, 0.04]);
    setupGlowSphere(this.measureNodeBSource, this.measureNodeBMapper, this.measureNodeBActor, [0.18, 0.88, 1.0]);
    setupGlowSphere(this.probeNodeSource, this.probeNodeMapper, this.probeNodeActor, [0.0, 0.96, 0.63]);

    // Highlighted Element (Salome Elem Info) glowing 3D face + bright outline
    this.probeElemMapper.setInputData(this.probeElemPolyData);
    this.probeElemMapper.setResolveCoincidentTopologyToPolygonOffset();
    this.probeElemMapper.setRelativeCoincidentTopologyPolygonOffsetParameters(-4, -4);
    this.probeElemActor.setMapper(this.probeElemMapper);
    this.probeElemActor.getProperty().setColor(1.0, 0.24, 0.44);
    this.probeElemActor.getProperty().setOpacity(0.55);
    this.probeElemActor.getProperty().setAmbient(1.0);
    this.probeElemActor.getProperty().setDiffuse(0.0);
    this.probeElemActor.getProperty().setEdgeVisibility(true);
    this.probeElemActor.getProperty().setEdgeColor(1.0, 0.93, 0.25);
    this.probeElemActor.getProperty().setLineWidth(4);
    this.probeElemActor.setUseBounds(false);
    this.probeElemActor.setVisibility(false);
    renderer.addActor(this.probeElemActor);

    // Picked A->B PlotOverLine indicator
    this.pickLineMapper.setInputConnection(this.pickLineSource.getOutputPort());
    this.pickLineActor.setMapper(this.pickLineMapper);
    this.pickLineActor.getProperty().setColor(0.22, 0.74, 0.97);
    this.pickLineActor.getProperty().setLineWidth(3);
    this.pickLineActor.setUseBounds(false);
    this.pickLineActor.setVisibility(false);
    renderer.addActor(this.pickLineActor);

    const axes = vtkAxesActor.newInstance();
    this.orientationWidget = vtkOrientationMarkerWidget.newInstance({
      actor: axes,
      interactor: this.grw.getInteractor(),
      parentRenderer: renderer,
      viewportCorner: vtkOrientationMarkerWidget.Corners.BOTTOM_LEFT,
      viewportSize: 0.16,
      minPixelSize: 64,
      maxPixelSize: 130,
    });
    this.orientationWidget.setEnabled(true);

    this.applyMousePreset(this.mousePreset);
    renderer.getActiveCamera().onModified(() => {
      this.updateMinMaxPinsScreenPos();
      this.renderIdNumberingOverlay();
      this.syncCompareCameraFromPrimary();
    });
    const interactor = this.grw.getInteractor();
    interactor.onStartInteraction(() => this.applyOrbitLod(true));
    interactor.onEndInteraction(() => this.applyOrbitLod(false));

    const ro = new ResizeObserver(() => {
      this.resizeViewport();
      this.compareGrw?.resize();
      this.updateMinMaxPinsScreenPos();
      this.renderIdNumberingOverlay();
    });
    ro.observe(this.elViewport);
  }

  private applyMousePreset(preset: MousePreset): void {
    this.mousePreset = preset;
    if (this.webglFailed || !this.grw) return;
    const style = vtkInteractorStyleManipulator.newInstance();
    if (preset === 'gmsh') {
      style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 3 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 1, shift: true }));
      style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 2 }));
      style.addMouseManipulator(
        vtkMouseCameraTrackballZoomToMouseManipulator.newInstance({ dragEnabled: false, scrollEnabled: true })
      );
    } else if (preset === 'abaqus') {
      style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 2 }));
      style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 3 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2, shift: true }));
      style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 2, control: true }));
      style.addMouseManipulator(
        vtkMouseCameraTrackballZoomToMouseManipulator.newInstance({ dragEnabled: false, scrollEnabled: true })
      );
    } else if (preset === 'macTrackpad') {
      style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 1, shift: true }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 3 }));
      style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 1, alt: true }));
      style.addMouseManipulator(
        vtkMouseCameraTrackballZoomToMouseManipulator.newInstance({ dragEnabled: false, scrollEnabled: true })
      );
    } else {
      // ParaView / VTK default
      style.addMouseManipulator(vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2 }));
      style.addMouseManipulator(vtkMouseCameraTrackballPanManipulator.newInstance({ button: 1, shift: true }));
      style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 3 }));
      style.addMouseManipulator(vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 1, control: true }));
      style.addMouseManipulator(
        vtkMouseCameraTrackballZoomToMouseManipulator.newInstance({ dragEnabled: false, scrollEnabled: true })
      );
    }
    style.addGestureManipulator(vtkGestureCameraManipulator.newInstance());
    this.grw.getInteractor().setInteractorStyle(style);
  }

  private applySidebarTab(tab: typeof this.sidebarTab): void {
    this.sidebarTab = tab;
    this.elSidebar.querySelectorAll('.fw-tab-btn').forEach((b) => {
      const btn = b as HTMLElement;
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    this.elSidebar.querySelectorAll<HTMLElement>('[data-cat]').forEach((el) => {
      const cat = el.dataset.cat;
      if (tab === 'all') {
        el.dataset.tabHidden = 'false';
        if (el.id !== 'gmsh-section' && el.id !== 'quality-section' && el.id !== 'groups-section') {
          el.style.display = '';
        }
      } else {
        const match = cat === tab;
        el.dataset.tabHidden = match ? 'false' : 'true';
        if (!match) {
          el.style.display = 'none';
        } else if (el.id !== 'gmsh-section' && el.id !== 'quality-section' && el.id !== 'groups-section') {
          el.style.display = '';
        }
      }
      if (tab === 'filters' && cat === 'filters' && el instanceof HTMLDetailsElement) {
        el.open = true;
      }
    });
    // Re-sync visibility of dataset-gated sections (#gmsh-section, #quality-section, #groups-section)
    this.refreshConditionalSectionsVisibility();
  }

  private refreshConditionalSectionsVisibility(): void {
    if (!this.payload) return;
    const h = this.payload.header;
    const isGmsh = isGmshDatasetHeader(h);
    const qStats = (h.metadata as { qualityStats?: Record<string, number> } | undefined)?.qualityStats;
    const hasSurfaceCells = (h.timesteps[0]?.numSurfaceCells ?? 0) > 0;
    const metaBc = h.metadata as { bcMarkers?: unknown[]; loadMarkers?: unknown[] } | undefined;
    const hasBcOrLoads = Boolean((metaBc?.bcMarkers?.length ?? 0) + (metaBc?.loadMarkers?.length ?? 0) > 0);
    const hasGroups = Boolean((h.groups && h.groups.length > 0) || hasBcOrLoads);

    this.elTabBtnGmsh.style.display = isGmsh ? '' : 'none';
    this.elGmshSection.style.display =
      isGmsh && (this.sidebarTab === 'all' || this.sidebarTab === 'gmsh') ? '' : 'none';
    this.elQualitySection.style.display =
      (qStats || hasSurfaceCells) && (this.sidebarTab === 'all' || this.sidebarTab === 'model') ? '' : 'none';
    this.elGroupsSection.style.display =
      hasGroups && (this.sidebarTab === 'all' || this.sidebarTab === 'model') ? '' : 'none';
  }

  private toggleFocusHud(force?: boolean): void {
    this.focusHud = force !== undefined ? force : !this.focusHud;
    this.elRoot.classList.toggle('focus-hud', this.focusHud);
    this.elBtnExitFocus.classList.toggle('hidden', !this.focusHud);
    document.getElementById('btn-focus-hud')?.classList.toggle('active', this.focusHud);
    setTimeout(() => this.resizeViewport(), 15);
  }

  private bindEvents(): void {
    document.getElementById('btn-toggle-sidebar')?.addEventListener('click', () => {
      this.elSidebar.classList.toggle('collapsed');
      this.elSidebarResizer.classList.toggle('hidden', this.elSidebar.classList.contains('collapsed'));
      setTimeout(() => this.resizeViewport(), 10);
    });
    document.getElementById('btn-focus-hud')?.addEventListener('click', () => this.toggleFocusHud());
    this.elBtnExitFocus.addEventListener('click', () => this.toggleFocusHud(false));
    document.getElementById('btn-reset-cam')?.addEventListener('click', () => this.resetCamera());
    document.getElementById('btn-reload')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'requestReload' });
    });

    // Sidebar tabs & draggable resizer
    this.elSidebar.querySelectorAll('.fw-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = (btn as HTMLElement).dataset.tab as typeof this.sidebarTab;
        if (t) this.applySidebarTab(t);
      });
    });
    this.elSidebarResizer.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.elSidebarResizer.classList.add('dragging');
      const onMove = (m: PointerEvent) => {
        const nextW = Math.max(220, Math.min(window.innerWidth * 0.52, m.clientX));
        this.elSidebar.style.width = `${nextW}px`;
        this.resizeViewport();
      };
      const onUp = () => {
        this.elSidebarResizer.classList.remove('dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // Global CAD shortcuts
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const k = ev.key.toLowerCase();
      if (k === 'f' || k === 'r') {
        ev.preventDefault();
        this.resetCamera();
      } else if (k === 'w') {
        ev.preventDefault();
        const order: Array<typeof this.representationMode> = ['surfaceEdges', 'surface', 'wireframe', 'points'];
        const next = order[(order.indexOf(this.representationMode) + 1) % order.length];
        this.representationMode = next;
        const sel = document.getElementById('sel-repr') as HTMLSelectElement | null;
        if (sel) sel.value = next;
        this.applyRepresentation();
      } else if (k === 'p') {
        ev.preventDefault();
        document.getElementById('btn-probe')?.click();
      } else if (k === 'e') {
        ev.preventDefault();
        document.getElementById('btn-elem-info')?.click();
      } else if (k === 'm') {
        ev.preventDefault();
        document.getElementById('btn-measure')?.click();
      } else if (k === 'o') {
        ev.preventDefault();
        document.getElementById('btn-proj-mode')?.click();
      } else if (k === 'h') {
        ev.preventDefault();
        this.toggleFocusHud();
      } else if (ev.code === 'Space' && this.payload && this.payload.header.timesteps.length > 1) {
        ev.preventDefault();
        this.togglePlay();
      } else if (k === '1') {
        this.setCameraPreset('x');
      } else if (k === '2') {
        this.setCameraPreset('-x');
      } else if (k === '3') {
        this.setCameraPreset('y');
      } else if (k === '4') {
        this.setCameraPreset('-y');
      } else if (k === '5') {
        this.setCameraPreset('z');
      } else if (k === '6') {
        this.setCameraPreset('iso');
      } else if (k === '7') {
        this.setCameraPreset('-z');
      } else if (ev.key === 'Escape') {
        if (this.probeEnabled) document.getElementById('btn-probe')?.click();
        if (this.elemInfoEnabled) document.getElementById('btn-elem-info')?.click();
        if (this.measureEnabled) document.getElementById('btn-measure')?.click();
      }
    });

    const btnShot = document.getElementById('btn-screenshot')!;
    const shotMenu = document.getElementById('screenshot-menu')!;
    btnShot.addEventListener('click', (e) => {
      e.stopPropagation();
      shotMenu.classList.toggle('hidden');
    });
    window.addEventListener('click', () => shotMenu.classList.add('hidden'));
    document.getElementById('btn-shot-1x')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      void this.exportScreenshotPng('1x');
    });
    document.getElementById('btn-shot-report')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      void this.exportScreenshotPng('report');
    });
    document.getElementById('btn-shot-4x')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      void this.exportScreenshotPng('report4x');
    });
    document.getElementById('btn-shot-alpha')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      void this.exportScreenshotPng('transparent');
    });
    document.getElementById('btn-export-report-csv')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      this.exportTechnicalReportCsv();
    });
    window.addEventListener('pagehide', () => this.abortWebmRecording());
    this.elBtnRecordWebm.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      this.toggleWebmRecording();
    });
    this.elBtnTimeRecord.addEventListener('click', () => {
      this.toggleWebmRecording();
    });
    this.elChkSubdivideQuad.addEventListener('change', () => {
      this.subdivideQuadraticEnabled = this.elChkSubdivideQuad.checked;
      vscode.postMessage({ type: 'setSubdivideQuadratic', enabled: this.subdivideQuadraticEnabled });
    });
    this.elChkAsmeScl.addEventListener('change', () => {
      this.asmeSclEnabled = this.elChkAsmeScl.checked;
      this.updatePlotOverLine();
    });

    document.getElementById('btn-save-view')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'saveViewBookmark', json: serializeViewBookmark(this.collectViewBookmark()) });
    });
    document.getElementById('btn-load-view')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'loadViewBookmark' });
    });

    const syncPickCursor = () => {
      const picking =
        this.probeEnabled ||
        this.elemInfoEnabled ||
        this.measureEnabled ||
        this.pickCadEnabled ||
        (this.plotLineEnabled && (this.plotAxis === 'picked' || this.plotAxis === 'overTime'));
      this.elViewport.classList.toggle('pick-cursor', picking);
    };

    const btnProbe = document.getElementById('btn-probe')!;
    const btnElemInfo = document.getElementById('btn-elem-info')!;
    const btnMeasure = document.getElementById('btn-measure')!;
    const btnMinMax = document.getElementById('btn-minmax')!;

    btnProbe.addEventListener('click', () => {
      this.probeEnabled = !this.probeEnabled;
      if (this.probeEnabled) {
        this.elemInfoEnabled = false;
        this.measureEnabled = false;
        this.pickCadEnabled = false;
        this.elGmshBtnPickCad.classList.remove('active');
        btnElemInfo.classList.remove('active');
        btnMeasure.classList.remove('active');
        this.probeElemActor.setVisibility(false);
        this.clearMeasureVisuals();
        this.showGotoInfoCard('node');
      } else {
        this.elProbeCard.classList.add('hidden');
        this.clearInfoHighlights();
      }
      btnProbe.classList.toggle('active', this.probeEnabled);
      this.renderViewport();
      syncPickCursor();
    });
    btnElemInfo.addEventListener('click', () => {
      this.elemInfoEnabled = !this.elemInfoEnabled;
      if (this.elemInfoEnabled) {
        this.probeEnabled = false;
        this.measureEnabled = false;
        this.pickCadEnabled = false;
        this.elGmshBtnPickCad.classList.remove('active');
        btnProbe.classList.remove('active');
        btnMeasure.classList.remove('active');
        this.probeNodeActor.setVisibility(false);
        this.clearMeasureVisuals();
        this.showGotoInfoCard('element');
      } else {
        this.elProbeCard.classList.add('hidden');
        this.clearInfoHighlights();
      }
      btnElemInfo.classList.toggle('active', this.elemInfoEnabled);
      this.renderViewport();
      syncPickCursor();
    });
    btnMeasure.addEventListener('click', () => {
      this.measureEnabled = !this.measureEnabled;
      btnMeasure.classList.toggle('active', this.measureEnabled);
      if (this.measureEnabled) {
        this.probeEnabled = false;
        this.elemInfoEnabled = false;
        this.pickCadEnabled = false;
        this.elGmshBtnPickCad.classList.remove('active');
        btnProbe.classList.remove('active');
        btnElemInfo.classList.remove('active');
        this.elProbeCard.classList.add('hidden');
        this.clearInfoHighlights();
        this.clearMeasureVisuals();
        this.elMeasureCard.classList.remove('hidden');
        this.elMeasureCard.textContent = 'Measure: Click Node A on mesh...';
      } else {
        this.clearMeasureVisuals();
      }
      this.renderViewport();
      syncPickCursor();
    });
    btnMinMax.addEventListener('click', () => {
      this.minMaxPinsEnabled = !this.minMaxPinsEnabled;
      btnMinMax.classList.toggle('active', this.minMaxPinsEnabled);
      if (
        this.minMaxPinsEnabled &&
        !this.minMaxWorldPts &&
        this.activeFieldName !== '__solid__' &&
        this.activeRenderScalars.length > 0
      ) {
        this.minMaxWorldPts = computeMinMaxLocations(
          this.activeRenderPoints,
          this.activeRenderPolys,
          this.activeRenderScalars,
          this.activeRenderAssoc
        );
      }
      this.updateMinMaxPinsScreenPos();
    });

    const btnPlot = document.getElementById('btn-plot-line')!;
    btnPlot.addEventListener('click', () => {
      this.plotLineEnabled = !this.plotLineEnabled;
      btnPlot.classList.toggle('active', this.plotLineEnabled);
      this.elChartDrawer.classList.toggle('hidden', !this.plotLineEnabled);
      this.pickLineActor.setVisibility(this.plotLineEnabled && this.plotAxis === 'picked' && this.pickedLinePts.length === 2);
      syncPickCursor();
      this.resizeViewport();
      if (this.plotLineEnabled) this.updatePlotOverLine();
      else this.renderViewport();
    });
    document.getElementById('btn-close-chart')?.addEventListener('click', () => {
      this.plotLineEnabled = false;
      btnPlot.classList.remove('active');
      this.elChartDrawer.classList.add('hidden');
      this.pickLineActor.setVisibility(false);
      syncPickCursor();
      this.resizeViewport();
      this.renderViewport();
    });
    this.elPlotAxis.addEventListener('change', () => {
      this.plotAxis = this.elPlotAxis.value as typeof this.plotAxis;
      syncPickCursor();
      if (this.plotAxis === 'picked' && this.pickedLinePts.length < 2) {
        this.lastAsmeScl = null;
        this.elAsmeSclBar.classList.add('hidden');
        this.elChartTitle.textContent = 'Plot Over Line (Click Point A then Point B on 3D mesh)';
        this.elChartSvg.innerHTML = '';
        this.pickLineActor.setVisibility(false);
        this.renderViewport();
      } else {
        this.pickLineActor.setVisibility(this.plotLineEnabled && this.plotAxis === 'picked' && this.pickedLinePts.length === 2);
        this.updatePlotOverLine();
      }
    });
    document.getElementById('btn-export-csv')?.addEventListener('click', () => {
      let rows: string[] = [];
      let fileName = `plot_over_${this.plotAxis}.csv`;
      if (this.plotAxis === 'overTime') {
        if (this.lastTimeSamples.length === 0) return;
        rows = [
          'time,x,y,z,value',
          ...this.lastTimeSamples.map((p) => `${p.timeValue},${p.xyz[0]},${p.xyz[1]},${p.xyz[2]},${p.value}`),
        ];
        fileName = 'plot_over_time.csv';
      } else {
        if (this.lastLineSamples.length === 0) return;
        rows = ['s,x,y,z,value', ...this.lastLineSamples.map((p) => `${p.s},${p.x},${p.y},${p.z},${p.value}`)];
        if (this.asmeSclEnabled && this.lastAsmeScl) {
          const s = this.lastAsmeScl;
          rows.push('');
          rows.push('ASME_SCL_Metric,Value');
          rows.push(`Thickness_t,${s.thickness}`);
          rows.push(`Membrane_Pm,${s.membrane}`);
          rows.push(`Bending_Pb,${s.bending}`);
          rows.push(`Linearized_Start_A,${s.linStart}`);
          rows.push(`Linearized_End_B,${s.linEnd}`);
          rows.push(`Peak_Start_A,${s.peakStart}`);
          rows.push(`Peak_End_B,${s.peakEnd}`);
          rows.push(`Max_Abs_Peak,${s.maxAbsPeak}`);
          rows.push(`Max_Pm_Plus_Pb,${s.pmPlusPbMax}`);
        }
      }
      this.exportCsvFile(fileName, rows.join('\n') + '\n');
    });

    const btnTable = document.getElementById('btn-table')!;
    btnTable.addEventListener('click', () => {
      this.tableVisible = !this.tableVisible;
      btnTable.classList.toggle('active', this.tableVisible);
      this.elTableDrawer.classList.toggle('hidden', !this.tableVisible);
      if (this.tableVisible) this.renderExtremeTable();
    });
    document.getElementById('btn-close-table')?.addEventListener('click', () => {
      this.tableVisible = false;
      btnTable.classList.remove('active');
      this.elTableDrawer.classList.add('hidden');
    });
    document.getElementById('btn-table-csv')?.addEventListener('click', () => {
      if (this.lastExtremeRows.length === 0) return;
      const csvText = extremeRowsToCsv(this.activeFieldName, this.lastExtremeRows);
      this.exportCsvFile(`extremes_${this.activeFieldName}.csv`, csvText);
    });

    document.getElementById('btn-compare')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'requestCompareFile' });
    });
    document.getElementById('btn-compare-close')?.addEventListener('click', () => {
      this.compareVisible = false;
      this.comparePayload = null;
      this.elComparePane.classList.add('hidden');
      document.getElementById('btn-compare')?.classList.remove('active');
      setTimeout(() => this.resizeViewport(), 15);
    });
    this.elChkCompareLink.addEventListener('change', () => {
      this.compareLinkCamera = this.elChkCompareLink.checked;
      this.syncCompareCameraFromPrimary();
    });
    this.elChkCompareDiff.addEventListener('change', () => {
      this.compareDiffEnabled = this.elChkCompareDiff.checked;
      this.renderCompareView();
    });

    this.elChkLod.addEventListener('change', () => {
      this.lodEnabled = this.elChkLod.checked;
      if (!this.lodEnabled) this.applyOrbitLod(false);
    });
    this.elChkElgaCloud.addEventListener('change', () => {
      this.elgaCloudEnabled = this.elChkElgaCloud.checked;
      this.updateElgaCloudPipeline();
      this.renderViewport();
    });
    this.elChkOutline.addEventListener('change', () => {
      this.outlineEnabled = this.elChkOutline.checked;
      this.outlineActor.setVisibility(this.outlineEnabled);
      this.renderViewport();
    });

    document.getElementById('sel-repr')?.addEventListener('change', (e) => {
      this.representationMode = (e.target as HTMLSelectElement).value as typeof this.representationMode;
      this.applyRepresentation();
      this.persistViewerPrefs();
    });

    document.getElementById('rng-opacity')?.addEventListener('input', (e) => {
      this.opacity = parseFloat((e.target as HTMLInputElement).value);
      this.actor.getProperty().setOpacity(this.opacity);
      this.renderViewport();
    });

    this.elShrinkRange.addEventListener('input', () => {
      this.shrinkFactor = parseFloat(this.elShrinkRange.value) || 1.0;
      this.elShrinkLabel.textContent = this.shrinkFactor.toFixed(2);
      document.getElementById('btn-smesh-shrink')?.classList.toggle('active', this.shrinkFactor < 0.99);
      this.applyActiveStep(false);
    });

    document.getElementById('sel-bg')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (val === 'slate' || val === 'navy' || val === 'light') {
        this.bgMode = val;
      } else {
        this.bgMode = 'slate';
      }
      this.applyBackgroundMode();
      this.renderViewport();
      this.persistViewerPrefs();
    });

    this.elMousePreset.addEventListener('change', () => {
      this.applyMousePreset(this.elMousePreset.value as MousePreset);
      this.persistViewerPrefs();
    });

    this.elCmapBands.addEventListener('change', () => {
      this.colorBands = parseInt(this.elCmapBands.value, 10) || 256;
      this.updateLutOnly();
      this.persistViewerPrefs();
    });
    this.elCmapScale.addEventListener('change', () => {
      this.colorScale = this.elCmapScale.value as ColorScaleMode;
      this.updateLutOnly();
    });
    this.elColorUnit.addEventListener('change', () => {
      this.colorUnit = this.elColorUnit.value.trim();
      this.updateLutOnly();
    });
    this.elYieldClamp.addEventListener('change', () => {
      this.yieldClampEnabled = this.elYieldClamp.checked;
      this.updateLutOnly();
    });
    this.elYieldLimit.addEventListener('change', () => {
      this.yieldLimit = parseFloat(this.elYieldLimit.value) || 250;
      if (this.yieldClampEnabled) this.updateLutOnly();
    });
    this.elGlobalRange.addEventListener('change', () => {
      this.globalRangeLocked = this.elGlobalRange.checked;
      this.updateLutOnly();
    });
    this.elTimeBounce.addEventListener('change', () => {
      this.playBounce = this.elTimeBounce.checked;
    });

    const viewcubeEl = document.getElementById('viewcube');
    const smeshStripEl = document.getElementById('smesh-strip');
    for (const evtName of ['pointerdown', 'mousedown']) {
      viewcubeEl?.addEventListener(evtName, (ev) => ev.stopPropagation());
      smeshStripEl?.addEventListener(evtName, (ev) => ev.stopPropagation());
      this.elBtnExitFocus.addEventListener(evtName, (ev) => ev.stopPropagation());
    }

    document.querySelectorAll('.smesh-repr-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const mode = (btn as HTMLElement).dataset.repr as typeof this.representationMode;
        if (!mode) return;
        this.representationMode = mode;
        const sel = document.getElementById('sel-repr') as HTMLSelectElement | null;
        if (sel) sel.value = mode;
        this.applyRepresentation();
        this.persistViewerPrefs();
      });
    });

    const btnSmeshShrink = document.getElementById('btn-smesh-shrink');
    btnSmeshShrink?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.shrinkFactor = this.shrinkFactor < 0.99 ? 1.0 : 0.85;
      const rng = document.getElementById('rng-shrink') as HTMLInputElement | null;
      const lbl = document.getElementById('lbl-shrink');
      if (rng) rng.value = String(this.shrinkFactor);
      if (lbl) lbl.textContent = this.shrinkFactor.toFixed(2);
      btnSmeshShrink.classList.toggle('active', this.shrinkFactor < 0.99);
      this.applyActiveStep(false);
    });

    const btnNumNodes = document.getElementById('btn-num-nodes');
    btnNumNodes?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.showNodeIds = !this.showNodeIds;
      btnNumNodes.classList.toggle('active', this.showNodeIds);
      this.renderIdNumberingOverlay();
    });

    const btnNumElems = document.getElementById('btn-num-elems');
    btnNumElems?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.showElemIds = !this.showElemIds;
      btnNumElems.classList.toggle('active', this.showElemIds);
      this.renderIdNumberingOverlay();
    });

    document.querySelectorAll<HTMLElement>('.smesh-qual-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const metric = (btn.dataset.qmetric ?? 'off') as SmeshQualityMetricKey | 'off';
        this.activeQualityMetric = metric;
        document.querySelectorAll<HTMLElement>('.smesh-qual-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.qmetric === metric);
        });
        this.applyActiveStep(false);
      });
    });

    document.getElementById('acc-smesh-quality')?.addEventListener('toggle', (ev) => {
      if ((ev.currentTarget as HTMLDetailsElement).open) {
        this.updateSmeshQualityTable();
      }
    });

    document.querySelectorAll('.cam-preset').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const view = (btn as HTMLElement).dataset.view ?? 'iso';
        this.setCameraPreset(view);
      });
    });

    const btnProjMode = document.getElementById('btn-proj-mode')!;
    btnProjMode.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.toggleParallelProjection();
    });

    const btnAxes = document.getElementById('btn-axes')!;
    btnAxes.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.axesEnabled = !this.axesEnabled;
      btnAxes.classList.toggle('active', this.axesEnabled);
      this.orientationWidget?.setEnabled(this.axesEnabled);
      this.renderViewport();
    });

    this.elFieldSelect.addEventListener('change', () => {
      this.clearSmeshQualityColoring();
      this.activeFieldName = this.elFieldSelect.value;
      this.populateComponentSelector();
      this.autoRange = true;
      this.elAutoRange.checked = true;
      this.elRangeMin.disabled = true;
      this.elRangeMax.disabled = true;
      this.applyActiveStep(false);
    });

    this.elCompSelect.addEventListener('change', () => {
      this.clearSmeshQualityColoring();
      this.activeComponent = this.elCompSelect.value;
      this.applyActiveStep(false);
    });

    this.elCmapSelect.addEventListener('change', () => {
      this.colormapName = this.elCmapSelect.value;
      this.updateLutOnly();
      this.persistViewerPrefs();
    });

    this.elAutoRange.addEventListener('change', () => {
      this.autoRange = this.elAutoRange.checked;
      this.elRangeMin.disabled = this.autoRange;
      this.elRangeMax.disabled = this.autoRange;
      if (!this.autoRange) {
        this.customMin = parseFloat(this.elRangeMin.value) || 0;
        this.customMax = parseFloat(this.elRangeMax.value) || 1;
      }
      this.updateLutOnly();
    });

    document.getElementById('btn-reset-range')?.addEventListener('click', () => {
      this.autoRange = true;
      this.elAutoRange.checked = true;
      this.elRangeMin.disabled = true;
      this.elRangeMax.disabled = true;
      this.updateLutOnly();
    });

    document.getElementById('btn-range-p98')?.addEventListener('click', () => {
      if (this.activeRenderScalars.length === 0) return;
      const [lo, hi] = computePercentileRange(this.activeRenderScalars, 0.02, 0.98);
      this.autoRange = false;
      this.elAutoRange.checked = false;
      this.elRangeMin.disabled = false;
      this.elRangeMax.disabled = false;
      this.customMin = lo;
      this.customMax = hi;
      this.elRangeMin.value = formatNum(lo);
      this.elRangeMax.value = formatNum(hi);
      this.updateLutOnly();
    });

    document.getElementById('btn-range-sym')?.addEventListener('click', () => {
      if (this.activeRenderScalars.length === 0) return;
      const [lo, hi] = computeSymmetricRange(this.activeRenderScalars);
      this.autoRange = false;
      this.elAutoRange.checked = false;
      this.elRangeMin.disabled = false;
      this.elRangeMax.disabled = false;
      this.customMin = lo;
      this.customMax = hi;
      this.elRangeMin.value = formatNum(lo);
      this.elRangeMax.value = formatNum(hi);
      this.updateLutOnly();
    });

    const onCustomRangeChange = () => {
      if (!this.autoRange) {
        const lo = parseFloat(this.elRangeMin.value);
        const hi = parseFloat(this.elRangeMax.value);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
        this.customMin = lo;
        this.customMax = hi > lo ? hi : lo + Math.max(1e-6, Math.abs(lo) * 1e-4);
        this.updateLutOnly();
      }
    };
    this.elRangeMin.addEventListener('change', onCustomRangeChange);
    this.elRangeMax.addEventListener('change', onCustomRangeChange);

    const syncHarmonicUi = () => {
      this.elWarpPlayBtn.disabled = !(this.deformEnabled && this.warpHarmonicEnabled);
      if (!(this.deformEnabled && this.warpHarmonicEnabled) && this.harmonicTimer !== null) {
        clearInterval(this.harmonicTimer);
        this.harmonicTimer = null;
        this.elWarpPlayBtn.textContent = 'Animate Mode';
        this.elWarpPlayBtn.classList.remove('active');
      }
    };
    this.elDeformEnabled.addEventListener('change', () => {
      this.deformEnabled = this.elDeformEnabled.checked;
      if (this.deformEnabled) this.elAccWarp.open = true;
      syncHarmonicUi();
      this.applyActiveStep(false);
    });
    this.elChkUndeformedGhost.addEventListener('change', () => {
      this.undeformedGhostEnabled = this.elChkUndeformedGhost.checked;
      this.updateUndeformedGhostVisibility();
      this.renderViewport();
    });
    this.elDeformField.addEventListener('change', () => {
      this.deformFieldName = this.elDeformField.value;
      this.recomputeSmartDeformScale();
      if (this.deformEnabled) this.updateWarpPointsOnly();
    });
    this.elDeformScale.addEventListener('change', () => {
      this.deformScale = parseFloat(this.elDeformScale.value) || 1;
      if (this.deformEnabled) this.updateWarpPointsOnly();
    });
    document.querySelectorAll<HTMLButtonElement>('.fw-warp-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const spec = btn.dataset.scale ?? '1';
        if (spec === '0') {
          this.deformEnabled = false;
          this.elDeformEnabled.checked = false;
          syncHarmonicUi();
          this.applyActiveStep(false);
          return;
        }
        this.deformEnabled = true;
        this.elDeformEnabled.checked = true;
        this.elAccWarp.open = true;
        if (spec === 'auto') {
          this.recomputeSmartDeformScale();
        } else {
          this.deformScale = parseFloat(spec) || 1;
          this.elDeformScale.value = String(this.deformScale);
        }
        syncHarmonicUi();
        this.updateWarpPointsOnly();
      });
    });
    this.elWarpHarmonic.addEventListener('change', () => {
      this.warpHarmonicEnabled = this.elWarpHarmonic.checked;
      if (this.warpHarmonicEnabled) this.harmonicPhase = Math.PI / 2;
      syncHarmonicUi();
      if (this.deformEnabled) this.updateWarpPointsOnly();
    });
    this.elWarpPlayBtn.addEventListener('click', () => {
      if (this.harmonicTimer !== null) {
        clearInterval(this.harmonicTimer);
        this.harmonicTimer = null;
        this.elWarpPlayBtn.textContent = 'Animate Mode';
        this.elWarpPlayBtn.classList.remove('active');
        return;
      }
      if (!this.deformEnabled) {
        this.deformEnabled = true;
        this.elDeformEnabled.checked = true;
      }
      if (!this.warpHarmonicEnabled) {
        this.warpHarmonicEnabled = true;
        this.elWarpHarmonic.checked = true;
      }
      this.elWarpPlayBtn.disabled = false;
      this.elWarpPlayBtn.textContent = 'Stop Mode';
      this.elWarpPlayBtn.classList.add('active');
      this.harmonicTimer = window.setInterval(() => {
        this.harmonicPhase = (this.harmonicPhase + 0.2) % (2 * Math.PI);
        this.updateWarpPointsOnly();
      }, 45);
    });

    // Threshold events
    this.elThreshEnabled.addEventListener('change', () => {
      this.thresholdEnabled = this.elThreshEnabled.checked;
      if (this.thresholdEnabled) this.elAccThresh.open = true;
      if (this.thresholdEnabled && (!this.elThreshMin.value || !this.elThreshMax.value)) {
        const [mn, mx] = arrayMinMax(this.activeRenderScalars);
        this.threshMin = 0.5 * (mn + mx);
        this.threshMax = mx;
        this.elThreshMin.value = formatNum(this.threshMin);
        this.elThreshMax.value = formatNum(this.threshMax);
      }
      this.applyActiveStep(false);
    });
    document.getElementById('btn-thresh-fit')?.addEventListener('click', () => {
      const [mn, mx] = arrayMinMax(this.activeRenderScalars);
      this.threshMin = mn;
      this.threshMax = mx;
      this.elThreshMin.value = formatNum(mn);
      this.elThreshMax.value = formatNum(mx);
      if (this.thresholdEnabled) this.applyActiveStep(false);
    });
    const onThreshRange = () => {
      this.threshMin = parseFloat(this.elThreshMin.value);
      this.threshMax = parseFloat(this.elThreshMax.value);
      if (this.thresholdEnabled) this.applyActiveStep(false);
    };
    this.elThreshMin.addEventListener('change', onThreshRange);
    this.elThreshMax.addEventListener('change', onThreshRange);

    const syncSliceNormalInputs = () => {
      this.elSliceNx.value = String(Number(this.sliceNormal[0].toFixed(3)));
      this.elSliceNy.value = String(Number(this.sliceNormal[1].toFixed(3)));
      this.elSliceNz.value = String(Number(this.sliceNormal[2].toFixed(3)));
    };
    const triggerSliceRefresh = (prevMode: typeof this.sliceMode, isLiveInput = false) => {
      if (this.sliceMode !== 'off') this.elAccSlice.open = true;
      if (this.sliceMode === 'volumeSlice') {
        if (this.volumeSliceDebounceTimer !== null) {
          window.clearTimeout(this.volumeSliceDebounceTimer);
          this.volumeSliceDebounceTimer = null;
        }
        if (isLiveInput) {
          this.applySlicePipeline();
          this.volumeSliceDebounceTimer = window.setTimeout(() => {
            this.volumeSliceDebounceTimer = null;
            if (this.sliceMode === 'volumeSlice') {
              this.requestBackendVolumeSlice();
            }
          }, 180);
        } else {
          this.requestBackendVolumeSlice();
        }
      } else if (prevMode === 'volumeSlice') {
        if (this.volumeSliceDebounceTimer !== null) {
          window.clearTimeout(this.volumeSliceDebounceTimer);
          this.volumeSliceDebounceTimer = null;
        }
        this.slicePayload = null;
        this.applyActiveStep(false);
      } else {
        this.applySlicePipeline();
      }
    };
    const onSlicePresetChange = (isLiveInput = false) => {
      const prevMode = this.sliceMode;
      this.sliceMode = this.elSliceMode.value as typeof this.sliceMode;
      this.sliceAxis = this.elSliceAxis.value as typeof this.sliceAxis;
      this.elSliceSubControls.classList.toggle('hidden', this.sliceMode === 'off');
      this.elSliceCustomNormalRow.classList.toggle('hidden', this.sliceAxis !== 'custom');
      if (this.sliceAxis === 'x') this.sliceNormal = [1, 0, 0];
      else if (this.sliceAxis === 'y') this.sliceNormal = [0, 1, 0];
      else if (this.sliceAxis === 'z') this.sliceNormal = [0, 0, 1];
      else if (this.sliceAxis === 'diag') this.sliceNormal = normalizeVec3(1, 0, 1);
      if (this.sliceAxis !== 'custom') syncSliceNormalInputs();
      this.slicePercent = parseFloat(this.elSlicePercent.value);
      this.sliceFlip = this.elSliceFlip.checked;
      this.slicePreviewEnabled = this.elSlicePreview.checked;
      triggerSliceRefresh(prevMode, isLiveInput);
    };
    const onSliceCustomNormal = () => {
      const prevMode = this.sliceMode;
      this.sliceAxis = 'custom';
      this.elSliceAxis.value = 'custom';
      this.elSliceCustomNormalRow.classList.remove('hidden');
      this.sliceNormal = normalizeVec3(
        parseFloat(this.elSliceNx.value) || 0,
        parseFloat(this.elSliceNy.value) || 0,
        parseFloat(this.elSliceNz.value) || 0
      );
      triggerSliceRefresh(prevMode);
    };
    this.elSliceMode.addEventListener('change', () => onSlicePresetChange(false));
    this.elSliceAxis.addEventListener('change', () => onSlicePresetChange(false));
    this.elSlicePercent.addEventListener('input', () => onSlicePresetChange(true));
    this.elSlicePercent.addEventListener('change', () => onSlicePresetChange(false));
    this.elSliceFlip.addEventListener('change', () => onSlicePresetChange(false));
    this.elSlicePreview.addEventListener('change', () => onSlicePresetChange(false));
    this.elSliceNx.addEventListener('change', onSliceCustomNormal);
    this.elSliceNy.addEventListener('change', onSliceCustomNormal);
    this.elSliceNz.addEventListener('change', onSliceCustomNormal);

    // Glyph events
    this.elGlyphEnabled.addEventListener('change', () => {
      this.glyphEnabled = this.elGlyphEnabled.checked;
      if (this.glyphEnabled) this.elAccGlyph.open = true;
      this.updateGlyphPipeline();
    });
    this.elGlyphField.addEventListener('change', () => {
      this.glyphFieldName = this.elGlyphField.value;
      this.recomputeSmartGlyphScale();
      this.updateGlyphPipeline();
    });
    this.elGlyphStride.addEventListener('change', () => {
      this.glyphStride = Math.max(1, parseInt(this.elGlyphStride.value, 10) || 1);
      this.updateGlyphPipeline();
    });
    this.elGlyphScale.addEventListener('change', () => {
      this.glyphScale = parseFloat(this.elGlyphScale.value) || 1;
      this.updateGlyphPipeline();
    });

    // Calculator event
    document.getElementById('btn-calc-apply')?.addEventListener('click', () => {
      this.runCalculatorField();
    });

    // Gmsh Desktop Studio meshing & visibility events
    const collectGmshOptions = (overrideDim?: number, extraRefine = 0) => ({
      meshDim: overrideDim ?? this.gmshMeshDim,
      refineSteps: extraRefine ? this.gmshRefineSteps + extraRefine : this.gmshRefineSteps,
      recombine: this.elGmshRecombine.checked,
      elementOrder: parseInt(this.elGmshOrder.value, 10) || 1,
      sizeFactor: parseFloat(this.elGmshSizeFactor.value) || 1.0,
      algo2d: parseInt(this.elGmshAlgo2d.value, 10) || 6,
      algo3d: parseInt(this.elGmshAlgo3d.value, 10) || 1,
      smoothSteps: Math.max(0, parseInt(this.elGmshSmooth.value, 10) || 0),
      curvatureAdapt: this.elGmshCurvature.checked,
      optimizeMethod: this.elGmshOptimize.value,
    });
    const triggerGmshRemesh = (dim?: number, refineDelta = 0) => {
      if (dim !== undefined) this.gmshMeshDim = dim;
      if (refineDelta > 0) this.gmshRefineSteps += refineDelta;
      vscode.postMessage({ type: 'requestGmshRemesh', options: collectGmshOptions(dim) });
    };
    document.getElementById('btn-gmsh-1d')?.addEventListener('click', () => triggerGmshRemesh(1));
    document.getElementById('btn-gmsh-2d')?.addEventListener('click', () => triggerGmshRemesh(2));
    document.getElementById('btn-gmsh-3d')?.addEventListener('click', () => triggerGmshRemesh(3));
    document.getElementById('btn-gmsh-refine')?.addEventListener('click', () => triggerGmshRemesh(undefined, 1));
    [
      this.elGmshRecombine,
      this.elGmshOrder,
      this.elGmshSizeFactor,
      this.elGmshAlgo2d,
      this.elGmshAlgo3d,
      this.elGmshSmooth,
      this.elGmshCurvature,
      this.elGmshOptimize,
    ].forEach((el) => el.addEventListener('change', () => triggerGmshRemesh()));
    document.getElementById('btn-gmsh-export')?.addEventListener('click', () => {
      const fmt = this.elGmshExportFmt.value as 'msh' | 'med' | 'vtu' | 'inp' | 'stl';
      vscode.postMessage({
        type: 'requestGmshExport',
        format: fmt,
        options: collectGmshOptions(),
      });
    });
    this.elGmshBtnPickCad.addEventListener('click', () => {
      this.pickCadEnabled = !this.pickCadEnabled;
      this.elGmshBtnPickCad.classList.toggle('active', this.pickCadEnabled);
      if (this.pickCadEnabled) {
        this.probeEnabled = false;
        this.elemInfoEnabled = false;
        this.measureEnabled = false;
        btnProbe.classList.remove('active');
        btnElemInfo.classList.remove('active');
        btnMeasure.classList.remove('active');
        this.elProbeCard.classList.add('hidden');
        this.clearInfoHighlights();
        this.clearMeasureVisuals();
        this.renderViewport();
      }
      syncPickCursor();
    });
    this.elChkCadCurves.addEventListener('change', () => {
      this.showCadCurves = this.elChkCadCurves.checked;
      this.cadLinesActor.setVisibility(this.showCadCurves && this.cadLinesPolyData.getNumberOfLines() > 0);
      this.renderViewport();
    });
    this.elChkCadPoints.addEventListener('change', () => {
      this.showCadPoints = this.elChkCadPoints.checked;
      this.cadPtsActor.setVisibility(this.showCadPoints && this.cadPtsPolyData.getNumberOfPoints() > 0);
      this.renderViewport();
    });
    document.getElementById('btn-gmsh-q-sicn')?.addEventListener('click', () => {
      this.selectFieldByName('Quality_SICN');
    });
    this.elBtnGmshQGamma.addEventListener('click', () => {
      this.selectFieldByName('Quality_Gamma');
    });
    document.getElementById('btn-gmsh-q-ar')?.addEventListener('click', () => {
      this.selectFieldByName('Quality_AspectRatio');
    });
    this.elBtnFreeEdges.addEventListener('click', () => {
      this.freeEdgesEnabled = !this.freeEdgesEnabled;
      this.elBtnFreeEdges.classList.toggle('active', this.freeEdgesEnabled);
      if (this.freeEdgesEnabled && !this.cachedTopoResult) {
        this.applyActiveStep(false);
        return;
      }
      this.freeEdgesActor.setVisibility(this.freeEdgesEnabled && this.freeEdgesPolyData.getNumberOfLines() > 0);
      this.renderViewport();
    });
    this.elChkBcSymbols.addEventListener('change', () => {
      this.showBcSymbols = this.elChkBcSymbols.checked;
      this.bcPtsActor.setVisibility(this.showBcSymbols && this.bcPtsPolyData.getNumberOfPoints() > 0);
      this.loadGlyphActor.setVisibility(this.showBcSymbols && this.loadGlyphPolyData.getNumberOfPoints() > 0);
      this.renderViewport();
    });
    this.elBtnIsolateBadQ.addEventListener('click', () => {
      const ts = this.resolveStepData(this.activeStep)?.ts;
      if (!ts) return;
      const sicn = this.getCombinedFields(ts).find((f) => f.name === 'Quality_SICN');
      if (!sicn) return;
      this.clearSmeshQualityColoring();
      this.activeFieldName = 'Quality_SICN';
      this.elFieldSelect.value = 'Quality_SICN';
      this.populateComponentSelector();
      this.elAccThresh.open = true;
      this.thresholdEnabled = true;
      this.elThreshEnabled.checked = true;
      const hasBad = sicn.min < 0.2;
      this.threshMin = sicn.min;
      this.threshMax = hasBad ? 0.2 : Math.min(sicn.max, sicn.min + 0.15 * Math.max(1e-6, sicn.max - sicn.min));
      this.elThreshMin.value = formatNum(this.threshMin);
      this.elThreshMax.value = formatNum(this.threshMax);
      this.applyActiveStep(false);
    });
    this.elChkGroupIsolateNodes.addEventListener('change', () => {
      this.isolateNodeGroupCells = this.elChkGroupIsolateNodes.checked;
      if (this.selectedGroupKeys.size > 0) this.applyActiveStep(false);
    });
    this.elBtnGroupsClear.addEventListener('click', () => {
      this.selectedGroupKeys.clear();
      this.syncGroupChipsUi();
      this.applyActiveStep(false);
    });
    this.elGroupFilter.addEventListener('input', () => {
      this.groupFilterText = this.elGroupFilter.value.trim().toLowerCase();
      this.filterGroupChipsDom();
    });
    this.elAutoRemesh.addEventListener('change', () => {
      vscode.postMessage({ type: 'setAutoRemesh', enabled: this.elAutoRemesh.checked });
    });

    // Time controls
    this.elTimeSlider.addEventListener('input', () => {
      this.activeStep = parseInt(this.elTimeSlider.value, 10) || 0;
      this.applyActiveStep(false);
    });
    document.getElementById('btn-prev-step')?.addEventListener('click', () => this.stepDelta(-1));
    document.getElementById('btn-next-step')?.addEventListener('click', () => this.stepDelta(1));
    this.elPlayBtn.addEventListener('click', () => this.togglePlay());
    document.getElementById('sel-fps')?.addEventListener('change', (e) => {
      this.playFps = parseInt((e.target as HTMLSelectElement).value, 10) || 2;
      if (this.playTimer !== null) {
        this.togglePlay();
        this.togglePlay();
      }
    });

    // Unified viewport click picker: Measure / Picked PlotOverLine / Probe (ignore orbit drags > 5 px)
    let downX = 0;
    let downY = 0;
    this.elViewport.addEventListener('pointerdown', (ev) => {
      downX = ev.clientX;
      downY = ev.clientY;
    });
    this.elViewport.addEventListener('click', (ev) => {
      if (!this.payload) return;
      const wantMeasure = this.measureEnabled;
      const wantPickLine = !wantMeasure && this.plotLineEnabled && this.plotAxis === 'picked';
      const wantPickTime = !wantMeasure && !wantPickLine && this.plotLineEnabled && this.plotAxis === 'overTime';
      const wantPickCad = !wantMeasure && !wantPickLine && !wantPickTime && this.pickCadEnabled;
      const wantElemInfo = !wantMeasure && !wantPickLine && !wantPickTime && !wantPickCad && this.elemInfoEnabled;
      const wantProbe = !wantMeasure && !wantPickLine && !wantPickTime && !wantPickCad && !wantElemInfo && this.probeEnabled;
      if (!wantMeasure && !wantPickLine && !wantPickTime && !wantPickCad && !wantElemInfo && !wantProbe) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) return;

      const rect = this.elViewport.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const canvas = this.elViewport.querySelector('canvas');
      const scaleX = canvas && rect.width > 0 ? canvas.width / rect.width : window.devicePixelRatio || 1;
      const scaleY = canvas && rect.height > 0 ? canvas.height / rect.height : window.devicePixelRatio || 1;
      const x = (ev.clientX - rect.left) * scaleX;
      const y = (rect.height - (ev.clientY - rect.top)) * scaleY;
      const renderer = this.grw?.getRenderer();
      if (!renderer || this.webglFailed) return;

      if (wantPickCad) {
        this.cellPicker.setPickFromList(true);
        this.cellPicker.initializePickList();
        this.cellPicker.addPickList(this.actor);
        this.cellPicker.pick([x, y, 0], renderer);
        const rawCellId = this.cellPicker.getCellId();
        let polyCellId = mapPolyDataCellToPolyIndex(
          rawCellId,
          this.polyData.getNumberOfVerts(),
          this.polyData.getNumberOfLines()
        );
        let fallbackPtId = -1;
        if (polyCellId < 0 && this.activeRenderPolys.length > 0) {
          this.pointPicker.setPickFromList(true);
          this.pointPicker.initializePickList();
          this.pointPicker.addPickList(this.actor);
          this.pointPicker.pick([x, y, 0], renderer);
          fallbackPtId = this.pointPicker.getPointId();
          if (fallbackPtId >= 0) {
            let ci = 0;
            let p = 0;
            while (p < this.activeRenderPolys.length) {
              const cnt = this.activeRenderPolys[p];
              if (cnt <= 0 || p + cnt >= this.activeRenderPolys.length) break;
              for (let k = 1; k <= cnt; k++) {
                if (this.activeRenderPolys[p + k] === fallbackPtId) {
                  polyCellId = ci;
                  break;
                }
              }
              if (polyCellId >= 0) break;
              p += 1 + cnt;
              ci++;
            }
          }
        }
        const curStep = this.resolveStepData(this.activeStep);
        let pickedSurfTag = 0;
        if (polyCellId >= 0 && curStep) {
          if (this.sliceMode === 'clip' || this.sliceMode === 'slice') {
            this.elGmshCadInspector.classList.remove('hidden');
            this.elGmshCadInspector.innerHTML =
              '<div><strong>CAD Pick paused during Clip/Slice</strong> — turn Clip/Slice Off or click a Surface chip above.</div>';
            return;
          }
          const mappedCellId = this.activeCellToSourceCell
            ? (this.activeCellToSourceCell[polyCellId] ?? -1)
            : polyCellId;
          const tagField =
            curStep.ts.fields.find((f) => f.name === 'Gmsh_SurfaceTag') ??
            curStep.ts.fields.find((f) => f.name === 'Gmsh_SurfacePhysicalID');
          if (tagField && mappedCellId >= 0) {
            const arr = this.getFieldData(curStep.payload, tagField);
            pickedSurfTag = Math.round(arr[mappedCellId] ?? 0);
            if (pickedSurfTag > 0) this.inspectCadSurfaceTag(pickedSurfTag);
          }
        }
        this.elGmshBtnPickCad.dataset.lastPick = JSON.stringify({
          rawCellId,
          polyOffset: this.polyData.getNumberOfVerts() + this.polyData.getNumberOfLines(),
          polyCellId,
          fallbackPtId,
          pickedSurfTag,
        });
        return;
      }

      this.pointPicker.setPickFromList(true);
      this.pointPicker.initializePickList();
      this.pointPicker.addPickList(this.actor);
      this.pointPicker.pick([x, y, 0], renderer);
      let ptId = this.pointPicker.getPointId();
      let pos = this.pointPicker.getPickPosition() as [number, number, number];

      const isTransformedMesh =
        this.sliceMode === 'clip' || this.sliceMode === 'slice' || this.shrinkFactor < 0.9999;
      const mappedPd = this.mapper.getInputData() as vtkPolyData | undefined;
      const mappedPts = (mappedPd?.getPoints()?.getData() as Float32Array | undefined) ?? this.activeRenderPoints;
      const mappedPolys =
        ((mappedPd?.getPolys()?.getData() as Uint32Array | undefined)?.length ?? 0) > 0
          ? (mappedPd!.getPolys().getData() as Uint32Array)
          : this.activeRenderPolys;

      let pickedCellId = -1;
      let pickedRenderCellId = -1;
      // Reliable fallback when clicking inside a face or on clipped/sliced geometry: pick cell & find closest vertex/hit
      if (ptId < 0 || wantProbe || wantElemInfo || wantMeasure) {
        this.cellPicker.setPickFromList(true);
        this.cellPicker.initializePickList();
        this.cellPicker.addPickList(this.actor);
        this.cellPicker.pick([x, y, 0], renderer);
        const rawCId = this.cellPicker.getCellId();
        const cId = mapPolyDataCellToPolyIndex(
          rawCId,
          mappedPd?.getNumberOfVerts() ?? 0,
          mappedPd?.getNumberOfLines() ?? 0
        );
        if (cId >= 0) {
          pickedRenderCellId = cId;
          pickedCellId = this.activeCellToSourceCell ? (this.activeCellToSourceCell[cId] ?? cId) : cId;
        }
        const cPos = this.cellPicker.getPickPosition() as [number, number, number];
        if (cId >= 0 && mappedPts.length > 0) {
          if (ptId < 0) pos = [cPos[0], cPos[1], cPos[2]];
          const cellVertIds = this.getCellVertices(mappedPolys, cId);
          if (ptId < 0 || wantMeasure || wantProbe) {
            let bestDistSq = Infinity;
            let bestVid = ptId;
            for (const vid of cellVertIds) {
              const vx = mappedPts[vid * 3] ?? 0;
              const vy = mappedPts[vid * 3 + 1] ?? 0;
              const vz = mappedPts[vid * 3 + 2] ?? 0;
              const d2 = (vx - cPos[0]) ** 2 + (vy - cPos[1]) ** 2 + (vz - cPos[2]) ** 2;
              if (d2 < bestDistSq) {
                bestDistSq = d2;
                bestVid = vid;
              }
            }
            if (bestVid >= 0 && bestVid * 3 + 2 < mappedPts.length) {
              ptId = bestVid;
              if (!wantPickLine) {
                pos = [mappedPts[ptId * 3], mappedPts[ptId * 3 + 1], mappedPts[ptId * 3 + 2]];
              }
            }
          }
          if (ptId < 0) ptId = 0; // Valid surface/line cell hit even when polys array is empty (e.g. slice contour)
        }
      }
      if (ptId < 0 && pickedRenderCellId < 0) return;

      // Always snap exact nodal vertex coordinates when ptId is valid for Node Info & Measure
      if ((wantMeasure || wantProbe) && ptId >= 0 && ptId * 3 + 2 < mappedPts.length) {
        pos = [mappedPts[ptId * 3], mappedPts[ptId * 3 + 1], mappedPts[ptId * 3 + 2]];
      }

      // In clip/slice/shrink modes, mapped PolyData point/cell indices differ from unshrunk step tuples -> snap nodal tuple ID and suppress stale cell lookup
      let measureHasExactNodeId = true;
      if (isTransformedMesh && (wantProbe || wantPickTime || wantMeasure || wantElemInfo)) {
        pickedCellId = -1;
        if (wantProbe || wantPickTime || wantMeasure) {
          const stepNow = this.getCurrentStepTs();
          if (stepNow) {
            const origPts = stepNow.payload.sliceFloat32(stepNow.ts.pointsBuffer);
            const nOrig = stepNow.ts.numPoints;
            let bestOrig = 0;
            let bestD2 = Infinity;
            for (let i = 0; i < nOrig; i++) {
              const dx = origPts[i * 3] - pos[0];
              const dy = origPts[i * 3 + 1] - pos[1];
              const dz = origPts[i * 3 + 2] - pos[2];
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestOrig = i;
              }
            }
            if (wantMeasure) {
              const tol = this.getMarkerSphereRadius() * 0.25;
              measureHasExactNodeId = bestD2 <= tol * tol;
            }
            ptId = bestOrig;
          }
        }
      }

      if (wantMeasure) {
        const radius = this.getMarkerSphereRadius();
        if (this.measurePts.length >= 2) this.measurePts = [];
        const snapped: [number, number, number] = [pos[0], pos[1], pos[2]];
        this.measurePts.push({ id: measureHasExactNodeId ? ptId : -1, pos: snapped });
        if (this.measurePts.length === 1) {
          this.measureNodeASource.setCenter(snapped[0], snapped[1], snapped[2]);
          this.measureNodeASource.setRadius(radius);
          this.measureNodeASource.update();
          this.measureNodeAActor.setVisibility(true);
          this.measureNodeBActor.setVisibility(false);
          this.measureActor.setVisibility(false);
          this.elMeasureCard.classList.remove('hidden');
          const lblA = measureHasExactNodeId ? `Node A #${this.displayNodeId(ptId)} (0-idx ${ptId})` : 'Point A (cut surface)';
          this.elMeasureCard.innerHTML =
            `<strong>${lblA}</strong><br/>` +
            `(${snapped.map((v) => formatNum(v)).join(', ')})<br/>` +
            `<span style="opacity:0.8">Click Node B on mesh...</span>`;
          this.renderViewport();
        } else {
          const [ptA, ptB] = this.measurePts;
          const [a, b] = [ptA.pos, ptB.pos];
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const dz = b[2] - a[2];
          const dist = Math.hypot(dx, dy, dz);
          this.measureNodeASource.setCenter(a[0], a[1], a[2]);
          this.measureNodeASource.setRadius(radius);
          this.measureNodeASource.update();
          this.measureNodeAActor.setVisibility(true);
          this.measureNodeBSource.setCenter(b[0], b[1], b[2]);
          this.measureNodeBSource.setRadius(radius);
          this.measureNodeBSource.update();
          this.measureNodeBActor.setVisibility(true);
          this.measureLineSource.setPoint1(a[0], a[1], a[2]);
          this.measureLineSource.setPoint2(b[0], b[1], b[2]);
          this.measureLineSource.update();
          this.measureActor.setVisibility(true);
          this.elMeasureCard.classList.remove('hidden');
          const tagA = ptA.id >= 0 ? `A #${this.displayNodeId(ptA.id)}` : 'A (cut)';
          const tagB = ptB.id >= 0 ? `B #${this.displayNodeId(ptB.id)}` : 'B (cut)';
          this.elMeasureCard.innerHTML =
            `<strong>d = ${formatNum(dist)}</strong><br/>` +
            `ΔX=${formatNum(dx)} · ΔY=${formatNum(dy)} · ΔZ=${formatNum(dz)}<br/>` +
            `<span style="font-size:10px;opacity:0.85">${tagA}: (${a.map((v) => formatNum(v)).join(', ')})</span><br/>` +
            `<span style="font-size:10px;opacity:0.85">${tagB}: (${b.map((v) => formatNum(v)).join(', ')})</span>`;
          this.renderViewport();
        }
        return;
      }

      if (wantPickLine) {
        if (this.pickedLinePts.length >= 2) this.pickedLinePts = [];
        this.pickedLinePts.push([pos[0], pos[1], pos[2]]);
        if (this.pickedLinePts.length === 1) {
          this.pickLineActor.setVisibility(false);
          this.elChartTitle.textContent = `Point A (${pos.map((v) => formatNum(v)).join(', ')}) set — Click Point B...`;
          this.renderViewport();
        } else {
          const [a, b] = this.pickedLinePts;
          this.pickLineSource.setPoint1(a[0], a[1], a[2]);
          this.pickLineSource.setPoint2(b[0], b[1], b[2]);
          this.pickLineSource.update();
          this.pickLineActor.setVisibility(true);
          this.updatePlotOverLine();
          this.renderViewport();
        }
        return;
      }

      if (wantPickTime) {
        this.lastPickedPointId = ptId;
        this.renderPlotOverTime();
        return;
      }

      if (wantElemInfo) {
        if (pickedRenderCellId >= 0) {
          this.showElementInfoResult(pickedCellId, pickedRenderCellId, mappedPts, mappedPolys, isTransformedMesh);
        }
        return;
      }

      this.showProbeResult(ptId, pos, pickedCellId);
    });
  }

  private handleMessage(msg: HostToWebviewMessage): void {
    if (msg.type === 'status') {
      if (msg.message === '__hide__') {
        this.transferChunks.clear();
        this.hideStatus();
      } else {
        if (msg.message === 'Operation cancelled.') {
          this.transferChunks.clear();
        }
        this.showStatus(msg.message, msg.progress, msg.cancellable);
      }
    } else if (msg.type === 'error') {
      this.showError(msg.message, msg.details);
    } else if (msg.type === 'sliceError') {
      this.showError('Volumetric slice unavailable (falling back to surface contour cut)', msg.message);
      setTimeout(() => this.hideStatus(), 1800);
      this.sliceMode = 'slice';
      this.elSliceMode.value = 'slice';
      this.applySlicePipeline();
    } else if (msg.type === 'loadStart') {
      this.transferChunks.set(msg.transferId, {
        total: msg.totalBytes,
        buffer: new Uint8Array(msg.totalBytes),
        kind: msg.kind ?? 'dataset',
        timestepIndex: msg.timestepIndex,
      });
      if ((msg.kind ?? 'dataset') === 'dataset') {
        const kb = (msg.totalBytes / 1024).toFixed(1);
        this.showStatus(`Receiving ${msg.fileName} (${kb} KB)...`, 0, true);
      }
    } else if (msg.type === 'loadChunk') {
      const entry = this.transferChunks.get(msg.transferId);
      if (!entry) return;
      const rawChunk = msg.chunk as unknown;
      const chunkBytes =
        rawChunk instanceof Uint8Array
          ? rawChunk
          : rawChunk instanceof ArrayBuffer
            ? new Uint8Array(rawChunk)
            : Array.isArray(rawChunk)
              ? Uint8Array.from(rawChunk)
              : Uint8Array.from(Object.values(rawChunk as Record<string, number>));
      entry.buffer.set(chunkBytes, msg.offset);
      if (entry.kind === 'dataset' && entry.total > 0) {
        const loaded = Math.min(entry.total, msg.offset + chunkBytes.byteLength);
        const pct = Math.round((loaded / entry.total) * 100);
        const fill = this.elStatusOverlay.querySelector<HTMLElement>('.fw-progress-fill');
        const lbl = this.elStatusOverlay.querySelector<HTMLElement>('#fw-status-msg');
        if (fill) fill.style.width = `${pct}%`;
        if (lbl) lbl.textContent = `Streaming binary FWB1... ${pct}% (${(loaded / 1024).toFixed(0)}/${(entry.total / 1024).toFixed(0)} KB)`;
      }
    } else if (msg.type === 'loadComplete') {
      void this.finalizePayloadTransfer(msg.transferId);
    } else if (msg.type === 'syncViewerConfig') {
      this.subdivideQuadraticEnabled = Boolean(msg.subdivideQuadratic);
      this.elChkSubdivideQuad.checked = this.subdivideQuadraticEnabled;
      if (msg.viewerPrefs) {
        this.applyViewerPrefs(msg.viewerPrefs);
      }
    } else if (msg.type === 'highlightGroup') {
      const targetName = msg.name.trim().toLowerCase();
      const buttons = Array.from(this.elGroupChips.querySelectorAll<HTMLButtonElement>('button.fw-chip[data-group-key]'));
      const matched =
        buttons.find((b) => (b.dataset.groupName ?? '').toLowerCase() === targetName) ??
        buttons.find((b) => (b.dataset.groupName ?? '').toLowerCase().endsWith(`:${targetName}`));
      if (matched && matched.dataset.groupKey) {
        this.selectedGroupKeys.clear();
        this.selectedGroupKeys.add(matched.dataset.groupKey);
        this.syncGroupChipsUi();
        this.applyActiveStep(false);
      }
    } else if (msg.type === 'applyViewBookmark') {
      this.applyViewBookmarkJson(msg.json);
    }
  }

  private requestBackendVolumeSlice(): void {
    const ts = this.resolveStepData(this.activeStep)?.ts ?? this.payload?.header.timesteps[this.activeStep];
    if (!ts) return;
    const geom = computeSlicePlaneGeometry(ts.bounds, this.sliceNormal, this.slicePercent, this.sliceFlip);
    vscode.postMessage({
      type: 'requestVolumeSlice',
      requestId: String(Date.now()),
      timestepIndex: this.activeStep,
      origin: geom.origin,
      normal: geom.normal,
    });
  }

  private showStatus(text: string, progress?: number, cancellable = false): void {
    if (this.webglFailed) return;
    this.elStatusOverlay.classList.remove('hidden');
    const pct = progress !== undefined ? Math.max(0, Math.min(100, progress)) : null;
    this.elStatusOverlay.innerHTML = `
      <div class="fw-progress-wrap">
        <div id="fw-status-msg">${this.escapeHtml(text)}</div>
        ${pct !== null ? `<div class="fw-progress-bar"><div class="fw-progress-fill" style="width:${pct}%"></div></div>` : ''}
        ${cancellable ? '<button id="btn-cancel-op" class="fw-btn">Cancel</button>' : ''}
      </div>
    `;
    document.getElementById('btn-cancel-op')?.addEventListener('click', () => {
      this.transferChunks.clear();
      vscode.postMessage({ type: 'cancelOperation' });
    });
  }

  private showError(msg: string, details?: string): void {
    if (this.webglFailed && !/webgl/i.test(msg)) return;
    this.elStatusOverlay.classList.remove('hidden');
    const guide = getDiagnosticGuide(msg, details);
    if (guide) {
      const cmdsHtml = guide.commands
        .map(
          (c, i) => `
          <div>
            <div style="font-size:11px;color:var(--fw-muted);margin-bottom:3px;">${this.escapeHtml(c.label)}</div>
            <div class="fw-diag-cmd">
              <code>${this.escapeHtml(c.code)}</code>
              <button class="fw-btn diag-copy-btn" data-idx="${i}">Copy</button>
            </div>
          </div>`
        )
        .join('');
      this.elStatusOverlay.innerHTML = `
        <div class="fw-diag-card">
          <strong style="color:#fcd34d;font-size:13px;">${this.escapeHtml(guide.title)}</strong>
          <div style="font-size:12px;line-height:1.45;">${this.escapeHtml(guide.explanation)}</div>
          ${cmdsHtml}
          <div class="fw-actions">
            <button id="btn-diag-env" class="fw-btn">Inspect FEM Environments</button>
          </div>
          ${details ? `<details><summary style="cursor:pointer;font-size:11px;color:var(--fw-muted)">Technical details</summary><pre style="white-space:pre-wrap;font-size:10px;margin-top:6px;">${this.escapeHtml(details)}</pre></details>` : ''}
        </div>
      `;
      this.elStatusOverlay.querySelectorAll<HTMLButtonElement>('.diag-copy-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cmd = guide.commands[parseInt(btn.dataset.idx ?? '0', 10)]?.code;
          if (cmd) {
            void navigator.clipboard?.writeText(cmd);
            btn.textContent = 'Copied!';
            setTimeout(() => (btn.textContent = 'Copy'), 1200);
          }
        });
      });
      document.getElementById('btn-diag-env')?.addEventListener('click', () => {
        vscode.postMessage({ type: 'runHostCommand', command: 'femWorkbench.checkEnvironments' });
      });
      return;
    }

    this.elStatusOverlay.innerHTML = `
      <div class="fw-error-box">
        <strong>${this.escapeHtml(msg)}</strong>
        ${details ? `<pre style="white-space:pre-wrap;margin-top:8px;font-size:11px;">${this.escapeHtml(details)}</pre>` : ''}
      </div>
    `;
  }

  private hideStatus(): void {
    if (this.webglFailed) return;
    this.elStatusOverlay.classList.add('hidden');
  }

  private renderViewport(): void {
    if (!this.webglFailed) this.grw?.getRenderWindow().render();
  }

  private resizeViewport(): void {
    if (!this.webglFailed) this.grw?.resize();
  }

  private exportCsvFile(fileName: string, csvContent: string): void {
    vscode.postMessage({ type: 'saveCsvExport', suggestedName: fileName, csvContent });
  }

  private escapeHtml(s: string): string {
    return s.replace(
      /[&<>'"]/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch] ?? ch)
    );
  }

  private onDatasetLoaded(): void {
    if (!this.payload) return;
    const h = this.payload.header;
    this.ghostGeomKey = null;
    const isSameFileReload = this.loadedSourcePath !== null && this.loadedSourcePath === h.sourcePath;
    if (!isSameFileReload) {
      this.clearMeasureVisuals();
      this.clearInfoHighlights();
      this.elProbeCard.classList.add('hidden');
      this.clearSmeshQualityColoring();
      this.showNodeIds = false;
      this.showElemIds = false;
      document.getElementById('btn-num-nodes')?.classList.remove('active');
      document.getElementById('btn-num-elems')?.classList.remove('active');
    }
    this.cachedSmeshQuality = null;
    this.cachedSmeshQualityKey = null;
    vscode.postMessage({
      type: 'syncMeshGroups',
      groups: (h.groups ?? []).map((g) => ({
        name: g.name,
        kind: g.kind,
        count: g.count ?? g.surfaceCellIndices?.length ?? g.nodeIndices?.length,
      })),
    });
    const prevField = this.activeFieldName;
    const prevComp = this.activeComponent;
    const prevStep = this.activeStep;
    this.loadedSourcePath = h.sourcePath;
    this.activeStep = isSameFileReload ? Math.min(prevStep, Math.max(0, h.timesteps.length - 1)) : 0;

    const baseName = h.sourcePath.split(/[\\/]/).pop() ?? h.sourcePath;
    this.elFilename.textContent = baseName;
    this.elSolverBadge.textContent = `${h.solverHint.toUpperCase()} · ${h.format.toUpperCase()}`;
    this.elSolverBadge.className = `fw-badge solver-${h.solverHint}`;

    this.elWarnings.innerHTML = '';
    for (const w of h.warnings) {
      const div = document.createElement('div');
      div.className = 'fw-warning';
      div.textContent = w;
      this.elWarnings.appendChild(div);
    }

    // Gmsh Desktop section + Quality summary + CAD Points
    const isGmsh = isGmshDatasetHeader(h);
    if (isGmsh && (!h.groups || h.groups.length === 0)) {
      const warnDiv = document.createElement('div');
      warnDiv.className = 'fw-warning';
      warnDiv.textContent =
        'No Gmsh Physical Groups detected — add Physical Surface/Volume in your .geo/.py so boundary conditions export cleanly.';
      this.elWarnings.appendChild(warnDiv);
    }

    const qStats = (h.metadata as { qualityStats?: Record<string, number> } | undefined)?.qualityStats;
    const ts0Check = h.timesteps[0];
    this.elQualityMetricsWrap.style.display = qStats ? '' : 'none';
    this.elQualitySectionTitle.textContent = qStats ? 'Mesh Quality & Topology' : 'Mesh Topology';
    if (qStats && ts0Check && this.payload) {
      const gammaStr =
        typeof qStats.gammaMin === 'number' ? ` | Gamma min=${qStats.gammaMin.toFixed(3)}` : '';
      this.elGmshQualitySummary.textContent =
        `SICN: min=${(qStats.sicnMin ?? 0).toFixed(3)} mean=${(qStats.sicnMean ?? 0).toFixed(3)} | ` +
        `MaxAR=${(qStats.aspectRatioMax ?? 1).toFixed(2)} | Inverted=${qStats.invertedCount ?? 0}${gammaStr}`;
      this.elBtnGmshQGamma.disabled = !ts0Check.fields.some((f) => f.name === 'Quality_Gamma');
      const sicnMeta = ts0Check.fields.find((f) => f.name === 'Quality_SICN');
      if (sicnMeta) {
        const hist = computeHistogramBins(this.getFieldData(this.payload, sicnMeta), 10);
        this.renderQualityHistogram(hist);
        this.elBtnIsolateBadQ.disabled = false;
        this.elBtnIsolateBadQ.textContent =
          hist.badSicnCount > 0
            ? `Isolate Bad SICN (${hist.badSicnCount} < 0.2)`
            : `Isolate Worst 15% (SICN min=${hist.min.toFixed(2)})`;
      } else {
        this.elQualityHist.innerHTML = '';
        this.elBtnIsolateBadQ.disabled = true;
      }
    } else {
      this.elGmshQualitySummary.textContent = '';
      this.elQualityHist.innerHTML = '';
      this.elBtnGmshQGamma.disabled = true;
    }

    // CAD Entities quick chips & reset CAD inspector
    this.elGmshCadInspector.classList.add('hidden');
    this.elGmshCadInspector.innerHTML = '';
    this.elGmshEntitiesList.innerHTML = '';
    const gmshEntities = (
      h.metadata as { gmshEntities?: Array<{ dim: number; tag: number; physicalGroups?: string[] }> } | undefined
    )?.gmshEntities;
    if (isGmsh && gmshEntities && gmshEntities.length > 0) {
      const surfEntities = gmshEntities.filter((e) => e.dim === 2).slice(0, 24);
      for (const ent of surfEntities) {
        const chip = document.createElement('button');
        chip.className = 'fw-chip';
        chip.textContent = ent.physicalGroups?.length ? `S${ent.tag} (${ent.physicalGroups[0]})` : `S${ent.tag}`;
        chip.title = `CAD Surface #${ent.tag} — Click to inspect & generate .geo/.py snippet`;
        chip.addEventListener('click', () => this.inspectCadSurfaceTag(ent.tag));
        this.elGmshEntitiesList.appendChild(chip);
      }
    }

    // Abaqus / ANSYS Boundary Condition & Load 3D Symbols
    const metaSymbols = h.metadata as
      | {
          bcMarkers?: Array<{ xyz: [number, number, number]; label: string }>;
          loadMarkers?: Array<{ xyz: [number, number, number]; vector: [number, number, number]; label: string }>;
        }
      | undefined;
    const bcMarkers = metaSymbols?.bcMarkers ?? [];
    const loadMarkers = metaSymbols?.loadMarkers ?? [];
    if (bcMarkers.length > 0) {
      const flat = new Float32Array(bcMarkers.length * 3);
      const verts = new Uint32Array(bcMarkers.length * 2);
      for (let i = 0; i < bcMarkers.length; i++) {
        flat[i * 3] = bcMarkers[i].xyz[0];
        flat[i * 3 + 1] = bcMarkers[i].xyz[1];
        flat[i * 3 + 2] = bcMarkers[i].xyz[2];
        verts[i * 2] = 1;
        verts[i * 2 + 1] = i;
      }
      const pObj = vtkPoints.newInstance();
      pObj.setData(flat, 3);
      this.bcPtsPolyData.setPoints(pObj);
      const vArr = vtkCellArray.newInstance();
      vArr.setData(verts);
      this.bcPtsPolyData.setVerts(vArr);
      this.bcPtsPolyData.modified();
      this.bcPtsActor.setVisibility(this.showBcSymbols);
    } else {
      this.bcPtsPolyData.setPoints(vtkPoints.newInstance());
      this.bcPtsActor.setVisibility(false);
    }

    if (loadMarkers.length > 0 && ts0Check) {
      const b = ts0Check.bounds;
      const diag = Math.max(1e-3, Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]));
      let maxMag = 0;
      for (const lm of loadMarkers) {
        maxMag = Math.max(maxMag, Math.hypot(lm.vector[0], lm.vector[1], lm.vector[2]));
      }
      const arrowScale = maxMag > 0 ? (0.14 * diag) / maxMag : 0.12 * diag;
      const lPts = new Float32Array(loadMarkers.length * 3);
      const lVecs = new Float32Array(loadMarkers.length * 3);
      for (let i = 0; i < loadMarkers.length; i++) {
        lPts[i * 3] = loadMarkers[i].xyz[0];
        lPts[i * 3 + 1] = loadMarkers[i].xyz[1];
        lPts[i * 3 + 2] = loadMarkers[i].xyz[2];
        lVecs[i * 3] = loadMarkers[i].vector[0] * arrowScale;
        lVecs[i * 3 + 1] = loadMarkers[i].vector[1] * arrowScale;
        lVecs[i * 3 + 2] = loadMarkers[i].vector[2] * arrowScale;
      }
      const pObj = vtkPoints.newInstance();
      pObj.setData(lPts, 3);
      this.loadGlyphPolyData.setPoints(pObj);
      const vDa = vtkDataArray.newInstance({ name: 'vectors', values: lVecs, numberOfComponents: 3 });
      this.loadGlyphPolyData.getPointData().setVectors(vDa);
      this.loadGlyphPolyData.modified();
      this.loadGlyphActor.setVisibility(this.showBcSymbols);
    } else {
      this.loadGlyphPolyData.setPoints(vtkPoints.newInstance());
      this.loadGlyphActor.setVisibility(false);
    }

    if (bcMarkers.length > 0 || loadMarkers.length > 0) {
      this.elBcLoadBar.style.display = '';
      this.elBcLoadBadge.textContent = `BC: ${bcMarkers.length} · Load: ${loadMarkers.length}`;
      this.elBcLoadBadge.className = 'fw-status-badge ok';
    } else {
      this.elBcLoadBar.style.display = 'none';
      this.elBcLoadBadge.textContent = '';
    }

    this.refreshConditionalSectionsVisibility();

    const cadPts = (h.metadata as { gmshCadPoints?: Array<{ xyz: [number, number, number] }> } | undefined)?.gmshCadPoints;
    if (cadPts && cadPts.length > 0) {
      const flat = new Float32Array(cadPts.length * 3);
      const verts = new Uint32Array(cadPts.length * 2);
      for (let i = 0; i < cadPts.length; i++) {
        flat[i * 3] = cadPts[i].xyz[0];
        flat[i * 3 + 1] = cadPts[i].xyz[1];
        flat[i * 3 + 2] = cadPts[i].xyz[2];
        verts[i * 2] = 1;
        verts[i * 2 + 1] = i;
      }
      const pObj = vtkPoints.newInstance();
      pObj.setData(flat, 3);
      this.cadPtsPolyData.setPoints(pObj);
      const vArr = vtkCellArray.newInstance();
      vArr.setData(verts);
      this.cadPtsPolyData.setVerts(vArr);
      this.cadPtsPolyData.modified();
      this.cadPtsActor.setVisibility(this.showCadPoints);
    } else {
      this.cadPtsActor.setVisibility(false);
    }

    // Unified Multi-Select Physical Groups / ELSET / NSET / Component / MED Family chips
    this.selectedGroupKeys.clear();
    this.groupMetaByKey.clear();
    this.groupFilterText = '';
    this.elGroupFilter.value = '';
    if (h.groups && h.groups.length > 0) {
      this.elGroupsSection.style.display = '';
      this.elGroupChips.innerHTML = '';

      const resetChip = document.createElement('button');
      resetChip.id = 'btn-groups-all';
      resetChip.className = 'fw-chip active';
      resetChip.textContent = 'All (Show Full Mesh)';
      resetChip.addEventListener('click', () => {
        this.selectedGroupKeys.clear();
        this.syncGroupChipsUi();
        this.applyActiveStep(false);
      });
      this.elGroupChips.appendChild(resetChip);

      const groupFieldCandidates = [
        'Gmsh_PhysicalID',
        'Gmsh_SurfacePhysicalID',
        'Abaqus_Elset',
        'Abaqus_Part',
        'ANSYS_Component',
        'MED_ElementFamily',
        'MED_NodeFamily',
      ];
      const tsNow = this.resolveStepData(this.activeStep)?.ts ?? h.timesteps[0];
      let hasNodeGroups = false;
      const elemChips: HTMLElement[] = [];
      const lineChips: HTMLElement[] = [];
      const nodeChips: HTMLElement[] = [];
      const infoBadges: HTMLElement[] = [];

      for (let gi = 0; gi < h.groups.length; gi++) {
        const g = h.groups[gi];
        const gLabel = g.groupNames?.join(', ') || g.name;
        const catLabel = g.category ?? 'GRP';
        const label = `${catLabel}: ${gLabel}`;
        const catUpper = catLabel.toUpperCase();
        const inferredKind: 'element' | 'node' | 'line' =
          g.kind ??
          (catUpper === 'NOEUD' || catUpper === 'NSET' || catUpper === 'NODE' || catUpper === 'POINT'
            ? 'node'
            : catUpper === 'CURVE'
              ? 'line'
              : 'element');

        const resolvedField =
          g.fieldName !== undefined
            ? g.fieldName
            : catUpper === 'PART'
              ? 'Abaqus_Part'
              : tsNow
                ? groupFieldCandidates.find((name) => tsNow.fields.some((f) => f.name === name)) ?? null
                : null;

        const hasExplicitIndices =
          (g.surfaceCellIndices?.length ?? 0) > 0 ||
          (g.nodeIndices?.length ?? 0) > 0 ||
          (g.lineSegments?.length ?? 0) > 0;
        const hasScalarMatch =
          typeof resolvedField === 'string' &&
          ((typeof g.familyId === 'number' && g.familyId !== 0) || (g.familyIds?.length ?? 0) > 0) &&
          !!tsNow?.fields.some((f) => f.name === resolvedField);

        if (!hasExplicitIndices && !hasScalarMatch) {
          const badge = document.createElement('span');
          badge.className = 'fw-chip info';
          badge.dataset.searchText = label.toLowerCase();
          badge.textContent = label;
          badge.title = 'Empty or unmapped metadata set';
          infoBadges.push(badge);
          continue;
        }

        const key = `${gi}:${catLabel}:${gLabel}`;
        this.groupMetaByKey.set(key, { ...g, kind: inferredKind, fieldName: resolvedField });
        if (inferredKind === 'node') hasNodeGroups = true;

        const chip = document.createElement('button');
        chip.className = `fw-chip kind-${inferredKind}`;
        chip.dataset.groupKey = key;
        chip.dataset.groupName = gLabel;
        chip.dataset.searchText = label.toLowerCase();
        chip.title =
          inferredKind === 'node'
            ? `Toggle node group (${g.count ?? g.nodeIndices?.length ?? '?'} nodes) — multi-select supported`
            : inferredKind === 'line'
              ? `Toggle 1D edge/curve group (${g.count ?? '?'} edges) — multi-select supported`
              : `Toggle element group (${g.count ?? g.surfaceCellIndices?.length ?? '?'} faces) — multi-select supported`;

        const textSpan = document.createElement('span');
        textSpan.textContent = label;
        chip.appendChild(textSpan);
        if (typeof g.count === 'number' && g.count > 0) {
          const cntSpan = document.createElement('span');
          cntSpan.className = 'fw-chip-count';
          cntSpan.textContent = `(${g.count})`;
          chip.appendChild(cntSpan);
        }

        chip.addEventListener('click', (ev) => {
          const isNowActive = !this.selectedGroupKeys.has(key);
          if (isNowActive) {
            this.selectedGroupKeys.add(key);
          } else {
            this.selectedGroupKeys.delete(key);
          }
          this.syncGroupChipsUi();
          this.applyActiveStep(false);
          if (isNowActive) {
            vscode.postMessage({ type: 'revealGroupInSource', category: g.category, name: gLabel, forceOpen: ev.altKey });
          }
        });

        if (inferredKind === 'node') nodeChips.push(chip);
        else if (inferredKind === 'line') lineChips.push(chip);
        else elemChips.push(chip);
      }

      const appendGroupFolder = (title: string, chips: HTMLElement[], defaultOpen = true) => {
        if (chips.length === 0) return;
        const det = document.createElement('details');
        det.className = 'fw-smesh-group-folder';
        det.open = defaultOpen;
        const sum = document.createElement('summary');
        sum.textContent = `${title} (${chips.length})`;
        const body = document.createElement('div');
        body.className = 'fw-smesh-group-folder-body';
        for (const c of chips) body.appendChild(c);
        det.appendChild(sum);
        det.appendChild(body);
        this.elGroupChips.appendChild(det);
      };
      appendGroupFolder('Groups of Elements / Faces', elemChips, true);
      appendGroupFolder('Groups of Edges / Lines', lineChips, true);
      appendGroupFolder('Groups of Nodes', nodeChips, true);
      appendGroupFolder('Metadata / Empty Sets', infoBadges, false);
      this.elGroupNodeOptRow.style.display = hasNodeGroups ? '' : 'none';
      this.elGroupFilter.classList.toggle('hidden', h.groups.length <= 8);
      this.syncGroupChipsUi();
    } else {
      this.elGroupsSection.style.display = 'none';
      this.elGroupNodeOptRow.style.display = 'none';
      this.elGroupFilter.classList.add('hidden');
      this.groupNodesActor.setVisibility(false);
      this.groupLinesActor.setVisibility(false);
    }

    const ts0 = h.timesteps[0];
    this.lastPickedPointId = null;
    this.cachedTopoKey = null;
    this.cachedTopoResult = null;
    this.lodEnabled = Boolean(ts0 && ts0.numSurfaceCells > 50000);
    this.elChkLod.checked = this.lodEnabled;
    if (!isSameFileReload) {
      this.activeFieldName = '__solid__';
    }
    this.populateFieldSelectors(ts0);
    if (isSameFileReload && ts0) {
      const hasPrevField = prevField === '__solid__' || this.getCombinedFields(ts0).some((f) => f.name === prevField);
      if (hasPrevField) {
        this.activeFieldName = prevField;
        this.elFieldSelect.value = prevField;
        this.populateComponentSelector();
        if (Array.from(this.elCompSelect.options).some((o) => o.value === prevComp)) {
          this.activeComponent = prevComp;
          this.elCompSelect.value = prevComp;
        }
      }
    }
    if (!isSameFileReload) {
      this.recomputeSmartDeformScale();
      this.recomputeSmartGlyphScale();
    }

    if (h.timesteps.length > 1) {
      this.elTimebar.classList.remove('hidden');
      this.elTimeSlider.max = String(h.timesteps.length - 1);
      this.elTimeSlider.value = String(this.activeStep);
    } else {
      this.elTimebar.classList.add('hidden');
      if (this.playTimer !== null) this.togglePlay();
    }
    if (this.harmonicTimer !== null && (!this.deformEnabled || !this.deformFieldName)) {
      window.clearInterval(this.harmonicTimer);
      this.harmonicTimer = null;
      this.elWarpPlayBtn.textContent = 'Animate Mode';
      this.elWarpPlayBtn.classList.remove('active');
    }
    this.elWarpPlayBtn.disabled = !(this.deformEnabled && this.warpHarmonicEnabled && Boolean(this.deformFieldName));

    this.applyActiveStep(!isSameFileReload);
  }

  private getCombinedFields(ts: FwbTimestepMeta): FwbFieldMeta[] {
    return [...ts.fields, ...this.customFields.map((c) => c.meta)];
  }

  private getFieldData(activePayload: DecodedFwbPayload, field: FwbFieldMeta): Float32Array {
    const custom = this.customFields.find((c) => c.meta.name === field.name);
    if (custom) return custom.data;
    return activePayload.sliceFloat32(field.buffer);
  }

  private populateFieldSelectors(ts: FwbTimestepMeta | undefined): void {
    this.elFieldSelect.innerHTML = '';
    this.elDeformField.innerHTML = '';
    this.elGlyphField.innerHTML = '';

    const solidOpt = document.createElement('option');
    solidOpt.value = '__solid__';
    solidOpt.textContent = 'Solid Geometry (No Field)';
    this.elFieldSelect.appendChild(solidOpt);

    if (!ts) return;

    const allFields = this.getCombinedFields(ts);
    const vectorFields: FwbFieldMeta[] = [];
    for (const f of allFields) {
      const opt = document.createElement('option');
      opt.value = f.name;
      const provTag = f.provenance === 'raw' ? f.association : `${f.association} · ${f.provenance}`;
      opt.textContent = `${f.name} [${provTag}]`;
      this.elFieldSelect.appendChild(opt);

      if (f.association === 'point' && f.numComponents >= 2 && f.numComponents <= 3) {
        vectorFields.push(f);
      }
    }

    if (!allFields.some((f) => f.name === this.activeFieldName)) {
      this.activeFieldName = chooseDefaultFieldName(allFields);
    }
    this.elFieldSelect.value = this.activeFieldName;
    this.populateComponentSelector();

    if (vectorFields.length === 0) {
      const noneOpt1 = document.createElement('option');
      noneOpt1.value = '';
      noneOpt1.textContent = 'None available';
      this.elDeformField.appendChild(noneOpt1);
      this.elGlyphField.appendChild(noneOpt1.cloneNode(true));
      this.deformFieldName = '';
      this.glyphFieldName = '';
      this.elDeformEnabled.disabled = true;
      this.elGlyphEnabled.disabled = true;
    } else {
      this.elDeformEnabled.disabled = false;
      this.elGlyphEnabled.disabled = false;
      for (const vf of vectorFields) {
        const opt = document.createElement('option');
        opt.value = vf.name;
        opt.textContent = vf.name;
        this.elDeformField.appendChild(opt);
        this.elGlyphField.appendChild(opt.cloneNode(true));
      }
      const disp = vectorFields.find((f) => /depl|disp|^u$/i.test(f.name)) ?? vectorFields[0];
      this.deformFieldName = disp.name;
      this.glyphFieldName = disp.name;
      this.elDeformField.value = disp.name;
      this.elGlyphField.value = disp.name;
    }
  }

  private populateComponentSelector(): void {
    this.elCompSelect.innerHTML = '';
    const ts = this.resolveStepData(this.activeStep)?.ts;
    const field = ts ? this.getCombinedFields(ts).find((f) => f.name === this.activeFieldName) : undefined;
    if (!field || field.numComponents <= 1) {
      const opt = document.createElement('option');
      opt.value = '0';
      opt.textContent = field?.componentNames[0] ?? 'Scalar';
      this.elCompSelect.appendChild(opt);
      this.activeComponent = '0';
      this.elCompSelect.disabled = true;
      return;
    }

    this.elCompSelect.disabled = false;
    const magOpt = document.createElement('option');
    magOpt.value = '__magnitude__';
    magOpt.textContent = 'Magnitude';
    this.elCompSelect.appendChild(magOpt);

    if (field.numComponents === 4 || field.numComponents === 6 || field.numComponents === 9) {
      const invariants: Array<[string, string]> = [
        ['__von_mises__', 'Von Mises (Computed)'],
        ['__principal_1__', 'Max Principal (σ1)'],
        ['__principal_2__', 'Mid Principal (σ2)'],
        ['__principal_3__', 'Min Principal (σ3)'],
        ['__hydrostatic__', 'Hydrostatic (σm)'],
        ['__triaxiality__', 'Triaxiality (η = σm/σeq)'],
      ];
      for (const [val, label] of invariants) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = label;
        this.elCompSelect.appendChild(opt);
      }
    }

    for (let i = 0; i < field.numComponents; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = field.componentNames[i] ?? `C${i}`;
      this.elCompSelect.appendChild(opt);
    }
    this.activeComponent = chooseDefaultComponent(field);
    this.elCompSelect.value = this.activeComponent;
  }

  private recomputeSmartDeformScale(): void {
    if (!this.payload || !this.deformFieldName) return;
    const ts = this.resolveStepData(this.activeStep)?.ts;
    const field = ts?.fields.find((f) => f.name === this.deformFieldName);
    if (!ts || !field) return;
    const b = ts.bounds;
    const diag = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
    const maxMag = field.magnitudeMax || 0;
    if (diag > 0 && maxMag > 0) {
      const suggested = Number(((0.12 * diag) / maxMag).toPrecision(2));
      this.deformScale = suggested;
      this.elDeformScale.value = String(suggested);
    }
  }

  private recomputeSmartGlyphScale(): void {
    if (!this.payload || !this.glyphFieldName) return;
    const ts = this.resolveStepData(this.activeStep)?.ts;
    const field = ts?.fields.find((f) => f.name === this.glyphFieldName);
    if (!ts || !field) return;
    const b = ts.bounds;
    const diag = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
    const maxMag = field.magnitudeMax || 0;
    if (diag > 0 && maxMag > 0) {
      const suggested = Number(((0.08 * diag) / maxMag).toPrecision(2));
      this.glyphScale = suggested;
      this.elGlyphScale.value = String(suggested);
    }
  }

  private resolveStepData(stepIdx: number): { payload: DecodedFwbPayload; ts: FwbTimestepMeta } | null {
    if (!this.payload) return null;
    const baseTs = this.payload.header.timesteps[stepIdx];
    if (!baseTs) return null;
    if (baseTs.metadata?.deferred === true) {
      const lazy = this.lazyStepPayloads.get(stepIdx);
      const lazyTs = lazy?.header.timesteps[0];
      return lazy && lazyTs ? { payload: lazy, ts: lazyTs } : null;
    }
    return { payload: this.payload, ts: baseTs };
  }

  private getCurrentStepTs(): { payload: DecodedFwbPayload; ts: FwbTimestepMeta } | null {
    if (this.sliceMode === 'volumeSlice' && this.slicePayload) {
      const ts = this.slicePayload.header.timesteps[0];
      if (ts) return { payload: this.slicePayload, ts };
    }
    return this.resolveStepData(this.activeStep);
  }

  private runCalculatorField(): void {
    const curStep = this.resolveStepData(this.activeStep);
    if (!curStep) return;
    const { payload: stepPayload, ts } = curStep;

    const expr = this.elCalcExpr.value.trim();
    const outName = this.elCalcName.value.trim() || `Calc_${this.customFields.length + 1}`;
    this.elCalcError.textContent = '';

    try {
      const pts = stepPayload.sliceFloat32(ts.pointsBuffer);
      const map = new Map<string, FieldLookupEntry>();
      for (const f of ts.fields) {
        map.set(f.name, { meta: f, raw: stepPayload.sliceFloat32(f.buffer) });
      }
      for (const cf of this.customFields) {
        map.set(cf.meta.name, { meta: cf.meta, raw: cf.data });
      }

      const res = evaluateCalculatorExpression(expr, pts, map);
      const [mn, mx] = arrayMinMax(res.values);
      const meta: FwbFieldMeta = {
        name: outName,
        association: res.association,
        numComponents: 1,
        componentNames: [outName],
        unit: '',
        provenance: 'derived',
        sourceName: expr,
        numTuples: res.values.length,
        min: mn,
        max: mx,
        magnitudeMin: mn,
        magnitudeMax: mx,
        buffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
      };

      this.customFields = this.customFields.filter((c) => c.meta.name !== outName);
      this.customFields.push({ meta, data: res.values });
      this.activeFieldName = outName;
      this.populateFieldSelectors(ts);
      this.applyActiveStep(false);
    } catch (err) {
      this.elCalcError.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  private getCellVertices(polys: Uint32Array, targetCellIdx: number): number[] {
    let ptr = 0;
    let c = 0;
    while (ptr < polys.length) {
      const n = polys[ptr++];
      if (c === targetCellIdx) {
        const verts: number[] = [];
        for (let k = 0; k < n && ptr + k < polys.length; k++) {
          verts.push(polys[ptr + k]);
        }
        return verts;
      }
      ptr += n;
      c++;
    }
    return [];
  }

  private syncGroupChipsUi(): void {
    const resetBtn = this.elGroupChips.querySelector<HTMLElement>('#btn-groups-all');
    if (resetBtn) resetBtn.classList.toggle('active', this.selectedGroupKeys.size === 0);
    this.elGroupChips.querySelectorAll<HTMLElement>('.fw-chip[data-group-key]').forEach((el) => {
      const key = el.dataset.groupKey ?? '';
      el.classList.toggle('active', this.selectedGroupKeys.has(key));
    });
    const cnt = this.selectedGroupKeys.size;
    this.elGroupsSummary.textContent = cnt === 0 ? 'All' : `${cnt} selected`;
    this.elBtnGroupsClear.classList.toggle('hidden', cnt === 0);
  }

  private filterGroupChipsDom(): void {
    const q = this.groupFilterText;
    this.elGroupChips.querySelectorAll<HTMLElement>('.fw-chip[data-search-text]').forEach((el) => {
      const txt = el.dataset.searchText ?? '';
      el.style.display = !q || txt.includes(q) ? '' : 'none';
    });
    this.elGroupChips.querySelectorAll<HTMLDetailsElement>('.fw-smesh-group-folder').forEach((det) => {
      const visible = Array.from(det.querySelectorAll<HTMLElement>('.fw-chip')).some(
        (c) => c.style.display !== 'none'
      );
      det.style.display = visible ? '' : 'none';
    });
  }

  private computeWarpedPoints(
    activePayload: DecodedFwbPayload,
    ts: FwbTimestepMeta,
    outBuf?: Float32Array
  ): Float32Array {
    const basePts = activePayload.sliceFloat32(ts.pointsBuffer);
    if (!this.deformEnabled || !this.deformFieldName) return basePts;
    const df = this.getCombinedFields(ts).find((f) => f.name === this.deformFieldName);
    if (!df || df.numTuples !== ts.numPoints) return basePts;
    const dArr = this.getFieldData(activePayload, df);
    const warped = outBuf && outBuf.length === basePts.length ? outBuf : new Float32Array(basePts.length);
    const nc = df.numComponents;
    const harmonicMult = this.warpHarmonicEnabled ? Math.sin(this.harmonicPhase) : 1.0;
    const effScale = this.deformScale * harmonicMult;
    for (let i = 0; i < ts.numPoints; i++) {
      warped[i * 3] = basePts[i * 3] + effScale * (dArr[i * nc] ?? 0);
      warped[i * 3 + 1] = basePts[i * 3 + 1] + effScale * (dArr[i * nc + 1] ?? 0);
      warped[i * 3 + 2] = basePts[i * 3 + 2] + effScale * (nc >= 3 ? dArr[i * nc + 2] ?? 0 : 0);
    }
    return warped;
  }

  private computeSelectedGroupMasks(
    activePayload: DecodedFwbPayload,
    ts: FwbTimestepMeta,
    polys: Uint32Array,
    isVolumeSlice: boolean
  ): {
    allowedCells: Set<number> | null;
    highlightedNodes: Set<number>;
    highlightedLineSegs: number[];
    interiorElementFallback: boolean;
  } {
    const highlightedNodes = new Set<number>();
    const highlightedLineSegs: number[] = [];
    if (this.selectedGroupKeys.size === 0) {
      return { allowedCells: null, highlightedNodes, highlightedLineSegs, interiorElementFallback: false };
    }

    let filterCellsActive = false;
    const allowedCells = new Set<number>();
    const fieldCache = new Map<string, Float32Array>();
    const getScalarField = (name: string): Float32Array | null => {
      if (fieldCache.has(name)) return fieldCache.get(name)!;
      const meta = ts.fields.find((f) => f.name === name);
      if (!meta) return null;
      const arr = this.getFieldData(activePayload, meta);
      fieldCache.set(name, arr);
      return arr;
    };

    const nodeSetForIsolation = new Set<number>();
    const fallbackElemNodes = new Set<number>();
    for (const key of this.selectedGroupKeys) {
      const g = this.groupMetaByKey.get(key);
      if (!g) continue;
      if (g.lineSegments && g.lineSegments.length > 0) {
        for (let i = 0; i < g.lineSegments.length; i++) highlightedLineSegs.push(g.lineSegments[i]);
      }
      if (g.nodeIndices && g.nodeIndices.length > 0) {
        for (const nid of g.nodeIndices) {
          if (g.kind === 'element') {
            fallbackElemNodes.add(nid);
          } else {
            highlightedNodes.add(nid);
            if (g.kind === 'node') nodeSetForIsolation.add(nid);
          }
        }
      } else if (g.kind === 'node' && g.fieldName) {
        const arr = getScalarField(g.fieldName);
        const fams = new Set(g.familyIds ?? (typeof g.familyId === 'number' ? [g.familyId] : []));
        if (arr && fams.size > 0) {
          for (let i = 0; i < arr.length; i++) {
            if (fams.has(Math.round(arr[i]))) {
              highlightedNodes.add(i);
              nodeSetForIsolation.add(i);
            }
          }
        }
      }

      if (g.kind === 'element' && !isVolumeSlice) {
        filterCellsActive = true;
        if (g.surfaceCellIndices && g.surfaceCellIndices.length > 0) {
          for (const ci of g.surfaceCellIndices) allowedCells.add(ci);
        } else if (g.fieldName) {
          const arr = getScalarField(g.fieldName);
          const fams = new Set(g.familyIds ?? (typeof g.familyId === 'number' ? [g.familyId] : []));
          if (arr && fams.size > 0) {
            for (let ci = 0; ci < arr.length; ci++) {
              if (fams.has(Math.round(arr[ci]))) allowedCells.add(ci);
            }
          }
        }
      }
    }

    if (!isVolumeSlice && this.isolateNodeGroupCells && nodeSetForIsolation.size > 0) {
      filterCellsActive = true;
      for (const ci of findSurfaceCellsTouchingNodes(polys, nodeSetForIsolation)) {
        allowedCells.add(ci);
      }
    }

    let interiorElementFallback = false;
    if (filterCellsActive && allowedCells.size === 0 && fallbackElemNodes.size > 0) {
      interiorElementFallback = true;
      for (const nid of fallbackElemNodes) highlightedNodes.add(nid);
    }

    return {
      allowedCells: filterCellsActive ? allowedCells : null,
      highlightedNodes,
      highlightedLineSegs,
      interiorElementFallback,
    };
  }

  private applyActiveStep(resetCameraFlag: boolean): void {
    if (!this.payload || this.webglFailed) return;
    const baseTs = this.payload.header.timesteps[this.activeStep];
    if (!baseTs) return;
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) {
      this.elTimeSlider.value = String(this.activeStep);
      this.elTimeLabel.textContent = `${baseTs.label} (${this.activeStep + 1}/${this.payload.header.timesteps.length}) [Loading...]`;
      if (!this.pendingTimesteps.has(this.activeStep)) {
        this.pendingTimesteps.add(this.activeStep);
        vscode.postMessage({ type: 'requestTimestep', timestepIndex: this.activeStep });
      }
      return;
    }
    const activePayload = stepCtx.payload;
    const ts = stepCtx.ts;
    const stepIdx = this.activeStep;
    const isVolumeSlice = activePayload === this.slicePayload;

    this.activeOriginalNodeIds =
      ts.originalNodeIdsBuffer && ts.originalNodeIdsBuffer.byteLength > 0
        ? activePayload.sliceUint32(ts.originalNodeIdsBuffer)
        : null;
    this.activeOriginalCellIds =
      ts.originalCellIdsBuffer && ts.originalCellIdsBuffer.byteLength > 0
        ? activePayload.sliceUint32(ts.originalCellIdsBuffer)
        : null;
    this.origNodeIdToIdx.clear();
    this.origCellIdToSrcCell.clear();

    const displayNodeCount = isVolumeSlice ? ts.numPoints : getTotalMeshNodeCount(ts);
    this.elStats.textContent = `${displayNodeCount.toLocaleString()} pts · ${ts.numSurfaceCells.toLocaleString()} surf · ${baseTs.numVolumeCells.toLocaleString()} vol`;
    this.elStats.title = isVolumeSlice
      ? `Volumetric slice: ${ts.numPoints.toLocaleString()} slice vertices (${getTotalMeshNodeCount(baseTs).toLocaleString()} total model nodes)`
      : displayNodeCount > ts.numPoints
        ? `Total mesh nodes: ${displayNodeCount.toLocaleString()} (${ts.numPoints.toLocaleString()} exterior surface nodes rendered)`
        : `Total mesh nodes: ${displayNodeCount.toLocaleString()}`;
    this.elTimeSlider.value = String(this.activeStep);
    this.elTimeLabel.textContent = `${baseTs.label} (${this.activeStep + 1}/${this.payload.header.timesteps.length})`;

    let renderPts = this.computeWarpedPoints(activePayload, ts);
    const groupBaseCtx = isVolumeSlice ? this.resolveStepData(this.activeStep) ?? stepCtx : stepCtx;
    const groupRenderPts = isVolumeSlice ? this.computeWarpedPoints(groupBaseCtx.payload, groupBaseCtx.ts) : renderPts;

    let polys = activePayload.sliceUint32(ts.polysBuffer);
    this.activeCellToSourceCell = null;
    const lines = activePayload.sliceUint32(ts.linesBuffer);

    const groupMasks = this.computeSelectedGroupMasks(groupBaseCtx.payload, groupBaseCtx.ts, polys, isVolumeSlice);
    const activeField = this.getCombinedFields(ts).find((f) => f.name === this.activeFieldName);
    this.activeFieldMeta = activeField ?? null;
    let scalars: Float32Array = new Float32Array(0);
    let assoc: FieldAssociation = 'point';

    if (activeField) {
      const rawData = this.getFieldData(activePayload, activeField);
      scalars = computeScalarArray(activeField, rawData, this.activeComponent);
      assoc = activeField.association;
    }

    // Update live Physical Group Integral Bar using undeformed base-mesh geometry (physically invariant to warp scale & volume slice)
    if (this.selectedGroupKeys.size > 0) {
      const basePtsForInt = groupBaseCtx.payload.sliceFloat32(groupBaseCtx.ts.pointsBuffer);
      const basePolysForInt = groupBaseCtx.payload.sliceUint32(groupBaseCtx.ts.polysBuffer);
      const baseFields = this.getCombinedFields(groupBaseCtx.ts);
      const baseActiveField = baseFields.find((f) => f.name === this.activeFieldName);
      const baseScalars =
        !isVolumeSlice
          ? scalars
          : baseActiveField
            ? computeScalarArray(baseActiveField, this.getFieldData(groupBaseCtx.payload, baseActiveField), this.activeComponent)
            : new Float32Array(0);
      const baseAssoc: FieldAssociation = baseActiveField?.association ?? assoc;

      const isExtensiveVec = (name: string) => /FORC|RF|REAC|FLUX|MOMENT/i.test(name);
      const vecField =
        baseActiveField &&
        (baseActiveField.numComponents === 2 || baseActiveField.numComponents === 3) &&
        baseActiveField.association === 'point'
          ? baseActiveField
          : baseFields.find(
              (f) =>
                f.association === 'point' &&
                (f.numComponents === 2 || f.numComponents === 3) &&
                isExtensiveVec(f.name)
            ) ??
            baseFields.find(
              (f) =>
                f.association === 'point' &&
                (f.numComponents === 2 || f.numComponents === 3) &&
                /DEPL|DISP|^U$/i.test(f.name)
            );
      const vecData = vecField ? this.getFieldData(groupBaseCtx.payload, vecField) : undefined;
      const gInt = computeGroupSurfaceIntegral(
        basePtsForInt,
        basePolysForInt,
        isVolumeSlice ? null : groupMasks.allowedCells,
        groupMasks.highlightedNodes,
        baseScalars,
        baseAssoc,
        vecData,
        vecField?.numComponents ?? 0
      );
      const linesHtml: string[] = [];
      if (gInt.cellCount > 0) {
        linesHtml.push(`<strong>Area:</strong> ${formatNum(gInt.surfaceArea)} (${gInt.cellCount} faces · ${gInt.nodeCount} nodes)`);
      } else {
        linesHtml.push(`<strong>Selected:</strong> ${gInt.nodeCount} nodes`);
      }
      if (gInt.scalarMean !== null && gInt.scalarMin !== null && gInt.scalarMax !== null) {
        const intPart = gInt.surfaceIntegral !== null ? ` · ∫dA=${formatNum(gInt.surfaceIntegral)}` : '';
        linesHtml.push(
          `<strong>${this.escapeHtml(baseActiveField?.name ?? 'Scalar')}:</strong> Mean=${formatNum(gInt.scalarMean)} [${formatNum(gInt.scalarMin)} .. ${formatNum(gInt.scalarMax)}]${intPart}`
        );
      }
      if (gInt.vectorSum && gInt.vectorSumMag !== null && vecField) {
        if (isExtensiveVec(vecField.name)) {
          linesHtml.push(
            `<strong>Σ${this.escapeHtml(vecField.name)}:</strong> (${gInt.vectorSum.map((v) => formatNum(v)).join(', ')}) |Σ|=${formatNum(gInt.vectorSumMag)}`
          );
        } else if (gInt.nodeCount > 0) {
          const meanVec = gInt.vectorSum.map((v) => v / gInt.nodeCount);
          linesHtml.push(
            `<strong>Mean ${this.escapeHtml(vecField.name)}:</strong> (${meanVec.map((v) => formatNum(v)).join(', ')})`
          );
        }
      }
      this.elGroupIntegralBar.innerHTML = linesHtml.join('<br/>');
      this.elGroupIntegralBar.classList.remove('hidden');
    } else {
      this.elGroupIntegralBar.classList.add('hidden');
    }

    const needCellFilter = groupMasks.allowedCells !== null || (this.thresholdEnabled && Boolean(activeField));
    if (needCellFilter && polys.length > 0) {
      const threshSpec =
        this.thresholdEnabled && activeField && scalars.length > 0
          ? { scalars, association: assoc, minVal: this.threshMin, maxVal: this.threshMax }
          : null;
      const filtered = filterPolys(polys, groupMasks.allowedCells, threshSpec);
      polys = filtered.filteredPolys;
      this.activeCellToSourceCell = Uint32Array.from(filtered.keptCellIndices);
      if (activeField && assoc !== 'point') {
        const filteredScalars = new Float32Array(filtered.keptCellIndices.length);
        for (let i = 0; i < filtered.keptCellIndices.length; i++) {
          filteredScalars[i] = scalars[filtered.keptCellIndices[i]];
        }
        scalars = filteredScalars;
      }
    }

    // Update 3D highlighted Node & 1D Line Group overlays (following deformed coordinates even in Volume Slice)
    if (groupMasks.highlightedNodes.size > 0 && groupRenderPts.length > 0) {
      const nodeVerts = new Uint32Array(groupMasks.highlightedNodes.size * 2);
      let vp = 0;
      for (const nid of groupMasks.highlightedNodes) {
        if (nid * 3 + 2 < groupRenderPts.length) {
          nodeVerts[vp++] = 1;
          nodeVerts[vp++] = nid;
        }
      }
      const gpPts = vtkPoints.newInstance();
      gpPts.setData(groupRenderPts, 3);
      this.groupNodesPolyData.setPoints(gpPts);
      const gpV = vtkCellArray.newInstance();
      gpV.setData(nodeVerts.subarray(0, vp));
      this.groupNodesPolyData.setVerts(gpV);
      this.groupNodesPolyData.modified();
      this.groupNodesActor.setVisibility(vp > 0);
    } else {
      this.groupNodesActor.setVisibility(false);
    }

    if (groupMasks.highlightedLineSegs.length > 0 && groupRenderPts.length > 0) {
      const nPts = Math.floor(groupRenderPts.length / 3);
      const srcSegs = groupMasks.highlightedLineSegs;
      const validSegs = new Uint32Array(srcSegs.length);
      let outLen = 0;
      let ptr = 0;
      while (ptr < srcSegs.length) {
        const cnt = srcSegs[ptr];
        if (cnt <= 0 || ptr + cnt >= srcSegs.length) break;
        let ok = true;
        for (let k = 1; k <= cnt; k++) {
          if (srcSegs[ptr + k] < 0 || srcSegs[ptr + k] >= nPts) {
            ok = false;
            break;
          }
        }
        if (ok) {
          for (let k = 0; k <= cnt; k++) validSegs[outLen++] = srcSegs[ptr + k];
        }
        ptr += 1 + cnt;
      }
      if (outLen > 0) {
        const glPts = vtkPoints.newInstance();
        glPts.setData(groupRenderPts, 3);
        this.groupLinesPolyData.setPoints(glPts);
        const glArr = vtkCellArray.newInstance();
        glArr.setData(validSegs.subarray(0, outLen));
        this.groupLinesPolyData.setLines(glArr);
        this.groupLinesPolyData.modified();
        this.groupLinesActor.setVisibility(true);
      } else {
        this.groupLinesActor.setVisibility(false);
      }
    } else {
      this.groupLinesActor.setVisibility(false);
    }

    // Topology diagnostics cached by connectivity key; skip eager pass on 50k+ meshes unless Free Edges is toggled on
    const isSlicedContext =
      activePayload === this.slicePayload || this.sliceMode === 'clip' || this.sliceMode === 'slice';
    const topoKey = `${activePayload === this.slicePayload ? 'slice' : 'main'}:${stepIdx}:${this.selectedGroupKeys.size}:${this.thresholdEnabled ? `${this.threshMin}_${this.threshMax}` : 'full'}:${polys.length}:${ts.numSurfaceCells}`;
    const shouldComputeTopo = this.freeEdgesEnabled || ts.numSurfaceCells < 50000;
    if (shouldComputeTopo) {
      let topo = this.cachedTopoKey === topoKey ? this.cachedTopoResult : null;
      const topoDirty = topo === null;
      if (!topo) {
        topo = computeSurfaceTopologyDiagnostics(renderPts, polys);
        this.cachedTopoKey = topoKey;
        this.cachedTopoResult = topo;
      }
      if (topo.freeEdgeLines.length > 0 && (this.freeEdgesEnabled || topoDirty)) {
        const fePts = vtkPoints.newInstance();
        fePts.setData(renderPts, 3);
        this.freeEdgesPolyData.setPoints(fePts);
        if (topoDirty || this.freeEdgesPolyData.getNumberOfLines() === 0) {
          const feLines = vtkCellArray.newInstance();
          feLines.setData(topo.freeEdgeLines);
          this.freeEdgesPolyData.setLines(feLines);
        }
        this.freeEdgesPolyData.modified();
      } else if (topoDirty && topo.freeEdgeLines.length === 0) {
        this.freeEdgesPolyData.setPoints(vtkPoints.newInstance());
        this.freeEdgesPolyData.setLines(vtkCellArray.newInstance());
        this.freeEdgesPolyData.modified();
      }
      this.freeEdgesActor.setVisibility(this.freeEdgesEnabled && topo.freeEdgeLines.length > 0);
      if (groupMasks.interiorElementFallback) {
        this.elTopoStatus.textContent = 'Interior Vol Set (Slice to inspect)';
        this.elTopoStatus.className = 'fw-status-badge';
      } else if (isSlicedContext || groupMasks.allowedCells !== null) {
        this.elTopoStatus.textContent = isSlicedContext ? 'Slice/Clip Active' : 'Subset Isolated';
        this.elTopoStatus.className = 'fw-status-badge';
      } else if (topo.totalBoundaryEdges === 0) {
        this.elTopoStatus.textContent = '1D/Pts Only';
        this.elTopoStatus.className = 'fw-status-badge';
      } else if (topo.isWatertight) {
        this.elTopoStatus.textContent = 'Watertight Closed';
        this.elTopoStatus.className = 'fw-status-badge ok';
      } else {
        const nmPart = topo.nonManifoldEdgeCount > 0 ? ` · NM: ${topo.nonManifoldEdgeCount}` : '';
        this.elTopoStatus.textContent = `Free Edges: ${topo.freeEdgeCount}${nmPart}`;
        this.elTopoStatus.className = 'fw-status-badge warn';
      }
    } else {
      if (this.cachedTopoKey !== topoKey) {
        this.cachedTopoKey = null;
        this.cachedTopoResult = null;
      }
      this.freeEdgesActor.setVisibility(false);
      this.elTopoStatus.textContent = 'On Demand (50k+)';
      this.elTopoStatus.className = 'fw-status-badge';
    }

    this.preShrinkRenderPoints = renderPts;
    this.preShrinkRenderPolys = polys;

    if (this.shrinkFactor < 0.9999 && polys.length > 0) {
      const shrunk = buildShrunkPolysAndPoints(
        renderPts,
        polys,
        scalars.length > 0 ? scalars : null,
        assoc,
        this.shrinkFactor
      );
      renderPts = shrunk.points;
      polys = shrunk.polys;
      if (shrunk.scalars) scalars = shrunk.scalars;
    }

    this.activeRenderPoints = renderPts;
    this.activeRenderPolys = polys;
    this.activeRenderScalars = scalars;
    this.activeRenderAssoc = assoc;

    const ptsObj = vtkPoints.newInstance();
    ptsObj.setData(renderPts, 3);
    this.polyData.setPoints(ptsObj);

    const polyCellArr = vtkCellArray.newInstance();
    polyCellArr.setData(polys);
    this.polyData.setPolys(polyCellArr);

    const lineCellArr = vtkCellArray.newInstance();
    lineCellArr.setData(lines);
    this.polyData.setLines(lineCellArr);

    // Sync CAD Curves / 1D wireframe overlay actor
    const cadPtsObj = vtkPoints.newInstance();
    cadPtsObj.setData(renderPts, 3);
    this.cadLinesPolyData.setPoints(cadPtsObj);
    const cadLineArr = vtkCellArray.newInstance();
    cadLineArr.setData(lines);
    this.cadLinesPolyData.setLines(cadLineArr);
    this.cadLinesPolyData.modified();
    this.cadLinesActor.setVisibility(this.showCadCurves && lines.length > 0);

    this.polyData.getPointData().setScalars(null as unknown as ReturnType<typeof vtkDataArray.newInstance>);
    this.polyData.getCellData().setScalars(null as unknown as ReturnType<typeof vtkDataArray.newInstance>);

    if (!activeField || scalars.length === 0) {
      this.mapper.setScalarVisibility(false);
      this.actor.getProperty().setColor(0.55, 0.72, 0.88);
      this.elColorbar.classList.add('hidden');
    } else {
      const da = vtkDataArray.newInstance({
        name: activeField.name,
        values: scalars,
        numberOfComponents: 1,
      });

      if (assoc === 'point') {
        this.polyData.getPointData().setScalars(da);
        this.mapper.setScalarMode(ScalarMode.USE_POINT_DATA);
      } else {
        this.polyData.getCellData().setScalars(da);
        this.mapper.setScalarMode(ScalarMode.USE_CELL_DATA);
      }

      this.mapper.setColorMode(ColorMode.MAP_SCALARS);
      this.mapper.setScalarVisibility(true);
      this.updateLutOnly(false);
    }

    this.minMaxWorldPts =
      this.minMaxPinsEnabled && activeField && scalars.length > 0
        ? computeMinMaxLocations(renderPts, polys, scalars, assoc)
        : null;

    this.polyData.modified();
    this.updateSmeshInfoTable(ts);
    const qualAcc = document.getElementById('acc-smesh-quality') as HTMLDetailsElement | null;
    if (qualAcc?.open || this.activeQualityMetric !== 'off') {
      this.updateSmeshQualityTable();
    }
    if (this.activeQualityMetric !== 'off') {
      this.applySmeshQualityColoring(false);
    }
    this.updateUndeformedGhostGeometry(activePayload, ts, polys);
    this.outlineFilter.update();
    this.applyRepresentation();
    this.applySlicePipeline();
    this.updateGlyphPipeline();
    this.updateElgaCloudPipeline();
    if (this.plotLineEnabled) this.updatePlotOverLine();
    if (this.tableVisible) this.renderExtremeTable();
    if (this.compareVisible && this.comparePayload) this.renderCompareView();

    if (resetCameraFlag) {
      this.resetCamera();
    } else {
      this.renderViewport();
    }
    this.renderIdNumberingOverlay();
    this.updateMinMaxPinsScreenPos();
  }

  private persistViewerPrefs(): void {
    vscode.postMessage({
      type: 'saveViewerPrefs',
      prefs: {
        mousePreset: this.mousePreset,
        bgMode: this.bgMode,
        colormapName: this.colormapName,
        colorBands: this.colorBands,
        representationMode: this.representationMode,
      },
    });
  }

  private applyViewerPrefs(prefs: import('../types/fem.js').ViewerPreferences): void {
    if (prefs.mousePreset && ['paraview', 'gmsh', 'abaqus', 'macTrackpad'].includes(prefs.mousePreset)) {
      this.elMousePreset.value = prefs.mousePreset;
      this.applyMousePreset(prefs.mousePreset);
    }
    if (prefs.bgMode && ['slate', 'light', 'navy'].includes(prefs.bgMode)) {
      this.bgMode = prefs.bgMode;
      const selBg = document.getElementById('sel-bg') as HTMLSelectElement | null;
      if (selBg) selBg.value = prefs.bgMode;
      this.applyBackgroundMode();
    }
    if (prefs.colormapName && Array.from(this.elCmapSelect.options).some((o) => o.value === prefs.colormapName)) {
      this.colormapName = prefs.colormapName;
      this.elCmapSelect.value = prefs.colormapName;
    }
    if (typeof prefs.colorBands === 'number' && [8, 12, 16, 256].includes(prefs.colorBands)) {
      this.colorBands = prefs.colorBands;
      this.elCmapBands.value = String(prefs.colorBands);
    }
    if (
      prefs.representationMode &&
      ['surface', 'surfaceEdges', 'wireframe', 'points'].includes(prefs.representationMode)
    ) {
      this.representationMode = prefs.representationMode;
      const selRepr = document.getElementById('sel-repr') as HTMLSelectElement | null;
      if (selRepr) selRepr.value = prefs.representationMode;
      this.applyRepresentation();
    }
    if (this.payload) {
      this.updateLutOnly();
    }
  }

  /**
   * Fast-path LUT & Colorbar update (< 2 ms): single source of truth for LUT/range/colorbar
   * without rebuilding geometry, masks, or stress invariants.
   */
  private updateLutOnly(shouldRender = true): void {
    if (!this.payload || this.webglFailed) return;
    const activeField = this.activeFieldMeta;
    const scalars = this.activeRenderScalars;
    if (!activeField || scalars.length === 0) {
      if (shouldRender) this.renderViewport();
      return;
    }

    const [stepMin, stepMax] = arrayMinMax(scalars);
    const [dataMin, dataMax] =
      this.globalRangeLocked && this.activeQualityMetric === 'off'
        ? this.computeGlobalScalarRange(activeField.name, this.activeComponent)
        : [stepMin, stepMax];
    let minVal = this.autoRange ? dataMin : this.customMin;
    let maxVal = this.autoRange ? dataMax : this.customMax;
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
      minVal = dataMin;
      maxVal = dataMax;
    }
    if (this.yieldClampEnabled) {
      maxVal = this.yieldLimit;
      if (minVal >= maxVal) {
        minVal = maxVal - Math.max(1e-6, Math.abs(maxVal) * 0.1 || 1);
      }
    }
    if (this.colorScale === 'log10') {
      if (minVal <= 0) minVal = Math.max(1e-6 * Math.abs(maxVal || 1), 1e-12);
      if (maxVal <= minVal) maxVal = minVal * 10;
    }
    if (this.autoRange) {
      this.elRangeMin.value = formatNum(minVal);
      this.elRangeMax.value = formatNum(maxVal);
    }

    const customPreset = getCustomColormapPreset(this.colormapName);
    const preset = customPreset ?? vtkColorMaps.getPresetByName(this.colormapName);
    if (preset) {
      this.lut.applyColorMap(preset as never);
    }
    this.lut.setScale(this.colorScale === 'log10' ? LutScale.LOG10 : LutScale.LINEAR);
    if (this.colorBands < 256) {
      this.lut.setDiscretize(true);
      this.lut.setNumberOfValues(this.colorBands);
    } else {
      this.lut.setDiscretize(false);
      this.lut.setNumberOfValues(256);
    }
    this.lut.setUseAboveRangeColor(this.yieldClampEnabled);
    if (this.yieldClampEnabled) {
      this.lut.setAboveRangeColor(0.94, 0.14, 0.14, 1.0);
    }
    this.lut.setMappingRange(minVal, maxVal);
    this.lut.updateRange();

    this.mapper.setScalarRange(minVal, maxVal);
    this.updateColorbar(activeField, minVal, maxVal);
    if (shouldRender) {
      if (this.compareVisible && this.comparePayload) this.renderCompareView();
      this.renderViewport();
    }
  }

  /**
   * Fast-path in-place Warp points update for smooth 60 FPS modal animation & scale tuning.
   * Reuses warpPtsScratch (zero per-frame Float32Array allocation) and toggles ghost visibility in O(1).
   */
  private updateWarpPointsOnly(): void {
    if (!this.payload || this.webglFailed) return;
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;
    if (
      this.shrinkFactor < 0.9999 ||
      this.sliceMode !== 'off' ||
      this.glyphEnabled ||
      this.freeEdgesEnabled ||
      this.selectedGroupKeys.size > 0 ||
      this.minMaxPinsEnabled ||
      this.plotLineEnabled ||
      stepCtx.payload === this.slicePayload
    ) {
      this.applyActiveStep(false);
      return;
    }

    const baseLen = stepCtx.ts.numPoints * 3;
    if (!this.warpPtsScratch || this.warpPtsScratch.length !== baseLen) {
      this.warpPtsScratch = new Float32Array(baseLen);
    }
    const renderPts = this.computeWarpedPoints(stepCtx.payload, stepCtx.ts, this.warpPtsScratch);
    const ptsObj = this.polyData.getPoints();
    if (!ptsObj || ptsObj.getNumberOfPoints() * 3 !== renderPts.length) {
      this.applyActiveStep(false);
      return;
    }
    this.activeRenderPoints = renderPts;
    this.preShrinkRenderPoints = renderPts;
    ptsObj.setData(renderPts, 3);
    ptsObj.modified();
    this.polyData.modified();
    if (this.cadLinesActor.getVisibility()) {
      const cadPts = this.cadLinesPolyData.getPoints();
      if (cadPts && cadPts.getNumberOfPoints() * 3 === renderPts.length) {
        cadPts.setData(renderPts, 3);
        cadPts.modified();
        this.cadLinesPolyData.modified();
      }
    }
    if (this.outlineEnabled) this.outlineFilter.update();
    if (this.undeformedGhostEnabled && this.deformEnabled && this.ghostGeomKey === null) {
      this.updateUndeformedGhostGeometry(stepCtx.payload, stepCtx.ts, this.activeRenderPolys);
    } else {
      this.ghostActor.setVisibility(this.undeformedGhostEnabled && this.deformEnabled && this.ghostGeomKey !== null);
    }
    this.renderViewport();
    this.renderIdNumberingOverlay();
  }

  private updateUndeformedGhostGeometry(
    activePayload: DecodedFwbPayload,
    ts: FwbTimestepMeta,
    polys: Uint32Array
  ): void {
    if (!this.undeformedGhostEnabled || !this.deformEnabled || polys.length === 0) {
      this.ghostActor.setVisibility(false);
      return;
    }
    const key = `${this.loadedSourcePath ?? ''}:${this.activeStep}:${ts.numPoints}:${polys.length}`;
    if (this.ghostGeomKey !== key) {
      const basePts = activePayload.sliceFloat32(ts.pointsBuffer);
      const gp = vtkPoints.newInstance();
      gp.setData(basePts, 3);
      this.ghostPolyData.setPoints(gp);
      const gPolys = vtkCellArray.newInstance();
      gPolys.setData(polys);
      this.ghostPolyData.setPolys(gPolys);
      this.ghostPolyData.modified();
      this.ghostGeomKey = key;
    }
    this.ghostActor.setVisibility(true);
  }

  private updateUndeformedGhostVisibility(): void {
    const stepCtx = this.getCurrentStepTs();
    if (!this.undeformedGhostEnabled || !this.deformEnabled || !stepCtx) {
      this.ghostActor.setVisibility(false);
      return;
    }
    this.updateUndeformedGhostGeometry(stepCtx.payload, stepCtx.ts, this.activeRenderPolys);
  }

  private updateGlyphPipeline(): void {
    const stepCtx = this.getCurrentStepTs();
    if (!this.glyphEnabled || !stepCtx || !this.glyphFieldName) {
      this.glyphActor.setVisibility(false);
      this.renderViewport();
      return;
    }

    const { payload: activePayload, ts } = stepCtx;
    const vf = this.getCombinedFields(ts).find((f) => f.name === this.glyphFieldName);
    if (!vf || vf.numComponents < 2) {
      this.glyphActor.setVisibility(false);
      return;
    }

    const vecRaw = this.getFieldData(activePayload, vf);
    const pts = this.activeRenderPoints;
    const stride = Math.max(1, this.glyphStride);
    const subPts: number[] = [];
    const subVecs: number[] = [];
    const subMags: number[] = [];
    const nc = vf.numComponents;

    for (let i = 0; i < ts.numPoints; i += stride) {
      const vx = vecRaw[i * nc] ?? 0;
      const vy = vecRaw[i * nc + 1] ?? 0;
      const vz = nc >= 3 ? vecRaw[i * nc + 2] ?? 0 : 0;
      const mag = Math.hypot(vx, vy, vz);
      if (mag === 0) continue;
      subPts.push(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
      subVecs.push(vx, vy, vz);
      subMags.push(mag);
    }

    const gp = vtkPoints.newInstance();
    gp.setData(Float32Array.from(subPts), 3);
    this.glyphPolyData.setPoints(gp);
    const vecArr = vtkDataArray.newInstance({
      name: 'vectors',
      values: Float32Array.from(subVecs),
      numberOfComponents: 3,
    });
    const magArr = vtkDataArray.newInstance({
      name: 'mag',
      values: Float32Array.from(subMags),
      numberOfComponents: 1,
    });
    this.glyphPolyData.getPointData().addArray(vecArr);
    this.glyphPolyData.getPointData().setScalars(magArr);
    this.glyphPolyData.modified();

    this.glyphMapper.setScaleFactor(this.glyphScale);
    this.glyphActor.setVisibility(true);
    this.renderViewport();
  }

  private updatePlotOverLine(): void {
    if (this.activeRenderPoints.length === 0 || this.activeRenderScalars.length === 0) {
      this.lastAsmeScl = null;
      this.elAsmeSclBar.classList.add('hidden');
      this.elChartSvg.innerHTML = '';
      this.elChartTitle.textContent = 'Plot Over Line (select a scalar/vector field)';
      return;
    }

    const b = this.polyData.getBounds();
    const cx = 0.5 * (b[0] + b[1]);
    const cy = 0.5 * (b[2] + b[3]);
    const cz = 0.5 * (b[4] + b[5]);

    let p0: [number, number, number];
    let p1: [number, number, number];
    if (this.plotAxis === 'overTime') {
      this.lastAsmeScl = null;
      this.elAsmeSclBar.classList.add('hidden');
      this.renderPlotOverTime();
      return;
    }
    if (this.plotAxis === 'picked') {
      if (this.pickedLinePts.length < 2) {
        this.lastAsmeScl = null;
        this.elAsmeSclBar.classList.add('hidden');
        this.elChartSvg.innerHTML = '';
        this.elChartTitle.textContent = 'Plot Over Line (Click Point A then Point B on 3D mesh)';
        return;
      }
      p0 = this.pickedLinePts[0];
      p1 = this.pickedLinePts[1];
    } else {
      p0 = this.plotAxis === 'x' ? [b[0], cy, cz] : this.plotAxis === 'y' ? [cx, b[2], cz] : [cx, cy, b[4]];
      p1 = this.plotAxis === 'x' ? [b[1], cy, cz] : this.plotAxis === 'y' ? [cx, b[3], cz] : [cx, cy, b[5]];
    }

    const modelDiag = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
    const voidCutoff = modelDiag > 0 ? 0.2 * modelDiag : undefined;

    const samples = sampleScalarAlongLine(
      this.activeRenderPoints,
      this.activeRenderPolys,
      this.activeRenderScalars,
      this.activeRenderAssoc,
      p0,
      p1,
      64,
      voidCutoff
    );
    this.lastLineSamples = samples;
    if (samples.length === 0) {
      this.lastAsmeScl = null;
      this.elAsmeSclBar.classList.add('hidden');
      return;
    }

    const maxS = samples[samples.length - 1].s || 1;
    this.elChartTitle.textContent =
      this.plotAxis === 'picked'
        ? `Plot Over Line (${this.activeFieldName} along picked A → B, len=${formatNum(maxS)})`
        : `Plot Over Line (${this.activeFieldName} along ${this.plotAxis.toUpperCase()} centerline)`;

    let scl: AsmeLinearizationResult | null = null;
    let sclLabel = '';
    if (this.asmeSclEnabled) {
      const af = this.activeFieldMeta;
      const isTensorField = Boolean(af && (af.numComponents === 4 || af.numComponents === 6 || af.numComponents === 9));
      const curCtx = this.getCurrentStepTs();
      if (af && isTensorField && curCtx) {
        let rawTensor = this.getFieldData(curCtx.payload, af);
        if (this.activeRenderAssoc !== 'point' && this.activeCellToSourceCell) {
          const nc = af.numComponents;
          const remapped = new Float32Array(this.activeCellToSourceCell.length * nc);
          for (let i = 0; i < this.activeCellToSourceCell.length; i++) {
            const srcCell = this.activeCellToSourceCell[i];
            const srcOff = srcCell * nc;
            if (srcOff + nc <= rawTensor.length) {
              remapped.set(rawTensor.subarray(srcOff, srcOff + nc), i * nc);
            }
          }
          rawTensor = remapped;
        }
        const tSamples = sampleTensorAlongLine(
          this.activeRenderPoints,
          this.activeRenderPolys,
          rawTensor,
          af.numComponents,
          af.componentNames,
          this.activeRenderAssoc,
          p0,
          p1,
          64,
          voidCutoff
        );
        const tScl = computeAsmeTensorStressLinearization(tSamples);
        if (tScl) {
          scl = tScl;
          sclLabel = `ASME SCL [6-Tensor] (t=${formatNum(tScl.thickness)}): Pm=${formatNum(tScl.membrane)} | Pb=${formatNum(tScl.bending)} | Max|Pm+Pb|=${formatNum(tScl.pmPlusPbMax)} | Tresca=${formatNum(tScl.trescaPmPlusPbMax)} | Peak(A/B)=${formatNum(tScl.peakStart)} / ${formatNum(tScl.peakEnd)}`;
        }
      }
      if (!scl) {
        scl = computeAsmeStressLinearization(samples);
        if (scl) {
          sclLabel = `ASME SCL [scalar approx] (t=${formatNum(scl.thickness)}): Pm=${formatNum(scl.membrane)} | Pb=${formatNum(scl.bending)} | Max|Pm+Pb|=${formatNum(scl.pmPlusPbMax)} | Peak(A/B)=${formatNum(scl.peakStart)} / ${formatNum(scl.peakEnd)}`;
        }
      }
    }
    this.lastAsmeScl = scl;
    if (scl) {
      this.elAsmeSclBar.classList.remove('hidden');
      this.elAsmeSclBar.textContent = sclLabel;
    } else {
      this.elAsmeSclBar.classList.add('hidden');
    }
    this.elChartSvg.innerHTML = renderLineProfileSvg(samples, formatNum, scl);
  }

  private updateColorbar(field: FwbFieldMeta, minVal: number, maxVal: number): void {
    this.elColorbar.classList.remove('hidden');
    const compLabel =
      field.numComponents === 1
        ? ''
        : this.activeComponent === '__magnitude__'
          ? ' |Mag|'
          : this.activeComponent === '__von_mises__'
            ? ' (VM)'
            : this.activeComponent === '__principal_1__'
              ? ' (σ1)'
              : this.activeComponent === '__principal_2__'
                ? ' (σ2)'
                : this.activeComponent === '__principal_3__'
                  ? ' (σ3)'
                  : this.activeComponent === '__hydrostatic__'
                    ? ' (σm)'
                    : this.activeComponent === '__triaxiality__'
                      ? ' (η)'
                      : ` [${field.componentNames[parseInt(this.activeComponent, 10) || 0] ?? this.activeComponent}]`;
    const unitLabel = this.colorUnit || field.unit || '';
    this.elColorbarTitle.textContent = `${field.name}${compLabel}`;
    this.elColorbarSub.textContent = `${field.association}${field.provenance !== 'raw' ? ` · ${field.provenance}` : ''}${unitLabel ? ` (${unitLabel})` : ''}${this.colorScale === 'log10' ? ' · Log10' : ''}${this.colorBands < 256 ? ` · ${this.colorBands} bands` : ''}`;
    this.elTickMax.textContent = this.yieldClampEnabled ? `≥${formatNum(maxVal)} (Re)` : formatNum(maxVal);
    this.elTickMid.textContent =
      this.colorScale === 'log10'
        ? formatNum(Math.sqrt(Math.max(1e-12, minVal * maxVal)))
        : formatNum(0.5 * (minVal + maxVal));
    this.elTickMin.textContent = formatNum(minVal);

    const ctx = this.elColorbarCanvas.getContext('2d');
    if (!ctx) return;
    const h = this.elColorbarCanvas.height;
    const w = this.elColorbarCanvas.width;
    const rgb = [0, 0, 0];
    const bands = this.colorBands;
    for (let y = 0; y < h; y++) {
      if (this.yieldClampEnabled && y < 7) {
        ctx.fillStyle = 'rgb(240, 36, 36)';
        ctx.fillRect(0, y, w, 1);
        continue;
      }
      let t = 1 - y / Math.max(1, h - 1);
      if (bands < 256) {
        t = (Math.floor(Math.min(0.9999, t) * bands) + 0.5) / bands;
      }
      const v =
        this.colorScale === 'log10' && minVal > 0 && maxVal > minVal
          ? minVal * Math.pow(maxVal / minVal, t)
          : minVal + t * (maxVal - minVal);
      this.lut.getColor(v, rgb);
      ctx.fillStyle = `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
      ctx.fillRect(0, y, w, 1);
    }
  }

  private applyRepresentation(): void {
    const prop = this.actor.getProperty();
    if (this.representationMode === 'surface') {
      prop.setRepresentation(Representation.SURFACE);
      prop.setEdgeVisibility(false);
    } else if (this.representationMode === 'surfaceEdges') {
      prop.setRepresentation(Representation.SURFACE);
      prop.setEdgeVisibility(true);
    } else if (this.representationMode === 'wireframe') {
      prop.setRepresentation(Representation.WIREFRAME);
      prop.setEdgeVisibility(false);
    } else {
      prop.setRepresentation(Representation.POINTS);
      prop.setEdgeVisibility(false);
    }
    prop.setOpacity(this.opacity);
    document.querySelectorAll<HTMLElement>('.smesh-repr-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.repr === this.representationMode);
    });
    this.renderViewport();
  }

  private applySlicePipeline(): void {
    const showPreview = this.slicePreviewEnabled && this.sliceMode !== 'off';
    const bounds = this.polyData.getBounds();
    const geom = computeSlicePlaneGeometry(bounds, this.sliceNormal, this.slicePercent, this.sliceFlip);
    if (showPreview && bounds[1] >= bounds[0]) {
      this.slicePlaneSource.setOrigin(geom.quadOrigin[0], geom.quadOrigin[1], geom.quadOrigin[2]);
      this.slicePlaneSource.setPoint1(geom.quadPoint1[0], geom.quadPoint1[1], geom.quadPoint1[2]);
      this.slicePlaneSource.setPoint2(geom.quadPoint2[0], geom.quadPoint2[1], geom.quadPoint2[2]);
      this.slicePlaneSource.update();
      this.slicePreviewActor.setVisibility(true);
    } else {
      this.slicePreviewActor.setVisibility(false);
    }

    if (this.sliceMode === 'off' || this.sliceMode === 'volumeSlice') {
      this.mapper.setInputData(this.polyData);
      const nPolys = this.polyData.getNumberOfPolys();
      this.actor.getProperty().setLineWidth(nPolys > 5000 ? 1.0 : 1.5);
      this.renderViewport();
      this.renderIdNumberingOverlay();
      return;
    }

    this.plane.setOrigin(geom.origin);
    this.plane.setNormal(geom.normal);

    if (this.sliceMode === 'clip') {
      this.clipper.setClipFunction(this.plane);
      this.clipper.setInputData(this.polyData);
      this.clipper.update();
      this.mapper.setInputData(this.clipper.getOutputData());
      this.actor.getProperty().setLineWidth(1.25);
    } else {
      this.cutter.setCutFunction(this.plane);
      this.cutter.setInputData(this.polyData);
      this.cutter.update();
      this.mapper.setInputData(this.cutter.getOutputData());
      this.actor.getProperty().setLineWidth(4.0);
    }
    this.renderViewport();
    this.renderIdNumberingOverlay();
  }

  private renderQualityHistogram(hist: ReturnType<typeof computeHistogramBins>): void {
    this.elQualityHist.innerHTML = renderQualityHistogramSvg(hist);
  }

  private updateMinMaxPinsScreenPos(): void {
    if (!this.minMaxPinsEnabled || !this.minMaxWorldPts || this.activeFieldName === '__solid__') {
      this.elPinMax.classList.add('hidden');
      this.elPinMin.classList.add('hidden');
      return;
    }
    const rect = this.elViewport.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1 || !this.grw || this.webglFailed) return;
    const aspect = rect.width / rect.height;
    const renderer = this.grw.getRenderer();

    const placePin = (el: HTMLElement, world: [number, number, number], text: string) => {
      const [nx, ny, nz] = renderer.worldToNormalizedDisplay(world[0], world[1], world[2], aspect);
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || nz < -1 || nz > 1 || nx < -0.05 || nx > 1.05 || ny < -0.05 || ny > 1.05) {
        el.classList.add('hidden');
        return;
      }
      el.classList.remove('hidden');
      el.style.left = `${(nx * rect.width).toFixed(1)}px`;
      el.style.top = `${((1 - ny) * rect.height).toFixed(1)}px`;
      el.textContent = text;
    };

    placePin(this.elPinMax, this.minMaxWorldPts.maxPos, `MAX ${formatNum(this.minMaxWorldPts.maxVal)}`);
    placePin(this.elPinMin, this.minMaxWorldPts.minPos, `MIN ${formatNum(this.minMaxWorldPts.minVal)}`);
  }

  private collectViewBookmark(): ViewBookmark {
    const cam = !this.webglFailed ? this.grw?.getRenderer().getActiveCamera() : undefined;
    const pos = cam ? cam.getPosition() : ([0, 0, 1] as [number, number, number]);
    const fp = cam ? cam.getFocalPoint() : ([0, 0, 0] as [number, number, number]);
    const vu = cam ? cam.getViewUp() : ([0, 1, 0] as [number, number, number]);
    return {
      version: 1,
      activeFieldName: this.activeFieldName,
      activeComponent: this.activeComponent,
      colormapName: this.colormapName,
      colorBands: this.colorBands,
      colorScale: this.colorScale,
      colorUnit: this.colorUnit,
      yieldClampEnabled: this.yieldClampEnabled,
      yieldLimit: this.yieldLimit,
      autoRange: this.autoRange,
      customMin: this.customMin,
      customMax: this.customMax,
      globalRangeLocked: this.globalRangeLocked,
      representationMode: this.representationMode,
      opacity: this.opacity,
      bgMode: this.bgMode,
      mousePreset: this.mousePreset,
      axesEnabled: this.axesEnabled,
      deformEnabled: this.deformEnabled,
      deformScale: this.deformScale,
      sliceMode: this.sliceMode,
      sliceNormal: [...this.sliceNormal] as [number, number, number],
      slicePercent: this.slicePercent,
      sliceFlip: this.sliceFlip,
      camera: {
        position: [pos[0], pos[1], pos[2]],
        focalPoint: [fp[0], fp[1], fp[2]],
        viewUp: [vu[0], vu[1], vu[2]],
      },
    };
  }

  private applyViewBookmarkJson(json: string): void {
    try {
      const bm = parseViewBookmark(json);
      const tsNow = this.resolveStepData(this.activeStep)?.ts;
      const availableFields = tsNow ? this.getCombinedFields(tsNow) : [];
      const hasField =
        bm.activeFieldName === '__solid__' || availableFields.some((f) => f.name === bm.activeFieldName);
      if (hasField) {
        this.clearSmeshQualityColoring();
        this.activeFieldName = bm.activeFieldName;
        this.elFieldSelect.value = bm.activeFieldName;
        this.populateComponentSelector();
        if (Array.from(this.elCompSelect.options).some((o) => o.value === bm.activeComponent)) {
          this.activeComponent = bm.activeComponent;
          this.elCompSelect.value = bm.activeComponent;
        }
      } else if (tsNow) {
        const div = document.createElement('div');
        div.className = 'fw-warning';
        div.textContent = `Bookmark field '${bm.activeFieldName}' is absent in this dataset; kept active field.`;
        this.elWarnings.appendChild(div);
      }
      this.colormapName = bm.colormapName;
      this.elCmapSelect.value = bm.colormapName;
      this.colorBands = bm.colorBands;
      this.elCmapBands.value = String(bm.colorBands);
      this.colorScale = bm.colorScale;
      this.elCmapScale.value = bm.colorScale;
      this.colorUnit = bm.colorUnit;
      this.elColorUnit.value = bm.colorUnit;
      this.yieldClampEnabled = bm.yieldClampEnabled;
      this.elYieldClamp.checked = bm.yieldClampEnabled;
      this.yieldLimit = bm.yieldLimit;
      this.elYieldLimit.value = String(bm.yieldLimit);
      this.autoRange = bm.autoRange;
      this.elAutoRange.checked = bm.autoRange;
      this.customMin = bm.customMin;
      this.customMax = bm.customMax;
      this.elRangeMin.disabled = bm.autoRange;
      this.elRangeMax.disabled = bm.autoRange;
      if (!bm.autoRange) {
        this.elRangeMin.value = String(bm.customMin);
        this.elRangeMax.value = String(bm.customMax);
      }
      this.globalRangeLocked = bm.globalRangeLocked;
      this.elGlobalRange.checked = bm.globalRangeLocked;
      this.representationMode = bm.representationMode;
      const selRepr = document.getElementById('sel-repr') as HTMLSelectElement | null;
      if (selRepr) selRepr.value = bm.representationMode;
      this.opacity = bm.opacity;
      const rngOp = document.getElementById('rng-opacity') as HTMLInputElement | null;
      if (rngOp) rngOp.value = String(bm.opacity);
      this.bgMode = bm.bgMode === 'slate' || bm.bgMode === 'navy' || bm.bgMode === 'light' ? bm.bgMode : 'slate';
      const selBg = document.getElementById('sel-bg') as HTMLSelectElement | null;
      if (selBg) selBg.value = this.bgMode;
      this.applyBackgroundMode();
      this.applyMousePreset(bm.mousePreset);
      this.elMousePreset.value = bm.mousePreset;
      this.axesEnabled = bm.axesEnabled;
      this.orientationWidget?.setEnabled(bm.axesEnabled);
      document.getElementById('btn-axes')?.classList.toggle('active', bm.axesEnabled);
      this.deformEnabled = bm.deformEnabled;
      this.elDeformEnabled.checked = bm.deformEnabled;
      this.deformScale = bm.deformScale;
      this.elDeformScale.value = String(bm.deformScale);
      this.sliceMode = bm.sliceMode;
      this.elSliceMode.value = bm.sliceMode;
      this.sliceAxis = 'custom';
      this.elSliceAxis.value = 'custom';
      this.sliceNormal = bm.sliceNormal;
      this.elSliceNx.value = String(bm.sliceNormal[0]);
      this.elSliceNy.value = String(bm.sliceNormal[1]);
      this.elSliceNz.value = String(bm.sliceNormal[2]);
      this.slicePercent = bm.slicePercent;
      this.elSlicePercent.value = String(bm.slicePercent);
      this.sliceFlip = bm.sliceFlip;
      this.elSliceFlip.checked = bm.sliceFlip;

      if (bm.camera && this.grw && !this.webglFailed) {
        const renderer = this.grw.getRenderer();
        const cam = renderer.getActiveCamera();
        cam.setPosition(...bm.camera.position);
        cam.setFocalPoint(...bm.camera.focalPoint);
        cam.setViewUp(...bm.camera.viewUp);
        renderer.resetCameraClippingRange();
      }
      if (bm.sliceMode === 'volumeSlice') {
        this.elAccSlice.open = true;
        this.requestBackendVolumeSlice();
      } else {
        this.slicePayload = null;
        this.applyActiveStep(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showError('Invalid view bookmark file', msg);
    }
  }

  private applyBackgroundMode(): void {
    const bgMap: Record<'slate' | 'navy' | 'light', [number, number, number]> = {
      slate: [0.06, 0.09, 0.16],
      navy: [0.03, 0.07, 0.18],
      light: [0.97, 0.98, 0.99],
    };
    const rgb = bgMap[this.bgMode] ?? bgMap.slate;
    this.grw?.getRenderer().setBackground(...rgb);
  }

  private exportTechnicalReportCsv(): void {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;
    const hdr = stepCtx.payload.header;
    const ts = stepCtx.ts;
    const fields = Object.values(ts.fields).map((f) => ({
      name: f.name,
      association: f.association,
      provenance: f.provenance,
      numComponents: f.numComponents,
      componentNames: f.componentNames,
      data: stepCtx.payload.sliceFloat32(f.buffer),
    }));
    const meta = (hdr.metadata ?? {}) as Record<string, unknown>;
    const bcCount = Array.isArray(meta.bcMarkers) ? meta.bcMarkers.length : 0;
    const loadCount = Array.isArray(meta.loadMarkers) ? meta.loadMarkers.length : 0;
    const csvContent = buildTechnicalReportCsv({
      fileName: this.elFilename.textContent || hdr.sourcePath || 'fem-model',
      format: hdr.format,
      solverHint: hdr.solverHint,
      timestepLabel: ts.label,
      numPoints: getTotalMeshNodeCount(ts),
      numSurfaceCells: ts.numSurfaceCells,
      numVolumeCells: ts.numVolumeCells,
      groupsCount: hdr.groups?.length ?? 0,
      bcCount,
      loadCount,
      cellTypesSummary: ts.cellTypesSummary ?? {},
      fields,
    });
    const base = (this.elFilename.textContent || 'fem-model').replace(/\.[^.]+$/, '');
    vscode.postMessage({ type: 'saveCsvExport', suggestedName: `${base}_technical_report.csv`, csvContent });
  }

  private abortWebmRecording(): void {
    this.recordingAborted = true;
    if (this.recordingAutoStopTimer) {
      clearTimeout(this.recordingAutoStopTimer);
      this.recordingAutoStopTimer = null;
    }
    if (this.activeMediaRecorder && this.activeMediaRecorder.state !== 'inactive') {
      try {
        this.activeMediaRecorder.stop();
      } catch {
        // Ignore teardown stop error
      }
    }
    this.activeMediaRecorder = null;
    if (this.activeRecordingStream) {
      for (const track of this.activeRecordingStream.getTracks()) track.stop();
      this.activeRecordingStream = null;
    }
  }

  private toggleWebmRecording(): void {
    if (this.activeMediaRecorder) {
      if (this.recordingAutoStopTimer) {
        clearTimeout(this.recordingAutoStopTimer);
        this.recordingAutoStopTimer = null;
      }
      if (this.activeMediaRecorder.state !== 'inactive') {
        this.activeMediaRecorder.stop();
      }
      return;
    }

    const canvas = this.elViewport.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas || typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
      vscode.postMessage({ type: 'logError', message: 'WebM video recording is not supported in this WebGL host.' });
      return;
    }

    const setRecUi = (active: boolean) => {
      this.elBtnRecordWebm.textContent = active ? 'Stop Recording (Save WebM)' : 'Record Animation (WebM)';
      this.elBtnRecordWebm.classList.toggle('active', active);
      this.elBtnTimeRecord.textContent = active ? 'Stop Rec ●' : 'Rec WebM';
      this.elBtnTimeRecord.classList.toggle('active', active);
    };

    const cleanupStream = () => {
      if (this.recordingAutoStopTimer) {
        clearTimeout(this.recordingAutoStopTimer);
        this.recordingAutoStopTimer = null;
      }
      this.activeMediaRecorder = null;
      if (this.activeRecordingStream) {
        for (const track of this.activeRecordingStream.getTracks()) track.stop();
        this.activeRecordingStream = null;
      }
      setRecUi(false);
    };

    let stream: MediaStream | null = null;
    try {
      const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
      stream = canvas.captureStream(24);
      this.activeRecordingStream = stream;
      const chunks: Blob[] = [];
      const recOpts: MediaRecorderOptions = { videoBitsPerSecond: 4_000_000 };
      if (mimeType) recOpts.mimeType = mimeType;
      const recorder = new MediaRecorder(stream, recOpts);
      this.activeMediaRecorder = recorder;
      this.recordingAborted = false;
      setRecUi(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = () => {
        cleanupStream();
        vscode.postMessage({ type: 'logError', message: 'WebM MediaRecorder encountered an encoding error.' });
      };
      recorder.onstop = () => {
        const aborted = this.recordingAborted;
        cleanupStream();
        if (aborted || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        const reader = new FileReader();
        reader.onloadend = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          if (!result) return;
          const base = (this.elFilename.textContent || 'fem-model').replace(/\.[^.]+$/, '');
          vscode.postMessage({ type: 'saveVideoWebm', suggestedName: `${base}_animation.webm`, webmBase64: result });
        };
        reader.readAsDataURL(blob);
      };

      recorder.start(100);
      // Force an immediate frame so even static scenes produce a valid non-empty WebM
      this.grw?.getRenderWindow().render();
      // Safety auto-stop after 20s to avoid unbounded memory in Electron
      this.recordingAutoStopTimer = setTimeout(() => {
        if (this.activeMediaRecorder && this.activeMediaRecorder.state !== 'inactive') {
          this.activeMediaRecorder.stop();
        }
      }, 20_000);
    } catch (err: unknown) {
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      cleanupStream();
      vscode.postMessage({ type: 'logError', message: `WebM video recording failed to start: ${String(err)}` });
    }
  }

  private async exportScreenshotPng(mode: '1x' | 'report' | 'report4x' | 'transparent'): Promise<void> {
    if (!this.grw || this.webglFailed) return;
    const renderer = this.grw.getRenderer();
    const rw = this.grw.getRenderWindow();
    const oglRw = this.grw.getApiSpecificRenderWindow?.() as
      | { getSize?: () => [number, number]; setSize?: (w: number, h: number) => void }
      | undefined;
    const prevSize = oglRw?.getSize ? oglRw.getSize() : null;
    const prevBg = renderer.getBackground();
    const prevEdgeColor = this.actor.getProperty().getEdgeColor();

    try {
      if (mode === 'report' || mode === 'report4x') {
        renderer.setBackground(1, 1, 1, 1);
      } else if (mode === 'transparent') {
        renderer.setBackground(0, 0, 0, 0);
      }

      // Render WebGL natively at target high-DPI resolution (clamped to 4096px) for sharp 2x/4x captures
      const requestedScale = mode === 'report4x' ? 4 : mode === 'report' || mode === 'transparent' ? 2 : 1;
      const maxDim = 4096;
      let effectiveScale = 1;
      if (requestedScale > 1 && prevSize && oglRw?.setSize) {
        effectiveScale = Math.max(
          1,
          Math.min(requestedScale, maxDim / Math.max(1, prevSize[0]), maxDim / Math.max(1, prevSize[1]))
        );
        oglRw.setSize(Math.round(prevSize[0] * effectiveScale), Math.round(prevSize[1] * effectiveScale));
      }

      rw.render();
      const images = rw.captureImages('image/png');
      if (!images || images.length === 0) return;
      const dataUrl = await images[0];

      let finalDataUrl = dataUrl;
      if (mode === 'report' || mode === 'report4x' || mode === 'transparent') {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = dataUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          if (mode === 'report' || mode === 'report4x') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          } else {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          const uiScale = Math.max(0.75, effectiveScale / 2);
          const pad = Math.round(24 * uiScale);
          const cardW = Math.min(Math.round(280 * uiScale), Math.floor(canvas.width * 0.3));
          const cardH = Math.min(Math.round(220 * uiScale), Math.max(120, canvas.height - 2 * pad));
          const cardX = canvas.width - cardW - pad;
          const cardY = pad;
          const tickMaxW = Math.max(40, cardW - Math.round(60 * uiScale));

          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = Math.max(2, Math.round(2 * uiScale));
          ctx.fillRect(cardX, cardY, cardW, cardH);
          ctx.strokeRect(cardX, cardY, cardW, cardH);

          ctx.fillStyle = '#0f172a';
          ctx.font = `bold ${Math.round(18 * uiScale)}px sans-serif`;
          ctx.fillText(this.elFilename.textContent || 'FEM Result', cardX + Math.round(14 * uiScale), cardY + Math.round(26 * uiScale), cardW - Math.round(28 * uiScale));
          if (!this.elColorbar.classList.contains('hidden')) {
            ctx.font = `600 ${Math.round(15 * uiScale)}px sans-serif`;
            ctx.fillText(this.elColorbarTitle.textContent || '', cardX + Math.round(14 * uiScale), cardY + Math.round(50 * uiScale), cardW - Math.round(28 * uiScale));
            const barH = Math.max(40, cardH - Math.round(84 * uiScale));
            ctx.drawImage(this.elColorbarCanvas, cardX + Math.round(16 * uiScale), cardY + Math.round(64 * uiScale), Math.round(24 * uiScale), barH);
            ctx.font = `${Math.round(14 * uiScale)}px monospace`;
            ctx.fillText(this.elTickMax.textContent || '', cardX + Math.round(50 * uiScale), cardY + Math.round(76 * uiScale), tickMaxW);
            ctx.fillText(this.elTickMid.textContent || '', cardX + Math.round(50 * uiScale), cardY + Math.round(64 * uiScale) + Math.round(barH / 2), tickMaxW);
            ctx.fillText(this.elTickMin.textContent || '', cardX + Math.round(50 * uiScale), cardY + Math.round(64 * uiScale) + barH, tickMaxW);
          }
          finalDataUrl = canvas.toDataURL('image/png');
        }
      }

      const base = (this.elFilename.textContent || 'fem-view').replace(/\.[^.]+$/, '');
      const suffix =
        mode === 'report4x'
          ? 'report_4x'
          : mode === 'report'
            ? 'report_2x'
            : mode === 'transparent'
              ? 'transparent_2x'
              : '1x';
      const suggestedName = `${base}_${suffix}.png`;
      vscode.postMessage({ type: 'saveScreenshotPng', suggestedName, pngBase64: finalDataUrl });
    } finally {
      if (prevSize && oglRw?.setSize) {
        oglRw.setSize(prevSize[0], prevSize[1]);
      }
      renderer.setBackground(prevBg[0], prevBg[1], prevBg[2], prevBg[3] ?? 1);
      this.actor.getProperty().setEdgeColor(prevEdgeColor[0], prevEdgeColor[1], prevEdgeColor[2]);
      rw.render();
    }
  }

  private clearSmeshQualityColoring(): void {
    if (this.activeQualityMetric === 'off') return;
    this.activeQualityMetric = 'off';
    document.querySelectorAll<HTMLElement>('.smesh-qual-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.qmetric === 'off');
    });
  }

  private ensureSmeshQualityReport(): SmeshQualityReport | null {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return null;
    const isVolSlice = stepCtx.payload === this.slicePayload ? 'vslice' : 'main';
    const key = `${this.loadedSourcePath ?? ''}:${isVolSlice}:${this.activeStep}:${Array.from(this.selectedGroupKeys).join(',')}:${this.thresholdEnabled ? `${this.threshMin}_${this.threshMax}` : 'nothr'}:${this.deformEnabled ? this.deformScale : 0}`;
    if (this.cachedSmeshQuality && this.cachedSmeshQualityKey === key) {
      return this.cachedSmeshQuality;
    }
    const pts = this.preShrinkRenderPoints.length > 0 ? this.preShrinkRenderPoints : this.activeRenderPoints;
    const polys = this.preShrinkRenderPolys.length > 0 ? this.preShrinkRenderPolys : this.activeRenderPolys;
    const report = computeSmeshQualityReport(pts, polys);
    this.cachedSmeshQuality = report;
    this.cachedSmeshQualityKey = key;
    return report;
  }

  private updateSmeshQualityTable(): void {
    const host = document.getElementById('smesh-quality-table');
    if (!host) return;
    const q = this.ensureSmeshQualityReport();
    if (!q || q.cellCount === 0) {
      host.innerHTML = '<div style="font-size:10px;opacity:0.75">No surface faces available for quality analysis.</div>';
      return;
    }
    const topo =
      this.cachedTopoResult ??
      (q.cellCount <= 50_000
        ? computeSurfaceTopologyDiagnostics(this.preShrinkRenderPoints, this.preShrinkRenderPolys)
        : null);
    const rows: Array<{
      name: string;
      min: string;
      mean: string;
      max: string;
      bad: number;
      worstId: number;
    }> = [
      {
        name: 'Aspect Ratio',
        min: formatNum(q.aspectRatio.min),
        mean: formatNum(q.aspectRatio.mean),
        max: formatNum(q.aspectRatio.max),
        bad: q.aspectRatio.badCount,
        worstId: q.aspectRatio.worstCellId,
      },
      {
        name: 'Min Angle (°)',
        min: formatNum(q.minAngle.min),
        mean: formatNum(q.minAngle.mean),
        max: formatNum(q.minAngle.max),
        bad: q.minAngle.badCount,
        worstId: q.minAngle.worstCellId,
      },
      {
        name: 'Max Angle (°)',
        min: formatNum(q.maxAngle.min),
        mean: formatNum(q.maxAngle.mean),
        max: formatNum(q.maxAngle.max),
        bad: q.maxAngle.badCount,
        worstId: q.maxAngle.worstCellId,
      },
      {
        name: 'Skewness',
        min: formatNum(q.skewness.min),
        mean: formatNum(q.skewness.mean),
        max: formatNum(q.skewness.max),
        bad: q.skewness.badCount,
        worstId: q.skewness.worstCellId,
      },
      {
        name: 'Face Area',
        min: formatNum(q.area.min),
        mean: formatNum(q.area.mean),
        max: formatNum(q.area.max),
        bad: q.area.badCount,
        worstId: q.area.worstCellId,
      },
    ];

    const bodyHtml = rows
      .map((r) => {
        const srcWorst =
          r.worstId >= 0 && this.activeCellToSourceCell
            ? (this.activeCellToSourceCell[r.worstId] ?? r.worstId)
            : r.worstId;
        const badCls = r.bad > 0 ? 'fw-qual-bad' : 'fw-qual-ok';
        const worstDispId = srcWorst >= 0 ? this.displayCellId(srcWorst) : -1;
        const worstBtn =
          srcWorst >= 0
            ? `<button type="button" class="fw-btn smesh-worst-btn" data-worst-cell="${srcWorst}" data-render-cell="${r.worstId}" style="padding:1px 5px;font-size:9px" title="Inspect & focus worst Element #${worstDispId}">#${worstDispId}</button>`
            : '—';
        return `<tr><td>${this.escapeHtml(r.name)}</td><td title="Min / Mean / Max">${r.min} / ${r.mean} / ${r.max}</td><td class="${badCls}">${r.bad}</td><td>${worstBtn}</td></tr>`;
      })
      .join('');

    const freeEdgesHtml = topo
      ? `<tr><td>Free Borders</td><td colspan="2" class="${topo.freeEdgeCount > 0 ? 'fw-qual-bad' : 'fw-qual-ok'}">${topo.isWatertight ? 'Watertight (0)' : `${topo.freeEdgeCount} edges`}</td><td>—</td></tr>`
      : `<tr><td>Free Borders</td><td colspan="2" style="opacity:0.75">On Demand (50k+)</td><td>—</td></tr>`;
    host.innerHTML = `<table><thead><tr><th style="text-align:left;font-size:10px">Control</th><th style="text-align:right;font-size:10px">Min/Avg/Max</th><th style="text-align:right;font-size:10px">Bad</th><th style="text-align:right;font-size:10px">Worst</th></tr></thead><tbody>${bodyHtml}${freeEdgesHtml}</tbody></table>`;

    host.querySelectorAll<HTMLElement>('.smesh-worst-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const cid = parseInt(btn.dataset.worstCell ?? '-1', 10);
        const rcid = parseInt(btn.dataset.renderCell ?? '-1', 10);
        if (!Number.isFinite(cid) || cid < 0) return;
        this.elemInfoEnabled = true;
        this.probeEnabled = false;
        this.measureEnabled = false;
        document.getElementById('btn-elem-info')?.classList.add('active');
        document.getElementById('btn-probe')?.classList.remove('active');
        document.getElementById('btn-measure')?.classList.remove('active');
        this.clearMeasureVisuals();
        const inspected = this.inspectElementById(cid);
        if (inspected) {
          document.getElementById('btn-focus-picked')?.click();
        } else if (this.sliceMode === 'off' && rcid >= 0) {
          // Under Shrink, still focus the camera on the worst element's pre-shrink centroid without clicking stale Focus
          const verts = this.getCellVertices(this.preShrinkRenderPolys, rcid);
          if (verts.length >= 3) {
            let cx = 0, cy = 0, cz = 0;
            for (const v of verts) {
              cx += this.preShrinkRenderPoints[v * 3] ?? 0;
              cy += this.preShrinkRenderPoints[v * 3 + 1] ?? 0;
              cz += this.preShrinkRenderPoints[v * 3 + 2] ?? 0;
            }
            this.focusCameraOnPoint([cx / verts.length, cy / verts.length, cz / verts.length]);
          }
        }
      });
    });
  }

  private applySmeshQualityColoring(shouldRender = true): void {
    if (this.activeQualityMetric === 'off') return;
    const q = this.ensureSmeshQualityReport();
    if (!q || q.cellCount === 0) return;
    const arr = q.perCell[this.activeQualityMetric];
    const nPolys = this.polyData.getNumberOfPolys();
    if (!arr || arr.length !== nPolys) return;

    const labelMap: Record<SmeshQualityMetricKey, string> = {
      aspectRatio: 'SMESH Aspect Ratio',
      minAngle: 'SMESH Min Angle',
      skewness: 'SMESH Skewness',
      area: 'SMESH Face Area',
    };
    const unitMap: Record<SmeshQualityMetricKey, string> = {
      aspectRatio: '',
      minAngle: '°',
      skewness: '',
      area: '',
    };
    const da = vtkDataArray.newInstance({
      name: labelMap[this.activeQualityMetric],
      values: arr,
      numberOfComponents: 1,
    });
    this.polyData.getPointData().setScalars(null as unknown as ReturnType<typeof vtkDataArray.newInstance>);
    this.polyData.getCellData().setScalars(da);
    this.polyData.modified();
    this.mapper.setScalarMode(ScalarMode.USE_CELL_DATA);
    this.mapper.setColorMode(ColorMode.MAP_SCALARS);
    this.mapper.setScalarVisibility(true);

    const [lo, hi] = arrayMinMax(arr);
    this.activeFieldMeta = {
      name: labelMap[this.activeQualityMetric],
      sourceName: labelMap[this.activeQualityMetric],
      association: 'cell',
      numComponents: 1,
      numTuples: arr.length,
      componentNames: ['Value'],
      min: lo,
      max: hi,
      magnitudeMin: lo,
      magnitudeMax: hi,
      unit: unitMap[this.activeQualityMetric],
      provenance: 'derived',
      buffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
    };
    this.activeRenderScalars = arr;
    this.activeRenderAssoc = 'cell';
    this.updateLutOnly(shouldRender);
  }

  private renderIdNumberingOverlay(): void {
    // Fast-path zero-reflow exit when both overlays are OFF and canvas is already clean
    if (!this.showNodeIds && !this.showElemIds) {
      if (!this.idOverlayHasPixels) return;
      const canvas = document.getElementById('id-overlay-canvas') as HTMLCanvasElement | null;
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      this.idOverlayHasPixels = false;
      return;
    }
    const canvas = document.getElementById('id-overlay-canvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = this.elViewport.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    this.idOverlayHasPixels = false;

    if (!this.grw || this.webglFailed || rect.width <= 2 || rect.height <= 2) {
      return;
    }
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;

    const renderer = this.grw.getRenderer();
    const aspect = rect.width / rect.height;
    const cellW = 30;
    const cellH = 15;
    const gridCols = Math.max(1, Math.ceil(rect.width / cellW));
    const gridRows = Math.max(1, Math.ceil(rect.height / cellH));
    const occupied = new Uint8Array(gridCols * gridRows);

    // Optional Clip/Slice plane filter so ghost labels never float over clipped-away half-space
    let clipOrigin: number[] | null = null;
    let clipNormal: number[] | null = null;
    let sliceBandTol = 0;
    if (this.sliceMode === 'clip' || this.sliceMode === 'slice') {
      const bounds = this.polyData.getBounds();
      if (Array.isArray(bounds) && bounds.length === 6 && bounds[1] >= bounds[0]) {
        const geom = computeSlicePlaneGeometry(bounds, this.sliceNormal, this.slicePercent, this.sliceFlip);
        clipOrigin = geom.origin;
        clipNormal = geom.normal;
        const diag = Math.hypot(bounds[1] - bounds[0], bounds[3] - bounds[2], bounds[5] - bounds[4]);
        sliceBandTol = Math.max(1e-6, diag * 0.04);
      }
    }
    const passesClip = (wx: number, wy: number, wz: number): boolean => {
      if (!clipOrigin || !clipNormal) return true;
      const signedDist =
        (wx - clipOrigin[0]) * clipNormal[0] +
        (wy - clipOrigin[1]) * clipNormal[1] +
        (wz - clipOrigin[2]) * clipNormal[2];
      return this.sliceMode === 'slice' ? Math.abs(signedDist) <= sliceBandTol : signedDist >= -1e-6;
    };

    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const tryDraw = (wx: number, wy: number, wz: number, text: string, fg: string, bg: string): boolean => {
      if (!passesClip(wx, wy, wz)) return false;
      const [nx, ny, nz] = renderer.worldToNormalizedDisplay(wx, wy, wz, aspect);
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || nz < -1 || nz > 1 || nx < 0.01 || nx > 0.99 || ny < 0.01 || ny > 0.99) {
        return false;
      }
      const sx = nx * rect.width;
      const sy = (1 - ny) * rect.height;
      const gx = Math.floor(sx / cellW);
      const gy = Math.floor(sy / cellH);
      if (gx < 0 || gx >= gridCols || gy < 0 || gy >= gridRows) return false;
      const gIdx = gy * gridCols + gx;
      if (occupied[gIdx]) return false;
      occupied[gIdx] = 1;

      const tw = Math.max(16, text.length * 6.4 + 6);
      ctx.fillStyle = bg;
      ctx.fillRect(sx - tw * 0.5, sy - 6.5, tw, 13);
      ctx.fillStyle = fg;
      ctx.fillText(text, sx, sy + 0.5);
      this.idOverlayHasPixels = true;
      return true;
    };

    // Split label budgets when both #N and #E are enabled so #N never starves #E
    const nodeBudget = this.showNodeIds && this.showElemIds ? 175 : 350;
    const elemBudget = this.showNodeIds && this.showElemIds ? 175 : 350;

    if (this.showNodeIds) {
      const pts = this.preShrinkRenderPoints.length > 0 ? this.preShrinkRenderPoints : this.activeRenderPoints;
      const nPts = Math.floor(pts.length / 3);
      const stride = Math.max(1, Math.floor(nPts / 4000));
      let drawnNodes = 0;
      for (let i = 0; i < nPts && drawnNodes < nodeBudget; i += stride) {
        if (tryDraw(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], String(this.displayNodeId(i)), '#22d3ee', 'rgba(15, 23, 42, 0.72)')) {
          drawnNodes++;
        }
      }
    }

    if (this.showElemIds) {
      const pts = this.activeRenderPoints;
      const polys = this.activeRenderPolys;
      let ptr = 0;
      let ci = 0;
      let drawnElems = 0;
      while (ptr < polys.length && drawnElems < elemBudget) {
        const n = polys[ptr];
        if (n < 3 || ptr + n >= polys.length) break;
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (let k = 1; k <= n; k++) {
          const vid = polys[ptr + k] * 3;
          cx += pts[vid] ?? 0;
          cy += pts[vid + 1] ?? 0;
          cz += pts[vid + 2] ?? 0;
        }
        const srcId = this.activeCellToSourceCell ? (this.activeCellToSourceCell[ci] ?? ci) : ci;
        if (tryDraw(cx / n, cy / n, cz / n, `E${this.displayCellId(srcId)}`, '#fbbf24', 'rgba(30, 20, 5, 0.76)')) {
          drawnElems++;
        }
        ptr += 1 + n;
        ci++;
      }
    }
  }

  private updateSmeshInfoTable(ts: FwbTimestepMeta | undefined): void {
    const host = document.getElementById('smesh-info-table');
    if (!host) return;
    if (!ts) {
      host.innerHTML = '';
      return;
    }
    const totalNodes = getTotalMeshNodeCount(ts);
    const rows: Array<[string, string]> = [['Nodes', totalNodes.toLocaleString()]];
    if (totalNodes > ts.numPoints) {
      rows.push(['Surface Nodes', ts.numPoints.toLocaleString()]);
    }
    rows.push(
      ['Surface Faces', ts.numSurfaceCells.toLocaleString()],
      ['Volume Elements', ts.numVolumeCells.toLocaleString()]
    );
    const b = this.polyData.getBounds();
    if (Array.isArray(b) && b.length === 6 && b.every((v) => Number.isFinite(v)) && b[1] >= b[0]) {
      rows.push([
        'Box (Lx×Ly×Lz)',
        `${formatNum(b[1] - b[0])} × ${formatNum(b[3] - b[2])} × ${formatNum(b[5] - b[4])}`,
      ]);
    }
    const summary = ts.cellTypesSummary ?? {};
    for (const [rawType, count] of Object.entries(summary)) {
      if (!count) continue;
      const cleanType = rawType.replace(/^VTK_/i, '');
      rows.push([cleanType, Number(count).toLocaleString()]);
    }
    host.innerHTML = `<table>${rows
      .map(([k, v]) => `<tr><td>${this.escapeHtml(k)}</td><td>${this.escapeHtml(v)}</td></tr>`)
      .join('')}</table>`;
  }

  private displayNodeId(nodeIdx0: number): number {
    const arr = this.activeOriginalNodeIds;
    if (arr && nodeIdx0 >= 0 && nodeIdx0 < arr.length && arr[nodeIdx0] > 0) {
      return arr[nodeIdx0];
    }
    return nodeIdx0 + 1;
  }

  private displayCellId(srcCellIdx0: number): number {
    const arr = this.activeOriginalCellIds;
    if (arr && srcCellIdx0 >= 0 && srcCellIdx0 < arr.length && arr[srcCellIdx0] > 0) {
      return arr[srcCellIdx0];
    }
    return srcCellIdx0 + 1;
  }

  private resolveNodeIndexByDisplayId(displayId: number): number {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return -1;
    const arr = this.activeOriginalNodeIds;
    if (arr && arr.length === stepCtx.ts.numPoints) {
      if (this.origNodeIdToIdx.size === 0) {
        for (let i = 0; i < arr.length; i++) {
          const id = arr[i];
          if (id > 0 && !this.origNodeIdToIdx.has(id)) this.origNodeIdToIdx.set(id, i);
        }
      }
      return this.origNodeIdToIdx.get(displayId) ?? -1;
    }
    return displayId >= 1 && displayId <= stepCtx.ts.numPoints ? displayId - 1 : -1;
  }

  private resolveCellIndexByDisplayId(displayId: number): number {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return -1;
    const arr = this.activeOriginalCellIds;
    if (arr && arr.length === stepCtx.ts.numSurfaceCells) {
      if (this.activeCellToSourceCell) {
        for (let rc = 0; rc < this.activeCellToSourceCell.length; rc++) {
          const sc = this.activeCellToSourceCell[rc];
          if (arr[sc] === displayId) return sc;
        }
      }
      if (this.origCellIdToSrcCell.size === 0) {
        for (let i = 0; i < arr.length; i++) {
          const id = arr[i];
          if (id > 0 && !this.origCellIdToSrcCell.has(id)) this.origCellIdToSrcCell.set(id, i);
        }
      }
      return this.origCellIdToSrcCell.get(displayId) ?? -1;
    }
    return displayId >= 1 && displayId <= stepCtx.ts.numSurfaceCells ? displayId - 1 : -1;
  }

  private renderGotoBarHtml(mode: 'node' | 'element', currentId1Based?: number, hasFocus = false): string {
    const label = mode === 'node' ? 'Node' : 'Elem';
    const valAttr = currentId1Based && currentId1Based > 0 ? ` value="${currentId1Based}"` : '';
    const hasOrig = mode === 'node' ? Boolean(this.activeOriginalNodeIds) : Boolean(this.activeOriginalCellIds);
    const placeholder = hasOrig ? 'Solver ID' : '1-based';
    const focusBtn = hasFocus
      ? `<button id="btn-focus-picked" class="fw-btn" style="padding:1px 6px;font-size:10px" title="Center camera on selected ${label}">Focus</button>`
      : '';
    return `
      <div class="fw-goto-bar">
        <span style="font-size:10px;opacity:0.8">${label} ID:</span>
        <input id="inp-goto-id" class="fw-input" type="number" min="1" step="1" placeholder="${placeholder}"${valAttr} />
        <button id="btn-goto-id" class="fw-btn" style="padding:1px 6px;font-size:10px">Go</button>
        ${focusBtn}
      </div>
    `;
  }

  private bindGotoBar(mode: 'node' | 'element', focusPos?: [number, number, number]): void {
    const inp = document.getElementById('inp-goto-id') as HTMLInputElement | null;
    const btnGo = document.getElementById('btn-goto-id');
    const btnFocus = document.getElementById('btn-focus-picked');
    const runGoto = () => {
      const raw = parseInt(inp?.value ?? '', 10);
      if (!Number.isFinite(raw) || raw < 1) return;
      if (mode === 'node') {
        const idx0 = this.resolveNodeIndexByDisplayId(raw);
        this.inspectNodeById(idx0, raw);
      } else {
        const cid0 = this.resolveCellIndexByDisplayId(raw);
        this.inspectElementById(cid0, raw);
      }
    };
    inp?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    inp?.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') {
        ev.preventDefault();
        runGoto();
      }
    });
    btnGo?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      runGoto();
    });
    btnFocus?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (focusPos) this.focusCameraOnPoint(focusPos);
    });
  }

  private focusCameraOnPoint(xyz: [number, number, number]): void {
    if (!this.grw || this.webglFailed) return;
    const renderer = this.grw.getRenderer();
    const cam = renderer.getActiveCamera();
    const pos = cam.getPosition();
    const fp = cam.getFocalPoint();
    const dx = pos[0] - fp[0];
    const dy = pos[1] - fp[1];
    const dz = pos[2] - fp[2];
    const dist = Math.hypot(dx, dy, dz);
    const halfAngleRad = ((cam.getViewAngle() || 30) * Math.PI) / 360;
    const tanHalf = Math.max(1e-6, Math.tan(halfAngleRad));
    const effectiveDist = cam.getParallelProjection() ? cam.getParallelScale() / tanHalf : dist;
    const targetDist = Math.max(this.getMarkerSphereRadius() * 14, effectiveDist * 0.45);
    const scale = dist > 1e-12 ? targetDist / dist : 1;
    cam.setFocalPoint(xyz[0], xyz[1], xyz[2]);
    cam.setPosition(xyz[0] + dx * scale, xyz[1] + dy * scale, xyz[2] + dz * scale);
    if (cam.getParallelProjection()) {
      cam.setParallelScale(Math.max(1e-9, targetDist * tanHalf));
    }
    renderer.resetCameraClippingRange();
    this.syncCompareCameraFromPrimary();
    this.renderViewport();
  }

  private showGotoInfoCard(mode: 'node' | 'element'): void {
    const stepCtx = this.getCurrentStepTs();
    const maxCount = stepCtx ? (mode === 'node' ? stepCtx.ts.numPoints : stepCtx.ts.numSurfaceCells) : 0;
    const hasOrig = mode === 'node' ? Boolean(this.activeOriginalNodeIds) : Boolean(this.activeOriginalCellIds);
    const hint =
      mode === 'node'
        ? hasOrig
          ? 'Click a Node on mesh or enter Solver Node ID'
          : `Click a Node on mesh or enter Node ID (1..${maxCount})`
        : hasOrig
          ? 'Click an Element on mesh or enter Solver Elem ID'
          : `Click an Element on mesh or enter Elem ID (1..${maxCount})`;
    this.elProbeCard.classList.remove('hidden');
    this.elProbeCard.innerHTML = `${this.renderGotoBarHtml(mode)}<div style="font-size:10px;opacity:0.8">${hint}</div>`;
    this.bindGotoBar(mode);
  }

  private inspectNodeById(nodeId0: number, requestedDisplayId?: number): void {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;
    const nPts = stepCtx.ts.numPoints;
    const dispId = requestedDisplayId ?? (nodeId0 >= 0 ? this.displayNodeId(nodeId0) : 0);
    if (nodeId0 < 0 || nodeId0 >= nPts) {
      this.elProbeCard.classList.remove('hidden');
      this.elProbeCard.innerHTML = `${this.renderGotoBarHtml('node', dispId > 0 ? dispId : undefined)}<div style="color:#f87171;font-size:10px">Node #${dispId} not found in mesh</div>`;
      this.bindGotoBar('node');
      return;
    }
    // Always index exact source nodal coordinates (with warp applied) so Shrink unshared vertices never shift IDs
    const pts = this.computeWarpedPoints(stepCtx.payload, stepCtx.ts);
    const pos: [number, number, number] = [pts[nodeId0 * 3], pts[nodeId0 * 3 + 1], pts[nodeId0 * 3 + 2]];
    this.showProbeResult(nodeId0, pos, -1);
  }

  private inspectElementById(cellId0: number, requestedDisplayId?: number): boolean {
    const dispId = requestedDisplayId ?? (cellId0 >= 0 ? this.displayCellId(cellId0) : 0);
    const isTransformedMesh =
      this.sliceMode === 'clip' || this.sliceMode === 'slice' || this.shrinkFactor < 0.9999;
    if (isTransformedMesh) {
      this.elProbeCard.classList.remove('hidden');
      this.elProbeCard.innerHTML = `${this.renderGotoBarHtml('element', dispId > 0 ? dispId : undefined)}<div style="color:#f59e0b;font-size:10px">Disable Clip/Slice/Shrink to look up original Element #${dispId}.</div>`;
      this.bindGotoBar('element');
      return false;
    }
    const mappedPd = this.mapper.getInputData() as vtkPolyData | undefined;
    const mappedPts = (mappedPd?.getPoints()?.getData() as Float32Array | undefined) ?? this.activeRenderPoints;
    const mappedPolys =
      ((mappedPd?.getPolys()?.getData() as Uint32Array | undefined)?.length ?? 0) > 0
        ? (mappedPd!.getPolys().getData() as Uint32Array)
        : this.activeRenderPolys;

    let renderCellId = cellId0;
    if (this.activeCellToSourceCell) {
      renderCellId = this.activeCellToSourceCell.indexOf(cellId0);
    }
    const verts = renderCellId >= 0 ? this.getCellVertices(mappedPolys, renderCellId) : [];
    if (verts.length < 3) {
      this.elProbeCard.classList.remove('hidden');
      this.elProbeCard.innerHTML = `${this.renderGotoBarHtml('element', dispId > 0 ? dispId : undefined)}<div style="color:#f87171;font-size:10px">Element #${dispId} not visible or not found in mesh</div>`;
      this.bindGotoBar('element');
      return false;
    }
    this.showElementInfoResult(cellId0, renderCellId, mappedPts, mappedPolys, false);
    return true;
  }

  private clearMeasureVisuals(): void {
    this.measurePts = [];
    this.measureActor.setVisibility(false);
    this.measureNodeAActor.setVisibility(false);
    this.measureNodeBActor.setVisibility(false);
    this.elMeasureCard.classList.add('hidden');
  }

  private clearInfoHighlights(): void {
    this.probeNodeActor.setVisibility(false);
    this.probeElemActor.setVisibility(false);
  }

  private getMarkerSphereRadius(): number {
    const b = this.polyData.getBounds();
    if (Array.isArray(b) && b.length === 6 && b.every((v) => Number.isFinite(v))) {
      const diag = Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]);
      if (diag > 1e-12) return diag * 0.015;
    }
    return 0.05;
  }

  private toggleParallelProjection(forceState?: boolean): void {
    this.parallelProjection = typeof forceState === 'boolean' ? forceState : !this.parallelProjection;
    const btn = document.getElementById('btn-proj-mode');
    if (btn) {
      btn.textContent = this.parallelProjection ? '2D' : '3D';
      btn.classList.toggle('active', this.parallelProjection);
    }
    if (!this.grw || this.webglFailed) return;
    const renderer = this.grw.getRenderer();
    const cam = renderer.getActiveCamera();
    const pos = cam.getPosition();
    const fp = cam.getFocalPoint();
    const vx = pos[0] - fp[0];
    const vy = pos[1] - fp[1];
    const vz = pos[2] - fp[2];
    const dist = Math.hypot(vx, vy, vz);
    const halfAngleRad = ((cam.getViewAngle() || 30) * Math.PI) / 360;
    const tanHalf = Math.max(1e-6, Math.tan(halfAngleRad));
    if (this.parallelProjection && !cam.getParallelProjection()) {
      cam.setParallelScale(Math.max(1e-9, dist * tanHalf));
    } else if (!this.parallelProjection && cam.getParallelProjection() && dist > 1e-12) {
      // Restore perspective camera distance matching current 2D orthographic zoom
      const newDist = Math.max(1e-9, cam.getParallelScale() / tanHalf);
      const inv = newDist / dist;
      cam.setPosition(fp[0] + vx * inv, fp[1] + vy * inv, fp[2] + vz * inv);
    }
    cam.setParallelProjection(this.parallelProjection);
    renderer.resetCameraClippingRange();
    this.syncCompareCameraFromPrimary();
    this.renderViewport();
  }

  private findGroupsContainingId(
    activePayload: DecodedFwbPayload,
    ts: FwbTimestepMeta,
    entity: 'node' | 'cell',
    id: number
  ): string[] {
    if (id < 0 || this.groupMetaByKey.size === 0) return [];
    const matched: string[] = [];
    for (const g of this.groupMetaByKey.values()) {
      const isNodeGroup = g.kind === 'node';
      if (entity === 'node' ? !isNodeGroup : isNodeGroup || g.kind === 'line') continue;
      let hit = false;
      if (entity === 'node' && Array.isArray(g.nodeIndices)) {
        hit = g.nodeIndices.includes(id);
      } else if (entity === 'cell' && Array.isArray(g.surfaceCellIndices)) {
        hit = g.surfaceCellIndices.includes(id);
      } else if (g.fieldName && (g.familyId !== undefined || (g.familyIds && g.familyIds.length > 0))) {
        const fld = ts.fields.find((f) => f.name === g.fieldName);
        if (fld && id < fld.numTuples) {
          const arr = this.getFieldData(activePayload, fld);
          const v = Math.round(arr[id] ?? 0);
          if (g.familyId !== undefined && v === g.familyId) hit = true;
          else if (g.familyIds && g.familyIds.includes(v)) hit = true;
        }
      }
      if (hit) {
        matched.push(g.name);
        if (matched.length >= 8) break;
      }
    }
    return matched;
  }

  private showElementInfoResult(
    sourceCellId: number,
    renderCellId: number,
    mappedPts: Float32Array,
    mappedPolys: Uint32Array,
    isTransformedMesh = false
  ): void {
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;
    const { payload: activePayload, ts } = stepCtx;

    const verts = this.getCellVertices(mappedPolys, renderCellId);
    if (verts.length < 3) return;

    // Build glowing 3D polygon highlight for the selected Element
    const nV = verts.length;
    const elemCoords = new Float32Array(nV * 3);
    const elemPoly = new Uint32Array(nV + 1);
    elemPoly[0] = nV;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < nV; i++) {
      const vid = verts[i];
      const vx = mappedPts[vid * 3] ?? 0;
      const vy = mappedPts[vid * 3 + 1] ?? 0;
      const vz = mappedPts[vid * 3 + 2] ?? 0;
      elemCoords[i * 3] = vx;
      elemCoords[i * 3 + 1] = vy;
      elemCoords[i * 3 + 2] = vz;
      elemPoly[i + 1] = i;
      cx += vx;
      cy += vy;
      cz += vz;
    }
    cx /= nV;
    cy /= nV;
    cz /= nV;

    // Exact signed vector cross-product area (valid for both convex & concave planar polygons)
    let nxSum = 0;
    let nySum = 0;
    let nzSum = 0;
    for (let i = 1; i + 1 < nV; i++) {
      const ax = elemCoords[i * 3] - elemCoords[0];
      const ay = elemCoords[i * 3 + 1] - elemCoords[1];
      const az = elemCoords[i * 3 + 2] - elemCoords[2];
      const bx = elemCoords[(i + 1) * 3] - elemCoords[0];
      const by = elemCoords[(i + 1) * 3 + 1] - elemCoords[1];
      const bz = elemCoords[(i + 1) * 3 + 2] - elemCoords[2];
      nxSum += ay * bz - az * by;
      nySum += az * bx - ax * bz;
      nzSum += ax * by - ay * bx;
    }
    const area = 0.5 * Math.hypot(nxSum, nySum, nzSum);

    const ptsObj = vtkPoints.newInstance();
    ptsObj.setData(elemCoords, 3);
    const polyObj = vtkCellArray.newInstance();
    polyObj.setData(elemPoly);
    this.probeElemPolyData.setPoints(ptsObj);
    this.probeElemPolyData.setPolys(polyObj);
    this.probeElemPolyData.modified();
    this.probeNodeActor.setVisibility(false);
    this.probeElemActor.setVisibility(true);
    this.renderViewport();

    const topoLabel = nV === 3 ? 'TRI3' : nV === 4 ? 'QUAD4' : `POLY-${nV}`;

    // In Clip/Slice/Shrink modes, post-filter polygon indices do not correspond to original source cell IDs
    if (isTransformedMesh) {
      const plain = [
        `Clipped/Sliced Face (${topoLabel}, geometry only)`,
        `Center: (${formatNum(cx)}, ${formatNum(cy)}, ${formatNum(cz)}) | Area: ${formatNum(area)}`,
      ].join('\n');
      this.elProbeCard.classList.remove('hidden');
      this.elProbeCard.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
          <span><strong>Clipped/Sliced Face</strong> · <span>${topoLabel}</span></span>
          <button id="btn-probe-copy" class="fw-btn" style="padding:1px 6px;font-size:10px">Copy</button>
        </div>
        <div style="font-size:10px;opacity:0.85">Center: (${formatNum(cx)}, ${formatNum(cy)}, ${formatNum(cz)}) · Area: ${formatNum(area)}</div>
        <div style="font-size:10px;opacity:0.75">Turn Clip/Slice/Shrink off to inspect original Element ID & ELGA fields.</div>
      `;
      document.getElementById('btn-probe-copy')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void navigator.clipboard?.writeText(plain).catch(() => {});
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.textContent = 'Copied!';
        setTimeout(() => (btn.textContent = 'Copy'), 1200);
      });
      return;
    }

    const cellId = sourceCellId >= 0 ? sourceCellId : renderCellId;
    const elemDispId = this.displayCellId(cellId);
    const connDisp = verts.map((v) => this.displayNodeId(v)).join(', ');
    const groups = this.findGroupsContainingId(activePayload, ts, 'cell', cellId);
    const faceTag = this.activeOriginalCellIds ? `face #${cellId + 1}` : `0-idx ${cellId}`;

    const rows: string[] = [];
    const plainLines: string[] = [
      `Element #${elemDispId} (${faceTag}) · ${topoLabel}`,
      `Nodes: [${connDisp}]`,
      `Centroid: (${formatNum(cx)}, ${formatNum(cy)}, ${formatNum(cz)}) | Area: ${formatNum(area)}`,
    ];
    if (groups.length > 0) {
      plainLines.push(`Groups: ${groups.join(', ')}`);
    }

    for (const f of this.getCombinedFields(ts)) {
      if (f.association === 'point') continue;
      if (cellId < 0 || cellId >= f.numTuples) continue;
      const arr = this.getFieldData(activePayload, f);
      if (f.numComponents === 1) {
        if (cellId >= arr.length) continue;
        const valStr = formatNum(arr[cellId]);
        rows.push(`<tr><td>${this.escapeHtml(f.name)}</td><td>${valStr}</td></tr>`);
        plainLines.push(`${f.name}: ${valStr}`);
      } else {
        const b = cellId * f.numComponents;
        if (b + f.numComponents > arr.length) continue;
        let mag = 0;
        const compsHtml: string[] = [];
        const compsPlain: string[] = [];
        for (let c = 0; c < f.numComponents; c++) {
          const val = arr[b + c];
          mag += val * val;
          const rawCname = f.componentNames[c] ? `${f.componentNames[c]}=` : '';
          compsHtml.push(`${this.escapeHtml(rawCname)}${formatNum(val)}`);
          compsPlain.push(`${rawCname}${formatNum(val)}`);
        }
        let summary = `|${formatNum(Math.sqrt(mag))}|`;
        if (f.numComponents === 4 || f.numComponents === 6 || f.numComponents === 9) {
          const slice = arr.subarray(b, b + f.numComponents);
          const vm = computeStressInvariantFromBuffer(slice, f.numComponents, '__von_mises__', f.componentNames)[0];
          const s1 = computeStressInvariantFromBuffer(slice, f.numComponents, '__principal_1__', f.componentNames)[0];
          const s3 = computeStressInvariantFromBuffer(slice, f.numComponents, '__principal_3__', f.componentNames)[0];
          summary = `VM=${formatNum(vm)} · σ1=${formatNum(s1)} · σ3=${formatNum(s3)}`;
        }
        rows.push(
          `<tr><td>${this.escapeHtml(f.name)}</td><td><div>${summary}</div><div style="font-size:10px;opacity:0.85">[${compsHtml.join(', ')}]</div></td></tr>`
        );
        plainLines.push(`${f.name}: ${summary} [${compsPlain.join(', ')}]`);
      }
    }

    const groupsHtml =
      groups.length > 0
        ? `<div style="font-size:10px;opacity:0.85">Groups: ${this.escapeHtml(groups.join(', '))}</div>`
        : '';

    this.elProbeCard.classList.remove('hidden');
    this.elProbeCard.innerHTML = `
      ${this.renderGotoBarHtml('element', elemDispId, true)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span><strong>Element #${elemDispId}</strong> (${faceTag}) · <span>${topoLabel}</span></span>
        <button id="btn-probe-copy" class="fw-btn" style="padding:1px 6px;font-size:10px">Copy</button>
      </div>
      <div style="font-size:10px;opacity:0.88">Nodes: [${connDisp}]</div>
      <div style="font-size:10px;opacity:0.85">Center: (${formatNum(cx)}, ${formatNum(cy)}, ${formatNum(cz)}) · Area: ${formatNum(area)}</div>
      ${groupsHtml}
      <table>${rows.join('') || '<tr><td colspan="2">No cell/ELGA fields on this element</td></tr>'}</table>
    `;
    this.bindGotoBar('element', [cx, cy, cz]);
    const copyText = plainLines.join('\n');
    document.getElementById('btn-probe-copy')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void navigator.clipboard?.writeText(copyText).catch(() => {});
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = 'Copy'), 1200);
    });
  }

  private showProbeResult(pointId: number, pos: number[], cellId = -1): void {
    this.lastPickedPointId = pointId;
    const stepCtx = this.getCurrentStepTs();
    if (!stepCtx) return;
    const { payload: activePayload, ts } = stepCtx;

    // Highlight selected Node with a glowing 3D sphere marker
    if (pos.length >= 3 && pos.every((v) => Number.isFinite(v))) {
      this.probeNodeSource.setCenter(pos[0], pos[1], pos[2]);
      this.probeNodeSource.setRadius(this.getMarkerSphereRadius());
      this.probeNodeSource.update();
      this.probeElemActor.setVisibility(false);
      this.probeNodeActor.setVisibility(true);
      this.renderViewport();
    }

    const basePts = activePayload.sliceFloat32(ts.pointsBuffer);
    const hasBaseCoord = pointId >= 0 && pointId * 3 + 2 < basePts.length;
    const baseXyz = hasBaseCoord
      ? [basePts[pointId * 3], basePts[pointId * 3 + 1], basePts[pointId * 3 + 2]]
      : null;
    const nodeGroups = this.findGroupsContainingId(activePayload, ts, 'node', pointId);

    const nodeDispId = this.displayNodeId(pointId);
    const cellDispId = cellId >= 0 ? this.displayCellId(cellId) : -1;
    const rows: string[] = [];
    const plainLines: string[] = [
      `Node #${nodeDispId} (0-idx: ${pointId})${cellId >= 0 ? ` | Elem #${cellDispId} (face #${cellId + 1})` : ''}`,
      `XYZ: (${pos.map((v) => formatNum(v)).join(', ')})`,
    ];
    if (this.deformEnabled && baseXyz) {
      plainLines.push(`Undeformed XYZ: (${baseXyz.map((v) => formatNum(v)).join(', ')})`);
    }

    for (const f of this.getCombinedFields(ts)) {
      const isPoint = f.association === 'point';
      const tupleIdx = isPoint ? pointId : cellId;
      if (tupleIdx < 0 || tupleIdx >= f.numTuples) continue;
      const arr = this.getFieldData(activePayload, f);
      const tag = isPoint ? '' : ' <span style="opacity:0.65">[cell]</span>';
      if (f.numComponents === 1) {
        if (tupleIdx >= arr.length) continue;
        const valStr = formatNum(arr[tupleIdx]);
        rows.push(`<tr><td>${this.escapeHtml(f.name)}${tag}</td><td>${valStr}</td></tr>`);
        plainLines.push(`${f.name}: ${valStr}`);
      } else {
        const b = tupleIdx * f.numComponents;
        if (b + f.numComponents > arr.length) continue;
        let mag = 0;
        const compsHtml: string[] = [];
        const compsPlain: string[] = [];
        for (let c = 0; c < f.numComponents; c++) {
          const val = arr[b + c];
          mag += val * val;
          const rawCname = f.componentNames[c] ? `${f.componentNames[c]}=` : '';
          const valFmt = formatNum(val);
          compsHtml.push(`${this.escapeHtml(rawCname)}${valFmt}`);
          compsPlain.push(`${rawCname}${valFmt}`);
        }
        let summary = `|${formatNum(Math.sqrt(mag))}|`;
        if (f.numComponents === 4 || f.numComponents === 6 || f.numComponents === 9) {
          const slice = arr.subarray(b, b + f.numComponents);
          const vm = computeStressInvariantFromBuffer(slice, f.numComponents, '__von_mises__', f.componentNames)[0];
          const s1 = computeStressInvariantFromBuffer(slice, f.numComponents, '__principal_1__', f.componentNames)[0];
          const s3 = computeStressInvariantFromBuffer(slice, f.numComponents, '__principal_3__', f.componentNames)[0];
          summary = `VM=${formatNum(vm)} · σ1=${formatNum(s1)} · σ3=${formatNum(s3)}`;
        }
        rows.push(
          `<tr><td>${this.escapeHtml(f.name)}${tag}</td><td><div>${summary}</div><div style="font-size:10px;opacity:0.85">[${compsHtml.join(', ')}]</div></td></tr>`
        );
        plainLines.push(`${f.name}: ${summary} [${compsPlain.join(', ')}]`);
      }
    }

    const cellBadge = cellId >= 0 ? ` · <strong>Elem #${cellDispId}</strong>` : '';
    const undefHtml =
      this.deformEnabled && baseXyz
        ? `<div style="font-size:10px;opacity:0.75">Undef: (${baseXyz.map((v) => formatNum(v)).join(', ')})</div>`
        : '';
    const nodeGroupsHtml =
      nodeGroups.length > 0
        ? `<div style="font-size:10px;opacity:0.85">Groups: ${this.escapeHtml(nodeGroups.join(', '))}</div>`
        : '';

    this.elProbeCard.classList.remove('hidden');
    this.elProbeCard.innerHTML = `
      ${this.renderGotoBarHtml('node', nodeDispId, pos.length >= 3)}
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <span><strong>Node #${nodeDispId}</strong> (0-idx ${pointId})${cellBadge}</span>
        <button id="btn-probe-copy" class="fw-btn" style="padding:1px 6px;font-size:10px">Copy</button>
      </div>
      <div style="font-size:10px;opacity:0.85">XYZ: (${pos.map((v) => formatNum(v)).join(', ')})</div>
      ${undefHtml}
      ${nodeGroupsHtml}
      <table>${rows.join('') || '<tr><td colspan="2">No fields at picked node</td></tr>'}</table>
    `;
    this.bindGotoBar('node', pos.length >= 3 ? [pos[0], pos[1], pos[2]] : undefined);
    const copyText = plainLines.join('\n');
    document.getElementById('btn-probe-copy')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void navigator.clipboard?.writeText(copyText).catch(() => {});
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = 'Copy'), 1200);
    });
  }

  private resetCamera(): void {
    if (!this.grw || this.webglFailed) return;
    const renderer = this.grw.getRenderer();
    renderer.resetCamera();
    renderer.resetCameraClippingRange();
    this.orientationWidget?.updateMarkerOrientation();
    this.syncCompareCameraFromPrimary();
    this.renderViewport();
  }

  private computeGlobalScalarRange(fieldName: string, compMode: string): [number, number] {
    if (!this.payload) return [0, 1];
    let gMin = Infinity;
    let gMax = -Infinity;
    for (let sIdx = 0; sIdx < this.payload.header.timesteps.length; sIdx++) {
      const resolved = this.resolveStepData(sIdx);
      if (!resolved) continue;
      const f = this.getCombinedFields(resolved.ts).find((x) => x.name === fieldName);
      if (!f) continue;
      const sc = computeScalarArray(f, this.getFieldData(resolved.payload, f), compMode);
      const [mn, mx] = arrayMinMax(sc);
      if (mn < gMin) gMin = mn;
      if (mx > gMax) gMax = mx;
    }
    if (!Number.isFinite(gMin)) return [0, 1];
    if (gMin === gMax) return [gMin, gMin + 1e-9];
    return [gMin, gMax];
  }

  private setCameraPreset(view: string): void {
    if (!this.grw || this.webglFailed) return;
    const renderer = this.grw.getRenderer();
    const cam = renderer.getActiveCamera();
    const visB = renderer.computeVisiblePropBounds();
    const polyB = this.polyData.getBounds();
    const useVis =
      Array.isArray(visB) &&
      visB.length === 6 &&
      visB.every((v) => Number.isFinite(v)) &&
      visB[1] >= visB[0] &&
      visB[3] >= visB[2] &&
      visB[5] >= visB[4];
    const b = useVis ? visB : polyB;
    const cx = 0.5 * (b[0] + b[1]);
    const cy = 0.5 * (b[2] + b[3]);
    const cz = 0.5 * (b[4] + b[5]);
    const d = Math.max(1e-3, Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]) * 1.8);

    cam.setFocalPoint(cx, cy, cz);
    if (view === 'x') {
      cam.setPosition(cx + d, cy, cz);
      cam.setViewUp(0, 0, 1);
    } else if (view === '-x') {
      cam.setPosition(cx - d, cy, cz);
      cam.setViewUp(0, 0, 1);
    } else if (view === 'y') {
      cam.setPosition(cx, cy + d, cz);
      cam.setViewUp(0, 0, 1);
    } else if (view === '-y') {
      cam.setPosition(cx, cy - d, cz);
      cam.setViewUp(0, 0, 1);
    } else if (view === 'z') {
      cam.setPosition(cx, cy, cz + d);
      cam.setViewUp(0, 1, 0);
    } else if (view === '-z') {
      cam.setPosition(cx, cy, cz - d);
      cam.setViewUp(0, 1, 0);
    } else {
      cam.setPosition(cx + d * 0.7, cy - d * 0.7, cz + d * 0.55);
      cam.setViewUp(0, 0, 1);
    }
    cam.orthogonalizeViewUp();
    renderer.resetCamera(b);
    renderer.resetCameraClippingRange();
    this.orientationWidget?.updateMarkerOrientation();
    this.syncCompareCameraFromPrimary();
    this.renderViewport();
  }

  private stepDelta(delta: number, isAutoPlay = false): void {
    if (!this.payload) return;
    if (isAutoPlay && this.pendingTimesteps.size > 0) return;
    const total = this.payload.header.timesteps.length;
    if (total <= 1) return;
    if (isAutoPlay && this.playBounce) {
      let next = this.activeStep + this.playDirection;
      if (next >= total) {
        this.playDirection = -1;
        next = Math.max(0, total - 2);
      } else if (next < 0) {
        this.playDirection = 1;
        next = Math.min(total - 1, 1);
      }
      this.activeStep = next;
    } else {
      this.activeStep = (this.activeStep + delta + total) % total;
    }
    this.applyActiveStep(false);
  }

  private inspectCadSurfaceTag(tag: number): void {
    const h = this.payload?.header;
    if (!h) return;
    const entities =
      (
        h.metadata as
          | {
              gmshEntities?: Array<{
                dim: number;
                tag: number;
                physicalGroups?: string[];
                center?: [number, number, number];
              }>;
            }
          | undefined
      )?.gmshEntities ?? [];
    const surf = entities.find((e) => e.dim === 2 && e.tag === tag);
    const vol = entities.find((e) => e.dim === 3);
    const volTag = vol?.tag ?? 1;
    const b = h.timesteps[this.activeStep]?.bounds ?? [0, 1, 0, 1, 0, 1];
    const diag = Math.max(1e-3, Math.hypot(b[1] - b[0], b[3] - b[2], b[5] - b[4]));
    const suggestedSize = Number((0.05 * diag).toPrecision(2));

    this.elGmshCadInspector.classList.remove('hidden');
    this.elGmshCadInspector.innerHTML = '';

    const title = document.createElement('div');
    const physText = surf?.physicalGroups?.length ? ` · ${surf.physicalGroups.join(', ')}` : ' · Unassigned';
    title.innerHTML = `<strong>CAD Surface #${tag}</strong>${physText}`;
    this.elGmshCadInspector.appendChild(title);

    if (surf?.center) {
      const loc = document.createElement('div');
      loc.style.color = 'var(--fw-muted)';
      loc.textContent = `Center: (${surf.center.map((v) => formatNum(v)).join(', ')})`;
      this.elGmshCadInspector.appendChild(loc);
    }

    const actions = document.createElement('div');
    actions.className = 'fw-triple-grid';

    const btnSurf = document.createElement('button');
    btnSurf.id = 'btn-cad-add-surf';
    btnSurf.className = 'fw-btn';
    btnSurf.textContent = '+ Phys Surf';
    btnSurf.title = `Insert Physical Surface("Surface_${tag}") = {${tag}}`;
    btnSurf.addEventListener('click', () => {
      vscode.postMessage({ type: 'insertGmshSnippet', snippetType: 'physicalSurface', tag });
    });

    const btnVol = document.createElement('button');
    btnVol.id = 'btn-cad-add-vol';
    btnVol.className = 'fw-btn';
    btnVol.textContent = `+ Vol #${volTag}`;
    btnVol.title = `Insert Physical Volume("Volume_${volTag}") = {${volTag}}`;
    btnVol.addEventListener('click', () => {
      vscode.postMessage({ type: 'insertGmshSnippet', snippetType: 'physicalVolume', tag: volTag });
    });

    const btnSize = document.createElement('button');
    btnSize.id = 'btn-cad-add-size';
    btnSize.className = 'fw-btn';
    btnSize.textContent = '+ MeshSize';
    btnSize.title = `Insert local MeshSize = ${suggestedSize} on Surface ${tag}`;
    btnSize.addEventListener('click', () => {
      vscode.postMessage({
        type: 'insertGmshSnippet',
        snippetType: 'meshSize',
        tag,
        value: suggestedSize,
      });
    });

    actions.append(btnSurf, btnVol, btnSize);
    this.elGmshCadInspector.appendChild(actions);

    const ts = this.resolveStepData(this.activeStep)?.ts;
    if (ts?.fields.some((f) => f.name === 'Gmsh_SurfaceTag')) {
      const btnIso = document.createElement('button');
      btnIso.id = 'btn-cad-isolate';
      btnIso.className = 'fw-btn';
      btnIso.textContent = `Isolate Surface #${tag}`;
      btnIso.addEventListener('click', () => {
        this.clearSmeshQualityColoring();
        this.activeFieldName = 'Gmsh_SurfaceTag';
        this.elFieldSelect.value = 'Gmsh_SurfaceTag';
        this.populateComponentSelector();
        this.thresholdEnabled = true;
        this.elThreshEnabled.checked = true;
        this.threshMin = tag - 0.1;
        this.threshMax = tag + 0.1;
        this.elThreshMin.value = String(this.threshMin);
        this.elThreshMax.value = String(this.threshMax);
        this.applyActiveStep(false);
      });
      this.elGmshCadInspector.appendChild(btnIso);
    }
  }

  private selectFieldByName(name: string): void {
    const ts = this.resolveStepData(this.activeStep)?.ts;
    if (!ts || !this.getCombinedFields(ts).some((f) => f.name === name)) return;
    this.clearSmeshQualityColoring();
    this.activeFieldName = name;
    this.elFieldSelect.value = name;
    this.populateComponentSelector();
    this.autoRange = true;
    this.elAutoRange.checked = true;
    this.elRangeMin.disabled = true;
    this.elRangeMax.disabled = true;
    this.applyActiveStep(false);
  }

  private togglePlay(): void {
    if (this.playTimer !== null) {
      window.clearInterval(this.playTimer);
      this.playTimer = null;
      this.elPlayBtn.textContent = 'Play';
      this.elPlayBtn.classList.remove('active');
    } else {
      this.elPlayBtn.textContent = 'Pause';
      this.elPlayBtn.classList.add('active');
      this.playTimer = window.setInterval(
        () => this.stepDelta(1, true),
        Math.max(50, 1000 / this.playFps)
      );
    }
  }

  private async finalizePayloadTransfer(transferId: string): Promise<void> {
    const entry = this.transferChunks.get(transferId);
    this.transferChunks.delete(transferId);
    if (!entry) return;
    try {
      const decoded = await decodeFwbAny(entry.buffer);
      if (entry.kind === 'slice') {
        this.slicePayload = decoded;
        this.applyActiveStep(false);
      } else if (entry.kind === 'compare') {
        this.onCompareLoaded(decoded);
        this.hideStatus();
      } else if (entry.kind === 'timestep') {
        const sIdx = entry.timestepIndex ?? 0;
        this.pendingTimesteps.delete(sIdx);
        if (this.lazyStepPayloads.has(sIdx)) this.lazyStepPayloads.delete(sIdx);
        this.lazyStepPayloads.set(sIdx, decoded);
        while (this.lazyStepPayloads.size > 8) {
          const oldest = this.lazyStepPayloads.keys().next().value;
          if (oldest === undefined || oldest === this.activeStep) break;
          this.lazyStepPayloads.delete(oldest);
        }
        if (this.activeStep === sIdx) {
          this.applyActiveStep(false);
        } else if (this.plotLineEnabled && this.plotAxis === 'overTime') {
          this.renderPlotOverTime();
        }
      } else {
        const isDifferentFile = this.payload?.header.sourcePath !== decoded.header.sourcePath;
        this.payload = decoded;
        this.slicePayload = null;
        this.lazyStepPayloads.clear();
        this.pendingTimesteps.clear();
        this.customFields = [];
        this.activeCellToSourceCell = null;
        if (isDifferentFile) {
          this.thresholdEnabled = false;
          this.elThreshEnabled.checked = false;
          this.threshMin = -Infinity;
          this.threshMax = Infinity;
          this.elThreshMin.value = '';
          this.elThreshMax.value = '';
          this.sliceMode = 'off';
          this.elSliceMode.value = 'off';
          this.deformEnabled = false;
          this.elDeformEnabled.checked = false;
          this.warpHarmonicEnabled = false;
          this.elWarpHarmonic.checked = false;
          this.outlineEnabled = false;
          this.elChkOutline.checked = false;
          this.outlineActor.setVisibility(false);
        }
        this.onDatasetLoaded();
        this.hideStatus();
      }
    } catch (err) {
      if (entry.kind === 'timestep' && entry.timestepIndex !== undefined) {
        this.pendingTimesteps.delete(entry.timestepIndex);
      }
      this.showError('Failed to decode FEM binary payload', String(err));
    }
  }

  private applyOrbitLod(moving: boolean): void {
    if (!this.payload) return;
    if (moving && this.lodEnabled && !this.lodActive) {
      if (this.representationMode === 'surfaceEdges') {
        this.actor.getProperty().setEdgeVisibility(false);
        this.lodActive = true;
      }
    } else if (!moving && this.lodActive) {
      this.lodActive = false;
      this.applyRepresentation();
    }
  }

  private updateElgaCloudPipeline(): void {
    const stepCtx = this.resolveStepData(this.activeStep);
    const ts = stepCtx?.ts;
    const clouds = (
      ts?.metadata as
        | {
            elgaClouds?: Record<
              string,
              {
                label: string;
                nga: number;
                numPoints?: number;
                points?: number[];
                values?: number[];
                pointsBuffer?: FwbBufferRef;
                valuesBuffer?: FwbBufferRef;
              }
            >;
          }
        | undefined
    )?.elgaClouds;
    const keys = clouds ? Object.keys(clouds) : [];
    const baseName = this.activeFieldName.replace(/_(VMIS|NOEU)$/i, '');
    const matchedKey = keys.find((k) => k === baseName || k === this.activeFieldName) ?? keys[0];
    this.elChkElgaCloud.disabled = !matchedKey;

    if (!this.elgaCloudEnabled || !clouds || !matchedKey || !stepCtx) {
      this.elgaCloudActor.setVisibility(false);
      return;
    }
    const cloud = clouds[matchedKey];
    const flat = cloud.pointsBuffer
      ? stepCtx.payload.sliceFloat32(cloud.pointsBuffer)
      : Float32Array.from(cloud.points ?? []);
    const vals = cloud.valuesBuffer
      ? stepCtx.payload.sliceFloat32(cloud.valuesBuffer)
      : Float32Array.from(cloud.values ?? []);
    const nPts = Math.floor(flat.length / 3);
    if (nPts === 0 || vals.length === 0) {
      this.elgaCloudActor.setVisibility(false);
      return;
    }
    const verts = new Uint32Array(nPts * 2);
    for (let i = 0; i < nPts; i++) {
      verts[i * 2] = 1;
      verts[i * 2 + 1] = i;
    }
    const pObj = vtkPoints.newInstance();
    pObj.setData(flat, 3);
    this.elgaCloudPolyData.setPoints(pObj);
    const vArr = vtkCellArray.newInstance();
    vArr.setData(verts);
    this.elgaCloudPolyData.setVerts(vArr);
    const sDa = vtkDataArray.newInstance({ name: cloud.label, values: vals, numberOfComponents: 1 });
    this.elgaCloudPolyData.getPointData().setScalars(sDa);
    this.elgaCloudPolyData.modified();
    this.elgaCloudActor.setVisibility(true);
  }

  private renderPlotOverTime(): void {
    if (!this.payload || this.payload.header.timesteps.length === 0) return;
    const curStep = this.resolveStepData(this.activeStep);
    if (!curStep) return;
    const targetId = this.lastPickedPointId ?? 0;
    const totalSteps = this.payload.header.timesteps.length;
    const samples: Array<{ timeValue: number; label: string; value: number; xyz: [number, number, number] }> = [];
    const missingSteps: number[] = [];
    for (let sIdx = 0; sIdx < totalSteps; sIdx++) {
      const resolved = this.resolveStepData(sIdx);
      if (!resolved) {
        missingSteps.push(sIdx);
        continue;
      }
      const f = this.getCombinedFields(resolved.ts).find((x) => x.name === this.activeFieldName);
      if (!f) continue;
      const arr = computeScalarArray(f, this.getFieldData(resolved.payload, f), this.activeComponent);
      const pts = resolved.payload.sliceFloat32(resolved.ts.pointsBuffer);
      const idx = Math.min(targetId, Math.max(0, arr.length - 1));
      const ptIdx = f.association === 'point' ? Math.min(targetId, Math.max(0, resolved.ts.numPoints - 1)) : 0;
      samples.push({
        timeValue: resolved.ts.timeValue,
        label: resolved.ts.label,
        value: arr[idx] ?? 0,
        xyz: [pts[ptIdx * 3] ?? 0, pts[ptIdx * 3 + 1] ?? 0, pts[ptIdx * 3 + 2] ?? 0],
      });
    }
    for (const mIdx of missingSteps) {
      if (!this.pendingTimesteps.has(mIdx)) {
        this.pendingTimesteps.add(mIdx);
        vscode.postMessage({ type: 'requestTimestep', timestepIndex: mIdx });
      }
    }
    this.lastTimeSamples = samples;
    if (samples.length === 0) {
      this.elChartSvg.innerHTML = '';
      this.elChartTitle.textContent = `Point Over Time: No values for ${this.activeFieldName}`;
      return;
    }

    const loadedNote = samples.length < totalSteps ? `/${totalSteps} loaded` : ' steps';
    this.elChartTitle.textContent = `Point #${targetId} Over Time (${this.activeFieldName}, ${samples.length}${loadedNote})`;
    this.elChartSvg.innerHTML = renderTimeSeriesSvg(samples, formatNum);
  }

  private renderExtremeTable(): void {
    const rows = extractTopKTuples(
      this.activeRenderPoints,
      this.activeRenderPolys,
      this.activeRenderScalars,
      this.activeRenderAssoc,
      25
    );
    this.lastExtremeRows = rows;
    this.elTableTitle.textContent = `SpreadSheet View: Top-${rows.length} Extremes (${this.activeFieldName})`;
    this.elExtremeTableBody.innerHTML = '';
    if (rows.length === 0) {
      this.elExtremeTableBody.innerHTML = '<tr><td colspan="4">Select a scalar/vector field to inspect values.</td></tr>';
      return;
    }
    rows.forEach((row, idx) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${idx + 1}</td><td>${row.id}</td><td>${formatNum(row.value)}</td><td>(${row.xyz.map((v) => formatNum(v)).join(', ')})</td>`;
      tr.addEventListener('click', () => {
        if (this.activeRenderAssoc === 'point') {
          this.showProbeResult(row.id, row.xyz);
        } else {
          this.elProbeCard.classList.remove('hidden');
          this.elProbeCard.innerHTML = `<div><strong>Cell #${row.id}</strong> (${row.xyz.map((v) => formatNum(v)).join(', ')})</div><div>${this.escapeHtml(this.activeFieldName)}: ${formatNum(row.value)}</div>`;
        }
      });
      this.elExtremeTableBody.appendChild(tr);
    });
  }

  private ensureCompareVtk(): void {
    if (this.webglFailed || this.compareGrw) return;
    this.compareGrw = vtkGenericRenderWindow.newInstance({ background: [0.06, 0.09, 0.16] });
    this.compareGrw.setContainer(this.elCompareViewport);
    this.compareGrw.resize();
    this.compareMapper.setInputData(this.comparePolyData);
    this.compareMapper.setLookupTable(this.lut);
    this.compareMapper.setUseLookupTableScalarRange(true);
    this.compareMapper.setColorModeToMapScalars();
    this.compareMapper.setInterpolateScalarsBeforeMapping(true);
    this.compareActor.setMapper(this.compareMapper);
    const cProp = this.compareActor.getProperty();
    cProp.setEdgeVisibility(true);
    cProp.setEdgeColor(0.12, 0.16, 0.24);
    cProp.setAmbient(0.24);
    cProp.setDiffuse(0.76);
    cProp.setSpecular(0.08);
    cProp.setSpecularPower(20);
    this.compareGrw.getRenderer().addActor(this.compareActor);
  }

  private onCompareLoaded(decoded: DecodedFwbPayload): void {
    this.comparePayload = decoded;
    this.compareVisible = true;
    this.elComparePane.classList.remove('hidden');
    document.getElementById('btn-compare')?.classList.add('active');
    const fname = decoded.header.sourcePath.split(/[\\/]/).pop() ?? 'Compare';
    this.elCompareTitle.textContent = `Compare: ${fname}`;
    this.ensureCompareVtk();
    setTimeout(() => {
      this.resizeViewport();
      this.compareGrw?.resize();
      this.renderCompareView();
      this.compareGrw?.getRenderer().resetCamera();
      this.syncCompareCameraFromPrimary();
      this.compareGrw?.getRenderWindow().render();
    }, 20);
  }

  private syncCompareCameraFromPrimary(): void {
    if (!this.compareVisible || !this.compareLinkCamera || !this.compareGrw || !this.grw || this.webglFailed || this.isSyncingCompareCam) return;
    this.isSyncingCompareCam = true;
    try {
      const camA = this.grw.getRenderer().getActiveCamera();
      const camB = this.compareGrw.getRenderer().getActiveCamera();
      camB.setPosition(...camA.getPosition());
      camB.setFocalPoint(...camA.getFocalPoint());
      camB.setViewUp(...camA.getViewUp());
      camB.setParallelProjection(camA.getParallelProjection());
      if (camA.getParallelProjection()) {
        camB.setParallelScale(camA.getParallelScale());
      }
      this.compareGrw.getRenderer().resetCameraClippingRange();
      this.compareGrw.getRenderWindow().render();
    } finally {
      this.isSyncingCompareCam = false;
    }
  }

  private renderCompareView(): void {
    if (!this.compareVisible || !this.comparePayload || !this.compareGrw) return;
    const stepIdx = Math.min(this.activeStep, Math.max(0, this.comparePayload.header.timesteps.length - 1));
    const tsB = this.comparePayload.header.timesteps[stepIdx];
    if (!tsB) return;

    const ptsB = this.comparePayload.sliceFloat32(tsB.pointsBuffer);
    const polysB = this.comparePayload.sliceUint32(tsB.polysBuffer);
    const linesB = this.comparePayload.sliceUint32(tsB.linesBuffer);

    const pObj = vtkPoints.newInstance();
    pObj.setData(ptsB, 3);
    this.comparePolyData.setPoints(pObj);
    const pArr = vtkCellArray.newInstance();
    pArr.setData(polysB);
    this.comparePolyData.setPolys(pArr);
    const lArr = vtkCellArray.newInstance();
    lArr.setData(linesB);
    this.comparePolyData.setLines(lArr);

    const fieldB = tsB.fields.find((f) => f.name === this.activeFieldName) ?? tsB.fields[0];
    this.comparePolyData.getPointData().setScalars(null as unknown as ReturnType<typeof vtkDataArray.newInstance>);
    this.comparePolyData.getCellData().setScalars(null as unknown as ReturnType<typeof vtkDataArray.newInstance>);

    if (fieldB) {
      let scalarsB = computeScalarArray(fieldB, this.comparePayload.sliceFloat32(fieldB.buffer), this.activeComponent);
      let label = `Compare: ${fieldB.name}`;
      if (this.compareDiffEnabled && this.activeRenderScalars.length > 0) {
        const diff = computeFieldDifference(this.activeRenderScalars, scalarsB);
        if (diff) {
          scalarsB = diff;
          label = `Diff (B−A): ${fieldB.name}`;
          const [dMin, dMax] = arrayMinMax(diff);
          const customPreset = getCustomColormapPreset(this.colormapName);
          const preset = customPreset ?? vtkColorMaps.getPresetByName(this.colormapName);
          if (preset) this.compareLut.applyColorMap(preset as never);
          this.compareLut.setMappingRange(dMin, dMax);
          this.compareLut.updateRange();
          this.compareMapper.setLookupTable(this.compareLut);
          this.compareMapper.setScalarRange(dMin, dMax);
          this.compareMapper.setUseLookupTableScalarRange(true);
        } else {
          label = `Compare: ${fieldB.name} (mesh size mismatch for diff)`;
          this.compareMapper.setLookupTable(this.lut);
          this.compareMapper.setUseLookupTableScalarRange(true);
        }
      } else {
        this.compareMapper.setLookupTable(this.lut);
        this.compareMapper.setUseLookupTableScalarRange(true);
      }
      this.elCompareTitle.textContent = label;
      const da = vtkDataArray.newInstance({ name: label, values: scalarsB, numberOfComponents: 1 });
      if (fieldB.association === 'point') {
        this.comparePolyData.getPointData().setScalars(da);
        this.compareMapper.setScalarMode(ScalarMode.USE_POINT_DATA);
      } else {
        this.comparePolyData.getCellData().setScalars(da);
        this.compareMapper.setScalarMode(ScalarMode.USE_CELL_DATA);
      }
      this.compareMapper.setScalarVisibility(true);
    } else {
      this.compareMapper.setScalarVisibility(false);
    }
    this.comparePolyData.modified();
    this.compareGrw.getRenderWindow().render();
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new FemWebviewApp(appRoot);
}
