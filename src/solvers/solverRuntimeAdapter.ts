import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { resolveDefaultDockerPlatform } from './onboardingHelpers.js';

const execFileAsync = promisify(execFile);

export type ContainerEngine = 'docker' | 'podman';
export type SingularityEngine = 'apptainer' | 'singularity';
export type SolverRuntimeKind = 'native' | 'singularity' | 'docker' | 'podman' | 'custom-template';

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
  fileExists: (filePath: string) => Promise<boolean>;
  detectSingularityEngine: () => Promise<SingularityEngine | null>;
  detectContainerEngine: () => Promise<ContainerEngine | null>;
  containerImageExists: (engine: ContainerEngine, imageTag: string) => Promise<boolean>;
}

export function toWslPath(hostDir: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(hostDir);
  if (!m) return hostDir.replace(/\\/g, '/');
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
}

export function isCustomCommandTemplate(spec: string): boolean {
  return /\{(?:file|stem|dir|wslDir|ranks)\}/.test(spec);
}

export function expandCommandTemplate(template: string, ctx: CommandTemplateContext): string {
  const wslDir = toWslPath(ctx.dir);
  const ranksStr = String(ctx.ranks ?? 1);
  return template
    .replace(/\{file\}/g, () => ctx.file)
    .replace(/\{stem\}/g, () => ctx.stem)
    .replace(/\{dir\}/g, () => ctx.dir)
    .replace(/\{wslDir\}/g, () => wslDir)
    .replace(/\{ranks\}/g, () => ranksStr);
}

export function buildSingularityCommand(
  engine: SingularityEngine,
  sifPath: string,
  workDir: string,
  innerArgs: string[]
): ResolvedSolverCommand {
  return {
    runtimeKind: 'singularity',
    label: `${engine} (${path.basename(sifPath)})`,
    executable: engine,
    args: ['exec', '--cleanenv', '--bind', `${workDir}:/work`, '--pwd', '/work', sifPath, ...innerArgs],
  };
}

export function buildContainerCommand(
  engine: ContainerEngine,
  imageTag: string,
  platform: string | undefined,
  workDir: string,
  innerArgs: string[],
  hostOpts?: { platform?: NodeJS.Platform; uid?: number; gid?: number }
): ResolvedSolverCommand {
  const hostMount = workDir.replace(/\\/g, '/');
  const hostPlatform = hostOpts?.platform ?? process.platform;
  const args = ['run', '--rm'];
  // Avoid root-owned output files on Linux rootful Docker without breaking rootless Podman userns or macOS/Win VM
  if (engine === 'docker' && hostPlatform === 'linux') {
    const uid = hostOpts?.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
    const gid = hostOpts?.gid ?? (typeof process.getgid === 'function' ? process.getgid() : undefined);
    if (uid !== undefined && gid !== undefined) {
      args.push('-u', `${uid}:${gid}`);
    }
  }
  if (platform) args.push('--platform', platform);
  args.push('-v', `${hostMount}:/work`, '-w', '/work', imageTag, ...innerArgs);
  return {
    runtimeKind: engine,
    label: `${engine} (${imageTag})`,
    executable: engine,
    args,
  };
}

export async function commandExistsOnPath(cmd: string): Promise<boolean> {
  if (!cmd) return false;
  if (cmd.includes('/') || cmd.includes('\\')) {
    try {
      await fs.access(cmd);
      return true;
    } catch {
      return false;
    }
  }
  const locator = process.platform === 'win32' ? 'where' : 'which';
  try {
    await execFileAsync(locator, [cmd], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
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
  if (await commandExistsOnPath('apptainer')) return 'apptainer';
  if (await commandExistsOnPath('singularity')) return 'singularity';
  return null;
}

export async function detectContainerEngine(): Promise<ContainerEngine | null> {
  if (await commandExistsOnPath('docker')) return 'docker';
  if (await commandExistsOnPath('podman')) return 'podman';
  return null;
}

export async function containerImageExists(engine: ContainerEngine, imageTag: string): Promise<boolean> {
  if (!imageTag) return false;
  try {
    await execFileAsync(engine, ['image', 'inspect', imageTag], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

export function createDefaultRuntimeProbes(): RuntimeProbes {
  return {
    commandExists: commandExistsOnPath,
    fileExists: fileExistsOnDisk,
    detectSingularityEngine,
    detectContainerEngine,
    containerImageExists,
  };
}

async function resolveSingularityEngineForRunner(
  runner: string,
  probes: RuntimeProbes
): Promise<SingularityEngine | null> {
  if (runner === 'apptainer' || runner === 'singularity') {
    return (await probes.commandExists(runner)) ? runner : null;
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

export interface CodeAsterRuntimeConfig {
  runner: string;
  singularityImage: string;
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
 * 3. Singularity / Apptainer `.sif` (official Salome-Meca container format)
 * 4. Docker / Podman container image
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
  const isExplicitContainer =
    runner === 'docker' || runner === 'podman' || runner === 'singularity' || runner === 'apptainer';
  if (!isExplicitContainer) {
    const candidates = runner === 'auto' ? (cfg.mode === 'export' ? ['run_aster', 'as_run', 'cave'] : ['run_aster']) : [runner];
    for (const bin of candidates) {
      if (await probes.commandExists(bin)) {
        const args = bin === 'cave' ? ['run', cfg.targetFile] : [cfg.targetFile];
        return {
          runtimeKind: 'native',
          label: `Native (${path.basename(bin)})`,
          executable: bin,
          args,
        };
      }
    }
  }

  // 2. Singularity / Apptainer (.sif — official Salome-Meca format)
  if ((runner === 'auto' || runner === 'singularity' || runner === 'apptainer') && cfg.singularityImage.trim()) {
    const sifPath = cfg.singularityImage.trim();
    const singEngine = await resolveSingularityEngineForRunner(runner, probes);
    if (singEngine && (await probes.fileExists(sifPath))) {
      return buildSingularityCommand(singEngine, sifPath, cfg.workDir, ['run_aster', cfg.targetFile]);
    }
  }

  // 3. Docker / Podman
  if ((runner === 'auto' || runner === 'docker' || runner === 'podman') && cfg.dockerImage.trim()) {
    const imageTag = cfg.dockerImage.trim();
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine && (await probes.containerImageExists(containerEngine, imageTag))) {
      const dockerPlatform = resolveDefaultDockerPlatform(
        cfg.platform ?? process.platform,
        cfg.arch ?? process.arch,
        cfg.dockerPlatform
      );
      return buildContainerCommand(
        containerEngine,
        imageTag,
        dockerPlatform,
        cfg.workDir,
        ['run_aster', cfg.targetFile],
        { platform: cfg.platform }
      );
    }
  }

  return null;
}

export interface SalomeRuntimeConfig {
  runner: string;
  singularityImage: string;
  /** Optional fallback to Code_Aster's Salome-Meca `.sif` since Salome-Meca bundles both Salome & Code_Aster. */
  fallbackSingularityImage?: string;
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

  const isExplicitContainer =
    runner === 'docker' || runner === 'podman' || runner === 'singularity' || runner === 'apptainer';
  if (!isExplicitContainer) {
    const salomeBin = runner === 'auto' ? 'salome' : runner;
    if (await probes.commandExists(salomeBin)) {
      return {
        runtimeKind: 'native',
        label: `Native (${path.basename(salomeBin)})`,
        executable: salomeBin,
        args: ['-t', cfg.scriptName],
      };
    }
  }

  const sifPath = cfg.singularityImage.trim() || (cfg.fallbackSingularityImage ?? '').trim();
  if ((runner === 'auto' || runner === 'singularity' || runner === 'apptainer') && sifPath) {
    const singEngine = await resolveSingularityEngineForRunner(runner, probes);
    if (singEngine && (await probes.fileExists(sifPath))) {
      return buildSingularityCommand(singEngine, sifPath, cfg.workDir, ['salome', '-t', cfg.scriptName]);
    }
  }

  if ((runner === 'auto' || runner === 'docker' || runner === 'podman') && cfg.dockerImage.trim()) {
    const imageTag = cfg.dockerImage.trim();
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine && (await probes.containerImageExists(containerEngine, imageTag))) {
      const dockerPlatform = resolveDefaultDockerPlatform(
        cfg.platform ?? process.platform,
        cfg.arch ?? process.arch,
        cfg.dockerPlatform ?? ''
      );
      return buildContainerCommand(
        containerEngine,
        imageTag,
        dockerPlatform,
        cfg.workDir,
        ['salome', '-t', cfg.scriptName],
        { platform: cfg.platform }
      );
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
      return buildSingularityCommand(singEngine, sifPath, cfg.workDir, innerContainerArgs);
    }
  }

  // 3. Docker / Podman (`dolfinx/dolfinx:stable` or custom image)
  if ((runner === 'auto' || runner === 'docker' || runner === 'podman') && cfg.dockerImage.trim()) {
    const imageTag = cfg.dockerImage.trim();
    const containerEngine = await resolveContainerEngineForRunner(runner, probes);
    if (containerEngine && (await probes.containerImageExists(containerEngine, imageTag))) {
      return buildContainerCommand(containerEngine, imageTag, undefined, cfg.workDir, innerContainerArgs, {
        platform: cfg.platform,
      });
    }
  }

  return null;
}
