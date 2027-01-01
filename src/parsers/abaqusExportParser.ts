export type AbaqusJobType = 'analysis' | 'datacheck' | 'continue' | 'recover';
export type AbaqusMpMode = 'default' | 'threads' | 'mpi';
export type AbaqusDoubleMode = 'off' | 'explicit' | 'both' | 'constraint';
export type AbaqusOutputPrecision = 'single' | 'full';

export interface AbaqusExportManifest {
  job: string;
  input: string;
  jobType: AbaqusJobType;
  cpus: number;
  mpMode: AbaqusMpMode;
  gpus: number;
  memory: string;
  doublePrecision: AbaqusDoubleMode;
  outputPrecision: AbaqusOutputPrecision;
  userSubroutine: string;
  oldJob: string;
  scratch: string;
  askDelete: boolean;
  interactive: boolean;
  extraArgs: string;
  unknownFields?: Record<string, string>;
}

export interface AbaqusExportIssue {
  severity: 'error' | 'warning';
  message: string;
  field?: keyof AbaqusExportManifest;
}

export interface AbaqusStaIncrement {
  step: number;
  increment: number;
  attempts: number;
  severeDisc: number;
  equilIter: number;
  totalIter: number;
  totalTime: number;
  stepTime: number;
  incTime: number;
}

export interface AbaqusStaSummary {
  status: 'running' | 'completed' | 'failed';
  increments: AbaqusStaIncrement[];
  lastLine: string;
}

export interface AbaqusDiagnosticEntry {
  severity: 'error' | 'warning';
  message: string;
  line: number;
}

const VALID_JOB_TYPES = new Set<AbaqusJobType>(['analysis', 'datacheck', 'continue', 'recover']);
const VALID_MP_MODES = new Set<AbaqusMpMode>(['default', 'threads', 'mpi']);
const VALID_DOUBLE_MODES = new Set<AbaqusDoubleMode>(['off', 'explicit', 'both', 'constraint']);
const VALID_OUTPUT_PRECISIONS = new Set<AbaqusOutputPrecision>(['single', 'full']);

export function createDefaultAbaqusExport(jobName = 'abaqus_job', inputFile = ''): AbaqusExportManifest {
  const safeJob = jobName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_.-]+/g, '_') || 'abaqus_job';
  return {
    job: safeJob,
    input: inputFile || `${safeJob}.inp`,
    jobType: 'analysis',
    cpus: 4,
    mpMode: 'default',
    gpus: 0,
    memory: '90%',
    doublePrecision: 'off',
    outputPrecision: 'single',
    userSubroutine: '',
    oldJob: '',
    scratch: '',
    askDelete: false,
    interactive: true,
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
 * Clean-room parser for `.export_abaqus` key = value job manifests.
 */
export function parseAbaqusExport(text: string): AbaqusExportManifest {
  const manifest = createDefaultAbaqusExport('', '');
  manifest.job = '';
  manifest.input = '';

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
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
      case 'job':
        manifest.job = val;
        break;
      case 'input':
        manifest.input = val;
        break;
      case 'job_type':
      case 'jobtype': {
        const jt = val.toLowerCase() as AbaqusJobType;
        if (VALID_JOB_TYPES.has(jt)) manifest.jobType = jt;
        break;
      }
      case 'cpus': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) manifest.cpus = n;
        break;
      }
      case 'mp_mode':
      case 'mpmode': {
        const mp = val.toLowerCase() as AbaqusMpMode;
        if (VALID_MP_MODES.has(mp)) manifest.mpMode = mp;
        break;
      }
      case 'gpus': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) manifest.gpus = n;
        break;
      }
      case 'memory':
        manifest.memory = val;
        break;
      case 'double':
      case 'double_precision': {
        const dp = val.toLowerCase() as AbaqusDoubleMode;
        if (VALID_DOUBLE_MODES.has(dp)) manifest.doublePrecision = dp;
        break;
      }
      case 'output_precision':
      case 'outputprecision': {
        const op = val.toLowerCase() as AbaqusOutputPrecision;
        if (VALID_OUTPUT_PRECISIONS.has(op)) manifest.outputPrecision = op;
        break;
      }
      case 'user':
      case 'user_subroutine':
        manifest.userSubroutine = val;
        break;
      case 'oldjob':
      case 'old_job':
        manifest.oldJob = val;
        break;
      case 'scratch':
        manifest.scratch = val;
        break;
      case 'ask_delete':
        manifest.askDelete = parseBoolFlag(val, false);
        break;
      case 'interactive':
        manifest.interactive = parseBoolFlag(val, true);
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

/**
 * Clean-room serializer for `.export_abaqus` key = value job manifests.
 */
export function serializeAbaqusExport(m: AbaqusExportManifest): string {
  const lines = [
    '# Abaqus Job Export Manifest (FEM Workbench)',
    `job = ${m.job.trim()}`,
    `input = ${m.input.trim()}`,
    `job_type = ${m.jobType}`,
    `cpus = ${Math.max(1, Math.trunc(Number(m.cpus) || 1))}`,
    `mp_mode = ${m.mpMode}`,
    `gpus = ${Math.max(0, Math.trunc(Number(m.gpus) || 0))}`,
    `memory = ${m.memory.trim() || '90%'}`,
    `double = ${m.doublePrecision}`,
    `output_precision = ${m.outputPrecision}`,
    `user = ${m.userSubroutine.trim()}`,
    `oldjob = ${m.oldJob.trim()}`,
    `scratch = ${m.scratch.trim()}`,
    `ask_delete = ${m.askDelete ? 'ON' : 'OFF'}`,
    `interactive = ${m.interactive ? 'ON' : 'OFF'}`,
    `extra_args = ${m.extraArgs.trim()}`,
  ];
  if (m.unknownFields) {
    for (const [k, v] of Object.entries(m.unknownFields)) {
      const cleanKey = k.trim();
      if (cleanKey) lines.push(`${cleanKey} = ${String(v).trim()}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Build a safe, cross-platform `abaqus terminate job=<name>` invocation.
 * On Windows, Node 18.20+/20.12+/22+ rejects direct `execFile` on `.bat`/`.cmd` with EINVAL,
 * so `.bat`/`.cmd` wrappers must be invoked via `cmd.exe /d /s /c`.
 */
export function buildAbaqusTerminateInvocation(
  executable: string,
  jobName: string,
  platform: NodeJS.Platform = process.platform
): { file: string; args: string[] } | null {
  const bin = executable.trim();
  const job = jobName.trim();
  if (!bin || !job || !/^[A-Za-z0-9_.-]+$/.test(job)) return null;
  if (platform === 'win32' && /\.(?:bat|cmd)$/i.test(bin)) {
    return { file: 'cmd.exe', args: ['/d', '/s', '/c', bin, 'terminate', `job=${job}`] };
  }
  return { file: bin, args: ['terminate', `job=${job}`] };
}

export function validateAbaqusExport(m: AbaqusExportManifest): AbaqusExportIssue[] {
  const issues: AbaqusExportIssue[] = [];
  const job = m.job.trim();
  if (!job) {
    issues.push({ severity: 'error', field: 'job', message: 'Job name (job = ...) is required.' });
  } else if (!/^[A-Za-z0-9_.-]+$/.test(job)) {
    issues.push({
      severity: 'error',
      field: 'job',
      message: `Job name '${job}' must contain only letters, digits, '_', '-', or '.' (no spaces).`,
    });
  }

  if ((m.jobType === 'analysis' || m.jobType === 'datacheck') && !m.input.trim()) {
    issues.push({ severity: 'error', field: 'input', message: 'Input deck (input = *.inp) is required.' });
  }

  if ((m.jobType === 'continue' || m.jobType === 'recover') && !m.oldJob.trim()) {
    issues.push({
      severity: 'warning',
      field: 'oldJob',
      message: `Job type '${m.jobType}' typically requires oldjob = <previous_job_name> (or existing restart files for '${job}').`,
    });
  }

  if (!Number.isFinite(m.cpus) || m.cpus < 1) {
    issues.push({ severity: 'error', field: 'cpus', message: 'CPUs must be an integer >= 1.' });
  }

  if (!Number.isFinite(m.gpus) || m.gpus < 0) {
    issues.push({ severity: 'error', field: 'gpus', message: 'GPUs must be an integer >= 0.' });
  }

  const mem = m.memory.trim();
  if (mem && !/^\d+(?:\.\d+)?\s*(?:%|mb|gb|tb|kb|b)?$/i.test(mem)) {
    issues.push({
      severity: 'warning',
      field: 'memory',
      message: `Unusual memory specification '${mem}' (expected e.g. '90%', '8 gb', or '4096 mb').`,
    });
  }

  if (!m.interactive) {
    issues.push({
      severity: 'warning',
      field: 'interactive',
      message: 'interactive = OFF runs Abaqus in background; VS Code terminal will exit immediately and cannot auto-open .odb on completion.',
    });
  }

  if (m.askDelete) {
    issues.push({
      severity: 'warning',
      field: 'askDelete',
      message: 'ask_delete = ON may pause the terminal waiting for interactive overwrite confirmation.',
    });
  }

  return issues;
}

/**
 * Split an extra_args string respecting single/double quotes (no shell eval).
 */
export function splitAbaqusExtraArgs(raw: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

/**
 * Build SIMULIA Abaqus CLI argument array for `abaqus job=...`.
 */
export function buildAbaqusCliArgs(
  m: AbaqusExportManifest,
  overrideJobType?: AbaqusJobType
): string[] {
  const args: string[] = [];
  const job = m.job.trim();
  const input = m.input.trim();
  const jobType = overrideJobType ?? m.jobType;

  if (job) args.push(`job=${job}`);
  if (input) args.push(`input=${input}`);
  if (m.userSubroutine.trim()) args.push(`user=${m.userSubroutine.trim()}`);
  if (m.oldJob.trim()) args.push(`oldjob=${m.oldJob.trim()}`);
  if (m.scratch.trim()) args.push(`scratch=${m.scratch.trim()}`);

  const cpus = Math.max(1, Math.trunc(Number(m.cpus) || 1));
  args.push(`cpus=${cpus}`);
  if (m.mpMode !== 'default' && cpus > 1) {
    args.push(`mp_mode=${m.mpMode}`);
  }
  const gpus = Math.max(0, Math.trunc(Number(m.gpus) || 0));
  if (gpus > 0) {
    args.push(`gpus=${gpus}`);
  }
  if (m.memory.trim()) {
    args.push(`memory=${m.memory.trim()}`);
  }
  if (m.doublePrecision !== 'off') {
    args.push(`double=${m.doublePrecision}`);
  }
  if (m.outputPrecision !== 'single') {
    args.push(`output_precision=${m.outputPrecision}`);
  }
  if (jobType !== 'analysis') {
    args.push(jobType);
  }
  if (m.interactive) {
    args.push('interactive');
  }
  args.push(`ask_delete=${m.askDelete ? 'ON' : 'OFF'}`);

  if (m.extraArgs.trim()) {
    args.push(...splitAbaqusExtraArgs(m.extraArgs.trim()));
  }
  return args;
}

export function formatAbaqusCliPreview(abaqusBin: string, m: AbaqusExportManifest): string {
  const args = buildAbaqusCliArgs(m).map((a) => (/\s/.test(a) ? `"${a}"` : a));
  const bin = /\s/.test(abaqusBin) ? `"${abaqusBin}"` : abaqusBin;
  return `${bin} ${args.join(' ')}`;
}

/**
 * Parse Abaqus `.sta` status file into structured increment history + completion state.
 */
export function parseAbaqusStaProgress(text: string): AbaqusStaSummary {
  const increments: AbaqusStaIncrement[] = [];
  let status: 'running' | 'completed' | 'failed' = 'running';
  let lastLine = '';

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    lastLine = trimmed;

    if (/THE ANALYSIS HAS COMPLETED SUCCESSFULLY/i.test(trimmed)) {
      status = 'completed';
      continue;
    }
    if (/THE ANALYSIS HAS NOT BEEN COMPLETED|EXITED WITH AN ERROR/i.test(trimmed)) {
      status = 'failed';
      continue;
    }

    // Standard .sta tabular row:
    // STEP  INC  ATT  SEVERE_DISC  EQUIL  TOTAL_ITER  TOTAL_TIME  STEP_TIME  INC_OF_TIME
    // Note: ATT may have 'U' suffix when an attempt failed and cut back (e.g. "1U").
    const m =
      /^(\d+)\s+(\d+)\s+(\d+)U?\s+(\d+)\s+(\d+)\s+(\d+)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?)/.exec(
        trimmed
      );
    if (m) {
      const toNum = (s: string) => Number(s.replace(/[dD]/g, 'e'));
      increments.push({
        step: Number.parseInt(m[1], 10),
        increment: Number.parseInt(m[2], 10),
        attempts: Number.parseInt(m[3], 10),
        severeDisc: Number.parseInt(m[4], 10),
        equilIter: Number.parseInt(m[5], 10),
        totalIter: Number.parseInt(m[6], 10),
        totalTime: toNum(m[7]),
        stepTime: toNum(m[8]),
        incTime: toNum(m[9]),
      });
    }
  }

  return { status, increments, lastLine };
}

/**
 * Parse Abaqus `.msg` or `.dat` text for `***ERROR:` and `***WARNING:` diagnostics.
 */
export function parseAbaqusMsgDatDiagnostics(text: string): AbaqusDiagnosticEntry[] {
  const entries: AbaqusDiagnosticEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const m = /^\*{3}\s*(ERROR|WARNING)\s*:\s*(.*)$/i.exec(trimmed);
    if (!m) continue;
    const severity = m[1].toUpperCase() === 'ERROR' ? 'error' : 'warning';
    const parts: string[] = [];
    if (m[2].trim()) parts.push(m[2].trim());
    // Collect up to 3 continuation lines that belong to the same Abaqus diagnostic block
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const next = lines[j].trim();
      if (!next || next.startsWith('***') || /^-{3,}/.test(next)) break;
      parts.push(next);
    }
    entries.push({
      severity,
      message: parts.join(' ').slice(0, 320),
      line: i + 1,
    });
  }
  return entries;
}
