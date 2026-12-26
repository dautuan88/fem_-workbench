const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vscode = require('vscode');

const CDP_PORT = Number(process.env.FEM_CDP_PORT);
const WS_DIR = process.env.FEM_WS_DIR;
const SHOTS_DIR = process.env.FEM_SHOTS_DIR;
const FRAMES_DIR = process.env.FEM_FRAMES_DIR;

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function createCdpClient(wsUrl, preferChildFrameName = null) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  let seq = 1;
  const pending = new Map();
  const contextsByFrame = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.executionContextCreated') {
      const ctx = msg.params?.context;
      if (ctx?.id && ctx?.auxData?.frameId && ctx?.auxData?.isDefault !== false) contextsByFrame.set(ctx.auxData.frameId, ctx.id);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await call('Runtime.enable');
  await call('Page.enable').catch(() => {});
  let ctxId;
  if (preferChildFrameName) {
    const t0 = Date.now();
    while (Date.now() - t0 < 12000 && !ctxId) {
      const tree = await call('Page.getFrameTree').catch(() => null);
      const child = tree?.frameTree?.childFrames?.find((c) => c.frame?.name === preferChildFrameName) ?? tree?.frameTree?.childFrames?.[0];
      if (child?.frame?.id && contextsByFrame.has(child.frame.id)) { ctxId = contextsByFrame.get(child.frame.id); break; }
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  const evalJs = async (expression) => {
    const params = { expression, awaitPromise: true, returnByValue: true };
    if (ctxId !== undefined) params.contextId = ctxId;
    const r = await call('Runtime.evaluate', params);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  return { ws, call, evalJs };
}

async function listIframeIds() {
  const list = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return new Set(list.filter((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench')).map((t) => t.id));
}

async function waitForTargets(pred) {
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const found = pred(await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Timeout waiting for CDP target');
}

async function openNewWebviewTarget(prevIds, openFn) {
  await openFn();
  const target = await waitForTargets((list) => list.find((t) => t.type === 'iframe' && t.url.includes('dautuan88.fem-workbench') && !prevIds.has(t.id)));
  return createCdpClient(target.webSocketDebuggerUrl, 'active-frame');
}

async function waitForViewerReady(cdp, substr) {
  await cdp.evalJs(`new Promise((res, rej) => {
    const t0 = Date.now();
    const poll = () => {
      const fn = document.getElementById('lbl-filename')?.textContent || '';
      const hidden = document.getElementById('status-overlay')?.classList.contains('hidden');
      if (hidden && fn.includes(${JSON.stringify(substr)})) return res(true);
      if (Date.now() - t0 > 18000) return rej(new Error('Timeout waiting for ' + ${JSON.stringify(substr)}));
      setTimeout(poll, 70);
    };
    poll();
  })`);
  await cdp.evalJs('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))))');
}

exports.run = async () => {
  const ext = vscode.extensions.getExtension('dautuan88.fem-workbench');
  await ext.activate();
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  const wbTarget = await waitForTargets((list) => list.find((t) => t.type === 'page' && t.url.includes('vscode-app')));
  const wbCdp = await createCdpClient(wbTarget.webSocketDebuggerUrl);

  // Clean UI chrome: open FEM Project Explorer, close Chat auxiliary sidebar, clear notification toasts
  await vscode.commands.executeCommand('workbench.view.extension.femWorkbench');
  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar').catch(() => {});
  await new Promise((r) => setTimeout(r, 1400));

  const dismissToasts = async () => {
    await vscode.commands.executeCommand('notifications.clearAll').catch(() => {});
    await wbCdp.evalJs(`(() => {
      document.querySelectorAll('.notifications-toasts .codicon-close, .notifications-toasts .codicon-notifications-clear-all, .notification-toast-container .codicon-close').forEach((b) => b.click());
      document.querySelectorAll('.notifications-toasts, .notification-toast-container').forEach((el) => { el.style.display = 'none'; });
    })()`).catch(() => {});
  };
  await dismissToasts();

  const frames = [];
  let frameIdx = 0;
  const snapFrame = async (holdFrames = 2, holdMs = 300) => {
    await new Promise((r) => setTimeout(r, 140));
    await dismissToasts();
    const shot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
    const file = `frame_${String(frameIdx++).padStart(3, '0')}.png`;
    fs.writeFileSync(path.join(FRAMES_DIR, file), Buffer.from(shot.data, 'base64'));
    frames.push({ file, holdFrames, holdMs });
    return file;
  };
  const saveShot = async (name) => {
    await new Promise((r) => setTimeout(r, 180));
    await dismissToasts();
    const shot = await wbCdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
  };

  // Scene 1: Cantilever VTU + Deformed Warp + Plot Over Line + Slice
  let prev = await listIframeIds();
  const vtuCdp = await openNewWebviewTarget(prev, () =>
    vscode.commands.executeCommand('femWorkbench.openInViewer', vscode.Uri.file(path.join(WS_DIR, 'cantilever_beam.vtu')))
  );
  await waitForViewerReady(vtuCdp, 'cantilever_beam.vtu');
  await snapFrame(4, 650);

  await vtuCdp.evalJs(`(() => {
    document.getElementById('chk-deform')?.click();
    document.getElementById('btn-minmax')?.click();
    document.getElementById('btn-plot-line')?.click();
  })()`);
  await new Promise((r) => setTimeout(r, 250));
  await saveShot('vtu_postproc.png');
  await snapFrame(6, 900);

  // Orbit through camera presets smoothly & cycle slice
  await vtuCdp.evalJs(`document.getElementById('btn-close-chart')?.click()`);
  for (const preset of ['+x', '+y', 'iso']) {
    await vtuCdp.evalJs(`document.querySelector('#viewcube .cam-preset[data-view="' + ${JSON.stringify(preset.replace('+', ''))} + '"]')?.click()`);
    await snapFrame(2, 320);
  }
  await vtuCdp.evalJs(`(() => {
    const s = document.getElementById('sel-slice-mode');
    s.value = 'volumeSlice';
    s.dispatchEvent(new Event('change'));
  })()`);
  await new Promise((r) => setTimeout(r, 700));
  await snapFrame(5, 800);
  await vtuCdp.evalJs(`(() => {
    const s = document.getElementById('sel-slice-mode');
    s.value = 'off';
    s.dispatchEvent(new Event('change'));
  })()`);

  // Scene 2: SpreadSheet Extremes Table step in demo reel
  await vtuCdp.evalJs(`(() => {
    document.getElementById('btn-minmax')?.click();
    document.getElementById('btn-table')?.click();
  })()`);
  await new Promise((r) => setTimeout(r, 200));
  await snapFrame(5, 800);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  vtuCdp.ws.close();

  // Scene 3: Gmsh Desktop Studio (gmsh_pipe_flange.py)
  prev = await listIframeIds();
  const gmshCdp = await openNewWebviewTarget(prev, () =>
    vscode.commands.executeCommand('femWorkbench.openInGmshStudio', vscode.Uri.file(path.join(WS_DIR, 'gmsh_pipe_flange.py')))
  );
  await waitForViewerReady(gmshCdp, 'gmsh_pipe_flange.py');
  await gmshCdp.evalJs(`(() => {
    document.getElementById('tab-btn-gmsh')?.click();
    document.getElementById('btn-gmsh-q-sicn')?.click();
    document.querySelector('#gmsh-entities-list button.fw-chip')?.click();
  })()`);
  await snapFrame(5, 750);
  await gmshCdp.evalJs(`document.getElementById('btn-gmsh-refine')?.click()`);
  await new Promise((r) => setTimeout(r, 1100));
  await saveShot('gmsh_studio.png');
  await snapFrame(6, 950);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  gmshCdp.ws.close();

  // Scene 4: Ensure clean placeholder mesh.msh exists so .export validates cleanly with 0 warnings
  const mshPath = path.join(WS_DIR, 'mesh.msh');
  if (!fs.existsSync(mshPath)) fs.writeFileSync(mshPath, '$MeshFormat\n2.2 0 8\n$EndMeshFormat\n', 'utf8');
  prev = await listIframeIds();
  const exportUri = vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.export'));
  const commUri = vscode.Uri.file(path.join(WS_DIR, 'code_aster_demo.comm'));
  const expCdp = await openNewWebviewTarget(prev, () =>
    vscode.commands.executeCommand('vscode.openWith', exportUri, 'femWorkbench.exportForm')
  );
  await new Promise((r) => setTimeout(r, 500));
  await expCdp.evalJs(`document.getElementById('btn-validate')?.click()`);
  const commDoc = await vscode.workspace.openTextDocument(commUri);
  await vscode.window.showTextDocument(commDoc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  await new Promise((r) => setTimeout(r, 400));
  await saveShot('code_aster_workbench.png');
  await snapFrame(6, 950);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  expCdp.ws.close();

  // Scene 5: Abaqus .inp Assembly Precheck
  prev = await listIframeIds();
  const inpCdp = await openNewWebviewTarget(prev, () =>
    vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(path.join(WS_DIR, 'abaqus_bracket.inp')), 'femWorkbench.viewer')
  );
  await waitForViewerReady(inpCdp, 'abaqus_bracket.inp');
  await inpCdp.evalJs(`document.querySelector('.fw-tab-btn[data-tab="model"]')?.click()`);
  await saveShot('abaqus_precheck.png');
  await snapFrame(6, 950);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  inpCdp.ws.close();

  wbCdp.ws.close();
  fs.writeFileSync(path.join(FRAMES_DIR, 'manifest.json'), JSON.stringify(frames, null, 2));
  console.log('Recorded media frames:', frames.length);
};
