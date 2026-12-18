import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { findOfficialAgyBinary } from '../core/executable.ts';
import { withFileLock } from '../core/fs-utils.ts';
import { normalizeAlias, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveLockPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCredentialOffline, deriveProfileId } from '../core/token-codec.ts';
import { deleteVaultSecret, readVaultSecret } from '../keyring/chunked.ts';
import { detectRunningAntigravityProcesses } from '../process/detector.ts';
import { restartAgyServerGracefully, restartDesktopAppGracefully } from '../process/restart.ts';
import { fetchActiveQuotaViaOfficialCli } from '../quota/agy-usage.ts';
import { readLatestAgyHudQuota } from '../quota/hud-reader.ts';
import {
  findAccountByCredential,
  readAccountIndexSync,
  removeAccountFromIndex,
  upsertAccountInIndex,
  withActiveQuotaFloor,
  writeAccountIndexSync,
} from '../store/account-store.ts';
import type {
  AccountRecord,
  AccountSwitcherService,
  CurrentStatus,
  DecodedCredentialSummary,
  ListAccountsResult,
  LogoutResult,
  RefreshQuotaOptions,
  RefreshQuotaResult,
  RemoveAccountResult,
  RenameAccountResult,
  RunningProcessInfo,
  SaveAccountOptions,
  SaveAccountResult,
  SwitchAccountOptions,
  SwitchAccountResult,
  SwitcherServiceDeps,
} from '../types.ts';
import { AccountError } from './account-error.ts';
import { createAddFlowHandlers } from './add-flow.ts';
import {
  assertAliasAvailable,
  assertExpectedSession,
  buildCurrentStatus,
  assertVaultIdentityMatches,
  resolveSavedAccount,
  resolveSwitchTarget,
  checkUnsavedActiveGuard,
  chooseDefaultAlias,
  detectAndCheckProcessGuard,
} from './guards.ts';
import {
  applyPassiveQuotaToActive,
  mergePassiveQuotaIfAvailable,
  persistQuotaSnapshotBestEffort,
  refreshActiveQuotaWithRaceGuard,
} from './quota-sync.ts';
import {
  assertActiveUnchanged,
  readVerifiedBackup,
  writeVerifiedBackup,
  commitSwitchCredentialAndIndex,
  persistPostClearFloorOrRestore,
  syncDriftedTokenToVault,
} from './switch-commit.ts';

export function createAccountSwitcherService(deps: SwitcherServiceDeps): AccountSwitcherService {
  const env = deps.env ?? process.env;
  const switchHome = deps.switchHome ?? resolveSwitchHome(env);
  const vaultService = deps.vaultService ?? VAULT_KEYRING_SERVICE;
  const lockPath = resolveLockPath(switchHome);
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningAntigravityProcesses({ env }));
  const restartDesktop =
    deps.restartDesktopApp ?? ((procs: readonly RunningProcessInfo[]) => restartDesktopAppGracefully(procs));
  const restartServer =
    deps.restartAgyServer ?? ((procs: readonly RunningProcessInfo[]) => restartAgyServerGracefully(procs, { env }));
  const readPassiveQuota =
    deps.readPassiveQuota ?? ((minUpdatedAtMs: number | null) => readLatestAgyHudQuota({ env, minUpdatedAtMs }));
  const fetchUsage =
    deps.fetchOfficialUsage ??
    ((opts?: { readonly signal?: AbortSignal }) => fetchActiveQuotaViaOfficialCli({ env, signal: opts?.signal }));
  const checkOfficialCli = deps.isOfficialCliAvailable ?? (() => findOfficialAgyBinary(env) !== null);

  const readActiveSecret = (): Promise<string | null> =>
    deps.keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);

  const saveSecretIntoVaultLocked = async (
    rawSecret: string,
    options: SaveAccountOptions,
    previousAccountId?: string | null,
  ): Promise<SaveAccountResult> => {
    const nowIso = (options.now ?? (() => new Date()))().toISOString();
    const index = readAccountIndexSync(switchHome);
    const summary = decodeCredentialOffline(rawSecret);
    assertExpectedSession(summary, options.expectedPayloadFingerprint);
    const existing = findAccountByCredential(index.accounts, summary);
    if (existing !== null) assertVaultIdentityMatches(existing, summary);
    const explicitAlias = options.alias !== undefined ? normalizeAlias(options.alias) : undefined;

    const alias = explicitAlias ?? existing?.alias ?? chooseDefaultAlias(summary, index.accounts);
    assertAliasAvailable(index.accounts, alias, existing?.id);
    const record: AccountRecord = {
      ...existing,
      id: existing?.id ?? deriveProfileId(summary),
      alias,
      email: summary.email ?? existing?.email ?? null,
      authMethod: summary.authMethod ?? existing?.authMethod ?? null,
      tokenFingerprint: summary.tokenFingerprint,
      payloadFingerprint: summary.payloadFingerprint,
      savedAt: existing?.savedAt ?? nowIso,
      updatedAt: nowIso,
      lastSwitchedAt: existing?.lastSwitchedAt ?? null,
    };
    await writeVerifiedBackup(deps.keyring, vaultService, record, rawSecret);
    const nextIndex = upsertAccountInIndex(index, record, previousAccountId);
    const merged = mergePassiveQuotaIfAvailable(nextIndex, record, readPassiveQuota);
    writeAccountIndexSync(switchHome, merged.index);
    return { account: merged.account, created: existing === null, updated: existing !== null };
  };

  const verifyOutgoingSession = async (account: AccountRecord | null, rawActive: string | null): Promise<void> => {
    if (account !== null && rawActive !== null) {
      const backup = await readVaultSecret(deps.keyring, vaultService, account.id);
      if (backup !== rawActive) {
        throw new AccountError(
          { code: 'backup-stale', alias: account.alias },
          `Vault backup for "${account.alias}" is missing or out of sync. Run "agy-switch save" before continuing.`,
        );
      }
    }
    await assertActiveUnchanged(deps.keyring, rawActive);
  };

  const addFlow = createAddFlowHandlers({
    verifyOutgoingSession,
    keyring: deps.keyring,
    switchHome,
    vaultService,
    lockPath,
    readActiveSecret,
    saveSecretIntoVaultLocked,
    detectProcesses,
    readPassiveQuota,
  });

  const readActiveWithPassiveQuota = async (): Promise<{
    readonly index: ReturnType<typeof readAccountIndexSync>;
    readonly status: CurrentStatus;
  }> => {
    const index = readAccountIndexSync(switchHome);
    const rawActive = await readActiveSecret();
    const baseStatus = buildCurrentStatus(rawActive, index.accounts);
    const applied = applyPassiveQuotaToActive(index, baseStatus, readPassiveQuota);
    if (
      applied.updated &&
      applied.status.matchedAccount?.lastQuota !== undefined &&
      applied.status.matchedAccount.lastQuota !== null
    ) {
      const persisted = await persistQuotaSnapshotBestEffort(
        lockPath,
        switchHome,
        applied.status.matchedAccount.id,
        applied.status.matchedAccount.lastQuota,
        readActiveSecret,
      );
      if (!persisted) {
        try {
          const freshIndex = readAccountIndexSync(switchHome);
          const freshRaw = await readActiveSecret();
          return { index: freshIndex, status: buildCurrentStatus(freshRaw, freshIndex.accounts) };
        } catch {
          return { index, status: baseStatus };
        }
      }
    }
    return { index: applied.index, status: applied.status };
  };

  return {
    switchHome,

    async getCurrentStatus(): Promise<CurrentStatus> {
      return (await readActiveWithPassiveQuota()).status;
    },

    async listAccounts(): Promise<ListAccountsResult> {
      const { index, status } = await readActiveWithPassiveQuota();
      return {
        accounts: index.accounts,
        status,
        previousAccountId: index.previousAccountId ?? null,
      };
    },

    detectRunningProcesses(): Promise<readonly RunningProcessInfo[]> {
      return detectProcesses();
    },

    async probeActiveCredential(): Promise<DecodedCredentialSummary | null> {
      const rawActive = await readActiveSecret();
      if (rawActive === null || rawActive.trim().length === 0) return null;
      try {
        return decodeCredentialOffline(rawActive);
      } catch {
        return null;
      }
    },

    isOfficialQuotaCliAvailable(): boolean {
      return checkOfficialCli();
    },

    refreshActiveQuota(options: RefreshQuotaOptions = {}): Promise<RefreshQuotaResult> {
      return refreshActiveQuotaWithRaceGuard({ lockPath, switchHome, readActiveSecret, fetchUsage }, options);
    },

    async saveCurrentAccount(options: SaveAccountOptions = {}): Promise<SaveAccountResult> {
      return withFileLock(lockPath, async () => {
        const rawActive = await readActiveSecret();
        if (rawActive === null || rawActive.trim().length === 0) {
          throw new AccountError(
            { code: 'no-session' },
            'No active Antigravity session found in OS keyring. Sign in via official agy or Antigravity first.',
          );
        }
        return saveSecretIntoVaultLocked(rawActive, options);
      });
    },

    async switchAccount(query: string, options: SwitchAccountOptions = {}): Promise<SwitchAccountResult> {
      return withFileLock(lockPath, async () => {
        options.onPhase?.('checking');
        const nowIso = (options.now ?? (() => new Date()))().toISOString();
        let index = readAccountIndexSync(switchHome);
        const rawActive = await readActiveSecret();
        const activeStatus = buildCurrentStatus(rawActive, index.accounts);

        assertExpectedSession(activeStatus.credential, options.expectedActiveFingerprint);
        const target = resolveSwitchTarget(index, activeStatus.matchedAccount, query);
        if (activeStatus.matchedAccount?.id === target.id) {
          let current = target;
          if (rawActive !== null && activeStatus.tokenDrifted && activeStatus.credential !== null) {
            options.onPhase?.('syncing-previous', target.alias);
            const synced = await syncDriftedTokenToVault({
              switchHome,
              keyring: deps.keyring,
              vaultService,
              index,
              account: target,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso,
            });
            current = synced.account;
            await assertActiveUnchanged(deps.keyring, rawActive);
          } else {
            await verifyOutgoingSession(target, rawActive);
          }
          return {
            target: current,
            previousAccount: current,
            changed: false,
            autoSavedPrevious: activeStatus.tokenDrifted,
            autoSavedUnsavedAccount: null,
            runningProcesses: [],
            appRestarted: false,
            serverRestarted: false,
          };
        }

        const targetSecret = await readVerifiedBackup(deps.keyring, vaultService, target);
        let previousAccount = activeStatus.matchedAccount;
        let autoSavedUnsavedAccount: AccountRecord | null = null;
        if (activeStatus.signedIn && activeStatus.unsaved && activeStatus.credential !== null) {
          if (options.autoSaveUnsaved === true && rawActive !== null) {
            options.onPhase?.('saving-unsaved', activeStatus.credential.email ?? undefined);
            const saved = await saveSecretIntoVaultLocked(rawActive, { now: options.now });
            index = readAccountIndexSync(switchHome);
            previousAccount = saved.account;
            autoSavedUnsavedAccount = saved.account;
          } else {
            await checkUnsavedActiveGuard(activeStatus.credential, options);
          }
        }

        const running = await detectAndCheckProcessGuard(detectProcesses, options);

        let autoSavedPrevious = false;
        if (previousAccount !== null) {
          const mergedPrev = mergePassiveQuotaIfAvailable(index, previousAccount, readPassiveQuota);
          index = mergedPrev.index;
          previousAccount = mergedPrev.account;
        }
        if (
          autoSavedUnsavedAccount === null &&
          rawActive !== null &&
          previousAccount !== null &&
          activeStatus.credential !== null
        ) {
          assertVaultIdentityMatches(previousAccount, activeStatus.credential);
          if (activeStatus.tokenDrifted) {
            options.onPhase?.('syncing-previous', previousAccount.alias);
            const synced = await syncDriftedTokenToVault({
              switchHome,
              keyring: deps.keyring,
              vaultService,
              index,
              account: previousAccount,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso: (options.now ?? (() => new Date()))().toISOString(),
            });
            index = synced.index;
            previousAccount = synced.account;
            autoSavedPrevious = true;
          }
        }

        options.onPhase?.('writing-keyring', target.alias);
        await verifyOutgoingSession(previousAccount, rawActive);
        const { switchedTarget } = await commitSwitchCredentialAndIndex({
          keyring: deps.keyring,
          switchHome,
          readActiveSecret,
          index,
          target,
          targetSecret,
          rawActive,
          previousAccount,
          options,
        });

        let appRestarted = false;
        let appRestartReason: string | undefined;
        if (options.restartApp === true && running.some((p) => p.kind === 'antigravity-app')) {
          options.onPhase?.('restarting-app');
          try {
            const restartRes = await restartDesktop(running);
            appRestarted = restartRes.restarted;
            if (!appRestarted) {
              appRestartReason = sanitizeDiagnosticText(restartRes.reason ?? '', 'Restart the app manually.');
            }
          } catch (err: unknown) {
            appRestartReason = sanitizeDiagnosticText(
              err instanceof Error ? err.message : String(err),
              'Restart the app manually.',
            );
          }
        } else if (options.restartApp === true) {
          appRestartReason = 'No running desktop app detected. Open Antigravity manually.';
        }

        let serverRestarted = false;
        let serverRestartReason: string | undefined;
        if (options.restartServer === true && running.some((p) => p.kind === 'agy-server')) {
          options.onPhase?.('restarting-server');
          try {
            const restartRes = await restartServer(running);
            serverRestarted = restartRes.restarted;
            if (!serverRestarted) {
              serverRestartReason = sanitizeDiagnosticText(
                restartRes.reason ?? '',
                'Restart background agy server manually ("agy server restart").',
              );
            }
          } catch (err: unknown) {
            serverRestartReason = sanitizeDiagnosticText(
              err instanceof Error ? err.message : String(err),
              'Restart background agy server manually ("agy server restart").',
            );
          }
        } else if (options.restartServer === true) {
          serverRestartReason = 'No running background agy server detected.';
        }

        return {
          target: switchedTarget,
          previousAccount,
          changed: true,
          autoSavedPrevious,
          autoSavedUnsavedAccount,
          runningProcesses: running,
          appRestarted,
          ...(appRestartReason !== undefined ? { appRestartReason } : {}),
          serverRestarted,
          ...(serverRestartReason !== undefined ? { serverRestartReason } : {}),
        };
      });
    },

    async renameAccount(query: string, newAlias: string): Promise<RenameAccountResult> {
      return withFileLock(lockPath, () => {
        const index = readAccountIndexSync(switchHome);
        const existing = resolveSavedAccount(index.accounts, query);
        const normalized = normalizeAlias(newAlias);
        assertAliasAvailable(index.accounts, normalized, existing.id);
        const updated: AccountRecord = {
          ...existing,
          alias: normalized,
          updatedAt: new Date().toISOString(),
        };
        writeAccountIndexSync(switchHome, upsertAccountInIndex(index, updated));
        return Promise.resolve({ account: updated, previousAlias: existing.alias });
      });
    },

    async removeAccount(query: string): Promise<RemoveAccountResult> {
      return withFileLock(lockPath, async () => {
        const index = readAccountIndexSync(switchHome);
        const existing = resolveSavedAccount(index.accounts, query);
        const rawActive = await readActiveSecret();
        const activeStatus = buildCurrentStatus(rawActive, index.accounts);
        const wasActive = activeStatus.matchedAccount?.id === existing.id;

        const vaultDeleted = await deleteVaultSecret(deps.keyring, vaultService, existing.id);
        writeAccountIndexSync(switchHome, removeAccountFromIndex(index, existing.id));
        return { removed: existing, wasActive, vaultDeleted };
      });
    },

    async logoutActiveAccount(options: SwitchAccountOptions = {}): Promise<LogoutResult> {
      return withFileLock(lockPath, async () => {
        const rawActive = await readActiveSecret();
        if (rawActive === null || rawActive.trim().length === 0) {
          return { cleared: false, autoSavedAccount: null };
        }
        let index = readAccountIndexSync(switchHome);
        const status = buildCurrentStatus(rawActive, index.accounts);
        assertExpectedSession(status.credential, options.expectedActiveFingerprint);
        if (status.unsaved && status.credential !== null) {
          await checkUnsavedActiveGuard(status.credential, options);
        }
        await detectAndCheckProcessGuard(detectProcesses, options);

        const nowIso = (options.now ?? (() => new Date()))().toISOString();
        let autoSavedAccount: AccountRecord | null = null;
        if (status.matchedAccount !== null) {
          index = mergePassiveQuotaIfAvailable(index, status.matchedAccount, readPassiveQuota).index;
        }
        if (status.matchedAccount !== null && status.credential !== null && status.tokenDrifted) {
          const latestAcc = index.accounts.find((a) => a.id === status.matchedAccount?.id) ?? status.matchedAccount;
          const synced = await syncDriftedTokenToVault({
            switchHome,
            keyring: deps.keyring,
            vaultService,
            index,
            account: latestAcc,
            credential: status.credential,
            rawSecret: rawActive,
            nowIso,
          });
          index = synced.index;
          autoSavedAccount = synced.account;
        }
        await verifyOutgoingSession(autoSavedAccount ?? status.matchedAccount, rawActive);
        const preClearIndex = withActiveQuotaFloor(index, nowIso);
        writeAccountIndexSync(switchHome, preClearIndex);

        const cleared = await deps.keyring.delete(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
        if (cleared) {
          await persistPostClearFloorOrRestore({
            keyring: deps.keyring,
            switchHome,
            index: preClearIndex,
            rawActive,
            preClearIso: nowIso,
            now: options.now,
          });
        }
        return { cleared, autoSavedAccount };
      });
    },

    prepareAddAccount: (options) => addFlow.prepareAddAccount(options),
    completeAddAccount: (prepared, options) => addFlow.completeAddAccount(prepared, options),
    rollbackAddAccount: (prepared) => addFlow.rollbackAddAccount(prepared),
  };
}
