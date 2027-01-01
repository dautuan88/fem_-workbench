const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

async function waitFor(predicate, timeoutMs = 4000, stepMs = 40) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

async function run() {
  const ext = vscode.extensions.getExtension('dautuan88.fem-workbench');
  assert.ok(ext, 'Expected dautuan88.fem-workbench extension to be loaded in Extension Host');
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
    'femWorkbench.environmentHub',
    'femWorkbench.configureSolverRunner',
    'femWorkbench.installOpenSourceSolver',
    'femWorkbench.setupLocalPython',
    'femWorkbench.setOperatingMode',
    'femWorkbench.openSetupGuide',
    'femWorkbench.openWalkthrough',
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
    assert.ok(labels.includes('PRE_GMSH'), 'Expected PRE_GMSH in .comm completion items');
    assert.ok(labels.includes('POURSUITE'), 'Expected POURSUITE in .comm completion items');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  // 2. Verify Custom Editors open real FEM & Export files without throwing
  const exportUri = vscode.Uri.file(path.join(repoRoot, 'examples', 'code_aster_demo.export'));
  await vscode.commands.executeCommand('femWorkbench.validateCodeAsterStudy', exportUri);
  const demoDiags = vscode.languages.getDiagnostics(commDoc.uri);
  assert.deepEqual(
    demoDiags,
    [],
    `Expected zero diagnostics on bundled demo study, got: ${demoDiags.map((d) => d.message).join('; ')}`
  );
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

  // 4. Verify Onboarding Setup Guide, Operating Mode setting, and Pure-TS .pvtu CustomEditor
  await vscode.commands.executeCommand('femWorkbench.openSetupGuide');
  const activeText = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.ok(
    activeText.includes('FEM Workbench — Environment, Solver & Offline Visualizer Guide'),
    'Expected Setup Guide Markdown tab to open'
  );
  assert.ok(activeText.includes('Zero-Python 3D Viewer'), 'Expected Zero-Python viewer documentation in guide');

  const cfg = vscode.workspace.getConfiguration('femWorkbench');
  const prevMode = cfg.get('operatingMode', 'auto');
  try {
    await cfg.update('operatingMode', 'visualizer-only', vscode.ConfigurationTarget.Global);
    assert.equal(vscode.workspace.getConfiguration('femWorkbench').get('operatingMode'), 'visualizer-only');
    await cfg.update('operatingMode', prevMode === 'visualizer-only' ? 'visualizer-only' : 'auto', vscode.ConfigurationTarget.Global);
  } finally {
    await cfg.update('operatingMode', prevMode, vscode.ConfigurationTarget.Global).catch(() => {});
  }

  const tmpPvtuDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fwb-pvtu-host-'));
  try {
    const pieceVtu = `<VTKFile type="UnstructuredGrid" version="2.2"><UnstructuredGrid><Piece NumberOfPoints="4" NumberOfCells="1"><PointData><DataArray type="Float64" Name="DEPL" NumberOfComponents="3" format="ascii">0 0 0 0 0 0 0 0 0 0 0 -1</DataArray></PointData><Points><DataArray type="Float64" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0 0 0 1</DataArray></Points><Cells><DataArray type="Int64" Name="connectivity" format="ascii">0 1 2 3</DataArray><DataArray type="Int64" Name="offsets" format="ascii">4</DataArray><DataArray type="Int8" Name="types" format="ascii">71</DataArray></Cells></Piece></UnstructuredGrid></VTKFile>`;
    await fs.writeFile(path.join(tmpPvtuDir, 'piece0.vtu'), pieceVtu, 'utf8');
    const pvtuFile = path.join(tmpPvtuDir, 'parallel_test.pvtu');
    await fs.writeFile(
      pvtuFile,
      '<VTKFile type="PUnstructuredGrid" version="1.0"><PUnstructuredGrid><Piece Source="piece0.vtu"/></PUnstructuredGrid></VTKFile>',
      'utf8'
    );
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(pvtuFile), 'femWorkbench.viewer');
    const openedPvtu = await waitFor(() =>
      vscode.window.tabGroups.all.some((g) =>
        g.tabs.some((t) => (t.label || '').includes('parallel_test.pvtu'))
      )
    );
    assert.equal(openedPvtu, true, 'Expected parallel_test.pvtu CustomEditor tab to open');

    // Verify Zero-Python .med reader opens cleanly with backendMode = typescript-only (no Python needed)
    await cfg.update('backendMode', 'typescript-only', vscode.ConfigurationTarget.Global);
    const { File: H5TestFile, ready: h5Ready } = await import('h5wasm');
    const h5Mod = await h5Ready;
    const tmpH5Mem = `/ext_host_${Date.now()}.med`;
    let medBuf;
    try {
      const hf = new H5TestFile(tmpH5Mem, 'w');
      const noe = hf.create_group('ENS_MAA').create_group('MESH').create_group('NOE');
      const coo = noe.create_dataset({ name: 'COO', data: new Float64Array([0, 1, 0, 0, 0, 1, 0, 0, 0]), dtype: '<f8' });
      coo.create_attribute('ILC', 1, null, '<i4');
      coo.create_attribute('NBR', 3, null, '<i4');
      const tr = hf.get('ENS_MAA/MESH').create_group('MAI').create_group('TR3');
      tr.create_dataset({ name: 'NOD', data: new Int32Array([1, 2, 3]), dtype: '<i4' }).create_attribute('ILC', 0, null, '<i4');
      hf.close();
      medBuf = h5Mod.FS.readFile(tmpH5Mem);
    } finally {
      try { h5Mod.FS.unlink(tmpH5Mem); } catch {}
    }
    const zeroPyMedPath = path.join(tmpPvtuDir, 'zero_py_host.med');
    await fs.writeFile(zeroPyMedPath, medBuf);
    try {
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(zeroPyMedPath), 'femWorkbench.viewer');
      const openedMed = await waitFor(() =>
        vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => (t.label || '').includes('zero_py_host.med')))
      );
      assert.equal(openedMed, true, 'Expected Zero-Python zero_py_host.med CustomEditor tab to open');
    } finally {
      await cfg.update('backendMode', undefined, vscode.ConfigurationTarget.Global);
    }

    // Verify 3-step .pvd lazy timeseries CustomEditor opens cleanly with real .vtu pieces
    await fs.writeFile(path.join(tmpPvtuDir, 'step1.vtu'), pieceVtu, 'utf8');
    await fs.writeFile(path.join(tmpPvtuDir, 'step2.vtu'), pieceVtu, 'utf8');
    const pvdFile = path.join(tmpPvtuDir, 'series_test.pvd');
    await fs.writeFile(
      pvdFile,
      [
        '<?xml version="1.0"?>',
        '<VTKFile type="Collection" version="0.1">',
        '  <Collection>',
        '    <DataSet timestep="0.0" file="piece0.vtu"/>',
        '    <DataSet timestep="0.5" file="step1.vtu"/>',
        '    <DataSet timestep="1.0" file="step2.vtu"/>',
        '  </Collection>',
        '</VTKFile>',
      ].join('\n'),
      'utf8'
    );
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(pvdFile), 'femWorkbench.viewer');
    const openedPvd = await waitFor(() =>
      vscode.window.tabGroups.all.some((g) =>
        g.tabs.some((t) => (t.label || '').includes('series_test.pvd'))
      )
    );
    assert.equal(openedPvd, true, 'Expected series_test.pvd CustomEditor tab to open');
  } finally {
    await fs.rm(tmpPvtuDir, { recursive: true, force: true }).catch(() => {});
  }

  // 5. Verify extensionKind, Docker settings schema, Walkthrough assets & bundled example string arg, and opening FEM .py script
  assert.deepEqual(ext.packageJSON.extensionKind, ['workspace']);
  const inspectImg = cfg.inspect('codeAster.dockerImage');
  assert.equal(inspectImg?.defaultValue, 'simvia/code_aster:stable');

  const walkthroughs = ext.packageJSON.contributes?.walkthroughs ?? [];
  assert.ok(walkthroughs.length >= 1, 'Expected contributes.walkthroughs entry');
  for (const step of walkthroughs[0].steps ?? []) {
    if (step.media?.image) {
      const mediaPath = path.join(repoRoot, step.media.image);
      const exists = await fs.access(mediaPath).then(() => true).catch(() => false);
      assert.equal(exists, true, `Walkthrough step '${step.id}' references missing image: ${step.media.image}`);
    }
  }
  await vscode.commands.executeCommand('femWorkbench.openWalkthrough');
  await vscode.commands.executeCommand('femWorkbench.openInViewer', 'examples/cantilever_beam.vtu');

  const fenicsUri = vscode.Uri.file(path.join(repoRoot, 'examples', 'fenicsx_demo.py'));
  const fenicsDoc = await vscode.workspace.openTextDocument(fenicsUri);
  await vscode.window.showTextDocument(fenicsDoc);
  assert.ok(fenicsDoc.getText().includes('dolfinx'), 'Expected examples/fenicsx_demo.py to contain dolfinx');

  const openedTabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label));
  assert.ok(openedTabs.some((l) => l.includes('cantilever_beam.vtu')), 'Expected cantilever_beam.vtu tab');
  assert.ok(openedTabs.some((l) => l.includes('code_aster_demo.export')), 'Expected code_aster_demo.export tab');
  console.log('✔ VS Code Extension Host integration suite passed (activation, LSP SignatureHelp, CustomEditors, PVTU, PVD).');
}

module.exports = { run };
