import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type FemPythonScriptKind =
  | 'gmsh'
  | 'salome'
  | 'code_aster_py'
  | 'fenicsx'
  | 'abaqus_py'
  | 'ansys_py'
  | 'zset_py';

export interface FemScriptDetection {
  kind: FemPythonScriptKind;
  label: string;
  actionTitle: string;
  runnerHint: string;
  /** True when Abaqus script uses CAE/MDB APIs (needs `abaqus cae noGUI=`) instead of headless `abaqus python`. */
  abaqusUsesCae?: boolean;
}

const IMPORT_PREFIX = String.raw`^[ \t]*import[ \t]+(?:[\w.]+(?:[ \t]+as[ \t]+\w+)?[ \t]*,[ \t]*)*`;

const CODE_ASTER_PY_RE = new RegExp(
  `${IMPORT_PREFIX}code_aster\\b|^[ \\t]*(?:from[ \\t]+code_aster(?:\\.\\w+)*[ \\t]+import\\b|CA\\.init[ \\t]*\\()`,
  'm'
);
const FENICSX_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:dolfinx|dolfin|fenics)\\b|^[ \\t]*from[ \\t]+(?:dolfinx|dolfin|fenics)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);
const SALOME_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:salome|salome_notebook|SMESH|smesh|GEOM|geompy)\\b|^[ \\t]*from[ \\t]+(?:salome|salome_notebook|SMESH|smesh|GEOM|geompy)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);
const ABAQUS_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:abaqus|abaqusConstants|odbAccess|caeModules)\\b|^[ \\t]*from[ \\t]+(?:abaqus|abaqusConstants|odbAccess|caeModules)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);
const ABAQUS_CAE_RE =
  /(?:from[ \t]+abaqus[ \t]+import\b|from[ \t]+caeModules\b|\bmdb\.models\b|\bsession\.openOdb\b)/;
const ANSYS_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:ansys\\.mapdl|ansys\\.dpf|pymapdl)\\b|^[ \\t]*from[ \\t]+(?:ansys\\.mapdl|ansys\\.dpf|pymapdl)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);
const ZSET_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:Muscat|BasicTools|zset|Zset|pyzset)\\b|^[ \\t]*from[ \\t]+(?:Muscat|BasicTools|zset|Zset|pyzset)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);
const GMSH_PY_RE = new RegExp(
  `${IMPORT_PREFIX}(?:gmsh|pygmsh)\\b|^[ \\t]*from[ \\t]+(?:gmsh|pygmsh)(?:\\.\\w+)*[ \\t]+import\\b`,
  'm'
);

/**
 * Strip triple-quoted docstrings and full-line Python comments and inspect the first 16 KB
 * of source to classify the FEM meshing or solver script cleanly without false positives.
 */
export function detectFemPythonScript(sourceText: string): FemScriptDetection | null {
  const sample = sourceText
    .slice(0, 16000)
    .replace(/("""[\s\S]*?"""|'''[\s\S]*?''')/g, '')
    .split(/\r?\n/)
    .filter((ln) => !/^\s*#/.test(ln))
    .join('\n');

  if (CODE_ASTER_PY_RE.test(sample)) {
    return {
      kind: 'code_aster_py',
      label: 'Code_Aster (.py)',
      actionTitle: 'Run Code_Aster Script & Visualize',
      runnerHint: 'run_aster / Docker',
    };
  }
  if (FENICSX_PY_RE.test(sample)) {
    return {
      kind: 'fenicsx',
      label: 'FEniCSx',
      actionTitle: 'Run FEniCSx & Visualize',
      runnerHint: 'dolfinx Python',
    };
  }
  if (SALOME_PY_RE.test(sample)) {
    return {
      kind: 'salome',
      label: 'Salome Mesh',
      actionTitle: 'Run Salome Mesh & Visualize',
      runnerHint: 'salome -t',
    };
  }
  if (ABAQUS_PY_RE.test(sample)) {
    const abaqusUsesCae = ABAQUS_CAE_RE.test(sample);
    return {
      kind: 'abaqus_py',
      label: abaqusUsesCae ? 'Abaqus CAE' : 'Abaqus Python',
      actionTitle: 'Run Abaqus Script & Visualize',
      runnerHint: abaqusUsesCae ? 'abaqus cae noGUI=' : 'abaqus python',
      abaqusUsesCae,
    };
  }
  if (ANSYS_PY_RE.test(sample)) {
    return {
      kind: 'ansys_py',
      label: 'ANSYS PyMAPDL/PyDPF',
      actionTitle: 'Run ANSYS Script & Visualize',
      runnerHint: 'Python (ansys-mapdl/dpf)',
    };
  }
  if (ZSET_PY_RE.test(sample)) {
    return {
      kind: 'zset_py',
      label: 'Z-set / Muscat Python',
      actionTitle: 'Run Z-set / Muscat Script & Visualize',
      runnerHint: 'Python (Muscat/Z-set)',
    };
  }
  if (GMSH_PY_RE.test(sample)) {
    return {
      kind: 'gmsh',
      label: 'Gmsh Mesh',
      actionTitle: 'Generate Gmsh Mesh & Visualize',
      runnerHint: 'Gmsh 3D Studio',
    };
  }
  return null;
}

const FEM_OUTPUT_RANK: Record<string, number> = {
  // Rank 1: Simulation results (highest priority)
  '.rmed': 1,
  '.pvd': 1,
  '.xdmf': 1,
  '.xmf': 1,
  '.pvtu': 1,
  '.vtu': 1,
  '.fil': 1,
  '.frd': 1,
  '.ut': 1,
  '.utp': 1,
  // Rank 2: Surface / legacy VTK
  '.vtp': 2,
  '.vtk': 2,
  // Rank 3: Generated meshes
  '.med': 3,
  '.msh': 3,
  '.geof': 3,
  '.inp': 3,
  '.cdb': 3,
};

const EXTRA_RESULT_SUBDIRS = ['results', 'output', 'out', 'mesh', 'meshes'];

export interface FemFileSnapshotEntry {
  fsPath: string;
  ext: string;
  mtimeMs: number;
  size: number;
}

export async function snapshotFemOutputDir(baseDir: string): Promise<Map<string, FemFileSnapshotEntry>> {
  const out = new Map<string, FemFileSnapshotEntry>();
  const dirsToScan = [baseDir];
  for (const sub of EXTRA_RESULT_SUBDIRS) {
    dirsToScan.push(path.join(baseDir, sub));
  }

  for (const dir of dirsToScan) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || ent.name.startsWith('._')) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!(ext in FEM_OUTPUT_RANK)) continue;
      const fullPath = path.join(dir, ent.name);
      try {
        const st = await fs.stat(fullPath);
        if (st.size > 0) {
          out.set(fullPath, { fsPath: fullPath, ext, mtimeMs: st.mtimeMs, size: st.size });
        }
      } catch {
        // Ignore transient file race
      }
    }
  }
  return out;
}

/**
 * Compare post-run vs pre-run FEM directory snapshots and pick the highest-priority
 * newly created or freshly updated result/mesh file for side-by-side visualization.
 */
export function pickNewestGeneratedFemFile(
  before: ReadonlyMap<string, FemFileSnapshotEntry>,
  after: ReadonlyMap<string, FemFileSnapshotEntry>
): string | null {
  const candidates: FemFileSnapshotEntry[] = [];
  for (const [fp, entry] of after.entries()) {
    const prev = before.get(fp);
    if (!prev || entry.mtimeMs > prev.mtimeMs + 5 || entry.size !== prev.size) {
      candidates.push(entry);
    }
  }
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const rA = FEM_OUTPUT_RANK[a.ext] ?? 99;
    const rB = FEM_OUTPUT_RANK[b.ext] ?? 99;
    if (rA !== rB) return rA - rB;
    return b.mtimeMs - a.mtimeMs;
  });
  return candidates[0].fsPath;
}
