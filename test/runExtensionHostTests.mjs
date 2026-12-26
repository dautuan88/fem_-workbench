import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function findVsCodeExecutable() {
  if (process.env.VSCODE_EXECUTABLE_PATH && fs.existsSync(process.env.VSCODE_EXECUTABLE_PATH)) {
    return process.env.VSCODE_EXECUTABLE_PATH;
  }
  if (process.platform === 'darwin') {
    for (const candidate of [
      '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
      '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  if (process.platform === 'win32') {
    const winCandidates = [
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    ].filter(Boolean);
    for (const c of winCandidates) {
      if (fs.existsSync(c)) return c;
    }
    try {
      const out = execFileSync('where', ['code.cmd'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const first = out.split(/\r?\n/)[0]?.trim();
      if (first) {
        const codeExe = path.resolve(path.dirname(first), '..', 'Code.exe');
        if (fs.existsSync(codeExe)) return codeExe;
      }
    } catch {
      // Fall through
    }
  }
  const candidates = ['/usr/bin/code', '/usr/share/code/code', '/snap/bin/code'];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function main() {
  const exe = findVsCodeExecutable();
  if (!exe) {
    console.error('VS Code executable not found. Install VS Code or set VSCODE_EXECUTABLE_PATH.');
    process.exit(1);
  }

  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fwb-vscode-test-'));
  const userDataDir = path.join(testDir, 'user-data');
  const extDir = path.join(testDir, 'extensions');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(extDir, { recursive: true });

  const args = [
    path.join(repoRoot, 'examples'),
    `--extensionDevelopmentPath=${repoRoot}`,
    `--extensionTestsPath=${path.join(repoRoot, 'test', 'suite', 'extensionHost.test.js')}`,
    `--user-data-dir=${userDataDir}`,
    `--extensions-dir=${extDir}`,
    '--disable-extensions',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-workspace-trust',
    '--no-sandbox',
  ];

  const child = spawn(exe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => {
    const text = d.toString();
    stdout += text;
    process.stdout.write(text);
  });
  child.stderr.on('data', (d) => {
    const text = d.toString();
    stderr += text;
  });

  const timeout = setTimeout(() => {
    child.kill('SIGKILL');
  }, 45_000);

  const code = await new Promise((resolve) => {
    child.on('exit', (exitCode) => resolve(exitCode ?? 1));
  });
  clearTimeout(timeout);

  try {
    fs.rmSync(testDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Ignore macOS temp cleanup lock
  }

  if (code !== 0) {
    console.error(`VS Code Extension Host exited with code ${code}\n${stderr}\n${stdout}`);
    process.exit(code);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
