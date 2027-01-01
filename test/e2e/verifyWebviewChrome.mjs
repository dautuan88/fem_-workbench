import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

function decodePngPixels(pngB64) {
  const buf = Buffer.from(pngB64, 'base64');
  let pos = 8; // skip PNG signature
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatParts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const tag = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (tag === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (tag === 'IDAT') {
      idatParts.push(data);
    } else if (tag === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const stride = width * bpp + 1;
  const recon = Buffer.alloc(height * width * bpp);

  for (let y = 0; y < height; y++) {
    const ftype = raw[y * stride];
    const rowIn = y * stride + 1;
    const rowOut = y * width * bpp;
    for (let x = 0; x < width * bpp; x++) {
      const a = x >= bpp ? recon[rowOut + x - bpp] : 0;
      const b = y > 0 ? recon[rowOut - width * bpp + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOut - width * bpp + x - bpp] : 0;
      let val = raw[rowIn + x];
      if (ftype === 1) val = (val + a) & 0xff;
      else if (ftype === 2) val = (val + b) & 0xff;
      else if (ftype === 3) val = (val + Math.floor((a + b) / 2)) & 0xff;
      else if (ftype === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (val + pr) & 0xff;
      }
      recon[rowOut + x] = val;
    }
  }
  return { width, height, bpp, bitDepth, recon };
}

function countPngDiffPixels(pngB64A, pngB64B, cropRect) {
  const a = decodePngPixels(pngB64A);
  const b = decodePngPixels(pngB64B);
  const x0 = Math.max(0, Math.floor(cropRect.left));
  const y0 = Math.max(0, Math.floor(cropRect.top));
  const x1 = Math.min(a.width, b.width, Math.floor(cropRect.left + cropRect.width));
  const y1 = Math.min(a.height, b.height, Math.floor(cropRect.top + cropRect.height));
  let diffPx = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const oa = (y * a.width + x) * a.bpp;
      const ob = (y * b.width + x) * b.bpp;
      const d =
        Math.abs(a.recon[oa] - b.recon[ob]) +
        Math.abs(a.recon[oa + 1] - b.recon[ob + 1]) +
        Math.abs(a.recon[oa + 2] - b.recon[ob + 2]);
      if (d > 24) diffPx++;
    }
  }
  return diffPx;
}

function samplePngDistinctColors(pngB64, cropRect) {
  const { width, height, bpp, bitDepth, recon } = decodePngPixels(pngB64);

  const x0 = Math.max(0, Math.floor(cropRect.left));
  const y0 = Math.max(0, Math.floor(cropRect.top));
  const x1 = Math.min(width, Math.floor(cropRect.left + cropRect.width));
  const y1 = Math.min(height, Math.floor(cropRect.top + cropRect.height));
  const distinct = new Set();
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const idx = (y * width + x) * bpp;
      distinct.add(`${recon[idx]},${recon[idx + 1]},${recon[idx + 2]}`);
      if (distinct.size > 120) return { width, height, distinctColors: distinct.size };
    }
  }
  return { width, height, distinctColors: distinct.size, bitDepth };
}

const root = path.resolve(import.meta.dirname, '..', '..');
const distDir = path.join(root, 'dist');
const pyBin = fs.existsSync(path.join(root, '.venv', 'bin', 'python'))
  ? path.join(root, '.venv', 'bin', 'python')
  : fs.existsSync(path.join(root, '.venv', 'Scripts', 'python.exe'))
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : process.platform === 'win32'
      ? 'python'
      : 'python3';

function findChrome() {
  if (process.env.E2E_CHROME_PATH && fs.existsSync(process.env.E2E_CHROME_PATH)) {
    return process.env.E2E_CHROME_PATH;
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function buildPayloadAbs(absPath, cliSubCmd = 'load', extraArgs = []) {
  const tmpFile = path.join(os.tmpdir(), `fwb-e2e-${Date.now()}-${Math.random().toString(16).slice(2)}.fwb`);
  execFileSync(
    pyBin,
    ['-m', 'fem_workbench_core', cliSubCmd, absPath, '--out', tmpFile, ...extraArgs],
    {
      cwd: root,
      env: { ...process.env, PYTHONPATH: path.join(root, 'python') },
      stdio: 'pipe',
    }
  );
  const bytes = fs.readFileSync(tmpFile);
  fs.unlinkSync(tmpFile);
  return bytes;
}

function buildPayload(inputRel, cliSubCmd = 'load', extraArgs = []) {
  return buildPayloadAbs(path.join(root, inputRel), cliSubCmd, extraArgs);
}

function createLargeHexBinaryVtu(nx, ny, nz) {
  const numPts = (nx + 1) * (ny + 1) * (nz + 1);
  const numCells = nx * ny * nz;
  const strideX = (ny + 1) * (nz + 1);
  const strideY = nz + 1;
  const pts = new Float32Array(numPts * 3);
  const depl = new Float32Array(numPts * 3);
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      for (let k = 0; k <= nz; k++) {
        const pid = i * strideX + j * strideY + k;
        pts[pid * 3] = i;
        pts[pid * 3 + 1] = j;
        pts[pid * 3 + 2] = k;
        depl[pid * 3] = i * 0.02;
      }
    }
  }
  const conn = new Int32Array(numCells * 8);
  const offsets = new Int32Array(numCells);
  const types = new Uint8Array(numCells);
  let cIdx = 0;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = 0; k < nz; k++) {
        const n0 = i * strideX + j * strideY + k;
        const base = cIdx * 8;
        conn[base] = n0;
        conn[base + 1] = n0 + strideX;
        conn[base + 2] = n0 + strideX + strideY;
        conn[base + 3] = n0 + strideY;
        conn[base + 4] = n0 + 1;
        conn[base + 5] = n0 + strideX + 1;
        conn[base + 6] = n0 + strideX + strideY + 1;
        conn[base + 7] = n0 + strideY + 1;
        offsets[cIdx] = (cIdx + 1) * 8;
        types[cIdx] = 12;
        cIdx++;
      }
    }
  }
  const wrap = (typed) => {
    const body = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(body.length, 0);
    return Buffer.concat([hdr, body]);
  };
  const blocks = [wrap(pts), wrap(depl), wrap(conn), wrap(offsets), wrap(types)];
  const byteOffsets = [];
  let cursor = 0;
  for (const b of blocks) {
    byteOffsets.push(cursor);
    cursor += b.length;
  }
  const head = Buffer.from(
    `<?xml version="1.0"?>\n<VTKFile type="UnstructuredGrid" version="0.1" byte_order="LittleEndian">\n  <UnstructuredGrid>\n    <Piece NumberOfPoints="${numPts}" NumberOfCells="${numCells}">\n      <Points><DataArray type="Float32" NumberOfComponents="3" format="appended" offset="${byteOffsets[0]}"/></Points>\n      <PointData><DataArray type="Float32" Name="DEPL" NumberOfComponents="3" format="appended" offset="${byteOffsets[1]}"/></PointData>\n      <Cells><DataArray type="Int32" Name="connectivity" format="appended" offset="${byteOffsets[2]}"/><DataArray type="Int32" Name="offsets" format="appended" offset="${byteOffsets[3]}"/><DataArray type="UInt8" Name="types" format="appended" offset="${byteOffsets[4]}"/></Cells>\n    </Piece>\n  </UnstructuredGrid>\n  <AppendedData encoding="raw">_`,
    'utf8'
  );
  const tail = Buffer.from('\n  </AppendedData>\n</VTKFile>', 'utf8');
  return Buffer.concat([head, ...blocks, tail]);
}

function buildLazyFwbPair(step0FwbBuf) {
  // Parse an existing single-step FWB1 buffer and emit (manifest-with-deferred-steps, step2-single-fwb)
  const magic = step0FwbBuf.subarray(0, 4).toString('ascii');
  if (magic !== 'FWB1') throw new Error('Expected uncompressed FWB1 for lazy test construction');
  const hdrLen = step0FwbBuf.readUInt32LE(4);
  const binaryBase = 8 + hdrLen;
  const hdr = JSON.parse(step0FwbBuf.subarray(8, binaryBase).toString('utf8'));
  const body = step0FwbBuf.subarray(binaryBase);
  const ts0 = hdr.timesteps[0];

  const mkLazyManifestHdr = {
    ...hdr,
    sourcePath: 'transient_series.pvd',
    format: 'pvd',
    timesteps: [
      ts0,
      {
        index: 1,
        timeValue: 0.5,
        label: 't = 0.5 s',
        numPoints: ts0.numPoints,
        numSurfaceCells: ts0.numSurfaceCells,
        numVolumeCells: ts0.numVolumeCells,
        bounds: ts0.bounds,
        pointsBuffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
        polysBuffer: { byteOffset: 0, byteLength: 0, dtype: 'uint32' },
        linesBuffer: { byteOffset: 0, byteLength: 0, dtype: 'uint32' },
        fields: [],
        metadata: { deferred: true },
      },
      {
        index: 2,
        timeValue: 1.0,
        label: 't = 1.0 s',
        numPoints: ts0.numPoints,
        numSurfaceCells: ts0.numSurfaceCells,
        numVolumeCells: ts0.numVolumeCells,
        bounds: ts0.bounds,
        pointsBuffer: { byteOffset: 0, byteLength: 0, dtype: 'float32' },
        polysBuffer: { byteOffset: 0, byteLength: 0, dtype: 'uint32' },
        linesBuffer: { byteOffset: 0, byteLength: 0, dtype: 'uint32' },
        fields: [],
        metadata: { deferred: true },
      },
    ],
  };
  const encodeHdr = (hdrObj) => {
    const rawBytes = Buffer.from(JSON.stringify(hdrObj), 'utf8');
    const pad = (8 - ((8 + rawBytes.length) % 8)) % 8;
    const prefix = Buffer.alloc(8 + rawBytes.length + pad);
    prefix.write('FWB1', 0, 'ascii');
    prefix.writeUInt32LE(rawBytes.length + pad, 4);
    rawBytes.copy(prefix, 8);
    if (pad) prefix.fill(0x20, 8 + rawBytes.length);
    return prefix;
  };

  const s2HdrObj = {
    ...hdr,
    sourcePath: 'transient_series.pvd',
    format: 'pvd',
    timesteps: [{ ...ts0, index: 2, timeValue: 1.0, label: 't = 1.0 s' }],
  };

  return {
    manifest: Buffer.concat([encodeHdr(mkLazyManifestHdr), body]),
    step2: Buffer.concat([encodeHdr(s2HdrObj), body]),
  };
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 1;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(JSON.stringify(msg.params.args));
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

  const evalJs = async (expression) => {
    const res = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Browser eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  };

  return { ws, call, evalJs, consoleErrors, exceptions };
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('Google Chrome not found; skipping Chrome WebGL E2E verification.');
    process.exit(1);
  }

  // Generate real FWB1 payloads for VTU, 135k-cell large VTU, lazy PVD, Gmsh live Python script, Abaqus INP, and ANSYS CDB
  const bigVtuDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-e2e-135k-'));
  const bigVtuTmp = path.join(bigVtuDir, 'grid_135k.vtu');
  fs.writeFileSync(bigVtuTmp, createLargeHexBinaryVtu(60, 50, 45));
  let bigVtuFwb;
  try {
    bigVtuFwb = buildPayloadAbs(bigVtuTmp, 'load', ['--compress', 'never']);
  } finally {
    fs.rmSync(bigVtuDir, { recursive: true, force: true });
  }
  const vtuUncompressed = buildPayload('examples/cantilever_beam.vtu', 'load', ['--compress', 'never']);
  const lazyPvdPair = buildLazyFwbPair(vtuUncompressed);

  const payloads = {
    vtu: buildPayload('examples/cantilever_beam.vtu', 'load'),
    vtu_z: buildPayload('examples/cantilever_beam.vtu', 'load', ['--compress', 'always']),
    bigvtu: bigVtuFwb,
    pvd_manifest: lazyPvdPair.manifest,
    pvd_step2: lazyPvdPair.step2,
    gmsh: buildPayload('examples/gmsh_pipe_flange.py', 'gmsh'),
    inp: buildPayload('examples/abaqus_bracket.inp', 'load'),
    cdb: buildPayload('examples/ansys_beam.cdb', 'load'),
  };
  assert.equal(payloads.vtu_z.subarray(0, 4).toString('ascii'), 'FWBZ');

  const server = http.createServer((req, res) => {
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
      const key = req.url.split('/').pop();
      const buf = payloads[key];
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(buf);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const noWebgl = (req.url || '').includes('nowebgl=1');
    res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <link rel="stylesheet" href="/webview.css" />
  <script>
    ${noWebgl ? `(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        if (typeof type === 'string' && /webgl/i.test(type)) return null;
        return orig.call(this, type, ...args);
      };
    })();` : ''}
    window.__hostOutbound = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (m) => window.__hostOutbound.push(m),
    });
    window.__streamFwb = async (key, name, kind = 'dataset', timestepIndex = undefined) => {
      const resp = await fetch('/payload/' + key);
      const ab = await resp.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const id = 'e2e-' + key + '-' + Date.now();
      window.postMessage({ type: 'loadStart', transferId: id, totalBytes: bytes.byteLength, fileName: name, warnings: [], kind, timestepIndex }, '*');
      window.postMessage({ type: 'loadChunk', transferId: id, offset: 0, chunk: bytes }, '*');
      window.postMessage({ type: 'loadComplete', transferId: id, kind, timestepIndex }, '*');
    };
  </script>
</head>
<body>
  <div id="app"></div>
  <script src="/webview.js"></script>
</body>
</html>`);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const pageUrl = `http://127.0.0.1:${port}/`;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-chrome-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    const devToolsWsBase = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 30000);
      const onData = (chunk) => {
        const text = chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(text);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      chrome.stderr.on('data', onData);
      chrome.stdout.on('data', onData);
    });

    const devHost = new URL(devToolsWsBase).host;
    const targets = await (await fetch(`http://${devHost}/json`)).json();
    const pageTarget = targets.find((t) => t.type === 'page');
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'No CDP page target found');

    const cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.call('Runtime.enable');
    await cdp.call('Page.enable');
    await cdp.call('Page.navigate', { url: pageUrl });

    // Wait for webview ready (retry across initial navigation commit)
    const startWait = Date.now();
    while (Date.now() - startWait < 10000) {
      try {
        const ready = await cdp.evalJs(`Boolean(document.getElementById('lbl-filename'))`);
        if (ready) break;
      } catch {
        // Ignore execution context reset during initial Page.navigate
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    for (const [key, fname, expectSolver] of [
      ['vtu', 'cantilever_beam.vtu', 'VTK · VTU'],
      ['gmsh', 'gmsh_pipe_flange.py', 'GMSH · PY'],
      ['inp', 'abaqus_bracket.inp', 'ABAQUS · INP'],
      ['cdb', 'ansys_beam.cdb', 'ANSYS · CDB'],
    ]) {
      await cdp.evalJs(`window.__streamFwb('${key}', '${fname}')`);
      await cdp.evalJs(`new Promise((res, rej) => {
        const t0 = Date.now();
        const poll = () => {
          const badge = document.getElementById('lbl-solver')?.textContent || '';
          const overlayHidden = document.getElementById('status-overlay')?.classList.contains('hidden');
          if (overlayHidden && badge.includes('${expectSolver}')) return res(true);
          if (Date.now() - t0 > 8000) return rej(new Error('Timeout loading ${key}, badge=' + badge));
          setTimeout(poll, 50);
        };
        poll();
      })`);

      // Verify WebGL canvas exists, has non-zero dimensions, and compositor screenshot contains rendered mesh colors
      const canvasRect = await cdp.evalJs(`(async () => {
        const c = document.querySelector('#viewport canvas');
        if (!c) return { ok: false, reason: 'no canvas' };
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const r = c.getBoundingClientRect();
        const gmshVis = getComputedStyle(document.getElementById('gmsh-section')).display !== 'none';
        const qualityVis = getComputedStyle(document.getElementById('quality-section')).display !== 'none';
        return {
          ok: r.width > 100 && r.height > 100,
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          gmshVis,
          qualityVis,
          stats: document.getElementById('lbl-stats')?.textContent,
        };
      })()`);
      assert.ok(canvasRect.ok, `Canvas bounding rect invalid for ${key}: ${JSON.stringify(canvasRect)}`);
      if (key === 'gmsh') {
        assert.equal(canvasRect.gmshVis, true, 'Gmsh Desktop Studio should be visible for Gmsh models');
        assert.equal(canvasRect.qualityVis, true, 'Mesh Quality section should be visible for Gmsh models');
        const gmshStageCheck = await cdp.evalJs(`(() => {
          window.__hostOutbound.length = 0;
          const histBars = document.querySelectorAll('#quality-histogram rect').length;
          const badBtnText = document.getElementById('btn-isolate-bad-q')?.textContent || '';
          const summaryText = document.getElementById('gmsh-quality-summary')?.textContent || '';
          const topoText = document.getElementById('lbl-topo-status')?.textContent || '';
          document.getElementById('btn-gmsh-q-gamma')?.click();
          const selectedAfterGamma = document.getElementById('sel-field')?.value || '';

          const autoRemesh = document.getElementById('chk-gmsh-autoremesh');
          autoRemesh?.click();
          const inpSmooth = document.getElementById('inp-gmsh-smooth');
          inpSmooth.value = '3';
          const chkCurv = document.getElementById('chk-gmsh-curvature');
          chkCurv.checked = true;
          const selOpt = document.getElementById('sel-gmsh-optimize');
          selOpt.value = 'Netgen';
          document.getElementById('btn-gmsh-1d')?.click();
          document.getElementById('btn-gmsh-export')?.click();

          // CAD Entities chip -> inspect CAD surface -> + Phys Surf snippet IPC
          const cadChip = document.querySelector('#gmsh-entities-list button.fw-chip');
          cadChip?.click();
          const cadInspectorOpen = !document.getElementById('gmsh-cad-inspector')?.classList.contains('hidden');
          document.getElementById('btn-cad-add-surf')?.click();
          document.getElementById('btn-gmsh-pick-cad')?.click();
          const pickCadActive = document.getElementById('btn-gmsh-pick-cad')?.classList.contains('active');
          if (pickCadActive) document.getElementById('btn-gmsh-pick-cad')?.click();

          document.getElementById('btn-isolate-bad-q')?.click();
          const worstThreshOn = Boolean(document.getElementById('chk-thresh')?.checked);
          if (worstThreshOn) document.getElementById('chk-thresh')?.click();

          const groupBtn = document.querySelector('#group-chips button.fw-chip[data-group-name]');
          groupBtn?.click();
          const groupName = groupBtn?.getAttribute('data-group-name') || '';
          if (groupName) {
            window.postMessage({ type: 'highlightGroup', name: groupName }, '*');
          }
          return {
            histBars,
            badBtnText,
            worstThreshOn,
            summaryText,
            topoText,
            selectedAfterGamma,
            cadInspectorOpen,
            pickCadActive,
            outbound: window.__hostOutbound.slice(),
            hasActiveChip: !!document.querySelector('#group-chips button.fw-chip.active[data-group-name]'),
          };
        })()`);
        assert.equal(gmshStageCheck.histBars, 10, 'Quality histogram should render 10 bins');
        assert.ok(
          gmshStageCheck.badBtnText.includes('SICN'),
          `Isolate bad button should report SICN status, got: ${gmshStageCheck.badBtnText}`
        );
        assert.equal(gmshStageCheck.worstThreshOn, true, 'Isolate Bad / Worst 15% SICN button must activate Threshold');
        assert.ok(
          gmshStageCheck.summaryText.includes('Gamma min='),
          `Quality summary should report Gamma min, got: ${gmshStageCheck.summaryText}`
        );
        assert.equal(gmshStageCheck.topoText, 'Watertight Closed', `Gmsh solid should be watertight, got: ${gmshStageCheck.topoText}`);
        assert.equal(gmshStageCheck.selectedAfterGamma, 'Quality_Gamma', 'Gamma button should select Quality_Gamma');
        assert.equal(gmshStageCheck.cadInspectorOpen, true, 'CAD Entity chip click should open CAD inspector card');
        assert.equal(gmshStageCheck.pickCadActive, true, 'Pick CAD button should toggle active');
        assert.ok(
          gmshStageCheck.outbound.some((m) => m.type === 'setAutoRemesh' && m.enabled === true),
          'Expected setAutoRemesh outbound message'
        );
        assert.ok(
          gmshStageCheck.outbound.some((m) => m.type === 'revealGroupInSource'),
          'Expected revealGroupInSource outbound message'
        );
        assert.ok(
          gmshStageCheck.outbound.some(
            (m) =>
              m.type === 'requestGmshRemesh' &&
              m.options?.meshDim === 1 &&
              m.options?.smoothSteps === 3 &&
              m.options?.curvatureAdapt === true &&
              m.options?.optimizeMethod === 'Netgen'
          ),
          `Expected requestGmshRemesh with Iteration 1 options, got: ${JSON.stringify(gmshStageCheck.outbound)}`
        );
        assert.ok(
          gmshStageCheck.outbound.some((m) => m.type === 'insertGmshSnippet' && m.snippetType === 'physicalSurface'),
          `Expected insertGmshSnippet outbound message, got: ${JSON.stringify(gmshStageCheck.outbound)}`
        );
        assert.ok(
          gmshStageCheck.outbound.some((m) => m.type === 'requestGmshExport'),
          `Expected requestGmshExport outbound message, got: ${JSON.stringify(gmshStageCheck.outbound)}`
        );
        assert.equal(gmshStageCheck.hasActiveChip, true, 'Group chip should stay active');
      } else {
        assert.equal(canvasRect.gmshVis, false, `Gmsh Desktop Studio must stay hidden for ${key}`);
      }

      if (key === 'inp' || key === 'cdb') {
        assert.equal(canvasRect.qualityVis, true, `Mesh Quality section should be visible for ${key}`);
        const groupCheck = await cdp.evalJs(`(() => {
          const btns = Array.from(document.querySelectorAll('#group-chips button.fw-chip'));
          const infoBadges = Array.from(document.querySelectorAll('#group-chips span.fw-chip.info'));
          if (btns.length < 2) return { ok: false, reason: 'expected >= 2 buttons', btns: btns.length };
          const groupBtns = btns.filter((b) => b.dataset.groupKey);
          const groupBtn = groupBtns[0];
          const secondBtn = groupBtns[1];
          if (!groupBtn) return { ok: false, reason: 'no group button found' };
          groupBtn.click();
          if (secondBtn) secondBtn.click();
          const selectedCount = btns.filter((b) => b.dataset.groupKey && b.classList.contains('active')).length;
          const topoDuringGroup = document.getElementById('lbl-topo-status')?.textContent || '';
          const activeAfterClick = groupBtn.classList.contains('active');
          btns[0].click(); // All (Show Full Mesh)
          const selectedAfterReset = btns.filter((b) => b.dataset.groupKey && b.classList.contains('active')).length;
          let instancedMatch = false;
          if (document.getElementById('lbl-solver')?.textContent?.includes('ABAQUS')) {
            window.postMessage({ type: 'highlightGroup', name: 'WEB_SECTION' }, '*');
            instancedMatch = true;
          }
          return {
            ok: true,
            nodeBtnCount: document.querySelectorAll('#group-chips button.fw-chip.kind-node').length,
            selectedCount,
            topoDuringGroup,
            activeAfterClick,
            selectedAfterReset,
            instancedMatch,
          };
        })()`);
        if (key === 'inp') {
          await cdp.evalJs(`new Promise((r) => setTimeout(r, 40))`);
          const inpActive = await cdp.evalJs(`(() => {
            const active = document.querySelector('#group-chips button.fw-chip.active')?.getAttribute('data-group-name') || '';
            document.querySelector('#group-chips button.fw-chip')?.click(); // reset to All
            return active;
          })()`);
          assert.ok(inpActive.endsWith('WEB_SECTION'), `Expected unprefixed WEB_SECTION highlight to activate instanced chip, got: ${inpActive}`);
        }
        assert.ok(groupCheck.ok, `Group chip check failed for ${key}: ${JSON.stringify(groupCheck)}`);
        assert.ok(groupCheck.selectedCount >= 1, `${key} multi-select group chips should activate 1+ groups, got ${groupCheck.selectedCount}`);
        assert.equal(groupCheck.activeAfterClick, true, `${key} group chip click should set active class`);
        assert.equal(groupCheck.selectedAfterReset, 0, `${key} reset chip should clear selected groups`);
        if (key === 'inp') {
          assert.ok(groupCheck.nodeBtnCount >= 1, 'Abaqus NSET must be selectable multi-select node chip (.kind-node)');
        }
        const bcCheck = await cdp.evalJs(`(() => {
          const barVis = getComputedStyle(document.getElementById('bc-load-bar')).display !== 'none';
          const badge = document.getElementById('bc-load-badge')?.textContent || '';
          const chk = document.getElementById('chk-bc-symbols');
          chk?.click();
          const unchecked = chk?.checked === false;
          chk?.click();
          const rechecked = chk?.checked === true;
          return { barVis, badge, unchecked, rechecked };
        })()`);
        assert.equal(bcCheck.barVis, true, `${key} BC/Load 3D toggle bar should be visible`);
        assert.equal(bcCheck.badge, 'BC: 4 · Load: 2', `${key} BC/Load badge mismatch: ${bcCheck.badge}`);
        assert.equal(bcCheck.unchecked && bcCheck.rechecked, true, 'BC symbols checkbox must toggle cleanly');
      }

      const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
      const pxCheck = samplePngDistinctColors(shot.data, canvasRect);
      assert.ok(
        pxCheck.distinctColors >= 8,
        `WebGL render check failed for ${key} (expected >= 8 distinct mesh/colormap pixels): ${JSON.stringify(pxCheck)}`
      );

      if (key === 'inp' || key === 'cdb') {
        const meshDefaults = await cdp.evalJs(`({
          field: document.getElementById('sel-field')?.value,
          repr: document.getElementById('sel-repr')?.value,
          cmap: document.getElementById('sel-cmap')?.value,
        })`);
        assert.equal(meshDefaults.field, '__solid__', `${key} pure mesh must default to Solid Geometry (__solid__), got ${meshDefaults.field}`);
        assert.equal(meshDefaults.repr, 'surfaceEdges', `${key} must default to surfaceEdges, got ${meshDefaults.repr}`);
        assert.equal(meshDefaults.cmap, 'Blue to Red Rainbow', `${key} must default to Blue to Red Rainbow, got ${meshDefaults.cmap}`);
      }

      if (key === 'vtu') {
        const vtuDefaults = await cdp.evalJs(`({
          field: document.getElementById('sel-field')?.value,
          repr: document.getElementById('sel-repr')?.value,
          cmap: document.getElementById('sel-cmap')?.value,
          stats: document.getElementById('lbl-stats')?.textContent || '',
          smeshRows: Array.from(document.querySelectorAll('#smesh-info-table tr')).map((tr) =>
            Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() || '')
          ),
        })`);
        assert.equal(vtuDefaults.repr, 'surfaceEdges', `VTU must default to surfaceEdges, got ${vtuDefaults.repr}`);
        assert.equal(vtuDefaults.cmap, 'Blue to Red Rainbow', `VTU must default to Blue to Red Rainbow, got ${vtuDefaults.cmap}`);
        assert.notEqual(vtuDefaults.field, '__solid__', 'VTU result must auto-select physical result field');

        // Ground-Truth Fidelity Audit (Gate #11): compare displayed Nodes against raw cantilever_beam.vtu XML header
        const rawVtuXml = fs.readFileSync(path.join(process.cwd(), 'examples', 'cantilever_beam.vtu'), 'utf8');
        const rawPts = Number(/NumberOfPoints="(\d+)"/.exec(rawVtuXml)?.[1] ?? 0);
        const rawCells = Number(/NumberOfCells="(\d+)"/.exec(rawVtuXml)?.[1] ?? 0);
        assert.equal(rawPts, 425, 'Ground truth cantilever_beam.vtu must have 425 nodes');
        assert.ok(
          vtuDefaults.stats.startsWith(`${rawPts.toLocaleString()} pts`),
          `Topbar must display true total nodes (${rawPts}), got: ${vtuDefaults.stats}`
        );
        const smeshMap = Object.fromEntries(vtuDefaults.smeshRows);
        assert.equal(smeshMap['Nodes'], rawPts.toLocaleString(), `SMESH Nodes must equal raw ground truth ${rawPts}, got ${smeshMap['Nodes']}`);
        assert.equal(smeshMap['Surface Nodes'], '290', `SMESH Surface Nodes must report 290 exterior skin nodes, got ${smeshMap['Surface Nodes']}`);
        assert.equal(smeshMap['Volume Elements'], rawCells.toLocaleString(), `SMESH Volume Elements must equal ${rawCells}, got ${smeshMap['Volume Elements']}`);

        // REX lock: verify Surface+Edges actually renders visible mesh edges (pixel diff vs Surface mode)
        await cdp.evalJs(`(() => {
          const sel = document.getElementById('sel-repr');
          sel.value = 'surface';
          sel.dispatchEvent(new Event('change'));
          return true;
        })()`);
        await new Promise((r) => setTimeout(r, 150));
        const shotSurface = await cdp.call('Page.captureScreenshot', { format: 'png' });
        const diffRatio = Buffer.compare(Buffer.from(shot.data, 'base64'), Buffer.from(shotSurface.data, 'base64'));
        assert.notEqual(diffRatio, 0, 'Surface+Edges and Surface screenshots must differ (mesh edges must render visibly)');
        const changedPx = countPngDiffPixels(shot.data, shotSurface.data, canvasRect);
        assert.ok(
          changedPx >= 250,
          `Surface+Edges failed to draw visible mesh edges (only ${changedPx} pixels differed from Surface mode)`
        );
        await cdp.evalJs(`(() => {
          const sel = document.getElementById('sel-repr');
          sel.value = 'surfaceEdges';
          sel.dispatchEvent(new Event('change'));
          return true;
        })()`);
        console.log(`✔ Surface+Edges WebGL edge-visibility pixel diff verified: ${changedPx} edge pixels rendered`);
      }

      console.log(`✔ Chrome WebGL rendered ${fname}: ${canvasRect.stats} (${pxCheck.distinctColors}+ distinct colors)`);
    }

    // Exercise interactive Quality & Threshold controls on CDB scene
    await cdp.evalJs(`(() => {
      document.getElementById('btn-gmsh-q-sicn')?.click();
      document.getElementById('chk-thresh')?.click();
      document.getElementById('chk-thresh')?.click();
      return true;
    })()`);

    // Exercise Calculator, Deform, Glyph3D, Slice, PlotOverLine + Pipeline Browser sync on VTU scene
    await cdp.evalJs(`window.__streamFwb('vtu', 'cantilever_beam.vtu')`);
    await cdp.evalJs(`new Promise((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const badge = document.getElementById('lbl-solver')?.textContent || '';
        const overlayHidden = document.getElementById('status-overlay')?.classList.contains('hidden');
        if (overlayHidden && badge.includes('VTK · VTU')) return res(true);
        if (Date.now() - t0 > 8000) return rej(new Error('Timeout reloading vtu'));
        setTimeout(poll, 50);
      };
      poll();
    })`);
    const postProcCheck = await cdp.evalJs(`(() => {
      const nameInp = document.getElementById('inp-calc-name');
      const exprInp = document.getElementById('inp-calc-expr');
      nameInp.value = 'DispMm';
      exprInp.value = 'mag(DEPL) * 1000';
      document.getElementById('btn-calc-apply')?.click();
      const calcErr = document.getElementById('calc-error')?.textContent || '';
      const selFieldVal = document.getElementById('sel-field')?.value;

      document.getElementById('chk-deform')?.click();
      document.getElementById('chk-glyph')?.click();
      const sel = document.getElementById('sel-slice-mode');
      sel.value = 'slice';
      sel.dispatchEvent(new Event('change'));

      const btnPlot = document.getElementById('btn-plot-line');
      btnPlot?.click();
      const plotBtnActiveOn = btnPlot?.classList.contains('active');
      const drawerHiddenOn = document.getElementById('chart-drawer')?.classList.contains('hidden');
      const polyPts = document.querySelector('#chart-svg polyline')?.getAttribute('points') || '';

      window.__hostOutbound.length = 0;
      document.getElementById('btn-export-csv')?.click();
      document.getElementById('btn-table')?.click();
      document.getElementById('btn-table-csv')?.click();
      document.getElementById('btn-close-table')?.click();
      const csvExports = window.__hostOutbound.filter((m) => m.type === 'saveCsvExport');

      // Toggle PlotOverLine off via Close button and verify #btn-plot-line .active sync
      document.getElementById('btn-close-chart')?.click();
      const plotBtnActiveAfterClose = document.getElementById('btn-plot-line')?.classList.contains('active');

      return {
        calcErr,
        selFieldVal,
        plotBtnActiveOn,
        drawerHiddenOn,
        hasPolyline: polyPts.length > 5,
        plotBtnActiveAfterClose,
        csvExports,
      };
    })()`);
    assert.equal(postProcCheck.calcErr, '', `Calculator error: ${postProcCheck.calcErr}`);
    assert.equal(postProcCheck.selFieldVal, 'DispMm', 'Calculator should select derived DispMm field');
    assert.equal(postProcCheck.plotBtnActiveOn, true, 'Plot Line button should be active');
    assert.equal(postProcCheck.drawerHiddenOn, false, 'Chart drawer should open on Plot Line');
    assert.equal(postProcCheck.hasPolyline, true, 'PlotOverLine SVG should contain polyline points');
    assert.equal(postProcCheck.plotBtnActiveAfterClose, false, 'Closing chart drawer must sync btn-plot-line active class');
    assert.equal(postProcCheck.csvExports.length, 2, `Expected 2 saveCsvExport host IPC messages, got: ${JSON.stringify(postProcCheck.csvExports)}`);
    assert.ok(postProcCheck.csvExports[0].csvContent.startsWith('s,x,y,z,value'));
    assert.ok(postProcCheck.csvExports[1].csvContent.startsWith('rank,'));

    // Verify Stage 1-3 UX upgrades on VTU: Tabs, Focus HUD, CAD shortcuts, ViewCube, Colorbar Bands/Log/Yield, Slice Gizmo, Min/Max Pins, Bookmark, Screenshot, Diagnostics
    const vtuRect = await cdp.evalJs(`(() => {
      const r = document.querySelector('#viewport canvas').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);

    // Stage 1: Tabs, Focus HUD, Shortcuts, Colorbar engineering controls
    const stage1Check = await cdp.evalJs(`(() => {
      document.querySelector('.fw-tab-btn[data-tab="color"]')?.click();
      const filtersHidden = getComputedStyle(document.getElementById('acc-warp')).display === 'none';
      document.querySelector('.fw-tab-btn[data-tab="all"]')?.click();

      document.getElementById('btn-focus-hud')?.click();
      const focusOn = document.getElementById('fw-root')?.classList.contains('focus-hud');
      document.getElementById('btn-exit-focus')?.click();
      const focusOff = !document.getElementById('fw-root')?.classList.contains('focus-hud');

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' }));
      const reprAfterW = document.getElementById('sel-repr')?.value;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f' }));

      const bandsSel = document.getElementById('sel-cmap-bands');
      bandsSel.value = '8';
      bandsSel.dispatchEvent(new Event('change'));
      const scaleSel = document.getElementById('sel-cmap-scale');
      scaleSel.value = 'log10';
      scaleSel.dispatchEvent(new Event('change'));
      const yieldChk = document.getElementById('chk-yield-clamp');
      const yieldLim = document.getElementById('inp-yield-limit');
      yieldLim.value = '5000';
      yieldLim.dispatchEvent(new Event('change'));
      yieldChk.click();
      const cbMaxText = document.getElementById('cb-max')?.textContent || '';

      // Restore smooth linear for subsequent pin/slice checks
      yieldChk.click();
      bandsSel.value = '256';
      bandsSel.dispatchEvent(new Event('change'));
      scaleSel.value = 'linear';
      scaleSel.dispatchEvent(new Event('change'));

      return { filtersHidden, focusOn, focusOff, reprAfterW, cbMaxText };
    })()`);
    assert.equal(stage1Check.filtersHidden, true, 'Switching to Color tab should hide filter accordions');
    assert.equal(stage1Check.focusOn, true, 'Focus HUD should activate .focus-hud');
    assert.equal(stage1Check.focusOff, true, 'Exit Focus pill should restore chrome');
    assert.equal(stage1Check.reprAfterW, 'surface', 'Shortcut W should cycle representation mode');
    assert.ok(stage1Check.cbMaxText.includes('Re'), 'Yield clamp should annotate colorbar max with (Re)');

    // Stage 2: Custom normal Slice Gizmo & Min/Max 3D pins + Measure distance via real CDP clicks
    // Also test REAL mouse clicks (Input.dispatchMouseEvent) on ViewCube +X, -X, +Y, -Y, +Z, -Z, Iso [6]
    // to guard against vtkRenderWindowInteractor setPointerCapture hijacking HUD buttons!
    const viewAngles = ['x', '-x', 'y', '-y', 'z', '-z', 'iso'];
    const viewHashes = {};
    for (const v of viewAngles) {
      const btnRect = await cdp.evalJs(`(() => {
        const el = document.querySelector('#viewcube .cam-preset[data-view="${v}"]');
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`);
      assert.ok(btnRect.w > 5 && btnRect.h > 5, `ViewCube button ${v} has degenerate rect`);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btnRect.x, y: btnRect.y, button: 'none' });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btnRect.x, y: btnRect.y, button: 'left', clickCount: 1 });
      await cdp.evalJs('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
      viewHashes[v] = shot.data.slice(0, 600) + '|' + shot.data.length;
    }
    const distinctAxisViews = new Set(Object.values(viewHashes)).size;
    assert.ok(
      distinctAxisViews >= 4,
      `Expected real mouse clicks on ViewCube +X/-X/+Y/-Y/+Z/-Z/Iso to produce >=4 distinct views, got ${distinctAxisViews}`
    );
    console.log(`✔ Chrome CDP real-mouse ViewCube verified: ${distinctAxisViews} distinct axis renders across 7 buttons.`);

    // Verify simultaneous multi-select of Line + Node topological groups on untagged cantilever_beam.vtu in Chrome
    const vtuGroupCheck = await cdp.evalJs(`(() => {
      const lineBtn = document.querySelector('#group-chips .fw-chip.kind-line[data-group-key]');
      const nodeBtn = document.querySelector('#group-chips .fw-chip.kind-node[data-group-key]');
      if (lineBtn) lineBtn.click();
      if (nodeBtn) nodeBtn.click();
      const summary = document.getElementById('lbl-groups-summary')?.textContent || '';
      const hasReset = Boolean(document.getElementById('btn-groups-all'));
      document.getElementById('btn-groups-all')?.click();
      return {
        hasLine: Boolean(lineBtn),
        hasNode: Boolean(nodeBtn),
        summary,
        hasReset,
      };
    })()`);
    assert.equal(vtuGroupCheck.hasLine && vtuGroupCheck.hasNode, true, `VTU should expose Line+Node chips: ${JSON.stringify(vtuGroupCheck)}`);
    assert.equal(vtuGroupCheck.summary, '2 selected', `Expected 2 simultaneous selected groups on VTU, got ${vtuGroupCheck.summary}`);
    console.log('✔ Chrome WebGL verified multi-select Feature Line + Node groups on VTU.');

    const stage2UiCheck = await cdp.evalJs(`(() => {
      document.getElementById('btn-minmax')?.click();
      const sliceAxis = document.getElementById('sel-slice-axis');
      sliceAxis.value = 'diag';
      sliceAxis.dispatchEvent(new Event('change'));
      const pinMaxVis = !document.getElementById('pin-max')?.classList.contains('hidden');
      const pinMinVis = !document.getElementById('pin-min')?.classList.contains('hidden');
      const pinMaxText = document.getElementById('pin-max')?.textContent || '';

      // Switch slice back off so mesh fills viewport for Measure / Pick-Line CDP clicks
      const sliceMode = document.getElementById('sel-slice-mode');
      sliceMode.value = 'off';
      sliceMode.dispatchEvent(new Event('change'));
      document.querySelector('#viewcube .cam-preset[data-view="iso"]')?.click();
      document.getElementById('btn-reset-cam')?.click();
      document.getElementById('btn-measure')?.click();
      return { pinMaxVis, pinMinVis, pinMaxText };
    })()`);
    assert.equal(stage2UiCheck.pinMaxVis, true, 'Min/Max button should project MAX 3D pin onto viewport');
    assert.equal(stage2UiCheck.pinMinVis, true, 'Min/Max button should project MIN 3D pin onto viewport');
    assert.ok(stage2UiCheck.pinMaxText.startsWith('MAX '), 'MAX pin should render formatted value');

    // Click two points near mesh center via CDP to verify real WebGL 2-point distance measurement
    for (const fracX of [0.46, 0.56]) {
      const mx = Math.round(vtuRect.left + vtuRect.width * fracX);
      const my = Math.round(vtuRect.top + vtuRect.height * 0.5);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, button: 'none' });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx, y: my, button: 'left', clickCount: 1 });
    }
    const measureCardText = await cdp.evalJs(`document.getElementById('measure-card')?.textContent || ''`);
    assert.ok(measureCardText.includes('d ='), `Measure card should compute distance d =, got: ${measureCardText}`);

    // Turn Measure off and verify Picked A->B Plot Over Line via two CDP clicks on the post-drawer viewport rect
    const pickedRect = await cdp.evalJs(`(async () => {
      document.getElementById('btn-measure')?.click();
      document.getElementById('btn-plot-line')?.click();
      const selAxis = document.getElementById('sel-plot-axis');
      selAxis.value = 'picked';
      selAxis.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 80));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = document.querySelector('#viewport canvas').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    for (const fracX of [0.46, 0.56]) {
      const mx = Math.round(pickedRect.left + pickedRect.width * fracX);
      const my = Math.round(pickedRect.top + pickedRect.height * 0.5);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, button: 'none' });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: mx, y: my, button: 'left', clickCount: 1 });
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx, y: my, button: 'left', clickCount: 1 });
    }
    const pickedCheck = await cdp.evalJs(`(() => {
      const title = document.getElementById('chart-title')?.textContent || '';
      const poly = document.querySelector('#chart-svg polyline')?.getAttribute('points') || '';
      return { title, hasPoly: poly.length > 5 };
    })()`);
    assert.ok(pickedCheck.title.includes('picked A → B'), `Expected picked line title, got: ${pickedCheck.title}`);
    assert.equal(pickedCheck.hasPoly, true, 'Picked A->B PlotOverLine should draw SVG polyline');

    // Stage 3: View Bookmark Save/Restore, Report 2x PNG export, and Interactive Diagnostic Card
    const stage3Check = await cdp.evalJs(`(async () => {
      window.__hostOutbound.length = 0;
      document.getElementById('btn-save-view')?.click();
      const saveMsg = window.__hostOutbound.find((m) => m.type === 'saveViewBookmark');

      const selRepr = document.getElementById('sel-repr');
      selRepr.value = 'wireframe';
      selRepr.dispatchEvent(new Event('change'));
      if (saveMsg) {
        window.postMessage({ type: 'applyViewBookmark', json: saveMsg.json }, '*');
        await new Promise((r) => setTimeout(r, 50));
      }

      document.getElementById('btn-shot-report')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const shotMsg = window.__hostOutbound.find((m) => m.type === 'saveScreenshotPng');

      window.__hostOutbound.length = 0;
      document.getElementById('btn-shot-alpha')?.click();
      await new Promise((r) => setTimeout(r, 200));
      const shotAlphaMsg = window.__hostOutbound.find((m) => m.type === 'saveScreenshotPng');
      let alpha2xOk = false;
      if (shotAlphaMsg?.pngBase64?.startsWith('data:image/png;base64,')) {
        const im = new Image();
        await new Promise((r) => { im.onload = r; im.src = shotAlphaMsg.pngBase64; });
        const vpW = document.querySelector('#viewport canvas')?.width || 0;
        const c2 = document.createElement('canvas');
        c2.width = im.width;
        c2.height = im.height;
        const g2 = c2.getContext('2d');
        g2.drawImage(im, 0, 0);
        const cornerA = g2.getImageData(4, 4, 1, 1).data[3];
        const cardRgba = g2.getImageData(Math.max(0, im.width - 60), 40, 1, 1).data;
        alpha2xOk = vpW > 0 && im.width >= vpW * 1.9 && cornerA === 0 && cardRgba[3] > 200 && shotAlphaMsg.suggestedName.includes('transparent_2x.png');
      }

      const selBg = document.getElementById('sel-bg');
      if (selBg) {
        selBg.value = 'invalid_bg';
        selBg.dispatchEvent(new Event('change'));
        selBg.value = 'slate';
        selBg.dispatchEvent(new Event('change'));
      }

      window.postMessage({ type: 'error', message: 'Cannot visualize offline', details: 'job.odb SIMULIA Abaqus' }, '*');
      await new Promise((r) => setTimeout(r, 50));
      const diagTitle = document.querySelector('.fw-diag-card strong')?.textContent || '';
      document.getElementById('btn-diag-env')?.click();
      const envCmd = window.__hostOutbound.find((m) => m.type === 'runHostCommand');

      // Verify invalid bookmark JSON surfaces explicit error instead of silent swallow
      window.postMessage({ type: 'applyViewBookmark', json: '{invalid' }, '*');
      await new Promise((r) => setTimeout(r, 50));
      const invalidBmErr = document.querySelector('.fw-error-box strong')?.textContent || '';

      return {
        hasBookmark: Boolean(saveMsg && JSON.parse(saveMsg.json).version === 1),
        restoredRepr: document.getElementById('sel-repr')?.value,
        hasPng: Boolean(shotMsg && shotMsg.pngBase64.startsWith('data:image/png;base64,')),
        alpha2xOk,
        diagTitle,
        hasEnvCmd: envCmd?.command === 'femWorkbench.checkEnvironments',
        invalidBmErr,
      };
    })()`);
    assert.equal(stage3Check.hasBookmark, true, 'Save View should serialize v1 bookmark');
    assert.equal(stage3Check.restoredRepr, 'surface', 'applyViewBookmark should restore representation mode');
    assert.equal(stage3Check.hasPng, true, 'Report 2x screenshot should emit PNG base64 to host');
    assert.equal(stage3Check.alpha2xOk, true, 'REX v0.1.9: Report 2x (Transparent BG) must emit 2x PNG');
    assert.ok(stage3Check.diagTitle.includes('Abaqus'), `Expected Abaqus diagnostic card, got: ${stage3Check.diagTitle}`);
    assert.equal(stage3Check.hasEnvCmd, true, 'Diagnostic card should trigger Inspect FEM Environments');
    assert.ok(stage3Check.invalidBmErr.includes('Invalid view bookmark'), `Expected bookmark error overlay, got: ${stage3Check.invalidBmErr}`);

    // Iteration 1: Element Shrink, Free Boundary Edges, and Harmonic Modal Warp Animation
    const iter1Check = await cdp.evalJs(`(async () => {
      const rngShrink = document.getElementById('rng-shrink');
      rngShrink.value = '0.75';
      rngShrink.dispatchEvent(new Event('input'));
      const shrinkLabel = document.getElementById('lbl-shrink')?.textContent || '';
      rngShrink.value = '1';
      rngShrink.dispatchEvent(new Event('input'));

      document.getElementById('btn-free-edges')?.click();
      const freeActive = document.getElementById('btn-free-edges')?.classList.contains('active');
      document.getElementById('btn-free-edges')?.click();
      const freeInactive = !document.getElementById('btn-free-edges')?.classList.contains('active');
      const chkOutline = document.getElementById('chk-outline');
      chkOutline?.click();
      const outlineChecked = Boolean(chkOutline?.checked);
      chkOutline?.click();

      const chkHarmonic = document.getElementById('chk-warp-harmonic');
      chkHarmonic?.click();
      const playBtn = document.getElementById('btn-warp-play');
      const playEnabled = !playBtn?.disabled;
      playBtn?.click();
      const playRunningText = playBtn?.textContent || '';
      await new Promise((r) => setTimeout(r, 90));
      playBtn?.click();
      const playStoppedText = playBtn?.textContent || '';
      return { shrinkLabel, freeActive, freeInactive, outlineChecked, playEnabled, playRunningText, playStoppedText };
    })()`);
    assert.equal(iter1Check.shrinkLabel, '0.75', `Shrink label should read 0.75, got: ${iter1Check.shrinkLabel}`);
    assert.equal(iter1Check.freeActive && iter1Check.freeInactive, true, 'Free Edges button should toggle active cleanly');
    assert.equal(iter1Check.outlineChecked, true, 'Outline checkbox should toggle cleanly');
    assert.equal(iter1Check.playEnabled, true, 'Animate Mode button should enable when Warp + Harmonic checked');
    assert.equal(iter1Check.playRunningText, 'Stop Mode', 'Animate Mode should show Stop Mode while running');
    assert.equal(iter1Check.playStoppedText, 'Animate Mode', 'Animate Mode should restore label when stopped');

    // Loops 2 & 3: FWBZ browser DecompressionStream, Table SpreadSheet, Point Over Time, Orbit LOD, and Split Compare (A/B + Diff)
    await cdp.evalJs(`(() => {
      document.getElementById('lbl-filename').textContent = '__loading__';
      document.getElementById('status-overlay').innerHTML = '<div id="status-text">Loading FWBZ...</div>';
      window.__streamFwb('vtu_z', 'cantilever_compressed.vtu');
    })()`);
    await cdp.evalJs(`new Promise((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const fn = document.getElementById('lbl-filename')?.textContent || '';
        const err = document.querySelector('.fw-error-box')?.textContent || '';
        if (err) return rej(new Error('Webview error after FWBZ: ' + err));
        const overlayHidden = document.getElementById('status-overlay')?.classList.contains('hidden');
        if (overlayHidden && fn.includes('cantilever_beam.vtu')) return res(true);
        if (Date.now() - t0 > 8000) return rej(new Error('Timeout decoding FWBZ payload, fn=' + fn));
        setTimeout(poll, 50);
      };
      poll();
    })`);
    const loops23Check = await cdp.evalJs(`(async () => {
      window.__hostOutbound.length = 0;
      document.getElementById('btn-table')?.click();
      const rowCount = document.querySelectorAll('#extreme-table-body tr').length;
      document.querySelector('#extreme-table-body tr')?.click();
      const probeOpenAfterRow = !document.getElementById('probe-card')?.classList.contains('hidden');

      document.getElementById('btn-plot-line')?.click();
      const selAxis = document.getElementById('sel-plot-axis');
      selAxis.value = 'overTime';
      selAxis.dispatchEvent(new Event('change'));
      const timeTitle = document.getElementById('chart-title')?.textContent || '';
      const timeHasPoly = (document.querySelector('#chart-svg polyline')?.getAttribute('points') || '').length > 0;

      const chkLod = document.getElementById('chk-lod');
      chkLod?.click();
      const lodChecked = Boolean(chkLod?.checked);

      document.getElementById('btn-compare')?.click();
      const sentCompareReq = window.__hostOutbound.some((m) => m.type === 'requestCompareFile');
      await window.__streamFwb('vtu', 'compare_beam.vtu', 'compare');
      await new Promise((r) => setTimeout(r, 120));
      const compareVisible = !document.getElementById('compare-pane')?.classList.contains('hidden');
      const hasCompareCanvas = Boolean(document.querySelector('#compare-viewport canvas'));
      const stageRect = document.querySelector('.fw-viewport-stage')?.getBoundingClientRect();
      const compareRect = document.getElementById('compare-pane')?.getBoundingClientRect();
      const primaryStageW = stageRect ? stageRect.width : 0;
      const comparePaneW = compareRect ? compareRect.width : 0;

      const chkDiff = document.getElementById('chk-compare-diff');
      chkDiff?.click();
      const diffTitle = document.getElementById('lbl-compare-title')?.textContent || '';
      document.getElementById('btn-compare-close')?.click();
      const compareClosed = document.getElementById('compare-pane')?.classList.contains('hidden');

      return {
        rowCount,
        probeOpenAfterRow,
        timeTitle,
        timeHasPoly,
        lodChecked,
        sentCompareReq,
        compareVisible,
        hasCompareCanvas,
        primaryStageW,
        comparePaneW,
        diffTitle,
        compareClosed,
      };
    })()`);
    assert.equal(loops23Check.rowCount, 25, `Top-25 table should render 25 rows, got ${loops23Check.rowCount}`);
    assert.equal(loops23Check.probeOpenAfterRow, true, 'Clicking table row should show probe card');
    assert.ok(loops23Check.timeTitle.includes('Over Time'), `Expected Over Time title, got: ${loops23Check.timeTitle}`);
    assert.equal(loops23Check.timeHasPoly, true, 'Point Over Time chart should draw polyline');
    assert.equal(loops23Check.lodChecked, true, 'Orbit LOD checkbox should toggle cleanly');
    assert.equal(loops23Check.sentCompareReq, true, 'Compare button should emit requestCompareFile');
    assert.equal(loops23Check.compareVisible, true, 'Compare pane should become visible on compare stream');
    assert.equal(loops23Check.hasCompareCanvas, true, 'Compare pane should render second WebGL canvas');
    assert.ok(loops23Check.primaryStageW >= 200 && loops23Check.comparePaneW >= 200, `REX v0.1.8: Split Compare must balance Primary (${loops23Check.primaryStageW}px) and Compare (${loops23Check.comparePaneW}px) viewports`);
    assert.ok(loops23Check.diffTitle.includes('Diff (B−A)'), `Diff toggle should compute Diff (B−A), got: ${loops23Check.diffTitle}`);
    assert.equal(loops23Check.compareClosed, true, 'Close Compare button should hide compare pane');

    // P2 Stage: 135k-cell binary VTU rendering with compacted boundary vertices + Lazy multi-step PVD on-demand streaming
    await cdp.evalJs(`(() => {
      document.getElementById('lbl-filename').textContent = '__loading_big__';
      document.getElementById('status-overlay').innerHTML = '<div id="status-text">Loading 135k VTU...</div>';
      window.__streamFwb('bigvtu', 'grid_135k.vtu');
    })()`);
    await cdp.evalJs(`new Promise((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const fn = document.getElementById('lbl-filename')?.textContent || '';
        const err = document.querySelector('.fw-error-box')?.textContent || '';
        if (err) return rej(new Error('Webview error on 135k VTU: ' + err));
        const overlayHidden = document.getElementById('status-overlay')?.classList.contains('hidden');
        if (overlayHidden && fn.includes('grid_135k.vtu')) return res(true);
        if (Date.now() - t0 > 12000) return rej(new Error('Timeout rendering 135k VTU, fn=' + fn));
        setTimeout(poll, 50);
      };
      poll();
    })`);
    const bigRect = await cdp.evalJs(`(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = document.querySelector('#viewport canvas').getBoundingClientRect();
      const smeshRows = Array.from(document.querySelectorAll('#smesh-info-table tr')).map((tr) =>
        Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() || '')
      );
      return { left: r.left, top: r.top, width: r.width, height: r.height, stats: document.getElementById('lbl-stats')?.textContent || '', smeshRows };
    })()`);
    const normStats = bigRect.stats.replace(/[\s,\u00a0\u202f]/g, '');
    assert.ok(normStats.includes('135000vol'), `Expected 135000 vol in stats, got: ${bigRect.stats}`);
    assert.ok(normStats.includes('143106pts'), `Expected true total 143106 pts in stats, got: ${bigRect.stats}`);
    const bigSmesh = Object.fromEntries(bigRect.smeshRows);
    assert.equal((bigSmesh['Nodes'] || '').replace(/[\s,\u00a0\u202f]/g, ''), '143106', `Expected 143106 total Nodes in SMESH table, got ${bigSmesh['Nodes']}`);
    assert.equal((bigSmesh['Surface Nodes'] || '').replace(/[\s,\u00a0\u202f]/g, ''), '15902', `Expected 15902 Surface Nodes in SMESH table, got ${bigSmesh['Surface Nodes']}`);
    const bigShot = await cdp.call('Page.captureScreenshot', { format: 'png' });
    const bigPx = samplePngDistinctColors(bigShot.data, bigRect);
    assert.ok(bigPx.distinctColors >= 8, `135k VTU WebGL render failed: ${JSON.stringify(bigPx)}`);
    console.log(`✔ Chrome WebGL rendered 135k-cell binary VTU: ${bigRect.stats} (${bigPx.distinctColors}+ colors)`);

    // Verify REX compact split-pane layout (800x450): zero topbar stats overlap, zero ViewCube/Colorbar overlap, hidden empty quality box
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 800, height: 450, deviceScaleFactor: 1, mobile: false });
    await cdp.evalJs('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const rexLayout = await cdp.evalJs(`(() => {
      const statsR = document.getElementById('lbl-stats').getBoundingClientRect();
      const actR = document.querySelector('.fw-actions').getBoundingClientRect();
      const vcR = document.getElementById('viewcube').getBoundingClientRect();
      const cb = document.getElementById('colorbar');
      const cbR = cb.getBoundingClientRect();
      const qWrapStyle = getComputedStyle(document.getElementById('quality-metrics-wrap')).display;
      const statsOverlapsActions = !(statsR.right <= actR.left + 1 || statsR.bottom <= actR.top + 1 || actR.right <= statsR.left + 1 || actR.bottom <= statsR.top + 1);
      const cbHidden = cb.classList.contains('hidden') || cbR.height === 0;
      const cbOverlapsViewcube = !cbHidden && !(cbR.top >= vcR.bottom - 1 || cbR.bottom <= vcR.top + 1 || cbR.right <= vcR.left + 1 || cbR.left >= vcR.right - 1);
      return { statsOverlapsActions, cbOverlapsViewcube, qWrapStyle, statsR, actR, vcR, cbR };
    })()`);
    assert.equal(rexLayout.statsOverlapsActions, false, `Stats overlaps topbar actions at 800x450: ${JSON.stringify(rexLayout)}`);
    assert.equal(rexLayout.cbOverlapsViewcube, false, `Colorbar overlaps ViewCube at 800x450: ${JSON.stringify(rexLayout)}`);
    assert.equal(rexLayout.qWrapStyle, 'none', `Expected empty quality metrics wrap hidden on VTU, got display=${rexLayout.qWrapStyle}`);
    console.log('✔ Chrome 800x450 compact layout verified: 0 topbar/colorbar overlaps and hidden empty quality pane.');
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    // Verify lazy PVD 3-step streaming on demand
    await cdp.evalJs(`(() => {
      document.getElementById('lbl-filename').textContent = '__loading_pvd__';
      document.getElementById('status-overlay').innerHTML = '<div id="status-text">Loading Lazy PVD...</div>';
      window.__streamFwb('pvd_manifest', 'transient_series.pvd');
    })()`);
    await cdp.evalJs(`new Promise((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const fn = document.getElementById('lbl-filename')?.textContent || '';
        const overlayHidden = document.getElementById('status-overlay')?.classList.contains('hidden');
        if (overlayHidden && fn.includes('transient_series.pvd')) return res(true);
        if (Date.now() - t0 > 8000) return rej(new Error('Timeout loading lazy PVD, fn=' + fn));
        setTimeout(poll, 50);
      };
      poll();
    })`);
    const lazyCheck = await cdp.evalJs(`(async () => {
      window.__hostOutbound.length = 0;
      const slider = document.getElementById('rng-step');
      slider.value = '2';
      slider.dispatchEvent(new Event('input'));
      const loadingLabel = document.getElementById('lbl-time')?.textContent || '';
      const reqMsg = window.__hostOutbound.find((m) => m.type === 'requestTimestep');
      await window.__streamFwb('pvd_step2', 'transient_series.pvd', 'timestep', 2);
      await new Promise((r) => setTimeout(r, 80));
      const settledLabel = document.getElementById('lbl-time')?.textContent || '';
      return { loadingLabel, reqStep: reqMsg?.timestepIndex, settledLabel };
    })()`);
    assert.ok(lazyCheck.loadingLabel.includes('[Loading...]'), `Expected deferred step loading indicator, got: ${lazyCheck.loadingLabel}`);
    assert.equal(lazyCheck.reqStep, 2, `Expected requestTimestep(2), got: ${lazyCheck.reqStep}`);
    assert.equal(lazyCheck.settledLabel.includes('[Loading...]'), false, `Lazy step 2 label did not clear [Loading...]: ${lazyCheck.settledLabel}`);
    assert.ok(lazyCheck.settledLabel.includes('(3/3)'), `Expected step (3/3) label, got: ${lazyCheck.settledLabel}`);
    console.log(`✔ Chrome WebGL verified lazy multi-step PVD streaming: ${lazyCheck.settledLabel}`);

    assert.equal(cdp.consoleErrors.length, 0, `Console errors: ${cdp.consoleErrors.join('; ')}`);
    assert.equal(cdp.exceptions.length, 0, `Uncaught exceptions: ${cdp.exceptions.join('; ')}`);
    console.log('✔ Chrome WebGL E2E passed with 0 console errors and 0 uncaught exceptions.');

    // Verify VDI WebGL-disabled mode: card persists after loadComplete & buttons cause 0 crashes
    await cdp.call('Page.navigate', { url: `${pageUrl}?nowebgl=1` });
    const waitNoWebgl = Date.now();
    while (Date.now() - waitNoWebgl < 10000) {
      try {
        const hasCard = await cdp.evalJs(`Boolean(document.querySelector('.fw-diag-card'))`);
        if (hasCard) break;
      } catch {
        // Navigation settling
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    await cdp.evalJs(`window.__streamFwb('vtu', 'cantilever_beam.vtu')`);
    await cdp.evalJs(`new Promise((res, rej) => {
      const t0 = Date.now();
      const poll = () => {
        const fn = document.getElementById('lbl-filename')?.textContent || '';
        if (fn.includes('cantilever_beam.vtu')) return res(true);
        if (Date.now() - t0 > 8000) return rej(new Error('VDI VTU metadata timeout'));
        setTimeout(poll, 50);
      };
      poll();
    })`);
    const vdiCheck = await cdp.evalJs(`(() => {
      document.getElementById('btn-toggle-sidebar')?.click();
      document.getElementById('btn-reset-cam')?.click();
      document.getElementById('btn-focus-hud')?.click();
      document.querySelector('.cam-preset[data-view="x"]')?.click();
      const ov = document.getElementById('status-overlay');
      const card = ov?.querySelector('.fw-diag-card');
      return {
        hidden: ov?.classList.contains('hidden') ?? true,
        cardText: card?.textContent || '',
      };
    })()`);
    assert.equal(vdiCheck.hidden, false, 'WebGL diagnostic card was hidden after VTU load');
    assert.ok(vdiCheck.cardText.includes('WebGL 3D Context Unavailable'), `Expected WebGL title, got: ${vdiCheck.cardText}`);
    assert.ok(vdiCheck.cardText.includes('--use-angle=swiftshader'), 'Expected SwiftShader command in VDI card');
    assert.equal(cdp.consoleErrors.length, 0, `VDI mode console errors: ${cdp.consoleErrors.join('; ')}`);
    assert.equal(cdp.exceptions.length, 0, `VDI mode uncaught exceptions: ${cdp.exceptions.join('; ')}`);
    console.log('✔ Chrome VDI WebGL-disabled mode verified: card persisted & 0 crashes across UI clicks.');

    cdp.ws.close();
  } finally {
    chrome.kill('SIGKILL');
    await new Promise((r) => chrome.once('exit', r));
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Ignore macOS temp dir cleanup race
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
