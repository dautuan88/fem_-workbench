export type AnsysParallelMode = 'dmp' | 'smp';

export interface AnsysExportManifest {
  job: string;
  input: string;
  output: string;
  np: number;
  mode: AnsysParallelMode;
  memory: string;
  dbMemory: string;
  license: string;
  gpus: number;
  extraArgs: string;
  unknownFields?: Record<string, string>;
}

export interface AnsysExportIssue {
  severity: 'error' | 'warning';
  message: string;
  field?: keyof AnsysExportManifest;
}

export interface AnsysMntrSubstep {
  loadStep: number;
  substep: number;
  attempts: number;
  iter: number;
  cumIter: number;
  time: number;
  dtime: number;
}

export interface AnsysMntrSummary {
  status: 'running' | 'completed' | 'failed';
  substeps: AnsysMntrSubstep[];
  lastLine: string;
}

export interface AnsysDiagnosticEntry {
  severity: 'error' | 'warning';
  message: string;
  line: number;
}

const VALID_MODES = new Set<AnsysParallelMode>(['dmp', 'smp']);

export function createDefaultAnsysExport(jobName = 'ansys_job', inputFile = ''): AnsysExportManifest {
  const safeJob = jobName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_.-]+/g, '_') || 'ansys_job';
  return {
    job: safeJob,
    input: inputFile || `${safeJob}.dat`,
    output: `${safeJob}.out`,
    np: 4,
    mode: 'dmp',
    memory: '',
    dbMemory: '',
    license: '',
    gpus: 0,
    extraArgs: '',
  };
}

/**
 * Clean-room parser for `.export_ansys` key = value job manifests.
 */
export function parseAnsysExport(text: string): AnsysExportManifest {
  const manifest = createDefaultAnsysExport('', '');
  manifest.job = '';
  manifest.input = '';
  manifest.output = '';

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!') || trimmed.startsWith(';')) continue;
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
      case 'jobname':
        manifest.job = val;
        break;
      case 'input':
        manifest.input = val;
        break;
      case 'output':
        manifest.output = val;
        break;
      case 'np':
      case 'cpus': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) manifest.np = n;
        break;
      }
      case 'mode':
      case 'parallel_mode': {
        const m = val.toLowerCase() as AnsysParallelMode;
        if (VALID_MODES.has(m)) manifest.mode = m;
        break;
      }
      case 'memory':
      case 'mem':
        manifest.memory = val;
        break;
      case 'db_memory':
      case 'dbmemory':
      case 'db':
        manifest.dbMemory = val;
        break;
      case 'license':
      case 'product':
        manifest.license = val;
        break;
      case 'gpus':
      case 'gpu': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n)) manifest.gpus = n;
        break;
      }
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

export function serializeAnsysExport(m: AnsysExportManifest): string {
  const job = m.job.trim();
  const out = m.output.trim() || (job ? `${job}.out` : '');
  const lines = [
    '# ANSYS MAPDL Job Export Manifest (FEM Workbench)',
    `job = ${job}`,
    `input = ${m.input.trim()}`,
    out ? `output = ${out}` : 'output =',
    `np = ${Math.max(1, Math.trunc(Number(m.np) || 1))}`,
    `mode = ${m.mode}`,
    m.memory.trim() ? `memory = ${m.memory.trim()}` : 'memory =',
    m.dbMemory.trim() ? `db_memory = ${m.dbMemory.trim()}` : 'db_memory =',
    m.license.trim() ? `license = ${m.license.trim()}` : 'license =',
    `gpus = ${Math.max(0, Math.trunc(Number(m.gpus) || 0))}`,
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

export function validateAnsysExport(m: AnsysExportManifest): AnsysExportIssue[] {
  const issues: AnsysExportIssue[] = [];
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
  if (!m.input.trim()) {
    issues.push({ severity: 'error', field: 'input', message: 'Input file (input = *.dat / *.cdb / *.mac) is required.' });
  }
  if (!Number.isFinite(m.np) || m.np < 1) {
    issues.push({ severity: 'error', field: 'np', message: 'CPU count (np) must be >= 1.' });
  }
  if (!Number.isFinite(m.gpus) || m.gpus < 0) {
    issues.push({ severity: 'error', field: 'gpus', message: 'GPU count (gpus) must be >= 0.' });
  }
  return issues;
}

export function splitAnsysExtraArgs(raw: string): string[] {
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

/**
 * Build standard ANSYS MAPDL batch CLI arguments:
 * `ansys242 -b -j <job> -i <input> -o <output> -np <np> [-dis|-smp] [-m <mem>] [-db <db>] [-p <lic>] [-acc nvidia -na <gpus>]`
 */
export function buildAnsysCliArgs(m: AnsysExportManifest): string[] {
  const args: string[] = ['-b'];
  const job = m.job.trim();
  const input = m.input.trim();
  const output = m.output.trim() || (job ? `${job}.out` : 'solve.out');
  if (job) args.push('-j', job);
  if (input) args.push('-i', input);
  if (output) args.push('-o', output);
  const np = Math.max(1, Math.trunc(Number(m.np) || 1));
  args.push('-np', String(np));
  args.push(m.mode === 'smp' ? '-smp' : '-dis');
  if (m.memory.trim()) args.push('-m', m.memory.trim());
  if (m.dbMemory.trim()) args.push('-db', m.dbMemory.trim());
  if (m.license.trim()) args.push('-p', m.license.trim());
  const gpus = Math.max(0, Math.trunc(Number(m.gpus) || 0));
  if (gpus > 0) args.push('-acc', 'nvidia', '-na', String(gpus));
  if (m.extraArgs.trim()) {
    args.push(...splitAnsysExtraArgs(m.extraArgs));
  }
  return args;
}

export function formatAnsysCliPreview(executable: string, m: AnsysExportManifest): string {
  const quoteArg = (a: string) => (/[\s"'`]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const bin = executable.trim() || 'ansys';
  return [quoteArg(bin), ...buildAnsysCliArgs(m).map(quoteArg)].join(' ');
}

const MNTR_ROW_RE =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)\s+([+-]?\d+(?:\.\d*)?(?:[eEdD][+-]?\d+)?)/;

function parseNum(tok: string): number {
  const v = Number(tok.replace(/[dD]/g, 'e'));
  return Number.isFinite(v) ? v : 0;
}

/**
 * Parse ANSYS MAPDL `<job>.mntr` live solution monitor table.
 */
export function parseAnsysMntrProgress(text: string): AnsysMntrSummary {
  const lines = text.split(/\r?\n/);
  const substeps: AnsysMntrSubstep[] = [];
  let status: 'running' | 'completed' | 'failed' = 'running';
  let lastLine = '';

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    lastLine = t;
    const up = t.toUpperCase();
    if (up.includes('SOLUTION IS DONE') || up.includes('NORMAL EXIT') || up.includes('FINISHED')) {
      status = 'completed';
    } else if (up.includes('ABNORMAL') || up.includes('FATAL') || up.includes('NOT CONVERGED')) {
      status = 'failed';
    }
    const m = MNTR_ROW_RE.exec(raw);
    if (m) {
      substeps.push({
        loadStep: Number.parseInt(m[1], 10),
        substep: Number.parseInt(m[2], 10),
        attempts: Number.parseInt(m[3], 10),
        iter: Number.parseInt(m[4], 10),
        cumIter: Number.parseInt(m[5], 10),
        time: parseNum(m[6]),
        dtime: parseNum(m[7]),
      });
    }
  }
  return { status, substeps, lastLine };
}

/**
 * Parse ANSYS MAPDL `<job>.out` `*** ERROR ***` and `*** WARNING ***` blocks.
 */
export function parseAnsysOutDiagnostics(text: string): AnsysDiagnosticEntry[] {
  const lines = text.split(/\r?\n/);
  const out: AnsysDiagnosticEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const isErr = /^\*{3}\s*ERROR\s*\*{3}/i.test(trimmed);
    const isWarn = /^\*{3}\s*WARNING\s*\*{3}/i.test(trimmed);
    if (!isErr && !isWarn) continue;
    const parts = [trimmed];
    let j = i + 1;
    while (j < lines.length && j < i + 4) {
      const next = lines[j].trim();
      if (!next || /^\*{3}/.test(next)) break;
      parts.push(next);
      j++;
    }
    out.push({
      severity: isErr ? 'error' : 'warning',
      line: i + 1,
      message: parts.join(' '),
    });
  }
  return out;
}
