import { withFileLock } from '../core/fs-utils.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { isQuotaSnapshotNewer } from '../quota/normalize.ts';
import {
  findAccountByCredential,
  readAccountIndexSync,
  upsertAccountInIndex,
  writeAccountIndexSync,
} from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountQuotaSnapshot,
  AccountRecord,
  CurrentStatus,
  RefreshQuotaOptions,
  RefreshQuotaResult,
} from '../types.ts';

export function doesQuotaMatchStatus(status: CurrentStatus, refreshed: RefreshQuotaResult): boolean {
  if (!status.signedIn) return false;
  if (refreshed.account !== null) {
    return status.matchedAccount?.id === refreshed.account.id;
  }
  if (status.matchedAccount !== null) return false;
  if (refreshed.tokenFingerprint !== undefined && status.credential?.tokenFingerprint !== refreshed.tokenFingerprint) {
    return false;
  }
  if (refreshed.email !== null) {
    return status.credential?.email === refreshed.email;
  }
  return status.credential?.email === null;
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (iso === null || iso === undefined) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resolvePassiveQuotaFloorMs(index: AccountIndex, activeAccount: AccountRecord | null): number | null {
  if (activeAccount === null) return null;
  let latestBoundary = parseIsoMs(index.activeQuotaFloorAt);
  for (const acc of index.accounts) {
    const switchMs = parseIsoMs(acc.lastSwitchedAt);
    if (switchMs !== null && (latestBoundary === null || switchMs > latestBoundary)) {
      latestBoundary = switchMs;
    }
  }
  const activeSavedMs = parseIsoMs(activeAccount.savedAt);
  if (activeSavedMs !== null && (latestBoundary === null || activeSavedMs > latestBoundary)) {
    latestBoundary = activeSavedMs;
  }
  return latestBoundary;
}

export function mergePassiveQuotaIfAvailable(
  index: AccountIndex,
  account: AccountRecord,
  readPassiveQuota: (minUpdatedAtMs: number | null) => AccountQuotaSnapshot | null,
): { readonly index: AccountIndex; readonly account: AccountRecord; readonly updated: boolean } {
  const passive = readPassiveQuota(resolvePassiveQuotaFloorMs(index, account));
  if (passive === null) {
    return { index, account, updated: false };
  }
  return mergeAccountQuota(index, account, passive);
}

export function mergeAccountQuota(
  index: AccountIndex,
  account: AccountRecord,
  snapshot: AccountQuotaSnapshot,
): { readonly index: AccountIndex; readonly account: AccountRecord; readonly updated: boolean } {
  if (!isQuotaSnapshotNewer(snapshot, account.lastQuota)) {
    return { index, account, updated: false };
  }
  const nextAccount: AccountRecord = {
    ...account,
    lastQuota: snapshot,
  };
  return {
    index: upsertAccountInIndex(index, nextAccount),
    account: nextAccount,
    updated: true,
  };
}

export function applyPassiveQuotaToActive(
  index: AccountIndex,
  status: CurrentStatus,
  readPassiveQuota: (minUpdatedAtMs: number | null) => AccountQuotaSnapshot | null,
): {
  readonly index: AccountIndex;
  readonly status: CurrentStatus;
  readonly updated: boolean;
} {
  if (!status.signedIn || status.matchedAccount === null) {
    return { index, status, updated: false };
  }
  const floorMs = resolvePassiveQuotaFloorMs(index, status.matchedAccount);
  const passive = readPassiveQuota(floorMs);
  if (passive === null) {
    return { index, status, updated: false };
  }
  const merged = mergeAccountQuota(index, status.matchedAccount, passive);
  if (!merged.updated) {
    return { index, status, updated: false };
  }
  return {
    index: merged.index,
    status: {
      ...status,
      matchedAccount: merged.account,
    },
    updated: true,
  };
}

export async function persistQuotaSnapshotLocked(
  lockPath: string,
  switchHome: string,
  accountId: string,
  snapshot: AccountQuotaSnapshot,
  readActiveSecret: () => Promise<string | null>,
): Promise<{ readonly account: AccountRecord | null; readonly persisted: boolean }> {
  return withFileLock<{ readonly account: AccountRecord | null; readonly persisted: boolean }>(lockPath, async () => {
    const latest = readAccountIndexSync(switchHome);
    const target = latest.accounts.find((acc) => acc.id === accountId) ?? null;
    if (target === null) {
      return { account: null, persisted: false };
    }

    const rawActive = await readActiveSecret();
    if (rawActive === null || rawActive.trim().length === 0) {
      return { account: target, persisted: false };
    }
    const activeSummary = decodeCredentialOffline(rawActive);
    const matchedActive = findAccountByCredential(latest.accounts, activeSummary);
    if (matchedActive === null || matchedActive.id !== target.id) {
      return { account: target, persisted: false };
    }

    const snapshotMs = Date.parse(snapshot.capturedAt);
    const floorMs = resolvePassiveQuotaFloorMs(latest, target);
    if (snapshot.source === 'agy-hud' && floorMs !== null && (!Number.isFinite(snapshotMs) || snapshotMs <= floorMs)) {
      return { account: target, persisted: false };
    }

    const merged = mergeAccountQuota(latest, target, snapshot);
    if (!merged.updated) {
      return { account: target, persisted: false };
    }
    writeAccountIndexSync(switchHome, merged.index);
    return { account: merged.account, persisted: true };
  });
}

export async function persistQuotaSnapshotBestEffort(
  lockPath: string,
  switchHome: string,
  accountId: string,
  snapshot: AccountQuotaSnapshot,
  readActiveSecret: () => Promise<string | null>,
): Promise<boolean> {
  try {
    const saved = await persistQuotaSnapshotLocked(lockPath, switchHome, accountId, snapshot, readActiveSecret);
    return saved.persisted;
  } catch {
    // Passive quota caching on read paths is strictly best-effort and never blocks reads.
    return false;
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export async function refreshActiveQuotaWithRaceGuard(
  ctx: {
    readonly lockPath: string;
    readonly switchHome: string;
    readonly readActiveSecret: () => Promise<string | null>;
    readonly fetchUsage: (opts?: { readonly signal?: AbortSignal }) => Promise<AccountQuotaSnapshot>;
  },
  options: RefreshQuotaOptions = {},
): Promise<RefreshQuotaResult> {
  const indexBefore = readAccountIndexSync(ctx.switchHome);
  const floorBefore = indexBefore.activeQuotaFloorAt ?? null;
  const epochBefore = indexBefore.activeSessionEpoch ?? 0;
  const rawBefore = await ctx.readActiveSecret();
  if (rawBefore === null || rawBefore.trim().length === 0) {
    throw new Error('No active Antigravity session in OS keyring. Sign in first before refreshing quota.');
  }
  const beforeSummary = decodeCredentialOffline(rawBefore);
  const matchedBefore = findAccountByCredential(indexBefore.accounts, beforeSummary);
  const lastSwitchedBefore = matchedBefore?.lastSwitchedAt ?? null;

  const fetched = await ctx.fetchUsage({ signal: options.signal });
  if (isSignalAborted(options.signal)) {
    throw new Error('Quota refresh was cancelled.');
  }
  const quota = options.now !== undefined ? { ...fetched, capturedAt: options.now().toISOString() } : fetched;

  return withFileLock(ctx.lockPath, async () => {
    if (isSignalAborted(options.signal)) {
      throw new Error('Quota refresh was cancelled.');
    }
    const latest = readAccountIndexSync(ctx.switchHome);
    if ((latest.activeSessionEpoch ?? 0) !== epochBefore || (latest.activeQuotaFloorAt ?? null) !== floorBefore) {
      throw new Error('Active account changed while refreshing quota; discarded stale result.');
    }

    const rawAfter = await ctx.readActiveSecret();
    if (rawAfter === null || rawAfter.trim().length === 0) {
      throw new Error('Active session changed while refreshing quota; discarded stale result.');
    }
    const afterSummary = decodeCredentialOffline(rawAfter);
    if (
      afterSummary.tokenFingerprint !== beforeSummary.tokenFingerprint ||
      afterSummary.email !== beforeSummary.email
    ) {
      throw new Error('Active account changed while refreshing quota; discarded stale result.');
    }

    const matched = findAccountByCredential(latest.accounts, afterSummary);
    if (isSignalAborted(options.signal)) {
      throw new Error('Quota refresh was cancelled.');
    }
    if (matched === null) {
      return {
        account: null,
        email: afterSummary.email,
        tokenFingerprint: afterSummary.tokenFingerprint,
        quota,
        persisted: false,
      };
    }
    if (matchedBefore !== null && matched.id === matchedBefore.id && matched.lastSwitchedAt !== lastSwitchedBefore) {
      throw new Error('Active account changed while refreshing quota; discarded stale result.');
    }

    const merged = mergeAccountQuota(latest, matched, quota);
    if (merged.updated) {
      writeAccountIndexSync(ctx.switchHome, merged.index);
    }
    return {
      account: merged.account,
      email: afterSummary.email ?? matched.email,
      tokenFingerprint: afterSummary.tokenFingerprint,
      quota,
      persisted: merged.updated,
    };
  });
}
