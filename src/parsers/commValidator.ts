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

  // Track internal mesh units generated in-script by PRE_GMSH(UNITE_GMSH=..., UNITE_MAILLAGE=...)
  const commentFreeText = lines.map((l) => (l.trim().startsWith('#') ? '' : l)).join('\n');
  const runtimeProducedUnits = new Map<number, number>();
  const preGmshRe = /\bPRE_GMSH\s*\(([\s\S]*?)\)/g;
  let pgMatch: RegExpExecArray | null;
  while ((pgMatch = preGmshRe.exec(commentFreeText)) !== null) {
    const startLine = commentFreeText.slice(0, pgMatch.index).split('\n').length - 1;
    const body = pgMatch[1];
    const umMatch = /\bUNITE_MAILLAGE\s*=\s*(\d+)/.exec(body);
    const uMail = umMatch ? parseInt(umMatch[1], 10) : 20;
    if (uMail > 0 && !runtimeProducedUnits.has(uMail)) {
      runtimeProducedUnits.set(uMail, startLine);
    }
    if (exportUnits) {
      const ugMatch = /\bUNITE_GMSH\s*=\s*(\d+)/.exec(body);
      const uGmsh = ugMatch ? parseInt(ugMatch[1], 10) : 19;
      if (!exportUnits.has(uGmsh)) {
        issues.push({
          severity: 'error',
          message: `Logical UNITE_GMSH=${uGmsh} used by PRE_GMSH() is not declared in the .export file.`,
          line: startLine,
        });
      }
    }
  }

  const refKeywords = ['MAILLAGE', 'MODELE', 'CHAM_MATER', 'RESULTAT'];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('#')) continue;
    // Strip top-level LHS concept assignment (`MODELE = AFFE_MODELE(...)`) so LHS name isn't mistreated as kwarg
    const rhsExpr = line.replace(/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*(?=[A-Z][A-Z0-9_]{2,}\s*\()/, '');
    for (const kw of refKeywords) {
      const refRe = new RegExp(`\\b${kw}\\s*=\\s*([A-Za-z_][A-Za-z0-9_]*)`, 'g');
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(rhsExpr)) !== null) {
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
        const producedAt = runtimeProducedUnits.get(u);
        if (!exportUnits.has(u) && (producedAt === undefined || i < producedAt)) {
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
