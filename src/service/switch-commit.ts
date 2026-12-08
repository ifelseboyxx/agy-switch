import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE } from '../core/constants.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { writeVaultSecret } from '../keyring/chunked.ts';
import { upsertAccountInIndex, withActiveQuotaFloor, writeAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountIndex,
  AccountRecord,
  DecodedCredentialSummary,
  KeyringBackend,
  SwitchAccountOptions,
} from '../types.ts';
import { assertVaultIdentityMatches } from './guards.ts';

export async function syncDriftedTokenToVault(params: {
  readonly keyring: KeyringBackend;
  readonly vaultService: string;
  readonly index: AccountIndex;
  readonly account: AccountRecord;
  readonly credential: DecodedCredentialSummary;
  readonly rawSecret: string;
  readonly nowIso: string;
}): Promise<{ readonly index: AccountIndex; readonly account: AccountRecord }> {
  assertVaultIdentityMatches(params.account, params.credential);
  await writeVaultSecret(params.keyring, params.vaultService, params.account.id, params.rawSecret);
  const refreshed: AccountRecord = {
    ...params.account,
    tokenFingerprint: params.credential.tokenFingerprint,
    payloadFingerprint: params.credential.payloadFingerprint,
    updatedAt: params.nowIso,
  };
  return {
    index: upsertAccountInIndex(params.index, refreshed),
    account: refreshed,
  };
}

async function rollbackActiveSlot(keyring: KeyringBackend, rawActive: string | null): Promise<void> {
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
  readonly targetSummary: DecodedCredentialSummary;
  readonly rawActive: string | null;
  readonly previousAccount: AccountRecord | null;
  readonly options: SwitchAccountOptions;
}

export async function commitSwitchCredentialAndIndex(params: CommitSwitchParams): Promise<{
  readonly switchedTarget: AccountRecord;
  readonly nextIndex: AccountIndex;
}> {
  const { keyring, switchHome, readActiveSecret, target, targetSecret, targetSummary, rawActive, options } = params;

  try {
    options.onPhase?.('writing-keyring', target.alias);
    await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, targetSecret);
    options.onPhase?.('verifying', target.alias);
    const readback = await readActiveSecret();
    if (readback === null) {
      throw new Error('Credential write verification failed: active keyring entry is empty after write.');
    }
    const verifySummary = decodeCredentialOffline(readback);
    if (verifySummary.payloadFingerprint !== targetSummary.payloadFingerprint) {
      throw new Error('Credential write verification failed: readback digest does not match target payload.');
    }
  } catch (writeErr: unknown) {
    const baseMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
    try {
      await rollbackActiveSlot(keyring, rawActive);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      const action = rawActive !== null ? 'restore previous active credential' : 'clear dirty active credential';
      throw new Error(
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
      payloadFingerprint: targetSummary.payloadFingerprint,
      lastSwitchedAt: commitIso,
    };
    nextIndex = upsertAccountInIndex(params.index, switchedTarget, params.previousAccount?.id ?? null, commitIso, true);
    writeAccountIndexSync(switchHome, nextIndex);
  } catch (indexErr: unknown) {
    const indexMsg = indexErr instanceof Error ? indexErr.message : String(indexErr);
    try {
      await rollbackActiveSlot(keyring, rawActive);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new Error(
        `Account index persistence failed after updating OS keyring (${indexMsg}), and rollback of the active keyring slot also failed (${rbMsg}). Active keyring may already point to "${target.alias}"; run "agy-switch doctor".`,
        { cause: indexErr },
      );
    }
    throw new Error(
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
      await params.keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, params.rawActive);
    } catch (rollbackErr: unknown) {
      const rbMsg = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      throw new Error(
        `Account index persistence failed after clearing active session (${indexMsg}), and restoring previous active credential also failed (${rbMsg}). Run "agy-switch doctor".`,
        { cause: indexErr },
      );
    }
    throw new Error(
      `Account index persistence failed after clearing active session (${indexMsg}); restored previous active credential.`,
      { cause: indexErr },
    );
  }
}
