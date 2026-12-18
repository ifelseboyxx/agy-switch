import { defaultCommandRunner } from '../core/command-runner.ts';
import { buildOfficialAgyCommand, findOfficialAgyBinary } from '../core/executable.ts';
import { isRecord, nonEmptyStr, sanitizeDiagnosticText } from '../core/guards.ts';
import type { AccountQuotaSnapshot, OfficialUsageOptions, QuotaBucketSnapshot } from '../types.ts';
import { normalizeQuotaBucket, sortQuotaBuckets } from './normalize.ts';

export { findOfficialAgyBinary } from '../core/executable.ts';

export const OFFICIAL_USAGE_TIMEOUT_MS = 25_000;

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
  const spec = buildOfficialAgyCommand(binPath, ['usage', '--json'], env, platform);
  const result = await runCommand(spec.command, spec.args, {
    env,
    timeoutMs: options.timeoutMs ?? OFFICIAL_USAGE_TIMEOUT_MS,
    signal: options.signal,
    ...(spec.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
  });

  if (result.code !== 0) {
    const rawDetail = result.stderr.trim() || result.stdout.trim();
    const detail = sanitizeDiagnosticText(rawDetail, `exit code ${result.code}`);
    throw new Error(`Official "agy usage --json" failed: ${detail}`);
  }

  return parseOfficialAgyUsageJson(result.stdout, (options.now ?? (() => new Date()))());
}
