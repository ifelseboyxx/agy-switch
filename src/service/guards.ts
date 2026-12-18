import { MAX_ALIAS_LENGTH } from '../core/constants.ts';
import { isValidAlias, sanitizeDiagnosticText } from '../core/guards.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { findAccountByCredential, findAccountByQuery, findClosestAccountAlias } from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountRecord,
  CurrentStatus,
  DecodedCredentialSummary,
  RunningProcessInfo,
  SwitchAccountOptions,
  SwitchGuardPrompt,
} from '../types.ts';
import { AccountError, backupFingerprintMismatch, sessionChanged } from './account-error.ts';

export function chooseDefaultAlias(summary: DecodedCredentialSummary, existing: readonly AccountRecord[]): string {
  const taken = new Set(existing.map((acc) => acc.alias.toLowerCase()));
  const candidates: string[] = [];

  if (summary.email !== null) {
    const localPart = summary.email.split('@')[0] ?? '';
    const cleanedLocal = localPart.replace(/[^A-Za-z0-9._+-]/g, '-').replace(/^-+|-+$/g, '');
    if (isValidAlias(cleanedLocal)) {
      candidates.push(cleanedLocal);
    }
    if (isValidAlias(summary.email)) candidates.push(summary.email);
  }
  const fallbackBase = candidates[0] ?? `account-${summary.tokenFingerprint.slice(0, 8)}`;
  if (candidates.length === 0) candidates.push(fallbackBase);

  for (const candidate of candidates) {
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const ending = `-${suffix}`;
    const candidate = fallbackBase.slice(0, MAX_ALIAS_LENGTH - ending.length) + ending;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new AccountError({ code: 'alias-exhausted' }, 'Unable to generate a unique alias; pass --alias explicitly.');
}

export function assertAliasAvailable(
  accounts: readonly AccountRecord[],
  alias: string,
  ignoreAccountId?: string,
): void {
  const lower = alias.toLowerCase();
  const conflict = accounts.find((acc) => acc.alias.toLowerCase() === lower && acc.id !== ignoreAccountId);
  if (conflict !== undefined) {
    throw new AccountError(
      { code: 'alias-conflict', alias },
      `Alias "${alias}" is already used by account "${conflict.email ?? conflict.id}".`,
    );
  }
}

export function isSameCredential(a: DecodedCredentialSummary | null, b: DecodedCredentialSummary): boolean {
  if (a === null) return false;
  if (a.email !== null && b.email !== null && a.email === b.email) return true;
  return a.tokenFingerprint === b.tokenFingerprint;
}

export function assertVaultIdentityMatches(record: AccountRecord, decoded: DecodedCredentialSummary): void {
  const idEmail = record.id.startsWith('email:') ? record.id.slice('email:'.length) : null;
  if (idEmail !== null && record.email !== null && idEmail !== record.email) {
    throw new AccountError(
      { code: 'backup-identity', alias: record.alias },
      `Vault integrity mismatch for "${record.alias}": account id does not match email.`,
    );
  }
  const expectedEmail = record.email ?? idEmail;
  if (expectedEmail !== null) {
    if (decoded.email === null) {
      throw new AccountError(
        { code: 'backup-identity', alias: record.alias },
        `Vault integrity mismatch for "${record.alias}": expected "${expectedEmail}" but decoded credential has no email.`,
      );
    }
    if (expectedEmail !== decoded.email) {
      throw new AccountError(
        { code: 'backup-identity', alias: record.alias },
        `Vault integrity mismatch for "${record.alias}": expected "${expectedEmail}" but found "${decoded.email}".`,
      );
    }
    return;
  }
  if (record.tokenFingerprint !== decoded.tokenFingerprint) {
    throw backupFingerprintMismatch(record.alias);
  }
}

export async function detectAndCheckProcessGuard(
  detectProcesses: () => Promise<readonly RunningProcessInfo[]>,
  options: SwitchAccountOptions,
): Promise<readonly RunningProcessInfo[]> {
  let running: readonly RunningProcessInfo[];
  try {
    running = await detectProcesses();
  } catch (err: unknown) {
    if (options.force === true) {
      return [];
    }
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'process probe failed');
    const prompt: SwitchGuardPrompt = {
      reason: 'process-probe-failed',
      message: `Unable to verify whether Antigravity processes are running (${detail}).`,
    };
    if (options.confirmProceed !== undefined) {
      const allowed = await options.confirmProceed(prompt);
      if (!allowed) {
        throw new AccountError(
          { code: 'probe-cancelled' },
          'Operation cancelled because running Antigravity processes could not be verified.',
        );
      }
      return [];
    }
    throw new AccountError(
      { code: 'process-probe', detail },
      `Unable to verify whether Antigravity is running (${detail}). Close active sessions and re-run with --force to override.`,
    );
  }
  await checkProcessGuard(running, options);
  return running;
}

export function formatRunningProcessList(running: readonly RunningProcessInfo[]): string {
  return running
    .map((p) => {
      const turns =
        p.activeTurns !== undefined && p.activeTurns > 0
          ? `, ${p.activeTurns} active ${p.activeTurns === 1 ? 'turn' : 'turns'}`
          : '';
      return `${p.kind} (pid ${p.pid}${turns})`;
    })
    .join(', ');
}

export async function checkProcessGuard(
  running: readonly RunningProcessInfo[],
  options: SwitchAccountOptions,
): Promise<void> {
  if (running.length === 0 || options.force === true) return;
  const summary = formatRunningProcessList(running);
  const hasServer = running.some((p) => p.kind === 'agy-server');
  const promptMessage = hasServer
    ? `Active Antigravity process detected: ${summary}. Background "agy server" keeps its loaded token until stopped or restarted ("agy server stop" / "agy server restart"); close active sessions as well.`
    : `Active Antigravity process detected: ${summary}. Active sessions will not pick up the new account until restarted.`;
  const prompt: SwitchGuardPrompt = {
    reason: 'running-processes',
    message: promptMessage,
    processes: running,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new AccountError(
        { code: 'running-cancelled' },
        'Operation cancelled because Antigravity is currently running.',
      );
    }
    return;
  }
  const refusedMessage = hasServer
    ? `Refused to modify credentials while Antigravity is running (${summary}). Stop or restart background "agy server" ("agy server stop" / "agy server restart"), close active sessions, or pass --force.`
    : `Refused to modify credentials while Antigravity is running (${summary}). Close active sessions first or pass --force.`;
  throw new AccountError({ code: 'process-running', detail: summary, hasServer }, refusedMessage);
}

export async function checkUnsavedActiveGuard(
  activeSummary: DecodedCredentialSummary,
  options: SwitchAccountOptions,
): Promise<void> {
  if (options.discardUnsaved === true) return;
  const label = activeSummary.email ?? `fingerprint:${activeSummary.tokenFingerprint.slice(0, 8)}`;
  const prompt: SwitchGuardPrompt = {
    reason: 'unsaved-active',
    message: `Current active session (${label}) is not saved in the vault. Switching without saving will lose this session.`,
    activeEmail: activeSummary.email,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new AccountError(
        { code: 'unsaved-cancelled' },
        'Operation cancelled to protect unsaved active session. Run "agy-switch save" first.',
      );
    }
    return;
  }
  throw new AccountError(
    { code: 'unsaved', detail: label },
    `Current active session (${label}) is not saved. Run "agy-switch save" first or pass --discard-unsaved.`,
  );
}

export function assertExpectedSession(
  credential: DecodedCredentialSummary | null,
  expected: string | null | undefined,
): void {
  if (expected !== undefined && (credential?.payloadFingerprint ?? null) !== expected) {
    throw sessionChanged();
  }
}

export function buildCurrentStatus(rawActive: string | null, accounts: readonly AccountRecord[]): CurrentStatus {
  if (rawActive === null || rawActive.trim().length === 0) {
    return { signedIn: false, credential: null, matchedAccount: null, unsaved: false, tokenDrifted: false };
  }
  const credential = decodeCredentialOffline(rawActive);
  const matchedAccount = findAccountByCredential(accounts, credential);
  return {
    signedIn: true,
    credential,
    matchedAccount,
    unsaved: matchedAccount === null,
    tokenDrifted: matchedAccount !== null && matchedAccount.payloadFingerprint !== credential.payloadFingerprint,
  };
}

export function matchesVaultFingerprints(account: AccountRecord, summary: DecodedCredentialSummary): boolean {
  return (
    account.tokenFingerprint === summary.tokenFingerprint && account.payloadFingerprint === summary.payloadFingerprint
  );
}

export function resolveSwitchTarget(
  index: Pick<AccountIndex, 'accounts' | 'previousAccountId'>,
  active: AccountRecord | null,
  query: string,
): AccountRecord {
  const { accounts, previousAccountId } = index;
  if (query.trim() === '-') {
    const previous = accounts.find((acc) => acc.id === previousAccountId && acc.id !== active?.id);
    if (previous !== undefined) return previous;
    if (accounts.length === 2 && active !== null) {
      const other = accounts.find((acc) => acc.id !== active.id);
      if (other !== undefined) return other;
    }
    throw new AccountError(
      { code: 'no-previous' },
      'No previous account to switch back to yet. Run "agy-switch list" to inspect saved accounts.',
    );
  }
  return resolveSavedAccount(accounts, query);
}

export function resolveSavedAccount(accounts: readonly AccountRecord[], query: string): AccountRecord {
  const target = findAccountByQuery(accounts, query);
  if (target !== null) return target;
  const closest = findClosestAccountAlias(accounts, query);
  const hint = closest !== null ? ` Did you mean "${closest.alias}"?` : '';
  throw new AccountError(
    { code: 'account-missing', query, suggestion: closest?.alias },
    `Account "${query}" not found.${hint} Run "agy-switch list" to inspect saved accounts.`,
  );
}
