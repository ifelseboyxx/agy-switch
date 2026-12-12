import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE } from '../core/constants.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { readVaultSecret, writeVaultSecret } from '../keyring/chunked.ts';
import { upsertAccountInIndex, withActiveQuotaFloor, writeAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountRecord,
  DecodedCredentialSummary,
  KeyringBackend,
  SwitchAccountOptions,
} from '../types.ts';
import { AccountError, backupFingerprintMismatch, rollbackFailure, sessionChanged } from './account-error.ts';
import { assertVaultIdentityMatches, matchesVaultFingerprints } from './guards.ts';

export async function readVerifiedBackup(
  keyring: KeyringBackend,
  vaultService: string,
  account: AccountRecord,
): Promise<string> {
  const raw = await readVaultSecret(keyring, vaultService, account.id);
  if (raw === null) {
    throw new AccountError(
      { code: 'backup-missing', alias: account.alias },
      `Vault credential missing for "${account.alias}" in OS keyring. Re-sign in and run "agy-switch save".`,
    );
  }
  const summary = decodeCredentialOffline(raw);
  assertVaultIdentityMatches(account, summary);
  if (!matchesVaultFingerprints(account, summary)) {
    throw backupFingerprintMismatch(account.alias);
  }
  return raw;
}

export async function assertActiveUnchanged(keyring: KeyringBackend, expected: string | null): Promise<void> {
  const current = await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
  if (current !== expected) {
    throw sessionChanged();
  }
}

export async function writeVerifiedBackup(
  keyring: KeyringBackend,
  vaultService: string,
  account: AccountRecord,
  raw: string,
): Promise<void> {
  await assertActiveUnchanged(keyring, raw);
  await writeVaultSecret(keyring, vaultService, account.id, raw);
  if ((await readVaultSecret(keyring, vaultService, account.id)) !== raw) {
    throw new AccountError(
      { code: 'backup-verification', alias: account.alias },
      `Vault write verification failed for "${account.alias}". Run "agy-switch save" before continuing.`,
    );
  }
}

export async function syncDriftedTokenToVault(params: {
  readonly switchHome: string;
  readonly keyring: KeyringBackend;
  readonly vaultService: string;
  readonly index: AccountIndex;
  readonly account: AccountRecord;
  readonly credential: DecodedCredentialSummary;
  readonly rawSecret: string;
  readonly nowIso: string;
}): Promise<{ readonly index: AccountIndex; readonly account: AccountRecord }> {
  assertVaultIdentityMatches(params.account, params.credential);
  await readVerifiedBackup(params.keyring, params.vaultService, params.account);
  await writeVerifiedBackup(params.keyring, params.vaultService, params.account, params.rawSecret);
  const refreshed: AccountRecord = {
    ...params.account,
    tokenFingerprint: params.credential.tokenFingerprint,
    payloadFingerprint: params.credential.payloadFingerprint,
    updatedAt: params.nowIso,
  };
  // A new login may abort the upcoming switch or clear, but this backup is already committed.
  const index = upsertAccountInIndex(params.index, refreshed);
  writeAccountIndexSync(params.switchHome, index);
  return { index, account: refreshed };
}

async function rollbackActiveSlot(params: CommitSwitchParams, dirtyReadback: string | null): Promise<void> {
  const { keyring, rawActive, targetSecret } = params;
  const current = await params.readActiveSecret();
  if (current !== null && current !== rawActive && current !== targetSecret && current !== dirtyReadback) {
    throw new AccountError({ code: 'session-changed' }, 'Active session changed. Left the new login intact.');
  }
  if (rawActive !== null) {
    await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, rawActive);
    return;
  }
  await keyring.delete(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
}

export interface CommitSwitchParams {
  readonly keyring: KeyringBackend;
  readonly switchHome: string;
  readonly readActiveSecret: () => Promise<string | null>;
  readonly index: AccountIndex;
  readonly target: AccountRecord;
  readonly targetSecret: string;
  readonly rawActive: string | null;
  readonly previousAccount: AccountRecord | null;
  readonly options: SwitchAccountOptions;
}

export async function commitSwitchCredentialAndIndex(params: CommitSwitchParams): Promise<{
  readonly switchedTarget: AccountRecord;
  readonly nextIndex: AccountIndex;
}> {
  const { keyring, switchHome, readActiveSecret, target, targetSecret, rawActive, options } = params;

  let dirtyReadback: string | null = null;
  try {
    await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, targetSecret);
    options.onPhase?.('verifying', target.alias);
    const readback = await readActiveSecret();
    if (readback === null) {
      throw new AccountError(
        { code: 'credential-verification', alias: target.alias },
        'Credential write verification failed: active keyring entry is empty after write.',
      );
    }
    const verifySummary = decodeCredentialOffline(readback);
    if (verifySummary.payloadFingerprint !== target.payloadFingerprint) {
      // A different identity can be an official sign-in racing the switch.
      if (target.email !== null && verifySummary.email === target.email) dirtyReadback = readback;
      throw new AccountError(
        { code: 'credential-verification', alias: target.alias },
        'Credential write verification failed: readback digest does not match target payload.',
      );
    }
  } catch (writeErr: unknown) {
    const baseMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
    try {
      await rollbackActiveSlot(params, dirtyReadback);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      const action = rawActive !== null ? 'restore previous active credential' : 'clear dirty active credential';
      throw new AccountError(
        rollbackFailure(rollbackErr),
        `${baseMsg} Rollback failed: could not ${action} (${rbMsg}). Active OS keyring slot may be inconsistent; run "agy-switch doctor".`,
        { cause: writeErr },
      );
    }
    throw writeErr;
  }

  let switchedTarget: AccountRecord;
  let nextIndex: AccountIndex;
  try {
    const commitIso = (options.now ?? (() => new Date()))().toISOString();
    switchedTarget = {
      ...target,
      lastSwitchedAt: commitIso,
    };
    nextIndex = upsertAccountInIndex(params.index, switchedTarget, params.previousAccount?.id ?? null, commitIso, true);
    writeAccountIndexSync(switchHome, nextIndex);
  } catch (indexErr: unknown) {
    const indexMsg = indexErr instanceof Error ? indexErr.message : String(indexErr);
    try {
      await rollbackActiveSlot(params, null);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new AccountError(
        rollbackFailure(rollbackErr),
        `Account index persistence failed after updating OS keyring (${indexMsg}), and rollback of the active keyring slot also failed (${rbMsg}). Active keyring may already point to "${target.alias}"; run "agy-switch doctor".`,
        { cause: indexErr },
      );
    }
    throw new AccountError(
      { code: 'index-failed' },
      `Account index persistence failed (${indexMsg}); rolled back active OS keyring slot to its previous state.`,
      { cause: indexErr },
    );
  }

  return { switchedTarget, nextIndex };
}

export async function persistPostClearFloorOrRestore(params: {
  readonly keyring: KeyringBackend;
  readonly switchHome: string;
  readonly index: AccountIndex;
  readonly rawActive: string;
  readonly preClearIso: string;
  readonly now?: () => Date;
}): Promise<void> {
  try {
    const postClearIso = (params.now ?? (() => new Date()))().toISOString();
    if (postClearIso !== params.preClearIso) {
      writeAccountIndexSync(params.switchHome, withActiveQuotaFloor(params.index, postClearIso, false));
    }
  } catch (indexErr: unknown) {
    const indexMsg = indexErr instanceof Error ? indexErr.message : String(indexErr);
    try {
      await assertActiveUnchanged(params.keyring, null);
      await params.keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, params.rawActive);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new AccountError(
        rollbackFailure(rollbackErr),
        `Account index persistence failed after clearing active session (${indexMsg}), and restoring previous active credential also failed (${rbMsg}). Run "agy-switch doctor".`,
        { cause: indexErr },
      );
    }
    throw new AccountError(
      { code: 'index-failed' },
      `Account index persistence failed after clearing active session (${indexMsg}); restored previous active credential.`,
      { cause: indexErr },
    );
  }
}
