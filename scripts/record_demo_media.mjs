import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allocateEphemeralPort,
  findProjectPython,
  findVsCodeExecutable,
} from '../test/vsCodeLauncherHelper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function findPillowPython() {
  for (const py of ['/opt/anaconda3/bin/python', findProjectPython(repoRoot), 'python3'].filter(Boolean)) {
    try {
      execFileSync(py, ['-c', 'import PIL'], { stdio: 'ignore' });
      return py;
    } catch {
      // Try next
    }
  }
  return null;
}

function findChrome() {
  for (const c of [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ]) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function renderVideoPoster(posterBasePng, outPosterPng) {
  const chromePath = findChrome();
  if (!chromePath) return;
  const imgB64 = fs.readFileSync(posterBasePng).toString('base64');
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="margin:0;padding:0;overflow:hidden;background:#0b1220;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
    <div style="position:relative;width:960px;height:570px;overflow:hidden;">
      <img src="data:image/png;base64,${imgB64}" style="width:960px;height:570px;object-fit:cover;filter:brightness(0.86);" />
      <div style="position:absolute;inset:0;background:radial-gradient(circle at center, rgba(15,23,42,0.18), rgba(11,18,32,0.58));display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;">
        <div style="width:78px;height:78px;border-radius:999px;background:rgba(59,130,246,0.92);box-shadow:0 12px 32px rgba(0,0,0,0.45),0 0 0 6px rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;">
          <div style="width:0;height:0;margin-left:6px;border-top:16px solid transparent;border-bottom:16px solid transparent;border-left:28px solid #fff;"></div>
        </div>
        <div style="padding:8px 18px;border-radius:999px;background:rgba(15,23,42,0.90);border:1px solid rgba(148,163,184,0.35);color:#f8fafc;font-size:15px;font-weight:600;letter-spacing:0.2px;">
          Watch Full HD Demo Video (MP4) — 3D Viewer · Gmsh Studio · Code_Aster · FEniCSx
        </div>
      </div>
    </div>
  </body></html>`;

  const srv = http.createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html, 'utf8');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-poster-'));
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${ud}`,
      '--window-size=960,570',
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('Chrome DevTools timeout')), 10000);
      chrome.stderr.on('data', (c) => {
        buf += c.toString();
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(t);
          resolve(m[1]);
        }
      });
    });
    const host = wsUrl.replace(/^ws:\/\//, '').split('/')[0];
    const pages = await (await fetch(`http://${host}/json/list`)).json();
    const ws = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    const send = (id, method, params = {}) =>
      new Promise((resolve) => {
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            resolve(msg.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });
    await send(1, 'Emulation.setDeviceMetricsOverride', { width: 960, height: 570, deviceScaleFactor: 1, mobile: false });
    await new Promise((r) => setTimeout(r, 250));
    const shot = await send(2, 'Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPosterPng, Buffer.from(shot.data, 'base64'));
    ws.close();
  } finally {
    chrome.kill('SIGKILL');
    srv.close();
    try {
      fs.rmSync(ud, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
}

async function main() {
  const exe = findVsCodeExecutable();
  if (!exe) throw new Error('VS Code executable not found.');
  const pyExe = findProjectPython(repoRoot);
  const pilPy = findPillowPython();
  const cdpPort = await allocateEphemeralPort();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-demo-rec-'));
  const wsDir = path.join(tempRoot, 'ws');
  const framesDir = path.join(tempRoot, 'frames');
  const mp4FramesDir = path.join(tempRoot, 'mp4_frames');
  const userDataDir = path.join(tempRoot, 'user-data');
  const extDir = path.join(tempRoot, 'extensions');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(framesDir, { recursive: true });
  fs.mkdirSync(mp4FramesDir, { recursive: true });
  fs.mkdirSync(path.join(userDataDir, 'User'), { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });

  for (const f of fs.readdirSync(path.join(repoRoot, 'examples'))) {
    if (f.startsWith('._')) continue;
    const src = path.join(repoRoot, 'examples', f);
    if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(wsDir, f));
  }
  const vtuSrc = path.join(wsDir, 'cantilever_beam.vtu');
  for (const step of ['step0.vtu', 'step1.vtu', 'step2.vtu']) fs.copyFileSync(vtuSrc, path.join(wsDir, step));
  fs.writeFileSync(
    path.join(wsDir, 'series_test.pvd'),
    `<?xml version="1.0"?>\n<VTKFile type="Collection" version="0.1">\n  <Collection>\n    <DataSet timestep="0.0" file="step0.vtu"/>\n    <DataSet timestep="0.5" file="step1.vtu"/>\n    <DataSet timestep="1.0" file="step2.vtu"/>\n  </Collection>\n</VTKFile>\n`
  );

  // If resultats.rmed is not in examples, reuse Docker Code_Aster cleanly if cached locally or skip silently
  fs.writeFileSync(
    path.join(userDataDir, 'User', 'settings.json'),
    JSON.stringify(
      {
        ...(pyExe ? { 'femWorkbench.pythonPath': pyExe } : {}),
        'femWorkbench.autoOpenResults': false,
        'security.workspace.trust.enabled': false,
        'workbench.startupEditor': 'none',
        'chat.commandCenter.enabled': false,
      },
      null,
      2
    )
  );

  const proc = spawn(
    exe,
    [
      wsDir,
      `--extensionDevelopmentPath=${repoRoot}`,
      `--extensionTestsPath=${path.join(repoRoot, 'scripts', 'demoRecorderSuite.js')}`,
      `--user-data-dir=${userDataDir}`,
      `--extensions-dir=${extDir}`,
      '--disable-extensions',
      '--new-window',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      '--no-sandbox',
      `--remote-debugging-port=${cdpPort}`,
      '--window-size=1280,760',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        FEM_CDP_PORT: String(cdpPort),
        FEM_WS_DIR: wsDir,
        FEM_SHOTS_DIR: path.join(repoRoot, 'media', 'screenshots'),
        FEM_FRAMES_DIR: framesDir,
      },
    }
  );

  const exitCode = await new Promise((resolve) => proc.on('exit', (c) => resolve(c ?? 1)));
  if (exitCode !== 0) {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    process.exit(exitCode);
  }

  // Generate compact animated GIF via Pillow + Full HD MP4 via Swift AVFoundation
  const shotsDir = path.join(repoRoot, 'media', 'screenshots');
  const demoGif = path.join(repoRoot, 'media', 'demo.gif');
  const demoMp4 = path.join(repoRoot, 'media', 'demo.mp4');

  const manifest = JSON.parse(fs.readFileSync(path.join(framesDir, 'manifest.json'), 'utf8'));
  // Expand frame holds cleanly at 6 fps (167 ms per step; multi-step holds look crisp & cinematic)
  let seqIdx = 0;
  for (const item of manifest) {
    const srcFrame = path.join(framesDir, item.file);
    const repeat = item.holdFrames ?? 1;
    for (let r = 0; r < repeat; r++) {
      fs.copyFileSync(srcFrame, path.join(mp4FramesDir, `seq_${String(seqIdx++).padStart(4, '0')}.png`));
    }
  }

  if (pilPy) {
    execFileSync(
      pilPy,
      [
        '-c',
        [
          'import json, os, sys',
          'from PIL import Image',
          'frames_dir, out_gif = sys.argv[1], sys.argv[2]',
          'manifest = json.load(open(os.path.join(frames_dir, "manifest.json")))',
          'imgs, durs = [], []',
          'for item in manifest:',
          '    im = Image.open(os.path.join(frames_dir, item["file"])).convert("RGB").resize((840, 498), Image.Resampling.LANCZOS)',
          '    imgs.append(im.quantize(colors=128, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG))',
          '    durs.append(int(item.get("holdMs", 180)))',
          'imgs[0].save(out_gif, save_all=True, append_images=imgs[1:], duration=durs, loop=0, optimize=True)',
          'print(f"Encoded GIF: {out_gif} ({os.path.getsize(out_gif)/1024:.1f} KB, {len(imgs)} steps)")',
        ].join('\n'),
        framesDir,
        demoGif,
      ],
      { stdio: 'inherit' }
    );
  }

  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/swift')) {
    execFileSync(
      '/usr/bin/swift',
      [path.join(repoRoot, 'scripts', 'frames_to_mp4.swift'), mp4FramesDir, demoMp4, '6'],
      { stdio: 'inherit' }
    );
  }

  await renderVideoPoster(path.join(shotsDir, 'vtu_postproc.png'), path.join(shotsDir, 'video_poster.png'));
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
