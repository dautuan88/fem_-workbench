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
  const openExts = ['.fil', '.frd', '.vtu', '.vtp', '.vtk', '.pvd', '.xdmf', '.rmed', '.med', '.inp', '.cdb'];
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
    const fuzzy: CompanionFileInfo[] = [];
    for (const ent of entries) {
      if (!ent.isFile() || ent.name.startsWith('._')) continue;
      const full = path.join(dir, ent.name);
      if (seen.has(full)) continue;
      const eExt = path.extname(ent.name).toLowerCase();
      const eStem = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
      if (openExts.includes(eExt) && eStem.includes(stem)) {
        seen.add(full);
        fuzzy.push({ name: ent.name, path: full, ext: eExt });
      }
    }
    fuzzy.sort((a, b) => {
      const diff = openExts.indexOf(a.ext) - openExts.indexOf(b.ext);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    found.push(...fuzzy);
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

const SAFE_SSH_HOST_RE = /^[A-Za-z0-9._@:+-]+$/;

export function isValidSshHost(host: string): boolean {
  const trimmed = host.trim();
  return trimmed.length > 0 && !trimmed.startsWith('-') && SAFE_SSH_HOST_RE.test(trimmed);
}

export async function buildProprietaryOfflineError(
  filePath: string,
  configuredAbaqusPath: string,
  configuredAbaqusSshHost = ''
): Promise<{
  canInvokePythonBridge: boolean;
  useRemoteSsh?: boolean;
  resolvedSshHost?: string;
  companionAutoOpen?: CompanionFileInfo;
  companions: CompanionFileInfo[];
  errorMessage: string;
}> {
  const ext = path.extname(filePath).toLowerCase();
  const companions = await findCompanionOpenFiles(filePath);
  const bestCompanion = companions[0];
  const compStr =
    companions.length > 0
      ? ` Companion readable files in folder: ${companions.map((c) => c.name).join(', ')}.`
      : '';

  if (ext === '.odb') {
    const abqBin = await resolveAbaqusExecutable(configuredAbaqusPath);
    if (abqBin) {
      return {
        canInvokePythonBridge: true,
        useRemoteSsh: false,
        companionAutoOpen: bestCompanion,
        companions,
        errorMessage: '',
      };
    }
    const rawSshHost = (configuredAbaqusSshHost || process.env.FEM_ABAQUS_SSH_HOST || '').trim();
    if (rawSshHost) {
      if (!isValidSshHost(rawSshHost)) {
        return {
          canInvokePythonBridge: false,
          companionAutoOpen: bestCompanion,
          companions,
          errorMessage: `Invalid femWorkbench.abaqusSshHost '${rawSshHost}'. Expected a valid SSH host or alias (e.g. 'user@hpc-node') without leading '-' or whitespace.${compStr}`,
        };
      }
      return {
        canInvokePythonBridge: true,
        useRemoteSsh: true,
        resolvedSshHost: rawSshHost,
        companionAutoOpen: bestCompanion,
        companions,
        errorMessage: '',
      };
    }
    return {
      canInvokePythonBridge: false,
      companionAutoOpen: bestCompanion,
      companions,
      errorMessage:
        `[SIMULIA Abaqus .odb] Proprietary binary format cannot be decoded without an Abaqus solver. ` +
        `Configure a remote Abaqus host (femWorkbench.abaqusSshHost), run 'FEM Workbench: Export Standalone Abaqus .odb → .vtu Converter Script' on a host with Abaqus, OR export open results (.fil via '*FILE FORMAT, ASCII', CalculiX .frd, or .vtu/.pvd) for Zero-Python viewing.${compStr}`,
    };
  }

  // ANSYS .rst / .rth / .rmg / .rfl: only invoke Python if ANSYS license env is visibly configured
  const hasAnsysEnv = Boolean(process.env.ANSYSLMD_LICENSE_FILE || process.env.AWP_ROOT241);
  if (hasAnsysEnv) {
    return { canInvokePythonBridge: true, companions, errorMessage: '' };
  }
  return {
    canInvokePythonBridge: false,
    companionAutoOpen: bestCompanion,
    companions,
    errorMessage:
      `[ANSYS ${ext}] Proprietary binary result format requires local ANSYS / ansys-dpf-core runtime with an active license.${compStr}`,
  };
}
