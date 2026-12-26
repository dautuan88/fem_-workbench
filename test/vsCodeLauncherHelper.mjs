import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

export function findVsCodeExecutable() {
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
  for (const c of ['/usr/bin/code', '/usr/share/code/code', '/snap/bin/code']) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function findProjectPython(repoRoot) {
  const candidates =
    process.platform === 'win32'
      ? [path.join(repoRoot, '.venv', 'Scripts', 'python.exe'), 'python']
      : [path.join(repoRoot, '.venv', 'bin', 'python'), 'python3', 'python'];
  for (const c of candidates) {
    if (c.includes(path.sep)) {
      if (fs.existsSync(c)) return c;
    } else {
      try {
        execFileSync(c, ['--version'], { stdio: 'ignore' });
        return c;
      } catch {
        // Try next
      }
    }
  }
  return null;
}

export function parseExtensionSemver(dirName, publisherDotName = 'dautuan88.fem-workbench') {
  const prefix = `${publisherDotName}-`;
  if (!dirName.startsWith(prefix)) return null;
  const suffix = dirName.slice(prefix.length);
  const m = suffix.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    dirName,
    raw: suffix,
    base: `${m[1]}.${m[2]}.${m[3]}`,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || '',
  };
}

export function compareExtensionSemverDesc(aName, bName, publisherDotName = 'dautuan88.fem-workbench') {
  const a = parseExtensionSemver(aName, publisherDotName);
  const b = parseExtensionSemver(bName, publisherDotName);
  if (a && b) {
    if (b.major !== a.major) return b.major - a.major;
    if (b.minor !== a.minor) return b.minor - a.minor;
    if (b.patch !== a.patch) return b.patch - a.patch;
    // Stable release ranks ahead of prerelease/platform suffix when base versions tie
    if (!a.prerelease && b.prerelease) return -1;
    if (a.prerelease && !b.prerelease) return 1;
    return b.prerelease.localeCompare(a.prerelease);
  }
  if (a && !b) return -1;
  if (!a && b) return 1;
  return bName.localeCompare(aName);
}

export function selectInstalledExtensionDir(dirNames, publisherDotName = 'dautuan88.fem-workbench', expectedVersion = '') {
  const prefix = `${publisherDotName}-`;
  const matching = dirNames.filter((name) => name.startsWith(prefix));
  if (expectedVersion) {
    const exact = matching.find((name) => name === `${prefix}${expectedVersion}`);
    if (exact) return exact;
    const baseMatch = matching
      .filter((name) => parseExtensionSemver(name, publisherDotName)?.base === expectedVersion)
      .sort((a, b) => compareExtensionSemverDesc(a, b, publisherDotName));
    return baseMatch[0] || null;
  }
  matching.sort((a, b) => compareExtensionSemverDesc(a, b, publisherDotName));
  return matching[0] || null;
}

export function findInstalledExtensionDir(publisherDotName = 'dautuan88.fem-workbench', expectedVersion = '') {
  const extRoot = path.join(os.homedir(), '.vscode', 'extensions');
  if (!fs.existsSync(extRoot)) return null;
  const dirNames = fs
    .readdirSync(extRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const chosen = selectInstalledExtensionDir(dirNames, publisherDotName, expectedVersion);
  return chosen ? path.join(extRoot, chosen) : null;
}

export function allocateEphemeralPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9335;
      srv.close(() => resolve(port));
    });
  });
}
