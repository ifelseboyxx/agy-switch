import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE } from '../core/constants.ts';
import { withFileLock } from '../core/fs-utils.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { readAccountIndexSync, withActiveQuotaFloor, writeAccountIndexSync } from '../store/account-store.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  DecodedCredentialSummary,
  KeyringBackend,
  PreparedAddSession,
  RunningProcessInfo,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
} from '../types.ts';
import {
  buildCurrentStatus,
  assertExpectedSession,
  checkUnsavedActiveGuard,
  detectAndCheckProcessGuard,
  isSameCredential,
} from './guards.ts';
import { mergePassiveQuotaIfAvailable } from './quota-sync.ts';
import { persistPostClearFloorOrRestore, syncDriftedTokenToVault } from './switch-commit.ts';

export interface AddFlowContext {
  readonly keyring: KeyringBackend;
  readonly switchHome: string;
  readonly vaultService: string;
  readonly lockPath: string;
  readonly verifyOutgoingSession: (account: AccountRecord | null, rawActive: string | null) => Promise<void>;
  readonly readActiveSecret: () => Promise<string | null>;
  readonly saveSecretIntoVaultLocked: (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ) => Promise<SaveAccountResult>;
  readonly detectProcesses: () => Promise<readonly RunningProcessInfo[]>;
  readonly readPassiveQuota: (minUpdatedAtMs: number | null) => AccountQuotaSnapshot | null;
}

export function createAddFlowHandlers(ctx: AddFlowContext): {
  prepareAddAccount(options?: SwitchAccountOptions): Promise<PreparedAddSession>;
  completeAddAccount(prepared: PreparedAddSession, options?: SaveAccountOptions): Promise<SaveAccountResult>;
  rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean>;
} {
  return {
    async prepareAddAccount(options: SwitchAccountOptions = {}): Promise<PreparedAddSession> {
      return withFileLock(ctx.lockPath, async () => {
        const rawActive = await ctx.readActiveSecret();
        let index = readAccountIndexSync(ctx.switchHome);
        const status = buildCurrentStatus(rawActive, index.accounts);

        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        await detectAndCheckProcessGuard(ctx.detectProcesses, options);
        let previousAccount = status.matchedAccount;
        let autoSavedAccount: AccountRecord | null = null;
        if (rawActive !== null && status.signedIn && status.unsaved && status.credential !== null) {
          if (options.autoSaveUnsaved === true) {
            const saved = await ctx.saveSecretIntoVaultLocked(rawActive, { now: options.now });
            index = readAccountIndexSync(ctx.switchHome);
            previousAccount = saved.account;
            autoSavedAccount = saved.account;
          } else {
            await checkUnsavedActiveGuard(status.credential, options);
          }
        }

        const nowIso = (options.now ?? (() => new Date()))().toISOString();
        if (previousAccount !== null) {
          const merged = mergePassiveQuotaIfAvailable(index, previousAccount, ctx.readPassiveQuota);
          index = merged.index;
          previousAccount = merged.account;
        }
        if (
          autoSavedAccount === null &&
          rawActive !== null &&
          previousAccount !== null &&
          status.credential !== null &&
          status.tokenDrifted
        ) {
          const synced = await syncDriftedTokenToVault({
            switchHome: ctx.switchHome,
            keyring: ctx.keyring,
            vaultService: ctx.vaultService,
            index,
            account: previousAccount,
            credential: status.credential,
            rawSecret: rawActive,
            nowIso,
          });
          index = synced.index;
          previousAccount = synced.account;
        }
        await ctx.verifyOutgoingSession(previousAccount, rawActive);
        const preClearIndex = withActiveQuotaFloor(index, nowIso);
        writeAccountIndexSync(ctx.switchHome, preClearIndex);

        if (rawActive !== null) {
          await ctx.keyring.delete(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
          await persistPostClearFloorOrRestore({
            keyring: ctx.keyring,
            switchHome: ctx.switchHome,
            index: preClearIndex,
            rawActive,
            preClearIso: nowIso,
            now: options.now,
          });
        }

        return {
          previousRawSecret: rawActive,
          previousSummary: status.credential,
          previousAccount,
          autoSavedAccount,
        };
      });
    },

    async completeAddAccount(
      prepared: PreparedAddSession,
      options: SaveAccountOptions = {},
    ): Promise<SaveAccountResult> {
      return withFileLock(ctx.lockPath, async () => {
        const newRaw = await ctx.readActiveSecret();
        if (newRaw === null || newRaw.trim().length === 0) {
          throw new Error('No new active session detected in OS keyring yet. Complete official sign-in first.');
        }
        const newSummary = decodeCredentialOffline(newRaw);
        if (isSameCredential(prepared.previousSummary, newSummary)) {
          throw new Error(
            `Detected the same account (${newSummary.email ?? 'matching token'}). Sign in with a different Google account.`,
          );
        }
        return ctx.saveSecretIntoVaultLocked(newRaw, options, prepared.previousAccount?.id ?? null);
      });
    },

    async rollbackAddAccount(prepared: PreparedAddSession): Promise<boolean> {
      const previousRawSecret = prepared.previousRawSecret;
      if (previousRawSecret === null) return false;
      return withFileLock(ctx.lockPath, async () => {
        const currentRaw = await ctx.readActiveSecret();
        if (currentRaw !== null && currentRaw.trim().length > 0) {
          let currentSummary: DecodedCredentialSummary;
          try {
            currentSummary = decodeCredentialOffline(currentRaw);
          } catch {
            return false;
          }
          const prevSummary = prepared.previousSummary ?? decodeCredentialOffline(previousRawSecret);
          if (currentSummary.payloadFingerprint !== prevSummary.payloadFingerprint) {
            return false;
          }
          return true;
        }
        await ctx.keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, previousRawSecret);
        const index = readAccountIndexSync(ctx.switchHome);
        writeAccountIndexSync(ctx.switchHome, withActiveQuotaFloor(index, new Date().toISOString()));
        return true;
      });
    },
  };
}
