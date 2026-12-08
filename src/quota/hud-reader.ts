import fs from 'node:fs';
import path from 'node:path';

import { readRegularFileSync } from '../core/fs-utils.ts';
import { isRecord } from '../core/guards.ts';
import { resolveCliCacheDir } from '../core/paths.ts';
import type { AccountQuotaSnapshot, QuotaBucketSnapshot, ReadHudQuotaOptions } from '../types.ts';
import { normalizeQuotaBucket, sortQuotaBuckets } from './normalize.ts';

const ENVELOPE_PREFIX = 'agy_hud_snapshot_';
const ENVELOPE_SUFFIX = '.json';
const MAX_SCAN_ENTRIES = 512;
const MAX_CANDIDATE_READS = 16;
const MAX_ENVELOPE_BYTES = 512 * 1024;
const MAX_FUTURE_SKEW_MS = 60_000;
const MAX_UNFLOORED_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface EnvelopeCandidate {
  readonly filePath: string;
  readonly mtimeMs: number;
}

function extractQuotaBucketsFromEnvelope(rawQuota: unknown): QuotaBucketSnapshot[] {
  if (!isRecord(rawQuota)) return [];
  const buckets: QuotaBucketSnapshot[] = [];
  const seen = new Set<string>();

  for (const [key, entry] of Object.entries(rawQuota)) {
    if (buckets.length >= 16) break;
    if (!isRecord(entry) || entry.disabled === true) continue;
    const rawFrac =
      typeof entry.remainingFraction === 'number'
        ? entry.remainingFraction
        : typeof entry.remaining_fraction === 'number'
          ? entry.remaining_fraction
          : null;
    const rawIso = entry.resetTimeIso ?? entry.reset_time ?? null;
    const rawSec = entry.resetTimeSec;
    const normalized = normalizeQuotaBucket(key, rawFrac, rawIso, rawSec);
    if (normalized === null || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    buckets.push(normalized);
  }

  return sortQuotaBuckets(buckets);
}

export function readLatestAgyHudQuota(options: ReadHudQuotaOptions = {}): AccountQuotaSnapshot | null {
  const cacheDir = options.cacheDir ?? resolveCliCacheDir(options.env);
  const nowMs = options.nowMs ?? Date.now();
  const minUpdatedAtMs = options.minUpdatedAtMs ?? null;

  let names: string[];
  try {
    names = fs.readdirSync(cacheDir);
  } catch {
    return null;
  }

  const candidates: EnvelopeCandidate[] = [];
  let scanned = 0;
  for (const name of names) {
    if (scanned >= MAX_SCAN_ENTRIES) break;
    if (!name.startsWith(ENVELOPE_PREFIX) || !name.endsWith(ENVELOPE_SUFFIX)) continue;
    scanned += 1;
    const filePath = path.join(cacheDir, name);
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > MAX_ENVELOPE_BYTES) {
        continue;
      }
      if (minUpdatedAtMs !== null && stat.mtimeMs + 1000 < minUpdatedAtMs) {
        continue;
      }
      candidates.push({ filePath, mtimeMs: stat.mtimeMs });
    } catch {
      continue;
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let bestTimestampMs = -1;
  let bestSnapshot: AccountQuotaSnapshot | null = null;

  for (const candidate of candidates.slice(0, MAX_CANDIDATE_READS)) {
    let parsed: unknown;
    try {
      const raw = readRegularFileSync(candidate.filePath, MAX_ENVELOPE_BYTES);
      if (raw === null) continue;
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const updatedAtMs =
      typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)
        ? parsed.updatedAtMs
        : typeof parsed.heartbeatAtMs === 'number' && Number.isFinite(parsed.heartbeatAtMs)
          ? parsed.heartbeatAtMs
          : null;
    if (updatedAtMs === null || updatedAtMs <= 0) continue;
    if (updatedAtMs > nowMs + MAX_FUTURE_SKEW_MS) continue;
    if (minUpdatedAtMs !== null) {
      if (updatedAtMs <= minUpdatedAtMs) continue;
    } else if (nowMs - updatedAtMs > MAX_UNFLOORED_AGE_MS) {
      continue;
    }
    if (updatedAtMs <= bestTimestampMs) continue;

    const buckets = extractQuotaBucketsFromEnvelope(parsed.quota);
    if (buckets.length === 0) continue;

    bestTimestampMs = updatedAtMs;
    bestSnapshot = {
      capturedAt: new Date(updatedAtMs).toISOString(),
      source: 'agy-hud',
      buckets,
    };
  }

  return bestSnapshot;
}
