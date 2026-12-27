import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CompanionFileInfo {
  name: string;
  path: string;
  ext: string;
}

export async function findCompanionOpenFiles(filePath: string): Promise<CompanionFileInfo[]> {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext).toLowerCase();
  const openExts = ['.vtu', '.vtp', '.vtk', '.pvd', '.xdmf', '.rmed', '.med', '.inp', '.cdb'];
  const found: CompanionFileInfo[] = [];
  const seen = new Set<string>();

  for (const candExt of openExts) {
    const candPath = path.join(dir, `${path.basename(filePath, ext)}${candExt}`);
    try {
      const st = await fs.stat(candPath);
      if (st.isFile()) {
        seen.add(candPath);
        found.push({ name: path.basename(candPath), path: candPath, ext: candExt });
      }
    } catch {
      // Optional companion file absent
    }
  }

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isFile() || ent.name.startsWith('._')) continue;
      const full = path.join(dir, ent.name);
      if (seen.has(full)) continue;
      const eExt = path.extname(ent.name).toLowerCase();
      const eStem = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
      if (openExts.includes(eExt) && eStem.includes(stem)) {
        seen.add(full);
        found.push({ name: ent.name, path: full, ext: eExt });
      }
      if (found.length >= 6) break;
    }
  } catch {
    // Ignore unreadable directory
  }
  return found.slice(0, 6);
}

export async function resolveAbaqusExecutable(configuredPath: string): Promise<string | null> {
  const candidates = [configuredPath.trim(), (process.env.FEM_ABAQUS_PATH ?? '').trim()].filter(Boolean);
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {
      // Try next or PATH lookup
    }
  }
  try {
    const probeCmd = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(probeCmd, ['abaqus'], { timeout: 2500 });
    const first = stdout.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return first || null;
  } catch {
    return null;
  }
}

export async function buildProprietaryOfflineError(
  filePath: string,
  configuredAbaqusPath: string
): Promise<{
  canInvokePythonBridge: boolean;
  errorMessage: string;
}> {
  const ext = path.extname(filePath).toLowerCase();
  const companions = await findCompanionOpenFiles(filePath);
  const compStr =
    companions.length > 0
      ? ` Companion readable files in folder: ${companions.map((c) => c.name).join(', ')}.`
      : '';

  if (ext === '.odb') {
    const abqBin = await resolveAbaqusExecutable(configuredAbaqusPath);
    if (abqBin) {
      return { canInvokePythonBridge: true, errorMessage: '' };
    }
    return {
      canInvokePythonBridge: false,
      errorMessage:
        `[SIMULIA Abaqus .odb] Proprietary binary result format cannot be decoded without an installed 'abaqus' CLI runtime (` +
        `femWorkbench.abaqusPath / PATH).${compStr}`,
    };
  }

  // ANSYS .rst / .rth / .rmg / .rfl: only invoke Python if ANSYS license env is visibly configured
  const hasAnsysEnv = Boolean(process.env.ANSYSLMD_LICENSE_FILE || process.env.AWP_ROOT241);
  if (hasAnsysEnv) {
    return { canInvokePythonBridge: true, errorMessage: '' };
  }
  return {
    canInvokePythonBridge: false,
    errorMessage:
      `[ANSYS ${ext}] Proprietary binary result format requires local ANSYS / ansys-dpf-core runtime with an active license.${compStr}`,
  };
}
