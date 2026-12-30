import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PythonBridge } from '../backend/pythonBridge.js';
import {
  CommValidationIssue,
  inspectCommDependencies,
  validateCommText,
} from '../parsers/commValidator.js';
import { parseCodeAsterExport, validateCodeAsterExport } from '../parsers/exportParser.js';
import { FemViewerProvider } from '../editors/femViewerProvider.js';

export type { CommValidationIssue };
export { validateCommText };

interface CommKeywordDoc {
  name: string;
  required?: boolean;
  isBlock?: boolean;
  type?: string;
  doc?: string;
}

interface CommCommandDoc {
  name: string;
  summary: string;
  snippet: string;
  signature: string;
  keywords?: CommKeywordDoc[];
}

const CORE_COMM_COMMANDS: CommCommandDoc[] = [
  {
    name: 'DEBUT',
    summary: 'Initialize a Code_Aster study execution.',
    signature: "DEBUT(LANG='FR'|'EN', IGNORE_ALARM=...)",
    snippet: "DEBUT(LANG='${1|FR,EN|}')",
  },
  {
    name: 'POURSUITE',
    summary: 'Resume a previous Code_Aster database / concept base.',
    signature: "POURSUITE(LANG='FR'|'EN', PAR_LOT='OUI'|'NON')",
    snippet: "POURSUITE(LANG='${1|FR,EN|}')",
  },
  {
    name: 'INCLUDE',
    summary: 'Include another .comm sub-script declared at UNITE in .export.',
    signature: 'INCLUDE(UNITE=11, INFO=1)',
    snippet: 'INCLUDE(UNITE=${1:11})',
  },
  {
    name: 'FIN',
    summary: 'Finalize and close the Code_Aster study database.',
    signature: "FIN(FORMAT_HDF='OUI'|'NON')",
    snippet: 'FIN()',
  },
  {
    name: 'PRE_GMSH',
    summary: 'Convert a Gmsh legacy .msh (v2.2) mesh file into Aster ASCII format on a logical unit.',
    signature: 'PRE_GMSH(UNITE_GMSH=19, UNITE_MAILLAGE=20)',
    snippet: 'PRE_GMSH(UNITE_GMSH=${1:19}, UNITE_MAILLAGE=${2:20})',
    keywords: [
      { name: 'UNITE_GMSH', required: true, type: 'TXM/int', doc: 'Logical unit of the input Gmsh .msh (v2.2) mesh file declared in .export.' },
      { name: 'UNITE_MAILLAGE', required: true, type: 'int', doc: 'Output logical unit for the converted Code_Aster ASCII mesh.' },
    ],
  },
  {
    name: 'LIRE_MAILLAGE',
    summary: 'Read a mesh from a logical unit (MED, Aster, GMSH, Gibi).',
    signature: "LIRE_MAILLAGE(FORMAT='MED', UNITE=20, INFO=1)",
    snippet: "LIRE_MAILLAGE(FORMAT='${1|MED,ASTER,GMSH|}', UNITE=${2:20})",
    keywords: [
      { name: 'FORMAT', required: false, type: 'TXM', doc: "Input mesh format: 'MED' (default), 'ASTER', 'GMSH', or 'GIBI'." },
      { name: 'UNITE', required: false, type: 'int', doc: 'Logical unit number matching the mesh entry in .export (default 20).' },
      { name: 'INFO', required: false, type: 'int', doc: 'Verbosity level (1 = summary, 2 = detailed entity counts).' },
    ],
  },
  {
    name: 'MODI_MAILLAGE',
    summary: 'Reorient skin/volume normals or create quadratic/barycentric mesh modifications.',
    signature: "MODI_MAILLAGE(reuse=MAIL, MAILLAGE=MAIL, ORIE_PEAU=_F(GROUP_MA_PEAU='...'))",
    snippet: "MODI_MAILLAGE(reuse=${1:MAIL}, MAILLAGE=${1:MAIL}, ORIE_PEAU=_F(GROUP_MA_PEAU='${2:PEAU}'))",
  },
  {
    name: 'AFFE_MODELE',
    summary: 'Assign finite element modeling formulation (3D, D_PLAN, C_PLAN, COQUE_3D, THERMIQUE) to mesh entities.',
    signature: "AFFE_MODELE(MAILLAGE=MAIL, AFFE=_F(TOUT='OUI', PHENOMENE='MECANIQUE', MODELISATION='3D'))",
    snippet:
      "AFFE_MODELE(\n    MAILLAGE=${1:MAIL},\n    AFFE=_F(TOUT='OUI', PHENOMENE='${2|MECANIQUE,THERMIQUE|}', MODELISATION='${3|3D,D_PLAN,C_PLAN,AXIS,COQUE_3D|}'),\n)",
  },
  {
    name: 'DEFI_MATERIAU',
    summary: 'Define isotropic/orthotropic elastic, plastic, or thermal material properties.',
    signature: 'DEFI_MATERIAU(ELAS=_F(E=210e9, NU=0.3, RHO=7850.0), ECRO_LINE=_F(D_SIGM_EPSI=..., SY=...))',
    snippet: 'DEFI_MATERIAU(ELAS=_F(E=${1:210.0e9}, NU=${2:0.3}, RHO=${3:7850.0}))',
  },
  {
    name: 'AFFE_MATERIAU',
    summary: 'Assign material definitions and external state variables to the mesh.',
    signature: "AFFE_MATERIAU(MAILLAGE=MAIL, MODELE=MO, AFFE=_F(TOUT='OUI', MATER=MAT))",
    snippet: "AFFE_MATERIAU(MAILLAGE=${1:MAIL}, AFFE=_F(TOUT='OUI', MATER=${2:MAT}))",
  },
  {
    name: 'DEFI_FONCTION',
    summary: 'Define a piecewise linear/constant real function f(x) (e.g. load multiplier RAMPE(INST)).',
    signature: "DEFI_FONCTION(NOM_PARA='INST', VALE=(0.0, 0.0, 1.0, 1.0), PROL_DROITE='CONSTANT')",
    snippet: "DEFI_FONCTION(NOM_PARA='${1:INST}', VALE=(0.0, 0.0, 1.0, 1.0))",
  },
  {
    name: 'DEFI_LIST_REEL',
    summary: 'Create a monotonic real list (e.g. time steps for STAT_NON_LINE).',
    signature: 'DEFI_LIST_REEL(DEBUT=0.0, INTERVALLE=_F(JUSQU_A=1.0, NOMBRE=10))',
    snippet: 'DEFI_LIST_REEL(DEBUT=0.0, INTERVALLE=_F(JUSQU_A=${1:1.0}, NOMBRE=${2:10}))',
  },
  {
    name: 'DEFI_LIST_INST',
    summary: 'Wrap a real list with adaptive time-stepping failure management.',
    signature: "DEFI_LIST_INST(DEFI_LIST=_F(LIST_INST=L_INST), ECHEC=_F(ACTION='DECOUPE', SUBD_METHODE='AUTO'))",
    snippet: "DEFI_LIST_INST(DEFI_LIST=_F(LIST_INST=${1:L_INST}), ECHEC=_F(ACTION='DECOUPE'))",
  },
  {
    name: 'AFFE_CHAR_MECA',
    summary: 'Define mechanical Dirichlet BCs (DDL_IMPO, FACE_IMPO) and loads (FORCE_FACE, PRES_REP, PESANTEUR).',
    signature: "AFFE_CHAR_MECA(MODELE=MO, DDL_IMPO=_F(GROUP_MA='BASE', DX=0.0, DY=0.0, DZ=0.0), PRES_REP=...)",
    snippet:
      "AFFE_CHAR_MECA(\n    MODELE=${1:MODELE},\n    DDL_IMPO=_F(GROUP_MA='${2:BASE}', DX=0.0, DY=0.0, DZ=0.0),\n)",
  },
  {
    name: 'AFFE_CHAR_THER',
    summary: 'Define thermal Dirichlet BCs (TEMP_IMPO) and fluxes (FLUX_REP, ECHANGE).',
    signature: "AFFE_CHAR_THER(MODELE=MO_TH, TEMP_IMPO=_F(GROUP_MA='INLET', TEMP=350.0))",
    snippet: "AFFE_CHAR_THER(MODELE=${1:MO_TH}, TEMP_IMPO=_F(GROUP_MA='${2:INLET}', TEMP=${3:350.0}))",
  },
  {
    name: 'MECA_STATIQUE',
    summary: 'Solve linear static mechanical equilibrium.',
    signature: 'MECA_STATIQUE(MODELE=MO, CHAM_MATER=CHMAT, EXCIT=_F(CHARGE=CH), INST=0.0)',
    snippet: 'MECA_STATIQUE(MODELE=${1:MODELE}, CHAM_MATER=${2:CHMAT}, EXCIT=_F(CHARGE=${3:CHARGE}))',
  },
  {
    name: 'THER_LINEAIRE',
    summary: 'Solve steady-state or transient linear heat conduction.',
    signature: 'THER_LINEAIRE(MODELE=MO_TH, CHAM_MATER=CHMAT, EXCIT=_F(CHARGE=CH_TH))',
    snippet: 'THER_LINEAIRE(MODELE=${1:MO_TH}, CHAM_MATER=${2:CHMAT}, EXCIT=_F(CHARGE=${3:CH_TH}))',
  },
  {
    name: 'STAT_NON_LINE',
    summary: 'Solve nonlinear quasi-static mechanical analysis (plasticity, large strain, contact).',
    signature: 'STAT_NON_LINE(MODELE=MO, CHAM_MATER=CHMAT, EXCIT=_F(CHARGE=CH), COMPORTEMENT=_F(RELATION=...), INCREMENT=_F(LIST_INST=...), CONVERGENCE=_F(RESI_GLOB_RELA=1e-6))',
    snippet:
      "STAT_NON_LINE(\n    MODELE=${1:MODELE},\n    CHAM_MATER=${2:CHMAT},\n    EXCIT=_F(CHARGE=${3:CHARGE}),\n    COMPORTEMENT=_F(RELATION='${4|ELAS,VMIS_ISOT_LINE|}'),\n    INCREMENT=_F(LIST_INST=${5:LISTE}),\n)",
  },
  {
    name: 'DYNA_VIBRA',
    summary: 'Transient or harmonic modal/physical structural dynamics solver.',
    signature: "DYNA_VIBRA(TYPE_CALCUL='TRAN'|'HARM', BASE_CALCUL='GENE'|'PHYS', MATR_MASS=M, MATR_RIGI=K)",
    snippet: "DYNA_VIBRA(TYPE_CALCUL='${1|TRAN,HARM|}', BASE_CALCUL='${2|PHYS,GENE|}', MATR_MASS=${3:M}, MATR_RIGI=${4:K})",
  },
  {
    name: 'CALC_MODES',
    summary: 'Compute natural vibration frequencies and eigenmodes.',
    signature: "CALC_MODES(MATR_RIGI=K, MATR_MASS=M, OPTION='PLUS_PETITE', CALC_FREQ=_F(NMAX_FREQ=6))",
    snippet:
      "CALC_MODES(MATR_RIGI=${1:RIGIDITE}, MATR_MASS=${2:MASSE}, OPTION='PLUS_PETITE', CALC_FREQ=_F(NMAX_FREQ=${3:6}))",
  },
  {
    name: 'CALC_CHAMP',
    summary: 'Compute derived fields (SIGM_ELNO, SIGM_NOEU, SIEQ_NOEU / Von Mises, EPSI_ELNO, REAC_NODA).',
    signature: "CALC_CHAMP(reuse=RESU, RESULTAT=RESU, CONTRAINTE=('SIGM_ELNO', 'SIGM_NOEU'), CRITERES=('SIEQ_NOEU',))",
    snippet:
      "CALC_CHAMP(reuse=${1:RESU}, RESULTAT=${1:RESU}, CONTRAINTE=('SIGM_ELNO', 'SIGM_NOEU'), CRITERES=('SIEQ_NOEU',))",
  },
  {
    name: 'POST_ELEM',
    summary: 'Integrate scalar energies, volumes, or resultants over mesh groups into a TABLE.',
    signature: "POST_ELEM(RESULTAT=RESU, INTEGRALE=_F(GROUP_MA='BODY', NOM_CHAM='SIEQ_ELNO', NOM_CMP='VMIS', TYPE_MAILLE='3D'))",
    snippet: "POST_ELEM(RESULTAT=${1:RESU}, INTEGRALE=_F(GROUP_MA='${2:BODY}', NOM_CHAM='SIEQ_ELNO', NOM_CMP='VMIS', TYPE_MAILLE='3D'))",
  },
  {
    name: 'POST_RELEVE_T',
    summary: 'Extract nodal/line/surface field summaries or resultant reactions (EXTR_RESU / RESULTANTE).',
    signature: "POST_RELEVE_T(ACTION=_F(OPERATION='EXTRACTION', INTITULE='REAC', RESULTAT=RESU, NOM_CHAM='REAC_NODA', GROUP_NO='BASE', RESULTANTE=('DX','DY','DZ')))",
    snippet: "POST_RELEVE_T(ACTION=_F(OPERATION='EXTRACTION', INTITULE='${1:REAC}', RESULTAT=${2:RESU}, NOM_CHAM='REAC_NODA', GROUP_NO='${3:BASE}', RESULTANTE=('DX','DY','DZ')))",
  },
  {
    name: 'CREA_CHAMP',
    summary: 'Extract, evaluate, or assemble a field (NOEU, ELGA, ELNO, CART) from a RESULTAT.',
    signature: "CREA_CHAMP(OPERATION='EXTR', TYPE_CHAM='NOEU_DEPL_R', RESULTAT=RESU, NOM_CHAM='DEPL', NUME_ORDRE=1)",
    snippet: "CREA_CHAMP(OPERATION='EXTR', TYPE_CHAM='${1:NOEU_DEPL_R}', RESULTAT=${2:RESU}, NOM_CHAM='${3:DEPL}', NUME_ORDRE=${4:1})",
  },
  {
    name: 'IMPR_RESU',
    summary: 'Export simulation fields and meshes (typically FORMAT="MED" to logical unit 80).',
    signature: "IMPR_RESU(FORMAT='MED', UNITE=80, RESU=_F(RESULTAT=RESU))",
    snippet: "IMPR_RESU(FORMAT='MED', UNITE=${1:80}, RESU=_F(RESULTAT=${2:RESU}))",
  },
  {
    name: 'IMPR_TABLE',
    summary: 'Write a Code_Aster TABLE concept to .resu or CSV.',
    signature: "IMPR_TABLE(TABLE=TAB, FORMAT='TABLEAU', UNITE=8)",
    snippet: "IMPR_TABLE(TABLE=${1:TAB}, FORMAT='TABLEAU')",
  },
  {
    name: 'TEST_RESU',
    summary: 'Assert regression reference values on fields or tables.',
    signature: "TEST_RESU(RESU=_F(RESULTAT=RESU, NOM_CHAM='DEPL', GROUP_NO='N_TIP', NOM_CMP='DY', VALE_CALC=...))",
    snippet: "TEST_RESU(RESU=_F(RESULTAT=${1:RESU}, NOM_CHAM='DEPL', GROUP_NO='${2:N_TIP}', NOM_CMP='DY', VALE_CALC=${3:0.0}))",
  },
  {
    name: 'DETRUIRE',
    summary: 'Free Code_Aster Jeveux concepts from memory.',
    signature: "DETRUIRE(CONCEPT=_F(NOM=(...)), INFO=1)",
    snippet: 'DETRUIRE(CONCEPT=_F(NOM=(${1:CH},)))',
  },
];

function findEnclosingCommCall(
  doc: vscode.TextDocument,
  pos: vscode.Position
): { commandName: string; argIndex: number } | null {
  const offset = doc.offsetAt(pos);
  const start = Math.max(0, offset - 2000);
  const slice = doc.getText(new vscode.Range(doc.positionAt(start), pos));

  let depth = 0;
  let commasAtTargetDepth = 0;
  for (let i = slice.length - 1; i >= 0; i--) {
    const ch = slice[i];
    if (ch === ')' || ch === ']' || ch === '}') {
      depth++;
    } else if (ch === '(' || ch === '[' || ch === '{') {
      if (depth === 0 && ch === '(') {
        const before = slice.slice(0, i);
        const match = /([A-Z][A-Z0-9_]+)\s*$/.exec(before);
        if (match && match[1] !== '_F') {
          return { commandName: match[1], argIndex: commasAtTargetDepth };
        }
        // Keep scanning outer command if currently inside _F(...)
        commasAtTargetDepth++;
      } else {
        depth = Math.max(0, depth - 1);
      }
    } else if (ch === ',' && depth === 0) {
      commasAtTargetDepth++;
    }
  }
  return null;
}

export class CodeAsterLanguageSupport {
  private readonly diagnostics: vscode.DiagnosticCollection;
  private readonly catalogCachePath: string;
  private catalogCommands: CommCommandDoc[] = CORE_COMM_COMMANDS;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.diagnostics = vscode.languages.createDiagnosticCollection('femWorkbenchComm');
    this.catalogCachePath = path.join(context.globalStorageUri.fsPath, 'code_aster_catalog.json');
    context.subscriptions.push(this.diagnostics);
    void this.loadCachedCatalog();

    const selector: vscode.DocumentSelector = [{ language: 'code-aster-comm' }, { pattern: '**/*.comm' }];

    const buildLiveGroupCompletions = (docUri: vscode.Uri): vscode.CompletionItem[] =>
      FemViewerProvider.getActiveMeshGroups(docUri).map((g) => {
        const item = new vscode.CompletionItem(g.name, vscode.CompletionItemKind.Value);
        item.detail = `3D Mesh Group (${g.kind ?? 'group'}${typeof g.count === 'number' ? `, ${g.count}` : ''})`;
        item.sortText = `0_${g.name}`;
        return item;
      });

    context.subscriptions.push(
      vscode.languages.registerCompletionItemProvider(
        selector,
        {
          provideCompletionItems: (document, position) => {
            const linePrefix = document.lineAt(position).text.slice(0, position.character);
            const liveGroups =
              /\bGROUP_M[AN]\s*=|['"][^'"]*$/i.test(linePrefix) ? buildLiveGroupCompletions(document.uri) : [];
            const cmdItems = this.catalogCommands.map((cmd) => {
              const item = new vscode.CompletionItem(cmd.name, vscode.CompletionItemKind.Function);
              item.detail = cmd.signature;
              item.documentation = new vscode.MarkdownString(cmd.summary);
              item.insertText = new vscode.SnippetString(cmd.snippet);
              return item;
            });
            return [...liveGroups, ...cmdItems];
          },
        },
        "'",
        '"'
      ),

      vscode.languages.registerCompletionItemProvider(
        [{ pattern: '**/*.inp' }, { language: 'python' }],
        {
          provideCompletionItems: (document, position) => {
            const linePrefix = document.lineAt(position).text.slice(0, position.character);
            if (!/\b(GROUP_M[AN]|ELSET|NSET|SURFACE|addPhysicalGroup|Physical)\b/i.test(linePrefix)) {
              return undefined;
            }
            const items = buildLiveGroupCompletions(document.uri);
            return items.length > 0 ? items : undefined;
          },
        },
        '=',
        "'",
        '"'
      ),

      vscode.languages.registerHoverProvider(selector, {
        provideHover: (document, position) => {
          const wordRange = document.getWordRangeAtPosition(position, /[A-Z0-9_]+/);
          if (!wordRange) return undefined;
          const word = document.getText(wordRange);
          const cmd = this.catalogCommands.find((c) => c.name === word);
          if (cmd) {
            const md = new vscode.MarkdownString();
            md.appendCodeblock(cmd.signature, 'python');
            md.appendMarkdown(`\n${cmd.summary}`);
            if (cmd.keywords && cmd.keywords.length > 0) {
              md.appendMarkdown(
                `\n\n**Keywords:** ${cmd.keywords.slice(0, 12).map((k) => `\`${k.name}\``).join(', ')}`
              );
            }
            return new vscode.Hover(md, wordRange);
          }

          const call = findEnclosingCommCall(document, position);
          if (!call) return undefined;
          const enclosing = this.catalogCommands.find((c) => c.name === call.commandName);
          if (!enclosing) return undefined;
          const kwDoc = enclosing.keywords?.find((k) => k.name === word);
          const sigPattern = new RegExp(`\\b${word}\\s*=`);
          if (!kwDoc && !sigPattern.test(enclosing.signature)) return undefined;

          const md = new vscode.MarkdownString();
          md.appendMarkdown(`**\`${word}\`** — keyword of \`${enclosing.name}\``);
          if (kwDoc?.doc) {
            md.appendMarkdown(`\n\n${kwDoc.doc}`);
          } else {
            md.appendMarkdown(`\n\n${enclosing.summary}`);
          }
          md.appendMarkdown('\n\n');
          md.appendCodeblock(enclosing.signature, 'python');
          return new vscode.Hover(md, wordRange);
        },
      }),

      vscode.languages.registerSignatureHelpProvider(
        selector,
        {
          provideSignatureHelp: (document, position) => {
            const call = findEnclosingCommCall(document, position);
            if (!call) return undefined;
            const cmd = this.catalogCommands.find((c) => c.name === call.commandName);
            if (!cmd) return undefined;

            const sigInfo = new vscode.SignatureInformation(cmd.signature, new vscode.MarkdownString(cmd.summary));
            const openParen = cmd.signature.indexOf('(');
            const closeParen = cmd.signature.lastIndexOf(')');
            if (openParen >= 0 && closeParen > openParen) {
              const inner = cmd.signature.slice(openParen + 1, closeParen);
              const params = inner
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
              sigInfo.parameters = params.map((p) => new vscode.ParameterInformation(p));
              const help = new vscode.SignatureHelp();
              help.signatures = [sigInfo];
              help.activeSignature = 0;
              help.activeParameter = Math.min(call.argIndex, Math.max(0, params.length - 1));
              return help;
            }
            const help = new vscode.SignatureHelp();
            help.signatures = [sigInfo];
            help.activeSignature = 0;
            return help;
          },
        },
        '(',
        ','
      ),

      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.fsPath.toLowerCase().endsWith('.comm')) {
          void this.validateCommDocument(doc);
        }
      })
    );
  }

  private mergeExtractedCommands(
    rawCommands: Array<{ name: string; signature: string; summary: string; keywords?: CommKeywordDoc[] }>
  ): void {
    const byName = new Map<string, CommCommandDoc>();
    for (const c of CORE_COMM_COMMANDS) byName.set(c.name, c);
    for (const r of rawCommands) {
      const existing = byName.get(r.name);
      byName.set(r.name, {
        name: r.name,
        signature: r.signature || existing?.signature || `${r.name}(...)`,
        summary: r.summary || existing?.summary || `Code_Aster command ${r.name}`,
        snippet: existing?.snippet ?? `${r.name}(\${1})`,
        keywords: r.keywords && r.keywords.length > 0 ? r.keywords : existing?.keywords,
      });
    }
    this.catalogCommands = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  private async loadCachedCatalog(): Promise<void> {
    try {
      const raw = await fs.readFile(this.catalogCachePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        installed?: boolean;
        commands?: Array<{ name: string; signature: string; summary: string; keywords?: CommKeywordDoc[] }>;
      };
      if (parsed.installed && Array.isArray(parsed.commands) && parsed.commands.length > 0) {
        this.mergeExtractedCommands(parsed.commands);
      }
    } catch {
      // No cached live catalog yet; built-in MIT catalog stays active
    }
  }

  public async extractCatalogFromPython(pythonBridge: PythonBridge): Promise<void> {
    try {
      const res = await pythonBridge.extractCodeAsterCatalog();
      if (!res.installed) {
        vscode.window.showWarningMessage(
          res.reason ?? 'code_aster Python package not installed in active interpreter; kept built-in catalog.'
        );
        return;
      }
      await fs.mkdir(path.dirname(this.catalogCachePath), { recursive: true });
      await fs.writeFile(this.catalogCachePath, JSON.stringify(res, null, 2), 'utf8');
      this.mergeExtractedCommands(res.commands);
      vscode.window.showInformationMessage(
        `Extracted ${res.commandCount} Code_Aster commands into local LSP catalog (${res.source ?? 'live Python'}).`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Code_Aster catalog extraction failed: ${String(err)}`);
    }
  }

  private async collectConceptsAcrossDependencies(
    commText: string,
    baseDir: string,
    unitToPath: Map<number, string>,
    visited: Set<string>,
    extraPreloaded?: Iterable<string>
  ): Promise<Set<string>> {
    const concepts = new Set<string>(extraPreloaded ?? []);
    const deps = inspectCommDependencies(commText);
    for (const c of deps.definedConcepts) concepts.add(c);
    for (const u of deps.includeUnits) {
      const incRel = unitToPath.get(u);
      if (!incRel) continue;
      const incAbs = path.resolve(baseDir, incRel);
      if (visited.has(incAbs)) continue;
      visited.add(incAbs);
      try {
        const subText = await fs.readFile(incAbs, 'utf8');
        const subConcepts = await this.collectConceptsAcrossDependencies(
          subText,
          baseDir,
          unitToPath,
          visited,
          concepts
        );
        for (const sc of subConcepts) concepts.add(sc);
      } catch {
        // Optional include file not readable yet
      }
    }
    return concepts;
  }

  public async validateCommDocument(doc: vscode.TextDocument): Promise<void> {
    const dir = path.dirname(doc.uri.fsPath);
    let exportUnits: Set<number> | undefined;
    const unitToPath = new Map<number, string>();
    const commPathsInOrder: string[] = [];
    try {
      const entries = await fs.readdir(dir);
      const exportFile = entries.find((f) => f.toLowerCase().endsWith('.export'));
      if (exportFile) {
        const expText = await fs.readFile(path.join(dir, exportFile), 'utf8');
        const manifest = parseCodeAsterExport(expText);
        exportUnits = new Set(manifest.files.map((f) => f.unit));
        for (const f of manifest.files) {
          unitToPath.set(f.unit, f.path);
          if (f.type.toLowerCase() === 'comm') {
            commPathsInOrder.push(path.resolve(dir, f.path));
          }
        }
      }
    } catch {
      // Optional sibling export lookup
    }

    const preloadedConcepts = new Set<string>();
    const selfPath = path.resolve(doc.uri.fsPath);
    const deps = inspectCommDependencies(doc.getText());
    if (deps.isPoursuite) {
      for (const stagePath of commPathsInOrder) {
        if (stagePath === selfPath) break;
        try {
          const prevText = await fs.readFile(stagePath, 'utf8');
          const c = await this.collectConceptsAcrossDependencies(
            prevText,
            dir,
            unitToPath,
            new Set([stagePath, selfPath]),
            preloadedConcepts
          );
          for (const x of c) preloadedConcepts.add(x);
        } catch {
          // Optional preceding POURSUITE stage
        }
      }
    }
    // Also resolve direct INCLUDE(UNITE=...) files referenced by this .comm
    for (const u of deps.includeUnits) {
      const incRel = unitToPath.get(u);
      if (!incRel) continue;
      const incAbs = path.resolve(dir, incRel);
      try {
        const incText = await fs.readFile(incAbs, 'utf8');
        const incConcepts = await this.collectConceptsAcrossDependencies(
          incText,
          dir,
          unitToPath,
          new Set([incAbs, selfPath]),
          preloadedConcepts
        );
        for (const x of incConcepts) preloadedConcepts.add(x);
      } catch {
        // Handled cleanly if include path missing
      }
    }

    const issues = validateCommText(doc.getText(), exportUnits, {
      preloadedConcepts,
      isContinuationOrInclude: deps.isPoursuite,
    });
    const diags = issues.map(
      (iss) =>
        new vscode.Diagnostic(
          new vscode.Range(iss.line, 0, iss.line, 200),
          iss.message,
          iss.severity === 'error'
            ? vscode.DiagnosticSeverity.Error
            : vscode.DiagnosticSeverity.Warning
        )
    );
    this.diagnostics.set(doc.uri, diags);
  }

  public async validateExportStudy(exportUri: vscode.Uri): Promise<void> {
    const expText = await fs.readFile(exportUri.fsPath, 'utf8');
    const manifest = parseCodeAsterExport(expText);
    const exportIssues = validateCodeAsterExport(manifest);
    const baseDir = path.dirname(exportUri.fsPath);
    const exportUnits = new Set(manifest.files.map((f) => f.unit));
    const unitToPath = new Map<number, string>(manifest.files.map((f) => [f.unit, f.path]));

    let totalErrors = exportIssues.filter((i) => i.severity === 'error').length;
    let totalWarnings = exportIssues.filter((i) => i.severity === 'warning').length;
    const accumulatedConcepts = new Set<string>();

    for (const f of manifest.files) {
      if (f.type.toLowerCase() === 'comm') {
        const commPath = path.resolve(baseDir, f.path);
        try {
          const commUri = vscode.Uri.file(commPath);
          const doc = await vscode.workspace.openTextDocument(commUri);
          const txt = doc.getText();
          const deps = inspectCommDependencies(txt);
          const stageConcepts = await this.collectConceptsAcrossDependencies(
            txt,
            baseDir,
            unitToPath,
            new Set([commPath]),
            accumulatedConcepts
          );
          const commIssues = validateCommText(txt, exportUnits, {
            preloadedConcepts: stageConcepts,
            isContinuationOrInclude: deps.isPoursuite,
          });
          for (const c of stageConcepts) accumulatedConcepts.add(c);
          totalErrors += commIssues.filter((i) => i.severity === 'error').length;
          totalWarnings += commIssues.filter((i) => i.severity === 'warning').length;
          const diags = commIssues.map(
            (iss) =>
              new vscode.Diagnostic(
                new vscode.Range(iss.line, 0, iss.line, 200),
                iss.message,
                iss.severity === 'error'
                  ? vscode.DiagnosticSeverity.Error
                  : vscode.DiagnosticSeverity.Warning
              )
          );
          this.diagnostics.set(commUri, diags);
        } catch {
          totalErrors++;
        }
      }
    }

    if (totalErrors === 0 && totalWarnings === 0) {
      vscode.window.showInformationMessage(`Code_Aster study '${path.basename(exportUri.fsPath)}' validated cleanly.`);
    } else {
      vscode.window.showWarningMessage(
        `Code_Aster validation found ${totalErrors} error(s) and ${totalWarnings} warning(s). Check the Problems panel.`
      );
    }
  }
}
