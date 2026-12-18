import { doesQuotaMatchStatus } from '../service/quota-sync.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  AccountSwitcherService,
  CliLocale,
  ListAccountsResult,
  PreparedAddSession,
  RunningProcessInfo,
  SwitchAccountOptions,
} from '../types.ts';
import { formatDiagnostic } from './diagnostics.ts';
import { formatAppRestartReason, formatServerRestartReason, getTuiMessages } from './i18n.ts';
import { createGuidedAddController } from './tui-add-actions.ts';
import type { TuiMode, TuiToast, UnsavedDecision } from './tui-view.ts';
import { GLYPH, maskEmail } from './ui-tokens.ts';

export interface TuiSessionContext {
  readonly service: AccountSwitcherService;
  readonly locale?: CliLocale;
  getList(): ListAccountsResult;
  setRunningProcesses(procs: readonly RunningProcessInfo[]): void;
  getMode(): TuiMode;
  setMode(mode: TuiMode): void;
  setBusy(busy: boolean): void;
  isClosed(): boolean;
  setExitSummary(summary: string): void;
  getPreparedAdd(): PreparedAddSession | null;
  setPreparedAdd(prepared: PreparedAddSession | null): void;
  setQuotaRefreshing(refreshing: boolean): void;
  setLiveSessionQuota(quota: AccountQuotaSnapshot | null): void;
  suggestedSaveAlias(): string | null;
  draw(): void;
  ensureSpinner(): void;
  clearSpinner(): void;
  clearSettle(): void;
  setToast(tone: TuiToast['tone'], text: string): void;
  triggerSettleHighlight(accountId: string): void;
  refreshState(focusAccountId?: string): Promise<void>;
}

export interface TuiActions {
  executeSwitch(
    target: AccountRecord,
    opts: Pick<
      SwitchAccountOptions,
      'force' | 'autoSaveUnsaved' | 'restartApp' | 'restartServer' | 'expectedActiveFingerprint'
    >,
  ): Promise<void>;
  startSwitchFlow(target: AccountRecord): Promise<void>;
  confirmSwitchUnsaved(target: AccountRecord, opts: UnsavedDecision): Promise<void>;
  openSaveInput(): Promise<void>;
  startGuidedAdd(opts?: { readonly force?: boolean }): Promise<void>;
  cancelGuidedAdd(): Promise<void>;
  isPreparingAdd(): boolean;
  isProbingProcesses(): boolean;
  cancelPendingAction(): void;
  awaitPendingAddCleanup(): Promise<void>;
  submitInput(): Promise<void>;
  executeRemove(target: AccountRecord): Promise<void>;
  refreshQuota(): void;
  cancelQuotaRefresh(notify?: boolean): void;
  stopPolling(): void;
}

export interface ProcessProbeOutcome {
  readonly cancelled: boolean;
  readonly processes: readonly RunningProcessInfo[];
  readonly probeFailed: boolean;
}

export function createTuiActions(ctx: TuiSessionContext): TuiActions {
  const locale = ctx.locale ?? 'en';
  const t = getTuiMessages(locale);
  let quotaAbort: AbortController | null = null;
  let quotaGen = 0;
  let probeInFlight = false;
  let probeCancelled = false;

  const cancelQuotaRefresh = (notify: boolean = false): void => {
    quotaGen += 1;
    if (quotaAbort !== null) {
      quotaAbort.abort();
      quotaAbort = null;
    }
    ctx.setQuotaRefreshing(false);
    ctx.clearSpinner();
    if (ctx.isClosed()) return;
    if (notify) {
      ctx.setToast('info', t.toastCancelledQuota);
    } else {
      ctx.draw();
    }
  };

  const probeProcessesForAction = async (): Promise<ProcessProbeOutcome> => {
    if (ctx.isClosed() || probeInFlight) {
      return { cancelled: true, processes: [], probeFailed: false };
    }
    probeInFlight = true;
    probeCancelled = false;
    ctx.setBusy(true);
    let processes: readonly RunningProcessInfo[] = [];
    let probeFailed = false;
    try {
      processes = await ctx.service.detectRunningProcesses();
    } catch {
      probeFailed = true;
    } finally {
      probeInFlight = false;
      ctx.setBusy(false);
    }
    if (ctx.isClosed() || probeCancelled) {
      return { cancelled: true, processes: [], probeFailed: false };
    }
    ctx.setRunningProcesses(processes);
    return { cancelled: false, processes, probeFailed };
  };

  const refreshQuota = (): void => {
    if (quotaAbort !== null) return;
    const list = ctx.getList();
    if (!list.status.signedIn) {
      ctx.setToast('warn', t.toastNoActiveSessionQuota);
      return;
    }
    if (!ctx.service.isOfficialQuotaCliAvailable()) {
      ctx.setToast('info', t.toastNoAgyCliQuota);
      return;
    }
    const controller = new AbortController();
    const myGen = ++quotaGen;
    quotaAbort = controller;
    ctx.setQuotaRefreshing(true);
    ctx.ensureSpinner();
    ctx.draw();

    void ctx.service
      .refreshActiveQuota({ signal: controller.signal })
      .then(async (result) => {
        if (myGen !== quotaGen || quotaAbort !== controller || ctx.isClosed()) return;
        await ctx.refreshState();
        if (myGen !== quotaGen || ctx.isClosed()) return;
        quotaAbort = null;
        ctx.setQuotaRefreshing(false);
        ctx.clearSpinner();
        if (!doesQuotaMatchStatus(ctx.getList().status, result)) {
          ctx.setLiveSessionQuota(null);
          ctx.setToast('warn', t.toastQuotaAccountChanged);
          return;
        }
        ctx.setLiveSessionQuota(result.account === null ? result.quota : null);
        const label =
          result.account?.alias ?? (result.email !== null ? maskEmail(result.email) : t.activeAccountFallback);
        ctx.setToast('ok', t.toastUpdatedQuota(label));
      })
      .catch((err: unknown) => {
        if (myGen !== quotaGen || quotaAbort !== controller || ctx.isClosed()) return;
        quotaAbort = null;
        ctx.setQuotaRefreshing(false);
        ctx.clearSpinner();
        if (controller.signal.aborted) return;
        const msg = formatDiagnostic(err, locale === 'zh' ? '额度刷新失败。' : 'Quota refresh failed.', locale);
        ctx.setToast('warn', msg);
      });
  };

  const reportActionFailure = async (err: unknown, fallback: string): Promise<void> => {
    const needsRefresh = ctx.getMode().kind === 'working';
    ctx.setMode({ kind: 'idle' });
    ctx.clearSpinner();
    const message = formatDiagnostic(err, locale === 'zh' ? '操作失败。' : fallback, locale);
    try {
      if (ctx.getPreparedAdd() !== null) await guidedAdd.cancelGuidedAdd();
      else if (needsRefresh) await ctx.refreshState();
    } catch (refreshErr: unknown) {
      const detail = formatDiagnostic(refreshErr, locale === 'zh' ? '刷新失败。' : 'Refresh failed.', locale);
      ctx.setToast('err', `${message} ${detail}`);
      return;
    }
    ctx.setToast('err', message);
  };

  const guidedAdd = createGuidedAddController(ctx, t, cancelQuotaRefresh, probeProcessesForAction, reportActionFailure);

  const executeSwitch: TuiActions['executeSwitch'] = async (target, opts) => {
    cancelQuotaRefresh(false);
    ctx.setLiveSessionQuota(null);
    ctx.setBusy(true);
    ctx.clearSettle();
    ctx.setMode({ kind: 'working', label: t.workingSwitching(target.alias) });
    ctx.ensureSpinner();
    ctx.draw();

    try {
      const result = await ctx.service.switchAccount(target.id, {
        ...opts,
        onPhase: (phase, detail) => {
          ctx.setMode({ kind: 'working', label: t.switchPhase(phase, detail) });
          ctx.draw();
        },
      });
      ctx.setMode({ kind: 'idle' });
      ctx.clearSpinner();
      await ctx.refreshState(result.target.id);

      if (!result.changed) {
        const note = result.autoSavedPrevious
          ? t.toastSyncedRefreshed(result.target.alias)
          : t.toastAlreadyActive(result.target.alias);
        ctx.setToast('ok', note);
        return;
      }

      const parts: string[] = [t.toastSwitched(result.previousAccount?.alias ?? t.noneAccount, result.target.alias)];
      if (result.autoSavedUnsavedAccount !== undefined && result.autoSavedUnsavedAccount !== null) {
        parts.push(t.toastAutoSaved(result.autoSavedUnsavedAccount.alias));
      } else if (result.autoSavedPrevious && result.previousAccount !== null) {
        parts.push(t.toastSynced(result.previousAccount.alias));
      }
      if (result.appRestarted) {
        parts.push(t.toastRestartedApp);
      }
      if (result.serverRestarted) {
        parts.push(t.toastRestartedServer);
      }
      const summaryLine = parts.join(` ${GLYPH.dot} `);
      const restartReasons: string[] = [];
      if (result.appRestartReason !== undefined) {
        restartReasons.push(
          t.toastAppRestartReason(formatAppRestartReason(result.appRestartReason, result.runningProcesses, locale)),
        );
      }
      if (result.serverRestartReason !== undefined) {
        restartReasons.push(
          t.toastServerRestartReason(
            formatServerRestartReason(result.serverRestartReason, result.runningProcesses, locale),
          ),
        );
      }
      if (restartReasons.length > 0) {
        const reasonLine = restartReasons.join(` ${GLYPH.dot} `);
        ctx.setExitSummary(`${summaryLine} ${GLYPH.dot} ${reasonLine}`);
        ctx.setToast('warn', reasonLine);
      } else {
        ctx.setExitSummary(summaryLine);
        ctx.setToast('ok', summaryLine);
      }
      ctx.triggerSettleHighlight(result.target.id);
    } catch (err: unknown) {
      await reportActionFailure(err, 'Switch failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const proceedSwitchAfterUnsavedCheck = async (target: AccountRecord, opts: UnsavedDecision): Promise<void> => {
    const probe = await probeProcessesForAction();
    if (probe.cancelled) {
      if (!ctx.isClosed() && ctx.getMode().kind !== 'idle') {
        ctx.setMode({ kind: 'idle' });
        ctx.draw();
      }
      return;
    }
    if (probe.probeFailed || probe.processes.length > 0) {
      ctx.setMode({
        kind: 'confirm-switch-running',
        target,
        processes: probe.processes,
        ...opts,
        probeFailed: probe.probeFailed,
      });
      ctx.draw();
      return;
    }

    await executeSwitch(target, opts);
  };

  const startSwitchFlow = async (target: AccountRecord): Promise<void> => {
    const list = ctx.getList();
    if (list.status.matchedAccount?.id === target.id) {
      if (list.status.tokenDrifted) {
        await executeSwitch(target, {
          force: true,
          expectedActiveFingerprint: list.status.credential?.payloadFingerprint ?? null,
        });
        return;
      }
      ctx.setBusy(true);
      ctx.setMode({ kind: 'working', label: t.switchPhase('checking') });
      ctx.ensureSpinner();
      ctx.draw();
      try {
        await ctx.refreshState();
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        ctx.setToast('info', t.toastRefreshedStatus);
      } catch (err: unknown) {
        await reportActionFailure(err, 'Refresh failed.');
      } finally {
        ctx.setBusy(false);
      }
      return;
    }

    if (list.status.signedIn && list.status.unsaved && list.status.credential !== null) {
      ctx.setMode({
        kind: 'confirm-switch-unsaved',
        target,
        expectedActiveFingerprint: list.status.credential.payloadFingerprint,
        activeEmail: list.status.credential.email,
        suggestedAlias: ctx.suggestedSaveAlias() ?? 'account',
      });
      ctx.draw();
      return;
    }

    await proceedSwitchAfterUnsavedCheck(target, {
      autoSaveUnsaved: false,
      expectedActiveFingerprint: list.status.credential?.payloadFingerprint ?? null,
    });
  };

  const openSaveInput = async (): Promise<void> => {
    if (quotaAbort !== null) cancelQuotaRefresh(false);
    ctx.setBusy(true);
    try {
      await ctx.refreshState();
    } catch (err: unknown) {
      await reportActionFailure(err, 'Refresh failed.');
      return;
    } finally {
      ctx.setBusy(false);
    }
    if (ctx.isClosed()) return;
    const list = ctx.getList();
    if (!list.status.signedIn || list.status.credential === null) {
      ctx.setToast('warn', t.toastNoActiveSessionSave);
      return;
    }
    const placeholder = list.status.matchedAccount?.alias ?? ctx.suggestedSaveAlias() ?? 'work';
    ctx.setMode({
      kind: 'input',
      purpose: 'save',
      expectedPayloadFingerprint: list.status.credential.payloadFingerprint,
      title: t.saveTitle(list.status.credential.email ?? t.activeSessionFallback),
      prompt: t.promptAlias,
      placeholder,
      value: '',
    });
    ctx.draw();
  };

  const submitInput = async (): Promise<void> => {
    const curMode = ctx.getMode();
    if (curMode.kind !== 'input') return;
    const rawValue = curMode.value.trim();
    const chosen = rawValue.length > 0 ? rawValue : curMode.placeholder;
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingSaving });
    ctx.ensureSpinner();
    ctx.draw();

    try {
      if (curMode.purpose === 'save') {
        const saved = await ctx.service.saveCurrentAccount({
          alias: chosen.length > 0 ? chosen : undefined,
          expectedPayloadFingerprint: curMode.expectedPayloadFingerprint,
        });
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(saved.account.id);
        const msg = t.toastSaved(saved.created, saved.account.alias);
        ctx.setExitSummary(msg);
        ctx.setToast('ok', msg);
        ctx.triggerSettleHighlight(saved.account.id);
      } else if (curMode.purpose === 'rename') {
        if (rawValue.length === 0) {
          ctx.setMode({ kind: 'idle' });
          ctx.clearSpinner();
          ctx.setToast('info', t.toastRenameCancelled);
          return;
        }
        const renamed = await ctx.service.renameAccount(curMode.targetId, rawValue);
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(renamed.account.id);
        ctx.setToast('ok', t.toastRenamed(renamed.previousAlias, renamed.account.alias));
      } else if (curMode.purpose === 'add-alias') {
        const prepared = ctx.getPreparedAdd();
        if (prepared === null) {
          ctx.setMode({ kind: 'idle' });
          ctx.clearSpinner();
          return;
        }
        const saved = await ctx.service.completeAddAccount(prepared, {
          alias: chosen.length > 0 ? chosen : undefined,
          expectedPayloadFingerprint: curMode.expectedPayloadFingerprint,
        });
        ctx.setPreparedAdd(null);
        ctx.setMode({ kind: 'idle' });
        ctx.clearSpinner();
        await ctx.refreshState(saved.account.id);
        const msg = t.toastAdded(saved.account.alias);
        ctx.setExitSummary(msg);
        ctx.setToast('ok', msg);
        ctx.triggerSettleHighlight(saved.account.id);
      }
    } catch (err: unknown) {
      await reportActionFailure(err, 'Save failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const executeRemove = async (target: AccountRecord): Promise<void> => {
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingRemoving(target.alias) });
    ctx.ensureSpinner();
    ctx.draw();
    try {
      const removed = await ctx.service.removeAccount(target.id);
      ctx.setMode({ kind: 'idle' });
      ctx.clearSpinner();
      await ctx.refreshState();
      const note = removed.wasActive
        ? t.toastRemovedActive(removed.removed.alias)
        : t.toastRemoved(removed.removed.alias);
      ctx.setToast('ok', note);
    } catch (err: unknown) {
      await reportActionFailure(err, 'Remove failed.');
    } finally {
      ctx.setBusy(false);
      ctx.draw();
    }
  };

  const cancelPendingAction = (): void => {
    if (probeInFlight) {
      probeCancelled = true;
    }
    guidedAdd.cancelPendingAdd();
  };

  return {
    executeSwitch,
    startSwitchFlow,
    confirmSwitchUnsaved: proceedSwitchAfterUnsavedCheck,
    openSaveInput,
    startGuidedAdd: guidedAdd.startGuidedAdd,
    cancelGuidedAdd: guidedAdd.cancelGuidedAdd,
    isPreparingAdd: guidedAdd.isPreparingAdd,
    isProbingProcesses: () => probeInFlight,
    cancelPendingAction,
    awaitPendingAddCleanup: guidedAdd.awaitPendingAddCleanup,
    submitInput,
    executeRemove,
    refreshQuota,
    cancelQuotaRefresh,
    stopPolling: guidedAdd.stopPolling,
  };
}
