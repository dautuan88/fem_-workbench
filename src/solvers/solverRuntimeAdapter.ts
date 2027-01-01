import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { resolveDefaultDockerPlatform } from './onboardingHelpers.js';

const execFileAsync = promisify(execFile);

export type ContainerEngine = 'docker' | 'podman';
export type SingularityEngine = 'apptainer' | 'singularity';
export type SolverRuntimeKind = 'native' | 'singularity' | 'docker' | 'podman' | 'custom-template';
export type ContainerSolverKind = 'code_aster' | 'salome' | 'fenicsx';

export interface LocalContainerImage {
  ref: string;
  repository: string;
  tag: string;
  size: string;
}

export interface ResolvedSolverCommand {
  runtimeKind: SolverRuntimeKind;
  label: string;
  executable: string;
  args: string[];
  /** When set, execute as a full shell command line (e.g. `module load ... && ...` or `wsl ...`). */
  shellCommandLine?: string;
}

export interface CommandTemplateContext {
  file: string;
  stem: string;
  dir: string;
  ranks?: number;
}

export interface RuntimeProbes {
  commandExists: (cmd: string) => Promise<boolean>;
  /** Optional resolver returning an absolute path when a binary lives outside VS Code's GUI PATH. */
  resolveCommand?: (cmd: string) => Promise<string | null>;
  fileExists: (filePath: string) => Promise<boolean>;
  detectSingularityEngine: () => Promise<SingularityEngine | null>;
  detectContainerEngine: () => Promise<ContainerEngine | null>;
  containerImageExists: (engine: ContainerEngine, imageTag: string) => Promise<boolean>;
  listContainerImages?: (engine: ContainerEngine) => Promise<LocalContainerImage[]>;
}

export function toWslPath(hostDir: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(hostDir);
  if (!m) return hostDir.replace(/\\/g, '/');
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
}

export function isCustomCommandTemplate(spec: string): boolean {
  return /\{(?:file|stem|dir|wslDir|ranks)\}/.test(spec);
}

function isInsideQuotes(template: string, offset: number): boolean {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < offset; i++) {
    const ch = template[i];
    if (ch === '\\' && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
  }
  return inSingle || inDouble;
}

function quoteTemplateValueIfNeeded(value: string, template: string, matchOffset: number): string {
  if (!/\s/.test(value)) return value;
  if (isInsideQuotes(template, matchOffset)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

export function expandCommandTemplate(template: string, ctx: CommandTemplateContext): string {
  const wslDir = toWslPath(ctx.dir);
  const ranksStr = String(ctx.ranks ?? 1);
  return template.replace(/\{(file|stem|dir|wslDir|ranks)\}/g, (_match, key: string, offset: number) => {
    if (key === 'ranks') return ranksStr;
    const raw =
      key === 'file' ? ctx.file : key === 'stem' ? ctx.stem : key === 'dir' ? ctx.dir : wslDir;
    return quoteTemplateValueIfNeeded(raw, template, offset);
  });
}

export function buildSingularityCommand(
  engine: SingularityEngine,
  sifPath: string,
  workDir: string,
  innerArgs: string[],
  executableOverride?: string
): ResolvedSolverCommand {
  return {
    runtimeKind: 'singularity',
    label: `${engine} (${path.basename(sifPath)})`,
    executable: executableOverride || engine,
    args: ['exec', '--cleanenv', '--bind', `${workDir}:/work`, '--pwd', '/work', sifPath, ...innerArgs],
  };
}

/**
 * Validate a Docker/Podman image reference (rejects whitespace and leading `-` flag injection).
 */
export function isValidContainerImageTag(imageTag: string): boolean {
  const trimmed = imageTag.trim();
  return trimmed.length > 0 && !trimmed.startsWith('-') && !/\s/.test(trimmed);
}

export function buildContainerCommand(
  engine: ContainerEngine,
  imageTag: string,
  platform: string | undefined,
  workDir: string,
  innerArgs: string[],
  hostOpts?: { platform?: NodeJS.Platform; uid?: number; gid?: number; executableOverride?: string }
): ResolvedSolverCommand {
  if (!isValidContainerImageTag(imageTag)) {
    throw new Error(`Invalid container image reference: '${imageTag}'`);
  }
  const hostMount = workDir.replace(/\\/g, '/');
  const hostPlatform = hostOpts?.platform ?? process.platform;
  const args = ['run', '--rm'];
  // Avoid root-owned output files on Linux rootful Docker without breaking rootless Podman userns or macOS/Win VM
  if (engine === 'docker' && hostPlatform === 'linux') {
    const uid = hostOpts?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
    const gid = hostOpts?.gid ?? (typeof process.getgid === 'function' ? process.getgid() : undefined);
    if (uid !== undefined && gid !== undefined) {
      args.push('-u', `${uid}:${gid}`, '-e', 'HOME=/tmp', '-e', 'TMPDIR=/tmp', '-e', 'USER=fem', '-e', 'LOGNAME=fem');
    }
  }
  if (platform) args.push('--platform', platform);
  args.push('-v', `${hostMount}:/work`, '-w', '/work', imageTag.trim(), ...innerArgs);
  return {
    runtimeKind: engine,
    label: `${engine} (${imageTag.trim()})`,
    executable: hostOpts?.executableOverride || engine,
    args,
  };
}

/**
 * Standard binary search directories that macOS/Linux/Windows GUI VS Code sessions often omit from PATH
 * (e.g. Docker Desktop, Homebrew, Podman, Rancher Desktop, OrbStack, Conda/Miniforge, user ~/.local/bin).
 */
export function getExtraExecutableDirs(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  envVars: Record<string, string | undefined> = process.env
): string[] {
  if (platform === 'win32') {
    const p = path.win32;
    const dirs: string[] = [];
    const pf = envVars.ProgramFiles || 'C:\\Program Files';
    const pf86 = envVars['ProgramFiles(x86)'];
    const localApp = envVars.LOCALAPPDATA;
    const progData = envVars.ProgramData;
    dirs.push(
      p.join(pf, 'Docker', 'Docker', 'resources', 'bin'),
      p.join(pf, 'RedHat', 'Podman'),
      p.join(homeDir, '.rd', 'bin'),
      p.join(homeDir, 'miniconda3', 'condabin'),
      p.join(homeDir, 'anaconda3', 'condabin'),
      p.join(homeDir, 'miniforge3', 'condabin'),
      p.join(homeDir, 'mambaforge', 'condabin')
    );
    if (localApp) {
      dirs.push(
        p.join(localApp, 'Programs', 'Podman'),
        p.join(localApp, 'miniconda3', 'condabin'),
        p.join(localApp, 'miniforge3', 'condabin'),
        p.join(localApp, 'anaconda3', 'condabin')
      );
    }
    if (progData) {
      dirs.push(
        p.join(progData, 'miniconda3', 'condabin'),
        p.join(progData, 'anaconda3', 'condabin'),
        p.join(progData, 'miniforge3', 'condabin')
      );
    }
    if (pf86) {
      dirs.push(p.join(pf86, 'Docker', 'Docker', 'resources', 'bin'));
    }
    return dirs;
  }

  const dirs = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/opt/podman/bin',
    path.posix.join(homeDir, '.local', 'bin'),
    path.posix.join(homeDir, '.rd', 'bin'),
    path.posix.join(homeDir, '.orbstack', 'bin'),
    '/opt/anaconda3/bin',
    '/opt/miniconda3/bin',
    '/opt/miniforge3/bin',
    path.posix.join(homeDir, 'miniforge3', 'bin'),
    path.posix.join(homeDir, 'mambaforge', 'bin'),
    path.posix.join(homeDir, 'miniconda3', 'bin'),
    path.posix.join(homeDir, 'anaconda3', 'bin'),
  ];
  if (platform === 'darwin') {
    dirs.unshift('/Applications/Docker.app/Contents/Resources/bin');
  }
  return dirs;
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

export interface AbaqusExecutableCandidate {
  path: string;
  label: string;
  source: 'path' | 'env' | 'standard-dir';
  versionSortKey: number;
}

/**
 * Bounded O(1) standard SIMULIA Abaqus installation directories on Windows and Linux.
 * Never performs a recursive whole-disk scan.
 */
export function getStandardAbaqusSearchDirs(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  envVars: Record<string, string | undefined> = process.env
): string[] {
  const dirs: string[] = [];
  const add = (d: string | undefined) => {
    const trimmed = d?.trim();
    if (trimmed && !dirs.includes(trimmed)) dirs.push(trimmed);
  };

  if (platform === 'win32') {
    const p = path.win32;
    const simuliaHome = envVars.SIMULIA_HOME;
    if (simuliaHome) {
      add(p.join(simuliaHome, 'Commands'));
      add(simuliaHome);
    }
    const pf = envVars.ProgramFiles || 'C:\\Program Files';
    add('C:\\SIMULIA\\Commands');
    add('D:\\SIMULIA\\Commands');
    add('E:\\SIMULIA\\Commands');
    add(p.join(pf, 'Dassault Systemes', 'SIMULIA', 'Commands'));
    add(p.join(pf, 'SIMULIA', 'Commands'));
    return dirs;
  }

  const simuliaHome = envVars.SIMULIA_HOME;
  if (simuliaHome) {
    add(path.posix.join(simuliaHome, 'Commands'));
    add(simuliaHome);
  }
  add('/opt/SIMULIA/Commands');
  add('/opt/abaqus/Commands');
  add('/usr/SIMULIA/Commands');
  add('/usr/local/SIMULIA/Commands');
  add('/var/DassaultSystemes/SIMULIA/Commands');
  add(path.posix.join(homeDir, 'SIMULIA', 'Commands'));
  return dirs;
}

export function isAutoAbaqusSetting(val?: string): boolean {
  const trimmed = (val ?? '').trim().toLowerCase();
  return !trimmed || trimmed === 'abaqus' || trimmed === 'auto';
}

function parseAbaqusLauncherRank(fileName: string): number {
  const base = fileName.replace(/\.(?:bat|cmd|exe)$/i, '').toLowerCase();
  if (base === 'abaqus') return 999999;
  const m = /^abq(\d{4})(?:hf(\d+))?$/.exec(base);
  if (!m) return 0;
  const num = Number(m[1]);
  const hf = Number(m[2] ?? 0);
  // Modern year-based releases (abq2016..abq2099) always outrank legacy 6.xx releases (e.g. abq6141)
  if (num >= 2000 && num <= 2099) {
    return num * 100 + hf;
  }
  return 100000 + num;
}

/**
 * Auto-discover installed SIMULIA Abaqus CLI launchers (`abaqus`, `abaqus.bat`, `abq2024.bat`, etc.)
 * across PATH, environment hints (`ABAQUS_BAT_PATH`, `SIMULIA_HOME`), and standard SIMULIA directories.
 */
export async function discoverAbaqusExecutables(opts?: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  envVars?: Record<string, string | undefined>;
  pathCandidates?: string[];
  extraDirs?: string[];
}): Promise<AbaqusExecutableCandidate[]> {
  const platform = opts?.platform ?? process.platform;
  const homeDir = opts?.homeDir ?? os.homedir();
  const envVars = opts?.envVars ?? process.env;
  const seen = new Set<string>();
  const results: AbaqusExecutableCandidate[] = [];

  const pushCandidate = (fullPath: string, source: AbaqusExecutableCandidate['source']) => {
    const clean = fullPath.trim();
    if (!clean) return;
    const norm = platform === 'win32' ? path.win32.normalize(clean).toLowerCase() : path.posix.normalize(clean);
    if (seen.has(norm)) return;
    seen.add(norm);
    const name = clean.split(/[\\/]/).pop() || clean;
    const rank = parseAbaqusLauncherRank(name);
    const srcTag = source === 'path' ? 'PATH' : source === 'env' ? 'ENV' : 'SIMULIA';
    results.push({
      path: clean,
      label: `${name} (${srcTag})`,
      source,
      versionSortKey: rank,
    });
  };

  // 1. Explicit environment hints
  for (const envPath of [envVars.ABAQUS_BAT_PATH, envVars.FEM_ABAQUS_PATH]) {
    if (envPath?.trim() && (await isExistingFile(envPath.trim()))) {
      pushCandidate(envPath.trim(), 'env');
    }
  }

  // 2. PATH lookup (injectable for deterministic unit tests)
  if (opts?.pathCandidates) {
    for (const c of opts.pathCandidates) {
      if (c && (await isExistingFile(c))) pushCandidate(c, 'path');
    }
  } else {
    const locator = platform === 'win32' ? 'where' : 'which';
    try {
      const { stdout } = await execFileAsync(locator, ['abaqus'], { timeout: 2500 });
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && (await isExistingFile(trimmed))) pushCandidate(trimmed, 'path');
      }
    } catch {
      // Not on PATH — continue to standard SIMULIA directories
    }
  }

  // 3. Standard SIMULIA install directories (non-recursive O(1) readdir)
  const launcherRe =
    platform === 'win32'
      ? /^(?:abaqus|abq\d{4}(?:hf\d+)?)\.(?:bat|cmd|exe)$/i
      : /^(?:abaqus|abq\d{4}(?:hf\d+)?)$/i;
  const searchDirs = opts?.extraDirs ?? getStandardAbaqusSearchDirs(platform, homeDir, envVars);
  for (const dir of searchDirs) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile() && !ent.isSymbolicLink()) continue;
        if (!launcherRe.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (await isExistingFile(full)) pushCandidate(full, 'standard-dir');
      }
    } catch {
      // Directory does not exist or is unreadable
    }
  }

  const sourceOrder: Record<AbaqusExecutableCandidate['source'], number> = {
    path: 0,
    env: 1,
    'standard-dir': 2,
  };
  results.sort((a, b) => {
    if (sourceOrder[a.source] !== sourceOrder[b.source]) {
      return sourceOrder[a.source] - sourceOrder[b.source];
    }
    if (b.versionSortKey !== a.versionSortKey) {
      return b.versionSortKey - a.versionSortKey;
    }
    return a.path.localeCompare(b.path);
  });
  return results;
}

/**
 * Resolve the Abaqus CLI executable:
 * - Respects an explicit user-configured path (`femWorkbench.abaqusPath`) when non-empty and not `'abaqus'`/`'auto'`.
 * - Otherwise auto-discovers across PATH + `SIMULIA_HOME` + standard SIMULIA installation directories.
 */
export async function resolveAbaqusExecutable(
  configuredPath?: string,
  opts?: Parameters<typeof discoverAbaqusExecutables>[0]
): Promise<string | null> {
  if (!isAutoAbaqusSetting(configuredPath)) {
    return resolveCommandPath((configuredPath ?? '').trim());
  }
  const discovered = await discoverAbaqusExecutables(opts);
  return discovered[0]?.path ?? null;
}

export interface ZsetExecutableCandidate {
  path: string;
  label: string;
  source: 'path' | 'env' | 'standard-dir';
}

export function isAutoZsetSetting(val?: string): boolean {
  const trimmed = (val ?? '').trim().toLowerCase();
  return !trimmed || trimmed === 'zrun' || trimmed === 'auto';
}

/**
 * Bounded O(1) standard Z-set (ZéBuLoN) installation directories on Windows and Linux/macOS.
 */
export function getStandardZsetSearchDirs(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  envVars: Record<string, string | undefined> = process.env
): string[] {
  const dirs: string[] = [];
  const add = (d: string | undefined) => {
    const trimmed = d?.trim();
    if (trimmed && !dirs.includes(trimmed)) dirs.push(trimmed);
  };
  const z7 = envVars.Z7PATH;
  if (platform === 'win32') {
    const p = path.win32;
    const pf = envVars.ProgramFiles || 'C:\\Program Files';
    if (z7) {
      add(p.join(z7, 'bin'));
      add(z7);
    }
    add('C:\\Zset\\bin');
    add('D:\\Zset\\bin');
    add(p.join(pf, 'Zset', 'bin'));
    return dirs;
  }
  if (z7) {
    add(path.posix.join(z7, 'bin'));
    add(z7);
  }
  add('/opt/Zset/bin');
  add('/opt/zset/bin');
  add('/usr/local/Zset/bin');
  add('/usr/local/zset/bin');
  add(path.posix.join(homeDir, 'Zset', 'bin'));
  return dirs;
}

export async function discoverZsetExecutables(opts?: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  envVars?: Record<string, string | undefined>;
  pathCandidates?: string[];
  extraDirs?: string[];
}): Promise<ZsetExecutableCandidate[]> {
  const platform = opts?.platform ?? process.platform;
  const homeDir = opts?.homeDir ?? os.homedir();
  const envVars = opts?.envVars ?? process.env;
  const seen = new Set<string>();
  const results: ZsetExecutableCandidate[] = [];

  const pushCandidate = (fullPath: string, source: ZsetExecutableCandidate['source']) => {
    const clean = fullPath.trim();
    if (!clean) return;
    const norm = platform === 'win32' ? path.win32.normalize(clean).toLowerCase() : path.posix.normalize(clean);
    if (seen.has(norm)) return;
    seen.add(norm);
    const name = clean.split(/[\\/]/).pop() || clean;
    const srcTag = source === 'path' ? 'PATH' : source === 'env' ? 'Z7PATH' : 'Z-set';
    results.push({ path: clean, label: `${name} (${srcTag})`, source });
  };

  if (opts?.pathCandidates) {
    for (const c of opts.pathCandidates) {
      if (c && (await isExistingFile(c))) pushCandidate(c, 'path');
    }
  } else {
    const locator = platform === 'win32' ? 'where' : 'which';
    try {
      const { stdout } = await execFileAsync(locator, ['Zrun'], { timeout: 2500 });
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && (await isExistingFile(trimmed))) pushCandidate(trimmed, 'path');
      }
    } catch {
      // Not on PATH — continue to Z7PATH / standard dirs
    }
  }

  const launcherRe = platform === 'win32' ? /^zrun(?:\.(?:exe|bat|cmd))?$/i : /^Zrun$/;
  const searchDirs = opts?.extraDirs ?? getStandardZsetSearchDirs(platform, homeDir, envVars);
  const normPosix = (p: string) => {
    const slash = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return platform === 'win32' ? slash.toLowerCase() : slash;
  };
  const normZ7 = envVars.Z7PATH?.trim() ? normPosix(envVars.Z7PATH) : '';
  for (const dir of searchDirs) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const normDir = normPosix(dir);
      const isEnvDir = Boolean(normZ7 && (normDir === normZ7 || normDir.startsWith(`${normZ7}/`)));
      for (const ent of entries) {
        if (!ent.isFile() && !ent.isSymbolicLink()) continue;
        if (!launcherRe.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (await isExistingFile(full)) {
          pushCandidate(full, isEnvDir ? 'env' : 'standard-dir');
        }
      }
    } catch {
      // Directory absent or unreadable
    }
  }

  const sourceOrder: Record<ZsetExecutableCandidate['source'], number> = {
    path: 0,
    env: 1,
    'standard-dir': 2,
  };
  results.sort((a, b) => sourceOrder[a.source] - sourceOrder[b.source] || a.path.localeCompare(b.path));
  return results;
}

export async function resolveZsetExecutable(
  configuredPath?: string,
  opts?: Parameters<typeof discoverZsetExecutables>[0]
): Promise<string | null> {
  if (!isAutoZsetSetting(configuredPath)) {
    return resolveCommandPath((configuredPath ?? '').trim());
  }
  const discovered = await discoverZsetExecutables(opts);
  return discovered[0]?.path ?? null;
}

export interface AnsysExecutableCandidate {
  path: string;
  label: string;
  source: 'path' | 'env' | 'standard-dir';
  versionSortKey: number;
}

export function isAutoAnsysSetting(val?: string): boolean {
  const trimmed = (val ?? '').trim().toLowerCase();
  return !trimmed || trimmed === 'ansys' || trimmed === 'mapdl' || trimmed === 'auto';
}

function parseAnsysLauncherRank(fileName: string): number {
  const base = fileName.replace(/\.(?:exe|bat|cmd)$/i, '').toLowerCase();
  if (base === 'ansys' || base === 'mapdl') return 999999;
  const m = /^ansys(\d{3,4})$/.exec(base);
  if (m) return Number(m[1]);
  return 0;
}

/**
 * Bounded O(1) ANSYS MAPDL search directories from `AWP_ROOTxxx` env vars + standard Windows/Linux paths.
 */
export function getStandardAnsysSearchDirs(
  platform: NodeJS.Platform = process.platform,
  envVars: Record<string, string | undefined> = process.env
): string[] {
  const dirs: string[] = [];
  const add = (d: string | undefined) => {
    const trimmed = d?.trim();
    if (trimmed && !dirs.includes(trimmed)) dirs.push(trimmed);
  };

  // Extract all AWP_ROOT<digits> env vars sorted newest-first (e.g. AWP_ROOT252 > AWP_ROOT251 > AWP_ROOT242)
  const awpKeys = Object.keys(envVars)
    .filter((k) => /^AWP_ROOT\d{3,}$/i.test(k) && Boolean(envVars[k]?.trim()))
    .sort((a, b) => Number(b.slice(8)) - Number(a.slice(8)));

  if (platform === 'win32') {
    const p = path.win32;
    for (const k of awpKeys) {
      add(p.join(envVars[k]!.trim(), 'ansys', 'bin', 'winx64'));
    }
    const pf = envVars.ProgramFiles || 'C:\\Program Files';
    for (const ver of ['v252', 'v251', 'v242', 'v241', 'v232', 'v231', 'v222']) {
      add(p.join(pf, 'ANSYS Inc', ver, 'ansys', 'bin', 'winx64'));
    }
    return dirs;
  }

  for (const k of awpKeys) {
    add(path.posix.join(envVars[k]!.trim(), 'ansys', 'bin'));
  }
  for (const root of ['/usr/ansys_inc', '/opt/ansys_inc', '/ansys_inc']) {
    for (const ver of ['v252', 'v251', 'v242', 'v241', 'v232', 'v231', 'v222']) {
      add(path.posix.join(root, ver, 'ansys', 'bin'));
    }
  }
  return dirs;
}

export async function discoverAnsysExecutables(opts?: {
  platform?: NodeJS.Platform;
  envVars?: Record<string, string | undefined>;
  pathCandidates?: string[];
  extraDirs?: string[];
}): Promise<AnsysExecutableCandidate[]> {
  const platform = opts?.platform ?? process.platform;
  const envVars = opts?.envVars ?? process.env;
  const seen = new Set<string>();
  const results: AnsysExecutableCandidate[] = [];

  const pushCandidate = (fullPath: string, source: AnsysExecutableCandidate['source']) => {
    const clean = fullPath.trim();
    if (!clean) return;
    const norm = platform === 'win32' ? path.win32.normalize(clean).toLowerCase() : path.posix.normalize(clean);
    if (seen.has(norm)) return;
    seen.add(norm);
    const name = clean.split(/[\\/]/).pop() || clean;
    const rank = parseAnsysLauncherRank(name);
    const srcTag = source === 'path' ? 'PATH' : source === 'env' ? 'AWP_ROOT' : 'ANSYS';
    results.push({ path: clean, label: `${name} (${srcTag})`, source, versionSortKey: rank });
  };

  if (opts?.pathCandidates) {
    for (const c of opts.pathCandidates) {
      if (c && (await isExistingFile(c))) pushCandidate(c, 'path');
    }
  } else {
    const locator = platform === 'win32' ? 'where' : 'which';
    for (const cmd of ['ansys', 'mapdl']) {
      try {
        const { stdout } = await execFileAsync(locator, [cmd], { timeout: 2500 });
        for (const line of stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed && (await isExistingFile(trimmed))) pushCandidate(trimmed, 'path');
        }
      } catch {
        // Not on PATH
      }
    }
  }

  const launcherRe =
    platform === 'win32' ? /^(?:ansys(?:\d{3,4})?|mapdl)\.(?:exe|bat|cmd)$/i : /^(?:ansys(?:\d{3,4})?|mapdl)$/i;
  const searchDirs = opts?.extraDirs ?? getStandardAnsysSearchDirs(platform, envVars);
  const normPosix = (p: string) => {
    const slash = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    return platform === 'win32' ? slash.toLowerCase() : slash;
  };
  const awpNorms = Object.keys(envVars)
    .filter((k) => /^AWP_ROOT\d{3,}$/i.test(k) && Boolean(envVars[k]?.trim()))
    .map((k) => normPosix(envVars[k]!))
    .filter(Boolean);

  for (const dir of searchDirs) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const normDir = normPosix(dir);
      const isEnvDir = awpNorms.some((r) => normDir === r || normDir.startsWith(`${r}/`));
      for (const ent of entries) {
        if (!ent.isFile() && !ent.isSymbolicLink()) continue;
        if (!launcherRe.test(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (await isExistingFile(full)) {
          pushCandidate(full, isEnvDir ? 'env' : 'standard-dir');
        }
      }
    } catch {
      // Directory absent or unreadable
    }
  }

  const sourceOrder: Record<AnsysExecutableCandidate['source'], number> = {
    path: 0,
    env: 1,
    'standard-dir': 2,
  };
  results.sort((a, b) => {
    if (sourceOrder[a.source] !== sourceOrder[b.source]) {
      return sourceOrder[a.source] - sourceOrder[b.source];
    }
    if (b.versionSortKey !== a.versionSortKey) {
      return b.versionSortKey - a.versionSortKey;
    }
    return a.path.localeCompare(b.path);
  });
  return results;
}

export async function resolveAnsysExecutable(
  configuredPath?: string,
  opts?: Parameters<typeof discoverAnsysExecutables>[0]
): Promise<string | null> {
  if (!isAutoAnsysSetting(configuredPath)) {
    return resolveCommandPath((configuredPath ?? '').trim());
  }
  const discovered = await discoverAnsysExecutables(opts);
  return discovered[0]?.path ?? null;
}

export async function resolveCommandPath(cmd: string): Promise<string | null> {
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return (await isExistingFile(trimmed)) ? trimmed : null;
  }
  const locator = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [trimmed], { timeout: 3000 });
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (first && (await isExistingFile(first))) return first;
  } catch {
    // Fall through to standard OS install directories omitted from GUI VS Code PATH
  }

  const pathApi = process.platform === 'win32' ? path.win32 : path.posix;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of getExtraExecutableDirs()) {
    for (const ext of exts) {
      const candidate = pathApi.join(dir, trimmed.endsWith(ext) ? trimmed : `${trimmed}${ext}`);
      if (await isExistingFile(candidate)) return candidate;
    }
  }
  return null;
}

export async function commandExistsOnPath(cmd: string): Promise<boolean> {
  return Boolean(await resolveCommandPath(cmd));
}

export async function fileExistsOnDisk(filePath: string): Promise<boolean> {
  if (!filePath) return false;
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectSingularityEngine(): Promise<SingularityEngine | null> {
  if (await resolveCommandPath('apptainer')) return 'apptainer';
  if (await resolveCommandPath('singularity')) return 'singularity';
  return null;
}

export async function detectContainerEngine(): Promise<ContainerEngine | null> {
  if (await resolveCommandPath('docker')) return 'docker';
  if (await resolveCommandPath('podman')) return 'podman';
  return null;
}

export async function containerImageExists(engine: ContainerEngine, imageTag: string): Promise<boolean> {
  if (!imageTag) return false;
  const bin = (await resolveCommandPath(engine)) ?? engine;
  try {
    await execFileAsync(bin, ['image', 'inspect', imageTag], { timeout: 3500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse `docker images --format "{{.Repository}}:{{.Tag}}\t{{.Size}}"` output into structured image refs.
 */
export function parseDockerImagesOutput(stdout: string): LocalContainerImage[] {
  const seen = new Set<string>();
  const images: LocalContainerImage[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [rawRef, rawSize = ''] = line.split('\t');
    const ref = (rawRef || '').trim();
    if (!ref || ref.includes('<none>')) continue;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const lastColon = ref.lastIndexOf(':');
    const repository = lastColon > 0 ? ref.slice(0, lastColon) : ref;
    const tag = lastColon > 0 ? ref.slice(lastColon + 1) : 'latest';
    images.push({ ref, repository, tag, size: rawSize.trim() });
  }
  return images;
}

export function isImageMatchingSolver(imageRef: string, solver: ContainerSolverKind): boolean {
  const lower = imageRef.toLowerCase();
  if (solver === 'code_aster') {
    return /code[_-]?aster|\baster\b|aster[-_]/.test(lower);
  }
  if (solver === 'salome') {
    return /salome/.test(lower) && !/salome[_-]?meca/.test(lower);
  }
  return /dolfinx|fenics/.test(lower);
}

function containerImagePriority(imageRef: string, solver: ContainerSolverKind, prefLower: string): number {
  const lower = imageRef.toLowerCase();
  if (prefLower && lower === prefLower) return 4;
  if (solver === 'code_aster') {
    if (/simvia\/code[_-]?aster/.test(lower)) return 3;
    if (/code[_-]?aster/.test(lower)) return 2;
    return isImageMatchingSolver(imageRef, solver) ? 1 : 0;
  }
  if (solver === 'salome') {
    if (/simvia\/salome/.test(lower)) return 3;
    return isImageMatchingSolver(imageRef, solver) ? 2 : 0;
  }
  if (/dolfinx\/dolfinx/.test(lower)) return 3;
  return isImageMatchingSolver(imageRef, solver) ? 2 : 0;
}

/**
 * Rank local Docker/Podman images so solver-matching images (and the preferred default tag) appear first.
 */
export function rankContainerImagesForSolver(
  images: LocalContainerImage[],
  solver: ContainerSolverKind,
  preferredRef = ''
): Array<LocalContainerImage & { matchesSolver: boolean }> {
  const prefLower = preferredRef.trim().toLowerCase();
  return images
    .map((img) => ({ ...img, matchesSolver: isImageMatchingSolver(img.ref, solver) }))
    .sort((a, b) => {
      const aPrio = containerImagePriority(a.ref, solver, prefLower);
      const bPrio = containerImagePriority(b.ref, solver, prefLower);
      if (aPrio !== bPrio) return bPrio - aPrio;
      return a.ref.localeCompare(b.ref);
    });
}

export async function listLocalContainerImages(engine?: ContainerEngine): Promise<{
  engine: ContainerEngine | null;
  images: LocalContainerImage[];
}> {
  const enginesToTry: ContainerEngine[] = engine ? [engine] : ['docker', 'podman'];
  let firstAvailableEngine: ContainerEngine | null = null;
  for (const eng of enginesToTry) {
    const bin = await resolveCommandPath(eng);
    if (!bin) continue;
    if (!firstAvailableEngine) firstAvailableEngine = eng;
    try {
      const { stdout } = await execFileAsync(
        bin,
        ['images', '--format', '{{.Repository}}:{{.Tag}}\t{{.Size}}'],
        { timeout: 4500 }
      );
      return { engine: eng, images: parseDockerImagesOutput(stdout) };
    } catch {
      // Daemon stopped or unavailable — try next container engine (e.g. podman when docker is stopped)
    }
  }
  return { engine: firstAvailableEngine, images: [] };
}

export function createDefaultRuntimeProbes(): RuntimeProbes {
  return {
    commandExists: commandExistsOnPath,
    resolveCommand: resolveCommandPath,
    fileExists: fileExistsOnDisk,
    detectSingularityEngine,
    detectContainerEngine,
    containerImageExists,
    listContainerImages: async (engine) => (await listLocalContainerImages(engine)).images,
  };
}

async function resolveExecutableForProbe(cmd: string, probes: RuntimeProbes): Promise<string> {
  if (probes.resolveCommand) {
    const resolved = await probes.resolveCommand(cmd);
    if (resolved) return resolved;
  }
  return cmd;
}

async function pickContainerImageTag(
  engine: ContainerEngine,
  configuredTag: string,
  solver: ContainerSolverKind,
  allowAutoFallback: boolean,
  probes: RuntimeProbes
): Promise<string | null> {
  const trimmed = configuredTag.trim();
  if (trimmed && !isValidContainerImageTag(trimmed)) {
    return null;
  }
  if (trimmed && (await probes.containerImageExists(engine, trimmed))) {
    return trimmed;
  }
  // When user explicitly forced Docker/Podman with a valid Docker Hub image:tag, let `docker run` pull it on demand
  if (!allowAutoFallback) {
    return trimmed || null;
  }
  if (!probes.listContainerImages) {
    return null;
  }
  const localImages = await probes.listContainerImages(engine);
  const ranked = rankContainerImagesForSolver(localImages, solver, trimmed);
  const best = ranked.find((img) => img.matchesSolver);
  return best ? best.ref : null;
}

async function resolveSingularityEngineForRunner(
  runner: string,
  probes: RuntimeProbes
): Promise<SingularityEngine | null> {
  if (runner === 'apptainer') {
    if (await probes.commandExists('apptainer')) return 'apptainer';
    return probes.detectSingularityEngine();
  }
  if (runner === 'singularity') {
    if (await probes.commandExists('singularity')) return 'singularity';
    // Fall back to apptainer on modern Linux/HPC systems without a singularity symlink
    return probes.detectSingularityEngine();
  }
  return probes.detectSingularityEngine();
}

async function resolveContainerEngineForRunner(
  runner: string,
  probes: RuntimeProbes
): Promise<ContainerEngine | null> {
  if (runner === 'docker' || runner === 'podman') {
    return (await probes.commandExists(runner)) ? runner : null;
  }
  return probes.detectContainerEngine();
}

export const DEFAULT_CODE_ASTER_DOCKER_IMAGE = 'simvia/code_aster:stable';

/**
 * Build container inner arguments for Code_Aster so both PATH-installed images
 * (`local/code-aster:latest`) and official Spack images (`simvia/code_aster:stable`,
 * which require `source /opt/activate.sh`) invoke `run_aster` reliably without shell injection
 * or positional-parameter clobbering (`$1` is captured and shifted before sourcing `/opt/activate.sh`).
 */
export function buildCodeAsterContainerArgs(targetFile: string): string[] {
  return [
    'bash',
    '-c',
    '_f="$1"; shift; command -v run_aster >/dev/null 2>&1 || { test -f /opt/activate.sh && . /opt/activate.sh >/dev/null 2>&1 || true; }; exec run_aster "$_f"',
    '--',
    targetFile,
  ];
}

export interface CodeAsterRuntimeConfig {
  runner: string;
  dockerImage: string;
  dockerPlatform: string;
  workDir: string;
  targetFile: string;
  /** 'export' for `.export` study, 'script' for `.py` Code_Aster script */
  mode: 'export' | 'script';
  platform?: NodeJS.Platform;
  arch?: string;
}

/**
 * Unified Code_Aster runtime resolver:
 * 1. Custom command template (`{file}` / `{stem}` / `{dir}` / `{wslDir}`)
 * 2. Native / `.deb` / Conda (`run_aster`, `as_run`, `cave`, or explicit path)
 * 3. Docker / Podman container image (`simvia/code_aster:stable` or local `*aster*`)
 */
export async function resolveCodeAsterExecution(
  cfg: CodeAsterRuntimeConfig,
  probes: RuntimeProbes = createDefaultRuntimeProbes()
): Promise<ResolvedSolverCommand | null> {
  const runner = (cfg.runner || 'auto').trim() || 'auto';
  const stem = path.basename(cfg.targetFile, path.extname(cfg.targetFile));

  if (isCustomCommandTemplate(runner)) {
    return {
      runtimeKind: 'custom-template',
      label: 'Custom Code_Aster Template',
      executable: '',
      args: [],
      shellCommandLine: expandCommandTemplate(runner, { file: cfg.targetFile, stem, dir: cfg.workDir }),
    };
  }

  // 1. Native / .deb / Conda
  const isExplicitContainer = runner === 'docker' || runner === 'podman';
  if (!isExplicitContainer) {
    const candidates = runner === 'auto' ? (cfg.mode === 'export' ? ['run_aster', 'as_run', 'cave'] : ['run_aster']) : [runner];
    for (const bin of candidates) {
      if (await probes.commandExists(bin)) {
        const execPath = await resolveExecutableForProbe(bin, probes);
        const baseName = path.basename(bin).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
        const args = baseName === 'cave' ? ['run', cfg.targetFile] : [cfg.targetFile];
        return {
          runtimeKind: 'native',
          label: `Native (${path.basename(bin)})`,
          executable: execPath,
          args,
        };
      }
    }
  }

  // 2. Docker / Podman
  if (runner === 'auto' || runner === 'docker' || runner === 'podman') {
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine) {
      const imageTag = await pickContainerImageTag(
        containerEngine,
        cfg.dockerImage,
        'code_aster',
        runner === 'auto',
        probes
      );
      if (imageTag) {
        const dockerPlatform = resolveDefaultDockerPlatform(
          cfg.platform ?? process.platform,
          cfg.arch ?? process.arch,
          cfg.dockerPlatform
        );
        const enginePath = await resolveExecutableForProbe(containerEngine, probes);
        return buildContainerCommand(
          containerEngine,
          imageTag,
          dockerPlatform,
          cfg.workDir,
          buildCodeAsterContainerArgs(cfg.targetFile),
          { platform: cfg.platform, executableOverride: enginePath }
        );
      }
    }
  }

  return null;
}

export interface SalomeRuntimeConfig {
  runner: string;
  dockerImage: string;
  dockerPlatform?: string;
  workDir: string;
  scriptName: string;
  platform?: NodeJS.Platform;
  arch?: string;
}

export async function resolveSalomeExecution(
  cfg: SalomeRuntimeConfig,
  probes: RuntimeProbes = createDefaultRuntimeProbes()
): Promise<ResolvedSolverCommand | null> {
  const runner = (cfg.runner || 'auto').trim() || 'auto';
  const stem = path.basename(cfg.scriptName, path.extname(cfg.scriptName));

  if (isCustomCommandTemplate(runner)) {
    return {
      runtimeKind: 'custom-template',
      label: 'Custom Salome Template',
      executable: '',
      args: [],
      shellCommandLine: expandCommandTemplate(runner, { file: cfg.scriptName, stem, dir: cfg.workDir }),
    };
  }

  const isExplicitContainer = runner === 'docker' || runner === 'podman';
  if (!isExplicitContainer) {
    const salomeBin = runner === 'auto' ? 'salome' : runner;
    if (await probes.commandExists(salomeBin)) {
      const execPath = await resolveExecutableForProbe(salomeBin, probes);
      return {
        runtimeKind: 'native',
        label: `Native (${path.basename(salomeBin)})`,
        executable: execPath,
        args: ['-t', '--shutdown-servers=1', cfg.scriptName],
      };
    }
  }

  if (runner === 'auto' || runner === 'docker' || runner === 'podman') {
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine) {
      const imageTag = await pickContainerImageTag(
        containerEngine,
        cfg.dockerImage,
        'salome',
        runner === 'auto',
        probes
      );
      if (imageTag) {
        const dockerPlatform = resolveDefaultDockerPlatform(
          cfg.platform ?? process.platform,
          cfg.arch ?? process.arch,
          cfg.dockerPlatform ?? ''
        );
        const enginePath = await resolveExecutableForProbe(containerEngine, probes);
        return buildContainerCommand(
          containerEngine,
          imageTag,
          dockerPlatform,
          cfg.workDir,
          ['salome', '-t', '--shutdown-servers=1', cfg.scriptName],
          { platform: cfg.platform, executableOverride: enginePath }
        );
      }
    }
  }

  return null;
}

export interface FenicsxRuntimeConfig {
  runner: string;
  customCommand: string;
  singularityImage: string;
  dockerImage: string;
  pythonExecutable: string;
  nativeDolfinxReady: boolean;
  useMpi: boolean;
  ranks: number;
  mpiCommand: string;
  workDir: string;
  scriptName: string;
  platform?: NodeJS.Platform;
}

/**
 * Unified FEniCSx / DOLFINx runtime resolver:
 * 1. Custom command template (`femWorkbench.fenicsx.customCommand`)
 * 2. Native / `.deb` (`python3-dolfinx`) / Conda / Venv Python (+ optional MPI)
 * 3. Singularity / Apptainer `.sif` (+ optional MPI inside container)
 * 4. Docker / Podman (`dolfinx/dolfinx:stable` + optional MPI inside container)
 */
export async function resolveFenicsxExecution(
  cfg: FenicsxRuntimeConfig,
  probes: RuntimeProbes = createDefaultRuntimeProbes()
): Promise<ResolvedSolverCommand | null> {
  const runner = (cfg.runner || 'auto').trim().toLowerCase() || 'auto';
  const stem = path.basename(cfg.scriptName, path.extname(cfg.scriptName));

  if (cfg.customCommand.trim()) {
    return {
      runtimeKind: 'custom-template',
      label: 'Custom FEniCSx Template',
      executable: '',
      args: [],
      shellCommandLine: expandCommandTemplate(cfg.customCommand.trim(), {
        file: cfg.scriptName,
        stem,
        dir: cfg.workDir,
        ranks: cfg.useMpi ? cfg.ranks : 1,
      }),
    };
  }

  const innerContainerArgs = cfg.useMpi
    ? ['mpirun', '-n', String(cfg.ranks), 'python3', cfg.scriptName]
    : ['python3', cfg.scriptName];

  // 1. Native / .deb / Conda / Venv
  if (runner === 'native' || (runner === 'auto' && cfg.nativeDolfinxReady)) {
    return {
      runtimeKind: 'native',
      label: cfg.useMpi ? `Native FEniCSx (MPI x${cfg.ranks})` : 'Native FEniCSx',
      executable: cfg.useMpi ? cfg.mpiCommand : cfg.pythonExecutable,
      args: cfg.useMpi ? ['-np', String(cfg.ranks), cfg.pythonExecutable, cfg.scriptName] : [cfg.scriptName],
    };
  }

  // 2. Singularity / Apptainer (.sif)
  if ((runner === 'auto' || runner === 'singularity' || runner === 'apptainer') && cfg.singularityImage.trim()) {
    const sifPath = cfg.singularityImage.trim();
    const singEngine = await resolveSingularityEngineForRunner(runner, probes);
    if (singEngine && (await probes.fileExists(sifPath))) {
      const singPath = await resolveExecutableForProbe(singEngine, probes);
      return buildSingularityCommand(singEngine, sifPath, cfg.workDir, innerContainerArgs, singPath);
    }
  }

  // 3. Docker / Podman (`dolfinx/dolfinx:stable` or any locally installed dolfinx/fenics image)
  if (runner === 'auto' || runner === 'docker' || runner === 'podman') {
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine) {
      const imageTag = await pickContainerImageTag(
        containerEngine,
        cfg.dockerImage,
        'fenicsx',
        runner === 'auto',
        probes
      );
      if (imageTag) {
        const enginePath = await resolveExecutableForProbe(containerEngine, probes);
        return buildContainerCommand(containerEngine, imageTag, undefined, cfg.workDir, innerContainerArgs, {
          platform: cfg.platform,
          executableOverride: enginePath,
        });
      }
    }
  }

  return null;
}
