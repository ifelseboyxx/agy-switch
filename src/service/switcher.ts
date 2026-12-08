import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { withFileLock } from '../core/fs-utils.ts';
import { normalizeAlias } from '../core/guards.ts';
import { resolveLockPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCredentialOffline, deriveProfileId } from '../core/token-codec.ts';
import { deleteVaultSecret, readVaultSecret, writeVaultSecret } from '../keyring/chunked.ts';
import { detectRunningAntigravityProcesses } from '../process/detector.ts';
import { restartDesktopAppGracefully } from '../process/restart.ts';
import { fetchActiveQuotaViaOfficialCli, findOfficialAgyBinary } from '../quota/agy-usage.ts';
import { readLatestAgyHudQuota } from '../quota/hud-reader.ts';
import {
  findAccountByCredential,
  findAccountByQuery,
  findClosestAccountAlias,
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
import { createAddFlowHandlers } from './add-flow.ts';
import {
  assertAliasAvailable,
  assertVaultIdentityMatches,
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
  commitSwitchCredentialAndIndex,
  persistPostClearFloorOrRestore,
  syncDriftedTokenToVault,
} from './switch-commit.ts';

export function createAccountSwitcherService(deps: SwitcherServiceDeps): AccountSwitcherService {
  const env = deps.env ?? process.env;
  const switchHome = deps.switchHome ?? resolveSwitchHome(env);
  const vaultService = deps.vaultService ?? VAULT_KEYRING_SERVICE;
  const lockPath = resolveLockPath(switchHome);
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningAntigravityProcesses());
  const restartDesktop =
    deps.restartDesktopApp ?? ((procs: readonly RunningProcessInfo[]) => restartDesktopAppGracefully(procs));
  const readPassiveQuota =
    deps.readPassiveQuota ?? ((minUpdatedAtMs: number | null) => readLatestAgyHudQuota({ env, minUpdatedAtMs }));
  const fetchUsage =
    deps.fetchOfficialUsage ??
    ((opts?: { readonly signal?: AbortSignal }) => fetchActiveQuotaViaOfficialCli({ env, signal: opts?.signal }));
  const checkOfficialCli = deps.isOfficialCliAvailable ?? (() => findOfficialAgyBinary(env) !== null);

  const readActiveSecret = (): Promise<string | null> =>
    deps.keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);

  const buildCurrentStatus = (rawActive: string | null, accounts: readonly AccountRecord[]): CurrentStatus => {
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
  };

  const saveSecretIntoVaultLocked = async (
    rawSecret: string,
    options: SaveAccountOptions = {},
  ): Promise<SaveAccountResult> => {
    const nowIso = (options.now ?? (() => new Date()))().toISOString();
    const index = readAccountIndexSync(switchHome);
    const summary = decodeCredentialOffline(rawSecret);
    const existing = findAccountByCredential(index.accounts, summary);
    const explicitAlias = options.alias !== undefined ? normalizeAlias(options.alias) : undefined;

    if (existing !== null) {
      const nextAlias = explicitAlias ?? existing.alias;
      assertAliasAvailable(index.accounts, nextAlias, existing.id);
      await writeVaultSecret(deps.keyring, vaultService, existing.id, rawSecret);
      let updatedRecord: AccountRecord = {
        ...existing,
        alias: nextAlias,
        email: summary.email ?? existing.email,
        authMethod: summary.authMethod ?? existing.authMethod,
        tokenFingerprint: summary.tokenFingerprint,
        payloadFingerprint: summary.payloadFingerprint,
        updatedAt: nowIso,
      };
      let nextIndex = upsertAccountInIndex(index, updatedRecord);
      const merged = mergePassiveQuotaIfAvailable(nextIndex, updatedRecord, readPassiveQuota);
      nextIndex = merged.index;
      updatedRecord = merged.account;
      writeAccountIndexSync(switchHome, nextIndex);
      return { account: updatedRecord, created: false, updated: true };
    }

    const alias = explicitAlias ?? chooseDefaultAlias(summary, index.accounts);
    assertAliasAvailable(index.accounts, alias);
    const id = deriveProfileId(summary);
    await writeVaultSecret(deps.keyring, vaultService, id, rawSecret);

    let createdRecord: AccountRecord = {
      id,
      alias,
      email: summary.email,
      authMethod: summary.authMethod,
      tokenFingerprint: summary.tokenFingerprint,
      payloadFingerprint: summary.payloadFingerprint,
      savedAt: nowIso,
      updatedAt: nowIso,
      lastSwitchedAt: null,
    };
    let nextIndex = upsertAccountInIndex(index, createdRecord);
    const merged = mergePassiveQuotaIfAvailable(nextIndex, createdRecord, readPassiveQuota);
    nextIndex = merged.index;
    createdRecord = merged.account;
    writeAccountIndexSync(switchHome, nextIndex);
    return { account: createdRecord, created: true, updated: false };
  };

  const addFlow = createAddFlowHandlers({
    keyring: deps.keyring,
    switchHome,
    vaultService,
    lockPath,
    readActiveSecret,
    buildCurrentStatus,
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
          throw new Error(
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

        let target: AccountRecord | null;
        if (query.trim() === '-') {
          const prevId = index.previousAccountId ?? null;
          const byPrev = prevId !== null ? (index.accounts.find((acc) => acc.id === prevId) ?? null) : null;
          if (byPrev !== null && byPrev.id !== activeStatus.matchedAccount?.id) {
            target = byPrev;
          } else if (index.accounts.length === 2 && activeStatus.matchedAccount !== null) {
            target = index.accounts.find((acc) => acc.id !== activeStatus.matchedAccount?.id) ?? null;
          } else {
            throw new Error(
              'No previous account to switch back to yet. Run "agy-switch list" to inspect saved accounts.',
            );
          }
        } else {
          target = findAccountByQuery(index.accounts, query);
        }

        if (target === null) {
          const closest = findClosestAccountAlias(index.accounts, query);
          const hint = closest !== null ? ` Did you mean "${closest.alias}"?` : '';
          throw new Error(`Account "${query}" not found.${hint} Run "agy-switch list" to inspect saved accounts.`);
        }

        const targetSecret = await readVaultSecret(deps.keyring, vaultService, target.id);
        if (targetSecret === null) {
          throw new Error(
            `Vault credential missing for "${target.alias}" in OS keyring. Re-sign in and run "agy-switch save".`,
          );
        }
        const targetSummary = decodeCredentialOffline(targetSecret);
        assertVaultIdentityMatches(target, targetSummary);

        if (activeStatus.matchedAccount?.id === target.id) {
          let autoSaved = false;
          if (rawActive !== null && activeStatus.tokenDrifted && activeStatus.credential !== null) {
            options.onPhase?.('syncing-previous', target.alias);
            const synced = await syncDriftedTokenToVault({
              keyring: deps.keyring,
              vaultService,
              index,
              account: target,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso,
            });
            index = synced.index;
            writeAccountIndexSync(switchHome, index);
            autoSaved = true;
          }
          return {
            target,
            previousAccount: target,
            changed: false,
            autoSavedPrevious: autoSaved,
            autoSavedUnsavedAccount: null,
            runningProcesses: [],
            appRestarted: false,
          };
        }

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
              keyring: deps.keyring,
              vaultService,
              index,
              account: previousAccount,
              credential: activeStatus.credential,
              rawSecret: rawActive,
              nowIso: (options.now ?? (() => new Date()))().toISOString(),
            });
            index = synced.index;
            writeAccountIndexSync(switchHome, index);
            previousAccount = synced.account;
            autoSavedPrevious = true;
          }
        }

        const { switchedTarget } = await commitSwitchCredentialAndIndex({
          keyring: deps.keyring,
          switchHome,
          readActiveSecret,
          index,
          target,
          targetSecret,
          targetSummary,
          rawActive,
          previousAccount,
          options,
        });

        let appRestarted = false;
        if (options.restartApp === true && running.some((p) => p.kind === 'antigravity-app')) {
          options.onPhase?.('restarting-app');
          try {
            const restartRes = await restartDesktop(running);
            appRestarted = restartRes.restarted;
          } catch {
            appRestarted = false;
          }
        }

        return {
          target: switchedTarget,
          previousAccount,
          changed: true,
          autoSavedPrevious,
          autoSavedUnsavedAccount,
          runningProcesses: running,
          appRestarted,
        };
      });
    },

    async renameAccount(query: string, newAlias: string): Promise<RenameAccountResult> {
      return withFileLock(lockPath, () => {
        const index = readAccountIndexSync(switchHome);
        const existing = findAccountByQuery(index.accounts, query);
        if (existing === null) {
          const closest = findClosestAccountAlias(index.accounts, query);
          const hint = closest !== null ? ` Did you mean "${closest.alias}"?` : '';
          throw new Error(`Account "${query}" not found.${hint}`);
        }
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
        const existing = findAccountByQuery(index.accounts, query);
        if (existing === null) {
          const closest = findClosestAccountAlias(index.accounts, query);
          const hint = closest !== null ? ` Did you mean "${closest.alias}"?` : '';
          throw new Error(`Account "${query}" not found.${hint}`);
        }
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
