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
  // Rank 1: Primary multi-step / combined simulation result containers
  '.rmed': 1,
  '.pvd': 1,
  '.xdmf': 1,
  '.xmf': 1,
  '.pvtu': 1,
  '.ut': 1,
  '.utp': 1,
  '.odb': 1,
  '.bp': 1,
  // Rank 2: Single-step / rank-shard results
  '.vtu': 2,
  '.fil': 2,
  '.frd': 2,
  // Rank 3: Surface / legacy VTK
  '.vtp': 3,
  '.vtk': 3,
  // Rank 4: Generated meshes
  '.med': 4,
  '.msh': 4,
  '.geof': 4,
  '.inp': 4,
  '.cdb': 4,
};

const SKIPPED_SCAN_DIRS = new Set([
  'node_modules',
  '__pycache__',
  'venv',
  'dist',
  'build',
  'tmp',
]);

export interface FemFileSnapshotEntry {
  fsPath: string;
  ext: string;
  mtimeMs: number;
  size: number;
}

export async function snapshotFemOutputDir(
  baseDir: string,
  maxDepth = 2
): Promise<Map<string, FemFileSnapshotEntry>> {
  const out = new Map<string, FemFileSnapshotEntry>();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: baseDir, depth: 0 }];
  const MAX_DIRS = 200;
  const MAX_STATS = 2000;
  let head = 0;
  let statCount = 0;

  while (head < queue.length && head < MAX_DIRS && statCount < MAX_STATS) {
    const cur = queue[head++];
    let entries;
    try {
      entries = await fs.readdir(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (statCount >= MAX_STATS) break;
      if (ent.name.startsWith('._')) continue;
      const fullPath = path.join(cur.dir, ent.name);
      const ext = path.extname(ent.name).toLowerCase();

      if (ent.isDirectory()) {
        if (ext === '.bp') {
          try {
            statCount++;
            const st = await fs.stat(fullPath);
            let maxMtime = st.mtimeMs;
            let totalSize = 0;
            try {
              const children = await fs.readdir(fullPath);
              for (const child of children) {
                if (statCount >= MAX_STATS) break;
                try {
                  statCount++;
                  const cst = await fs.stat(path.join(fullPath, child));
                  if (cst.mtimeMs > maxMtime) maxMtime = cst.mtimeMs;
                  totalSize += cst.size;
                } catch {
                  // Ignore transient child race
                }
              }
            } catch {
              // Empty or unreadable .bp children
            }
            out.set(fullPath, {
              fsPath: fullPath,
              ext: '.bp',
              mtimeMs: maxMtime,
              size: totalSize > 0 ? totalSize : st.size,
            });
          } catch {
            // Ignore transient race
          }
          continue;
        }
        if (
          cur.depth < maxDepth &&
          !ent.name.startsWith('.') &&
          !SKIPPED_SCAN_DIRS.has(ent.name.toLowerCase()) &&
          queue.length < MAX_DIRS
        ) {
          queue.push({ dir: fullPath, depth: cur.depth + 1 });
        }
        continue;
      }

      if (!ent.isFile() || !(ext in FEM_OUTPUT_RANK)) continue;
      try {
        statCount++;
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
