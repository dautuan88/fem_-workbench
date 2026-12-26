export interface CodeAsterExportFileEntry {
  type: string;
  path: string;
  direction: string;
  unit: number;
  line: number;
}

export interface CodeAsterExportManifest {
  parameters: Record<string, string>;
  files: CodeAsterExportFileEntry[];
}

export interface CodeAsterMessDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  lineInMess: number;
}

/**
 * Clean-room parser for Code_Aster .export study files.
 * Parses `P <key> <value>` parameter lines and `F <type> <path> <dir> <unit>` file lines.
 */
export function parseCodeAsterExport(content: string): CodeAsterExportManifest {
  const parameters: Record<string, string> = {};
  const files: CodeAsterExportFileEntry[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const kind = parts[0];
    if (kind === 'P' && parts.length >= 3) {
      parameters[parts[1]] = parts.slice(2).join(' ');
    } else if (kind === 'F' && parts.length >= 5) {
      const type = parts[1];
      const unitStr = parts[parts.length - 1];
      const direction = parts[parts.length - 2];
      const filePath = parts.slice(2, parts.length - 2).join(' ');
      files.push({
        type,
        path: filePath,
        direction,
        unit: parseInt(unitStr, 10) || 0,
        line: i + 1,
      });
    }
  }
  return { parameters, files };
}

export interface CodeAsterExportValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  line?: number;
}

/**
 * Clean-room serializer for Code_Aster .export study files.
 */
export function serializeCodeAsterExport(manifest: CodeAsterExportManifest): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(manifest.parameters)) {
    if (!k.trim()) continue;
    lines.push(`P ${k.trim()} ${String(v).trim()}`);
  }
  for (const f of manifest.files) {
    if (!f.type.trim() || !f.path.trim()) continue;
    lines.push(`F ${f.type.trim()} ${f.path.trim()} ${f.direction.trim() || 'D'} ${f.unit}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Validate logical unit collisions, directions, and required entries in an .export manifest.
 */
export function validateCodeAsterExport(
  manifest: CodeAsterExportManifest
): CodeAsterExportValidationIssue[] {
  const issues: CodeAsterExportValidationIssue[] = [];
  const usedUnits = new Map<number, number>();
  let hasComm = false;
  let hasMess = false;

  for (const f of manifest.files) {
    const t = f.type.toLowerCase();
    if (t === 'comm') hasComm = true;
    if (t === 'mess') hasMess = true;

    if (!['D', 'R', 'DR'].includes(f.direction.toUpperCase())) {
      issues.push({
        severity: 'error',
        message: `Invalid direction '${f.direction}' for '${f.path}' (expected D, R, or DR).`,
        line: f.line,
      });
    }
    if (f.unit <= 0) {
      issues.push({
        severity: 'error',
        message: `Invalid logical unit '${f.unit}' for '${f.path}' (must be > 0).`,
        line: f.line,
      });
    } else if (usedUnits.has(f.unit)) {
      issues.push({
        severity: 'error',
        message: `Duplicate logical unit ${f.unit} (already used on line ${usedUnits.get(f.unit)}).`,
        line: f.line,
      });
    } else {
      usedUnits.set(f.unit, f.line);
    }
  }

  if (!hasComm) {
    issues.push({
      severity: 'warning',
      message: 'No command file (F comm ... D 1) declared in .export.',
    });
  }
  if (!hasMess) {
    issues.push({
      severity: 'warning',
      message: 'No message log (F mess ... R 6) declared; .mess diagnostics will not be captured.',
    });
  }
  return issues;
}

/**
 * Extract structured errors (<E>, <F>) and alarms (<A>) from a Code_Aster .mess output file.
 */
export function parseCodeAsterMessDiagnostics(messText: string): CodeAsterMessDiagnostic[] {
  const diagnostics: CodeAsterMessDiagnostic[] = [];
  const lines = messText.split(/\r?\n/);
  const bannerRe = /!\s*<(E|F|A)>\s*<([^>]+)>|<(E|F|A)>_([A-Z0-9_]+)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = bannerRe.exec(line);
    if (!m) continue;
    const level = (m[1] ?? m[3] ?? 'A').toUpperCase();
    const code = m[2] ?? m[4] ?? 'ASTER';
    const severity: 'error' | 'warning' = level === 'A' ? 'warning' : 'error';

    const snippetLines: string[] = [];
    for (let k = i; k < Math.min(lines.length, i + 6); k++) {
      const stripped = lines[k].replace(/^[\s!]+|[\s!]+$/g, '');
      if (stripped && !/^[-_=!]{4,}$/.test(stripped)) {
        snippetLines.push(stripped);
      }
    }
    diagnostics.push({
      severity,
      code: `<${level}> ${code}`,
      message: snippetLines.join(' ').slice(0, 400),
      lineInMess: i + 1,
    });
  }
  return diagnostics;
}

export interface CodeAsterConvergencePoint {
  stepIndex: number;
  instant: number;
  iter: number;
  resiRela: number;
  resiMaxi: number;
}

/**
 * Parse Newton iteration convergence rows from Code_Aster STAT_NON_LINE / THER_NON_LINE .mess logs.
 */
export function parseCodeAsterMessConvergence(messText: string): CodeAsterConvergencePoint[] {
  const points: CodeAsterConvergencePoint[] = [];
  const lines = messText.split(/\r?\n/);
  const instRe = /INSTANT\s+DE\s+CALCUL\s*:\s*([+-]?\d+(?:\.\d+)?(?:[EeDd][+-]?\d+)?)/i;
  const rowRe =
    /^\s*\|\s*(\d+)\s*(?:[A-Za-z*]?\s*\|\s*|\s+)([+-]?\d+(?:\.\d+)?(?:[EeDd][+-]?\d+)?)\s*\|\s*([+-]?\d+(?:\.\d+)?(?:[EeDd][+-]?\d+)?)/;

  let currentInstant = 0;
  let stepIndex = 0;

  for (const raw of lines) {
    const im = instRe.exec(raw);
    if (im) {
      currentInstant = parseFloat(im[1].replace(/[Dd]/g, 'E')) || currentInstant;
      continue;
    }
    const rm = rowRe.exec(raw);
    if (rm) {
      const iter = parseInt(rm[1], 10);
      const resiRela = parseFloat(rm[2].replace(/[Dd]/g, 'E'));
      const resiMaxi = parseFloat(rm[3].replace(/[Dd]/g, 'E'));
      if (Number.isFinite(resiRela) && Number.isFinite(resiMaxi) && resiRela > 0) {
        points.push({
          stepIndex: ++stepIndex,
          instant: currentInstant,
          iter,
          resiRela,
          resiMaxi,
        });
      }
    }
  }
  return points;
}
