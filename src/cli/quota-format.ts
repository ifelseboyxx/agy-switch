import { formatQuotaResetDuration, resolveQuotaBuckets } from '../quota/normalize.ts';
import type { AccountQuotaSnapshot, CliLocale, ResolvedQuotaBucket } from '../types.ts';
import { getQuotaMessages, type QuotaMessages } from './i18n.ts';
import {
  GLYPH,
  accent,
  danger,
  formatIdentity,
  formatRelativeTime,
  muted,
  padEndVisible,
  strong,
  success,
  visibleLength,
  warning,
} from './ui-tokens.ts';

function paintQuotaPct(pct: number, text: string, color: boolean): string {
  if (pct >= 50) return success(text, color);
  if (pct >= 20) return warning(text, color);
  return danger(text, color);
}

function findBucket(buckets: readonly ResolvedQuotaBucket[], id: string): ResolvedQuotaBucket | undefined {
  return buckets.find((b) => b.id === id);
}

function formatWindowSegment(
  prefix: string,
  bucket: ResolvedQuotaBucket,
  color: boolean,
  compact: boolean,
  q: QuotaMessages,
): string {
  const val = bucket.windowExpired ? muted('100%', color) : paintQuotaPct(bucket.remainingPct, bucket.pctText, color);
  if (bucket.windowExpired) {
    return `${muted(prefix, color)} ${val}${compact ? '' : muted(q.windowResetSuffix, color)}`;
  }
  const rst = !compact && bucket.resetRemainingSec !== null ? formatQuotaResetDuration(bucket.resetRemainingSec) : '';
  const rstPart = rst.length > 0 ? muted(` (${rst})`, color) : '';
  return `${muted(prefix, color)} ${val}${rstPart}`;
}

export function formatQuotaCompactBadge(
  snapshot: AccountQuotaSnapshot | null | undefined,
  color: boolean,
  nowMs: number = Date.now(),
  compact: boolean = false,
  locale: CliLocale = 'en',
): string {
  const buckets = resolveQuotaBuckets(snapshot, nowMs);
  if (buckets.length === 0) return '';

  const q = getQuotaMessages(locale);
  if (buckets.every((b) => b.windowExpired)) {
    return muted(compact ? q.compactResetShort : q.compactResetFull, color);
  }

  const g5h = findBucket(buckets, 'gemini-5h');
  const g7d = findBucket(buckets, 'gemini-weekly');
  const p5h = findBucket(buckets, '3p-5h');
  const p7d = findBucket(buckets, '3p-weekly');

  const has3pUsage =
    (p5h !== undefined && !p5h.windowExpired && p5h.remainingPct < 99.995) ||
    (p7d !== undefined && !p7d.windowExpired && p7d.remainingPct < 99.995);

  const parts: string[] = [];
  if (g5h !== undefined && g7d !== undefined) {
    const v5 = paintQuotaPct(g5h.remainingPct, g5h.pctText, color);
    const v7 = paintQuotaPct(g7d.remainingPct, g7d.pctText, color);
    parts.push(
      compact || has3pUsage
        ? `${muted('G', color)} ${v5}${muted('/', color)}${v7}`
        : `${muted('G 5h', color)} ${v5} ${muted(`${GLYPH.dot} 7d`, color)} ${v7}`,
    );
  } else if (g5h !== undefined) {
    parts.push(`${muted('G 5h', color)} ${paintQuotaPct(g5h.remainingPct, g5h.pctText, color)}`);
  } else if (g7d !== undefined) {
    parts.push(`${muted('G 7d', color)} ${paintQuotaPct(g7d.remainingPct, g7d.pctText, color)}`);
  }

  if (has3pUsage) {
    if (p5h !== undefined && p7d !== undefined) {
      parts.push(
        `${muted('C', color)} ${paintQuotaPct(p5h.remainingPct, p5h.pctText, color)}${muted('/', color)}${paintQuotaPct(p7d.remainingPct, p7d.pctText, color)}`,
      );
    } else if (p5h !== undefined) {
      parts.push(`${muted('C 5h', color)} ${paintQuotaPct(p5h.remainingPct, p5h.pctText, color)}`);
    } else if (p7d !== undefined) {
      parts.push(`${muted('C 7d', color)} ${paintQuotaPct(p7d.remainingPct, p7d.pctText, color)}`);
    }
  }

  if (parts.length === 0) {
    const first = buckets[0];
    if (first !== undefined) {
      parts.push(`${muted(first.shortLabel, color)} ${paintQuotaPct(first.remainingPct, first.pctText, color)}`);
    }
  }

  return parts.join(muted(` ${GLYPH.dot} `, color));
}

export function formatQuotaDetailLine(
  snapshot: AccountQuotaSnapshot | null | undefined,
  color: boolean,
  nowMs: number = Date.now(),
  options: { readonly compact?: boolean; readonly includeAge?: boolean; readonly locale?: CliLocale } = {},
): string {
  const buckets = resolveQuotaBuckets(snapshot, nowMs);
  if (buckets.length === 0 || snapshot === null || snapshot === undefined) return '';
  const compact = options.compact === true;
  const locale = options.locale ?? 'en';
  const q = getQuotaMessages(locale);

  const g5h = findBucket(buckets, 'gemini-5h');
  const g7d = findBucket(buckets, 'gemini-weekly');
  const argon = findBucket(buckets, 'gemini-argon-wtu-weekly');
  const p5h = findBucket(buckets, '3p-5h');
  const p7d = findBucket(buckets, '3p-weekly');

  const groups: string[] = [];

  const geminiParts: string[] = [];
  if (g5h !== undefined) geminiParts.push(formatWindowSegment('5h', g5h, color, compact, q));
  if (g7d !== undefined) geminiParts.push(formatWindowSegment('7d', g7d, color, compact, q));
  if (!compact && argon !== undefined) geminiParts.push(formatWindowSegment('Argon 7d', argon, color, compact, q));
  if (geminiParts.length > 0) {
    groups.push(`${accent('Gemini', color)} ${geminiParts.join(muted(` ${GLYPH.dot} `, color))}`);
  }

  const thirdPartyBuckets = [p5h, p7d].filter((b): b is ResolvedQuotaBucket => b !== undefined);
  if (thirdPartyBuckets.length > 0) {
    const allFull = thirdPartyBuckets.every((b) => b.remainingPct >= 99.995 && !b.windowExpired);
    if (allFull) {
      if (!compact) {
        groups.push(`${muted('Claude/GPT', color)} ${success('100%', color)}`);
      }
    } else {
      const pParts: string[] = [];
      if (p5h !== undefined) pParts.push(formatWindowSegment('5h', p5h, color, compact, q));
      if (p7d !== undefined) pParts.push(formatWindowSegment('7d', p7d, color, compact, q));
      groups.push(`${strong('Claude/GPT', color)} ${pParts.join(muted(` ${GLYPH.dot} `, color))}`);
    }
  }

  if (groups.length === 0) {
    groups.push(
      buckets
        .slice(0, compact ? 2 : 4)
        .map((b) => formatWindowSegment(b.label, b, color, compact, q))
        .join(muted(` ${GLYPH.dot} `, color)),
    );
  }

  const body = groups.join(muted('  |  ', color));
  if (options.includeAge === true) {
    const age = formatRelativeTime(snapshot.capturedAt, nowMs, locale);
    return `${body}  ${muted(`${GLYPH.dot} ${age}`, color)}`;
  }
  return body;
}

export function formatQuotaCommandReport(
  params: {
    readonly alias: string | null;
    readonly email: string | null;
    readonly quota: AccountQuotaSnapshot;
    readonly cachedFallback?: boolean;
  },
  color: boolean,
  nowMs: number = Date.now(),
  locale: CliLocale = 'en',
): string {
  const q = getQuotaMessages(locale);
  const identity =
    params.alias !== null ? formatIdentity(params.alias, params.email) : (params.email ?? q.activeSessionFallback);
  const sourceLabel = params.quota.source === 'agy-usage' ? q.sourceOfficial : q.sourceHudCache;
  const age = formatRelativeTime(params.quota.capturedAt, nowMs, locale);
  const buckets = resolveQuotaBuckets(params.quota, nowMs);
  const labelWidth = Math.max(12, ...buckets.map((b) => visibleLength(b.label)));

  const lines: string[] = [
    `${accent(GLYPH.brand, color)} ${strong(identity, color)}  ${muted(`${sourceLabel} ${GLYPH.dot} ${age}`, color)}`,
  ];
  if (params.cachedFallback === true) {
    lines.push(muted(q.cachedFallbackNote, color));
  }

  for (const bucket of buckets) {
    const pct = bucket.windowExpired
      ? muted('100%', color)
      : paintQuotaPct(bucket.remainingPct, bucket.pctText.padStart(4), color);
    const resetDetail = bucket.windowExpired
      ? muted(q.bucketResetOffline, color)
      : bucket.resetRemainingSec !== null
        ? muted(q.bucketResetsIn(formatQuotaResetDuration(bucket.resetRemainingSec)), color)
        : muted(q.bucketFull, color);
    lines.push(`  ${padEndVisible(bucket.label, labelWidth)}  ${pct}  ${resetDetail}`);
  }

  return `${lines.join('\n')}\n`;
}
