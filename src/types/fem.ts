export type FieldAssociation = 'point' | 'cell' | 'gauss' | 'elno' | 'field';

export type FieldProvenance =
  | 'raw'
  | 'derived'
  | 'extrapolated'
  | 'cell_averaged_from_elga'
  | 'cell_averaged_from_elno';

export type SolverHint =
  | 'code_aster'
  | 'fenicsx'
  | 'gmsh'
  | 'abaqus'
  | 'ansys'
  | 'zset'
  | 'vtk'
  | 'unknown';

export interface FwbBufferRef {
  byteOffset: number;
  byteLength: number;
  dtype: 'float32' | 'uint32';
}

export interface FwbFieldMeta {
  name: string;
  association: FieldAssociation;
  numComponents: number;
  componentNames: string[];
  unit: string;
  provenance: FieldProvenance;
  sourceName: string;
  numTuples: number;
  min: number;
  max: number;
  magnitudeMin: number;
  magnitudeMax: number;
  metadata?: Record<string, unknown>;
  buffer: FwbBufferRef;
}

export interface FwbTimestepMeta {
  index: number;
  timeValue: number;
  label: string;
  numPoints: number;
  numSurfaceCells: number;
  numVolumeCells: number;
  cellTypesSummary: Record<string, number>;
  bounds: [number, number, number, number, number, number];
  pointsBuffer: FwbBufferRef;
  polysBuffer: FwbBufferRef;
  linesBuffer: FwbBufferRef;
  originalNodeIdsBuffer?: FwbBufferRef;
  originalCellIdsBuffer?: FwbBufferRef;
  fields: FwbFieldMeta[];
  metadata?: Record<string, unknown>;
}

export interface FwbGroupMeta {
  category?: string;
  name: string;
  kind?: 'element' | 'node' | 'line';
  familyId?: number;
  familyIds?: number[];
  groupNames?: string[];
  fieldName?: string | null;
  surfaceCellIndices?: number[];
  nodeIndices?: number[];
  lineSegments?: number[];
  count?: number;
}

export interface FwbHeader {
  version: number;
  sourcePath: string;
  format: string;
  solverHint: SolverHint;
  coordinateSystem: string;
  groups: FwbGroupMeta[];
  warnings: string[];
  metadata?: Record<string, unknown>;
  timesteps: FwbTimestepMeta[];
}

export interface ParsedFieldInput {
  name: string;
  association: FieldAssociation;
  numComponents: number;
  componentNames: string[];
  unit?: string;
  provenance: FieldProvenance;
  sourceName?: string;
  data: Float32Array;
  metadata?: Record<string, unknown>;
}

export interface ParsedTimestepInput {
  index: number;
  timeValue: number;
  label: string;
  points: Float32Array;
  polys: Uint32Array;
  lines: Uint32Array;
  originalNodeIds?: Uint32Array;
  originalCellIds?: Uint32Array;
  numVolumeCells: number;
  numSurfaceCells: number;
  cellTypesSummary: Record<string, number>;
  fields: ParsedFieldInput[];
  metadata?: Record<string, unknown>;
}

export interface ParsedDatasetInput {
  sourcePath: string;
  format: string;
  solverHint: SolverHint;
  coordinateSystem?: string;
  groups?: FwbGroupMeta[];
  warnings?: string[];
  metadata?: Record<string, unknown>;
  timesteps: ParsedTimestepInput[];
}

export interface EnvironmentProbe {
  pythonExecutable: string;
  pythonVersion: string;
  packages: Record<string, { installed: boolean; version: string | null }>;
  executables: Record<string, string | null>;
  fenicsxReady: boolean;
  mpiReady: boolean;
  gmshReady?: boolean;
  codeAsterReady?: boolean;
}

export interface FemProjectManifest {
  name?: string;
  solver?: 'fenicsx' | 'code_aster' | 'mixed';
  mesh?: string[];
  materials?: Array<{ name: string; E?: number; nu?: number; rho?: number; [key: string]: unknown }>;
  boundaryConditions?: Array<{ name: string; group?: string; type: string; value?: unknown }>;
  solverConfig?: {
    fenicsxScript?: string;
    mpiProcesses?: number;
    codeAsterExport?: string;
    pythonPath?: string;
  };
  results?: string[];
  logs?: string[];
}

export interface GmshRemeshOptions {
  meshDim?: number;
  refineSteps?: number;
  recombine?: boolean;
  elementOrder?: number;
  sizeFactor?: number;
  algo2d?: number;
  algo3d?: number;
  smoothSteps?: number;
  curvatureAdapt?: boolean;
  optimizeMethod?: string;
  exportPath?: string;
  mshVersion2?: boolean;
}

export interface ViewerPreferences {
  mousePreset?: 'paraview' | 'gmsh' | 'abaqus' | 'macTrackpad';
  bgMode?: 'slate' | 'light' | 'navy';
  colormapName?: string;
  colorBands?: number;
  representationMode?: 'surface' | 'surfaceEdges' | 'wireframe' | 'points';
}

export type HostToWebviewMessage =
  | { type: 'status'; message: string; progress?: number; cancellable?: boolean }
  | { type: 'error'; message: string; details?: string }
  | {
      type: 'loadStart';
      transferId: string;
      totalBytes: number;
      fileName: string;
      warnings: string[];
      kind?: 'dataset' | 'slice' | 'compare' | 'timestep';
      timestepIndex?: number;
    }
  | { type: 'loadChunk'; transferId: string; offset: number; chunk: Uint8Array }
  | {
      type: 'loadComplete';
      transferId: string;
      kind?: 'dataset' | 'slice' | 'compare' | 'timestep';
      timestepIndex?: number;
    }
  | { type: 'sliceError'; requestId: string; message: string }
  | { type: 'gmshExportDone'; outputPath: string }
  | { type: 'applyViewBookmark'; json: string }
  | { type: 'highlightGroup'; name: string }
  | { type: 'syncViewerConfig'; subdivideQuadratic: boolean; viewerPrefs?: ViewerPreferences };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'requestReload' }
  | { type: 'requestTimestep'; timestepIndex: number }
  | { type: 'requestCompareFile' }
  | { type: 'cancelOperation' }
  | {
      type: 'requestVolumeSlice';
      requestId: string;
      timestepIndex: number;
      origin: [number, number, number];
      normal: [number, number, number];
    }
  | { type: 'requestGmshRemesh'; options: GmshRemeshOptions }
  | { type: 'requestGmshExport'; format: 'msh' | 'med' | 'vtu' | 'inp' | 'stl'; options: GmshRemeshOptions }
  | { type: 'setAutoRemesh'; enabled: boolean }
  | { type: 'revealGroupInSource'; category?: string; name: string; forceOpen?: boolean }
  | { type: 'insertGmshSnippet'; snippetType: 'physicalSurface' | 'physicalVolume' | 'meshSize'; tag: number; value?: number }
  | { type: 'saveViewBookmark'; json: string }
  | { type: 'loadViewBookmark' }
  | { type: 'saveScreenshotPng'; suggestedName: string; pngBase64: string }
  | { type: 'saveVideoWebm'; suggestedName: string; webmBase64: string }
  | { type: 'saveCsvExport'; suggestedName: string; csvContent: string }
  | { type: 'setSubdivideQuadratic'; enabled: boolean }
  | { type: 'saveViewerPrefs'; prefs: ViewerPreferences }
  | { type: 'syncMeshGroups'; groups: Array<{ name: string; kind?: string; count?: number }> }
  | { type: 'runHostCommand'; command: string }
  | { type: 'logError'; message: string };
