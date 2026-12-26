const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vscode = require('vscode');

const CDP_PORT = Number(process.env.FEM_CDP_PORT || '9335');
const WS_DIR = process.env.FEM_WS_DIR;
const OUT_DIR = process.env.FEM_OUT_DIR;
const PY_EXE = process.env.FEM_PYTHON_PATH || '';
const DOLFINX_PY = process.env.FEM_DOLFINX_PYTHON || '';
const HAS_DOCKER_ASTER = process.env.FEM_HAS_DOCKER_ASTER === '1';
const REQUIRE_LIVE_SOLVERS = process.env.FEM_REQUIRE_LIVE_SOLVERS === '1';
const LIVE_RMED_PATH = process.env.FEM_LIVE_RMED_PATH || '';

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

function checkPythonModule(pyExe, modName) {
  if (!pyExe) return false;
  try {
    execFileSync(pyExe, ['-c', `import ${modName}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function createCdpClient(wsUrl, preferChildFrameName = null) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let seq = 1;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  const contextsByFrame = new Map();

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.executionContextCreated') {
      const ctx = msg.params?.context;
      if (ctx?.id && ctx?.auxData?.frameId && ctx?.auxData?.isDefault !== false) {
        contextsByFrame.set(ctx.auxData.frameId, ctx.id);
      }
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(JSON.stringify(msg.params.exceptionDetails));
    }
  });

  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await call('Runtime.enable');
  await call('Page.enable').catch(() => {});

  let targetContextId;
  if (preferChildFrameName) {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000 && !targetContextId) {
      const tree = await call('Page.getFrameTree').catch(() => null);
      const child =
        tree?.frameTree?.childFrames?.find((c) => c.frame?.name === preferChildFrameName) ??
        tree?.frameTree?.childFrames?.[0];
      if (child?.frame?.id && contextsByFrame.has(child.frame.id)) {
        targetContextId = contextsByFrame.get(child.frame.id);
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  const evalJs = async (expression) => {
    const params = { expression, awaitPromise: true, returnByValue: true };
    if (targetContextId !== undefined) params.contextId = targetContextId;
    const r = await call('Runtime.evaluate', params);
    if (r.exceptionDetails) {
      throw new Error('CDP eval error: ' + JSON.stringify(r.exceptionDetails));
    }
    return r.result?.value;
  };

  return { ws, call, evalJs, consoleErrors, exceptions };
}

async function waitForTargets(predicate, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const found = predicate(list);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for CDP target');
}

async function waitUntil(fn, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function listIframeIds() {
  const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return new Set(
    list.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench')).map((t) => t.id)
  );
}

async function openNewWebviewTarget(prevIds, openFn) {
  await openFn();
  const target = await waitForTargets(
    (list) => list.find((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id)),
    20000
  );
  return createCdpClient(target.webSocketDebuggerUrl, 'active-frame');
}

async function waitForViewerReady(cdp, expectedSubstr, timeoutMs = 20000) {
  await cdp.evalJs(`new Promise((res, rej) => {
    const t0 = Date.now();
    const poll = () => {
      const fn = document.getElementById('lbl-filename')?.textContent || '';
      const hidden = document.getElementById('status-overlay')?.classList.contains('hidden');
      const err = document.querySelector('.fw-error-box')?.textContent || '';
      if (err) return rej(new Error('Webview error card: ' + err));
      if (hidden && fn.includes(${JSON.stringify(expectedSubstr)})) return res(true);
      if (Date.now() - t0 > ${timeoutMs}) return rej(new Error('Timeout waiting for ' + ${JSON.stringify(expectedSubstr)}));
      setTimeout(poll, 80);
    };
    poll();
  })`);
  await cdp.evalJs('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
}

exports.run = async () => {
  const hasH5py = checkPythonModule(PY_EXE, 'h5py');
  const hasNumpy = checkPythonModule(PY_EXE, 'numpy');
  const hasGmsh = checkPythonModule(PY_EXE, 'gmsh');

  const ext = vscode.extensions.getExtension('dautuan88.fem-workbench');
  assert.ok(ext, 'dautuan88.fem-workbench extension must be loaded');
  await ext.activate();

  const expectedCmds = [
    'femWorkbench.openInViewer',
    'femWorkbench.openInGmshStudio',
    'femWorkbench.openAdiosDirectory',
    'femWorkbench.selectPythonEnvironment',
    'femWorkbench.checkEnvironments',
    'femWorkbench.environmentHub',
    'femWorkbench.setupLocalPython',
    'femWorkbench.setOperatingMode',
    'femWorkbench.openSetupGuide',
    'femWorkbench.runFenicsx',
    'femWorkbench.runFenicsxMpi',
    'femWorkbench.runCodeAster',
    'femWorkbench.validateCodeAsterStudy',
    'femWorkbench.extractCodeAsterCatalog',
    'femWorkbench.openMessConvergence',
    'femWorkbench.generateStudy',
    'femWorkbench.convertToVtu',
    'femWorkbench.inspectNpz',
    'femWorkbench.createProjectManifest',
    'femWorkbench.refreshExplorer',
    'femWorkbench.openWalkthrough',
  ];
  const allCmds = await vscode.commands.getCommands(true);
  for (const cmd of expectedCmds) {
    assert.ok(allCmds.includes(cmd), `Missing registered command: ${cmd}`);
  }

  const summary = {
    version: ext.packageJSON.version,
    capabilities: { hasH5py, hasNumpy, hasGmsh, hasDockerAster: HAS_DOCKER_ASTER, hasDolfinx: Boolean(DOLFINX_PY) },
    stages: {},
  };

  // Connect CDP to real VS Code Workbench window
  const wbTarget = await waitForTargets((list) => list.find((t) => t.type === 'page' && t.url.includes('vscode-app')));
  const wbCdp = await createCdpClient(wbTarget.webSocketDebuggerUrl);

  // 1. Activity Bar + Explorer + Status Bar + Walkthrough UI
  await vscode.commands.executeCommand('workbench.view.extension.femWorkbench');
  await new Promise((r) => setTimeout(r, 1200));
  const wbCheck = await wbCdp.evalJs(`(() => {
    const sb = Array.from(document.querySelectorAll('.statusbar-item')).map((el) => el.textContent?.trim() || '').filter(Boolean);
    const rows = Array.from(document.querySelectorAll('.monaco-list-row')).map((el) => el.textContent?.trim() || '').filter(Boolean);
    return {
      hasFemStatus: sb.some((t) => /FEM|Visualizer|Solver/i.test(t)),
      explorerRowsCount: rows.length,
    };
  })()`);
  assert.equal(wbCheck.hasFemStatus, true, 'Expected FEM status bar item');
  assert.ok(wbCheck.explorerRowsCount >= 3, 'Expected FEM Project Explorer tree rows');
  summary.stages.workbench = wbCheck;

  // 1b. Interactive English Walkthrough DOM, Rendered Media & Clickable Bundled Sample Link
  let prevIds = await listIframeIds();
  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').catch(() => {});
  await vscode.commands.executeCommand('femWorkbench.openWalkthrough');
  const wtReady = await waitUntil(() =>
    wbCdp.evalJs(`Boolean(document.querySelector('.gettingStartedContainer') && (document.querySelector('.gettingStartedContainer').textContent || '').includes('FEM Workbench'))`),
    8000
  );
  assert.equal(wtReady, true, 'Expected Getting Started Walkthrough container to render inside VS Code');
  await new Promise((r) => setTimeout(r, 900));
  const wtInfo = await wbCdp.evalJs(`(() => {
    const root = document.querySelector('.gettingStartedContainer');
    const txt = root?.textContent || '';
    const imgs = Array.from(root?.querySelectorAll('img') || []).map((img) => ({
      src: img.getAttribute('src') || '',
      complete: img.complete,
      w: img.naturalWidth,
      h: img.naturalHeight,
    }));
    const cmdLinks = Array.from(root?.querySelectorAll('a[data-href^="command:"], a[href^="command:"], button[data-href^="command:"]') || []).map(
      (a) => a.getAttribute('data-href') || a.getAttribute('href') || a.textContent?.trim() || ''
    );
    return {
      hasTitle: txt.includes('FEM Workbench'),
      hasZeroPythonStep: txt.includes('1. Open the 3D FEM Postprocessor'),
      hasGmshStep: txt.includes('Gmsh Desktop Studio'),
      imgCount: imgs.length,
      imgsLoaded: imgs.every((i) => i.complete && i.w > 0),
      cmdLinksCount: cmdLinks.length,
    };
  })()`);
  assert.equal(wtInfo.hasTitle && wtInfo.hasZeroPythonStep, true, `Unexpected Walkthrough DOM: ${JSON.stringify(wtInfo)}`);
  assert.ok(wtInfo.imgCount >= 1 && wtInfo.imgsLoaded, `Walkthrough images failed to load: ${JSON.stringify(wtInfo)}`);
  assert.ok(wtInfo.cmdLinksCount >= 1, `Expected command links in Walkthrough DOM: ${JSON.stringify(wtInfo)}`);

  // Capture live Walkthrough screenshot when OUT_DIR is persisted
  const wtShot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, 'walkthrough_live.png'), Buffer.from(wtShot.data, 'base64'));

  // Click the actual Walkthrough "Open Demo Cantilever Beam (.vtu)" action link inside DOM and verify Viewer opens!
  const wtVtuCdp = await openNewWebviewTarget(prevIds, async () => {
    const clicked = await wbCdp.evalJs(`(() => {
      const link = Array.from(document.querySelectorAll('.gettingStartedContainer a')).find((a) =>
        (a.textContent || '').includes('Cantilever Beam')
      );
      if (!link) return false;
      link.click();
      return true;
    })()`);
    assert.equal(clicked, true, 'Expected clickable Open Demo Cantilever Beam link inside Walkthrough DOM');
  });
  await waitForViewerReady(wtVtuCdp, 'cantilever_beam.vtu');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  wtVtuCdp.ws.close();
  summary.stages.walkthrough = wtInfo;

  // Optional post-release HTTP 200 verification for public GitHub/Marketplace media links
  if (process.env.FEM_VERIFY_PUBLIC_MEDIA === '1') {
    const urls = [
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/icon.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/demo.gif',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/demo.mp4',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/vtu_postproc.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/gmsh_studio.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/code_aster_workbench.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/abaqus_precheck.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/split_compare.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/video_poster.png',
    ];
    for (const u of urls) {
      const resp = await fetch(u, { method: 'HEAD', redirect: 'follow' });
      assert.equal(resp.status, 200, `Public Marketplace media URL returned ${resp.status}: ${u}`);
    }
    summary.stages.publicMediaUrlsOk = urls.length;
  }

  // 2. .export Graphical Form Editor
  prevIds = await listIframeIds();
  const exportUri = vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.export'));
  const expCdp = await openNewWebviewTarget(prevIds, () =>
    vscode.commands.executeCommand('vscode.openWith', exportUri, 'femWorkbench.exportForm')
  );
  await waitUntil(() => expCdp.evalJs('Boolean(document.getElementById("btn-validate") && document.querySelectorAll("#files-body tr").length >= 4)'));
  const expRes = await expCdp.evalJs(`(async () => {
    const before = document.querySelectorAll('#files-body tr').length;
    document.getElementById('btn-validate')?.click();
    await new Promise((r) => setTimeout(r, 100));
    const issueOk = document.querySelector('#issues .issue')?.textContent || '';
    document.getElementById('btn-add-file')?.click();
    const afterAdd = document.querySelectorAll('#files-body tr').length;
    const dels = document.querySelectorAll('#files-body button');
    dels[dels.length - 1]?.click();
    const afterDel = document.querySelectorAll('#files-body tr').length;
    return { before, afterAdd, afterDel, issueOk, runBtn: Boolean(document.getElementById('btn-run')) };
  })()`);
  assert.equal(expRes.before, 4);
  assert.equal(expRes.afterAdd, 5);
  assert.equal(expRes.afterDel, 4);
  assert.equal(expRes.runBtn, true);
  assert.equal(expCdp.consoleErrors.length + expCdp.exceptions.length, 0);
  await new Promise((r) => setTimeout(r, 250));
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor').catch(() => {});
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  expCdp.ws.close();
  summary.stages.exportForm = expRes;

  // 3. Code_Aster .comm Validation + Completion + PRE_GMSH
  const commUri = vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.comm'));
  const commDoc = await vscode.workspace.openTextDocument(commUri);
  await vscode.window.showTextDocument(commDoc);
  await vscode.commands.executeCommand('femWorkbench.validateCodeAsterStudy', exportUri);
  assert.deepEqual(vscode.languages.getDiagnostics(commDoc.uri), []);
  const compList = await vscode.commands.executeCommand(
    'vscode.executeCompletionItemProvider',
    commUri,
    new vscode.Position(0, 0)
  );
  const compLabels = (compList?.items ?? []).map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
  assert.ok(compLabels.includes('PRE_GMSH') && compLabels.includes('LIRE_MAILLAGE') && compLabels.includes('STAT_NON_LINE'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  summary.stages.codeAsterLsp = { compCount: compLabels.length };

  // 4. All interactive buttons inside FEM 3D Viewer on cantilever_beam.vtu
  prevIds = await listIframeIds();
  const vtuUri = vscode.Uri.file(path.join(WS_DIR, 'cantilever_beam.vtu'));
  const vtuCdp = await openNewWebviewTarget(prevIds, () =>
    vscode.commands.executeCommand('femWorkbench.openInViewer', vtuUri)
  );
  await waitForViewerReady(vtuCdp, 'cantilever_beam.vtu');
  const vtuRes = await vtuCdp.evalJs(`(async () => {
    const click = (s) => { const e = document.querySelector(s); if (!e) throw new Error('Missing ' + s); e.click(); return e; };
    const setVal = (s, v, ev = 'change') => { const e = document.querySelector(s); if (!e) throw new Error('Missing ' + s); e.value = String(v); e.dispatchEvent(new Event(ev)); return e; };
    for (const tab of ['model', 'color', 'filters', 'all']) click('.fw-tab-btn[data-tab="' + tab + '"]');
    click('#btn-toggle-sidebar');
    const collapsed = document.getElementById('sidebar').classList.contains('collapsed');
    click('#btn-toggle-sidebar');
    for (const v of ['x', '-x', 'y', '-y', 'z', '-z', 'iso']) click('#viewcube .cam-preset[data-view="' + v + '"]');
    click('#btn-axes'); click('#btn-axes');
    click('#btn-probe'); const probeOn = document.getElementById('btn-probe').classList.contains('active'); click('#btn-probe');
    click('#btn-measure'); const measureOn = document.getElementById('btn-measure').classList.contains('active'); click('#btn-measure');
    click('#btn-minmax'); const pins = !document.getElementById('pin-max').classList.contains('hidden'); click('#btn-minmax');
    click('#btn-plot-line'); const plotOpen = !document.getElementById('chart-drawer').classList.contains('hidden');
    setVal('#sel-plot-axis', 'x'); click('#btn-close-chart');
    click('#btn-table'); const tableRows = document.querySelectorAll('#extreme-table-body tr').length;
    document.querySelector('#extreme-table-body tr')?.click(); click('#btn-close-table');
    click('#btn-focus-hud'); const focus = document.getElementById('fw-root').classList.contains('focus-hud'); click('#btn-exit-focus');
    click('#btn-reset-cam');
    setVal('#sel-repr', 'surface'); setVal('#sel-repr', 'wireframe'); setVal('#sel-repr', 'surfaceEdges');
    setVal('#rng-opacity', '0.7', 'input'); setVal('#rng-opacity', '1', 'input');
    setVal('#rng-shrink', '0.8', 'input'); setVal('#rng-shrink', '1', 'input');
    click('#chk-lod'); click('#chk-lod'); click('#chk-outline'); click('#chk-outline');
    click('#btn-free-edges'); const topo = document.getElementById('lbl-topo-status').textContent; click('#btn-free-edges');
    setVal('#sel-bg', 'navy'); setVal('#sel-bg', 'slate');
    setVal('#sel-cmap', 'Viridis (matplotlib)'); setVal('#sel-cmap-bands', '12'); setVal('#sel-cmap-scale', 'log10');
    setVal('#sel-cmap-bands', '256'); setVal('#sel-cmap-scale', 'linear');
    click('#chk-deform'); click('#chk-warp-harmonic'); click('#btn-warp-play');
    const warpPlaying = document.getElementById('btn-warp-play').classList.contains('active');
    click('#btn-warp-play'); click('#chk-warp-harmonic'); click('#chk-deform');
    click('#chk-thresh'); click('#btn-thresh-fit'); click('#chk-thresh');
    setVal('#sel-slice-mode', 'clip'); setVal('#sel-slice-mode', 'slice'); setVal('#sel-slice-mode', 'off');
    click('#chk-glyph'); click('#chk-glyph');
    setVal('#inp-calc-name', 'DispMm', 'input');
    setVal('#inp-calc-expr', 'mag(DEPL) * 1000', 'input');
    click('#btn-calc-apply');
    const calcSelected = document.getElementById('sel-field').value;
    click('#btn-reload');
    await new Promise((r) => setTimeout(r, 400));
    return { collapsed, probeOn, measureOn, pins, plotOpen, tableRows, focus, topo, warpPlaying, calcSelected };
  })()`);
  assert.equal(vtuRes.collapsed && vtuRes.probeOn && vtuRes.measureOn && vtuRes.pins && vtuRes.plotOpen && vtuRes.focus && vtuRes.warpPlaying, true);
  assert.equal(vtuRes.topo, 'Watertight Closed');
  assert.equal(vtuRes.calcSelected, 'DispMm');
  assert.equal(vtuCdp.consoleErrors.length + vtuCdp.exceptions.length, 0);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  vtuCdp.ws.close();
  summary.stages.vtuViewer = vtuRes;

  // 5. PVD Timebar
  prevIds = await listIframeIds();
  const pvdCdp = await openNewWebviewTarget(prevIds, () =>
    vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'series_test.pvd')), 'femWorkbench.viewer')
  );
  await waitForViewerReady(pvdCdp, 'series_test.pvd');
  const pvdRes = await pvdCdp.evalJs(`(async () => {
    document.getElementById('btn-next-step').click();
    await new Promise((r) => setTimeout(r, 300));
    return { lbl: document.getElementById('lbl-time').textContent };
  })()`);
  assert.ok(pvdRes.lbl.includes('(2/3)'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  pvdCdp.ws.close();
  summary.stages.timebarPvd = pvdRes;

  // 6. Optional Python Core + Gmsh Studio stages
  if (hasNumpy) {
    prevIds = await listIframeIds();
    const inpCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'abaqus_bracket.inp')), 'femWorkbench.viewer')
    );
    await waitForViewerReady(inpCdp, 'abaqus_bracket.inp');
    const inpBc = await inpCdp.evalJs(`document.getElementById('bc-load-badge')?.textContent`);
    assert.equal(inpBc, 'BC: 4 · Load: 2');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    inpCdp.ws.close();

    prevIds = await listIframeIds();
    const cdbCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'ansys_beam.cdb')), 'femWorkbench.viewer')
    );
    await waitForViewerReady(cdbCdp, 'ansys_beam.cdb');
    const cdbBc = await cdbCdp.evalJs(`document.getElementById('bc-load-badge')?.textContent`);
    assert.equal(cdbBc, 'BC: 4 · Load: 2');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    cdbCdp.ws.close();

    if (fs.existsSync(path.join(WS_DIR, 'test_fields.npz'))) {
      await vscode.commands.executeCommand('femWorkbench.inspectNpz', vscode.Uri.file(path.join(WS_DIR, 'test_fields.npz')));
      await new Promise((r) => setTimeout(r, 300));
      assert.ok((vscode.window.activeTextEditor?.document.getText() || '').includes('DEPL'));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    summary.stages.pythonReaders = { inpBc, cdbBc };
  }

  if (hasGmsh) {
    prevIds = await listIframeIds();
    const gmshCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('femWorkbench.openInGmshStudio', vscode.Uri.file(path.join(WS_DIR, 'gmsh_pipe_flange.py')))
    );
    await waitForViewerReady(gmshCdp, 'gmsh_pipe_flange.py');
    const gmshRes = await gmshCdp.evalJs(`(async () => {
      document.getElementById('tab-btn-gmsh').click();
      document.querySelector('#gmsh-entities-list .fw-chip')?.click();
      const cadOpen = !document.getElementById('gmsh-cad-inspector').classList.contains('hidden');
      document.getElementById('btn-gmsh-q-sicn').click();
      document.getElementById('btn-gmsh-refine').click();
      await new Promise((r) => setTimeout(r, 1200));
      const ovHidden = document.getElementById('status-overlay').classList.contains('hidden');
      return { cadOpen, ovHidden, stats: document.getElementById('lbl-stats').textContent };
    })()`);
    assert.equal(gmshRes.cadOpen && gmshRes.ovHidden, true);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    gmshCdp.ws.close();
    summary.stages.gmshStudio = gmshRes;
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but Python gmsh was not found.');
  }

  // 7. Optional Production RMED (if user supplies FEM_LIVE_RMED_PATH)
  if (LIVE_RMED_PATH && fs.existsSync(LIVE_RMED_PATH) && hasH5py) {
    prevIds = await listIframeIds();
    const rmCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(LIVE_RMED_PATH), 'femWorkbench.viewer')
    );
    await waitForViewerReady(rmCdp, path.basename(LIVE_RMED_PATH), 25000);
    const compVal = await rmCdp.evalJs(`document.getElementById('sel-comp')?.value`);
    assert.equal(compVal, '0');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmCdp.ws.close();
    summary.stages.externalRmed = { compVal };
  }

  // 8. Setup Guide & Environment Check
  await vscode.commands.executeCommand('femWorkbench.checkEnvironments');
  await vscode.commands.executeCommand('femWorkbench.openSetupGuide');
  assert.ok((vscode.window.activeTextEditor?.document.getText() || '').includes('Pure-TS 3D Viewer'));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  // 9. Live Code_Aster Docker & FEniCSx Serial+MPI Solvers
  if (HAS_DOCKER_ASTER) {
    await vscode.commands.executeCommand('femWorkbench.runCodeAster', exportUri);
    const asterOk = await waitUntil(() => {
      const m = path.join(WS_DIR, 'code_aster_demo.mess');
      return fs.existsSync(m) && fs.readFileSync(m, 'utf8').includes('DIAGNOSTIC JOB : OK');
    }, 30000);
    assert.equal(asterOk, true, 'Expected live Docker Code_Aster run to pass');
    summary.stages.liveCodeAster = asterOk;
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but Docker local/code-aster:latest not found.');
  }

  if (DOLFINX_PY) {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    await cfg.update('pythonPath', DOLFINX_PY, vscode.ConfigurationTarget.Global);
    const fxScript = vscode.Uri.file(path.join(WS_DIR, 'fenicsx_demo.py'));
    await vscode.commands.executeCommand('femWorkbench.runFenicsx', fxScript);
    const serialOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'fenicsx_beam.pvd')), 25000);
    assert.equal(serialOk, true, 'Expected live FEniCSx serial task to create fenicsx_beam.pvd');
    await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
    for (const f of fs.readdirSync(WS_DIR)) {
      if (f.startsWith('fenicsx_beam')) fs.unlinkSync(path.join(WS_DIR, f));
    }
    const mpiPromise = vscode.commands.executeCommand('femWorkbench.runFenicsxMpi', fxScript);
    await waitUntil(() => wbCdp.evalJs('Boolean(document.querySelector(".quick-input-widget") && getComputedStyle(document.querySelector(".quick-input-widget")).display !== "none" && (document.querySelector(".quick-input-widget").textContent || "").includes("MPI"))'), 8000);
    await wbCdp.call('Page.bringToFront').catch(() => {});
    await wbCdp.evalJs('document.querySelector(".quick-input-widget input")?.focus()');
    await wbCdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await wbCdp.call('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await wbCdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await mpiPromise;
    const mpiOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'fenicsx_beam_p1_000001.vtu')), 25000);
    assert.equal(mpiOk, true, 'Expected live FEniCSx MPI task to produce rank-1 .vtu');
    summary.stages.liveFenicsx = { serialOk, mpiOk };
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but DOLFINx environment was not found.');
  }

  wbCdp.ws.close();
  fs.writeFileSync(path.join(OUT_DIR, 'live_vscode_report.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('KAIZEN_LIVE_VSCODE_OK:', JSON.stringify(summary));
};
