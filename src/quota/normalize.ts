import { isRecord, nonEmptyStr, stripTerminalControlChars } from '../core/guards.ts';
import type { AccountQuotaSnapshot, QuotaBucketSnapshot, QuotaSource, ResolvedQuotaBucket } from '../types.ts';

const MAX_QUOTA_BUCKETS = 16;
const FULL_PCT_THRESHOLD = 99.995;
const MAX_JS_DATE_MS = 8_640_000_000_000_000;
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

interface BucketLabelSpec {
  readonly label: string;
  readonly shortLabel: string;
}

const KNOWN_BUCKET_SPECS: ReadonlyArray<readonly [string, BucketLabelSpec]> = [
  ['gemini-5h', { label: 'Gemini 5h', shortLabel: 'G5h' }],
  ['gemini-weekly', { label: 'Gemini 7d', shortLabel: 'G7d' }],
  ['gemini-argon-wtu-weekly', { label: 'Argon 7d', shortLabel: 'A7d' }],
  ['3p-5h', { label: 'Claude/GPT 5h', shortLabel: 'C5h' }],
  ['3p-weekly', { label: 'Claude/GPT 7d', shortLabel: 'C7d' }],
];

const KNOWN_BUCKET_MAP: ReadonlyMap<string, BucketLabelSpec> = new Map(KNOWN_BUCKET_SPECS);
const KNOWN_ORDER_MAP: ReadonlyMap<string, number> = new Map(KNOWN_BUCKET_SPECS.map(([id], index) => [id, index]));

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeLabelText(value: string): string {
  return stripTerminalControlChars(value).trim().slice(0, 48).trim();
}

export function parseResetTimeSec(
  iso: unknown,
  sec?: unknown,
): {
  readonly resetTimeIso: string | null;
  readonly resetTimeSec: number | null;
} {
  if (isFiniteNum(sec) && sec > 0) {
    const ms = Math.round(sec * 1000);
    if (Math.abs(ms) <= MAX_JS_DATE_MS) {
      const rounded = ms / 1000;
      const rawIso = nonEmptyStr(iso);
      const parsedIsoMs = rawIso !== undefined ? Date.parse(rawIso) : Number.NaN;
      const validIso = rawIso !== undefined && Number.isFinite(parsedIsoMs) && parsedIsoMs > 0 ? rawIso : null;
      return {
        resetTimeIso: validIso ?? new Date(ms).toISOString(),
        resetTimeSec: rounded,
      };
    }
  }
  const rawIso = nonEmptyStr(iso);
  if (rawIso !== undefined) {
    const parsedMs = Date.parse(rawIso);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return {
        resetTimeIso: rawIso,
        resetTimeSec: Math.round(parsedMs) / 1000,
      };
    }
  }
  return { resetTimeIso: null, resetTimeSec: null };
}

export function sortQuotaBuckets(buckets: readonly QuotaBucketSnapshot[]): QuotaBucketSnapshot[] {
  return [...buckets].sort((a, b) => {
    const aOrder = KNOWN_ORDER_MAP.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const bOrder = KNOWN_ORDER_MAP.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.id.localeCompare(b.id);
  });
}

export function normalizeQuotaBucket(
  rawId: string,
  remainingFraction: unknown,
  resetTimeIso: unknown,
  resetTimeSec?: unknown,
): QuotaBucketSnapshot | null {
  const id = sanitizeLabelText(rawId);
  if (id.length === 0 || UNSAFE_KEYS.has(id)) return null;
  if (!isFiniteNum(remainingFraction)) return null;
  const clamped = Math.max(0, Math.min(1, remainingFraction));
  const reset = parseResetTimeSec(resetTimeIso, resetTimeSec);
  return {
    id,
    remainingFraction: Math.round(clamped * 1_000_000) / 1_000_000,
    resetTimeIso: reset.resetTimeIso,
    resetTimeSec: reset.resetTimeSec,
  };
}

export function sanitizeQuotaSnapshot(raw: unknown): AccountQuotaSnapshot | null {
  if (!isRecord(raw)) return null;
  const capturedAt = nonEmptyStr(raw.capturedAt);
  if (capturedAt === undefined || !Number.isFinite(Date.parse(capturedAt))) return null;
  const source: QuotaSource | null = raw.source === 'agy-hud' || raw.source === 'agy-usage' ? raw.source : null;
  if (source === null || !Array.isArray(raw.buckets)) return null;

  const seen = new Set<string>();
  const buckets: QuotaBucketSnapshot[] = [];
  for (const item of raw.buckets) {
    if (buckets.length >= MAX_QUOTA_BUCKETS) break;
    if (!isRecord(item)) continue;
    const rawId = nonEmptyStr(item.id);
    if (rawId === undefined) continue;
    const normalized = normalizeQuotaBucket(rawId, item.remainingFraction, item.resetTimeIso, item.resetTimeSec);
    if (normalized === null || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    buckets.push(normalized);
  }
  if (buckets.length === 0) return null;
  return {
    capturedAt,
    source,
    buckets: sortQuotaBuckets(buckets),
  };
}

export function formatRemainingQuotaPct(pct: number): { readonly text: string; readonly isFull: boolean } {
  const clamped = Math.max(0, Math.min(100, pct));
  if (clamped >= FULL_PCT_THRESHOLD) {
    return { text: '100%', isFull: true };
  }
  if (clamped >= 99) {
    return { text: '99%', isFull: false };
  }
  if (clamped > 0 && clamped < 1) {
    return { text: '<1%', isFull: false };
  }
  return { text: `${Math.round(clamped)}%`, isFull: false };
}

export function formatQuotaResetDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return '<1m';
  const totalMin = Math.floor(seconds / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const totalHr = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHr < 24) return remMin > 0 ? `${totalHr}h${remMin}m` : `${totalHr}h`;
  const days = Math.floor(totalHr / 24);
  const remHr = totalHr % 24;
  return remHr > 0 ? `${days}d${remHr}h` : `${days}d`;
}

export function resolveQuotaBuckets(
  snapshot: AccountQuotaSnapshot | null | undefined,
  nowMs: number = Date.now(),
): readonly ResolvedQuotaBucket[] {
  if (snapshot === null || snapshot === undefined || snapshot.buckets.length === 0) {
    return [];
  }
  const nowSec = nowMs / 1000;
  const resolved: ResolvedQuotaBucket[] = [];

  for (const bucket of sortQuotaBuckets(snapshot.buckets)) {
    const spec = KNOWN_BUCKET_MAP.get(bucket.id);
    const fallbackLabel = sanitizeLabelText(bucket.id) || 'quota';
    const label = spec?.label ?? fallbackLabel;
    const shortLabel = spec?.shortLabel ?? fallbackLabel;
    const resetTimeSec =
      bucket.resetTimeSec !== null && Number.isFinite(bucket.resetTimeSec) && bucket.resetTimeSec > 0
        ? bucket.resetTimeSec
        : parseResetTimeSec(bucket.resetTimeIso).resetTimeSec;
    const rawRemSec = resetTimeSec !== null ? resetTimeSec - nowSec : null;
    const windowExpired = rawRemSec !== null && rawRemSec <= 0;
    const remainingPct = windowExpired ? 100 : Math.max(0, Math.min(100, bucket.remainingFraction * 100));
    const formatted = formatRemainingQuotaPct(remainingPct);
    const resetRemainingSec =
      !windowExpired && !formatted.isFull && rawRemSec !== null && rawRemSec > 0 ? rawRemSec : null;

    resolved.push({
      id: bucket.id,
      label,
      shortLabel,
      remainingPct,
      pctText: formatted.text,
      resetRemainingSec,
      windowExpired,
    });
  }
  return resolved;
}

export function isQuotaSnapshotNewer(
  candidate: AccountQuotaSnapshot,
  existing: AccountQuotaSnapshot | null | undefined,
): boolean {
  if (existing === null || existing === undefined) return true;
  const candMs = Date.parse(candidate.capturedAt);
  const existMs = Date.parse(existing.capturedAt);
  if (!Number.isFinite(candMs)) return false;
  if (!Number.isFinite(existMs)) return true;
  if (candMs > existMs) return true;
  if (candMs === existMs && candidate.source === 'agy-usage' && existing.source !== 'agy-usage') {
    return true;
  }
  return false;
}
