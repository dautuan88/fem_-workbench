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
  FwbFieldMeta,
  FwbTimestepMeta,
  HostToWebviewMessage,
  WebviewToHostMessage,
} from '../types/fem.js';
import {
  buildLodDecimatedPolys,
  buildShrunkPolysAndPoints,
  ColorScaleMode,
  computeFieldDifference,
  computeHistogramBins,
  computeMinMaxLocations,
  computeSlicePlaneGeometry,
  computeSurfaceTopologyDiagnostics,
  extractTopKTuples,
  ExtremeTupleRow,
  getDiagnosticGuide,
  MousePreset,
  normalizeVec3,
  parseViewBookmark,
  serializeViewBookmark,
  ViewBookmark,
} from './caeHelpers.js';
import {
  evaluateCalculatorExpression,
  FieldLookupEntry,
  filterPolysByThreshold,
  LineSample,
  sampleScalarAlongLine,
} from './filters.js';

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
};

const vscode = acquireVsCodeApi();

const COLORMAP_CHOICES = [
  'Cool to Warm',
  'Cool to Warm (Extended)',
  'Viridis (matplotlib)',
  'Plasma (matplotlib)',
  'Inferno (matplotlib)',
  'Blue to Red Rainbow',
  'jet',
  'Grayscale',
];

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

  if (componentMode === '__von_mises__' && (nc === 6 || nc === 9)) {
    const out = new Float32Array(n);
    const upper = field.componentNames.map((c) => c.toUpperCase());
    const isCodeAster =
      nc === 6 && upper.length >= 6 && (upper[4].includes('XZ') || upper[4].includes('SIXZ'));
    const isVoigt =
      nc === 6 &&
      !isCodeAster &&
      upper.length >= 6 &&
      (upper[3].includes('YZ') || upper[3].includes('SIYZ'));
    for (let i = 0; i < n; i++) {
      const b = i * nc;
      const sxx = raw[b];
      const syy = nc === 9 ? raw[b + 4] : raw[b + 1];
      const szz = nc === 9 ? raw[b + 8] : raw[b + 2];
      let sxy = 0;
      let syz = 0;
      let sxz = 0;
      if (nc === 9) {
        sxy = 0.5 * (raw[b + 1] + raw[b + 3]);
        sxz = 0.5 * (raw[b + 2] + raw[b + 6]);
        syz = 0.5 * (raw[b + 5] + raw[b + 7]);
      } else if (isCodeAster) {
        sxy = raw[b + 3];
        sxz = raw[b + 4];
        syz = raw[b + 5];
      } else if (isVoigt) {
        syz = raw[b + 3];
        sxz = raw[b + 4];
        sxy = raw[b + 5];
      } else {
        sxy = raw[b + 3];
        syz = raw[b + 4];
        sxz = raw[b + 5];
      }
      const vmSq =
        0.5 * ((sxx - syy) ** 2 + (syy - szz) ** 2 + (szz - sxx) ** 2) +
        3 * (sxy * sxy + syz * syz + sxz * sxz);
      out[i] = Math.sqrt(Math.max(0, vmSq));
    }
    return out;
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
  private lodEnabled = false;
  private lodActive = false;
  private lodPolyData = vtkPolyData.newInstance();
  private lastPickedPointId: number | null = null;
  private lastTimeSamples: Array<{ timeValue: number; label: string; value: number; xyz: [number, number, number] }> = [];
  private customFields: CustomCalcField[] = [];
  private activeStep = 0;
  private activeFieldName = '__solid__';
  private activeComponent = '__magnitude__';
  private colormapName = 'Cool to Warm';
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
  private deformFieldName = '';
  private deformScale = 1.0;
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
  private measureEnabled = false;
  private measurePts: Array<[number, number, number]> = [];
  private minMaxPinsEnabled = false;
  private minMaxWorldPts: {
    minPos: [number, number, number];
    maxPos: [number, number, number];
    minVal: number;
    maxVal: number;
  } | null = null;
  private axesEnabled = true;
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
    { total: number; buffer: Uint8Array; kind: 'dataset' | 'slice' | 'compare' }
  >();

  // VTK pipeline objects
  private grw!: ReturnType<typeof vtkGenericRenderWindow.newInstance>;
  private polyData = vtkPolyData.newInstance();
  private mapper = vtkMapper.newInstance();
  private actor = vtkActor.newInstance();
  private lut = vtkColorTransferFunction.newInstance();
  private plane = vtkPlane.newInstance();
  private clipper = vtkClipPolyData.newInstance();
  private cutter = vtkCutter.newInstance();
  private outlineFilter = vtkOutlineFilter.newInstance();
  private outlineMapper = vtkMapper.newInstance();
  private outlineActor = vtkActor.newInstance();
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
  private elPipelineList!: HTMLElement;
  private elGroupsSection!: HTMLElement;
  private elGroupChips!: HTMLElement;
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
  private elDeformScale!: HTMLInputElement;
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

  constructor(root: HTMLElement) {
    this.buildDom(root);
    this.initVtk();
    this.bindEvents();
    window.addEventListener('message', (ev) => this.handleMessage(ev.data as HostToWebviewMessage));
    vscode.postMessage({ type: 'ready' });
  }

  private buildDom(root: HTMLElement): void {
    root.innerHTML = `
      <div id="fw-root" class="fw-root">
        <header class="fw-topbar">
          <div class="fw-title-group">
            <button id="btn-toggle-sidebar" class="fw-btn" title="Toggle Sidebar & Pipeline (Pipeline)">Pipeline</button>
            <span id="lbl-filename" class="fw-filename">FEM 3D Viewer</span>
            <span id="lbl-solver" class="fw-badge">VTK</span>
            <span id="lbl-stats" class="fw-stats"></span>
          </div>
          <div class="fw-actions">
            <button id="btn-probe" class="fw-btn" title="Probe point values [P]">Probe</button>
            <button id="btn-measure" class="fw-btn" title="Measure 2-point distance [M]">Measure</button>
            <button id="btn-minmax" class="fw-btn" title="Show 3D Min/Max pins">Min/Max</button>
            <button id="btn-plot-line" class="fw-btn" title="Plot Over Line or Over Time profile">Plot</button>
            <button id="btn-table" class="fw-btn" title="Top-25 Extreme Nodes/Cells SpreadSheet">Table</button>
            <button id="btn-compare" class="fw-btn" title="Side-by-side Split Compare & Diff (B - A)">Compare</button>
            <div class="fw-menu-popover">
              <button id="btn-screenshot" class="fw-btn" title="Export viewport or report PNG">PNG ▾</button>
              <div id="screenshot-menu" class="fw-menu-list hidden">
                <button id="btn-shot-1x" class="fw-btn">Capture Current View (PNG)</button>
                <button id="btn-shot-report" class="fw-btn">Report 2x (White BG + Legend)</button>
                <button id="btn-shot-alpha" class="fw-btn">Report 2x (Transparent BG)</button>
              </div>
            </div>
            <button id="btn-reset-cam" class="fw-btn" title="Fit / Reset Camera [F / R]">Reset View</button>
            <button id="btn-focus-hud" class="fw-btn" title="Toggle Focus HUD [H]">Focus</button>
            <button id="btn-reload" class="fw-btn" title="Reload file">Reload</button>
          </div>
        </header>

        <div class="fw-main">
          <aside id="sidebar" class="fw-sidebar">
            <div id="warnings-box"></div>

            <div class="fw-tab-bar" role="tablist">
              <button class="fw-tab-btn active" data-tab="all">All</button>
              <button class="fw-tab-btn" data-tab="model">Model</button>
              <button class="fw-tab-btn" data-tab="color">Color</button>
              <button class="fw-tab-btn" data-tab="filters">Filters</button>
              <button id="tab-btn-gmsh" class="fw-tab-btn" data-tab="gmsh" style="display:none">Gmsh</button>
            </div>

            <div class="fw-section">
              <div class="fw-section-title">Pipeline Browser</div>
              <div id="pipeline-list" class="fw-pipeline-list"></div>
            </div>

            <div id="gmsh-section" class="fw-section" data-cat="gmsh" style="display:none">
              <div class="fw-section-title">Gmsh Desktop Studio</div>
              <div class="fw-gmsh-grid">
                <button id="btn-gmsh-1d" class="fw-btn">1D</button>
                <button id="btn-gmsh-2d" class="fw-btn">2D</button>
                <button id="btn-gmsh-3d" class="fw-btn">3D</button>
                <button id="btn-gmsh-refine" class="fw-btn">Refine</button>
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-recombine" type="checkbox" /> Recombine Quad/Hex</label>
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-autoremesh" type="checkbox" /> Auto-Remesh on Save</label>
              </div>
              <div class="fw-row">
                <label>Order</label>
                <select id="sel-gmsh-order" class="fw-select">
                  <option value="1" selected>1st Order (Linear)</option>
                  <option value="2">2nd Order (Quadratic)</option>
                </select>
              </div>
              <div class="fw-row">
                <label>Size Factor</label>
                <input id="inp-gmsh-size" class="fw-input" type="number" step="0.1" min="0.1" max="10" value="1.0" />
              </div>
              <div class="fw-row">
                <label>2D Algo</label>
                <select id="sel-gmsh-algo2d" class="fw-select">
                  <option value="6" selected>Frontal-Delaunay</option>
                  <option value="5">Delaunay</option>
                  <option value="1">MeshAdapt</option>
                  <option value="2">Automatic</option>
                </select>
              </div>
              <div class="fw-row">
                <label>3D Algo</label>
                <select id="sel-gmsh-algo3d" class="fw-select">
                  <option value="1" selected>Delaunay</option>
                  <option value="10">HXT (Parallel)</option>
                  <option value="4">Frontal</option>
                </select>
              </div>
              <div class="fw-row">
                <label>Smoothing</label>
                <input id="inp-gmsh-smooth" class="fw-input" type="number" min="0" max="50" step="1" value="0" title="Laplace 2D smoothing iterations" />
              </div>
              <div class="fw-row">
                <label><input id="chk-gmsh-curvature" type="checkbox" /> Curvature Sizing</label>
              </div>
              <div class="fw-row">
                <label>Optimize</label>
                <select id="sel-gmsh-optimize" class="fw-select">
                  <option value="none" selected>None</option>
                  <option value="Netgen">Netgen (3D)</option>
                  <option value="HighOrder">HighOrder (P2)</option>
                </select>
              </div>
              <div class="fw-row">
                <label><input id="chk-cad-curves" type="checkbox" checked /> CAD Curves</label>
                <label><input id="chk-cad-points" type="checkbox" checked /> CAD Pts</label>
              </div>
              <div class="fw-row">
                <button id="btn-gmsh-pick-cad" class="fw-btn" style="width:100%" title="Click a surface in 3D view to inspect its CAD Tag and insert Physical Group / MeshSize into .geo/.py">Pick CAD Surface Tag</button>
              </div>
              <div id="gmsh-cad-inspector" class="fw-entity-card hidden"></div>
              <div id="gmsh-entities-list" class="fw-gmsh-entities"></div>
              <div class="fw-row">
                <select id="sel-gmsh-export" class="fw-select">
                  <option value="med">.med (Code_Aster)</option>
                  <option value="vtu">.vtu (ParaView)</option>
                  <option value="msh">.msh (Gmsh)</option>
                  <option value="inp">.inp (Abaqus)</option>
                  <option value="stl">.stl (Surface)</option>
                </select>
                <button id="btn-gmsh-export" class="fw-btn">Export</button>
              </div>
            </div>

            <div id="quality-section" class="fw-section" data-cat="model" style="display:none">
              <div class="fw-section-title">Mesh Quality &amp; Topology</div>
              <div class="fw-triple-grid">
                <button id="btn-gmsh-q-sicn" class="fw-btn">SICN</button>
                <button id="btn-gmsh-q-gamma" class="fw-btn">Gamma</button>
                <button id="btn-gmsh-q-ar" class="fw-btn">AR</button>
              </div>
              <div class="fw-row">
                <button id="btn-isolate-bad-q" class="fw-btn" style="width:100%">Isolate Bad (SICN &lt; 0.2)</button>
              </div>
              <div class="fw-row">
                <button id="btn-free-edges" class="fw-btn" title="Highlight open free boundary and non-manifold edges">Free Edges</button>
                <span id="lbl-topo-status" class="fw-status-badge">—</span>
              </div>
              <svg id="quality-histogram" class="fw-quality-hist" viewBox="0 0 220 54"></svg>
              <div id="gmsh-quality-summary" class="fw-quality-summary"></div>
            </div>

            <div id="groups-section" class="fw-section" data-cat="model" style="display:none">
              <div class="fw-section-title">Physical Groups & Sets</div>
              <div id="bc-load-bar" class="fw-row" style="display:none">
                <label><input id="chk-bc-symbols" type="checkbox" checked /> BC/Load 3D</label>
                <span id="bc-load-badge" class="fw-status-badge"></span>
              </div>
              <div id="group-chips" class="fw-group-chips"></div>
            </div>

            <details class="fw-accordion" data-cat="color" open>
              <summary>Representation &amp; Camera</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Style [W]</label>
                  <select id="sel-repr" class="fw-select">
                    <option value="surfaceEdges">Surface + Edges</option>
                    <option value="surface">Surface</option>
                    <option value="wireframe">Wireframe</option>
                    <option value="points">Points</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Opacity</label>
                  <input id="rng-opacity" type="range" min="0.1" max="1" step="0.05" value="1" />
                </div>
                <div class="fw-row">
                  <label>Shrink <span id="lbl-shrink">1.00</span></label>
                  <input id="rng-shrink" type="range" min="0.6" max="1" step="0.05" value="1" title="Shrink elements toward centroid to inspect interior connectivity" />
                </div>
                <div class="fw-row">
                  <label title="Decimate mesh during mouse orbit for 500k+ meshes"><input id="chk-lod" type="checkbox" /> Orbit LOD</label>
                  <label title="Show unsmoothed Code_Aster ELGA Gauss points"><input id="chk-elga-cloud" type="checkbox" /> ELGA Points</label>
                </div>
                <div class="fw-row">
                  <label>Backdrop</label>
                  <select id="sel-bg" class="fw-select">
                    <option value="slate">Slate Dark</option>
                    <option value="navy">Deep Blue</option>
                    <option value="light">Engineering Light</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Mouse</label>
                  <select id="sel-mouse-preset" class="fw-select" title="Left/Middle/Right orbit/pan/zoom convention">
                    <option value="paraview" selected>ParaView / VTK</option>
                    <option value="gmsh">Gmsh (L:Rot, R:Pan, M:Zoom)</option>
                    <option value="abaqus">Abaqus/ANSYS (M:Rot, R:Pan)</option>
                    <option value="macTrackpad">Mac Trackpad (Pinch Zoom)</option>
                  </select>
                </div>
                <div class="fw-btn-grid">
                  <button class="fw-btn cam-preset" data-view="iso" title="Isometric [6]">Iso</button>
                  <button class="fw-btn cam-preset" data-view="x" title="+X View [1]">+X</button>
                  <button class="fw-btn cam-preset" data-view="y" title="+Y View [3]">+Y</button>
                  <button class="fw-btn cam-preset" data-view="z" title="+Z View [5]">+Z</button>
                  <button id="btn-axes" class="fw-btn active">Axes</button>
                </div>
                <div class="fw-range-pair">
                  <button id="btn-save-view" class="fw-btn" title="Save .fwb-view.json bookmark">Save View</button>
                  <button id="btn-load-view" class="fw-btn" title="Load .fwb-view.json bookmark">Load View</button>
                </div>
              </div>
            </details>

            <details class="fw-accordion" data-cat="color" open>
              <summary>Coloring &amp; Engineering Scale</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Field</label>
                  <select id="sel-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Comp</label>
                  <select id="sel-comp" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Palette</label>
                  <select id="sel-cmap" class="fw-select"></select>
                </div>
                <div class="fw-range-pair">
                  <select id="sel-cmap-bands" class="fw-select" title="Colorbar contour bands">
                    <option value="256" selected>Smooth</option>
                    <option value="8">8 Bands</option>
                    <option value="12">12 Bands</option>
                    <option value="16">16 Bands</option>
                  </select>
                  <select id="sel-cmap-scale" class="fw-select" title="Color mapping scale">
                    <option value="linear" selected>Linear</option>
                    <option value="log10">Log10</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Unit</label>
                  <input id="inp-color-unit" class="fw-input" type="text" placeholder="Auto (e.g. MPa, mm)" />
                </div>
                <div class="fw-row">
                  <label><input id="chk-autorange" type="checkbox" checked /> Auto Range</label>
                  <button id="btn-reset-range" class="fw-btn">Fit</button>
                </div>
                <div class="fw-range-pair">
                  <input id="inp-min" class="fw-input" type="number" step="any" placeholder="Min" disabled />
                  <input id="inp-max" class="fw-input" type="number" step="any" placeholder="Max" disabled />
                </div>
                <div class="fw-row">
                  <label title="Highlight values above Yield / Allowable Limit in red"><input id="chk-yield-clamp" type="checkbox" /> Yield Cap (Re)</label>
                  <input id="inp-yield-limit" class="fw-input" type="number" step="any" value="250" style="width:92px" />
                </div>
              </div>
            </details>

            <details id="acc-warp" class="fw-accordion" data-cat="filters">
              <summary>Filter: Warp By Vector</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-deform" type="checkbox" /> Enable Warp</label>
                </div>
                <div class="fw-row">
                  <label>Vector</label>
                  <select id="sel-deform-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Scale</label>
                  <input id="inp-deform-scale" class="fw-input" type="number" step="any" value="1" />
                </div>
                <div class="fw-row">
                  <label title="Oscillate displacement sinusoidally (~sin ωt for modal / harmonic views)"><input id="chk-warp-harmonic" type="checkbox" /> Modal ~sin(ωt)</label>
                  <button id="btn-warp-play" class="fw-btn" disabled>Animate Mode</button>
                </div>
              </div>
            </details>

            <details id="acc-thresh" class="fw-accordion" data-cat="filters">
              <summary>Filter: Threshold</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-thresh" type="checkbox" /> Isolate Range</label>
                  <button id="btn-thresh-fit" class="fw-btn">Auto</button>
                </div>
                <div class="fw-range-pair">
                  <input id="inp-thresh-min" class="fw-input" type="number" step="any" placeholder="Min" />
                  <input id="inp-thresh-max" class="fw-input" type="number" step="any" placeholder="Max" />
                </div>
              </div>
            </details>

            <details id="acc-slice" class="fw-accordion" data-cat="filters">
              <summary>Filter: Clip / Solid Slice</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label>Mode</label>
                  <select id="sel-slice-mode" class="fw-select">
                    <option value="off">Off</option>
                    <option value="clip">Clip (Half-Space)</option>
                    <option value="slice">Surface Contour Cut</option>
                    <option value="volumeSlice">Solid Volumetric Slice (Python)</option>
                  </select>
                </div>
                <div class="fw-row">
                  <label>Preset</label>
                  <select id="sel-slice-axis" class="fw-select">
                    <option value="x">X Normal (1, 0, 0)</option>
                    <option value="y">Y Normal (0, 1, 0)</option>
                    <option value="z" selected>Z Normal (0, 0, 1)</option>
                    <option value="diag">45° XZ Normal</option>
                    <option value="custom">Custom Normal</option>
                  </select>
                </div>
                <div class="fw-triple-grid">
                  <input id="inp-slice-nx" class="fw-input" type="number" step="0.1" value="0" title="Normal X" />
                  <input id="inp-slice-ny" class="fw-input" type="number" step="0.1" value="0" title="Normal Y" />
                  <input id="inp-slice-nz" class="fw-input" type="number" step="0.1" value="1" title="Normal Z" />
                </div>
                <div class="fw-row">
                  <label>Offset</label>
                  <input id="rng-slice-pos" type="range" min="0" max="100" value="50" />
                </div>
                <div class="fw-row">
                  <label><input id="chk-slice-flip" type="checkbox" /> Flip Normal</label>
                  <label><input id="chk-slice-preview" type="checkbox" checked /> Plane Gizmo</label>
                </div>
              </div>
            </details>

            <details id="acc-glyph" class="fw-accordion" data-cat="filters">
              <summary>Filter: 3D Vector Glyphs</summary>
              <div class="fw-accordion-body">
                <div class="fw-row">
                  <label><input id="chk-glyph" type="checkbox" /> Show Arrows</label>
                </div>
                <div class="fw-row">
                  <label>Vector</label>
                  <select id="sel-glyph-field" class="fw-select"></select>
                </div>
                <div class="fw-row">
                  <label>Stride</label>
                  <input id="inp-glyph-stride" class="fw-input" type="number" min="1" max="100" value="2" />
                </div>
                <div class="fw-row">
                  <label>Scale</label>
                  <input id="inp-glyph-scale" class="fw-input" type="number" step="any" value="1" />
                </div>
              </div>
            </details>

            <details id="acc-calc" class="fw-accordion" data-cat="filters">
              <summary>Filter: Calculator</summary>
              <div class="fw-accordion-body">
                <input id="inp-calc-name" class="fw-input" type="text" placeholder="Result name (e.g. Disp_mm)" />
                <input id="inp-calc-expr" class="fw-input" type="text" placeholder="Formula: mag(DEPL) * 1000" />
                <div class="fw-row">
                  <button id="btn-calc-apply" class="fw-btn" style="width:100%">Compute Derived Field</button>
                </div>
                <div id="calc-error" style="color:#fca5a5;font-size:10px;"></div>
              </div>
            </details>
          </aside>

          <div id="sidebar-resizer" class="fw-resizer" title="Drag to resize sidebar"></div>

          <div id="viewport" class="fw-viewport">
            <button id="btn-exit-focus" class="fw-focus-pill hidden">Exit Focus [H]</button>

            <div id="viewcube" class="fw-viewcube" title="Quick Camera Views">
              <button class="fw-btn cam-preset fw-viewcube-iso" data-view="iso">Iso [6]</button>
              <button class="fw-btn cam-preset" data-view="x">+X</button>
              <button class="fw-btn cam-preset" data-view="-x">-X</button>
              <button class="fw-btn cam-preset" data-view="y">+Y</button>
              <button class="fw-btn cam-preset" data-view="-y">-Y</button>
              <button class="fw-btn cam-preset" data-view="z">+Z</button>
              <button class="fw-btn cam-preset" data-view="-z">-Z</button>
            </div>

            <div id="pin-layer" class="fw-pin-layer">
              <div id="pin-max" class="fw-pin max hidden"></div>
              <div id="pin-min" class="fw-pin min hidden"></div>
            </div>
          </div>

          <div id="compare-pane" class="fw-compare-pane hidden">
            <div class="fw-compare-header">
              <strong id="lbl-compare-title">Compare (B)</strong>
              <div class="fw-actions">
                <label><input id="chk-compare-link" type="checkbox" checked /> Link Cam</label>
                <label title="Compute (B - A) when meshes share node/cell count"><input id="chk-compare-diff" type="checkbox" /> Diff (B−A)</label>
                <button id="btn-compare-close" class="fw-btn">Close</button>
              </div>
            </div>
            <div id="compare-viewport" class="fw-compare-viewport"></div>
          </div>

          <div id="probe-card" class="fw-probe-card hidden"></div>
          <div id="measure-card" class="fw-measure-card hidden"></div>

          <div id="colorbar" class="fw-colorbar hidden">
            <div id="cb-title" class="fw-colorbar-title"></div>
            <div id="cb-sub" class="fw-colorbar-sub"></div>
            <div class="fw-colorbar-body">
              <canvas id="cb-canvas" width="18" height="140"></canvas>
              <div class="fw-colorbar-ticks">
                <span id="cb-max">1</span>
                <span id="cb-mid">0.5</span>
                <span id="cb-min">0</span>
              </div>
            </div>
          </div>

          <div id="status-overlay" class="fw-overlay-status">
            <div id="status-text">Waiting for FEM mesh data...</div>
          </div>
        </div>

        <section id="chart-drawer" class="fw-chart-drawer hidden">
          <div class="fw-chart-header">
            <strong id="chart-title">Plot Over Line</strong>
            <div class="fw-actions">
              <select id="sel-plot-axis" class="fw-select" style="width:145px">
                <option value="x">Centerline X</option>
                <option value="y">Centerline Y</option>
                <option value="z">Centerline Z</option>
                <option value="picked">Picked A → B Line</option>
                <option value="overTime">Point Over Time</option>
              </select>
              <button id="btn-export-csv" class="fw-btn">Export CSV</button>
              <button id="btn-close-chart" class="fw-btn">Close</button>
            </div>
          </div>
          <svg id="chart-svg" class="fw-chart-svg" viewBox="0 0 640 120" preserveAspectRatio="none"></svg>
        </section>

        <section id="table-drawer" class="fw-table-drawer hidden">
          <div class="fw-chart-header">
            <strong id="table-title">SpreadSheet View (Top-25 Extremes)</strong>
            <div class="fw-actions">
              <button id="btn-table-csv" class="fw-btn">Export CSV</button>
              <button id="btn-close-table" class="fw-btn">Close</button>
            </div>
          </div>
          <table class="fw-extreme-table">
            <thead>
              <tr><th>#</th><th>Tuple ID</th><th>Value</th><th>Coordinates (X, Y, Z)</th></tr>
            </thead>
            <tbody id="extreme-table-body"></tbody>
          </table>
        </section>

        <footer id="timebar" class="fw-timebar hidden">
          <button id="btn-prev-step" class="fw-btn">Prev</button>
          <button id="btn-play" class="fw-btn" title="Play/Pause [Space]">Play</button>
          <button id="btn-next-step" class="fw-btn">Next</button>
          <input id="rng-step" type="range" min="0" max="0" value="0" style="flex:1" />
          <span id="lbl-time" class="fw-time-label">Step 0</span>
          <label title="Loop back and forth across steps"><input id="chk-time-bounce" type="checkbox" /> Bounce</label>
          <label title="Lock colorbar Min/Max across all timesteps"><input id="chk-global-range" type="checkbox" /> Global Range</label>
          <select id="sel-fps" class="fw-select" style="width:74px">
            <option value="1">1 fps</option>
            <option value="2" selected>2 fps</option>
            <option value="5">5 fps</option>
            <option value="10">10 fps</option>
          </select>
        </footer>
      </div>
    `;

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
    this.elPipelineList = root.querySelector('#pipeline-list')!;
    this.elGmshSection = root.querySelector('#gmsh-section')!;
    this.elQualitySection = root.querySelector('#quality-section')!;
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
    this.elDeformScale = root.querySelector('#inp-deform-scale')!;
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

    for (const name of COLORMAP_CHOICES) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      this.elCmapSelect.appendChild(opt);
    }
    this.elCmapSelect.value = this.colormapName;
  }

  private initVtk(): void {
    this.grw = vtkGenericRenderWindow.newInstance({ background: [0.06, 0.09, 0.16] });
    this.grw.setContainer(this.elViewport);
    this.grw.resize();

    const renderer = this.grw.getRenderer();

    this.mapper.setInputData(this.polyData);
    this.mapper.setLookupTable(this.lut);
    this.mapper.setUseLookupTableScalarRange(true);
    this.mapper.setColorModeToMapScalars();

    this.actor.setMapper(this.mapper);
    this.actor.getProperty().setEdgeVisibility(true);
    this.actor.getProperty().setEdgeColor(0.15, 0.2, 0.28);
    this.actor.getProperty().setLineWidth(1.5);
    this.actor.getProperty().setPointSize(5);
    renderer.addActor(this.actor);

    // Outline filter actor (ParaView Bounding Box)
    this.outlineFilter.setInputData(this.polyData);
    this.outlineMapper.setInputConnection(this.outlineFilter.getOutputPort());
    this.outlineActor.setMapper(this.outlineMapper);
    this.outlineActor.getProperty().setColor(0.55, 0.8, 0.98);
    this.outlineActor.setVisibility(false);
    renderer.addActor(this.outlineActor);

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

    // Interactive Slice / Clip preview quad gizmo
    this.slicePreviewMapper.setInputConnection(this.slicePlaneSource.getOutputPort());
    this.slicePreviewActor.setMapper(this.slicePreviewMapper);
    this.slicePreviewActor.getProperty().setColor(0.22, 0.74, 0.97);
    this.slicePreviewActor.getProperty().setOpacity(0.16);
    this.slicePreviewActor.getProperty().setEdgeVisibility(true);
    this.slicePreviewActor.getProperty().setEdgeColor(0.22, 0.74, 0.97);
    this.slicePreviewActor.getProperty().setLineWidth(2);
    this.slicePreviewActor.setUseBounds(false);
    this.slicePreviewActor.setVisibility(false);
    renderer.addActor(this.slicePreviewActor);

    // 2-point Distance measurement line overlay
    this.measureMapper.setInputConnection(this.measureLineSource.getOutputPort());
    this.measureActor.setMapper(this.measureMapper);
    this.measureActor.getProperty().setColor(0.98, 0.75, 0.14);
    this.measureActor.getProperty().setLineWidth(3);
    this.measureActor.setUseBounds(false);
    this.measureActor.setVisibility(false);
    renderer.addActor(this.measureActor);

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
      this.syncCompareCameraFromPrimary();
    });
    const interactor = this.grw.getInteractor();
    interactor.onStartInteraction(() => this.applyOrbitLod(true));
    interactor.onEndInteraction(() => this.applyOrbitLod(false));

    const ro = new ResizeObserver(() => {
      this.grw.resize();
      this.compareGrw?.resize();
      this.updateMinMaxPinsScreenPos();
    });
    ro.observe(this.elViewport);
  }

  private applyMousePreset(preset: MousePreset): void {
    this.mousePreset = preset;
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
    const isGmsh =
      h.solverHint === 'gmsh' ||
      h.format === 'msh' ||
      h.format === 'geo' ||
      h.format === 'py' ||
      h.format === 'step' ||
      h.format === 'stp' ||
      h.format === 'brep';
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
    setTimeout(() => this.grw.resize(), 15);
  }

  private bindEvents(): void {
    document.getElementById('btn-toggle-sidebar')?.addEventListener('click', () => {
      this.elSidebar.classList.toggle('collapsed');
      this.elSidebarResizer.classList.toggle('hidden', this.elSidebar.classList.contains('collapsed'));
      setTimeout(() => this.grw.resize(), 10);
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
        this.grw.resize();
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
      } else if (k === 'm') {
        ev.preventDefault();
        document.getElementById('btn-measure')?.click();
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
      } else if (ev.key === 'Escape') {
        if (this.probeEnabled) document.getElementById('btn-probe')?.click();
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
    document.getElementById('btn-shot-alpha')?.addEventListener('click', () => {
      shotMenu.classList.add('hidden');
      void this.exportScreenshotPng('transparent');
    });

    document.getElementById('btn-save-view')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'saveViewBookmark', json: serializeViewBookmark(this.collectViewBookmark()) });
    });
    document.getElementById('btn-load-view')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'loadViewBookmark' });
    });

    const btnProbe = document.getElementById('btn-probe')!;
    const btnMeasure = document.getElementById('btn-measure')!;
    const btnMinMax = document.getElementById('btn-minmax')!;
    btnProbe.addEventListener('click', () => {
      this.probeEnabled = !this.probeEnabled;
      if (this.probeEnabled) {
        this.measureEnabled = false;
        this.pickCadEnabled = false;
        this.elGmshBtnPickCad.classList.remove('active');
        btnMeasure.classList.remove('active');
        this.measureActor.setVisibility(false);
        this.elMeasureCard.classList.add('hidden');
      }
      btnProbe.classList.toggle('active', this.probeEnabled);
      if (!this.probeEnabled) this.elProbeCard.classList.add('hidden');
    });
    btnMeasure.addEventListener('click', () => {
      this.measureEnabled = !this.measureEnabled;
      btnMeasure.classList.toggle('active', this.measureEnabled);
      if (this.measureEnabled) {
        this.probeEnabled = false;
        this.pickCadEnabled = false;
        this.elGmshBtnPickCad.classList.remove('active');
        btnProbe.classList.remove('active');
        this.elProbeCard.classList.add('hidden');
        this.measurePts = [];
        this.elMeasureCard.classList.remove('hidden');
        this.elMeasureCard.textContent = 'Measure: Click Point A on mesh...';
      } else {
        this.measurePts = [];
        this.measureActor.setVisibility(false);
        this.elMeasureCard.classList.add('hidden');
        this.grw.getRenderWindow().render();
      }
    });
    btnMinMax.addEventListener('click', () => {
      this.minMaxPinsEnabled = !this.minMaxPinsEnabled;
      btnMinMax.classList.toggle('active', this.minMaxPinsEnabled);
      this.updateMinMaxPinsScreenPos();
    });

    const btnPlot = document.getElementById('btn-plot-line')!;
    btnPlot.addEventListener('click', () => {
      this.plotLineEnabled = !this.plotLineEnabled;
      btnPlot.classList.toggle('active', this.plotLineEnabled);
      this.elChartDrawer.classList.toggle('hidden', !this.plotLineEnabled);
      this.pickLineActor.setVisibility(this.plotLineEnabled && this.plotAxis === 'picked' && this.pickedLinePts.length === 2);
      if (this.plotLineEnabled) this.updatePlotOverLine();
      else this.grw.getRenderWindow().render();
      this.renderPipelineBrowser();
    });
    document.getElementById('btn-close-chart')?.addEventListener('click', () => {
      this.plotLineEnabled = false;
      btnPlot.classList.remove('active');
      this.elChartDrawer.classList.add('hidden');
      this.pickLineActor.setVisibility(false);
      this.grw.getRenderWindow().render();
      this.renderPipelineBrowser();
    });
    this.elPlotAxis.addEventListener('change', () => {
      this.plotAxis = this.elPlotAxis.value as typeof this.plotAxis;
      if (this.plotAxis === 'picked' && this.pickedLinePts.length < 2) {
        this.elChartTitle.textContent = 'Plot Over Line (Click Point A then Point B on 3D mesh)';
        this.elChartSvg.innerHTML = '';
        this.pickLineActor.setVisibility(false);
        this.grw.getRenderWindow().render();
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
      }
      const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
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
      const rows = [
        'rank,id,value,x,y,z',
        ...this.lastExtremeRows.map(
          (r, idx) => `${idx + 1},${r.id},${r.value},${r.xyz[0]},${r.xyz[1]},${r.xyz[2]}`
        ),
      ];
      const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `extremes_${this.activeFieldName}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById('btn-compare')?.addEventListener('click', () => {
      vscode.postMessage({ type: 'requestCompareFile' });
    });
    document.getElementById('btn-compare-close')?.addEventListener('click', () => {
      this.compareVisible = false;
      this.comparePayload = null;
      this.elComparePane.classList.add('hidden');
      document.getElementById('btn-compare')?.classList.remove('active');
      setTimeout(() => this.grw.resize(), 15);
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
      this.grw.getRenderWindow().render();
    });

    document.getElementById('sel-repr')?.addEventListener('change', (e) => {
      this.representationMode = (e.target as HTMLSelectElement).value as typeof this.representationMode;
      this.applyRepresentation();
    });

    document.getElementById('rng-opacity')?.addEventListener('input', (e) => {
      this.opacity = parseFloat((e.target as HTMLInputElement).value);
      this.actor.getProperty().setOpacity(this.opacity);
      this.grw.getRenderWindow().render();
    });

    this.elShrinkRange.addEventListener('input', () => {
      this.shrinkFactor = parseFloat(this.elShrinkRange.value) || 1.0;
      this.elShrinkLabel.textContent = this.shrinkFactor.toFixed(2);
      this.applyActiveStep(false);
    });

    document.getElementById('sel-bg')?.addEventListener('change', (e) => {
      this.bgMode = (e.target as HTMLSelectElement).value as typeof this.bgMode;
      const bgMap: Record<typeof this.bgMode, [number, number, number]> = {
        slate: [0.06, 0.09, 0.16],
        navy: [0.03, 0.07, 0.18],
        light: [0.97, 0.98, 0.99],
      };
      this.grw.getRenderer().setBackground(...bgMap[this.bgMode]);
      this.grw.getRenderWindow().render();
    });

    this.elMousePreset.addEventListener('change', () => {
      this.applyMousePreset(this.elMousePreset.value as MousePreset);
    });

    this.elCmapBands.addEventListener('change', () => {
      this.colorBands = parseInt(this.elCmapBands.value, 10) || 256;
      this.applyActiveStep(false);
    });
    this.elCmapScale.addEventListener('change', () => {
      this.colorScale = this.elCmapScale.value as ColorScaleMode;
      this.applyActiveStep(false);
    });
    this.elColorUnit.addEventListener('change', () => {
      this.colorUnit = this.elColorUnit.value.trim();
      this.applyActiveStep(false);
    });
    this.elYieldClamp.addEventListener('change', () => {
      this.yieldClampEnabled = this.elYieldClamp.checked;
      this.applyActiveStep(false);
    });
    this.elYieldLimit.addEventListener('change', () => {
      this.yieldLimit = parseFloat(this.elYieldLimit.value) || 250;
      if (this.yieldClampEnabled) this.applyActiveStep(false);
    });
    this.elGlobalRange.addEventListener('change', () => {
      this.globalRangeLocked = this.elGlobalRange.checked;
      this.applyActiveStep(false);
    });
    this.elTimeBounce.addEventListener('change', () => {
      this.playBounce = this.elTimeBounce.checked;
    });

    document.querySelectorAll('.cam-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = (btn as HTMLElement).dataset.view ?? 'iso';
        this.setCameraPreset(view);
      });
    });

    const btnAxes = document.getElementById('btn-axes')!;
    btnAxes.addEventListener('click', () => {
      this.axesEnabled = !this.axesEnabled;
      btnAxes.classList.toggle('active', this.axesEnabled);
      this.orientationWidget?.setEnabled(this.axesEnabled);
      this.grw.getRenderWindow().render();
    });

    this.elFieldSelect.addEventListener('change', () => {
      this.activeFieldName = this.elFieldSelect.value;
      this.populateComponentSelector();
      this.autoRange = true;
      this.elAutoRange.checked = true;
      this.elRangeMin.disabled = true;
      this.elRangeMax.disabled = true;
      this.applyActiveStep(false);
    });

    this.elCompSelect.addEventListener('change', () => {
      this.activeComponent = this.elCompSelect.value;
      this.applyActiveStep(false);
    });

    this.elCmapSelect.addEventListener('change', () => {
      this.colormapName = this.elCmapSelect.value;
      this.applyActiveStep(false);
    });

    this.elAutoRange.addEventListener('change', () => {
      this.autoRange = this.elAutoRange.checked;
      this.elRangeMin.disabled = this.autoRange;
      this.elRangeMax.disabled = this.autoRange;
      if (!this.autoRange) {
        this.customMin = parseFloat(this.elRangeMin.value) || 0;
        this.customMax = parseFloat(this.elRangeMax.value) || 1;
      }
      this.applyActiveStep(false);
    });

    document.getElementById('btn-reset-range')?.addEventListener('click', () => {
      this.autoRange = true;
      this.elAutoRange.checked = true;
      this.elRangeMin.disabled = true;
      this.elRangeMax.disabled = true;
      this.applyActiveStep(false);
    });

    const onCustomRangeChange = () => {
      if (!this.autoRange) {
        this.customMin = parseFloat(this.elRangeMin.value);
        this.customMax = parseFloat(this.elRangeMax.value);
        this.applyActiveStep(false);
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
    this.elDeformField.addEventListener('change', () => {
      this.deformFieldName = this.elDeformField.value;
      this.recomputeSmartDeformScale();
      if (this.deformEnabled) this.applyActiveStep(false);
    });
    this.elDeformScale.addEventListener('change', () => {
      this.deformScale = parseFloat(this.elDeformScale.value) || 1;
      if (this.deformEnabled) this.applyActiveStep(false);
    });
    this.elWarpHarmonic.addEventListener('change', () => {
      this.warpHarmonicEnabled = this.elWarpHarmonic.checked;
      if (this.warpHarmonicEnabled) this.harmonicPhase = Math.PI / 2;
      syncHarmonicUi();
      if (this.deformEnabled) this.applyActiveStep(false);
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
        this.applyActiveStep(false);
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
    const triggerSliceRefresh = (prevMode: typeof this.sliceMode) => {
      if (this.sliceMode !== 'off') this.elAccSlice.open = true;
      if (this.sliceMode === 'volumeSlice') {
        this.requestBackendVolumeSlice();
      } else if (prevMode === 'volumeSlice') {
        this.slicePayload = null;
        this.applyActiveStep(false);
      } else {
        this.applySlicePipeline();
      }
      this.renderPipelineBrowser();
    };
    const onSlicePresetChange = () => {
      const prevMode = this.sliceMode;
      this.sliceMode = this.elSliceMode.value as typeof this.sliceMode;
      this.sliceAxis = this.elSliceAxis.value as typeof this.sliceAxis;
      if (this.sliceAxis === 'x') this.sliceNormal = [1, 0, 0];
      else if (this.sliceAxis === 'y') this.sliceNormal = [0, 1, 0];
      else if (this.sliceAxis === 'z') this.sliceNormal = [0, 0, 1];
      else if (this.sliceAxis === 'diag') this.sliceNormal = normalizeVec3(1, 0, 1);
      if (this.sliceAxis !== 'custom') syncSliceNormalInputs();
      this.slicePercent = parseFloat(this.elSlicePercent.value);
      this.sliceFlip = this.elSliceFlip.checked;
      this.slicePreviewEnabled = this.elSlicePreview.checked;
      triggerSliceRefresh(prevMode);
    };
    const onSliceCustomNormal = () => {
      const prevMode = this.sliceMode;
      this.sliceAxis = 'custom';
      this.elSliceAxis.value = 'custom';
      this.sliceNormal = normalizeVec3(
        parseFloat(this.elSliceNx.value) || 0,
        parseFloat(this.elSliceNy.value) || 0,
        parseFloat(this.elSliceNz.value) || 0
      );
      triggerSliceRefresh(prevMode);
    };
    this.elSliceMode.addEventListener('change', onSlicePresetChange);
    this.elSliceAxis.addEventListener('change', onSlicePresetChange);
    this.elSlicePercent.addEventListener('input', onSlicePresetChange);
    this.elSliceFlip.addEventListener('change', onSlicePresetChange);
    this.elSlicePreview.addEventListener('change', onSlicePresetChange);
    this.elSliceNx.addEventListener('change', onSliceCustomNormal);
    this.elSliceNy.addEventListener('change', onSliceCustomNormal);
    this.elSliceNz.addEventListener('change', onSliceCustomNormal);

    // Glyph events
    this.elGlyphEnabled.addEventListener('change', () => {
      this.glyphEnabled = this.elGlyphEnabled.checked;
      if (this.glyphEnabled) this.elAccGlyph.open = true;
      this.updateGlyphPipeline();
      this.renderPipelineBrowser();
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
        this.measureEnabled = false;
        btnProbe.classList.remove('active');
        btnMeasure.classList.remove('active');
        this.elProbeCard.classList.add('hidden');
        this.elMeasureCard.classList.add('hidden');
      }
    });
    this.elChkCadCurves.addEventListener('change', () => {
      this.showCadCurves = this.elChkCadCurves.checked;
      this.cadLinesActor.setVisibility(this.showCadCurves && this.cadLinesPolyData.getNumberOfLines() > 0);
      this.grw.getRenderWindow().render();
    });
    this.elChkCadPoints.addEventListener('change', () => {
      this.showCadPoints = this.elChkCadPoints.checked;
      this.cadPtsActor.setVisibility(this.showCadPoints && this.cadPtsPolyData.getNumberOfPoints() > 0);
      this.grw.getRenderWindow().render();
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
      this.freeEdgesActor.setVisibility(this.freeEdgesEnabled && this.freeEdgesPolyData.getNumberOfLines() > 0);
      this.grw.getRenderWindow().render();
      this.renderPipelineBrowser();
    });
    this.elChkBcSymbols.addEventListener('change', () => {
      this.showBcSymbols = this.elChkBcSymbols.checked;
      this.bcPtsActor.setVisibility(this.showBcSymbols && this.bcPtsPolyData.getNumberOfPoints() > 0);
      this.loadGlyphActor.setVisibility(this.showBcSymbols && this.loadGlyphPolyData.getNumberOfPoints() > 0);
      this.grw.getRenderWindow().render();
      this.renderPipelineBrowser();
    });
    this.elBtnIsolateBadQ.addEventListener('click', () => {
      const ts = this.payload?.header.timesteps[this.activeStep];
      if (!ts) return;
      const sicn = this.getCombinedFields(ts).find((f) => f.name === 'Quality_SICN');
      if (!sicn) return;
      this.activeFieldName = 'Quality_SICN';
      this.elFieldSelect.value = 'Quality_SICN';
      this.populateComponentSelector();
      this.elAccThresh.open = true;
      this.thresholdEnabled = true;
      this.elThreshEnabled.checked = true;
      this.threshMin = sicn.min;
      this.threshMax = 0.2;
      this.elThreshMin.value = formatNum(this.threshMin);
      this.elThreshMax.value = '0.2';
      this.applyActiveStep(false);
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
      const wantPickCad = !wantMeasure && !wantPickLine && this.pickCadEnabled;
      const wantProbe = !wantMeasure && !wantPickLine && !wantPickCad && this.probeEnabled;
      if (!wantMeasure && !wantPickLine && !wantPickCad && !wantProbe) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) return;

      const rect = this.elViewport.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const x = (ev.clientX - rect.left) * dpr;
      const y = (rect.height - (ev.clientY - rect.top)) * dpr;
      const renderer = this.grw.getRenderer();

      if (wantPickCad) {
        this.cellPicker.setPickFromList(true);
        this.cellPicker.initializePickList();
        this.cellPicker.addPickList(this.actor);
        this.cellPicker.pick([x, y, 0], renderer);
        const cellId = this.cellPicker.getCellId();
        const ts = this.payload.header.timesteps[this.activeStep];
        if (cellId >= 0 && ts) {
          if (this.sliceMode === 'clip' || this.sliceMode === 'slice') {
            this.elGmshCadInspector.classList.remove('hidden');
            this.elGmshCadInspector.innerHTML =
              '<div><strong>CAD Pick paused during Clip/Slice</strong> — turn Clip/Slice Off or click a Surface chip above.</div>';
            return;
          }
          const mappedCellId = this.activeCellToSourceCell ? (this.activeCellToSourceCell[cellId] ?? -1) : cellId;
          const tagField =
            ts.fields.find((f) => f.name === 'Gmsh_SurfaceTag') ??
            ts.fields.find((f) => f.name === 'Gmsh_SurfacePhysicalID');
          if (tagField && mappedCellId >= 0) {
            const arr = this.getFieldData(this.payload, tagField);
            const surfTag = Math.round(arr[mappedCellId] ?? 0);
            if (surfTag > 0) this.inspectCadSurfaceTag(surfTag);
          }
        }
        return;
      }
      this.pointPicker.setPickFromList(true);
      this.pointPicker.initializePickList();
      this.pointPicker.addPickList(this.actor);
      this.pointPicker.pick([x, y, 0], renderer);
      const ptId = this.pointPicker.getPointId();
      if (ptId < 0) return;
      const pos = this.pointPicker.getPickPosition() as [number, number, number];

      if (wantMeasure) {
        if (this.measurePts.length >= 2) this.measurePts = [];
        this.measurePts.push([pos[0], pos[1], pos[2]]);
        if (this.measurePts.length === 1) {
          this.measureActor.setVisibility(false);
          this.elMeasureCard.classList.remove('hidden');
          this.elMeasureCard.textContent = `A = (${pos.map((v) => formatNum(v)).join(', ')}) — Click Point B...`;
          this.grw.getRenderWindow().render();
        } else {
          const [a, b] = this.measurePts;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const dz = b[2] - a[2];
          const dist = Math.hypot(dx, dy, dz);
          this.measureLineSource.setPoint1(a[0], a[1], a[2]);
          this.measureLineSource.setPoint2(b[0], b[1], b[2]);
          this.measureLineSource.update();
          this.measureActor.setVisibility(true);
          this.elMeasureCard.classList.remove('hidden');
          this.elMeasureCard.innerHTML =
            `<strong>d = ${formatNum(dist)}</strong><br/>` +
            `dx=${formatNum(dx)} dy=${formatNum(dy)} dz=${formatNum(dz)}`;
          this.grw.getRenderWindow().render();
        }
        return;
      }

      if (wantPickLine) {
        if (this.pickedLinePts.length >= 2) this.pickedLinePts = [];
        this.pickedLinePts.push([pos[0], pos[1], pos[2]]);
        if (this.pickedLinePts.length === 1) {
          this.pickLineActor.setVisibility(false);
          this.elChartTitle.textContent = `Point A (${pos.map((v) => formatNum(v)).join(', ')}) set — Click Point B...`;
          this.grw.getRenderWindow().render();
        } else {
          const [a, b] = this.pickedLinePts;
          this.pickLineSource.setPoint1(a[0], a[1], a[2]);
          this.pickLineSource.setPoint2(b[0], b[1], b[2]);
          this.pickLineSource.update();
          this.pickLineActor.setVisibility(true);
          this.updatePlotOverLine();
          this.grw.getRenderWindow().render();
        }
        return;
      }

      this.showProbeResult(ptId, pos);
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
      });
      if ((msg.kind ?? 'dataset') === 'dataset') {
        const kb = (msg.totalBytes / 1024).toFixed(1);
        this.showStatus(`Receiving ${msg.fileName} (${kb} KB)...`, 0, true);
      }
    } else if (msg.type === 'loadChunk') {
      const entry = this.transferChunks.get(msg.transferId);
      if (!entry) return;
      const chunkBytes =
        msg.chunk instanceof Uint8Array
          ? msg.chunk
          : new Uint8Array(msg.chunk as unknown as ArrayBuffer);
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
    } else if (msg.type === 'highlightGroup') {
      const targetName = msg.name.trim().toLowerCase();
      const buttons = Array.from(this.elGroupChips.querySelectorAll<HTMLButtonElement>('button.fw-chip'));
      const matched =
        buttons.find((b) => (b.dataset.groupName ?? '').toLowerCase() === targetName) ??
        buttons.find((b) => (b.dataset.groupName ?? '').toLowerCase().endsWith(`:${targetName}`));
      if (matched) {
        matched.dataset.suppressReveal = '1';
        matched.click();
        delete matched.dataset.suppressReveal;
      }
    } else if (msg.type === 'applyViewBookmark') {
      this.applyViewBookmarkJson(msg.json);
    }
  }

  private requestBackendVolumeSlice(): void {
    const ts = this.payload?.header.timesteps[this.activeStep];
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
    this.elStatusOverlay.classList.add('hidden');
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
    this.activeStep = 0;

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
    const isGmsh =
      h.solverHint === 'gmsh' ||
      h.format === 'msh' ||
      h.format === 'geo' ||
      h.format === 'py' ||
      h.format === 'step' ||
      h.format === 'stp' ||
      h.format === 'brep';
    if (isGmsh && (!h.groups || h.groups.length === 0)) {
      const warnDiv = document.createElement('div');
      warnDiv.className = 'fw-warning';
      warnDiv.textContent =
        'No Gmsh Physical Groups detected — add Physical Surface/Volume in your .geo/.py so boundary conditions export cleanly.';
      this.elWarnings.appendChild(warnDiv);
    }

    const qStats = (h.metadata as { qualityStats?: Record<string, number> } | undefined)?.qualityStats;
    const ts0Check = h.timesteps[0];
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
        this.elBtnIsolateBadQ.disabled = hist.badSicnCount === 0;
        this.elBtnIsolateBadQ.textContent =
          hist.badSicnCount > 0 ? `Isolate Bad (${hist.badSicnCount} < 0.2)` : 'All Elements SICN ≥ 0.2';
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

    // Unified Physical Groups / ELSET / Component / MED Family isolation chips
    if (h.groups && h.groups.length > 0) {
      this.elGroupsSection.style.display = '';
      this.elGroupChips.innerHTML = '';

      const setActiveChip = (target: Element) => {
        this.elGroupChips.querySelectorAll('.fw-chip').forEach((el) => el.classList.remove('active'));
        target.classList.add('active');
      };

      const resetChip = document.createElement('button');
      resetChip.className = 'fw-chip active';
      resetChip.textContent = 'All (Show Full Mesh)';
      resetChip.addEventListener('click', () => {
        setActiveChip(resetChip);
        this.thresholdEnabled = false;
        this.elThreshEnabled.checked = false;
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
      ];
      const tsNow = this.payload?.header.timesteps[this.activeStep];
      for (const g of h.groups) {
        const gLabel = g.groupNames?.join(', ') || g.name;
        const label = `${g.category ?? 'GRP'}: ${gLabel}`;
        const famId = g.familyId;
        const catUpper = (g.category ?? '').toUpperCase();
        const resolvedField =
          g.fieldName !== undefined
            ? g.fieldName
            : catUpper === 'PART'
              ? 'Abaqus_Part'
              : tsNow
                ? groupFieldCandidates.find((name) => tsNow.fields.some((f) => f.name === name)) ?? null
                : null;
        const isFilterable =
          typeof resolvedField === 'string' &&
          typeof famId === 'number' &&
          famId !== 0 &&
          !!tsNow?.fields.some((f) => f.name === resolvedField);

        if (!isFilterable) {
          const badge = document.createElement('span');
          badge.className = 'fw-chip info';
          badge.textContent = label;
          badge.title = 'Informational node/metadata set (not directly filterable as cell scalar)';
          this.elGroupChips.appendChild(badge);
          continue;
        }

        const chip = document.createElement('button');
        chip.className = 'fw-chip';
        chip.textContent = label;
        chip.dataset.groupName = gLabel;
        chip.addEventListener('click', () => {
          const curTs = this.payload?.header.timesteps[this.activeStep];
          if (!curTs || !curTs.fields.some((f) => f.name === resolvedField)) return;
          setActiveChip(chip);
          this.activeFieldName = resolvedField;
          this.elFieldSelect.value = resolvedField;
          this.populateComponentSelector();
          this.thresholdEnabled = true;
          this.elThreshEnabled.checked = true;
          this.threshMin = famId - 0.1;
          this.threshMax = famId + 0.1;
          this.elThreshMin.value = String(this.threshMin);
          this.elThreshMax.value = String(this.threshMax);
          this.applyActiveStep(false);
          if (!chip.dataset.suppressReveal) {
            vscode.postMessage({ type: 'revealGroupInSource', category: g.category, name: gLabel });
          }
        });
        this.elGroupChips.appendChild(chip);
      }
    } else {
      this.elGroupsSection.style.display = 'none';
    }

    const ts0 = h.timesteps[0];
    this.lastPickedPointId = null;
    this.lodEnabled = Boolean(ts0 && ts0.numSurfaceCells > 50000);
    this.elChkLod.checked = this.lodEnabled;
    this.populateFieldSelectors(ts0);
    this.recomputeSmartDeformScale();
    this.recomputeSmartGlyphScale();

    if (h.timesteps.length > 1) {
      this.elTimebar.classList.remove('hidden');
      this.elTimeSlider.max = String(h.timesteps.length - 1);
      this.elTimeSlider.value = '0';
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

    this.applyActiveStep(true);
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

    const preferred =
      allFields.find((f) => f.name.toLowerCase().includes('mises') || f.name.toLowerCase().includes('sieq')) ??
      allFields.find((f) => f.name.toLowerCase().includes('sigm') || f.name.toLowerCase().includes('stress')) ??
      allFields.find((f) => f.name.toLowerCase().includes('depl') || f.name.toLowerCase() === 'u') ??
      allFields[0];

    if (!allFields.some((f) => f.name === this.activeFieldName)) {
      this.activeFieldName = preferred ? preferred.name : '__solid__';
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
    const ts = this.payload?.header.timesteps[this.activeStep];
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

    if (field.numComponents === 6 || field.numComponents === 9) {
      const vmOpt = document.createElement('option');
      vmOpt.value = '__von_mises__';
      vmOpt.textContent = 'Von Mises (Computed)';
      this.elCompSelect.appendChild(vmOpt);
    }

    for (let i = 0; i < field.numComponents; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = field.componentNames[i] ?? `C${i}`;
      this.elCompSelect.appendChild(opt);
    }
    this.activeComponent = '__magnitude__';
    this.elCompSelect.value = this.activeComponent;
  }

  private recomputeSmartDeformScale(): void {
    if (!this.payload || !this.deformFieldName) return;
    const ts = this.payload.header.timesteps[this.activeStep];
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
    const ts = this.payload.header.timesteps[this.activeStep];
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

  private renderPipelineBrowser(): void {
    if (!this.payload) return;
    const baseName = this.payload.header.sourcePath.split(/[\\/]/).pop() ?? 'Dataset';
    const items: Array<{ label: string; indent: boolean; active: boolean; toggle: () => void }> = [
      {
        label: baseName,
        indent: false,
        active: this.sourceVisible,
        toggle: () => {
          this.sourceVisible = !this.sourceVisible;
          this.actor.setVisibility(this.sourceVisible);
          this.grw.getRenderWindow().render();
          this.renderPipelineBrowser();
        },
      },
      {
        label: 'Outline (Bounds)',
        indent: true,
        active: this.outlineEnabled,
        toggle: () => {
          this.outlineEnabled = !this.outlineEnabled;
          this.outlineActor.setVisibility(this.outlineEnabled);
          this.grw.getRenderWindow().render();
          this.renderPipelineBrowser();
        },
      },
      {
        label: `WarpByVector (${this.deformFieldName || '-'})`,
        indent: true,
        active: this.deformEnabled,
        toggle: () => {
          if (this.elDeformEnabled.disabled) return;
          this.deformEnabled = !this.deformEnabled;
          this.elDeformEnabled.checked = this.deformEnabled;
          this.applyActiveStep(false);
        },
      },
      {
        label: 'Threshold',
        indent: true,
        active: this.thresholdEnabled,
        toggle: () => {
          this.thresholdEnabled = !this.thresholdEnabled;
          this.elThreshEnabled.checked = this.thresholdEnabled;
          this.applyActiveStep(false);
        },
      },
      {
        label: `Plane (${this.sliceMode})`,
        indent: true,
        active: this.sliceMode !== 'off',
        toggle: () => {
          this.sliceMode = this.sliceMode === 'off' ? 'slice' : 'off';
          this.elSliceMode.value = this.sliceMode;
          this.slicePayload = null;
          this.applyActiveStep(false);
        },
      },
      {
        label: 'Glyph3D (Vectors)',
        indent: true,
        active: this.glyphEnabled,
        toggle: () => {
          if (this.elGlyphEnabled.disabled) return;
          this.glyphEnabled = !this.glyphEnabled;
          this.elGlyphEnabled.checked = this.glyphEnabled;
          this.updateGlyphPipeline();
          this.renderPipelineBrowser();
        },
      },
      {
        label: 'PlotOverLine',
        indent: true,
        active: this.plotLineEnabled,
        toggle: () => {
          this.plotLineEnabled = !this.plotLineEnabled;
          document.getElementById('btn-plot-line')?.classList.toggle('active', this.plotLineEnabled);
          this.elChartDrawer.classList.toggle('hidden', !this.plotLineEnabled);
          if (this.plotLineEnabled) this.updatePlotOverLine();
          this.renderPipelineBrowser();
        },
      },
      {
        label: 'Free Boundary Edges',
        indent: true,
        active: this.freeEdgesEnabled,
        toggle: () => {
          this.freeEdgesEnabled = !this.freeEdgesEnabled;
          this.elBtnFreeEdges.classList.toggle('active', this.freeEdgesEnabled);
          this.freeEdgesActor.setVisibility(this.freeEdgesEnabled && this.freeEdgesPolyData.getNumberOfLines() > 0);
          this.grw.getRenderWindow().render();
          this.renderPipelineBrowser();
        },
      },
    ];

    if (this.bcPtsPolyData.getNumberOfPoints() > 0 || this.loadGlyphPolyData.getNumberOfPoints() > 0) {
      items.push({
        label: 'BC / Load Symbols',
        indent: true,
        active: this.showBcSymbols,
        toggle: () => {
          this.showBcSymbols = !this.showBcSymbols;
          this.elChkBcSymbols.checked = this.showBcSymbols;
          this.bcPtsActor.setVisibility(this.showBcSymbols && this.bcPtsPolyData.getNumberOfPoints() > 0);
          this.loadGlyphActor.setVisibility(this.showBcSymbols && this.loadGlyphPolyData.getNumberOfPoints() > 0);
          this.grw.getRenderWindow().render();
          this.renderPipelineBrowser();
        },
      });
    }

    this.elPipelineList.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = `fw-pipe-item${item.indent ? ' indent' : ''}`;
      const lbl = document.createElement('span');
      lbl.textContent = item.label;
      const pill = document.createElement('button');
      pill.className = `fw-pipe-pill${item.active ? ' on' : ''}`;
      pill.textContent = item.active ? 'ON' : 'OFF';
      pill.addEventListener('click', item.toggle);
      row.append(lbl, pill);
      this.elPipelineList.appendChild(row);
    }
  }

  private runCalculatorField(): void {
    if (!this.payload) return;
    const ts = this.payload.header.timesteps[this.activeStep];
    if (!ts) return;

    const expr = this.elCalcExpr.value.trim();
    const outName = this.elCalcName.value.trim() || `Calc_${this.customFields.length + 1}`;
    this.elCalcError.textContent = '';

    try {
      const pts = this.payload.sliceFloat32(ts.pointsBuffer);
      const map = new Map<string, FieldLookupEntry>();
      for (const f of ts.fields) {
        map.set(f.name, { meta: f, raw: this.payload.sliceFloat32(f.buffer) });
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

  private applyActiveStep(resetCameraFlag: boolean): void {
    const activePayload =
      this.sliceMode === 'volumeSlice' && this.slicePayload ? this.slicePayload : this.payload;
    if (!activePayload || !this.payload) return;
    const stepIdx = activePayload === this.slicePayload ? 0 : this.activeStep;
    const ts = activePayload.header.timesteps[stepIdx];
    const baseTs = this.payload.header.timesteps[this.activeStep];
    if (!ts || !baseTs) return;

    this.elStats.textContent = `${ts.numPoints.toLocaleString()} pts · ${ts.numSurfaceCells.toLocaleString()} surf · ${baseTs.numVolumeCells.toLocaleString()} vol`;
    this.elTimeSlider.value = String(this.activeStep);
    this.elTimeLabel.textContent = `${baseTs.label} (${this.activeStep + 1}/${this.payload.header.timesteps.length})`;

    const basePts = activePayload.sliceFloat32(ts.pointsBuffer);
    let renderPts = basePts;

    if (this.deformEnabled && this.deformFieldName) {
      const df = this.getCombinedFields(ts).find((f) => f.name === this.deformFieldName);
      if (df && df.numTuples === ts.numPoints) {
        const dArr = this.getFieldData(activePayload, df);
        const warped = new Float32Array(basePts.length);
        const nc = df.numComponents;
        const harmonicMult = this.warpHarmonicEnabled ? Math.sin(this.harmonicPhase) : 1.0;
        const effScale = this.deformScale * harmonicMult;
        for (let i = 0; i < ts.numPoints; i++) {
          warped[i * 3] = basePts[i * 3] + effScale * (dArr[i * nc] ?? 0);
          warped[i * 3 + 1] = basePts[i * 3 + 1] + effScale * (dArr[i * nc + 1] ?? 0);
          warped[i * 3 + 2] =
            basePts[i * 3 + 2] + effScale * (nc >= 3 ? dArr[i * nc + 2] ?? 0 : 0);
        }
        renderPts = warped;
      }
    }

    let polys = activePayload.sliceUint32(ts.polysBuffer);
    this.activeCellToSourceCell = null;
    const lines = activePayload.sliceUint32(ts.linesBuffer);

    const activeField = this.getCombinedFields(ts).find((f) => f.name === this.activeFieldName);
    let scalars: Float32Array = new Float32Array(0);
    let assoc: FieldAssociation = 'point';

    if (activeField) {
      const rawData = this.getFieldData(activePayload, activeField);
      scalars = computeScalarArray(activeField, rawData, this.activeComponent);
      assoc = activeField.association;

      if (this.thresholdEnabled && polys.length > 0) {
        const filtered = filterPolysByThreshold(
          polys,
          scalars,
          assoc,
          this.threshMin,
          this.threshMax
        );
        polys = filtered.filteredPolys;
        this.activeCellToSourceCell = Uint32Array.from(filtered.keptCellIndices);
        if (assoc !== 'point') {
          const filteredScalars = new Float32Array(filtered.keptCellIndices.length);
          for (let i = 0; i < filtered.keptCellIndices.length; i++) {
            filteredScalars[i] = scalars[filtered.keptCellIndices[i]];
          }
          scalars = filteredScalars;
        }
      }
    }

    // Topology diagnostics on un-shrunk surface mesh
    const topo = computeSurfaceTopologyDiagnostics(renderPts, polys);
    if (topo.freeEdgeLines.length > 0) {
      const fePts = vtkPoints.newInstance();
      fePts.setData(renderPts, 3);
      this.freeEdgesPolyData.setPoints(fePts);
      const feLines = vtkCellArray.newInstance();
      feLines.setData(topo.freeEdgeLines);
      this.freeEdgesPolyData.setLines(feLines);
    } else {
      this.freeEdgesPolyData.setPoints(vtkPoints.newInstance());
      this.freeEdgesPolyData.setLines(vtkCellArray.newInstance());
    }
    this.freeEdgesPolyData.modified();
    this.freeEdgesActor.setVisibility(this.freeEdgesEnabled && topo.freeEdgeLines.length > 0);
    if (topo.totalBoundaryEdges === 0) {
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
      const [stepMin, stepMax] = arrayMinMax(scalars);
      let [dataMin, dataMax] = this.globalRangeLocked
        ? this.computeGlobalScalarRange(activeField.name, this.activeComponent)
        : [stepMin, stepMax];
      let minVal = this.autoRange ? dataMin : this.customMin;
      let maxVal = this.autoRange ? dataMax : this.customMax;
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

      const preset = vtkColorMaps.getPresetByName(this.colormapName);
      if (preset) {
        this.lut.applyColorMap(preset);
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

      this.mapper.setColorMode(ColorMode.MAP_SCALARS);
      this.mapper.setScalarVisibility(true);
      this.mapper.setScalarRange(minVal, maxVal);
      this.updateColorbar(activeField, minVal, maxVal);
    }

    this.minMaxWorldPts =
      activeField && scalars.length > 0
        ? computeMinMaxLocations(renderPts, polys, scalars, assoc)
        : null;

    this.polyData.modified();
    this.outlineFilter.update();
    this.applyRepresentation();
    this.applySlicePipeline();
    this.updateGlyphPipeline();
    this.updateElgaCloudPipeline();
    if (this.plotLineEnabled) this.updatePlotOverLine();
    if (this.tableVisible) this.renderExtremeTable();
    if (this.compareVisible && this.comparePayload) this.renderCompareView();
    this.renderPipelineBrowser();

    if (resetCameraFlag) {
      this.resetCamera();
    } else {
      this.grw.getRenderWindow().render();
    }
    this.updateMinMaxPinsScreenPos();
  }

  private updateGlyphPipeline(): void {
    const activePayload =
      this.sliceMode === 'volumeSlice' && this.slicePayload ? this.slicePayload : this.payload;
    if (!this.glyphEnabled || !activePayload || !this.glyphFieldName) {
      this.glyphActor.setVisibility(false);
      this.grw.getRenderWindow().render();
      return;
    }

    const stepIdx = activePayload === this.slicePayload ? 0 : this.activeStep;
    const ts = activePayload.header.timesteps[stepIdx];
    const vf = ts ? this.getCombinedFields(ts).find((f) => f.name === this.glyphFieldName) : undefined;
    if (!ts || !vf || vf.numComponents < 2) {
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
    this.grw.getRenderWindow().render();
  }

  private updatePlotOverLine(): void {
    if (this.activeRenderPoints.length === 0 || this.activeRenderScalars.length === 0) {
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
      this.renderPlotOverTime();
      return;
    }
    if (this.plotAxis === 'picked') {
      if (this.pickedLinePts.length < 2) {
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

    const samples = sampleScalarAlongLine(
      this.activeRenderPoints,
      this.activeRenderPolys,
      this.activeRenderScalars,
      this.activeRenderAssoc,
      p0,
      p1,
      64
    );
    this.lastLineSamples = samples;
    if (samples.length === 0) return;

    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of samples) {
      if (s.value < minY) minY = s.value;
      if (s.value > maxY) maxY = s.value;
    }
    if (minY === maxY) maxY = minY + 1e-9;

    const maxS = samples[samples.length - 1].s || 1;
    const W = 640;
    const H = 120;
    const padL = 52;
    const padR = 14;
    const padT = 12;
    const padB = 20;

    const ptsAttr = samples
      .map((pt) => {
        const px = padL + (pt.s / maxS) * (W - padL - padR);
        const py = H - padB - ((pt.value - minY) / (maxY - minY)) * (H - padT - padB);
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(' ');

    this.elChartTitle.textContent =
      this.plotAxis === 'picked'
        ? `Plot Over Line (${this.activeFieldName} along picked A → B, len=${formatNum(maxS)})`
        : `Plot Over Line (${this.activeFieldName} along ${this.plotAxis.toUpperCase()} centerline)`;
    this.elChartSvg.innerHTML = `
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <polyline fill="none" stroke="#38bdf8" stroke-width="2" points="${ptsAttr}"/>
      <text x="4" y="${padT + 8}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(maxY)}</text>
      <text x="4" y="${H - padB}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(minY)}</text>
      <text x="${padL}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">s=0</text>
      <text x="${W - 72}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">s=${formatNum(maxS)}</text>
    `;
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
    this.grw.getRenderWindow().render();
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
      this.actor.getProperty().setLineWidth(1.5);
      this.grw.getRenderWindow().render();
      return;
    }

    this.plane.setOrigin(geom.origin);
    this.plane.setNormal(geom.normal);

    if (this.sliceMode === 'clip') {
      this.clipper.setClipFunction(this.plane);
      this.clipper.setInputData(this.polyData);
      this.clipper.update();
      this.mapper.setInputData(this.clipper.getOutputData());
      this.actor.getProperty().setLineWidth(1.5);
    } else {
      this.cutter.setCutFunction(this.plane);
      this.cutter.setInputData(this.polyData);
      this.cutter.update();
      this.mapper.setInputData(this.cutter.getOutputData());
      this.actor.getProperty().setLineWidth(3.5);
    }
    this.grw.getRenderWindow().render();
  }

  private renderQualityHistogram(hist: ReturnType<typeof computeHistogramBins>): void {
    if (hist.bins.length === 0) {
      this.elQualityHist.innerHTML = '';
      return;
    }
    const W = 220;
    const H = 54;
    const padX = 4;
    const barW = (W - padX * 2) / hist.bins.length;
    const bars = hist.bins
      .map((b, idx) => {
        const bh = Math.max(2, b.frac * (H - 16));
        const x = padX + idx * barW + 1;
        const y = H - 12 - bh;
        const fill = b.to <= 0.2 ? '#ef4444' : b.to <= 0.4 ? '#f59e0b' : '#38bdf8';
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" fill="${fill}" rx="1"><title>[${b.from.toFixed(2)}, ${b.to.toFixed(2)}]: ${b.count}</title></rect>`;
      })
      .join('');
    this.elQualityHist.innerHTML = `${bars}<text x="4" y="${H - 2}" fill="#94a3b8" font-size="8" font-family="monospace">${hist.min.toFixed(2)}</text><text x="${W - 26}" y="${H - 2}" fill="#94a3b8" font-size="8" font-family="monospace">${hist.max.toFixed(2)}</text>`;
  }

  private updateMinMaxPinsScreenPos(): void {
    if (!this.minMaxPinsEnabled || !this.minMaxWorldPts || this.activeFieldName === '__solid__') {
      this.elPinMax.classList.add('hidden');
      this.elPinMin.classList.add('hidden');
      return;
    }
    const rect = this.elViewport.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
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
    const cam = this.grw.getRenderer().getActiveCamera();
    const pos = cam.getPosition();
    const fp = cam.getFocalPoint();
    const vu = cam.getViewUp();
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
      const tsNow = this.payload?.header.timesteps[this.activeStep];
      const availableFields = tsNow ? this.getCombinedFields(tsNow) : [];
      const hasField =
        bm.activeFieldName === '__solid__' || availableFields.some((f) => f.name === bm.activeFieldName);
      if (hasField) {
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
      this.bgMode = bm.bgMode;
      const selBg = document.getElementById('sel-bg') as HTMLSelectElement | null;
      if (selBg) selBg.value = bm.bgMode;
      const bgMap: Record<typeof this.bgMode, [number, number, number]> = {
        slate: [0.06, 0.09, 0.16],
        navy: [0.03, 0.07, 0.18],
        light: [0.97, 0.98, 0.99],
      };
      this.grw.getRenderer().setBackground(...bgMap[this.bgMode]);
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

      if (bm.camera) {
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

  private async exportScreenshotPng(mode: '1x' | 'report' | 'transparent'): Promise<void> {
    const renderer = this.grw.getRenderer();
    const rw = this.grw.getRenderWindow();
    const prevBg = renderer.getBackground();
    const prevEdgeColor = this.actor.getProperty().getEdgeColor();

    try {
      if (mode === 'report') {
        renderer.setBackground(1, 1, 1, 1);
      } else if (mode === 'transparent') {
        renderer.setBackground(0, 0, 0, 0);
      }
      rw.render();
      const images = rw.captureImages('image/png');
      if (!images || images.length === 0) return;
      const dataUrl = await images[0];

      let finalDataUrl = dataUrl;
      if (mode === 'report') {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = reject;
          im.src = dataUrl;
        });
        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          // Composite clean engineering legend + title for report export
          ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.strokeStyle = '#cbd5e1';
          ctx.lineWidth = 2;
          const cardW = Math.min(280, canvas.width * 0.28);
          const cardH = 220;
          const cardX = canvas.width - cardW - 24;
          const cardY = 24;
          ctx.fillRect(cardX, cardY, cardW, cardH);
          ctx.strokeRect(cardX, cardY, cardW, cardH);

          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 18px sans-serif';
          ctx.fillText(this.elFilename.textContent || 'FEM Result', cardX + 14, cardY + 26, cardW - 28);
          if (!this.elColorbar.classList.contains('hidden')) {
            ctx.font = '600 15px sans-serif';
            ctx.fillText(this.elColorbarTitle.textContent || '', cardX + 14, cardY + 50, cardW - 28);
            ctx.drawImage(this.elColorbarCanvas, cardX + 16, cardY + 64, 24, 136);
            ctx.font = '14px monospace';
            ctx.fillText(this.elTickMax.textContent || '', cardX + 50, cardY + 76);
            ctx.fillText(this.elTickMid.textContent || '', cardX + 50, cardY + 136);
            ctx.fillText(this.elTickMin.textContent || '', cardX + 50, cardY + 198);
          }
          finalDataUrl = canvas.toDataURL('image/png');
        }
      }

      const base = (this.elFilename.textContent || 'fem-view').replace(/\.[^.]+$/, '');
      const suggestedName = `${base}_${mode === 'report' ? 'report_2x' : mode}.png`;
      vscode.postMessage({ type: 'saveScreenshotPng', suggestedName, pngBase64: finalDataUrl });
    } finally {
      renderer.setBackground(prevBg[0], prevBg[1], prevBg[2], prevBg[3] ?? 1);
      this.actor.getProperty().setEdgeColor(prevEdgeColor[0], prevEdgeColor[1], prevEdgeColor[2]);
      rw.render();
    }
  }

  private showProbeResult(pointId: number, pos: number[]): void {
    this.lastPickedPointId = pointId;
    const activePayload =
      this.sliceMode === 'volumeSlice' && this.slicePayload ? this.slicePayload : this.payload;
    if (!activePayload) return;
    const stepIdx = activePayload === this.slicePayload ? 0 : this.activeStep;
    const ts = activePayload.header.timesteps[stepIdx];
    if (!ts) return;

    const rows: string[] = [];
    for (const f of this.getCombinedFields(ts)) {
      if (f.association !== 'point' || pointId >= f.numTuples) continue;
      const arr = this.getFieldData(activePayload, f);
      if (f.numComponents === 1) {
        rows.push(`<tr><td>${this.escapeHtml(f.name)}</td><td>${formatNum(arr[pointId])}</td></tr>`);
      } else {
        const b = pointId * f.numComponents;
        let mag = 0;
        const comps: string[] = [];
        for (let c = 0; c < f.numComponents; c++) {
          const val = arr[b + c];
          mag += val * val;
          comps.push(formatNum(val));
        }
        rows.push(
          `<tr><td>${this.escapeHtml(f.name)}</td><td>|${formatNum(Math.sqrt(mag))}| [${comps.slice(0, 3).join(', ')}]</td></tr>`
        );
      }
    }

    this.elProbeCard.classList.remove('hidden');
    this.elProbeCard.innerHTML = `
      <div><strong>Point #${pointId}</strong> (${pos.map((v) => formatNum(v)).join(', ')})</div>
      <table>${rows.join('') || '<tr><td colspan="2">No nodal fields at point</td></tr>'}</table>
    `;
  }

  private resetCamera(): void {
    const renderer = this.grw.getRenderer();
    renderer.resetCamera();
    this.grw.getRenderWindow().render();
  }

  private computeGlobalScalarRange(fieldName: string, compMode: string): [number, number] {
    if (!this.payload) return [0, 1];
    let gMin = Infinity;
    let gMax = -Infinity;
    for (const ts of this.payload.header.timesteps) {
      const f = this.getCombinedFields(ts).find((x) => x.name === fieldName);
      if (!f) continue;
      const sc = computeScalarArray(f, this.getFieldData(this.payload, f), compMode);
      const [mn, mx] = arrayMinMax(sc);
      if (mn < gMin) gMin = mn;
      if (mx > gMax) gMax = mx;
    }
    if (!Number.isFinite(gMin)) return [0, 1];
    if (gMin === gMax) return [gMin, gMin + 1e-9];
    return [gMin, gMax];
  }

  private setCameraPreset(view: string): void {
    const renderer = this.grw.getRenderer();
    const cam = renderer.getActiveCamera();
    const b = this.polyData.getBounds();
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
    renderer.resetCameraClippingRange();
    this.grw.getRenderWindow().render();
  }

  private stepDelta(delta: number, isAutoPlay = false): void {
    if (!this.payload) return;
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

    const ts = h.timesteps[this.activeStep];
    if (ts?.fields.some((f) => f.name === 'Gmsh_SurfaceTag')) {
      const btnIso = document.createElement('button');
      btnIso.id = 'btn-cad-isolate';
      btnIso.className = 'fw-btn';
      btnIso.textContent = `Isolate Surface #${tag}`;
      btnIso.addEventListener('click', () => {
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
    const ts = this.payload?.header.timesteps[this.activeStep];
    if (!ts || !this.getCombinedFields(ts).some((f) => f.name === name)) return;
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
      } else {
        const isDifferentFile = this.payload?.header.sourcePath !== decoded.header.sourcePath;
        this.payload = decoded;
        this.slicePayload = null;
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
        }
        this.onDatasetLoaded();
        this.hideStatus();
      }
    } catch (err) {
      this.showError('Failed to decode FEM binary payload', String(err));
    }
  }

  private applyOrbitLod(moving: boolean): void {
    if (!this.payload || this.sliceMode === 'clip' || this.sliceMode === 'slice') return;
    if (moving && this.lodEnabled && !this.lodActive) {
      const lodPolys = buildLodDecimatedPolys(this.activeRenderPolys, 12000);
      if (lodPolys.length < this.activeRenderPolys.length) {
        const lp = vtkPoints.newInstance();
        lp.setData(this.activeRenderPoints, 3);
        this.lodPolyData.setPoints(lp);
        const lc = vtkCellArray.newInstance();
        lc.setData(lodPolys);
        this.lodPolyData.setPolys(lc);
        this.lodPolyData.modified();
        this.mapper.setInputData(this.lodPolyData);
        this.lodActive = true;
      }
    } else if (!moving && this.lodActive) {
      this.mapper.setInputData(this.polyData);
      this.lodActive = false;
      this.grw.getRenderWindow().render();
    }
  }

  private updateElgaCloudPipeline(): void {
    const ts = this.payload?.header.timesteps[this.activeStep];
    const clouds = (
      ts?.metadata as
        | { elgaClouds?: Record<string, { label: string; nga: number; points: number[]; values: number[] }> }
        | undefined
    )?.elgaClouds;
    const keys = clouds ? Object.keys(clouds) : [];
    const baseName = this.activeFieldName.replace(/_(VMIS|NOEU)$/i, '');
    const matchedKey = keys.find((k) => k === baseName || k === this.activeFieldName) ?? keys[0];
    this.elChkElgaCloud.disabled = !matchedKey;

    if (!this.elgaCloudEnabled || !clouds || !matchedKey) {
      this.elgaCloudActor.setVisibility(false);
      return;
    }
    const cloud = clouds[matchedKey];
    const nPts = Math.floor(cloud.points.length / 3);
    if (nPts === 0) {
      this.elgaCloudActor.setVisibility(false);
      return;
    }
    const flat = Float32Array.from(cloud.points);
    const vals = Float32Array.from(cloud.values);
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
    const tsNow = this.payload.header.timesteps[this.activeStep];
    if (!tsNow) return;
    const targetId = this.lastPickedPointId ?? 0;
    const samples: Array<{ timeValue: number; label: string; value: number; xyz: [number, number, number] }> = [];
    for (const ts of this.payload.header.timesteps) {
      const f = this.getCombinedFields(ts).find((x) => x.name === this.activeFieldName);
      if (!f) continue;
      const arr = computeScalarArray(f, this.getFieldData(this.payload, f), this.activeComponent);
      const pts = this.payload.sliceFloat32(ts.pointsBuffer);
      const idx = Math.min(targetId, Math.max(0, arr.length - 1));
      const ptIdx = f.association === 'point' ? Math.min(targetId, Math.max(0, ts.numPoints - 1)) : 0;
      samples.push({
        timeValue: ts.timeValue,
        label: ts.label,
        value: arr[idx] ?? 0,
        xyz: [pts[ptIdx * 3] ?? 0, pts[ptIdx * 3 + 1] ?? 0, pts[ptIdx * 3 + 2] ?? 0],
      });
    }
    this.lastTimeSamples = samples;
    if (samples.length === 0) {
      this.elChartSvg.innerHTML = '';
      this.elChartTitle.textContent = `Point Over Time: No values for ${this.activeFieldName}`;
      return;
    }
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of samples) {
      if (s.value < minY) minY = s.value;
      if (s.value > maxY) maxY = s.value;
    }
    if (minY === maxY) maxY = minY + 1e-9;

    const W = 640;
    const H = 120;
    const padL = 52;
    const padR = 14;
    const padT = 12;
    const padB = 20;
    const t0 = samples[0].timeValue;
    const tEnd = samples[samples.length - 1].timeValue;
    const tSpan = tEnd > t0 ? tEnd - t0 : Math.max(1, samples.length - 1);

    const ptsAttr = samples
      .map((s, idx) => {
        const fracX = tEnd > t0 ? (s.timeValue - t0) / tSpan : idx / Math.max(1, samples.length - 1);
        const px = padL + fracX * (W - padL - padR);
        const py = H - padB - ((s.value - minY) / (maxY - minY)) * (H - padT - padB);
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(' ');

    this.elChartTitle.textContent = `Point #${targetId} Over Time (${this.activeFieldName}, ${samples.length} steps)`;
    this.elChartSvg.innerHTML = `
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#475569" stroke-width="1"/>
      <polyline fill="none" stroke="#22c55e" stroke-width="2" points="${ptsAttr}"/>
      <text x="4" y="${padT + 8}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(maxY)}</text>
      <text x="4" y="${H - padB}" fill="#cbd5e1" font-size="10" font-family="monospace">${formatNum(minY)}</text>
      <text x="${padL}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">t=${formatNum(t0)}</text>
      <text x="${W - 72}" y="${H - 5}" fill="#94a3b8" font-size="10" font-family="monospace">t=${formatNum(tEnd)}</text>
    `;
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
    if (this.compareGrw) return;
    this.compareGrw = vtkGenericRenderWindow.newInstance({ background: [0.06, 0.09, 0.16] });
    this.compareGrw.setContainer(this.elCompareViewport);
    this.compareGrw.resize();
    this.compareMapper.setInputData(this.comparePolyData);
    this.compareMapper.setLookupTable(this.lut);
    this.compareMapper.setUseLookupTableScalarRange(true);
    this.compareMapper.setColorModeToMapScalars();
    this.compareActor.setMapper(this.compareMapper);
    this.compareActor.getProperty().setEdgeVisibility(true);
    this.compareActor.getProperty().setEdgeColor(0.15, 0.2, 0.28);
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
      this.grw.resize();
      this.compareGrw?.resize();
      this.renderCompareView();
      this.compareGrw?.getRenderer().resetCamera();
      this.syncCompareCameraFromPrimary();
      this.compareGrw?.getRenderWindow().render();
    }, 20);
  }

  private syncCompareCameraFromPrimary(): void {
    if (!this.compareVisible || !this.compareLinkCamera || !this.compareGrw || this.isSyncingCompareCam) return;
    this.isSyncingCompareCam = true;
    try {
      const camA = this.grw.getRenderer().getActiveCamera();
      const camB = this.compareGrw.getRenderer().getActiveCamera();
      camB.setPosition(...camA.getPosition());
      camB.setFocalPoint(...camA.getFocalPoint());
      camB.setViewUp(...camA.getViewUp());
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
          this.compareMapper.setScalarRange(dMin, dMax);
          this.compareMapper.setUseLookupTableScalarRange(false);
        } else {
          label = `Compare: ${fieldB.name} (mesh size mismatch for diff)`;
          this.compareMapper.setUseLookupTableScalarRange(true);
        }
      } else {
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
