import fs from 'node:fs';
import path from 'node:path';

import { nonEmptyStr } from './guards.ts';
import { resolveHomeDir } from './paths.ts';

const DEFAULT_WINDOWS_ROOT = 'C:\\Windows';
// Supported Windows versions always install into <drive>:\Windows; any other SystemRoot is treated as tampered.
const WINDOWS_SYSTEM_ROOT_RE = /^[A-Za-z]:\\Windows$/i;
// Root-relative (\tools) and drive-relative (D:tools) paths depend on the current drive or directory.
const WINDOWS_FULLY_QUALIFIED_RE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/;
const UNSAFE_WINDOWS_BATCH_PATH_RE = /["\r\n&|<>^%!]/;
const SAFE_WINDOWS_BATCH_ARG_RE = /^[A-Za-z0-9._:=/-]+$/;
// macOS /usr/local/bin is user-writable under Intel Homebrew, so it is not a system dir there.
const POSIX_SYSTEM_DIRS: Readonly<Record<string, readonly string[]>> = {
  darwin: ['/usr/bin', '/bin', '/usr/sbin', '/sbin'],
  linux: ['/usr/bin', '/bin', '/usr/local/bin'],
};

export interface PathEntries {
  readonly trusted: readonly string[];
  readonly rejected: readonly string[];
}

export function isFullyQualifiedPath(entry: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? WINDOWS_FULLY_QUALIFIED_RE.test(entry) : path.posix.isAbsolute(entry);
}

// Relative PATH entries, and empty ones on POSIX, resolve against the cwd, so a hostile working directory could plant
// helpers there. Windows commonly ends PATH with ';', and that empty entry is not a cwd lookup, so it is dropped.
export function partitionPathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): PathEntries {
  const raw = nonEmptyStr(env.PATH) ?? nonEmptyStr(env.Path) ?? '';
  if (raw.length === 0) return { trusted: [], rejected: [] };
  const trusted: string[] = [];
  const rejected: string[] = [];
  for (const entry of raw.split(platform === 'win32' ? ';' : ':')) {
    if (platform === 'win32' && entry.length === 0) continue;
    (isFullyQualifiedPath(entry, platform) ? trusted : rejected).push(entry);
  }
  return { trusted, rejected };
}

export function trustedSystemDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): readonly string[] {
  if (platform !== 'win32') return POSIX_SYSTEM_DIRS[platform] ?? [];
  const rawRoot = nonEmptyStr(env.SystemRoot) ?? nonEmptyStr(env.SYSTEMROOT);
  const root = rawRoot !== undefined && WINDOWS_SYSTEM_ROOT_RE.test(rawRoot) ? rawRoot : DEFAULT_WINDOWS_ROOT;
  const system32 = path.win32.join(root, 'System32');
  return [system32, path.win32.join(system32, 'WindowsPowerShell', 'v1.0')];
}

function isExecutableFileSync(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') return true;
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function findExecutableInDirs(
  dirs: readonly string[],
  names: readonly string[],
  platform: NodeJS.Platform,
): string | null {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFileSync(candidate, platform)) return candidate;
    }
  }
  return null;
}

// OS helpers receive secrets over stdin, so fixed system dirs win over PATH and relative PATH entries are never searched.
export function resolveTrustedCommand(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  if (name.includes('/') || name.includes('\\')) return null;
  const fileName = platform === 'win32' && path.win32.extname(name) === '' ? `${name}.exe` : name;
  return findExecutableInDirs(
    [...trustedSystemDirs(env, platform), ...partitionPathEntries(env, platform).trusted],
    [fileName],
    platform,
  );
}

export function findOfficialAgyBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const dirs = [...partitionPathEntries(env, platform).trusted];
  const home = resolveHomeDir(env);
  if (platform !== 'win32' && isFullyQualifiedPath(home, platform)) {
    const localBin = path.join(home, '.local', 'bin');
    if (!dirs.includes(localBin)) {
      dirs.push(localBin);
    }
  }
  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat', 'agy'] : ['agy'];
  return findExecutableInDirs(dirs, names, platform);
}

export interface OfficialAgyCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly windowsVerbatimArguments?: boolean;
}

export function buildOfficialAgyCommand(
  binPath: string,
  agyArgs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): OfficialAgyCommandSpec {
  const isWindowsBatch = platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath);
  if (!isWindowsBatch) {
    return { command: binPath, args: [...agyArgs] };
  }
  if (UNSAFE_WINDOWS_BATCH_PATH_RE.test(binPath)) {
    throw new Error('Refusing to invoke unsafe Windows batch path for official "agy" CLI.');
  }
  for (const arg of agyArgs) {
    if (!SAFE_WINDOWS_BATCH_ARG_RE.test(arg)) {
      throw new Error('Refusing to pass unsafe argument to Windows batch shim for official "agy" CLI.');
    }
  }
  const rawComSpec = nonEmptyStr(env.ComSpec);
  const safeComSpec =
    rawComSpec !== undefined &&
    isFullyQualifiedPath(rawComSpec, 'win32') &&
    !UNSAFE_WINDOWS_BATCH_PATH_RE.test(rawComSpec) &&
    path.win32.basename(rawComSpec).toLowerCase() === 'cmd.exe'
      ? rawComSpec
      : 'cmd.exe';
  const joinedArgs = agyArgs.length > 0 ? ` ${agyArgs.join(' ')}` : '';
  return {
    command: safeComSpec,
    args: ['/d', '/s', '/c', `""${binPath}"${joinedArgs}"`],
    windowsVerbatimArguments: true,
  };
}
