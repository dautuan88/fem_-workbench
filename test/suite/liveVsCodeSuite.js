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
const HAS_DOCKER_SALOME = process.env.FEM_HAS_DOCKER_SALOME === '1';
const HAS_DOCKER_FENICSX = process.env.FEM_HAS_DOCKER_FENICSX === '1';
const REQUIRE_LIVE_SOLVERS = process.env.FEM_REQUIRE_LIVE_SOLVERS === '1';
const EXPECTED_VERSION = process.env.FEM_EXPECTED_VERSION || '';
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
      const t = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP call timed out after 45s: ${method}`));
      }, 45000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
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

async function getViewportScreenBox(wbCdp, cdp) {
  const outer = await wbCdp.evalJs(`(() => {
    const frames = Array.from(document.querySelectorAll('iframe.webview.ready'));
    const visible = frames.map(f => {
      const r = f.getBoundingClientRect();
      const cs = getComputedStyle(f);
      return { left: r.left, top: r.top, width: r.width, height: r.height, vis: cs.visibility, disp: cs.display, area: r.width * r.height };
    }).filter(r => r.vis !== 'hidden' && r.disp !== 'none' && r.width > 100 && r.height > 100 && r.left >= 0 && r.top >= 0 && r.left < window.innerWidth && r.top < window.innerHeight);
    visible.sort((a, b) => b.area - a.area);
    return visible[0] || null;
  })()`);
  const inner = await cdp.evalJs(`(() => {
    const r = document.getElementById('viewport')?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  })()`);
  if (!outer || !inner) return null;
  return {
    left: outer.left + inner.left,
    top: outer.top + inner.top,
    width: inner.width,
    height: inner.height,
    cx: outer.left + inner.left + inner.width * 0.5,
    cy: outer.top + inner.top + inner.height * 0.5,
  };
}

async function getSelectorScreenPoint(wbCdp, cdp, selector) {
  const outer = await wbCdp.evalJs(`(() => {
    const frames = Array.from(document.querySelectorAll('iframe.webview.ready'));
    const visible = frames.map(f => {
      const r = f.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height, area: r.width * r.height };
    }).filter(r => r.width > 100 && r.height > 100);
    visible.sort((a, b) => b.area - a.area);
    return visible[0] || null;
  })()`);
  const inner = await cdp.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 ? { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 } : null;
  })()`);
  if (!outer || !inner) return null;
  return { x: outer.left + inner.x, y: outer.top + inner.y };
}

async function cdpClickPoint(wbCdp, x, y, button = 'left') {
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  await new Promise((r) => setTimeout(r, 220));
}

async function cdpDragPointer(wbCdp, x0, y0, x1, y1, button = 'left', steps = 8) {
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button, clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    await wbCdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: button === 'left' ? 1 : 2 });
    await new Promise((r) => setTimeout(r, 15));
  }
  await wbCdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button, clickCount: 1 });
  await new Promise((r) => setTimeout(r, 250));
}

async function waitForQuickInput(wbCdp, textSubstr = '', timeoutMs = 8000) {
  const ok = await waitUntil(
    () =>
      wbCdp.evalJs(
        `(() => {
          const w = document.querySelector('.quick-input-widget');
          if (!w || getComputedStyle(w).display === 'none') return false;
          const q = ${JSON.stringify(textSubstr)};
          const ph = w.querySelector('input')?.getAttribute('placeholder') || '';
          return !q || (w.textContent || '').includes(q) || ph.includes(q);
        })()`
      ),
    timeoutMs
  );
  assert.equal(ok, true, `Timed out waiting for VS Code QuickInput (${textSubstr || 'any'})`);
}

async function sendQuickInputKey(wbCdp, key = 'Enter', code = 'Enter', vk = 13, text = '\r') {
  await wbCdp.call('Page.bringToFront').catch(() => {});
  await wbCdp.evalJs('document.querySelector(".quick-input-widget input")?.focus()');
  await wbCdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk });
  if (text) {
    await wbCdp.call('Input.dispatchKeyEvent', { type: 'char', text, unmodifiedText: text, key, code, windowsVirtualKeyCode: vk });
  }
  await wbCdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}

async function driveQuickPick(wbCdp, itemSubstr, timeoutMs = 8000) {
  await waitForQuickInput(wbCdp, '', timeoutMs);
  const pickedOk = await wbCdp.evalJs(
    `(() => {
      const rows = Array.from(document.querySelectorAll('.quick-input-list .monaco-list-row'));
      const row = rows.find((r) => (r.textContent || '').includes(${JSON.stringify(itemSubstr)}));
      if (!row) return false;
      row.click();
      return true;
    })()`
  );
  assert.equal(pickedOk, true, `QuickPick item matching '${itemSubstr}' not found`);
  await new Promise((r) => setTimeout(r, 150));
}

async function acceptSimpleDialog(wbCdp, timeoutMs = 8000) {
  await waitForQuickInput(wbCdp, '', timeoutMs);
  await new Promise((r) => setTimeout(r, 180));
  const okClicked = await wbCdp.evalJs(
    `(() => {
      const btn = document.querySelector('.quick-input-action .monaco-button, .quick-input-header .monaco-button');
      if (btn && ((btn.textContent || '').includes('OK') || (btn.textContent || '').includes('Save') || (btn.textContent || '').includes('Open'))) {
        btn.click();
        return true;
      }
      return false;
    })()`
  );
  if (!okClicked) {
    await sendQuickInputKey(wbCdp);
  }
  await new Promise((r) => setTimeout(r, 250));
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
  const DEMO_DIR = process.env.FEM_CAPTURE_DEMO_DIR || '';
  if (DEMO_DIR) fs.mkdirSync(DEMO_DIR, { recursive: true });
  const stepAudit = [];
  let lastStepAt = Date.now();
  const recordStep = (name, detail) => {
    const now = Date.now();
    const dt = now - lastStepAt;
    lastStepAt = now;
    const idx = String(stepAudit.length + 1).padStart(2, '0');
    stepAudit.push({ step: Number(idx), name, durationMs: dt, detail });
    console.log(`[STEP ${idx}] ${name} (+${dt}ms) — ${detail}`);
  };
  const captureDemoShot = async (cdpClient, fileName) => {
    if (!DEMO_DIR) return;
    await cdpClient.call('Page.bringToFront').catch(() => {});
    await new Promise((r) => setTimeout(r, 350));
    const shot = await cdpClient.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(DEMO_DIR, fileName), Buffer.from(shot.data, 'base64'));
  };
  const hasH5py = checkPythonModule(PY_EXE, 'h5py');
  const hasNumpy = checkPythonModule(PY_EXE, 'numpy');
  const hasGmsh = checkPythonModule(PY_EXE, 'gmsh');

  const ext = vscode.extensions.getExtension('dautuan88.fem-workbench');
  assert.ok(ext, 'dautuan88.fem-workbench extension must be loaded');

  // Connect CDP to real VS Code Workbench window BEFORE touching any FEM command
  const wbTarget = await waitForTargets((list) => list.find((t) => t.type === 'page' && t.url.includes('vscode-app')));
  const wbCdp = await createCdpClient(wbTarget.webSocketDebuggerUrl);

  // 0. REX v0.3.1 Cold-Start onLanguage:python Activation + import gmsh as ... CodeLens & Real CDP Click on Editor Title Button
  const wasActiveBeforePy = ext.isActive;
  assert.equal(wasActiveBeforePy, false, 'REX v0.3.1: Extension must start cold (inactive) before opening a .py file');
  const coldPyPath = path.join(OUT_DIR, 'cold_start_gmsh_as.py');
  fs.writeFileSync(
    coldPyPath,
    [
      'import os, gmsh as gm',
      'gm.initialize()',
      'gm.model.add("cold_box")',
      'gm.model.occ.addBox(0, 0, 0, 1, 1, 1)',
      'gm.model.occ.synchronize()',
      'gm.model.mesh.generate(3)',
      '',
    ].join('\n'),
    'utf8'
  );
  const coldPyDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(coldPyPath));
  await vscode.window.showTextDocument(coldPyDoc, { preview: false });
  const activatedByPy = await waitUntil(() => ext.isActive, 8000);
  assert.equal(activatedByPy, true, 'REX v0.3.1: Opening a .py file must cold-activate dautuan88.fem-workbench via onLanguage:python');
  let coldLenses = [];
  const gotColdLens = await waitUntil(async () => {
    coldLenses = (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', coldPyDoc.uri)) || [];
    return coldLenses.some((l) => l.command?.command === 'femWorkbench.runFemScript' && /Gmsh/i.test(l.command?.title || ''));
  }, 8000);
  assert.equal(gotColdLens, true, `REX v0.3.1: Expected Gmsh CodeLens on cold-opened import gmsh as gm file, got: ${JSON.stringify(coldLenses)}`);
  let coldTitleBtnRect = null;
  const coldTitleBtnVisible = await waitUntil(async () => {
    coldTitleBtnRect = await wbCdp.evalJs(`(() => {
      const btns = Array.from(document.querySelectorAll('.editor-actions .action-label, .title.tabs .editor-actions a'));
      const hit = btns.find((b) => /Run FEM Script/i.test(b.getAttribute('aria-label') || b.getAttribute('title') || ''));
      if (!hit) return null;
      const r = hit.getBoundingClientRect();
      return r.width > 4 && r.height > 4 ? { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 } : null;
    })()`);
    return Boolean(coldTitleBtnRect);
  }, 8000);
  assert.equal(coldTitleBtnVisible, true, 'REX v0.3.1: Editor Title Bar must render Run FEM Script button on cold-opened import gmsh as gm file');
  await captureDemoShot(wbCdp, '01_gmsh_script_codelens.png');
  let coldClickOpenedViewer = false;
  if (hasGmsh) {
    const preClickIframes = await (async () => {
      const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      return new Set(list.filter((t) => t.type === 'iframe' && t.url.includes('vscode-webview')).map((t) => t.id));
    })();
    await wbCdp.call('Page.bringToFront').catch(() => {});
    await cdpClickPoint(wbCdp, coldTitleBtnRect.x, coldTitleBtnRect.y);
    const coldTarget = await waitForTargets((list) =>
      list.find((t) => t.type === 'iframe' && t.url.includes('vscode-webview') && !preClickIframes.has(t.id))
    );
    const coldGmshCdp = await createCdpClient(coldTarget.webSocketDebuggerUrl, 'active-frame');
    await waitForViewerReady(coldGmshCdp, 'cold_start_gmsh_as.py', 25000);
    const coldStats = await coldGmshCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
    assert.ok(!coldStats.includes('0 vol') && /vol/.test(coldStats), `Real CDP click on Run FEM Script button must render 3D Gmsh mesh, got: ${coldStats}`);
    await captureDemoShot(wbCdp, '02_gmsh_script_3d_mesh.png');
    coldGmshCdp.ws.close();
    coldClickOpenedViewer = true;
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  recordStep('Cold-Start Gmsh Python Script -> 3D Mesh Auto-Open', `wasActiveBeforePy=${wasActiveBeforePy}, opened3D=${coldClickOpenedViewer}`);

  await ext.activate();
  if (EXPECTED_VERSION) {
    assert.equal(
      ext.packageJSON.version,
      EXPECTED_VERSION,
      `REX v0.1.11: Loaded extension version ${ext.packageJSON.version} !== expected ${EXPECTED_VERSION}`
    );
  }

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
    'femWorkbench.runFemScript',
    'femWorkbench.runZset',
    'femWorkbench.runCodeAster',
    'femWorkbench.validateCodeAsterStudy',
    'femWorkbench.extractCodeAsterCatalog',
    'femWorkbench.openMessConvergence',
    'femWorkbench.generateStudy',
    'femWorkbench.convertToVtu',
    'femWorkbench.exportOdbToVtuScript',
    'femWorkbench.compareMultiCaseCsv',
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
    stages: {
      coldStartPython: {
        wasActiveBeforePy,
        activatedByPy,
        coldLensTitle: coldLenses[0]?.command?.title || '',
        coldTitleBtnVisible,
        coldClickOpenedViewer,
      },
    },
  };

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
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/gmsh_zset_salome_demo.gif',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/gmsh_script_run.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/zset_ut_results.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/code_aster_fenicsx_live_demo.gif',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/code_aster_live_rmed.png',
      'https://github.com/dautuan88/fem_-workbench/raw/main/media/screenshots/fenicsx_live_auto_open.png',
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
    const pMpi = document.getElementById('p-mpi');
    const pMem = document.getElementById('p-mem');
    const pMode = document.getElementById('p-mode');
    if (pMpi && pMem && pMode) {
      pMpi.value = '2'; pMpi.dispatchEvent(new Event('change'));
      pMem.value = '1024'; pMem.dispatchEvent(new Event('change'));
      pMode.value = 'batch'; pMode.dispatchEvent(new Event('change'));
      pMpi.value = '1'; pMpi.dispatchEvent(new Event('change'));
      pMem.value = '512'; pMem.dispatchEvent(new Event('change'));
      pMode.value = 'interactif'; pMode.dispatchEvent(new Event('change'));
    }
    document.getElementById('btn-add-file')?.click();
    const afterAdd = document.querySelectorAll('#files-body tr').length;
    const dels = document.querySelectorAll('#files-body button');
    dels[dels.length - 1]?.click();
    const afterDel = document.querySelectorAll('#files-body tr').length;
    return { before, afterAdd, afterDel, issueOk, rawBtn: Boolean(document.getElementById('btn-raw')), runBtn: Boolean(document.getElementById('btn-run')) };
  })()`);
  assert.equal(expRes.before, 4);
  assert.equal(expRes.afterAdd, 5);
  assert.equal(expRes.afterDel, 4);
  assert.equal(expRes.runBtn, true);
  assert.equal(expCdp.consoleErrors.length + expCdp.exceptions.length, 0);
  await expCdp.evalJs(`document.getElementById('btn-raw')?.click();`);
  await waitUntil(() => vscode.window.activeTextEditor?.document.uri.fsPath.endsWith('code_aster_demo.export'), 5000);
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
    setVal('#sel-cmap', 'Blue to Red Rainbow');
    const cbCtx = document.getElementById('cb-canvas').getContext('2d');
    const rainbowMidRgb = Array.from(cbCtx.getImageData(9, 70, 1, 1).data).slice(0, 3);
    setVal('#sel-cmap', 'Viridis (matplotlib)'); setVal('#sel-cmap-bands', '12'); setVal('#sel-cmap-scale', 'log10');
    setVal('#sel-cmap-bands', '256'); setVal('#sel-cmap-scale', 'linear');
    for (const preset of ['gmsh', 'abaqus', 'macTrackpad', 'paraview']) setVal('#sel-mouse-preset', preset);
    const dfField = document.getElementById('sel-deform-field');
    if (dfField && dfField.options.length > 0) { dfField.value = dfField.options[0].value; dfField.dispatchEvent(new Event('change')); }
    setVal('#inp-deform-scale', '2'); setVal('#inp-deform-scale', '1');
    click('#chk-deform'); click('#chk-warp-harmonic'); click('#btn-warp-play');
    const warpPlaying = document.getElementById('btn-warp-play').classList.contains('active');
    click('#btn-warp-play'); click('#chk-warp-harmonic'); click('#chk-deform');
    click('#chk-thresh'); setVal('#inp-thresh-min', '100'); setVal('#inp-thresh-max', '100000'); click('#btn-thresh-fit'); click('#chk-thresh');
    setVal('#sel-slice-mode', 'clip'); setVal('#sel-slice-axis', 'custom'); setVal('#inp-slice-nx', '1'); setVal('#inp-slice-ny', '1'); setVal('#inp-slice-nz', '0'); setVal('#rng-slice-pos', '40', 'input'); click('#chk-slice-preview'); click('#chk-slice-flip'); setVal('#sel-slice-mode', 'slice'); setVal('#sel-slice-mode', 'off'); click('#chk-slice-preview');
    const glField = document.getElementById('sel-glyph-field');
    if (glField && glField.options.length > 0) { glField.value = glField.options[0].value; glField.dispatchEvent(new Event('change')); }
    click('#chk-glyph'); setVal('#inp-glyph-stride', '1'); setVal('#inp-glyph-scale', '1.5'); click('#chk-glyph');
    setVal('#inp-calc-name', 'DispMm', 'input');
    setVal('#inp-calc-expr', 'mag(DEPL) * 1000', 'input');
    click('#btn-calc-apply');
    const calcSelected = document.getElementById('sel-field').value;

    // Yield Cap, Custom Range + Fit, Unit, Volume Slice (Python), PNG dropdown
    setVal('#inp-color-unit', 'MPa');
    click('#chk-yield-clamp');
    const cbSubYield = document.getElementById('cb-sub')?.textContent || '';
    click('#chk-yield-clamp');
    click('#chk-autorange');
    setVal('#inp-min', '1000');
    setVal('#inp-max', '50000');
    const customMaxTick = document.getElementById('cb-max')?.textContent || '';
    click('#btn-reset-range');
    const autoRestored = document.getElementById('chk-autorange').checked;
    setVal('#sel-slice-axis', 'x');
    setVal('#sel-slice-mode', 'volumeSlice');
    await new Promise((r) => setTimeout(r, 900));
    const volSliceStats = document.getElementById('lbl-stats')?.textContent || '';
    setVal('#sel-slice-mode', 'off');
    await new Promise((r) => setTimeout(r, 200));
    click('#btn-screenshot');
    const shotMenuOpen = !document.getElementById('screenshot-menu')?.classList.contains('hidden');
    window.dispatchEvent(new MouseEvent('click'));

    click('#btn-reload');
    await new Promise((r) => setTimeout(r, 400));
    return { collapsed, probeOn, measureOn, pins, plotOpen, tableRows, focus, topo, warpPlaying, calcSelected, rainbowMidRgb, cbSubYield, customMaxTick, autoRestored, volSliceStats, shotMenuOpen };
  })()`);
  assert.equal(vtuRes.collapsed && vtuRes.probeOn && vtuRes.measureOn && vtuRes.pins && vtuRes.plotOpen && vtuRes.focus && vtuRes.warpPlaying, true);
  assert.equal(vtuRes.autoRestored && vtuRes.shotMenuOpen, true);
  assert.ok(vtuRes.cbSubYield.includes('(MPa)') && vtuRes.volSliceStats.includes('80 surf'));
  assert.equal(vtuRes.topo, 'Watertight Closed');
  assert.equal(vtuRes.calcSelected, 'DispMm');
  // Kaizen v0.1.4 lock: ParaView Blue to Red Rainbow midpoint MUST be green [0, 255, 0], never magenta
  assert.ok(vtuRes.rainbowMidRgb[1] > 235 && vtuRes.rainbowMidRgb[0] < 30 && vtuRes.rainbowMidRgb[2] < 30,
    `Expected green midpoint in Blue to Red Rainbow colorbar, got ${JSON.stringify(vtuRes.rainbowMidRgb)}`);

  // Real mouse clicks on ViewCube (+X, -X, +Y, -Y, +Z, -Z, Iso [6]) inside real Electron VS Code + VTU multi-select Node+Element+Line groups
  const vcShots = new Set();
  for (const v of ['x', '-x', 'y', '-y', 'z', '-z', 'iso']) {
    const pt = await getSelectorScreenPoint(wbCdp, vtuCdp, `#viewcube .cam-preset[data-view="${v}"]`);
    assert.ok(pt, `Expected ViewCube button '${v}' screen box`);
    await cdpClickPoint(wbCdp, pt.x, pt.y);
    const s = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
    vcShots.add(s.data.slice(0, 600) + '|' + s.data.length);
  }
  assert.ok(vcShots.size >= 4, `Expected ViewCube axis buttons to rotate model into >=4 distinct views in VS Code, got ${vcShots.size}`);

  const vtuMultiGrp = await vtuCdp.evalJs(`(() => {
    const lineBtn = document.querySelector('#group-chips .fw-chip.kind-line[data-group-key]');
    const nodeBtn = document.querySelector('#group-chips .fw-chip.kind-node[data-group-key]');
    if (lineBtn) lineBtn.click();
    if (nodeBtn) nodeBtn.click();
    const summary = document.getElementById('lbl-groups-summary')?.textContent || '';
    const integralBar = document.getElementById('group-integral-bar');
    const integralVisible = Boolean(integralBar && !integralBar.classList.contains('hidden'));
    const integralText = integralBar?.textContent || '';
    document.getElementById('btn-groups-all')?.click();
    return { hasBoth: Boolean(lineBtn && nodeBtn), summary, integralVisible, integralText };
  })()`);
  assert.equal(
    vtuMultiGrp.hasBoth && vtuMultiGrp.summary === '2 selected' && vtuMultiGrp.integralVisible && vtuMultiGrp.integralText.includes('Selected:'),
    true,
    `Expected VTU multi-select Line+Node + Group Integral Bar in VS Code, got ${JSON.stringify(vtuMultiGrp)}`
  );

  // Real canvas pointer orbit, Probe hit, Measure distance, and Picked A->B Plot Over Line
  const isoBtn = await getSelectorScreenPoint(wbCdp, vtuCdp, '#viewcube .cam-preset[data-view="iso"]');
  await cdpClickPoint(wbCdp, isoBtn.x, isoBtn.y);
  const vtuBox = await getViewportScreenBox(wbCdp, vtuCdp);
  assert.ok(vtuBox, 'Expected visible WebGL viewport bounding box');
  const beforeDragShot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
  await cdpDragPointer(wbCdp, vtuBox.cx, vtuBox.cy, vtuBox.cx + 95, vtuBox.cy - 65, 'left');
  const afterDragShot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
  assert.notEqual(beforeDragShot.data, afterDragShot.data, 'Real mouse orbit drag must rotate camera and update WebGL pixels');
  await cdpClickPoint(wbCdp, isoBtn.x, isoBtn.y);

  await vtuCdp.evalJs(`document.getElementById('btn-probe')?.click()`);
  const probeCursor = await vtuCdp.evalJs(`document.getElementById('viewport').classList.contains('pick-cursor')`);
  assert.equal(probeCursor, true);
  await cdpClickPoint(wbCdp, vtuBox.cx, vtuBox.cy);
  const probeCard = await vtuCdp.evalJs(`({ hidden: document.getElementById('probe-card').classList.contains('hidden'), text: document.getElementById('probe-card').textContent, hasCopy: Boolean(document.getElementById('btn-probe-copy')) })`);
  assert.equal(probeCard.hidden, false, 'Real Node Info canvas click must display value card');
  assert.ok(
    probeCard.text.includes('Node #') && probeCard.text.includes('XYZ:') && probeCard.text.includes('VM=') && probeCard.hasCopy,
    `Expected Salome Node Info card with Node #, XYZ:, VM= and Copy button, got: ${JSON.stringify(probeCard)}`
  );

  // v0.9.0 Salome Element Info + 3D highlight + v0.10.0 SMESH Go-to-ID, Mesh Info Table, Object Browser & Quick Strip
  await vtuCdp.evalJs(`document.getElementById('btn-elem-info')?.click()`);
  await cdpClickPoint(wbCdp, vtuBox.cx, vtuBox.cy);
  const elemCard = await vtuCdp.evalJs(`({ hidden: document.getElementById('probe-card').classList.contains('hidden'), text: document.getElementById('probe-card').textContent, hasCopy: Boolean(document.getElementById('btn-probe-copy')) })`);
  assert.equal(elemCard.hidden, false, 'Real Elem Info canvas click must display Element card');
  assert.ok(
    elemCard.text.includes('Element #') && elemCard.text.includes('Nodes: [') && elemCard.text.includes('Center:') && elemCard.text.includes('Area:'),
    `Expected Salome Element Info card with Element #, Nodes, Center, Area, got: ${JSON.stringify(elemCard)}`
  );
  // v0.10.0 SMESH Go-to-Element ID #10 + Go-to-Node ID #5 + Focus + Mesh Info Table (incl. Box) + Quick Strip bidirectional shrink sync
  const smeshRes = await vtuCdp.evalJs(`(() => {
    const inp = document.getElementById('inp-goto-id');
    const go = document.getElementById('btn-goto-id');
    if (inp && go) { inp.value = '10'; go.click(); }
    const elem10Text = document.getElementById('probe-card')?.textContent || '';
    document.getElementById('btn-probe')?.click();
    const inpN = document.getElementById('inp-goto-id');
    const goN = document.getElementById('btn-goto-id');
    if (inpN && goN) { inpN.value = '5'; goN.click(); }
    const node5Text = document.getElementById('probe-card')?.textContent || '';
    const focusBtn = document.getElementById('btn-focus-picked');
    const hasFocusBtn = Boolean(focusBtn);
    focusBtn?.click();
    document.getElementById('btn-proj-mode')?.click();
    focusBtn?.click();
    document.getElementById('btn-proj-mode')?.click();
    document.getElementById('btn-probe')?.click();
    const infoTableText = document.getElementById('smesh-info-table')?.textContent || '';
    const folderCount = document.querySelectorAll('.fw-smesh-group-folder').length;
    const wireBtn = document.querySelector('.smesh-repr-btn[data-repr="wireframe"]');
    wireBtn?.click();
    const wireActive = Boolean(wireBtn?.classList.contains('active'));
    document.querySelector('.smesh-repr-btn[data-repr="surfaceEdges"]')?.click();
    const rngShrink = document.getElementById('rng-shrink');
    const btnShrink = document.getElementById('btn-smesh-shrink');
    if (rngShrink) { rngShrink.value = '0.85'; rngShrink.dispatchEvent(new Event('input')); }
    const shrinkSyncedOn = Boolean(btnShrink?.classList.contains('active'));
    if (rngShrink) { rngShrink.value = '1'; rngShrink.dispatchEvent(new Event('input')); }
    const shrinkSyncedOff = !btnShrink?.classList.contains('active');
    return { elem10Text, node5Text, hasFocusBtn, infoTableText, folderCount, wireActive, shrinkSyncedOn, shrinkSyncedOff };
  })()`);
  assert.ok(
    smeshRes.elem10Text.includes('Element #10') &&
      smeshRes.node5Text.includes('Node #5') &&
      smeshRes.hasFocusBtn &&
      smeshRes.infoTableText.includes('Nodes') &&
      smeshRes.infoTableText.includes('Volume Elements') &&
      smeshRes.infoTableText.includes('Box (Lx×Ly×Lz)') &&
      smeshRes.folderCount >= 1 &&
      smeshRes.wireActive &&
      smeshRes.shrinkSyncedOn &&
      smeshRes.shrinkSyncedOff,
    `Unexpected v0.10.0 SMESH UI results: ${JSON.stringify(smeshRes)}`
  );

  // v0.11.0 SMESH Node/Element ID Numbering Overlay (#N / #E) + Mesh Quality / Controls Table, 3D Quality Coloring & Worst Element Jump
  const smeshV11Res = await vtuCdp.evalJs(`(() => {
    const inspectCanvas = () => {
      const c = document.getElementById('id-overlay-canvas');
      if (!c || c.width === 0 || c.height === 0) return { nz: -1, amber: 0 };
      const ctx = c.getContext('2d');
      if (!ctx) return { nz: -2, amber: 0 };
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      let nz = 0;
      let amber = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 0) {
          nz++;
          // Amber #fbbf24 text pixels for Element IDs (R > 180, G > 120, B < 100)
          if (data[i] > 180 && data[i + 1] > 120 && data[i + 2] < 100) amber++;
        }
      }
      return { nz, amber };
    };
    const btnN = document.getElementById('btn-num-nodes');
    const btnE = document.getElementById('btn-num-elems');
    btnN?.click();
    const pxNodes = inspectCanvas().nz;
    btnE?.click();
    const bothSnap = inspectCanvas();
    btnN?.click();
    btnE?.click();
    const pxCleared = inspectCanvas().nz;

    const qualAcc = document.getElementById('acc-smesh-quality');
    if (qualAcc) {
      qualAcc.open = true;
      qualAcc.dispatchEvent(new Event('toggle'));
    }
    const qualTableText = document.getElementById('smesh-quality-table')?.textContent || '';
    const arBtn = document.querySelector('.smesh-qual-btn[data-qmetric="aspectRatio"]');
    const offBtn = document.querySelector('.smesh-qual-btn[data-qmetric="off"]');
    arBtn?.click();
    const cbTitleAr = document.getElementById('cb-title')?.textContent || '';
    const arActive = Boolean(arBtn?.classList.contains('active'));

    // Changing #sel-field while quality coloring is active must auto-reset quality mode to Off and restore field
    const selField = document.getElementById('sel-field');
    const prevField = selField?.value || '';
    if (selField) {
      selField.dispatchEvent(new Event('change'));
    }
    const offActiveAfterFieldChange = Boolean(offBtn?.classList.contains('active'));
    const cbTitleAfterFieldChange = document.getElementById('cb-title')?.textContent || '';

    // Test Shrink + Quality Coloring + Worst Element Jump
    const rngShrink = document.getElementById('rng-shrink');
    if (rngShrink) { rngShrink.value = '0.85'; rngShrink.dispatchEvent(new Event('input')); }
    arBtn?.click();
    const cbTitleShrinkAr = document.getElementById('cb-title')?.textContent || '';
    if (rngShrink) { rngShrink.value = '1'; rngShrink.dispatchEvent(new Event('input')); }
    offBtn?.click();
    const cbTitleRestored = document.getElementById('cb-title')?.textContent || '';

    const worstBtn = document.querySelector('.smesh-worst-btn');
    worstBtn?.click();
    const worstCardText = document.getElementById('probe-card')?.textContent || '';
    document.getElementById('btn-elem-info')?.click();
    if (qualAcc) qualAcc.open = false;

    return {
      pxNodes,
      pxBoth: bothSnap.nz,
      amberBoth: bothSnap.amber,
      pxCleared,
      qualTableText,
      cbTitleAr,
      arActive,
      prevField,
      offActiveAfterFieldChange,
      cbTitleAfterFieldChange,
      cbTitleShrinkAr,
      cbTitleRestored,
      worstCardText,
    };
  })()`);
  assert.ok(
    smeshV11Res.pxNodes > 50 &&
      smeshV11Res.pxBoth >= smeshV11Res.pxNodes &&
      smeshV11Res.amberBoth > 20 &&
      smeshV11Res.pxCleared === 0 &&
      smeshV11Res.qualTableText.includes('Aspect Ratio') &&
      smeshV11Res.qualTableText.includes('Min Angle') &&
      smeshV11Res.qualTableText.includes('Skewness') &&
      smeshV11Res.qualTableText.includes('Free Borders') &&
      smeshV11Res.arActive &&
      smeshV11Res.cbTitleAr.includes('SMESH Aspect Ratio') &&
      smeshV11Res.offActiveAfterFieldChange &&
      !smeshV11Res.cbTitleAfterFieldChange.includes('SMESH Aspect Ratio') &&
      smeshV11Res.cbTitleShrinkAr.includes('SMESH Aspect Ratio') &&
      !smeshV11Res.cbTitleRestored.includes('SMESH Aspect Ratio') &&
      smeshV11Res.worstCardText.includes('Element #'),
    `Unexpected v0.11.0 SMESH Numbering/Quality results: ${JSON.stringify(smeshV11Res)}`
  );

  // v0.9.0 Salome 2D Orthographic vs 3D Perspective projection toggle on +Z axis view
  await vtuCdp.evalJs(`document.querySelector('.cam-preset[data-view="z"]')?.click()`);
  await new Promise((r) => setTimeout(r, 150));
  const shot3dZ = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
  const proj2dLabel = await vtuCdp.evalJs(`(() => {
    const b = document.getElementById('btn-proj-mode');
    b?.click();
    return { text: b?.textContent, active: b?.classList.contains('active') };
  })()`);
  assert.equal(proj2dLabel.text, '2D', `Expected #btn-proj-mode label '2D', got: ${JSON.stringify(proj2dLabel)}`);
  assert.equal(proj2dLabel.active, true, 'Expected #btn-proj-mode active in 2D Orthographic mode');
  await new Promise((r) => setTimeout(r, 150));
  const shot2dZ = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
  assert.notEqual(shot3dZ.data, shot2dZ.data, 'Switching 3D Perspective -> 2D Orthographic on +Z must update WebGL projection pixels');
  await vtuCdp.evalJs(`document.getElementById('btn-proj-mode')?.click()`);
  await cdpClickPoint(wbCdp, isoBtn.x, isoBtn.y);

  // v0.6.0 Package A live checks: P98/±Sym colorbar buttons, Undeformed Ghost + Warp Presets, Slice sub-controls visibility
  const pkgARes = await vtuCdp.evalJs(`(() => {
    const sliceHiddenInit = document.getElementById('slice-sub-controls')?.classList.contains('hidden');
    const customHiddenInit = document.getElementById('slice-custom-normal-row')?.classList.contains('hidden');
    document.getElementById('btn-range-p98')?.click();
    const p98Auto = document.getElementById('chk-autorange')?.checked;
    const p98Max = document.getElementById('inp-max')?.value;
    document.getElementById('btn-range-sym')?.click();
    const symMin = parseFloat(document.getElementById('inp-min')?.value || '0');
    const symMax = parseFloat(document.getElementById('inp-max')?.value || '0');
    document.getElementById('btn-reset-range')?.click();
    document.querySelector('.fw-warp-preset[data-scale="10"]')?.click();
    const warpScale10 = document.getElementById('inp-deform-scale')?.value;
    const ghostChk = document.getElementById('chk-undeformed-ghost');
    if (ghostChk && !ghostChk.checked) ghostChk.click();
    const ghostOn = Boolean(ghostChk?.checked);
    document.querySelector('.fw-warp-preset[data-scale="0"]')?.click();
    const warpOff = !document.getElementById('chk-deform')?.checked;
    return { sliceHiddenInit, customHiddenInit, p98Auto, p98Max, symMin, symMax, warpScale10, ghostOn, warpOff };
  })()`);
  assert.ok(
    pkgARes.sliceHiddenInit &&
      pkgARes.customHiddenInit &&
      pkgARes.p98Auto === false &&
      Number(pkgARes.p98Max) > 0 &&
      Math.abs(pkgARes.symMin + pkgARes.symMax) < Math.max(1e-2, Math.abs(pkgARes.symMax) * 1e-3) &&
      pkgARes.warpScale10 === '10' &&
      pkgARes.ghostOn &&
      pkgARes.warpOff,
    `Unexpected v0.6.0 Package A live UI results: ${JSON.stringify(pkgARes)}`
  );

  await vtuCdp.evalJs(`document.getElementById('btn-measure')?.click()`);
  await cdpClickPoint(wbCdp, vtuBox.cx - 35, vtuBox.cy);
  const measureCardA = await vtuCdp.evalJs(`document.getElementById('measure-card')?.textContent || ''`);
  assert.ok(measureCardA.includes('Node A #'), `Expected Node A # highlight & card on 1st Measure click, got: ${measureCardA}`);
  await cdpClickPoint(wbCdp, vtuBox.cx + 35, vtuBox.cy);
  const measureCard = await vtuCdp.evalJs(`document.getElementById('measure-card')?.textContent || ''`);
  assert.ok(
    measureCard.includes('d = ') && measureCard.includes('A #') && measureCard.includes('B #'),
    `Expected real Node-to-Node Measure distance with Node A & B IDs, got: ${measureCard}`
  );
  await vtuCdp.evalJs(`document.getElementById('btn-measure')?.click()`);

  await vtuCdp.evalJs(`(() => {
    document.getElementById('btn-plot-line')?.click();
    const s = document.getElementById('sel-plot-axis');
    s.value = 'picked';
    s.dispatchEvent(new Event('change'));
  })()`);
  await new Promise((r) => setTimeout(r, 200));
  const chartBox = await getViewportScreenBox(wbCdp, vtuCdp);
  await cdpClickPoint(wbCdp, chartBox.cx - 35, chartBox.cy);
  await cdpClickPoint(wbCdp, chartBox.cx + 35, chartBox.cy);
  const pickedSvgLen = await vtuCdp.evalJs(`document.getElementById('chart-svg').innerHTML.length`);
  assert.ok(pickedSvgLen > 80, 'Picked A->B Plot Over Line must render SVG curve after two real canvas clicks');
  await vtuCdp.evalJs(`document.getElementById('btn-close-chart')?.click()`);

  // Verify Probe + Measure work cleanly while Clip Surface is active (mapped clipped PolyData point lookup)
  await vtuCdp.evalJs(`(() => {
    const s = document.getElementById('sel-slice-mode');
    s.value = 'clip';
    s.dispatchEvent(new Event('change'));
    if (!document.getElementById('btn-probe')?.classList.contains('active')) document.getElementById('btn-probe')?.click();
  })()`);
  await new Promise((r) => setTimeout(r, 250));
  await cdpClickPoint(wbCdp, vtuBox.cx - 45, vtuBox.cy);
  const clipProbe = await vtuCdp.evalJs(`({ hidden: document.getElementById('probe-card').classList.contains('hidden'), text: document.getElementById('probe-card').textContent || '' })`);
  assert.equal(clipProbe.hidden, false, 'Probe click on clipped mesh must produce valid result');
  assert.ok(clipProbe.text.includes('Node #') && !clipProbe.text.includes('No fields at picked node'), `Clipped probe must read original nodal fields, got: ${clipProbe.text}`);
  // Chief Engineer REX: Elem Info on Clipped mesh must NOT fabricate Element ID / ELGA fields
  await vtuCdp.evalJs(`document.getElementById('btn-elem-info')?.click()`);
  await cdpClickPoint(wbCdp, vtuBox.cx, vtuBox.cy);
  const clipElemText = await vtuCdp.evalJs(`document.getElementById('probe-card')?.textContent || ''`);
  assert.ok(
    clipElemText.includes('Clipped/Sliced Face') && !clipElemText.includes('Element #'),
    `Clipped Elem Info must show Clipped/Sliced Face (geometry only) without fabricating Element ID, got: ${clipElemText}`
  );
  await vtuCdp.evalJs(`document.getElementById('btn-elem-info')?.click()`);
  await vtuCdp.evalJs(`(() => {
    const s = document.getElementById('sel-slice-mode');
    s.value = 'off';
    s.dispatchEvent(new Event('change'));
    if (document.getElementById('btn-probe')?.classList.contains('active')) document.getElementById('btn-probe')?.click();
  })()`);

  // Exhaustive live VS Code button checks: sidebar-resizer, PNG 1x/Report/Alpha, Save/Load View, CSV exports, Split Compare
  const resizerPt = await getSelectorScreenPoint(wbCdp, vtuCdp, '#sidebar-resizer');
  const sbWidthBefore = await vtuCdp.evalJs(`document.getElementById('sidebar').getBoundingClientRect().width`);
  if (resizerPt) {
    await cdpDragPointer(wbCdp, resizerPt.x, resizerPt.y, resizerPt.x + 35, resizerPt.y, 'left', 4);
  }
  const sbWidthAfter = await vtuCdp.evalJs(`document.getElementById('sidebar').getBoundingClientRect().width`);
  assert.ok(sbWidthAfter >= sbWidthBefore + 15, `Expected sidebar-resizer drag to widen sidebar (${sbWidthBefore} -> ${sbWidthAfter})`);

  // Click real PNG export dropdown items (1x, 2x Report, 4x Ultra-HD, Transparent, Technical Report CSV) + Bookmark + CSV exports via VS Code simpleDialog
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-shot-1x')?.click();`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-shot-report')?.click();`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-shot-4x')?.click();`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-shot-alpha')?.click();`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-export-report-csv')?.click();`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-save-view')?.click();`);
  await acceptSimpleDialog(wbCdp);
  const png1xPath = path.join(WS_DIR, 'cantilever_beam_1x.png');
  const png2xPath = path.join(WS_DIR, 'cantilever_beam_report_2x.png');
  const png4xPath = path.join(WS_DIR, 'cantilever_beam_report_4x.png');
  const pngAlphaPath = path.join(WS_DIR, 'cantilever_beam_transparent_2x.png');
  const reportCsvPath = path.join(WS_DIR, 'cantilever_beam_technical_report.csv');
  assert.equal(await waitUntil(() => fs.existsSync(png1xPath), 5000), true, 'Expected live btn-shot-1x PNG on disk');
  assert.equal(await waitUntil(() => fs.existsSync(png2xPath), 5000), true, 'Expected live btn-shot-report PNG on disk');
  assert.equal(await waitUntil(() => fs.existsSync(png4xPath), 8000), true, 'Expected live btn-shot-4x PNG on disk');
  assert.equal(await waitUntil(() => fs.existsSync(pngAlphaPath), 5000), true, 'Expected live btn-shot-alpha PNG on disk');
  assert.equal(await waitUntil(() => fs.existsSync(reportCsvPath), 5000), true, 'Expected live btn-export-report-csv on disk');
  assert.equal(await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'cantilever_beam.vtu.fwb-view.json')), 5000), true, 'Expected live btn-save-view JSON on disk');

  // Verify real PNG IHDR dimensions prove native 4x high-DPI rendering (> 1x width & height, <= 4096px)
  const readPngDims = (p) => {
    const b = fs.readFileSync(p);
    assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `Invalid PNG signature in ${path.basename(p)}`);
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
  };
  const dims1x = readPngDims(png1xPath);
  const dims4x = readPngDims(png4xPath);
  assert.ok(
    dims4x.w > dims1x.w && dims4x.h > dims1x.h && dims4x.w <= 4096 && dims4x.h <= 4096,
    `Expected 4x Ultra-HD PNG (${dims4x.w}x${dims4x.h}) to be strictly larger than 1x (${dims1x.w}x${dims1x.h}) and <= 4096px`
  );
  const reportCsvText = fs.readFileSync(reportCsvPath, 'utf8');
  assert.ok(
    reportCsvText.includes('Section,Key,Value') &&
      reportCsvText.includes('Metadata,File,cantilever_beam.vtu') &&
      reportCsvText.includes('ElementTypes,VTK_HEXAHEDRON,256') &&
      reportCsvText.includes('Field,Association,Provenance,Components,Min,Max,MagMin,MagMax,Mean,StdDev,P95') &&
      reportCsvText.includes('DEPL'),
    `Unexpected live Technical Report CSV content: ${reportCsvText.slice(0, 400)}`
  );
  vtuRes.shot4xDims = { dims1x, dims4x };
  vtuRes.reportCsvLines = reportCsvText.trim().split(/\r?\n/).length;

  await vtuCdp.evalJs(`document.getElementById('btn-plot-line')?.click(); const ax = document.getElementById('sel-plot-axis'); ax.value = 'x'; ax.dispatchEvent(new Event('change')); const scl = document.getElementById('chk-asme-scl'); if (scl && !scl.checked) scl.click();`);
  const sclCheck = await vtuCdp.evalJs(`({
    vis: !document.getElementById('asme-scl-bar')?.classList.contains('hidden'),
    text: document.getElementById('asme-scl-bar')?.textContent || '',
    hasOrangeLine: (document.getElementById('chart-svg')?.innerHTML || '').includes('#f59e0b'),
  })`);
  assert.equal(sclCheck.vis && sclCheck.hasOrangeLine, true, `Expected ASME SCL bar & linearized SVG line, got: ${JSON.stringify(sclCheck)}`);
  assert.ok(sclCheck.text.includes('Pm=') && sclCheck.text.includes('Pb='), `Unexpected ASME SCL text: ${sclCheck.text}`);
  await vtuCdp.evalJs(`document.getElementById('btn-export-csv')?.click();`);
  await acceptSimpleDialog(wbCdp);
  const tblField = await vtuCdp.evalJs(`document.getElementById('btn-close-chart')?.click(); document.getElementById('btn-table')?.click(); document.getElementById('btn-table-csv')?.click(); document.getElementById('sel-field')?.value || 'field';`);
  await acceptSimpleDialog(wbCdp);
  await vtuCdp.evalJs(`document.getElementById('btn-close-table')?.click();`);
  assert.equal(await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'plot_over_x.csv')), 5000), true, 'Expected Plot Over Line CSV export on disk');
  const plotCsvText = fs.readFileSync(path.join(WS_DIR, 'plot_over_x.csv'), 'utf8');
  assert.ok(plotCsvText.includes('ASME_SCL_Metric,Value') && plotCsvText.includes('Membrane_Pm,') && plotCsvText.includes('Bending_Pb,'), 'Expected ASME SCL metrics in exported plot_over_x.csv');
  assert.equal(await waitUntil(() => fs.existsSync(path.join(WS_DIR, `extremes_${tblField}.csv`)), 5000), true, `Expected Top-25 Table CSV export (extremes_${tblField}.csv) on disk`);

  // v0.2.9 Live Principal Stresses (σ1, σ3), Hydrostatic (σm), Triaxiality (η) on 6-component stress tensor
  const invCheck = await vtuCdp.evalJs(`(() => {
    const sf = document.getElementById('sel-field');
    const sc = document.getElementById('sel-comp');
    const tensorOpt = Array.from(sf.options).find((o) => o.value === 'SIGM' || o.value === 'S');
    if (!tensorOpt) return { found: false };
    sf.value = tensorOpt.value;
    sf.dispatchEvent(new Event('change'));
    const titles = {};
    for (const mode of ['__principal_1__', '__principal_3__', '__hydrostatic__', '__triaxiality__']) {
      sc.value = mode;
      sc.dispatchEvent(new Event('change'));
      titles[mode] = document.getElementById('cb-title')?.textContent || '';
    }
    return { found: true, titles };
  })()`);
  assert.equal(invCheck.found, true, 'Expected 6-component stress tensor (SIGM/S) on cantilever_beam.vtu');
  assert.ok(
    invCheck.titles.__principal_1__.includes('(σ1)') &&
      invCheck.titles.__principal_3__.includes('(σ3)') &&
      invCheck.titles.__hydrostatic__.includes('(σm)') &&
      invCheck.titles.__triaxiality__.includes('(η)'),
    `Expected Principal/Hydrostatic/Triaxiality colorbar titles, got: ${JSON.stringify(invCheck.titles)}`
  );

  // v0.7.0 Live 6-Tensor ASME VIII Div.2 SCL check directly on 6-component SIGM tensor
  const tensorSclCheck = await vtuCdp.evalJs(`(() => {
    document.getElementById('btn-plot-line')?.click();
    const ax = document.getElementById('sel-plot-axis');
    ax.value = 'x';
    ax.dispatchEvent(new Event('change'));
    const scl = document.getElementById('chk-asme-scl');
    if (scl && !scl.checked) scl.click();
    return document.getElementById('asme-scl-bar')?.textContent || '';
  })()`);
  assert.ok(
    tensorSclCheck.includes('ASME SCL [6-Tensor]') && tensorSclCheck.includes('Tresca='),
    `Expected live 6-Tensor ASME SCL with Tresca on SIGM field, got: ${tensorSclCheck}`
  );
  await captureDemoShot(wbCdp, '03_vtu_asme_6tensor_scl.png');
  await vtuCdp.evalJs(`document.getElementById('btn-close-chart')?.click();`);
  recordStep('VTU 6-Tensor ASME VIII Div.2 SCL + Group Integral + Package A Controls', tensorSclCheck);

  // v0.7.0 Live 3D Mesh Group IntelliSense check (open .comm while VTU viewer has synced groups)
  {
    const commLiveDoc = await vscode.workspace.openTextDocument({
      language: 'code-aster-comm',
      content: "CHAR = AFFE_CHAR_MECA(DDL_IMPO=_F(GROUP_MA='",
    });
    const liveComps = await vscode.commands.executeCommand(
      'vscode.executeCompletionItemProvider',
      commLiveDoc.uri,
      new vscode.Position(0, 44)
    );
    const liveLabels = (liveComps?.items || []).map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    assert.ok(
      liveLabels.some((l) => /Feature_Edges|Fixed_End/i.test(l)),
      `Expected live 3D mesh group IntelliSense in .comm, got: ${JSON.stringify(liveLabels.slice(0, 15))}`
    );
    recordStep('Live 3D Mesh Group IntelliSense (.comm)', `matched groups=${liveLabels.filter((l) => /Feature_Edges|Fixed_End/i.test(l)).join(',')}`);
  }

  // v0.6.0 Global Viewer Preferences persistence check across tabs (mousePreset: abaqus -> 2nd tab -> restore paraview)
  {
    await vtuCdp.evalJs(`(() => {
      const m = document.getElementById('sel-mouse-preset');
      m.value = 'abaqus';
      m.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 250));
    const prevIdsPref = await listIframeIds();
    const prefVtpCdp = await openNewWebviewTarget(prevIdsPref, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'pressure_vessel.vtp')), 'femWorkbench.viewer')
    );
    await waitForViewerReady(prefVtpCdp, 'pressure_vessel.vtp');
    const persistedPreset = await prefVtpCdp.evalJs(`document.getElementById('sel-mouse-preset')?.value || ''`);
    assert.equal(persistedPreset, 'abaqus', `Expected globalState mousePreset='abaqus' to persist to 2nd viewer tab, got: ${persistedPreset}`);
    await prefVtpCdp.evalJs(`(() => {
      const m = document.getElementById('sel-mouse-preset');
      m.value = 'paraview';
      m.dispatchEvent(new Event('change'));
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    prefVtpCdp.ws.close();
    recordStep('Global Viewer Preferences Persistence', `tab1->tab2 mousePreset=${persistedPreset} (restored paraview)`);
  }

  // v0.2.9 Live Zero-Dependency WebM Animation Recording (#btn-record-webm)
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-record-webm')?.click();`);
  await new Promise((r) => setTimeout(r, 450));
  await vtuCdp.evalJs(`document.getElementById('btn-screenshot')?.click(); document.getElementById('btn-record-webm')?.click();`);
  await acceptSimpleDialog(wbCdp);
  const webmPath = path.join(WS_DIR, 'cantilever_beam_animation.webm');
  assert.equal(await waitUntil(() => fs.existsSync(webmPath), 8000), true, 'Expected live WebM animation file on disk');
  const webmBuf = fs.readFileSync(webmPath);
  assert.equal(webmBuf.subarray(0, 4).toString('hex'), '1a45dfa3', 'Expected valid EBML/WebM header bytes');
  assert.ok(webmBuf.length > 200, `Expected non-empty WebM video (>200B), got ${webmBuf.length}B`);
  vtuRes.v029 = { sclBar: sclCheck.text, invTitles: invCheck.titles, webmBytes: webmBuf.length };

  await vtuCdp.evalJs(`document.getElementById('btn-load-view')?.click();`);
  await waitForQuickInput(wbCdp, 'Load FEM View Bookmark', 8000);
  await waitUntil(() => wbCdp.evalJs(`(() => { const v = document.querySelector('.quick-input-widget input')?.value || ''; return v.endsWith('/') || v.endsWith('\\\\'); })()`), 4000);
  await wbCdp.evalJs('document.querySelector(".quick-input-widget input")?.focus()');
  await wbCdp.call('Input.insertText', { text: 'cantilever_beam.vtu.fwb-view.json' });
  await new Promise((r) => setTimeout(r, 200));
  await sendQuickInputKey(wbCdp);
  await waitUntil(() => wbCdp.evalJs(`(() => { const w = document.querySelector('.quick-input-widget'); return !w || getComputedStyle(w).display === 'none'; })()`), 5000);

  await vtuCdp.evalJs(`document.getElementById('btn-compare')?.click();`);
  await waitForQuickInput(wbCdp, 'Select Secondary FEM File', 8000);
  await waitUntil(() => wbCdp.evalJs(`(() => { const v = document.querySelector('.quick-input-widget input')?.value || ''; return v.endsWith('/') || v.endsWith('\\\\'); })()`), 4000);
  await wbCdp.evalJs('document.querySelector(".quick-input-widget input")?.focus()');
  await wbCdp.call('Input.insertText', { text: 'cantilever_beam.vtu' });
  await new Promise((r) => setTimeout(r, 200));
  await sendQuickInputKey(wbCdp);
  const cmpVisible = await waitUntil(() => vtuCdp.evalJs(`!document.getElementById('compare-pane')?.classList.contains('hidden')`), 10000);
  assert.equal(cmpVisible, true, 'Expected Split Compare pane visible after picking secondary file');
  const cmpTitle = await vtuCdp.evalJs(`(() => {
    document.getElementById('chk-compare-link')?.click();
    document.getElementById('chk-compare-diff')?.click();
    const t = document.getElementById('lbl-compare-title')?.textContent || '';
    document.getElementById('btn-compare-close')?.click();
    return t;
  })()`);
  assert.ok(cmpTitle.includes('Diff'), `Expected Diff title in Compare pane, got: ${cmpTitle}`);
  vtuRes.compareDiffTitle = cmpTitle;

  assert.equal(vtuCdp.consoleErrors.length + vtuCdp.exceptions.length, 0);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  vtuCdp.ws.close();
  summary.stages.vtuViewer = vtuRes;

  // 5. PVD Timebar + Point Over Time auto-prefetch across lazy timesteps
  prevIds = await listIframeIds();
  const pvdCdp = await openNewWebviewTarget(prevIds, () =>
    vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'series_test.pvd')), 'femWorkbench.viewer')
  );
  await waitForViewerReady(pvdCdp, 'series_test.pvd');
  const pvdRes = await pvdCdp.evalJs(`(async () => {
    document.getElementById('chk-time-bounce')?.click();
    document.getElementById('chk-global-range')?.click();
    const playBtn = document.getElementById('btn-play');
    playBtn.click();
    await new Promise((r) => setTimeout(r, 550));
    const playingLbl = playBtn.textContent;
    playBtn.click();
    document.getElementById('btn-prev-step').click();
    document.getElementById('btn-next-step').click();
    await new Promise((r) => setTimeout(r, 250));
    const lbl = document.getElementById('lbl-time').textContent;
    const fpsEl = document.getElementById('sel-fps');
    if (fpsEl) { fpsEl.value = '12'; fpsEl.dispatchEvent(new Event('change')); fpsEl.value = '4'; fpsEl.dispatchEvent(new Event('change')); }
    const rngStep = document.getElementById('rng-step');
    if (rngStep) { rngStep.value = '2'; rngStep.dispatchEvent(new Event('input')); }
    document.getElementById('btn-plot-line').click();
    const ax = document.getElementById('sel-plot-axis');
    ax.value = 'overTime';
    ax.dispatchEvent(new Event('change'));
    return { lbl, playingLbl };
  })()`);
  const pvdTimeReady = await waitUntil(
    () => pvdCdp.evalJs(`(document.getElementById('chart-title')?.textContent || '').includes('3 steps')`),
    10000
  );
  assert.equal(pvdRes.playingLbl, 'Pause');
  assert.ok(pvdRes.lbl.includes('(2/3)'));
  assert.equal(pvdTimeReady, true, 'Point Over Time on lazy PVD must auto-prefetch and plot all 3 timesteps');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  pvdCdp.ws.close();
  summary.stages.timebarPvd = { lbl: pvdRes.lbl, playingLbl: pvdRes.playingLbl, pvdTimeReady };

  const verifySmeshControlsOnViewer = async (cdp, label) => {
    const res = await cdp.evalJs(`(() => {
      const inspectCanvas = () => {
        const c = document.getElementById('id-overlay-canvas');
        if (!c || c.width === 0 || c.height === 0) return { nz: -1, amber: 0 };
        const ctx = c.getContext('2d');
        if (!ctx) return { nz: -2, amber: 0 };
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let nz = 0;
        let amber = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] > 0) {
            nz++;
            if (data[i] > 180 && data[i + 1] > 120 && data[i + 2] < 100) amber++;
          }
        }
        return { nz, amber };
      };
      const infoText = document.getElementById('smesh-info-table')?.textContent || '';
      const btnN = document.getElementById('btn-num-nodes');
      const btnE = document.getElementById('btn-num-elems');
      btnN?.click();
      const pxNodes = inspectCanvas().nz;
      btnE?.click();
      const both = inspectCanvas();
      btnN?.click();
      btnE?.click();
      const pxCleared = inspectCanvas().nz;

      const qualAcc = document.getElementById('acc-smesh-quality');
      if (qualAcc) {
        qualAcc.open = true;
        qualAcc.dispatchEvent(new Event('toggle'));
      }
      const qualText = document.getElementById('smesh-quality-table')?.textContent || '';
      const arBtn = document.querySelector('.smesh-qual-btn[data-qmetric="aspectRatio"]');
      const offBtn = document.querySelector('.smesh-qual-btn[data-qmetric="off"]');
      arBtn?.click();
      const cbTitleAr = document.getElementById('cb-title')?.textContent || '';
      const cbVisibleAr = !document.getElementById('colorbar')?.classList.contains('hidden');
      offBtn?.click();
      const cbTitleOff = document.getElementById('cb-title')?.textContent || '';
      const worstBtn = document.querySelector('.smesh-worst-btn');
      worstBtn?.click();
      const worstCard = document.getElementById('probe-card')?.textContent || '';
      document.getElementById('btn-elem-info')?.click();
      if (qualAcc) qualAcc.open = false;

      const projBtn = document.getElementById('btn-proj-mode');
      projBtn?.click();
      const proj2d = projBtn?.textContent || '';
      projBtn?.click();

      return { infoText, pxNodes, pxBoth: both.nz, amberBoth: both.amber, pxCleared, qualText, cbTitleAr, cbVisibleAr, cbTitleOff, worstCard, proj2d };
    })()`);
    assert.ok(
      res.infoText.includes('Nodes') &&
        res.infoText.includes('Box (Lx×Ly×Lz)') &&
        res.pxNodes > 10 &&
        res.amberBoth > 5 &&
        res.pxCleared === 0 &&
        res.qualText.includes('Aspect Ratio') &&
        res.qualText.includes('Skewness') &&
        res.qualText.includes('Free Borders') &&
        res.cbVisibleAr &&
        res.cbTitleAr.includes('SMESH Aspect Ratio') &&
        res.worstCard.includes('Element #') &&
        res.proj2d === '2D',
      `[${label}] SMESH controls verification failed: ${JSON.stringify(res)}`
    );
    return label;
  };
  const smeshVerifiedFormats = ['vtu'];

  // 6. Optional Python Core + Gmsh Studio stages
  if (hasNumpy) {
    prevIds = await listIframeIds();
    const inpCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'abaqus_bracket.inp')), 'femWorkbench.viewer')
    );
    await waitForViewerReady(inpCdp, 'abaqus_bracket.inp');
    smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(inpCdp, 'abaqus_inp'));
    const inpMultiGroup = await inpCdp.evalJs(`(() => {
      const chips = Array.from(document.querySelectorAll('#group-chips .fw-chip[data-group-key]'));
      const el1 = chips.find(c => (c.textContent || '').includes('BRACKET_1:WEB_SECTION'));
      const el2 = chips.find(c => (c.textContent || '').includes('BRACKET_2:TIP_SECTION'));
      const n1 = chips.find(c => (c.textContent || '').includes('BRACKET_1:CLAMPED_END'));
      if (!el1 || !el2 || !n1) return null;
      document.getElementById('chk-bc-symbols')?.click();
      document.getElementById('chk-bc-symbols')?.click();
      document.getElementById('chk-group-isolate-nodes')?.click();
      el1.click(); el2.click(); n1.click();
      const activeCount = document.querySelectorAll('#group-chips .fw-chip.active').length;
      const summaryTxt = document.getElementById('lbl-groups-summary')?.textContent;
      const statsTxt = document.getElementById('lbl-stats')?.textContent;
      document.getElementById('chk-group-isolate-nodes')?.click();
      document.getElementById('btn-groups-all')?.click();
      const clearedCount = document.querySelectorAll('#group-chips .fw-chip[data-group-key].active').length;
      return { activeCount, summaryTxt, statsTxt, clearedCount, bc: document.getElementById('bc-load-badge')?.textContent };
    })()`);
    assert.ok(inpMultiGroup && inpMultiGroup.activeCount === 3 && inpMultiGroup.summaryTxt === '3 selected' && inpMultiGroup.clearedCount === 0,
      `Expected simultaneous multi-select of 2 ELSET + 1 NSET on Abaqus INP, got ${JSON.stringify(inpMultiGroup)}`);
    const inpBc = inpMultiGroup.bc;
    assert.equal(inpBc, 'BC: 4 · Load: 2');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    inpCdp.ws.close();

    prevIds = await listIframeIds();
    const cdbCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'ansys_beam.cdb')), 'femWorkbench.viewer')
    );
    await waitForViewerReady(cdbCdp, 'ansys_beam.cdb');
    smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(cdbCdp, 'ansys_cdb'));
    const cdbBc = await cdbCdp.evalJs(`document.getElementById('bc-load-badge')?.textContent`);
    assert.equal(cdbBc, 'BC: 4 · Load: 2');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    cdbCdp.ws.close();

    if (fs.existsSync(path.join(WS_DIR, 'test_fields.npz'))) {
      await vscode.commands.executeCommand('femWorkbench.inspectNpz', vscode.Uri.file(path.join(WS_DIR, 'test_fields.npz')));
      await new Promise((r) => setTimeout(r, 300));
      assert.ok((vscode.window.activeTextEditor?.document.getText() || '').includes('DEPL'));
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      prevIds = await listIframeIds();
      const npzCdp = await openNewWebviewTarget(prevIds, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'test_fields.npz')), 'femWorkbench.npzViewer')
      );
      await waitForViewerReady(npzCdp, 'test_fields.npz');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      npzCdp.ws.close();
    }
    if (fs.existsSync(path.join(WS_DIR, 'test_diag.odb'))) {
      prevIds = await listIframeIds();
      const odbCdp = await openNewWebviewTarget(prevIds, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'test_diag.odb')), 'femWorkbench.npzViewer')
      );
      const odbErrOk = await waitUntil(
        () => odbCdp.evalJs(`((document.querySelector('.fw-diag-card')?.textContent || document.querySelector('.fw-error-box')?.textContent || '')).includes('.odb')`),
        10000
      );
      assert.equal(odbErrOk, true, 'Expected honest proprietary .odb diagnostic card (.fw-diag-card) in live VS Code');
      await odbCdp.evalJs(`document.querySelector('.diag-copy-btn')?.click(); document.getElementById('btn-diag-env')?.click();`);
      await waitUntil(() => (vscode.window.activeTextEditor?.document.getText() || '').includes('FEM Workbench Environment Diagnostics'), 8000);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      odbCdp.ws.close();
    }
    summary.stages.pythonReaders = { inpBc, cdbBc };
  }

  console.log('[kaizen-stage] 6. pythonReaders done, starting 7. gmshStudio');
  if (hasGmsh) {
    prevIds = await listIframeIds();
    const gmshCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('femWorkbench.openInGmshStudio', vscode.Uri.file(path.join(WS_DIR, 'gmsh_pipe_flange.py')))
    );
    console.log('[kaizen-stage] 7a1. gmsh target opened');
    await waitForViewerReady(gmshCdp, 'gmsh_pipe_flange.py');
    console.log('[kaizen-stage] 7a2. gmsh viewer ready');
    const gmshPre = await gmshCdp.evalJs(`(async () => {
      document.getElementById('tab-btn-gmsh').click();
      document.querySelector('#gmsh-entities-list .fw-chip')?.click();
      const cadOpen = !document.getElementById('gmsh-cad-inspector').classList.contains('hidden');
      document.getElementById('btn-cad-add-surf')?.click();
      await new Promise((r) => setTimeout(r, 250));
      return { cadOpen };
    })()`);
    const pyUri = vscode.Uri.file(path.join(WS_DIR, 'gmsh_pipe_flange.py'));
    const pyDocPre = await vscode.workspace.openTextDocument(pyUri);
    assert.equal(pyDocPre.isDirty, false, 'REX v0.1.8: insertGmshSnippet must save gmsh_pipe_flange.py cleanly');
    const dirtyEdit = new vscode.WorkspaceEdit();
    dirtyEdit.insert(pyUri, new vscode.Position(0, 0), '# dirty-unsaved-remesh-edit\n');
    await vscode.workspace.applyEdit(dirtyEdit);
    assert.equal(pyDocPre.isDirty, true, 'Expected gmsh_pipe_flange.py to be dirty before clicking Remesh');
    console.log('[kaizen-stage] 7a3. running gmshRes');
    const gmshRes = await gmshCdp.evalJs(`(async () => {
      const waitRemesh = async (fn, pred) => {
        const prev = document.getElementById('lbl-stats').textContent;
        fn();
        await new Promise((r) => setTimeout(r, 80));
        const t0 = Date.now();
        while (Date.now() - t0 < 15000) {
          const ov = document.getElementById('status-overlay');
          const cur = document.getElementById('lbl-stats').textContent;
          if (ov?.classList.contains('hidden') && (pred ? pred(cur) : cur !== prev)) return cur;
          await new Promise((r) => setTimeout(r, 80));
        }
        return document.getElementById('lbl-stats').textContent;
      };
      const statsHexOnOpen = await waitRemesh(() => document.getElementById('chk-gmsh-recombine').click());
      await waitRemesh(() => document.getElementById('chk-gmsh-recombine').click());
      const stats1d = await waitRemesh(() => document.getElementById('btn-gmsh-1d').click(), (s) => s.includes('0 surf'));
      const stats2d = await waitRemesh(() => document.getElementById('btn-gmsh-2d').click(), (s) => !s.includes('0 surf') && s.includes('0 vol'));
      const recombChk = document.getElementById('chk-gmsh-recombine');
      recombChk.checked = true;
      const statsHex3d = await waitRemesh(() => document.getElementById('btn-gmsh-3d').click(), (s) => !s.includes('0 vol'));
      recombChk.checked = false;
      const sz = document.getElementById('inp-gmsh-size');
      const statsFine = await waitRemesh(() => {
        sz.value = '0.5';
        sz.dispatchEvent(new Event('change'));
      }, (s) => s.includes('1 ') || s.includes('1,') || parseInt(s.replace(/[^0-9]/g, ''), 10) > 1000);
      await waitRemesh(() => {
        sz.value = '1.0';
        sz.dispatchEvent(new Event('change'));
      });
      document.getElementById('btn-gmsh-q-gamma').click();
      document.getElementById('btn-gmsh-q-ar').click();
      document.getElementById('btn-isolate-bad-q').click();
      document.getElementById('btn-gmsh-q-sicn').click();
      const stats = await waitRemesh(() => document.getElementById('btn-gmsh-refine').click());
      const waitSettled = async (label, fn) => {
        fn();
        await new Promise((r) => setTimeout(r, 250));
        const t0 = Date.now();
        while (Date.now() - t0 < 5000) {
          const ov = document.getElementById('status-overlay');
          if (ov?.classList.contains('hidden')) return label + ':' + document.getElementById('lbl-stats').textContent;
          await new Promise((r) => setTimeout(r, 80));
        }
        return label + ':TIMEOUT_OV=' + (document.getElementById('status-overlay')?.textContent || '').trim().slice(0, 120);
      };
      const optLog = [];
      const orderEl = document.getElementById('sel-gmsh-order');
      const algo2dEl = document.getElementById('sel-gmsh-algo2d');
      const algo3dEl = document.getElementById('sel-gmsh-algo3d');
      const smoothEl = document.getElementById('inp-gmsh-smooth');
      const curvEl = document.getElementById('chk-gmsh-curvature');
      const optEl = document.getElementById('sel-gmsh-optimize');
      optLog.push(await waitSettled('order2', () => { orderEl.value = '2'; orderEl.dispatchEvent(new Event('change')); }));
      optLog.push(await waitSettled('algo2d5', () => { algo2dEl.value = '5'; algo2dEl.dispatchEvent(new Event('change')); }));
      optLog.push(await waitSettled('algo3d10', () => { algo3dEl.value = '10'; algo3dEl.dispatchEvent(new Event('change')); }));
      optLog.push(await waitSettled('smooth3', () => { smoothEl.value = '3'; smoothEl.dispatchEvent(new Event('change')); }));
      optLog.push(await waitSettled('curv', () => { curvEl.click(); }));
      optLog.push(await waitSettled('netgen', () => { optEl.value = 'Netgen'; optEl.dispatchEvent(new Event('change')); }));
      optLog.push(await waitSettled('reset', () => { orderEl.value = '1'; optEl.value = 'none'; algo2dEl.value = '6'; algo3dEl.value = '1'; smoothEl.value = '0'; if (curvEl.checked) curvEl.checked = false; orderEl.dispatchEvent(new Event('change')); }));
      document.getElementById('chk-cad-curves')?.click();
      document.getElementById('chk-cad-curves')?.click();
      document.getElementById('chk-cad-points')?.click();
      document.getElementById('chk-cad-points')?.click();
      document.getElementById('chk-gmsh-autoremesh')?.click();
      const ovHidden = document.getElementById('status-overlay').classList.contains('hidden');
      const ovText = document.getElementById('status-overlay').textContent;
      return { ovHidden, ovText, statsHexOnOpen, stats1d, stats2d, statsHex3d, statsFine, stats, optLog };
    })()`);
    console.log('[kaizen-stage] 7b. gmshRes opts:', JSON.stringify(gmshRes.optLog));
    await gmshCdp.evalJs(`(() => {
      const th = document.getElementById('chk-thresh');
      if (th && th.checked) th.click();
      document.querySelector('#viewcube .cam-preset[data-view="iso"]')?.click();
      document.getElementById('gmsh-cad-inspector')?.classList.add('hidden');
      document.getElementById('btn-gmsh-pick-cad')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));
    const gmshBox = await getViewportScreenBox(wbCdp, gmshCdp);
    if (gmshBox) {
      await wbCdp.call('Page.bringToFront').catch(() => {});
      const hitEl = await wbCdp.evalJs(`(() => {
        const el = document.elementFromPoint(${gmshBox.cx}, ${gmshBox.cy});
        return el ? el.tagName + '#' + el.id + '.' + el.className : 'null';
      })()`);
      console.log('[kaizen-stage] 7c0. elementFromPoint:', hitEl);
      await cdpClickPoint(wbCdp, gmshBox.cx, gmshBox.cy);
    }
    const pickDiag = await gmshCdp.evalJs(`(() => {
      const ov = document.getElementById('status-overlay')?.classList.contains('hidden');
      const insp = document.getElementById('gmsh-cad-inspector')?.textContent || '';
      const activePick = document.getElementById('btn-gmsh-pick-cad')?.classList.contains('active');
      const lastPick = document.getElementById('btn-gmsh-pick-cad')?.dataset.lastPick || '';
      const lbl = document.getElementById('lbl-stats')?.textContent || '';
      const fields = Array.from(document.getElementById('sel-field')?.options || []).map(o => o.value);
      const canvas = document.querySelector('#viewport canvas');
      const rect = document.getElementById('viewport')?.getBoundingClientRect();
      return { ov, insp, activePick, lastPick, lbl, fields, cw: canvas?.width, ch: canvas?.height, rw: rect?.width, rh: rect?.height };
    })()`);
    console.log('[kaizen-stage] 7c. pickDiag:', JSON.stringify(pickDiag), 'gmshBox:', JSON.stringify(gmshBox));
    const cadPickedVis = await waitUntil(() => gmshCdp.evalJs(`!document.getElementById('gmsh-cad-inspector')?.classList.contains('hidden')`), 5000);
    assert.equal(cadPickedVis, true, 'Expected live canvas Pick CAD Surface Tag click to open CAD inspector');
    console.log('[kaizen-stage] 7d. clicking export vtu');
    await gmshCdp.evalJs(`(() => {
      document.getElementById('btn-cad-isolate')?.click();
      const th = document.getElementById('chk-thresh');
      if (th && th.checked) th.click();
      document.getElementById('btn-cad-add-vol')?.click();
      document.getElementById('btn-cad-add-size')?.click();
      const expFmt = document.getElementById('sel-gmsh-export');
      if (expFmt) expFmt.value = 'vtu';
      document.getElementById('btn-gmsh-export')?.click();
    })()`);
    console.log('[kaizen-stage] 7e. waiting acceptSimpleDialog');
    await acceptSimpleDialog(wbCdp);
    console.log('[kaizen-stage] 7f. waiting gmshVtuOk');
    const gmshVtuOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'gmsh_pipe_flange.vtu')), 10000);
    assert.equal(gmshVtuOk, true, 'Expected btn-gmsh-export to write gmsh_pipe_flange.vtu');
    await gmshCdp.evalJs(`document.getElementById('btn-gmsh-pick-cad')?.click()`);
    assert.equal(gmshPre.cadOpen && gmshRes.ovHidden, true, `Gmsh Studio final overlay not hidden: ${JSON.stringify({ gmshPre, gmshRes })}`);
    assert.equal(/0 vol/.test(gmshRes.statsHexOnOpen), false, `REX v0.1.7: Direct Recombine click on open must produce >0 volume hexes, got: ${gmshRes.statsHexOnOpen}`);
    assert.ok(!gmshRes.statsHexOnOpen.startsWith('343 pts'), `Direct Recombine click on open must remesh to all-hex, got: ${gmshRes.statsHexOnOpen}`);
    assert.ok(gmshRes.stats1d.includes('0 surf') && gmshRes.stats2d.includes('0 vol'), `Expected 1D/2D dimension steps: ${JSON.stringify(gmshRes)}`);
    assert.equal(/0 vol/.test(gmshRes.statsHex3d), false, `REX v0.1.7: Recombine Quad/Hex 3D must produce >0 volume hexes, got: ${gmshRes.statsHex3d}`);
    assert.ok(!gmshRes.statsFine.startsWith('343 pts'), `REX v0.1.7: SizeFactor=0.5 must increase mesh density, got: ${gmshRes.statsFine}`);
    const pyDoc = await vscode.workspace.openTextDocument(pyUri);
    assert.equal(pyDoc.isDirty, false, 'REX v0.1.8: ensureSavedOnDisk during remesh must save dirty gmsh_pipe_flange.py cleanly');
    assert.ok(pyDoc.getText().includes('# dirty-unsaved-remesh-edit'), 'Dirty edit must persist on disk via remesh without watcher cancellation');
    assert.ok(pyDoc.getText().includes('addPhysicalGroup(2,'), 'Expected Physical Surface snippet persisted in gmsh_pipe_flange.py');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    gmshCdp.ws.close();
    summary.stages.gmshStudio = gmshRes;
    console.log('[kaizen-stage] 7. gmshStudio done, starting externalRmed');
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
    await rmCdp.evalJs(`(() => {
      const selCmap = document.getElementById('sel-cmap');
      if (selCmap) { selCmap.value = 'Blue to Red Rainbow'; selCmap.dispatchEvent(new Event('change')); }
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    const rmFullShot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'rmed_live_full_rainbow.png'), Buffer.from(rmFullShot.data, 'base64'));
    const rmedMultiRes = await rmCdp.evalJs(`(() => {
      const compVal = document.getElementById('sel-comp')?.value || '';
      const grpFilter = document.getElementById('inp-group-filter');
      if (grpFilter) { grpFilter.value = 'FISS'; grpFilter.dispatchEvent(new Event('input')); }
      const fissCount = Array.from(document.querySelectorAll('#group-chips .fw-chip[data-group-key]')).filter(c => getComputedStyle(c).display !== 'none').length;
      if (grpFilter) { grpFilter.value = ''; grpFilter.dispatchEvent(new Event('input')); }
      const chips = Array.from(document.querySelectorAll('#group-chips .fw-chip[data-group-key]'));
      const nodeChips = chips.filter(c => c.classList.contains('kind-node'));
      const elemChips = chips.filter(c => c.classList.contains('kind-element'));
      const lineChips = chips.filter(c => c.classList.contains('kind-line'));
      if (elemChips[0]) elemChips[0].click();
      if (elemChips[1]) elemChips[1].click();
      if (nodeChips[0]) nodeChips[0].click();
      if (lineChips[0]) lineChips[0].click();
      const selectedCnt = chips.filter(c => c.classList.contains('active')).length;
      const summary = document.getElementById('lbl-groups-summary')?.textContent || '';
      const clearBtnVis = !document.getElementById('btn-groups-clear')?.classList.contains('hidden');
      const elgaEl = document.getElementById('chk-elga-cloud');
      const hasElga = Boolean(elgaEl && !elgaEl.disabled);
      if (hasElga) { elgaEl.click(); elgaEl.click(); }
      return {
        compVal,
        fissCount,
        clearBtnVis,
        hasElga,
        nodeCount: nodeChips.length,
        elemCount: elemChips.length,
        lineCount: lineChips.length,
        selectedCnt,
        summary,
      };
    })()`);
    assert.equal(rmedMultiRes.compVal, '0');
    assert.ok(rmedMultiRes.fissCount >= 2 && rmedMultiRes.clearBtnVis);
    assert.ok(rmedMultiRes.nodeCount >= 1 && rmedMultiRes.elemCount >= 2 && rmedMultiRes.selectedCnt >= 3,
      `Expected logical multi-select of ELEME + NOEUD + Line groups on RMED, got ${JSON.stringify(rmedMultiRes)}`);
    await new Promise((r) => setTimeout(r, 350));
    const rmShot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'rmed_live_multi_rainbow.png'), Buffer.from(rmShot.data, 'base64'));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmCdp.ws.close();
    summary.stages.externalRmed = rmedMultiRes;
  }

  if (LIVE_RMED_PATH && fs.existsSync(LIVE_RMED_PATH)) {
    // 7d. Force Zero-Python (typescript-only) mode on real PIPE_V2 .rmed inside live Electron VS Code
    const cfgZp = vscode.workspace.getConfiguration('femWorkbench');
    const prevBackendMode = cfgZp.get('backendMode', 'auto');
    try {
      await cfgZp.update('backendMode', 'typescript-only', vscode.ConfigurationTarget.Global);
      prevIds = await listIframeIds();
      const zpCdp = await openNewWebviewTarget(prevIds, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(LIVE_RMED_PATH), 'femWorkbench.viewer')
      );
      await waitForViewerReady(zpCdp, path.basename(LIVE_RMED_PATH), 30000);
      const zpCheck = await zpCdp.evalJs(`(() => ({
        stats: document.getElementById('lbl-stats')?.textContent || '',
        fields: [...document.querySelectorAll('#sel-field option')].map(o => o.value),
        groupsCount: document.querySelectorAll('#group-chips .fw-chip[data-group-key]').length,
      }))()`);
      assert.ok(zpCheck.stats.includes('12 826 pts') || zpCheck.stats.includes('12 826 pts') || zpCheck.stats.includes('12,826 pts'), `Expected compacted Zero-Python RMED to load 12 826 boundary pts, got: ${zpCheck.stats}`);
      assert.ok(zpCheck.fields.includes('r_ep_pw_DEPL'), `Expected Zero-Python RMED field r_ep_pw_DEPL, got: ${JSON.stringify(zpCheck.fields)}`);
      assert.equal(zpCheck.groupsCount, 27, `Expected 27 logical MED groups in Zero-Python RMED, got ${zpCheck.groupsCount}`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      zpCdp.ws.close();

      // Also verify Zero-Python Abaqus .inp opens cleanly under typescript-only mode
      prevIds = await listIframeIds();
      const zpInpCdp = await openNewWebviewTarget(prevIds, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'abaqus_bracket.inp')), 'femWorkbench.viewer')
      );
      await waitForViewerReady(zpInpCdp, 'abaqus_bracket.inp', 15000);
      const zpInpStats = await zpInpCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      assert.ok(zpInpStats.includes('24 pts'), `Expected Zero-Python .inp stats to include 24 pts, got: ${zpInpStats}`);
      zpInpCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      summary.stages.zeroPythonRmed = { ...zpCheck, zpInpStats };
    } finally {
      await cfgZp.update('backendMode', prevBackendMode === 'auto' ? undefined : prevBackendMode, vscode.ConfigurationTarget.Global);
    }
  }

  // 8. Setup Guide, Environment Check, .comm Hover, .step CAD routing, & Converted Volumetric VTU
  await vscode.commands.executeCommand('femWorkbench.checkEnvironments');
  await vscode.commands.executeCommand('femWorkbench.openSetupGuide');
  assert.ok((vscode.window.activeTextEditor?.document.getText() || '').includes('Zero-Python 3D Viewer'));
  const hoverCommUri = vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.comm'));
  const hoverCommDoc = await vscode.workspace.openTextDocument(hoverCommUri);
  await vscode.window.showTextDocument(hoverCommDoc);
  const hoversCmd = await vscode.commands.executeCommand('vscode.executeHoverProvider', hoverCommUri, new vscode.Position(2, 3));
  const hoversKw = await vscode.commands.executeCommand('vscode.executeHoverProvider', hoverCommUri, new vscode.Position(2, 12));
  assert.ok((hoversCmd?.length ?? 0) >= 1, 'Expected Code_Aster command hover on PRE_GMSH');
  assert.ok((hoversKw?.length ?? 0) >= 1, 'REX v0.1.8: Expected Code_Aster enclosing keyword hover on UNITE_GMSH');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  if (hasGmsh && PY_EXE) {
    const extRoot = vscode.extensions.getExtension('dautuan88.fem-workbench')?.extensionPath || path.resolve(__dirname, '../..');
    const stepPath = path.join(WS_DIR, 'rex019_cad.step');
    const igesPath = path.join(WS_DIR, 'rex020_cad.iges');
    const convOut = path.join(WS_DIR, 'rex019_bracket.converted.vtu');
    execFileSync(PY_EXE, ['-c', `
import gmsh
from fem_workbench_core import convert_to_vtu
gmsh.initialize(); gmsh.option.setNumber("General.Terminal", 0); gmsh.model.add("rex19")
b = gmsh.model.occ.addBox(0, 0, 0, 1.0, 0.4, 0.4)
c = gmsh.model.occ.addCylinder(0.5, 0.2, 0.0, 0.0, 0.0, 0.5, 0.1)
gmsh.model.occ.cut([(3, b)], [(3, c)]); gmsh.model.occ.synchronize()
gmsh.write(${JSON.stringify(stepPath)})
gmsh.write(${JSON.stringify(igesPath)})
gmsh.finalize()
convert_to_vtu(${JSON.stringify(path.join(WS_DIR, 'abaqus_bracket.inp'))}, ${JSON.stringify(convOut)})
`], { env: { ...process.env, PYTHONPATH: path.join(extRoot, 'python') } });

    prevIds = await listIframeIds();
    const stepCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('femWorkbench.openInViewer', vscode.Uri.file(stepPath))
    );
    await waitForViewerReady(stepCdp, 'rex019_cad.step', 20000);
    const stepTabVis = await stepCdp.evalJs(`getComputedStyle(document.getElementById('tab-btn-gmsh')).display !== 'none'`);
    assert.equal(stepTabVis, true, 'REX v0.1.9: openInViewer on .step CAD must open Gmsh 3D Studio controls');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    stepCdp.ws.close();

    prevIds = await listIframeIds();
    const igesCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('femWorkbench.openInViewer', vscode.Uri.file(igesPath))
    );
    await waitForViewerReady(igesCdp, 'rex020_cad.iges', 20000);
    const igesTabVis = await igesCdp.evalJs(`getComputedStyle(document.getElementById('tab-btn-gmsh')).display !== 'none'`);
    assert.equal(igesTabVis, true, 'REX v0.1.10: openInViewer on .iges CAD must open Gmsh 3D Studio controls');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    igesCdp.ws.close();

    prevIds = await listIframeIds();
    const convCdp = await openNewWebviewTarget(prevIds, () =>
      vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(convOut), 'femWorkbench.viewer')
    );
    await waitForViewerReady(convCdp, 'rex019_bracket.converted.vtu');
    const convStats = await convCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
    assert.ok(convStats.includes('4 vol'), `REX v0.1.9: Converted Abaqus VTU must preserve 4 volume cells, got: ${convStats}`);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    convCdp.ws.close();
    await vscode.commands.executeCommand('femWorkbench.refreshExplorer');
    summary.stages.rex019Checks = { stepTabVis, igesTabVis, convStats };
  }

  // 8b. v0.2.6 Zero-Blindspot Live Format & Command Coverage (.fil, .frd, .msh, .xdmf, .vtp, .vtk, .odb default + binary-.fil fallthrough, exportOdbToVtuScript)
  {
    console.log('[kaizen-stage] 8b. v0.2.6 all-formats live coverage starting');
    const fDir = path.join(WS_DIR, 'v026_formats');
    fs.mkdirSync(fDir, { recursive: true });

    const fmtI = (v) => {
      const s = String(v);
      return `I${String(s.length).padStart(2, ' ')}${s}`;
    };
    const fmtD = (v) => `D${v.toExponential(15).replace('e', 'D').padStart(22, ' ')}`;
    const fmtA = (s) => `A${s.padEnd(8, ' ').slice(0, 8)}`;

    // 1) Abaqus ASCII .fil
    const filPath = path.join(fDir, 'live_tet.fil');
    fs.writeFileSync(
      filPath,
      [
        `*${fmtI(6)}${fmtI(1901)}${fmtI(1)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
        `*${fmtI(6)}${fmtI(1901)}${fmtI(2)}${fmtD(1)}${fmtD(0)}${fmtD(0)}`,
        `*${fmtI(6)}${fmtI(1901)}${fmtI(3)}${fmtD(0)}${fmtD(1)}${fmtD(0)}`,
        `*${fmtI(6)}${fmtI(1901)}${fmtI(4)}${fmtD(0)}${fmtD(0)}${fmtD(1)}`,
        `*${fmtI(8)}${fmtI(1900)}${fmtI(1)}${fmtA('C3D4')}${fmtI(1)}${fmtI(2)}${fmtI(3)}${fmtI(4)}`,
        `*${fmtI(4)}${fmtI(2000)}${fmtD(1.0)}${fmtD(1.0)}`,
        `*${fmtI(3)}${fmtI(1)}${fmtI(1)}`,
        `*${fmtI(8)}${fmtI(11)}${fmtD(100)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}${fmtD(0)}`,
      ].join('\n'),
      'utf8'
    );

    // 2) CalculiX .frd
    const frdPath = path.join(fDir, 'live_cube.frd');
    fs.writeFileSync(
      frdPath,
      [
        '    1CUNIT_CUBE',
        '    2C                  8                                     1',
        ' -1         1 0.00000E+00 0.00000E+00 0.00000E+00',
        ' -1         2 1.00000E+00 0.00000E+00 0.00000E+00',
        ' -1         3 1.00000E+00 1.00000E+00 0.00000E+00',
        ' -1         4 0.00000E+00 1.00000E+00 0.00000E+00',
        ' -1         5 0.00000E+00 0.00000E+00 1.00000E+00',
        ' -1         6 1.00000E+00 0.00000E+00 1.00000E+00',
        ' -1         7 1.00000E+00 1.00000E+00 1.00000E+00',
        ' -1         8 0.00000E+00 1.00000E+00 1.00000E+00',
        ' -3',
        '    3C                  1                                     1',
        ' -1         1    1    0    0',
        ' -2         1         2         3         4         5         6         7         8',
        ' -3',
        '  100CL  101 1.00000E+00          8                     0    1           1',
        ' -4  STRESS      6    1',
        ' -5  SXX         1    4    1    1',
        ' -5  SYY         1    4    2    2',
        ' -5  SZZ         1    4    3    3',
        ' -5  SXY         1    4    1    2',
        ' -5  SYZ         1    4    2    3',
        ' -5  SZX         1    4    3    1',
        ' -1         1 1.00000E+02 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00 0.00000E+00',
        ' -3',
        ' 9999',
      ].join('\n'),
      'utf8'
    );

    // 3) Gmsh .msh (v4.1 ASCII)
    const mshPath = path.join(fDir, 'live_tet.msh');
    fs.writeFileSync(
      mshPath,
      [
        '$MeshFormat',
        '4.1 0 8',
        '$EndMeshFormat',
        '$Nodes',
        '1 4 1 4',
        '3 1 0 4',
        '1',
        '2',
        '3',
        '4',
        '0 0 0',
        '1 0 0',
        '0 1 0',
        '0 0 1',
        '$EndNodes',
        '$Elements',
        '1 1 1 1',
        '3 1 4 1',
        '1 1 2 3 4',
        '$EndElements',
      ].join('\n'),
      'utf8'
    );

    // 4) XDMF .xdmf (inline XML)
    const xdmfPath = path.join(fDir, 'live_tet.xdmf');
    fs.writeFileSync(
      xdmfPath,
      [
        '<?xml version="1.0"?>',
        '<Xdmf Version="3.0"><Domain><Grid Name="Tet" GridType="Uniform">',
        '  <Topology TopologyType="Tetrahedron" NumberOfElements="1">',
        '    <DataItem Dimensions="1 4" NumberType="Int" Format="XML">0 1 2 3</DataItem>',
        '  </Topology>',
        '  <Geometry GeometryType="XYZ">',
        '    <DataItem Dimensions="4 3" NumberType="Float" Format="XML">0 0 0 1 0 0 0 1 0 0 0 1</DataItem>',
        '  </Geometry>',
        '  <Attribute Name="Temp" AttributeType="Scalar" Center="Node">',
        '    <DataItem Dimensions="4" NumberType="Float" Format="XML">300 350 400 450</DataItem>',
        '  </Attribute>',
        '</Grid></Domain></Xdmf>',
      ].join('\n'),
      'utf8'
    );

    // 5) .odb default click + binary .fil skip -> .inp + .dat (*NODE PRINT / *EL PRINT) pairing fallthrough!
    const odbPath = path.join(fDir, 'live_plate.odb');
    fs.writeFileSync(odbPath, Buffer.from('proprietary_odb_bytes'));
    fs.writeFileSync(path.join(fDir, 'live_plate.fil'), Buffer.from([0, 0, 0, 8, 42, 66, 73, 78, 0]));
    fs.writeFileSync(
      path.join(fDir, 'live_plate.inp'),
      '*NODE\n1, 0, 0, 0\n2, 1, 0, 0\n3, 1, 1, 0\n4, 0, 1, 0\n*ELEMENT, TYPE=S4\n1, 1, 2, 3, 4\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(fDir, 'live_plate.dat'),
      [
        '  THE FOLLOWING TABLE IS PRINTED AT THE INTEGRATION POINTS FOR ELEMENT TYPE S4',
        ' ELEMENT  PT FOOT-    S11         S22         S33         S12',
        '       1   1      1.2000E+02  0.0000E+00  0.0000E+00  0.0000E+00',
        ' MAXIMUM          1.2000E+02',
      ].join('\n'),
      'utf8'
    );

    const openAndCheck = async (filePath, expectedTitle, expectedStatsSub, expectedField = null) => {
      const pIds = await listIframeIds();
      const cdp = await openNewWebviewTarget(pIds, () =>
        vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath))
      );
      await waitForViewerReady(cdp, expectedTitle, 20000);
      const stats = await cdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      assert.ok(stats.includes(expectedStatsSub), `Expected '${expectedStatsSub}' for ${path.basename(filePath)}, got: ${stats}`);
      if (expectedField) {
        const fields = await cdp.evalJs(`Array.from(document.getElementById('sel-field')?.options || []).map(o => o.value)`);
        assert.ok(fields.includes(expectedField), `Expected field '${expectedField}' for ${path.basename(filePath)}, got: ${JSON.stringify(fields)}`);
      }
      const extLabel = path.extname(filePath).replace('.', '') || path.basename(filePath);
      if (!smeshVerifiedFormats.includes(extLabel)) {
        smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(cdp, extLabel));
      }
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      cdp.ws.close();
      return stats;
    };

    const filStats = await openAndCheck(filPath, 'live_tet.fil', '4 surf · 1 vol', 'S_VonMises');
    console.log('[kaizen-stage] 8b1. .fil ok:', filStats);
    const frdStats = await openAndCheck(frdPath, 'live_cube.frd', '6 surf · 1 vol', 'STRESS_VonMises');
    console.log('[kaizen-stage] 8b2. .frd ok:', frdStats);
    const mshStats = await openAndCheck(mshPath, 'live_tet.msh', '4 surf · 1 vol');
    console.log('[kaizen-stage] 8b3. .msh ok:', mshStats);
    const xdmfStats = await openAndCheck(xdmfPath, 'live_tet.xdmf', '4 surf · 1 vol', 'Temp');
    console.log('[kaizen-stage] 8b4. .xdmf ok:', xdmfStats);
    const vtpStats = await openAndCheck(path.join(WS_DIR, 'pressure_vessel.vtp'), 'pressure_vessel.vtp', '512 surf');
    console.log('[kaizen-stage] 8b5. .vtp ok:', vtpStats);
    const vtkStats = await openAndCheck(path.join(WS_DIR, 'modal_plate.vtk'), 'modal_plate.vtk', '96 surf');
    console.log('[kaizen-stage] 8b6. .vtk ok:', vtkStats);
    // Open .odb directly via default vscode.open: must skip binary live_plate.fil and load live_plate.inp + live_plate.dat (S_VonMises)!
    const odbFallbackStats = await openAndCheck(odbPath, 'live_plate', '1 surf · 0 vol', 'S_VonMises');
    console.log('[kaizen-stage] 8b7. .odb default+fallback ok:', odbFallbackStats);

    // 6) Live command: femWorkbench.exportOdbToVtuScript
    await vscode.commands.executeCommand('femWorkbench.exportOdbToVtuScript', vscode.Uri.file(odbPath));
    const genScriptPath = path.join(fDir, 'odb_to_vtu.py');
    assert.equal(fs.existsSync(genScriptPath), true, 'Expected exportOdbToVtuScript to create odb_to_vtu.py');
    const genScriptText = fs.readFileSync(genScriptPath, 'utf8');
    assert.ok(genScriptText.includes('from odbAccess import openOdb') && genScriptText.includes('_xml_attr'));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    // 6b) Live command: femWorkbench.compareMultiCaseCsv (multi-case parametric summary CSV: VTU + VTP + real Z-set cube.ut)
    const zUtMultiPath = path.resolve(__dirname, '..', 'fixtures', 'zset', 'cube.ut');
    const multiUris = [
      vscode.Uri.file(path.join(WS_DIR, 'cantilever_beam.vtu')),
      vscode.Uri.file(path.join(WS_DIR, 'pressure_vessel.vtp')),
    ];
    if (fs.existsSync(zUtMultiPath)) {
      multiUris.push(vscode.Uri.file(zUtMultiPath));
    }
    const multiCmdPromise = vscode.commands.executeCommand(
      'femWorkbench.compareMultiCaseCsv',
      vscode.Uri.file(path.join(WS_DIR, 'cantilever_beam.vtu')),
      multiUris
    );
    await acceptSimpleDialog(wbCdp);
    await multiCmdPromise;
    const multiCsvPath = path.join(WS_DIR, 'fem_multi_case_summary.csv');
    assert.equal(fs.existsSync(multiCsvPath), true, 'Expected compareMultiCaseCsv to write fem_multi_case_summary.csv');
    const multiCsvText = fs.readFileSync(multiCsvPath, 'utf8');
    assert.ok(
      multiCsvText.includes('CaseFile,Format,Points,SurfaceCells,VolumeCells,Timesteps,MaxDispMag,MaxVonMises,MaxPrincipal_S1,MinPrincipal_S3,MaxTriaxiality,FieldsCount,Status') &&
        /cantilever_beam\.vtu,vtu,425,288,256,1,[^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\d+,OK/.test(multiCsvText) &&
        /pressure_vessel\.vtp,vtp,544,512,0,1,.*,OK/.test(multiCsvText) &&
        (!fs.existsSync(zUtMultiPath) || /cube\.ut,ut,343,216,216,4,[^,]+,[^,]+,[^,]*,[^,]*,[^,]*,\d+,OK/.test(multiCsvText)),
      `Unexpected Multi-Case Summary CSV: ${multiCsvText.slice(0, 600)}`
    );
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    // 6c) v0.3.0 Live CodeLens + Smart FEM Script Auto-Detection (Salome / Code_Aster / Gmsh / Abaqus) & Auto-Visualize Beside
    const salomePy = path.join(fDir, 'demo_salome_mesh.py');
    fs.writeFileSync(salomePy, 'import salome\nfrom salome.smesh import smeshBuilder\nprint("salome mesh")\n', 'utf8');
    const salomeDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(salomePy));
    await vscode.window.showTextDocument(salomeDoc);
    const salomeLenses = await vscode.commands.executeCommand(
      'vscode.executeCodeLensProvider',
      vscode.Uri.file(salomePy)
    );
    assert.ok(
      Array.isArray(salomeLenses) &&
        salomeLenses.some((l) => (l.command?.title || '').includes('Run Salome Mesh & Visualize')),
      `Expected Salome CodeLens on demo_salome_mesh.py, got: ${JSON.stringify(salomeLenses)}`
    );
    await captureDemoShot(wbCdp, '04_salome_script_codelens.png');
    recordStep('Salome Python Script Auto-Detection & CodeLens', 'Run Salome Mesh & Visualize verified');
    // Test live femWorkbench.runFemScript on Gmsh script -> opens Gmsh 3D Studio beside editor!
    if (hasGmsh) {
      const pIdsSmart = await listIframeIds();
      const smartCdp = await openNewWebviewTarget(pIdsSmart, () =>
        vscode.commands.executeCommand('femWorkbench.runFemScript', vscode.Uri.file(path.join(WS_DIR, 'gmsh_pipe_flange.py')))
      );
      await waitForViewerReady(smartCdp, 'gmsh_pipe_flange.py', 20000);
      smartCdp.ws.close();
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    // 6d) Real vscode.Task -> snapshotFemOutputDir diff -> Auto-Open newly generated .vtu beside editor via real CDP button click
    const taskDir = path.join(fDir, 'smart_task_run');
    fs.mkdirSync(taskDir, { recursive: true });
    const ansysTaskPy = path.join(taskDir, 'run_ansys_vtu_demo.py');
    const vtuOutPath = path.join(taskDir, 'smart_task_result.vtu');
    if (fs.existsSync(vtuOutPath)) fs.unlinkSync(vtuOutPath);
    fs.writeFileSync(
      ansysTaskPy,
      [
        'try:',
        '    from ansys.dpf import core as dpf',
        'except ImportError:',
        '    dpf = None',
        'vtu = """<?xml version="1.0"?>',
        '<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">',
        '  <UnstructuredGrid>',
        '    <Piece NumberOfPoints="4" NumberOfCells="1">',
        '      <PointData Scalars="VonMises">',
        '        <DataArray type="Float32" Name="VonMises" format="ascii">10 20 30 40</DataArray>',
        '      </PointData>',
        '      <Points>',
        '        <DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0 0 0 1</DataArray>',
        '      </Points>',
        '      <Cells>',
        '        <DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3</DataArray>',
        '        <DataArray type="Int32" Name="offsets" format="ascii">4</DataArray>',
        '        <DataArray type="UInt8" Name="types" format="ascii">10</DataArray>',
        '      </Cells>',
        '    </Piece>',
        '  </UnstructuredGrid>',
        '</VTKFile>"""',
        'with open("smart_task_result.vtu", "w", encoding="utf-8") as f:',
        '    f.write(vtu)',
        'print("SMART_TASK_WROTE_VTU")',
        '',
      ].join('\n'),
      'utf8'
    );
    const taskPyDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(ansysTaskPy));
    await vscode.window.showTextDocument(taskPyDoc, { preview: false });
    const taskLenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', taskPyDoc.uri);
    assert.ok(
      Array.isArray(taskLenses) && taskLenses.some((l) => /Run ANSYS Script & Visualize/i.test(l.command?.title || '')),
      `Expected ANSYS CodeLens on run_ansys_vtu_demo.py, got: ${JSON.stringify(taskLenses)}`
    );
    let taskBtnRect = null;
    const taskBtnVis = await waitUntil(async () => {
      taskBtnRect = await wbCdp.evalJs(`(() => {
        const btns = Array.from(document.querySelectorAll('.editor-actions .action-label, .title.tabs .editor-actions a'));
        const hit = btns.find((b) => /Run FEM Script/i.test(b.getAttribute('aria-label') || b.getAttribute('title') || ''));
        if (!hit) return null;
        const r = hit.getBoundingClientRect();
        return r.width > 4 && r.height > 4 ? { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 } : null;
      })()`);
      return Boolean(taskBtnRect);
    }, 8000);
    assert.equal(taskBtnVis, true, 'Expected Run FEM Script Editor Title Bar button on run_ansys_vtu_demo.py');
    const preTaskIframes = await listIframeIds();
    const cfgTaskAuto = vscode.workspace.getConfiguration('femWorkbench');
    const prevAutoOpen = cfgTaskAuto.get('autoOpenResults', true);
    await cfgTaskAuto.update('autoOpenResults', true, vscode.ConfigurationTarget.Global);
    let taskViewerTarget = null;
    try {
      await wbCdp.call('Page.bringToFront').catch(() => {});
      await cdpClickPoint(wbCdp, taskBtnRect.x, taskBtnRect.y);
      taskViewerTarget = await waitForTargets(
        (list) => list.find((t) => t.type === 'iframe' && t.url.includes('vscode-webview') && !preTaskIframes.has(t.id)),
        25000
      );
    } catch (err) {
      const diagNotifs = await wbCdp.evalJs(`Array.from(document.querySelectorAll('.notifications-list-container .notification-list-item-message')).map(el => el.textContent?.trim())`);
      const vtuExists = fs.existsSync(vtuOutPath);
      const dirFiles = fs.readdirSync(taskDir);
      const cfgAutoOpen = vscode.workspace.getConfiguration('femWorkbench').get('autoOpenResults');
      const cfgOpMode = vscode.workspace.getConfiguration('femWorkbench').get('operatingMode');
      throw new Error(`Stage 6d timeout: vtuExists=${vtuExists} dirFiles=${JSON.stringify(dirFiles)} autoOpen=${cfgAutoOpen} opMode=${cfgOpMode} notifs=${JSON.stringify(diagNotifs)} orig=${err}`);
    } finally {
      await cfgTaskAuto.update('autoOpenResults', prevAutoOpen, vscode.ConfigurationTarget.Global);
    }
    const taskViewerCdp = await createCdpClient(taskViewerTarget.webSocketDebuggerUrl, 'active-frame');
    await waitForViewerReady(taskViewerCdp, 'smart_task_result.vtu', 20000);
    const taskViewerStats = await taskViewerCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
    assert.ok(taskViewerStats.includes('4 pts') && taskViewerStats.includes('1 vol'), `Expected auto-opened smart_task_result.vtu (4 pts, 1 vol), got: ${taskViewerStats}`);
    taskViewerCdp.ws.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    console.log(`[kaizen-stage] 6d. smartTaskAutoVisualize done (${taskViewerStats})`);

    // 6e) v0.4.0 Live Electron VS Code E2E for Z-set (.geof, .ut multi-timestep + SIG_VonMises + σ1, Z-set .inp CodeLens & Title Button, Muscat .py)
    const zFixtureDir = path.resolve(__dirname, '..', 'fixtures', 'zset');
    if (fs.existsSync(path.join(zFixtureDir, 'cube.ut'))) {
      const pZ1 = await listIframeIds();
      const zGeofCdp = await openNewWebviewTarget(pZ1, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(zFixtureDir, 'multielements3D.geof')), 'femWorkbench.viewer')
      );
      await waitForViewerReady(zGeofCdp, 'multielements3D.geof', 20000);
      smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(zGeofCdp, 'zset_geof'));
      const zGeofStats = await zGeofCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      assert.ok(zGeofStats.includes('131 pts') && !zGeofStats.includes('0 vol'), `Expected real Z-set multielements3D.geof (131 pts, >0 vol), got: ${zGeofStats}`);
      await captureDemoShot(wbCdp, '05_zset_geof_mesh.png');
      zGeofCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      const pZ2 = await listIframeIds();
      const zUtCdp = await openNewWebviewTarget(pZ2, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(zFixtureDir, 'cube.ut')), 'femWorkbench.viewer')
      );
      await waitForViewerReady(zUtCdp, 'cube.ut', 20000);
      smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(zUtCdp, 'zset_ut'));
      const zUtRes = await zUtCdp.evalJs(`(async () => {
        const tsInput = document.getElementById('rng-step');
        const tsMax = Number(tsInput?.max || '0');
        if (tsInput && tsMax >= 3) {
          tsInput.value = '3';
          tsInput.dispatchEvent(new Event('input'));
          await new Promise((r) => setTimeout(r, 200));
        }
        const timeLbl = document.getElementById('lbl-time')?.textContent || '';
        const fieldOpts = Array.from(document.getElementById('sel-field')?.options || []).map((o) => o.value);
        const selField = document.getElementById('sel-field');
        if (selField && fieldOpts.includes('SIG')) {
          selField.value = 'SIG';
          selField.dispatchEvent(new Event('change'));
          await new Promise((r) => setTimeout(r, 120));
        }
        const selComp = document.getElementById('sel-comp');
        const compVals = Array.from(selComp?.options || []).map((o) => o.value);
        if (selComp && compVals.includes('__principal_1__')) {
          selComp.value = '__principal_1__';
          selComp.dispatchEvent(new Event('change'));
          await new Promise((r) => setTimeout(r, 120));
        }
        return {
          tsMax,
          timeLbl,
          hasU: fieldOpts.includes('U'),
          hasSig: fieldOpts.includes('SIG'),
          hasVm: fieldOpts.includes('SIG_VonMises'),
          hasPrincipal1: compVals.includes('__principal_1__'),
          cbTitle: document.getElementById('cb-title')?.textContent || '',
        };
      })()`);
      assert.equal(zUtRes.tsMax, 3, `Expected 4 timesteps (max=3) on real Z-set cube.ut, got: ${JSON.stringify(zUtRes)}`);
      assert.ok(zUtRes.timeLbl.includes('(4/4)'), `Expected timebar label (4/4) on cube.ut, got: ${zUtRes.timeLbl}`);
      assert.ok(zUtRes.hasU && zUtRes.hasSig && zUtRes.hasVm && zUtRes.hasPrincipal1, `Expected U, SIG, SIG_VonMises, and σ1 on real Z-set cube.ut, got: ${JSON.stringify(zUtRes)}`);
      await captureDemoShot(wbCdp, '06_zset_ut_results.png');
      zUtCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      // Z-set .inp CodeLens + Editor Title Bar button
      const zInpPath = path.join(fDir, 'zset_live_demo.inp');
      fs.writeFileSync(zInpPath, '****calcul\n***mesh\n**file cube.geof\n****return\n', 'utf8');
      const zInpDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(zInpPath));
      await vscode.window.showTextDocument(zInpDoc, { preview: false });
      const zInpLenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', zInpDoc.uri);
      assert.ok(
        Array.isArray(zInpLenses) && zInpLenses.some((l) => l.command?.command === 'femWorkbench.runZset'),
        `Expected Z-set CodeLens on zset_live_demo.inp, got: ${JSON.stringify(zInpLenses)}`
      );
      const zInpBtnVis = await waitUntil(
        () =>
          wbCdp.evalJs(`(() => {
            const btns = Array.from(document.querySelectorAll('.editor-actions .action-label, .title.tabs .editor-actions a'));
            return btns.some((b) => /Run Z-set/i.test(b.getAttribute('aria-label') || b.getAttribute('title') || ''));
          })()`),
        8000
      );
      assert.equal(zInpBtnVis, true, 'Expected Run Z-set button in Editor Title Bar for Z-set .inp deck');
      await captureDemoShot(wbCdp, '07_zset_inp_codelens.png');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      recordStep('Z-set (.geof + .ut 4-step SIG σ1 + .inp CodeLens)', `${zGeofStats}, cbTitle=${zUtRes.cbTitle}`);
    }

    // 6f) v0.5.0 Live Electron VS Code E2E for SolverRuntimeAdapter Custom Command Template (FEniCSx customCommand -> writes .vtu)
    if (PY_EXE) {
      const customDir = path.join(fDir, 'custom_runtime_fx');
      fs.mkdirSync(customDir, { recursive: true });
      const customScriptPath = path.join(customDir, 'custom_tpl_fx.py');
      const customOutPath = path.join(customDir, 'custom_tpl_out.vtu');
      if (fs.existsSync(customOutPath)) fs.unlinkSync(customOutPath);
      fs.writeFileSync(
        customScriptPath,
        [
          'try:',
          '    import dolfinx',
          'except ImportError:',
          '    dolfinx = None',
          'with open("custom_tpl_out.vtu", "w", encoding="utf-8") as f:',
          '    f.write("OK_CUSTOM_TPL")',
          '',
        ].join('\n'),
        'utf8'
      );
      const cfgCustom = vscode.workspace.getConfiguration('femWorkbench');
      const prevCustomCmd = cfgCustom.inspect('fenicsx.customCommand')?.globalValue;
      try {
        await cfgCustom.update('fenicsx.customCommand', `"${PY_EXE}" "{file}"`, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand('femWorkbench.runFenicsx', vscode.Uri.file(customScriptPath));
        const customRanOk = await waitUntil(() => fs.existsSync(customOutPath), 15000);
        assert.equal(customRanOk, true, 'v0.5.0: Expected femWorkbench.fenicsx.customCommand template to execute and create custom_tpl_out.vtu');
        await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
      } finally {
        await cfgCustom.update('fenicsx.customCommand', prevCustomCmd, vscode.ConfigurationTarget.Global);
      }

      // Also verify v0.8.0 femWorkbench.ansys.runner custom template on an ansys_py script
      const ansysScriptPath = path.join(customDir, 'custom_ansys_demo.py');
      const ansysOutPath = path.join(customDir, 'ansys_tpl_out.vtu');
      if (fs.existsSync(ansysOutPath)) fs.unlinkSync(ansysOutPath);
      fs.writeFileSync(
        ansysScriptPath,
        [
          'try:',
          '    from ansys.mapdl.core import launch_mapdl',
          'except ImportError:',
          '    launch_mapdl = None',
          'with open("ansys_tpl_out.vtu", "w", encoding="utf-8") as f:',
          '    f.write("OK_ANSYS_RUNNER")',
          '',
        ].join('\n'),
        'utf8'
      );
      const prevAnsysRunner = cfgCustom.inspect('ansys.runner')?.globalValue;
      try {
        await cfgCustom.update('ansys.runner', `"${PY_EXE}" "{file}"`, vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand('femWorkbench.runFemScript', vscode.Uri.file(ansysScriptPath));
        const ansysRanOk = await waitUntil(() => fs.existsSync(ansysOutPath), 15000);
        assert.equal(ansysRanOk, true, 'v0.8.0: Expected femWorkbench.ansys.runner custom template to execute and create ansys_tpl_out.vtu');
        await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
      } finally {
        await cfgCustom.update('ansys.runner', prevAnsysRunner, vscode.ConfigurationTarget.Global);
      }
      console.log('[kaizen-stage] 6f. customRuntimeTemplate (fenicsx + ansys.runner) done');
    }

    // 6g) v0.8.0 Live Electron VS Code E2E: Universal Solver Configurator (6 solvers + local Docker version/tag list + .sif)
    {
      const cfgSolversPromise = vscode.commands.executeCommand('femWorkbench.configureSolverRunner');
      await waitForQuickInput(wbCdp, 'Code_Aster');
      const solverListText = await wbCdp.evalJs(`document.querySelector('.quick-input-widget')?.textContent || ''`);
      for (const expectedSolver of ['Code_Aster', 'Salome', 'FEniCSx', 'Z-set', 'Abaqus', 'ANSYS']) {
        assert.ok(
          solverListText.includes(expectedSolver),
          `v0.8.0: Expected '${expectedSolver}' in Configure Solver Runner QuickPick, got: ${solverListText.slice(0, 300)}`
        );
      }
      assert.ok(!solverListText.includes('Salome-Meca'), 'v0.15.0: Salome-Meca must be removed from solver QuickPick');
      await driveQuickPick(wbCdp, 'Code_Aster');
      await waitForQuickInput(wbCdp, 'Docker / Podman');
      const caOptsText = await wbCdp.evalJs(`document.querySelector('.quick-input-widget')?.textContent || ''`);
      assert.ok(!caOptsText.includes('Singularity'), 'v0.15.0: Singularity (.sif) must be removed from Code_Aster QuickPick');
      assert.ok(caOptsText.includes('Docker / Podman Image & Version'), 'Expected Docker / Podman Image & Version option');
      await driveQuickPick(wbCdp, 'Docker / Podman Image & Version');
      await waitForQuickInput(wbCdp, HAS_DOCKER_ASTER ? 'aster' : 'Enter custom Docker');
      const dockerListText = await wbCdp.evalJs(`document.querySelector('.quick-input-widget')?.textContent || ''`);
      if (HAS_DOCKER_ASTER) {
        assert.ok(
          /aster/i.test(dockerListText),
          `v0.8.0: Expected local Docker Code_Aster image tags in version picker, got: ${dockerListText.slice(0, 300)}`
        );
      }
      await sendQuickInputKey(wbCdp, 'Escape', 'Escape', 27, '');
      await cfgSolversPromise;

      // v0.8.1: Verify Guided Open-Source Solver Installer QuickPick lists Gmsh, FEniCSx, Salome & Code_Aster
      const instPromise = vscode.commands.executeCommand('femWorkbench.installOpenSourceSolver');
      await waitForQuickInput(wbCdp, 'FEniCSx');
      const instText = await wbCdp.evalJs(`document.querySelector('.quick-input-widget')?.textContent || ''`);
      for (const expectedOpt of ['Gmsh', 'FEniCSx', 'Salome', 'Code_Aster']) {
        assert.ok(
          instText.includes(expectedOpt),
          `v0.8.1: Expected '${expectedOpt}' in Install Open-Source Solver QuickPick, got: ${instText.slice(0, 300)}`
        );
      }
      await sendQuickInputKey(wbCdp, 'Escape', 'Escape', 27, '');
      await instPromise;

      recordStep('v0.8.0/v0.8.1 Universal Solver Configurator + Guided Open-Source Installer', `hasDockerAster=${HAS_DOCKER_ASTER}`);
      console.log('[kaizen-stage] 6g. universalSolverConfigurator + openSourceInstaller done');
    }

    // 6h) Live Electron VS Code E2E: Untitled Python buffer CodeLens detection (no file on disk)
    {
      const untitledDoc = await vscode.workspace.openTextDocument({
        language: 'python',
        content: 'import gmsh as g\ng.initialize()\ng.finalize()\n',
      });
      await vscode.window.showTextDocument(untitledDoc, { preview: false });
      const hasUntitledLens = await waitUntil(async () => {
        const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', untitledDoc.uri);
        return (
          Array.isArray(lenses) &&
          lenses.some((l) => l.command?.command === 'femWorkbench.runFemScript' && /Gmsh/i.test(l.command?.title || ''))
        );
      }, 8000);
      assert.equal(hasUntitledLens, true, 'Expected Gmsh Smart Runner CodeLens on untitled Python buffer');
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      console.log('[kaizen-stage] 6h. untitledPythonCodeLens done');
    }

    // 7) Live setting toggle: femWorkbench.subdivideQuadraticElements (C3D10/TET10 curved tetrahedron: 4 surf -> 16 surf)
    const tet10Path = path.join(fDir, 'live_curved_tet10.inp');
    fs.writeFileSync(
      tet10Path,
      [
        '*NODE',
        '1, 0.0, 0.0, 0.0',
        '2, 1.0, 0.0, 0.0',
        '3, 0.0, 1.0, 0.0',
        '4, 0.0, 0.0, 1.0',
        '5, 0.5, -0.1, 0.0',
        '6, 0.55, 0.55, 0.0',
        '7, -0.1, 0.5, 0.0',
        '8, 0.0, 0.0, 0.5',
        '9, 0.55, 0.0, 0.55',
        '10, 0.0, 0.55, 0.55',
        '*ELEMENT, TYPE=C3D10',
        '1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10',
      ].join('\n'),
      'utf8'
    );
    const cfgSub = vscode.workspace.getConfiguration('femWorkbench');
    const prevSub = cfgSub.get('subdivideQuadraticElements', false);
    const prevBackendSub = cfgSub.get('backendMode', 'auto');
    let tet10LinearStats = '';
    let tet10SubTsStats = '';
    let tet10SubPyStats = '';
    try {
      await cfgSub.update('subdivideQuadraticElements', false, vscode.ConfigurationTarget.Global);
      await cfgSub.update('backendMode', 'typescript-only', vscode.ConfigurationTarget.Global);
      // Verify live 1-click #chk-subdivide-quad toggle inside Viewer auto-reloads 4 surf -> 16 surf -> 4 surf!
      const pIdsSub = await listIframeIds();
      const subCdp = await openNewWebviewTarget(pIdsSub, () =>
        vscode.commands.executeCommand('vscode.open', vscode.Uri.file(tet10Path))
      );
      await waitForViewerReady(subCdp, 'live_curved_tet10.inp', 20000);
      tet10LinearStats = await subCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      assert.ok(
        tet10LinearStats.includes('10 pts') && tet10LinearStats.includes('4 surf · 1 vol'),
        `Expected true 10 total nodes + 4 surf · 1 vol on TET10 before 1-click toggle, got: ${tet10LinearStats}`
      );
      await subCdp.evalJs(`document.getElementById('chk-subdivide-quad')?.click()`);
      assert.equal(
        await waitUntil(() => subCdp.evalJs(`(document.getElementById('lbl-stats')?.textContent || '').includes('16 surf · 1 vol')`), 10000),
        true,
        'Expected 1-click #chk-subdivide-quad to live-reload TET10 into 16 surf · 1 vol'
      );
      tet10SubTsStats = await subCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      subCdp.ws.close();

      if (hasNumpy) {
        await cfgSub.update('backendMode', 'python-preferred', vscode.ConfigurationTarget.Global);
        tet10SubPyStats = await openAndCheck(tet10Path, 'live_curved_tet10.inp', '16 surf · 1 vol');
      }
    } finally {
      await cfgSub.update('subdivideQuadraticElements', prevSub ? true : undefined, vscode.ConfigurationTarget.Global);
      await cfgSub.update('backendMode', prevBackendSub === 'auto' ? undefined : prevBackendSub, vscode.ConfigurationTarget.Global);
    }
    console.log('[kaizen-stage] 8b8. subdivideQuadraticElements ok:', { tet10LinearStats, tet10SubTsStats, tet10SubPyStats });

    // 7b) v0.12.0 Live Electron VS Code E2E: Original Sparse Solver Node/Element IDs (.inp: Nodes 101/205/309/412, Elem 5001)
    {
      const sparseInpPath = path.join(fDir, 'live_sparse_ids.inp');
      fs.writeFileSync(
        sparseInpPath,
        [
          '*NODE',
          '101, 0.0, 0.0, 0.0',
          '205, 2.0, 0.0, 0.0',
          '309, 2.0, 1.0, 0.0',
          '412, 0.0, 1.0, 0.0',
          '*ELEMENT, TYPE=S4',
          '5001, 101, 205, 309, 412',
        ].join('\n'),
        'utf8'
      );
      const pSparse = await listIframeIds();
      const sparseCdp = await openNewWebviewTarget(pSparse, () =>
        vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(sparseInpPath), 'femWorkbench.viewer')
      );
      await waitForViewerReady(sparseCdp, 'live_sparse_ids.inp', 20000);
      const sparseRes = await sparseCdp.evalJs(`(() => {
        document.getElementById('btn-probe')?.click();
        const inpN = document.getElementById('inp-goto-id');
        const goN = document.getElementById('btn-goto-id');
        if (inpN && goN) { inpN.value = '309'; goN.click(); }
        const nodeCard = document.getElementById('probe-card')?.textContent || '';

        document.getElementById('btn-elem-info')?.click();
        const inpE = document.getElementById('inp-goto-id');
        const goE = document.getElementById('btn-goto-id');
        if (inpE && goE) { inpE.value = '5001'; goE.click(); }
        const elemCard = document.getElementById('probe-card')?.textContent || '';

        const qualAcc = document.getElementById('acc-smesh-quality');
        if (qualAcc) { qualAcc.open = true; qualAcc.dispatchEvent(new Event('toggle')); }
        const worstTxt = document.querySelector('.smesh-worst-btn')?.textContent || '';
        return { nodeCard, elemCard, worstTxt };
      })()`);
      assert.ok(
        sparseRes.nodeCard.includes('Node #309') &&
          sparseRes.elemCard.includes('Element #5001') &&
          sparseRes.elemCard.includes('101, 205, 309, 412') &&
          sparseRes.worstTxt === '#5001',
        `Expected v0.12.0 sparse solver IDs (Node #309, Element #5001, Nodes 101..412, Worst #5001), got: ${JSON.stringify(sparseRes)}`
      );
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      sparseCdp.ws.close();
      console.log('[kaizen-stage] 8b9. v0.12.0 sparse solver IDs verified:', sparseRes.worstTxt);
    }

    summary.stages.v026AllFormatsLive = {
      filStats,
      frdStats,
      mshStats,
      xdmfStats,
      vtpStats,
      vtkStats,
      odbFallbackStats,
      exportOdbToVtuScriptOk: true,
      subdivideQuadraticLive: { tet10LinearStats, tet10SubTsStats, tet10SubPyStats },
    };
    console.log('[kaizen-stage] 8b. v0.2.6+v0.2.8 all-formats & feature live coverage done');
  }

  // 9. Remaining Untested VS Code Commands
  console.log('[kaizen-stage] 9. remaining commands starting');
  await vscode.commands.executeCommand('femWorkbench.createProjectManifest');
  assert.equal(fs.existsSync(path.join(WS_DIR, 'fem-workbench.json')), true, 'Expected createProjectManifest to create fem-workbench.json');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  console.log('[kaizen-stage] 9a. validate comm + extractCatalog + convertToVtu');
  await vscode.commands.executeCommand('femWorkbench.validateCodeAsterStudy', hoverCommUri);
  await vscode.commands.executeCommand('femWorkbench.extractCodeAsterCatalog');

  const convCmdPromise = vscode.commands.executeCommand('femWorkbench.convertToVtu', vscode.Uri.file(path.join(WS_DIR, 'abaqus_bracket.inp')));
  await acceptSimpleDialog(wbCdp);
  await convCmdPromise;
  assert.equal(fs.existsSync(path.join(WS_DIR, 'abaqus_bracket.converted.vtu')), true, 'Expected convertToVtu command to write abaqus_bracket.converted.vtu');

  console.log('[kaizen-stage] 9b. setOperatingMode + envHub + selectPy + openAdios');
  const modePromise1 = vscode.commands.executeCommand('femWorkbench.setOperatingMode');
  await driveQuickPick(wbCdp, 'Visualizer-Only Mode');
  await modePromise1;
  assert.equal(vscode.workspace.getConfiguration('femWorkbench').get('operatingMode'), 'visualizer-only');
  const modePromise2 = vscode.commands.executeCommand('femWorkbench.setOperatingMode');
  await driveQuickPick(wbCdp, 'Auto Mode');
  await modePromise2;
  assert.equal(vscode.workspace.getConfiguration('femWorkbench').get('operatingMode'), 'auto');
  console.log('[kaizen-stage] 9b1. operatingMode done -> envHub');

  const hubPromise = vscode.commands.executeCommand('femWorkbench.environmentHub');
  await waitForQuickInput(wbCdp, 'FEM Workbench Environment Hub');
  await sendQuickInputKey(wbCdp, 'Escape', 'Escape', 27, '');
  await hubPromise;
  console.log('[kaizen-stage] 9b2. envHub done -> selectPy');

  const selPyPromise = vscode.commands.executeCommand('femWorkbench.selectPythonEnvironment');
  await waitForQuickInput(wbCdp);
  await sendQuickInputKey(wbCdp, 'Escape', 'Escape', 27, '');
  await selPyPromise;
  console.log('[kaizen-stage] 9b3. selectPy done -> openAdios');

  const adiosPromise = vscode.commands.executeCommand('femWorkbench.openAdiosDirectory');
  await waitForQuickInput(wbCdp);
  await sendQuickInputKey(wbCdp, 'Escape', 'Escape', 27, '');
  await adiosPromise;

  console.log('[kaizen-stage] 9c. setupLocalPython + generateStudy');
  let setupPromptVerified = false;
  try {
    await vscode.commands.executeCommand('femWorkbench.setupLocalPython');
  } catch (err) {
    setupPromptVerified = /Create an isolated Python virtual environment/i.test(String(err));
  }
  assert.equal(setupPromptVerified, true, 'Expected setupLocalPython to trigger explicit confirmation prompt');

  const genPromise = vscode.commands.executeCommand('femWorkbench.generateStudy');
  await driveQuickPick(wbCdp, 'Code_Aster');
  await driveQuickPick(wbCdp, '3D Linear Elasticity');
  await driveQuickPick(wbCdp, 'Steel S355');
  await waitForQuickInput(wbCdp, 'Study base filename');
  await sendQuickInputKey(wbCdp);
  await genPromise;
  assert.equal(fs.existsSync(path.join(WS_DIR, 'code_aster_elasticity.export')), true, 'Expected generateStudy to create code_aster_elasticity.export');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  // Helper: wait for an auto-opened FEM 3D Viewer iframe displaying `expectedFile` (without manual vscode.openWith!)
  const waitForAutoOpenedViewer = async (prevIds, expectedFile, timeoutMs = 45000) => {
    const deadline = Date.now() + timeoutMs;
    const nonViewerIds = new Set();
    while (Date.now() < deadline) {
      const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const candidates = list.filter(
        (t) =>
          t.type === 'iframe' &&
          t.url.includes('dautuan88.fem-workbench') &&
          !prevIds.has(t.id) &&
          !nonViewerIds.has(t.id)
      );
      for (const cand of candidates) {
        let cdp;
        try {
          cdp = await createCdpClient(cand.webSocketDebuggerUrl, 'active-frame');
          const snap = await cdp.evalJs(
            `({ hasViewer: Boolean(document.getElementById('lbl-filename')), isConv: (document.body?.textContent || '').includes('Newton Convergence'), fn: document.getElementById('lbl-filename')?.textContent || '', stats: document.getElementById('lbl-stats')?.textContent || '', fields: Array.from(document.getElementById('sel-field')?.options || []).map((o) => o.value) })`
          );
          if (snap.isConv && !snap.hasViewer) {
            nonViewerIds.add(cand.id);
          } else if (snap.fn.includes(expectedFile) && snap.stats.includes('pts')) {
            return { cdp, snap };
          }
          cdp.ws.close();
        } catch {
          try { cdp?.ws.close(); } catch { /* ignore */ }
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    throw new Error(`Timed out waiting for auto-opened FEM 3D Viewer with '${expectedFile}'`);
  };

  // 10. Live Code_Aster Docker + Convergence Monitor + Auto-Open .rmed & FEniCSx Subdir Auto-Open + Serial/MPI/Docker
  const cfgStage10 = vscode.workspace.getConfiguration('femWorkbench');
  const prevAutoOpen10 = cfgStage10.inspect('autoOpenResults')?.globalValue;
  await cfgStage10.update('autoOpenResults', true, vscode.ConfigurationTarget.Global);
  try {
  if (HAS_DOCKER_ASTER) {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const rmedOut = path.join(WS_DIR, 'resultats.rmed');
    if (fs.existsSync(rmedOut)) fs.unlinkSync(rmedOut);
    const prevAsterIds = await listIframeIds();
    const expDoc = await vscode.workspace.openTextDocument(exportUri);
    await vscode.window.showTextDocument(expDoc, { viewColumn: vscode.ViewColumn.One, preview: false });
    await vscode.commands.executeCommand('femWorkbench.runCodeAster', exportUri);
    await new Promise((r) => setTimeout(r, 1400));
    await captureDemoShot(wbCdp, '10_aster_running_terminal.png');
    const asterOk = await waitUntil(() => {
      const m = path.join(WS_DIR, 'code_aster_demo.mess');
      return fs.existsSync(m) && fs.readFileSync(m, 'utf8').includes('DIAGNOSTIC JOB : OK');
    }, 30000);
    assert.equal(asterOk, true, 'Expected live Docker Code_Aster run to pass');
    // v0.13.0: Verify Code_Aster run AUTOMATICALLY opened resultats.rmed in 3D Viewer with FEA result fields!
    const { cdp: asterRmedCdp, snap: asterRmedSnap } = await waitForAutoOpenedViewer(prevAsterIds, 'resultats.rmed', 25000);
    assert.ok(
      asterRmedSnap.fields.some((f) => /DEPL|SIEQ|SIGM/i.test(f)),
      `Expected auto-opened Code_Aster resultats.rmed to expose DEPL/SIEQ/SIGM fields, got: ${JSON.stringify(asterRmedSnap)}`
    );
    await asterRmedCdp.evalJs(`(() => {
      const sel = document.getElementById('sel-field');
      if (sel) {
        const sieq = Array.from(sel.options).find((o) => /SIEQ_NOEU|DEPL/i.test(o.value));
        if (sieq) { sel.value = sieq.value; sel.dispatchEvent(new Event('change')); }
      }
      const def = document.getElementById('chk-deform');
      if (def && !def.checked) def.click();
    })()`);
    await new Promise((r) => setTimeout(r, 450));
    await captureDemoShot(wbCdp, '11_aster_auto_opened_rmed.png');
    asterRmedCdp.ws.close();
    await vscode.commands.executeCommand('femWorkbench.openMessConvergence', vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.mess')));
    const messWebviewOk = await waitUntil(async () => {
      const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      return list.some((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench'));
    }, 8000);
    assert.equal(messWebviewOk, true, 'Expected openMessConvergence to display Convergence Monitor webview');
    await captureDemoShot(wbCdp, '12_aster_convergence_monitor.png');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    summary.stages.liveCodeAster = { ok: asterOk, autoOpenedRmed: asterRmedSnap.fn, stats: asterRmedSnap.stats, fields: asterRmedSnap.fields };
    recordStep('Live Code_Aster Docker -> Auto-Open resultats.rmed in 3D Viewer', `${asterRmedSnap.stats} (${asterRmedSnap.fields.join(', ')})`);
    console.log('[kaizen-stage] 10a. liveCodeAster + auto-open .rmed + convergence done');
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but Docker local/code-aster:latest not found.');
  }

  if (DOLFINX_PY) {
    const cfg = vscode.workspace.getConfiguration('femWorkbench');
    const fxScript = vscode.Uri.file(path.join(WS_DIR, 'fenicsx_demo.py'));
    // v0.13.0: Run FEniCSx script that writes into nested depth-2 subdir (post_results/sub_run/fenicsx_sub.pvd) and verify AUTOMATIC 3D Viewer open!
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const fxSubDir = path.join(WS_DIR, 'fx_auto_open_test');
    fs.mkdirSync(fxSubDir, { recursive: true });
    const fxSubScriptPath = path.join(fxSubDir, 'fenicsx_sub_auto.py');
    const fxSubOutDir = path.join(fxSubDir, 'post_results', 'sub_run');
    fs.rmSync(path.join(fxSubDir, 'post_results'), { recursive: true, force: true });
    fs.writeFileSync(
      fxSubScriptPath,
      [
        'import os',
        'from mpi4py import MPI',
        'import dolfinx',
        'from dolfinx import mesh, fem, io',
        'import ufl',
        'domain = mesh.create_unit_cube(MPI.COMM_WORLD, 2, 2, 2)',
        'V = fem.functionspace(domain, ("Lagrange", 1))',
        'u = fem.Function(V, name="Temperature")',
        'u.interpolate(lambda x: x[0] + 2.0 * x[1] + 3.0 * x[2])',
        'out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "post_results", "sub_run")',
        'os.makedirs(out_dir, exist_ok=True)',
        'with io.VTKFile(MPI.COMM_WORLD, os.path.join(out_dir, "fenicsx_sub.pvd"), "w") as vtk:',
        '    vtk.write_mesh(domain, 0.0)',
        '    vtk.write_function([u], 0.0)',
        '',
      ].join('\n'),
      'utf8'
    );
    const prevFxAutoIds = await listIframeIds();
    const fxSubDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(fxSubScriptPath));
    await vscode.window.showTextDocument(fxSubDoc, { viewColumn: vscode.ViewColumn.One, preview: false });
    await vscode.commands.executeCommand('femWorkbench.runFenicsx', vscode.Uri.file(fxSubScriptPath));
    await new Promise((r) => setTimeout(r, 1200));
    await captureDemoShot(wbCdp, '13_fenicsx_script_running.png');
    const { cdp: fxAutoCdp, snap: fxAutoSnap } = await waitForAutoOpenedViewer(prevFxAutoIds, 'fenicsx_sub.pvd', 40000);
    assert.ok(
      fxAutoSnap.stats.includes('27 pts') && fxAutoSnap.fields.includes('Temperature'),
      `Expected FEniCSx depth-2 auto-opened fenicsx_sub.pvd with 27 pts & Temperature, got: ${JSON.stringify(fxAutoSnap)}`
    );
    await new Promise((r) => setTimeout(r, 400));
    await captureDemoShot(wbCdp, '14_fenicsx_auto_opened_pvd.png');
    await fxAutoCdp.evalJs(`(() => {
      document.getElementById('btn-num-nodes')?.click();
      document.getElementById('btn-num-elems')?.click();
      const qa = document.getElementById('acc-smesh-quality');
      if (qa) { qa.open = true; qa.dispatchEvent(new Event('toggle')); }
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    await captureDemoShot(wbCdp, '15_fenicsx_smesh_quality.png');
    fxAutoCdp.ws.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
    assert.equal(fs.existsSync(path.join(fxSubOutDir, 'fenicsx_sub.pvd')), true);

    // v0.8.0: Run FEniCSx serial WITHOUT manually overriding femWorkbench.pythonPath — proves Conda DOLFINx auto-discovery!
    await vscode.commands.executeCommand('femWorkbench.runFenicsx', fxScript);
    const serialOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'fenicsx_beam.pvd')), 30000);
    assert.equal(serialOk, true, 'Expected live FEniCSx serial task (auto-discovered Conda DOLFINx) to create fenicsx_beam.pvd');
    await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const f of fs.readdirSync(WS_DIR)) {
      if (f.startsWith('fenicsx_beam')) fs.unlinkSync(path.join(WS_DIR, f));
    }
    // Also verify explicit femWorkbench.fenicsx.pythonPath setting with MPI execution
    const prevFxPy = cfg.inspect('fenicsx.pythonPath')?.globalValue;
    let mpiOk = false;
    try {
      await cfg.update('fenicsx.pythonPath', DOLFINX_PY, vscode.ConfigurationTarget.Global);
      const mpiPromise = vscode.commands.executeCommand('femWorkbench.runFenicsxMpi', fxScript);
      await waitUntil(() => wbCdp.evalJs('Boolean(document.querySelector(".quick-input-widget") && getComputedStyle(document.querySelector(".quick-input-widget")).display !== "none" && (document.querySelector(".quick-input-widget").textContent || "").includes("MPI"))'), 8000);
      await wbCdp.call('Page.bringToFront').catch(() => {});
      await wbCdp.evalJs('document.querySelector(".quick-input-widget input")?.focus()');
      await wbCdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await wbCdp.call('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await wbCdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await mpiPromise;
      mpiOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'fenicsx_beam_p1_000001.vtu')), 30000);
      assert.equal(mpiOk, true, 'Expected live FEniCSx MPI task (via femWorkbench.fenicsx.pythonPath) to produce rank-1 .vtu');
      await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } finally {
      await cfg.update('fenicsx.pythonPath', prevFxPy, vscode.ConfigurationTarget.Global);
    }

    let dockerFxOk = false;
    if (HAS_DOCKER_FENICSX) {
      for (const f of fs.readdirSync(WS_DIR)) {
        if (f.startsWith('fenicsx_beam')) fs.unlinkSync(path.join(WS_DIR, f));
      }
      const prevFxRunner = cfg.inspect('fenicsx.runner')?.globalValue;
      try {
        await cfg.update('fenicsx.runner', 'docker', vscode.ConfigurationTarget.Global);
        await vscode.commands.executeCommand('femWorkbench.runFenicsx', fxScript);
        dockerFxOk = await waitUntil(() => fs.existsSync(path.join(WS_DIR, 'fenicsx_beam.pvd')), 35000);
        assert.equal(dockerFxOk, true, 'Expected live FEniCSx Docker (dolfinx/dolfinx:stable) to create fenicsx_beam.pvd');
        await waitUntil(async () => vscode.tasks.taskExecutions.length === 0, 5000);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      } finally {
        await cfg.update('fenicsx.runner', prevFxRunner, vscode.ConfigurationTarget.Global);
      }
    }
    summary.stages.liveFenicsx = { autoSubdirPvd: fxAutoSnap.fn, serialOk, mpiOk, dockerFxOk };
    recordStep('Live FEniCSx (Depth-2 Auto-Open .pvd + Conda Serial/MPI + Docker)', JSON.stringify(summary.stages.liveFenicsx));
    console.log('[kaizen-stage] 10b. liveFenicsx subdir auto-open + serial+mpi+docker done');
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but DOLFINx environment was not found.');
  }

  // 10c. Live Salome Docker Python Meshing -> Auto-Open .med in 3D Viewer
  if (HAS_DOCKER_SALOME) {
    const salomeDir = path.join(WS_DIR, 'salome_live_test');
    fs.mkdirSync(salomeDir, { recursive: true });
    const salomeScriptPath = path.join(salomeDir, 'salome_live_box.py');
    const salomeMedPath = path.join(salomeDir, 'salome_live_box.med');
    if (fs.existsSync(salomeMedPath)) fs.unlinkSync(salomeMedPath);
    fs.writeFileSync(
      salomeScriptPath,
      [
        'import os',
        'import salome',
        'salome.salome_init()',
        'from salome.geom import geomBuilder',
        'from salome.smesh import smeshBuilder',
        'geompy = geomBuilder.New()',
        'box = geompy.MakeBoxDXDYDZ(10.0, 20.0, 30.0)',
        'smesh = smeshBuilder.New()',
        'mesh = smesh.Mesh(box, "SalomeLiveBox")',
        'mesh.Segment().NumberOfSegments(2)',
        'mesh.Quadrangle()',
        'mesh.Hexahedron()',
        'mesh.Compute()',
        'mesh.ExportMED(os.path.abspath("salome_live_box.med"), 0, 41, 1)',
        '',
      ].join('\n'),
      'utf8'
    );
    const salDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(salomeScriptPath));
    await vscode.window.showTextDocument(salDoc, { preview: false });
    const salLenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', salDoc.uri);
    assert.ok(
      Array.isArray(salLenses) &&
        salLenses.some((l) => l.command?.command === 'femWorkbench.runFemScript' && /Salome/i.test(l.command?.title || '')),
      `Expected Salome CodeLens on salome_live_box.py, got: ${JSON.stringify(salLenses)}`
    );
    const pSal = await listIframeIds();
    await vscode.commands.executeCommand('femWorkbench.runFemScript', salDoc.uri);
    const salomeMedOk = await waitUntil(() => fs.existsSync(salomeMedPath) && fs.statSync(salomeMedPath).size > 1000, 45000);
    assert.equal(salomeMedOk, true, 'Expected live Salome Docker script to generate salome_live_box.med');
    const { cdp: salCdp, snap: salSnap } = await waitForAutoOpenedViewer(pSal, 'salome_live_box.med', 25000);
    smeshVerifiedFormats.push(await verifySmeshControlsOnViewer(salCdp, 'salome_med'));
    const salStats = salSnap.stats;
    assert.ok(
      salStats.includes('27 pts') && salStats.includes('8 vol'),
      `Expected 27 pts & 8 vol on auto-opened Salome salome_live_box.med, got: ${salStats}`
    );
    salCdp.ws.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    summary.stages.liveSalome = { salomeMedOk, autoOpenedMed: salSnap.fn, salStats };
    recordStep('Live Salome Docker Meshing -> Auto-Open .med in 3D Viewer', salStats);
    console.log('[kaizen-stage] 10c. liveSalome meshing + auto-open 3D viewer done');
  } else if (REQUIRE_LIVE_SOLVERS) {
    assert.fail('FEM_REQUIRE_LIVE_SOLVERS=1 set, but no Salome Docker image was found.');
  }

  // 10d. v0.17.0 Abaqus Job Studio (.export_abaqus) Form Editor + Live .sta/.msg Monitor + Simulated CLI Run
  {
    const abqDir = path.join(WS_DIR, 'abaqus_studio_test');
    fs.mkdirSync(abqDir, { recursive: true });
    const abqInp = path.join(abqDir, 'abaqus_bracket.inp');
    fs.copyFileSync(path.join(WS_DIR, 'abaqus_bracket.inp'), abqInp);
    const prevAbqPath = cfgStage10.inspect('abaqusPath')?.globalValue;
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const prevIds = await listIframeIds();
      await vscode.commands.executeCommand('femWorkbench.createAbaqusExport', vscode.Uri.file(abqInp));
      const abqExpPath = path.join(abqDir, 'abaqus_bracket.export_abaqus');
      assert.equal(await waitUntil(() => fs.existsSync(abqExpPath), 8000), true, 'Expected createAbaqusExport to create .export_abaqus');

      let formCdp = null;
      const tForm0 = Date.now();
      while (Date.now() - tForm0 < 12000 && !formCdp) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const ok = await tmp.evalJs(`Boolean(document.getElementById('inp-job') && document.getElementById('cli-preview'))`);
            if (ok) { formCdp = tmp; break; }
            tmp.ws.close();
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!formCdp) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(formCdp, 'Expected Abaqus Job Studio (.export_abaqus) Form Editor webview');

      const formCheck = await formCdp.evalJs(`(async () => {
        const cpus = document.getElementById('inp-cpus');
        const mem = document.getElementById('inp-memory');
        cpus.value = '8';
        cpus.dispatchEvent(new Event('change'));
        mem.value = '12 gb';
        mem.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 350));
        return {
          job: document.getElementById('inp-job')?.value,
          cli: document.getElementById('cli-preview')?.textContent || '',
          outputs: document.getElementById('default-outputs')?.textContent || '',
        };
      })()`);
      assert.equal(formCheck.job, 'abaqus_bracket');
      assert.ok(formCheck.cli.includes('cpus=8') && formCheck.cli.includes('"memory=12 gb"') && formCheck.cli.includes('ask_delete=OFF'), `Unexpected CLI preview: ${formCheck.cli}`);
      assert.ok(formCheck.outputs.includes('abaqus_bracket.odb') && formCheck.outputs.includes('abaqus_bracket.sta'));

      const isWin = process.platform === 'win32';
      const simAbqBin = path.join(abqDir, isWin ? 'sim_abaqus.cmd' : 'sim_abaqus.sh');
      if (isWin) {
        fs.writeFileSync(
          simAbqBin,
          [
            '@echo off',
            'setlocal enabledelayedexpansion',
            'set JOB=abaqus_bracket',
            'for %%A in (%*) do (',
            '  set ARG=%%~A',
            '  if "!ARG:~0,4!"=="job=" set JOB=!ARG:~4!',
            ')',
            '(',
            '  echo Abaqus/Standard 2024',
            '  echo    1     1   1     0     2     2  0.50       0.50       0.5000',
            '  echo    1     2   1     0     1     1  1.00       1.00       0.5000',
            '  echo  THE ANALYSIS HAS COMPLETED SUCCESSFULLY',
            ') > "%JOB%.sta"',
            'echo  ***WARNING: SIMULATED ABAQUS CHECK WARNING > "%JOB%.msg"',
            'echo SIM_ODB_PLACEHOLDER > "%JOB%.odb"',
            'exit /b 0',
          ].join('\r\n') + '\r\n'
        );
      } else {
        fs.writeFileSync(
          simAbqBin,
          [
            '#!/bin/sh',
            'JOB=abaqus_bracket',
            'for a in "$@"; do case "$a" in job=*) JOB="${a#job=}";; esac; done',
            'cat > "${JOB}.sta" <<EOF',
            'Abaqus/Standard 2024',
            '   1     1   1     0     2     2  0.50       0.50       0.5000',
            '   1     2   1     0     1     1  1.00       1.00       0.5000',
            ' THE ANALYSIS HAS COMPLETED SUCCESSFULLY',
            'EOF',
            'printf " ***WARNING: SIMULATED ABAQUS CHECK WARNING\\n" > "${JOB}.msg"',
            'printf "SIM_ODB_PLACEHOLDER" > "${JOB}.odb"',
            'exit 0',
          ].join('\n') + '\n',
          { mode: 0o755 }
        );
      }
      await cfgStage10.update('abaqusPath', simAbqBin, vscode.ConfigurationTarget.Global);
      const beforeRunIds = await listIframeIds();
      await formCdp.evalJs(`document.getElementById('btn-run')?.click(); true`);

      const staDone = await waitUntil(
        () => fs.existsSync(path.join(abqDir, 'abaqus_bracket.sta')) && fs.readFileSync(path.join(abqDir, 'abaqus_bracket.sta'), 'utf8').includes('COMPLETED SUCCESSFULLY'),
        15000
      );
      assert.equal(staDone, true, 'Expected simulated Abaqus CLI to produce completed .sta');

      let monSnap = null;
      const tMon0 = Date.now();
      while (Date.now() - tMon0 < 12000 && !monSnap) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !beforeRunIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const st = await tmp.evalJs(`({
              badge: document.getElementById('status-badge')?.textContent || '',
              step: document.getElementById('kpi-step')?.textContent || '',
              poly: Boolean(document.querySelector('#dt-svg polyline')),
              diags: document.querySelectorAll('#diag-list .diag').length,
            })`);
            tmp.ws.close();
            if (st.badge === 'Completed OK' && st.poly) { monSnap = st; break; }
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!monSnap) await new Promise((r) => setTimeout(r, 350));
      }
      assert.ok(monSnap, 'Expected Live Abaqus Job Monitor to display Completed OK + log10(DT) chart');
      assert.equal(monSnap.step, '1 / 2');
      assert.ok(monSnap.diags >= 1, 'Expected .msg warning in Abaqus Job Monitor');

      const msgUri = vscode.Uri.file(path.join(abqDir, 'abaqus_bracket.msg'));
      const hasMsgDiag = await waitUntil(() => vscode.languages.getDiagnostics(msgUri).length >= 1, 8000);
      const msgDiags = vscode.languages.getDiagnostics(msgUri);
      assert.equal(hasMsgDiag, true, 'Expected Abaqus .msg warning published to VS Code Problems');

      formCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      summary.stages.abaqusJobStudio = { formCli: formCheck.cli, monSnap, problemsCount: msgDiags.length };
      recordStep('v0.17.0 Abaqus Job Studio (.export_abaqus) + Live .sta/.msg Monitor', `${monSnap.badge} (${monSnap.step}), diags=${msgDiags.length}`);
    } finally {
      await cfgStage10.update('abaqusPath', prevAbqPath, vscode.ConfigurationTarget.Global);
    }
  }

  // 10e. v0.19.0 Z-set Job Studio (.export_zset) Form Editor + Live .msg Monitor + Simulated Zrun
  {
    const zDir = path.join(WS_DIR, 'zset_studio_test');
    fs.mkdirSync(zDir, { recursive: true });
    const zInp = path.join(zDir, 'zset_cube.inp');
    fs.writeFileSync(zInp, '****calcul\n ***mesh\n  **file zset_cube.geof\n****return\n', 'utf8');
    const prevZrun = cfgStage10.inspect('zset.runner')?.globalValue;
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const prevIds = await listIframeIds();
      await vscode.commands.executeCommand('femWorkbench.createZsetExport', vscode.Uri.file(zInp));
      const zExpPath = path.join(zDir, 'zset_cube.export_zset');
      assert.equal(await waitUntil(() => fs.existsSync(zExpPath), 8000), true, 'Expected createZsetExport to create .export_zset');

      let formCdp = null;
      const tForm0 = Date.now();
      while (Date.now() - tForm0 < 12000 && !formCdp) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const ok = await tmp.evalJs(`Boolean(document.getElementById('inp-problem') && document.getElementById('cli-preview'))`);
            if (ok) { formCdp = tmp; break; }
            tmp.ws.close();
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!formCdp) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(formCdp, 'Expected Z-set Job Studio (.export_zset) Form Editor webview');

      const formCheck = await formCdp.evalJs(`(async () => {
        const cpus = document.getElementById('inp-cpus');
        const solver = document.getElementById('sel-solver');
        cpus.value = '6';
        cpus.dispatchEvent(new Event('change'));
        solver.value = 'mumps';
        solver.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 350));
        return {
          problem: document.getElementById('inp-problem')?.value,
          cli: document.getElementById('cli-preview')?.textContent || '',
          outputs: document.getElementById('default-outputs')?.textContent || '',
        };
      })()`);
      assert.equal(formCheck.problem, 'zset_cube');
      assert.ok(formCheck.cli.includes('-p 6') && formCheck.cli.includes('-S mumps') && formCheck.cli.includes('zset_cube'), `Unexpected Zrun CLI preview: ${formCheck.cli}`);
      assert.ok(formCheck.outputs.includes('zset_cube.ut') && formCheck.outputs.includes('zset_cube.msg'));

      const isWin = process.platform === 'win32';
      const simZrunBin = path.join(zDir, isWin ? 'sim_zrun.cmd' : 'sim_zrun.sh');
      if (isWin) {
        fs.writeFileSync(
          simZrunBin,
          [
            '@echo off',
            '(',
            '  echo INCREMENT 1 TIME = 0.5 DTIME = 0.5',
            '  echo   ITER 1 RESIDUAL = 1.2e-2',
            '  echo   ITER 2 RESIDUAL = 3.4e-7',
            '  echo WARNING: SIMULATED ZSET CHECK WARNING',
            '  echo INCREMENT 2 TIME = 1.0 DTIME = 0.5',
            '  echo   ITER 1 RESIDUAL = 4.5e-8',
            '  echo JOB FINISHED',
            ') > "zset_cube.msg"',
            'exit /b 0',
          ].join('\r\n') + '\r\n'
        );
      } else {
        fs.writeFileSync(
          simZrunBin,
          [
            '#!/bin/sh',
            'cat > "zset_cube.msg" <<EOF',
            'INCREMENT 1 TIME = 0.5 DTIME = 0.5',
            '  ITER 1 RESIDUAL = 1.2e-2',
            '  ITER 2 RESIDUAL = 3.4e-7',
            'WARNING: SIMULATED ZSET CHECK WARNING',
            'INCREMENT 2 TIME = 1.0 DTIME = 0.5',
            '  ITER 1 RESIDUAL = 4.5e-8',
            'JOB FINISHED',
            'EOF',
            'exit 0',
          ].join('\n') + '\n',
          { mode: 0o755 }
        );
      }
      await cfgStage10.update('zset.runner', simZrunBin, vscode.ConfigurationTarget.Global);
      const beforeRunIds = await listIframeIds();
      await formCdp.evalJs(`document.getElementById('btn-run')?.click(); true`);

      const msgDone = await waitUntil(
        () => fs.existsSync(path.join(zDir, 'zset_cube.msg')) && fs.readFileSync(path.join(zDir, 'zset_cube.msg'), 'utf8').includes('JOB FINISHED'),
        15000
      );
      assert.equal(msgDone, true, 'Expected simulated Zrun to produce completed .msg');

      let monSnap = null;
      const tMon0 = Date.now();
      while (Date.now() - tMon0 < 12000 && !monSnap) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !beforeRunIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const st = await tmp.evalJs(`({
              badge: document.getElementById('status-badge')?.textContent || '',
              inc: document.getElementById('kpi-inc')?.textContent || '',
              poly: Boolean(document.querySelector('#res-svg polyline')),
              diags: document.querySelectorAll('#diag-list .diag').length,
            })`);
            tmp.ws.close();
            if (st.badge === 'Completed OK' && st.poly) { monSnap = st; break; }
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!monSnap) await new Promise((r) => setTimeout(r, 350));
      }
      assert.ok(monSnap, 'Expected Live Z-set Job Monitor to display Completed OK + log10(Residual) chart');
      assert.equal(monSnap.inc, '2');
      assert.ok(monSnap.diags >= 1, 'Expected .msg warning in Z-set Job Monitor');

      const zMsgUri = vscode.Uri.file(path.join(zDir, 'zset_cube.msg'));
      const hasZMsgDiag = await waitUntil(() => vscode.languages.getDiagnostics(zMsgUri).length >= 1, 8000);
      assert.equal(hasZMsgDiag, true, 'Expected Z-set .msg warning published to VS Code Problems');

      formCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      summary.stages.zsetJobStudio = { formCli: formCheck.cli, monSnap, problemsCount: vscode.languages.getDiagnostics(zMsgUri).length };
      recordStep('v0.19.0 Z-set Job Studio (.export_zset) + Live .msg Monitor', `${monSnap.badge} (inc=${monSnap.inc}), diags=${monSnap.diags}`);
    } finally {
      await cfgStage10.update('zset.runner', prevZrun, vscode.ConfigurationTarget.Global);
    }
  }

  // 10f. v0.20.0 ANSYS MAPDL Job Studio (.export_ansys) Form Editor + Live .mntr/.out Monitor + Simulated MAPDL
  {
    const aDir = path.join(WS_DIR, 'ansys_studio_test');
    fs.mkdirSync(aDir, { recursive: true });
    const aCdb = path.join(aDir, 'ansys_beam.cdb');
    fs.copyFileSync(path.join(WS_DIR, 'ansys_beam.cdb'), aCdb);
    const prevAnsys = cfgStage10.inspect('ansys.runner')?.globalValue;
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      const prevIds = await listIframeIds();
      await vscode.commands.executeCommand('femWorkbench.createAnsysExport', vscode.Uri.file(aCdb));
      const aExpPath = path.join(aDir, 'ansys_beam.export_ansys');
      assert.equal(await waitUntil(() => fs.existsSync(aExpPath), 8000), true, 'Expected createAnsysExport to create .export_ansys');

      let formCdp = null;
      const tForm0 = Date.now();
      while (Date.now() - tForm0 < 12000 && !formCdp) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const ok = await tmp.evalJs(`Boolean(document.getElementById('inp-np') && document.getElementById('cli-preview'))`);
            if (ok) { formCdp = tmp; break; }
            tmp.ws.close();
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!formCdp) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(formCdp, 'Expected ANSYS MAPDL Job Studio (.export_ansys) Form Editor webview');

      const formCheck = await formCdp.evalJs(`(async () => {
        const np = document.getElementById('inp-np');
        const mode = document.getElementById('sel-mode');
        np.value = '8';
        np.dispatchEvent(new Event('change'));
        mode.value = 'smp';
        mode.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 350));
        return {
          job: document.getElementById('inp-job')?.value,
          cli: document.getElementById('cli-preview')?.textContent || '',
          outputs: document.getElementById('default-outputs')?.textContent || '',
        };
      })()`);
      assert.equal(formCheck.job, 'ansys_beam');
      assert.ok(formCheck.cli.includes('-np 8') && formCheck.cli.includes('-smp') && formCheck.cli.includes('-j ansys_beam'), `Unexpected ANSYS CLI preview: ${formCheck.cli}`);
      assert.ok(formCheck.outputs.includes('ansys_beam.mntr') && formCheck.outputs.includes('ansys_beam.out'));

      const isWin = process.platform === 'win32';
      const simAnsysBin = path.join(aDir, isWin ? 'sim_ansys.cmd' : 'sim_ansys.sh');
      if (isWin) {
        fs.writeFileSync(
          simAnsysBin,
          [
            '@echo off',
            '(',
            '  echo     1     1     1     2     2   0.500000E+00   0.500000E+00',
            '  echo     1     2     1     1     3   0.100000E+01   0.500000E+00',
            '  echo SOLUTION IS DONE',
            ') > "ansys_beam.mntr"',
            '(',
            '  echo  *** WARNING *** CP = 0.2',
            '  echo  SIMULATED ANSYS CHECK WARNING',
            ') > "ansys_beam.out"',
            'exit /b 0',
          ].join('\r\n') + '\r\n'
        );
      } else {
        fs.writeFileSync(
          simAnsysBin,
          [
            '#!/bin/sh',
            'cat > "ansys_beam.mntr" <<EOF',
            '    1     1     1     2     2   0.500000E+00   0.500000E+00',
            '    1     2     1     1     3   0.100000E+01   0.500000E+00',
            'SOLUTION IS DONE',
            'EOF',
            'cat > "ansys_beam.out" <<EOF',
            ' *** WARNING *** CP = 0.2',
            ' SIMULATED ANSYS CHECK WARNING',
            'EOF',
            'exit 0',
          ].join('\n') + '\n',
          { mode: 0o755 }
        );
      }
      await cfgStage10.update('ansys.runner', simAnsysBin, vscode.ConfigurationTarget.Global);
      const beforeRunIds = await listIframeIds();
      await formCdp.evalJs(`document.getElementById('btn-run')?.click(); true`);

      const mntrDone = await waitUntil(
        () => fs.existsSync(path.join(aDir, 'ansys_beam.mntr')) && fs.readFileSync(path.join(aDir, 'ansys_beam.mntr'), 'utf8').includes('SOLUTION IS DONE'),
        15000
      );
      assert.equal(mntrDone, true, 'Expected simulated ANSYS MAPDL to produce completed .mntr');

      let monSnap = null;
      const tMon0 = Date.now();
      while (Date.now() - tMon0 < 12000 && !monSnap) {
        const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !beforeRunIds.has(t.id));
        for (const c of cands) {
          let tmp;
          try {
            tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
            const st = await tmp.evalJs(`({
              badge: document.getElementById('status-badge')?.textContent || '',
              step: document.getElementById('kpi-step')?.textContent || '',
              poly: Boolean(document.querySelector('#dt-svg polyline')),
              diags: document.querySelectorAll('#diag-list .diag').length,
            })`);
            tmp.ws.close();
            if (st.badge === 'Completed OK' && st.poly) { monSnap = st; break; }
          } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
        }
        if (!monSnap) await new Promise((r) => setTimeout(r, 350));
      }
      assert.ok(monSnap, 'Expected Live ANSYS Monitor to display Completed OK + log10(DT) chart');
      assert.equal(monSnap.step, '1 / 2');
      assert.ok(monSnap.diags >= 1, 'Expected .out warning in ANSYS Monitor');

      const aOutUri = vscode.Uri.file(path.join(aDir, 'ansys_beam.out'));
      const hasAOutDiag = await waitUntil(() => vscode.languages.getDiagnostics(aOutUri).length >= 1, 8000);
      assert.equal(hasAOutDiag, true, 'Expected ANSYS .out warning published to VS Code Problems');

      formCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      summary.stages.ansysJobStudio = { formCli: formCheck.cli, monSnap, problemsCount: vscode.languages.getDiagnostics(aOutUri).length };
      recordStep('v0.20.0 ANSYS MAPDL Job Studio (.export_ansys) + Live .mntr/.out Monitor', `${monSnap.badge} (${monSnap.step}), diags=${monSnap.diags}`);
    } finally {
      await cfgStage10.update('ansys.runner', prevAnsys, vscode.ConfigurationTarget.Global);
    }
  }

  // 10g. v0.21.0 FEniCSx Run & PETSc Studio (LIVE DOLFINx + PETSC_OPTIONS + Live KSP Convergence SVG)
  if (REQUIRE_LIVE_SOLVERS) {
    const fxStudioDir = path.join(WS_DIR, 'fenicsx_studio_live');
    fs.mkdirSync(fxStudioDir, { recursive: true });
    const fxScript = path.join(fxStudioDir, 'poisson_petsc_studio.py');
    fs.writeFileSync(
      fxScript,
      [
        'from mpi4py import MPI',
        'from dolfinx import mesh, fem',
        'from dolfinx.fem.petsc import LinearProblem',
        'import ufl',
        'import numpy as np',
        'domain = mesh.create_unit_square(MPI.COMM_WORLD, 8, 8)',
        'V = fem.functionspace(domain, ("Lagrange", 1))',
        'u = ufl.TrialFunction(V)',
        'v = ufl.TestFunction(V)',
        'a = ufl.dot(ufl.grad(u), ufl.grad(v)) * ufl.dx',
        'L = fem.Constant(domain, 1.0) * v * ufl.dx',
        'tdim = domain.topology.dim',
        'domain.topology.create_connectivity(tdim - 1, tdim)',
        'bfacets = mesh.exterior_facet_indices(domain.topology)',
        'bdofs = fem.locate_dofs_topological(V, tdim - 1, bfacets)',
        'bc = fem.dirichletbc(fem.Constant(domain, 0.0), bdofs, V)',
        'try:',
        '    problem = LinearProblem(a, L, bcs=[bc], petsc_options_prefix="poisson_")',
        'except TypeError:',
        '    problem = LinearProblem(a, L, bcs=[bc])',
        'uh = problem.solve()',
        'print("PETSC_STUDIO_OK", float(np.max(uh.x.array)))',
      ].join('\n') + '\n',
      'utf8'
    );
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const prevIds = await listIframeIds();
    await vscode.commands.executeCommand('femWorkbench.openFenicsxStudio', vscode.Uri.file(fxScript));

    let studioCdp = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 12000 && !studioCdp) {
      const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const cands = targets.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id));
      for (const c of cands) {
        let tmp;
        try {
          tmp = await createCdpClient(c.webSocketDebuggerUrl, 'active-frame');
          const ok = await tmp.evalJs(`Boolean(document.getElementById('sel-ksp') && document.getElementById('petsc-preview'))`);
          if (ok) { studioCdp = tmp; break; }
          tmp.ws.close();
        } catch { try { tmp?.ws.close(); } catch { /* ignore */ } }
      }
      if (!studioCdp) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(studioCdp, 'Expected FEniCSx Run & PETSc Studio webview');

    const previewTxt = await studioCdp.evalJs(`(async () => {
      document.getElementById('sel-ksp').value = 'cg';
      document.getElementById('sel-ksp').dispatchEvent(new Event('change'));
      document.getElementById('sel-pc').value = 'jacobi';
      document.getElementById('sel-pc').dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 250));
      return document.getElementById('petsc-preview')?.textContent || '';
    })()`);
    assert.ok(previewTxt.includes('-ksp_type cg') && previewTxt.includes('-pc_type jacobi'), `Unexpected PETSC_OPTIONS preview: ${previewTxt}`);

    await studioCdp.evalJs(`document.getElementById('btn-run')?.click(); true`);
    let monSnap = null;
    const tRun0 = Date.now();
    while (Date.now() - tRun0 < 35000 && !monSnap) {
      const st = await studioCdp.evalJs(`({
        badge: document.getElementById('status-badge')?.textContent || '',
        kspIt: document.getElementById('kpi-ksp-it')?.textContent || '',
        poly: Boolean(document.querySelector('#petsc-svg polyline')),
      })`);
      if (st.badge === 'Completed OK' && st.poly) { monSnap = st; break; }
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.ok(monSnap, 'Expected Live FEniCSx Run & PETSc Studio to reach Completed OK with live KSP convergence SVG');
    studioCdp.ws.close();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    summary.stages.fenicsxPetscStudio = { previewTxt, monSnap };
    recordStep('v0.21.0 FEniCSx Run & PETSc Studio (LIVE DOLFINx + KSP Convergence)', `${monSnap.badge} (KSP iter=${monSnap.kspIt})`);
  }

  // 10h. v0.21.1-v0.24.0 Live Electron Verification: createSolverJob (.cdb -> .export_ansys), Z-set Volume Slice Guard, ANSYS .rst Companion Auto-Open
  {
    const osMod = require('node:os');
    const repoRoot = path.resolve(__dirname, '..', '..');
    const p2Dir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'fwb-v024-live-'));
    try {
      // (a) femWorkbench.createSolverJob on .cdb opens .export_ansys directly with zero clicks
      const cdbPath = path.join(p2Dir, 'live_beam.cdb');
      fs.copyFileSync(path.join(repoRoot, 'examples', 'ansys_beam.cdb'), cdbPath);
      await vscode.commands.executeCommand('femWorkbench.createSolverJob', vscode.Uri.file(cdbPath));
      const expAnsysPath = path.join(p2Dir, 'live_beam.export_ansys');
      assert.ok(fs.existsSync(expAnsysPath), 'Expected createSolverJob on .cdb to create live_beam.export_ansys');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      // (b) Z-set .geof Solid Volume Slice guard falls back cleanly to 'slice' without crashing Python
      const zGeofPath = path.join(repoRoot, 'examples', 'zset_cube.geof');
      const prevIdsZ = await listIframeIds();
      const zCdp = await openNewWebviewTarget(prevIdsZ, async () => {
        await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(zGeofPath), 'femWorkbench.viewer');
      });
      await waitForViewerReady(zCdp, 'zset_cube.geof', 20000);
      const sliceFallback = await zCdp.evalJs(`(async () => {
        const sel = document.getElementById('sel-slice-mode');
        if (!sel) return { ok: false, reason: 'no #sel-slice-mode' };
        sel.value = 'volumeSlice';
        sel.dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 900));
        return { ok: true, modeAfter: sel.value, errTxt: document.querySelector('.fw-error-box')?.textContent || '' };
      })()`);
      assert.equal(sliceFallback.ok, true, `Z-set slice guard failed: ${JSON.stringify(sliceFallback)}`);
      assert.equal(sliceFallback.modeAfter, 'slice', `Expected Z-set volume slice to fall back cleanly to 'slice', got: ${JSON.stringify(sliceFallback)}`);
      zCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      // (c) ANSYS .rst with companion .vtu auto-opens companion cleanly without Python dead-end
      const rstPath = path.join(p2Dir, 'beam_case.rst');
      const compVtuPath = path.join(p2Dir, 'beam_case.vtu');
      fs.writeFileSync(rstPath, Buffer.from('FAKE_ANSYS_RST_BINARY'));
      fs.copyFileSync(path.join(repoRoot, 'examples', 'cantilever_beam.vtu'), compVtuPath);
      const prevIdsRst = await listIframeIds();
      const rstCdp = await openNewWebviewTarget(prevIdsRst, async () => {
        await vscode.commands.executeCommand('femWorkbench.openInViewer', vscode.Uri.file(rstPath));
      });
      await waitForViewerReady(rstCdp, 'beam_case.vtu', 20000);
      const rstStats = await rstCdp.evalJs(`document.getElementById('lbl-stats')?.textContent || ''`);
      assert.ok(rstStats.includes('425 pts'), `Expected .rst companion cantilever_beam.vtu (425 pts) to render, got: ${rstStats}`);
      rstCdp.ws.close();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');

      summary.stages.v024AllPathsLive = { createSolverJobOk: true, sliceFallback, rstStats };
      recordStep(
        'v0.21.1-v0.24.0 Hardening Live (createSolverJob + Z-set Slice Guard + ANSYS .rst Companion)',
        `createSolverJob=OK, zsetSliceFallback=${sliceFallback.modeAfter}, rstCompanion=${rstStats}`
      );
    } finally {
      fs.rmSync(p2Dir, { recursive: true, force: true });
    }
  }
  } finally {
    await cfgStage10.update('autoOpenResults', prevAutoOpen10, vscode.ConfigurationTarget.Global);
  }

  summary.stages.smeshVerifiedFormats = smeshVerifiedFormats;
  summary.stepAudit = stepAudit;
  wbCdp.ws.close();
  fs.writeFileSync(path.join(OUT_DIR, 'live_vscode_report.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('KAIZEN_LIVE_VSCODE_OK:', JSON.stringify(summary));
};
