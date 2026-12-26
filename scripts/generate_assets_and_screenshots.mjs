import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const pyBin = fs.existsSync(path.join(root, '.venv', 'bin', 'python'))
  ? path.join(root, '.venv', 'bin', 'python')
  : 'python3';

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function buildPayload(inputRel, cliSubCmd = 'load') {
  const tmpFile = path.join(os.tmpdir(), `fwb-shot-${Date.now()}-${Math.random().toString(16).slice(2)}.fwb`);
  execFileSync(pyBin, ['-m', 'fem_workbench_core', cliSubCmd, path.join(root, inputRel), '--out', tmpFile], {
    cwd: root,
    env: { ...process.env, PYTHONPATH: path.join(root, 'python') },
    stdio: 'pipe',
  });
  const bytes = fs.readFileSync(tmpFile);
  fs.unlinkSync(tmpFile);
  return bytes;
}

async function createCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let seq = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(String(ev.data));
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message));
      else resolve(m.result);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJs = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result?.value;
  };
  return { ws, call, evalJs };
}

async function waitLoaded(cdp, expectedBadge, fnMarker) {
  await cdp.evalJs(`new Promise((res, rej) => {
    const t0 = Date.now();
    const poll = () => {
      const b = document.getElementById('lbl-solver')?.textContent || '';
      const fn = document.getElementById('lbl-filename')?.textContent || '';
      const hidden = document.getElementById('status-overlay')?.classList.contains('hidden');
      if (hidden && b.includes('${expectedBadge}') && fn.includes('${fnMarker}')) return res(true);
      if (Date.now() - t0 > 10000) return rej(new Error('Timeout waiting for ${expectedBadge}'));
      setTimeout(poll, 60);
    };
    poll();
  })`);
  await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))))`);
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('Google Chrome not found');

  const shotsDir = path.join(root, 'media', 'screenshots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const iconSvg = fs.readFileSync(path.join(root, 'media', 'icon.svg'), 'utf8');

  const payloads = {
    vtu: buildPayload('examples/cantilever_beam.vtu', 'load'),
    gmsh: buildPayload('examples/gmsh_pipe_flange.py', 'gmsh'),
    inp: buildPayload('examples/abaqus_bracket.inp', 'load'),
  };

  const server = http.createServer((req, res) => {
    if (req.url === '/icon') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!DOCTYPE html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden">${iconSvg.replace('<svg ', '<svg width="256" height="256" ')}</body></html>`);
      return;
    }
    if (req.url === '/webview.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      fs.createReadStream(path.join(distDir, 'webview.js')).pipe(res);
      return;
    }
    if (req.url === '/webview.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' });
      fs.createReadStream(path.join(distDir, 'webview.css')).pipe(res);
      return;
    }
    if (req.url?.startsWith('/payload/')) {
      const k = req.url.split('/').pop();
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(payloads[k]);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="/webview.css">
      <script>
        window.acquireVsCodeApi = () => ({ postMessage: () => {} });
        window.__streamFwb = async (key, name, kind = 'dataset') => {
          const ab = await (await fetch('/payload/' + key)).arrayBuffer();
          const bytes = new Uint8Array(ab);
          const id = key + '-' + Date.now();
          window.postMessage({ type: 'loadStart', transferId: id, totalBytes: bytes.byteLength, fileName: name, warnings: [], kind }, '*');
          window.postMessage({ type: 'loadChunk', transferId: id, offset: 0, chunk: bytes }, '*');
          window.postMessage({ type: 'loadComplete', transferId: id, kind }, '*');
        };
      </script></head><body><div id="app"></div><script src="/webview.js"></script></body></html>`);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-shots-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--window-size=1280,800',
      `http://127.0.0.1:${port}/icon`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    const devTools = await new Promise((resolve, reject) => {
      let errBuf = '';
      const timer = setTimeout(() => reject(new Error('DevTools timeout: ' + errBuf)), 12000);
      chrome.stderr.on('data', (c) => {
        errBuf += c.toString();
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(errBuf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
    });

    const host = devTools.replace(/^ws:\/\//, '').split('/')[0];
    const pages = await (await fetch(`http://${host}/json/list`)).json();
    const cdp = await createCdp(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);

    // 1. Render transparent crisp 256x256 icon.png from media/icon.svg
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 256, height: 256, deviceScaleFactor: 1, mobile: false });
    await cdp.call('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await cdp.evalJs(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const iconShot = await cdp.call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(root, 'media', 'icon.png'), Buffer.from(iconShot.data, 'base64'));
    console.log('✔ Generated 256x256 anti-aliased media/icon.png');

    // Reset viewport to 1280x800 and navigate to Viewer
    await cdp.call('Emulation.setDefaultBackgroundColorOverride', {});
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await cdp.call('Page.enable');
    await cdp.call('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 800));

    // 2. Screenshot 1: VTU Postprocessing (Deformed Warp + Min/Max pins + Plot Over Line)
    await cdp.evalJs(`window.__streamFwb('vtu', 'cantilever_beam.vtu')`);
    await waitLoaded(cdp, 'VTK · VTU', 'cantilever_beam.vtu');
    await cdp.evalJs(`(async () => {
      document.getElementById('chk-deform')?.click();
      document.getElementById('btn-minmax')?.click();
      document.getElementById('btn-plot-line')?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
    })()`);
    fs.writeFileSync(
      path.join(shotsDir, 'vtu_postproc.png'),
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')
    );
    await cdp.evalJs(`document.getElementById('btn-close-chart')?.click(); document.getElementById('btn-minmax')?.click();`);

    // 3. Screenshot 2: Gmsh Desktop Studio + Quality Histogram + CAD Inspector
    await cdp.evalJs(`window.__streamFwb('gmsh', 'gmsh_pipe_flange.py')`);
    await waitLoaded(cdp, 'GMSH · PY', 'gmsh_pipe_flange.py');
    await cdp.evalJs(`(async () => {
      document.getElementById('btn-gmsh-q-sicn')?.click();
      document.querySelector('#gmsh-entities-list button.fw-chip')?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
    })()`);
    fs.writeFileSync(
      path.join(shotsDir, 'gmsh_studio.png'),
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')
    );

    // 4. Screenshot 3: Abaqus .inp Assembly + BC & 3D Load Arrows + Model Tab
    await cdp.evalJs(`window.__streamFwb('inp', 'abaqus_bracket.inp')`);
    await waitLoaded(cdp, 'ABAQUS · INP', 'abaqus_bracket.inp');
    await cdp.evalJs(`(async () => {
      document.querySelector('.fw-tab-btn[data-tab="model"]')?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
    })()`);
    fs.writeFileSync(
      path.join(shotsDir, 'abaqus_precheck.png'),
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')
    );

    // 5. Screenshot 4: Split Compare (A/B) + Table Drawer
    await cdp.evalJs(`window.__streamFwb('vtu', 'cantilever_beam.vtu')`);
    await waitLoaded(cdp, 'VTK · VTU', 'cantilever_beam.vtu');
    await cdp.evalJs(`(async () => {
      document.querySelector('.fw-tab-btn[data-tab="all"]')?.click();
      document.querySelector('#viewcube .cam-preset[data-view="iso"]')?.click();
      await window.__streamFwb('vtu', 'cantilever_beam_ref.vtu', 'compare');
      await new Promise((r) => setTimeout(r, 150));
      document.getElementById('btn-table')?.click();
      document.querySelector('#viewcube .cam-preset[data-view="iso"]')?.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 140))));
    })()`);
    fs.writeFileSync(
      path.join(shotsDir, 'split_compare.png'),
      Buffer.from((await cdp.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')
    );

    console.log('✔ Captured 4 real WebGL screenshots into media/screenshots/');
    cdp.ws.close();
  } finally {
    chrome.kill('SIGKILL');
    await new Promise((r) => chrome.once('exit', r));
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
