export interface CommValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  line: number;
}

export interface CommValidationOptions {
  /** Concepts already defined in preceding POURSUITE or INCLUDE(UNITE=...) stages. */
  preloadedConcepts?: Iterable<string>;
  /** True when validating a continuation stage or included sub-script. */
  isContinuationOrInclude?: boolean;
}

/**
 * Extract top-level concept assignments, INCLUDE(UNITE=N) references, and POURSUITE marker.
 */
export function inspectCommDependencies(commText: string): {
  definedConcepts: Set<string>;
  includeUnits: number[];
  isPoursuite: boolean;
} {
  const definedConcepts = new Set<string>();
  const includeUnits: number[] = [];
  const lines = commText.split(/\r?\n/);
  const assignRe = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*[A-Z_]+\s*\(/;
  const includeRe = /\bINCLUDE\s*\([^)]*UNITE\s*=\s*(\d+)/g;

  for (const line of lines) {
    if (line.trim().startsWith('#')) continue;
    const m = assignRe.exec(line);
    if (m) definedConcepts.add(m[1]);
  }
  let im: RegExpExecArray | null;
  while ((im = includeRe.exec(commText)) !== null) {
    const u = parseInt(im[1], 10);
    if (u > 0 && !includeUnits.includes(u)) includeUnits.push(u);
  }
  const isPoursuite = /^\s*POURSUITE\s*\(/m.test(commText);
  return { definedConcepts, includeUnits, isPoursuite };
}

/**
 * Clean-room pre-execution study validator for Code_Aster .comm scripts and sibling .export units.
 */
export function validateCommText(
  commText: string,
  exportUnits?: Set<number>,
  options?: CommValidationOptions
): CommValidationIssue[] {
  const issues: CommValidationIssue[] = [];
  const lines = commText.split(/\r?\n/);
  const deps = inspectCommDependencies(commText);
  const isContinuation = Boolean(options?.isContinuationOrInclude || deps.isPoursuite);

  if (!isContinuation && !/\bDEBUT\s*\(/.test(commText)) {
    issues.push({ severity: 'warning', message: 'Missing DEBUT() initialization call.', line: 0 });
  }
  if (!options?.isContinuationOrInclude && !/\bFIN\s*\(/.test(commText)) {
    issues.push({
      severity: 'warning',
      message: 'Missing FIN() termination call.',
      line: Math.max(0, lines.length - 1),
    });
  }

  const definedConcepts = new Set<string>(deps.definedConcepts);
  if (options?.preloadedConcepts) {
    for (const c of options.preloadedConcepts) definedConcepts.add(c);
  }

  const refKeywords = ['MAILLAGE', 'MODELE', 'CHAM_MATER', 'RESULTAT'];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('#')) continue;
    for (const kw of refKeywords) {
      const refRe = new RegExp(`\\b${kw}\\s*=\\s*([A-Za-z_][A-Za-z0-9_]*)`, 'g');
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(line)) !== null) {
        const concept = rm[1];
        if (!definedConcepts.has(concept)) {
          issues.push({
            severity: 'warning',
            message: `Concept '${concept}' referenced by ${kw}= is not assigned via a top-level command in this .comm file.`,
            line: i,
          });
        }
      }
    }

    if (exportUnits) {
      const unitRe = /\bUNITE\s*=\s*(\d+)/g;
      let um: RegExpExecArray | null;
      while ((um = unitRe.exec(line)) !== null) {
        const u = parseInt(um[1], 10);
        if (!exportUnits.has(u)) {
          issues.push({
            severity: 'error',
            message: `Logical UNITE=${u} is used in .comm but not declared in the .export file.`,
            line: i,
          });
        }
      }
    }
  }
  return issues;
}
