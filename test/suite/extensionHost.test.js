const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

async function run() {
  const ext = vscode.extensions.getExtension('fem-workbench.fem-workbench');
  assert.ok(ext, 'Expected fem-workbench extension to be loaded in Extension Host');
  await ext.activate();
  assert.equal(ext.isActive, true, 'Extension should activate cleanly');

  const cmds = await vscode.commands.getCommands(true);
  for (const expectedCmd of [
    'femWorkbench.openInViewer',
    'femWorkbench.openInGmshStudio',
    'femWorkbench.validateCodeAsterStudy',
    'femWorkbench.extractCodeAsterCatalog',
    'femWorkbench.openMessConvergence',
    'femWorkbench.convertToVtu',
    'femWorkbench.createProjectManifest',
  ]) {
    assert.ok(cmds.includes(expectedCmd), `Missing command registration: ${expectedCmd}`);
  }

  const repoRoot = path.resolve(__dirname, '..', '..');

  // 1. Verify Code_Aster Completion + SignatureHelp + INCLUDE/POURSUITE validator
  const commPath = path.join(repoRoot, 'examples', 'code_aster_demo.comm');
  const commDoc = await vscode.workspace.openTextDocument(commPath);
  const editor = await vscode.window.showTextDocument(commDoc);
  assert.ok(editor.document.getText().includes('DEBUT'));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-host-test-'));
  try {
    const sigTestComm = path.join(tmpDir, 'sig_test.comm');
    await fs.writeFile(sigTestComm, 'DEBUT()\nMO = AFFE_MODELE(MAILLAGE=\n', 'utf8');
    const sigDoc = await vscode.workspace.openTextDocument(sigTestComm);
    const sigPos = new vscode.Position(1, 'MO = AFFE_MODELE(MAILLAGE='.length);
    const sigHelp = await vscode.commands.executeCommand(
      'vscode.executeSignatureHelpProvider',
      sigDoc.uri,
      sigPos,
      '('
    );
    assert.ok(sigHelp && sigHelp.signatures.length > 0, 'Expected SignatureHelp for AFFE_MODELE(...)');
    assert.ok(
      sigHelp.signatures[0].label.includes('AFFE_MODELE'),
      `Unexpected SignatureHelp label: ${sigHelp.signatures[0].label}`
    );

    const compList = await vscode.commands.executeCommand(
      'vscode.executeCompletionItemProvider',
      sigDoc.uri,
      new vscode.Position(0, 0)
    );
    const labels = (compList?.items ?? []).map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    assert.ok(labels.includes('STAT_NON_LINE'), 'Expected STAT_NON_LINE in .comm completion items');
    assert.ok(labels.includes('POURSUITE'), 'Expected POURSUITE in .comm completion items');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  // 2. Verify Custom Editors open real FEM & Export files without throwing
  const exportUri = vscode.Uri.file(path.join(repoRoot, 'examples', 'code_aster_demo.export'));
  await vscode.commands.executeCommand('femWorkbench.validateCodeAsterStudy', exportUri);
  await vscode.commands.executeCommand('vscode.openWith', exportUri, 'femWorkbench.exportForm');

  const vtuUri = vscode.Uri.file(path.join(repoRoot, 'examples', 'cantilever_beam.vtu'));
  await vscode.commands.executeCommand('vscode.openWith', vtuUri, 'femWorkbench.viewer');

  const pyGmshUri = vscode.Uri.file(path.join(repoRoot, 'examples', 'gmsh_pipe_flange.py'));
  await vscode.commands.executeCommand('femWorkbench.openInGmshStudio', pyGmshUri);

  // 3. Verify Code_Aster Catalog Extractor + Live .mess Convergence Monitor
  await vscode.commands.executeCommand('femWorkbench.extractCodeAsterCatalog');
  const tmpMessDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-mess-test-'));
  try {
    const messFile = path.join(tmpMessDir, 'study.mess');
    await fs.writeFile(
      messFile,
      [
        ' INSTANT DE CALCUL :  1.000000000E-01',
        ' |   1     | 1.25000E-01 | 5.20000E+03 |',
        ' |   2     | 2.10000E-04 | 8.40000E+00 |',
        ' |   3     | 4.50000E-08 | 1.20000E-03 |',
      ].join('\n'),
      'utf8'
    );
    await vscode.commands.executeCommand('femWorkbench.openMessConvergence', vscode.Uri.file(messFile));
  } finally {
    await fs.rm(tmpMessDir, { recursive: true, force: true }).catch(() => {});
  }

  // Give custom editor webviews a brief moment to initialize and ensure no activation error occurred
  await new Promise((r) => setTimeout(r, 800));
  console.log('✔ VS Code Extension Host integration suite passed (activation, LSP SignatureHelp, CustomEditors).');
}

module.exports = { run };
