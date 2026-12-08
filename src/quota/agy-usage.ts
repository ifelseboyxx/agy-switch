import fs from 'node:fs';
import path from 'node:path';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { isRecord, nonEmptyStr, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveHomeDir } from '../core/paths.ts';
import type { AccountQuotaSnapshot, OfficialUsageOptions, QuotaBucketSnapshot } from '../types.ts';
import { normalizeQuotaBucket, sortQuotaBuckets } from './normalize.ts';

export const OFFICIAL_USAGE_TIMEOUT_MS = 25_000;
const UNSAFE_WINDOWS_BATCH_PATH_RE = /["\r\n&|<>^%!]/;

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

export function findOfficialAgyBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathRaw = nonEmptyStr(env.PATH) ?? nonEmptyStr(env.Path) ?? '';
  const pathSep = platform === 'win32' ? ';' : ':';
  const dirs = pathRaw.split(pathSep).filter((entry) => entry.length > 0);
  if (platform !== 'win32') {
    const localBin = path.join(resolveHomeDir(env), '.local', 'bin');
    if (!dirs.includes(localBin)) {
      dirs.push(localBin);
    }
  }

  const names = platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat', 'agy'] : ['agy'];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFileSync(candidate, platform)) {
        return candidate;
      }
    }
  }
  return null;
}

export function parseOfficialAgyUsageJson(stdout: string, now: Date = new Date()): AccountQuotaSnapshot {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    throw new Error('Official "agy usage --json" returned empty output.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: unknown) {
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'invalid JSON');
    throw new Error(`Failed to parse official "agy usage --json" output: ${detail}`);
  }

  if (!isRecord(parsed)) {
    throw new Error('Unexpected response format from official "agy usage --json".');
  }
  if (typeof parsed.status === 'string' && parsed.status.toUpperCase() !== 'SUCCESS') {
    const rawDetail = nonEmptyStr(parsed.error) ?? nonEmptyStr(parsed.response) ?? parsed.status;
    const detail = sanitizeDiagnosticText(rawDetail, parsed.status);
    throw new Error(`Official "agy usage" reported ${detail}.`);
  }

  const command = isRecord(parsed.command) ? parsed.command : null;
  const data = command !== null && isRecord(command.data) ? command.data : null;
  const groups = data !== null && Array.isArray(data.groups) ? data.groups : null;
  if (groups === null) {
    throw new Error('Official "agy usage --json" output did not contain quota groups.');
  }

  const seen = new Set<string>();
  const buckets: QuotaBucketSnapshot[] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    for (const rawBucket of group.buckets) {
      if (buckets.length >= 16) break;
      if (!isRecord(rawBucket) || rawBucket.disabled === true) continue;
      const id = nonEmptyStr(rawBucket.id);
      if (id === undefined) continue;
      const normalized = normalizeQuotaBucket(id, rawBucket.remaining_fraction, rawBucket.reset_time);
      if (normalized === null || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      buckets.push(normalized);
    }
  }

  if (buckets.length === 0) {
    throw new Error('Official "agy usage --json" returned no active quota buckets.');
  }

  return {
    capturedAt: now.toISOString(),
    source: 'agy-usage',
    buckets: sortQuotaBuckets(buckets),
  };
}

export async function fetchActiveQuotaViaOfficialCli(
  options: OfficialUsageOptions = {},
): Promise<AccountQuotaSnapshot> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const binPath = findOfficialAgyBinary(env, platform);
  if (binPath === null) {
    throw new Error(
      'Official "agy" CLI was not found on PATH. Install agy CLI for live quota checks, or view quota in Antigravity App.',
    );
  }

  const runCommand = options.runCommand ?? defaultCommandRunner;
  const isWindowsBatch = platform === 'win32' && /\.(?:cmd|bat)$/i.test(binPath);
  if (isWindowsBatch && UNSAFE_WINDOWS_BATCH_PATH_RE.test(binPath)) {
    throw new Error('Refusing to invoke unsafe Windows batch path for official "agy" CLI.');
  }
  const rawComSpec = nonEmptyStr(env.ComSpec);
  const safeComSpec =
    rawComSpec !== undefined &&
    !UNSAFE_WINDOWS_BATCH_PATH_RE.test(rawComSpec) &&
    path.win32.basename(rawComSpec).toLowerCase() === 'cmd.exe'
      ? rawComSpec
      : 'cmd.exe';
  const command = isWindowsBatch ? safeComSpec : binPath;
  const args = isWindowsBatch ? ['/d', '/s', '/c', `""${binPath}" usage --json"`] : ['usage', '--json'];
  const result = await runCommand(command, args, {
    env,
    timeoutMs: options.timeoutMs ?? OFFICIAL_USAGE_TIMEOUT_MS,
    signal: options.signal,
    ...(isWindowsBatch ? { windowsVerbatimArguments: true } : {}),
  });

  if (result.code !== 0) {
    const rawDetail = result.stderr.trim() || result.stdout.trim();
    const detail = sanitizeDiagnosticText(rawDetail, `exit code ${result.code}`);
    throw new Error(`Official "agy usage --json" failed: ${detail}`);
  }

  return parseOfficialAgyUsageJson(result.stdout, (options.now ?? (() => new Date()))());
}
