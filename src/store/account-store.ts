import { MAX_INDEX_BYTES } from '../core/constants.ts';
import { atomicWritePrivateFileSync, readRegularFileSync } from '../core/fs-utils.ts';
import {
  hasControlChars,
  isRecord,
  nonEmptyStr,
  normalizeAlias,
  normalizeAuthMethod,
  normalizeEmail,
} from '../core/guards.ts';
import { resolveIndexPath } from '../core/paths.ts';
import { sanitizeQuotaSnapshot } from '../quota/normalize.ts';
import type { AccountIndex, AccountRecord, DecodedCredentialSummary } from '../types.ts';

const INDEX_SCHEMA_VERSION = 1;
const SECRET_LEAK_GUARD_RE =
  /go-keyring-base64:|refresh_token|access_token|ya29\.|1\/\/[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const FP_ACCOUNT_ID_RE = /^fp:[a-f0-9]{16,64}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isStrictIsoTimestamp(value: string): boolean {
  return !hasControlChars(value) && ISO_TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value));
}

function validateAccountIdAndEmail(id: string, rawEmail: unknown, idx: number): string | null {
  const email = rawEmail === null || rawEmail === undefined ? null : normalizeEmail(nonEmptyStr(rawEmail));
  if (rawEmail !== null && rawEmail !== undefined && email === null) {
    throw new Error(`Invalid account entry at index ${idx}: invalid email.`);
  }
  if (id.startsWith('email:')) {
    const idEmail = normalizeEmail(id.slice('email:'.length));
    if (idEmail === null || id !== `email:${idEmail}`) {
      throw new Error(`Invalid account entry at index ${idx}: malformed email account id.`);
    }
    if (email !== idEmail) {
      throw new Error(`Invalid account entry at index ${idx}: email field must match email-keyed account id.`);
    }
    return email;
  }
  if (!FP_ACCOUNT_ID_RE.test(id)) {
    throw new Error(`Invalid account entry at index ${idx}: unsupported account id format.`);
  }
  return email;
}

function parseAccountRecord(raw: unknown, idx: number): AccountRecord {
  if (!isRecord(raw)) {
    throw new Error(`Invalid account entry at index ${idx}: expected object.`);
  }
  const id = nonEmptyStr(raw.id);
  const rawAlias = nonEmptyStr(raw.alias);
  const tokenFingerprint = nonEmptyStr(raw.tokenFingerprint);
  const payloadFingerprint = nonEmptyStr(raw.payloadFingerprint);
  const savedAt = nonEmptyStr(raw.savedAt);
  const updatedAt = nonEmptyStr(raw.updatedAt);

  if (
    id === undefined ||
    hasControlChars(id) ||
    rawAlias === undefined ||
    tokenFingerprint === undefined ||
    payloadFingerprint === undefined ||
    savedAt === undefined ||
    hasControlChars(savedAt) ||
    updatedAt === undefined ||
    hasControlChars(updatedAt)
  ) {
    throw new Error(`Invalid account entry at index ${idx}: missing required fields.`);
  }
  if (!SHA256_HEX_RE.test(tokenFingerprint) || !SHA256_HEX_RE.test(payloadFingerprint)) {
    throw new Error(`Invalid account entry at index ${idx}: invalid SHA-256 fingerprint.`);
  }
  if (!isStrictIsoTimestamp(savedAt) || !isStrictIsoTimestamp(updatedAt)) {
    throw new Error(`Invalid account entry at index ${idx}: invalid ISO timestamp.`);
  }

  const alias = normalizeAlias(rawAlias);
  const email = validateAccountIdAndEmail(id, raw.email, idx);
  const authMethod =
    raw.authMethod === null || raw.authMethod === undefined ? null : normalizeAuthMethod(nonEmptyStr(raw.authMethod));
  let lastSwitchedAt: string | null = null;
  if (raw.lastSwitchedAt !== null && raw.lastSwitchedAt !== undefined) {
    const rawLastSwitched = nonEmptyStr(raw.lastSwitchedAt);
    if (rawLastSwitched === undefined || !isStrictIsoTimestamp(rawLastSwitched)) {
      throw new Error(`Invalid account entry at index ${idx}: invalid lastSwitchedAt ISO timestamp.`);
    }
    lastSwitchedAt = rawLastSwitched;
  }
  const lastQuota = raw.lastQuota === null || raw.lastQuota === undefined ? null : sanitizeQuotaSnapshot(raw.lastQuota);

  return {
    id,
    alias,
    email,
    authMethod,
    tokenFingerprint,
    payloadFingerprint,
    savedAt,
    updatedAt,
    lastSwitchedAt,
    ...(lastQuota !== null ? { lastQuota } : {}),
  };
}

export function createEmptyIndex(): AccountIndex {
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: null,
    activeQuotaFloorAt: null,
    activeSessionEpoch: 0,
    accounts: [],
  };
}

export function readAccountIndexSync(switchHome: string): AccountIndex {
  const indexPath = resolveIndexPath(switchHome);
  const raw = readRegularFileSync(indexPath, MAX_INDEX_BYTES);
  if (raw === null) return createEmptyIndex();
  if (SECRET_LEAK_GUARD_RE.test(raw)) {
    throw new Error(`Security invariant violation: refused to load credential material from ${indexPath}.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse account index (${indexPath}): ${detail}`);
  }

  if (!isRecord(parsed) || parsed.version !== INDEX_SCHEMA_VERSION || !Array.isArray(parsed.accounts)) {
    throw new Error(`Unsupported or corrupt account index schema in ${indexPath}.`);
  }

  const accounts = parsed.accounts.map((entry, idx) => parseAccountRecord(entry, idx));
  const rawPrevId =
    parsed.previousAccountId === null || parsed.previousAccountId === undefined
      ? null
      : (nonEmptyStr(parsed.previousAccountId) ?? null);
  const previousAccountId = rawPrevId !== null && !hasControlChars(rawPrevId) ? rawPrevId : null;
  let activeQuotaFloorAt: string | null = null;
  if (parsed.activeQuotaFloorAt !== null && parsed.activeQuotaFloorAt !== undefined) {
    const rawFloor = nonEmptyStr(parsed.activeQuotaFloorAt);
    if (rawFloor === undefined || !isStrictIsoTimestamp(rawFloor)) {
      throw new Error(`Invalid activeQuotaFloorAt ISO timestamp in ${indexPath}.`);
    }
    activeQuotaFloorAt = rawFloor;
  }
  const activeSessionEpoch =
    typeof parsed.activeSessionEpoch === 'number' &&
    Number.isSafeInteger(parsed.activeSessionEpoch) &&
    parsed.activeSessionEpoch >= 0
      ? parsed.activeSessionEpoch
      : 0;
  return { version: INDEX_SCHEMA_VERSION, previousAccountId, activeQuotaFloorAt, activeSessionEpoch, accounts };
}

export function writeAccountIndexSync(switchHome: string, index: AccountIndex): void {
  const serialized = `${JSON.stringify(index, null, 2)}\n`;
  if (SECRET_LEAK_GUARD_RE.test(serialized)) {
    throw new Error('Security invariant violation: refused to serialize credential material into accounts.json.');
  }
  atomicWritePrivateFileSync(resolveIndexPath(switchHome), serialized);
}

export function findAccountByQuery(accounts: readonly AccountRecord[], query: string): AccountRecord | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return null;

  const byAlias = accounts.find((acc) => acc.alias.toLowerCase() === needle);
  if (byAlias !== undefined) return byAlias;

  const byEmail = accounts.find((acc) => acc.email !== null && acc.email.toLowerCase() === needle);
  if (byEmail !== undefined) return byEmail;

  return accounts.find((acc) => acc.id.toLowerCase() === needle) ?? null;
}

export function findAccountByCredential(
  accounts: readonly AccountRecord[],
  summary: DecodedCredentialSummary,
): AccountRecord | null {
  if (summary.email !== null) {
    const byEmail = accounts.find((acc) => acc.email === summary.email);
    if (byEmail !== undefined) return byEmail;
  }
  return accounts.find((acc) => acc.tokenFingerprint === summary.tokenFingerprint) ?? null;
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = Array.from({ length: n + 1 }, () => 0);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n] ?? Math.max(m, n);
}

export function findClosestAccountAlias(accounts: readonly AccountRecord[], query: string): AccountRecord | null {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0 || accounts.length === 0) return null;

  const prefixMatches = accounts.filter((acc) => acc.alias.toLowerCase().startsWith(needle));
  if (prefixMatches.length === 1) {
    return prefixMatches[0] ?? null;
  }

  let best: AccountRecord | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const acc of accounts) {
    const d = editDistance(needle, acc.alias.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = acc;
    }
  }
  const threshold = needle.length <= 4 ? 1 : 2;
  return bestDist <= threshold ? best : null;
}

export function upsertAccountInIndex(
  index: AccountIndex,
  record: AccountRecord,
  previousAccountId?: string | null,
  activeQuotaFloorAt?: string | null,
  bumpSessionEpoch = false,
): AccountIndex {
  const existingIdx = index.accounts.findIndex((acc) => acc.id === record.id);
  const next = [...index.accounts];
  if (existingIdx >= 0) {
    next[existingIdx] = record;
  } else {
    next.push(record);
  }
  const baseEpoch = index.activeSessionEpoch ?? 0;
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: previousAccountId !== undefined ? previousAccountId : (index.previousAccountId ?? null),
    activeQuotaFloorAt: activeQuotaFloorAt !== undefined ? activeQuotaFloorAt : (index.activeQuotaFloorAt ?? null),
    activeSessionEpoch: bumpSessionEpoch ? baseEpoch + 1 : baseEpoch,
    accounts: next,
  };
}

export function removeAccountFromIndex(index: AccountIndex, accountId: string): AccountIndex {
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: index.previousAccountId === accountId ? null : (index.previousAccountId ?? null),
    activeQuotaFloorAt: index.activeQuotaFloorAt ?? null,
    activeSessionEpoch: index.activeSessionEpoch ?? 0,
    accounts: index.accounts.filter((acc) => acc.id !== accountId),
  };
}

export function withActiveQuotaFloor(index: AccountIndex, floorIso: string, bumpSessionEpoch = true): AccountIndex {
  const baseEpoch = index.activeSessionEpoch ?? 0;
  return {
    version: INDEX_SCHEMA_VERSION,
    previousAccountId: index.previousAccountId ?? null,
    activeQuotaFloorAt: floorIso,
    activeSessionEpoch: bumpSessionEpoch ? baseEpoch + 1 : baseEpoch,
    accounts: index.accounts,
  };
}
