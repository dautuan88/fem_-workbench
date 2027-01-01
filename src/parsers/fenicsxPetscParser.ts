export type FenicsxStudioRuntime = 'auto' | 'native' | 'docker';
export type PetscKspType = 'default' | 'cg' | 'gmres' | 'bcgs' | 'preonly';
export type PetscPcType = 'default' | 'lu' | 'hypre' | 'gamg' | 'ilu' | 'jacobi';
export type PetscLuSolver = 'default' | 'mumps' | 'superlu_dist' | 'petsc';

export interface FenicsxStudioConfig {
  runtime: FenicsxStudioRuntime;
  dockerImage: string;
  useMpi: boolean;
  ranks: number;
  kspType: PetscKspType;
  pcType: PetscPcType;
  luSolver: PetscLuSolver;
  snesMonitor: boolean;
  kspMonitor: boolean;
  extraPetscOptions: string;
}

export interface PetscIterPoint {
  iter: number;
  norm: number;
}

export interface PetscMonitorSummary {
  status: 'running' | 'completed' | 'failed';
  snes: PetscIterPoint[];
  ksp: PetscIterPoint[];
  lastLine: string;
}

export function createDefaultFenicsxStudioConfig(
  dockerImage = 'dolfinx/dolfinx:stable',
  ranks = 4
): FenicsxStudioConfig {
  return {
    runtime: 'auto',
    dockerImage: dockerImage.trim() || 'dolfinx/dolfinx:stable',
    useMpi: false,
    ranks: Math.max(1, Math.trunc(ranks) || 4),
    kspType: 'default',
    pcType: 'default',
    luSolver: 'default',
    snesMonitor: true,
    kspMonitor: true,
    extraPetscOptions: '',
  };
}

/**
 * Build a clean `PETSC_OPTIONS` environment string from studio presets.
 * Optional `monitorLogFile` enables direct PETSc `ascii:<file>` monitor logging (works with MPI & Docker).
 */
export function buildPetscOptionsString(cfg: FenicsxStudioConfig, monitorLogFile?: string): string {
  const tokens: string[] = [];
  if (cfg.kspType !== 'default') {
    tokens.push('-ksp_type', cfg.kspType);
  }
  if (cfg.pcType !== 'default') {
    tokens.push('-pc_type', cfg.pcType);
  }
  if (cfg.pcType === 'lu' && cfg.luSolver !== 'default') {
    tokens.push('-pc_factor_mat_solver_type', cfg.luSolver);
  }
  const cleanLog = monitorLogFile?.trim().replace(/[\r\n\s]+/g, '');
  if (cfg.snesMonitor) {
    tokens.push('-snes_monitor');
    if (cleanLog) tokens.push(`ascii:${cleanLog}`);
  }
  if (cfg.kspMonitor) {
    tokens.push('-ksp_monitor');
    if (cleanLog) tokens.push(`ascii:${cleanLog}`);
  }
  const extra = cfg.extraPetscOptions.replace(/[\r\n]+/g, ' ').trim();
  if (extra) {
    tokens.push(extra);
  }
  return tokens.join(' ');
}

const SNES_NORM_RE = /^\s*(\d+)\s+SNES\s+Function\s+norm\s+([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)/i;
const KSP_NORM_RE = /^\s*(\d+)\s+KSP\s+Residual\s+norm\s+([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)/i;

function parseNum(tok: string): number {
  const v = Number(tok.replace(/[dD]/g, 'e'));
  return Number.isFinite(v) ? Math.abs(v) : 0;
}

/**
 * Parse PETSc `-snes_monitor` and `-ksp_monitor` output into live convergence series.
 */
export function parsePetscMonitorOutput(text: string): PetscMonitorSummary {
  const lines = text.split(/\r?\n/);
  const snes: PetscIterPoint[] = [];
  const ksp: PetscIterPoint[] = [];
  let status: 'running' | 'completed' | 'failed' = 'running';
  let lastLine = '';

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    lastLine = t;
    const up = t.toUpperCase();
    if (up.includes('DIVERGED_') || up.includes('PETSC ERROR')) {
      status = 'failed';
    } else if (up.includes('CONVERGED_')) {
      if (status !== 'failed') status = 'completed';
    }

    const mSnes = SNES_NORM_RE.exec(raw);
    if (mSnes) {
      snes.push({ iter: Number.parseInt(mSnes[1], 10), norm: parseNum(mSnes[2]) });
      continue;
    }
    const mKsp = KSP_NORM_RE.exec(raw);
    if (mKsp) {
      ksp.push({ iter: Number.parseInt(mKsp[1], 10), norm: parseNum(mKsp[2]) });
    }
  }
  return { status, snes, ksp, lastLine };
}
