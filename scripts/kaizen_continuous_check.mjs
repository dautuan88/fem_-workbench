#!/usr/bin/env node
/**
 * Autonomous Kaizen Post-Release & Pre-Release Continuous Verification Script.
 *
 * Usage:
 *   node scripts/kaizen_continuous_check.mjs [--install] [--require-solvers] [--skip-static] [--loop] [--interval=600]
 *   npm run test:kaizen
 *
 * Checks Marketplace latest validated version (REST gallery API <= 15s), enforces strict
 * installed-vs-repo version parity before setting FEM_USE_INSTALLED=1, executes bounded <= 150s
 * static/unit/Chrome/matrix/smoke/live-VS-Code suites, and exits non-zero on any REX failure.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const extId = 'dautuan88.fem-workbench';
const STEP_TIMEOUT_MS = 150_000;
const LIVE_SOLVER_TIMEOUT_MS = 250_000;
const FETCH_TIMEOUT_MS = 15_000;

const args = new Set(process.argv.slice(2));
const autoInstall = args.has('--install') || args.has('--sync-marketplace');
const requireSolvers = args.has('--require-solvers');
const skipStatic = args.has('--skip-static');
const loopMode = args.has('--loop');
const intervalArg = process.argv.find((a) => a.startsWith('--interval='));
const intervalSec = Math.max(30, Number(intervalArg ? intervalArg.split('=')[1] : '600') || 600);
const maxSweepArg = process.argv.find((a) => a.startsWith('--max-sweep-sec='));
const MAX_SWEEP_MS =
  Math.max(60, Number(maxSweepArg ? maxSweepArg.split('=')[1] : requireSolvers ? '360' : '270') || 270) * 1000;

function npmBin() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function codeBin() {
  return process.platform === 'win32' ? 'code.cmd' : 'code';
}

function findPython() {
  const candidates = [
    path.join(repoRoot, '.venv', 'bin', 'python'),
    path.join(repoRoot, '.venv', 'Scripts', 'python.exe'),
    process.platform === 'win32' ? 'python' : 'python3',
  ];
  for (const c of candidates) {
    if (!path.isAbsolute(c) || fs.existsSync(c)) return c;
  }
  return 'python3';
}

async function queryMarketplaceLatest() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Marketplace fetch timed out after ${FETCH_TIMEOUT_MS}ms`)), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch('https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json;api-version=7.1-preview.1',
      },
      body: JSON.stringify({
        filters: [{ criteria: [{ filterType: 7, value: extId }] }],
        flags: 1,
      }),
    });
    if (!resp.ok) throw new Error(`Marketplace HTTP ${resp.status}`);
    const data = await resp.json();
    const ver = data?.results?.[0]?.extensions?.[0]?.versions?.[0];
    return {
      version: ver?.version || null,
      flags: ver?.flags || null,
      lastUpdated: ver?.lastUpdated || null,
    };
  } finally {
    clearTimeout(timer);
  }
}

function getInstalledVersion() {
  const out = execFileSync(codeBin(), ['--list-extensions', '--show-versions'], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
    shell: process.platform === 'win32',
  });
  const line = out.split(/\r?\n/).find((ln) => ln.toLowerCase().startsWith(extId.toLowerCase() + '@'));
  return line ? line.split('@')[1].trim() : null;
}

function runStep(label, cmd, cmdArgs, extraEnv = {}, timeoutMs = STEP_TIMEOUT_MS, sweepDeadlineMs = Infinity) {
  const remainingMs = sweepDeadlineMs - Date.now();
  if (remainingMs <= 1000) {
    throw new Error(`[KAIZEN] Global sweep timeout (${Math.round(MAX_SWEEP_MS / 1000)}s) exceeded before '${label}'`);
  }
  const effectiveTimeoutMs = Math.min(timeoutMs, Math.max(5_000, Math.floor(remainingMs)));
  console.log(`\n[KAIZEN] >>> ${label} (watchdog=${Math.round(effectiveTimeoutMs / 1000)}s)`);
  execFileSync(cmd, cmdArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    timeout: effectiveTimeoutMs,
    killSignal: 'SIGKILL',
    shell: process.platform === 'win32' && (cmd.endsWith('.cmd') || cmd === 'npm.cmd' || cmd === 'code.cmd'),
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...extraEnv },
  });
}

async function runOneSweep(passNo) {
  const sweepDeadlineMs = Date.now() + MAX_SWEEP_MS;
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  let mpInfo = { version: null, flags: null, lastUpdated: null };
  try {
    mpInfo = await queryMarketplaceLatest();
  } catch (err) {
    console.warn(`[KAIZEN] Marketplace query warning (continuing with local repo/install check): ${String(err)}`);
  }

  let installed = null;
  try {
    installed = getInstalledVersion();
  } catch (err) {
    console.warn(`[KAIZEN] Could not query installed extensions: ${String(err)}`);
  }

  console.log(
    `[KAIZEN] Pass #${passNo} | repo=${pkg.version} | marketplace=${mpInfo.version || 'offline'}(${mpInfo.flags || '?'}) | installed=${installed || 'none'}`
  );

  if (autoInstall) {
    if (!mpInfo.version || mpInfo.flags !== 'validated') {
      throw new Error(`Marketplace latest validated version unavailable: ${JSON.stringify(mpInfo)}`);
    }
    if (mpInfo.version !== pkg.version) {
      throw new Error(
        `Marketplace validated=${mpInfo.version} does not match repo=${pkg.version}; publish & validate ${pkg.version} before running --install post-release sweep.`
      );
    }
    if (installed !== mpInfo.version) {
      runStep(
        `Installing Marketplace ${extId}@${mpInfo.version}`,
        codeBin(),
        ['--install-extension', extId, '--force'],
        {},
        STEP_TIMEOUT_MS,
        sweepDeadlineMs
      );
      installed = getInstalledVersion();
      if (installed !== mpInfo.version) {
        throw new Error(`Expected installed version ${mpInfo.version}, got ${installed}`);
      }
    }
  }

  const py = findPython();
  if (!skipStatic) {
    runStep('Typecheck', npmBin(), ['run', 'check-types'], {}, STEP_TIMEOUT_MS, sweepDeadlineMs);
    runStep('Production bundle', npmBin(), ['run', 'build'], {}, STEP_TIMEOUT_MS, sweepDeadlineMs);
    runStep('TS unit tests', npmBin(), ['run', 'test:ts'], {}, STEP_TIMEOUT_MS, sweepDeadlineMs);
    runStep('Python pytest suite', npmBin(), ['run', 'test:py'], {}, STEP_TIMEOUT_MS, sweepDeadlineMs);
    runStep('Chrome WebGL E2E', npmBin(), ['run', 'test:e2e'], {}, STEP_TIMEOUT_MS, sweepDeadlineMs);
    runStep(
      'Capability Matrix audit',
      py,
      ['scripts/verify_capability_matrix.py'],
      { PYTHONPATH: path.join(repoRoot, 'python') },
      STEP_TIMEOUT_MS,
      sweepDeadlineMs
    );
    runStep(
      'Large-Mesh smoke benchmark',
      py,
      ['scripts/benchmark_large_mesh.py', '--smoke'],
      { PYTHONPATH: path.join(repoRoot, 'python') },
      STEP_TIMEOUT_MS,
      sweepDeadlineMs
    );
  }

  const matchesRepo = Boolean(installed && installed === pkg.version);
  if (installed && !matchesRepo) {
    console.log(
      `[KAIZEN] Installed Marketplace version (${installed}) differs from repo (${pkg.version}); testing local workspace repo instead of stale install.`
    );
  }

  const liveEnv = {};
  if (matchesRepo) {
    liveEnv.FEM_USE_INSTALLED = '1';
    liveEnv.FEM_EXPECTED_VERSION = installed;
  }
  if (!process.env.FEM_VERIFY_PUBLIC_MEDIA) {
    liveEnv.FEM_VERIFY_PUBLIC_MEDIA = '1';
  }
  if (requireSolvers && !process.env.FEM_REQUIRE_LIVE_SOLVERS) {
    liveEnv.FEM_REQUIRE_LIVE_SOLVERS = '1';
  }

  runStep(
    matchesRepo
      ? `Live VS Code All-Buttons Suite (installed ${installed})`
      : `Live VS Code All-Buttons Suite (workspace dev ${pkg.version})`,
    npmBin(),
    ['run', 'test:live-vscode'],
    liveEnv,
    requireSolvers ? LIVE_SOLVER_TIMEOUT_MS : STEP_TIMEOUT_MS,
    sweepDeadlineMs
  );
  console.log(`\n[KAIZEN] PASS #${passNo} completed cleanly.`);
}

let passNo = 1;
do {
  await runOneSweep(passNo++);
  if (!loopMode) break;
  console.log(`[KAIZEN] Sleeping ${intervalSec}s before next continuous Kaizen sweep...`);
  await new Promise((r) => setTimeout(r, intervalSec * 1000));
} while (true);
