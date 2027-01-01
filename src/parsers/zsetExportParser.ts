export type ZsetLinearSolver = 'default' | 'mumps' | 'dd_fetidp' | 'iterative';

export interface ZsetExportManifest {
  problem: string;
  cpus: number;
  solver: ZsetLinearSolver;
  memory: string;
  restart: boolean;
  verbose: boolean;
  extraArgs: string;
  unknownFields?: Record<string, string>;
}

export interface ZsetExportIssue {
  severity: 'error' | 'warning';
  message: string;
  field?: keyof ZsetExportManifest;
}

export interface ZsetMsgIncrement {
  increment: number;
  time: number;
  dtime: number;
  iterations: number;
  residual: number;
}

export interface ZsetMsgSummary {
  status: 'running' | 'completed' | 'failed';
  increments: ZsetMsgIncrement[];
  lastLine: string;
}

export interface ZsetDiagnosticEntry {
  severity: 'error' | 'warning';
  message: string;
  line: number;
}

const VALID_SOLVERS = new Set<ZsetLinearSolver>(['default', 'mumps', 'dd_fetidp', 'iterative']);

export function createDefaultZsetExport(problemStem = 'zset_study'): ZsetExportManifest {
  const safeStem = problemStem.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_.-]+/g, '_') || 'zset_study';
  return {
    problem: safeStem,
    cpus: 4,
    solver: 'default',
    memory: '',
    restart: false,
    verbose: false,
    extraArgs: '',
  };
}

function parseBoolFlag(raw: string, defaultVal: boolean): boolean {
  const v = raw.trim().toLowerCase();
  if (v === 'on' || v === 'true' || v === 'yes' || v === '1') return true;
  if (v === 'off' || v === 'false' || v === 'no' || v === '0') return false;
  return defaultVal;
}

/**
 * Clean-room parser for `.export_zset` key = value job manifests.
 */
export function parseZsetExport(text: string): ZsetExportManifest {
  const manifest = createDefaultZsetExport('');
  manifest.problem = '';

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed.startsWith('%')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const rawKey = trimmed.slice(0, eqIdx).trim();
    const key = rawKey.toLowerCase();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      key !== 'extra_args' &&
      key !== 'extraargs' &&
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }

    switch (key) {
      case 'problem':
      case 'stem':
      case 'input':
        manifest.problem = val.replace(/\.inp$/i, '');
        break;
      case 'cpus':
      case 'np':
      case 'procs': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) manifest.cpus = n;
        break;
      }
      case 'solver': {
        const s = val.toLowerCase() as ZsetLinearSolver;
        if (VALID_SOLVERS.has(s)) manifest.solver = s;
        break;
      }
      case 'memory':
      case 'mem':
        manifest.memory = val;
        break;
      case 'restart':
        manifest.restart = parseBoolFlag(val, false);
        break;
      case 'verbose':
        manifest.verbose = parseBoolFlag(val, false);
        break;
      case 'extra_args':
      case 'extraargs':
        manifest.extraArgs = val;
        break;
      default:
        if (!manifest.unknownFields) manifest.unknownFields = {};
        manifest.unknownFields[rawKey] = val;
        break;
    }
  }
  return manifest;
}

export function serializeZsetExport(m: ZsetExportManifest): string {
  const lines = [
    '# Z-set (ZéBuLoN) Job Export Manifest (FEM Workbench)',
    `problem = ${m.problem.trim().replace(/\.inp$/i, '')}`,
    `cpus = ${Math.max(1, Math.trunc(Number(m.cpus) || 1))}`,
    `solver = ${m.solver}`,
    m.memory.trim() ? `memory = ${m.memory.trim()}` : 'memory =',
    `restart = ${m.restart ? 'ON' : 'OFF'}`,
    `verbose = ${m.verbose ? 'ON' : 'OFF'}`,
    m.extraArgs.trim() ? `extra_args = ${m.extraArgs.trim()}` : 'extra_args =',
  ];
  if (m.unknownFields) {
    for (const [k, v] of Object.entries(m.unknownFields)) {
      const cleanKey = k.trim();
      if (cleanKey) lines.push(`${cleanKey} = ${String(v).trim()}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function validateZsetExport(m: ZsetExportManifest): ZsetExportIssue[] {
  const issues: ZsetExportIssue[] = [];
  const stem = m.problem.trim().replace(/\.inp$/i, '');
  if (!stem) {
    issues.push({ severity: 'error', field: 'problem', message: 'Problem stem (problem = ...) is required.' });
  } else if (!/^[A-Za-z0-9_.-]+$/.test(stem)) {
    issues.push({
      severity: 'error',
      field: 'problem',
      message: `Problem stem '${stem}' must contain only letters, digits, '_', '-', or '.' (no spaces).`,
    });
  }
  if (!Number.isFinite(m.cpus) || m.cpus < 1) {
    issues.push({ severity: 'error', field: 'cpus', message: 'CPUs must be >= 1.' });
  }
  return issues;
}

export function splitZsetExtraArgs(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        out.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

export function buildZsetCliArgs(m: ZsetExportManifest): string[] {
  const args: string[] = [];
  const cpus = Math.max(1, Math.trunc(Number(m.cpus) || 1));
  if (cpus > 1) args.push('-p', String(cpus));
  if (m.solver !== 'default') args.push('-S', m.solver);
  if (m.memory.trim()) args.push('-m', m.memory.trim());
  if (m.restart) args.push('-r');
  if (m.verbose) args.push('-v');
  if (m.extraArgs.trim()) {
    args.push(...splitZsetExtraArgs(m.extraArgs));
  }
  const stem = m.problem.trim().replace(/\.inp$/i, '');
  if (stem) args.push(stem);
  return args;
}

export function formatZsetCliPreview(executable: string, m: ZsetExportManifest): string {
  const quoteArg = (a: string) => (/[\s"'`]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const bin = executable.trim() || 'Zrun';
  return [quoteArg(bin), ...buildZsetCliArgs(m).map(quoteArg)].join(' ');
}

const ZSET_INC_RE =
  /\b(?:increment|inc)\s*[:=#]?\s*(\d+).*?\btime\s*[:=]\s*([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)(?:.*?\b(?:dtime|dt)\s*[:=]\s*([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?))?/i;
const ZSET_ITER_RES_RE =
  /\b(?:iter(?:ation)?)\s*[:=#]?\s*(\d+).*?\b(?:res(?:idual)?|ratio|norm)\s*[:=]\s*([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)/i;

function parseNum(tok: string | undefined, fallback = 0): number {
  if (!tok) return fallback;
  const v = Number(tok.replace(/[dD]/g, 'e'));
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Parse Z-set `.msg` solver log for live increment progress and Newton-Raphson residuals.
 */
export function parseZsetMsgProgress(text: string): ZsetMsgSummary {
  const lines = text.split(/\r?\n/);
  const increments: ZsetMsgIncrement[] = [];
  let status: 'running' | 'completed' | 'failed' = 'running';
  let lastLine = '';
  let curInc = 0;
  let curTime = 0;
  let curDt = 0;
  let curIter = 0;
  let curRes = 0;

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    lastLine = t;
    const up = t.toUpperCase();
    if (
      up.includes('JOB FINISHED') ||
      up.includes('CALCULATION COMPLETED') ||
      up.includes('END OF CALCULATION') ||
      up.includes('NORMAL TERMINATION')
    ) {
      status = 'completed';
    } else if (
      up.includes('FATAL ERROR') ||
      up.includes('ABORTING') ||
      up.includes('DIVERGENCE') ||
      up.includes('ERROR:')
    ) {
      status = 'failed';
    }

    const mInc = ZSET_INC_RE.exec(t);
    if (mInc) {
      curInc = Number.parseInt(mInc[1], 10);
      const nextTime = parseNum(mInc[2], curTime);
      curDt = mInc[3] ? parseNum(mInc[3], 0) : Math.max(0, nextTime - curTime);
      curTime = nextTime;
      curIter = 0;
      increments.push({
        increment: curInc,
        time: curTime,
        dtime: curDt,
        iterations: curIter,
        residual: curRes,
      });
      continue;
    }

    const mIter = ZSET_ITER_RES_RE.exec(t);
    if (mIter) {
      curIter = Number.parseInt(mIter[1], 10);
      curRes = Math.abs(parseNum(mIter[2], 0));
      if (increments.length > 0) {
        increments[increments.length - 1].iterations = Math.max(increments[increments.length - 1].iterations, curIter);
        increments[increments.length - 1].residual = curRes;
      } else {
        increments.push({
          increment: Math.max(1, curInc),
          time: curTime,
          dtime: curDt,
          iterations: curIter,
          residual: curRes,
        });
      }
    }
  }
  return { status, increments, lastLine };
}

export function parseZsetMsgDiagnostics(text: string): ZsetDiagnosticEntry[] {
  const lines = text.split(/\r?\n/);
  const out: ZsetDiagnosticEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (/^(?:\*+\s*)?(?:FATAL\s+)?ERROR\b/i.test(trimmed)) {
      out.push({ severity: 'error', line: i + 1, message: trimmed });
    } else if (/^(?:\*+\s*)?WARNING\b/i.test(trimmed)) {
      out.push({ severity: 'warning', line: i + 1, message: trimmed });
    }
  }
  return out;
}
