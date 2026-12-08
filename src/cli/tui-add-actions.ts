import { sanitizeDiagnosticText } from '../core/guards.ts';
import { chooseDefaultAlias, isSameCredential } from '../service/guards.ts';
import type { PreparedAddSession } from '../types.ts';
import type { TuiMessages } from './i18n.ts';
import { MOTION_TIMING } from './motion.ts';
import type { ProcessProbeOutcome, TuiSessionContext } from './tui-actions.ts';

export interface GuidedAddController {
  readonly startGuidedAdd: (opts?: { readonly force?: boolean }) => Promise<void>;
  readonly cancelGuidedAdd: () => Promise<void>;
  readonly isPreparingAdd: () => boolean;
  readonly cancelPendingAdd: () => void;
  readonly awaitPendingAddCleanup: () => Promise<void>;
  readonly stopPolling: () => void;
}

export function createGuidedAddController(
  ctx: TuiSessionContext,
  t: TuiMessages,
  cancelQuotaRefresh: (notify?: boolean) => void,
  probeProcessesForAction: () => Promise<ProcessProbeOutcome>,
): GuidedAddController {
  let addPollTimer: ReturnType<typeof setInterval> | null = null;
  let pollingInFlight = false;
  let prepareAddGen = 0;
  let preparingAdd = false;
  let pendingPrepareCancelled = false;
  let prepareAddTask: Promise<void> | null = null;

  const stopPolling = (): void => {
    if (addPollTimer !== null) {
      clearInterval(addPollTimer);
      addPollTimer = null;
    }
    pollingInFlight = false;
  };

  const rollbackAbortedPrepare = async (prepared: PreparedAddSession, myGen: number): Promise<void> => {
    if (ctx.getPreparedAdd() === prepared) {
      ctx.setPreparedAdd(null);
    }
    const restored = await ctx.service.rollbackAddAccount(prepared).catch(() => false);
    if (ctx.isClosed() || prepareAddGen !== myGen) return;
    ctx.setMode({ kind: 'idle' });
    ctx.clearSpinner();
    await ctx.refreshState();
    if (ctx.isClosed() || prepareAddGen !== myGen) return;
    ctx.setToast(
      'info',
      restored
        ? t.toastCancelledAddRestored(prepared.previousAccount?.alias ?? t.previousAccountFallback)
        : t.toastCancelledAdd,
    );
  };

  const cancelGuidedAdd = async (): Promise<void> => {
    stopPolling();
    const prepared = ctx.getPreparedAdd();
    ctx.setPreparedAdd(null);
    ctx.setMode({ kind: 'idle' });
    ctx.clearSpinner();
    if (prepared !== null) {
      const restored = await ctx.service.rollbackAddAccount(prepared).catch(() => false);
      if (ctx.isClosed()) return;
      await ctx.refreshState();
      if (ctx.isClosed()) return;
      ctx.setToast(
        'info',
        restored
          ? t.toastCancelledAddRestored(prepared.previousAccount?.alias ?? t.previousAccountFallback)
          : t.toastCancelledAdd,
      );
    } else if (!ctx.isClosed()) {
      ctx.draw();
    }
  };

  const startPolling = (): void => {
    addPollTimer = setInterval(() => {
      const curMode = ctx.getMode();
      const curPrepared = ctx.getPreparedAdd();
      if (pollingInFlight || ctx.isClosed() || curPrepared === null || curMode.kind !== 'guided-add') return;
      pollingInFlight = true;
      void ctx.service
        .probeActiveCredential()
        .then((cred) => {
          pollingInFlight = false;
          const latestMode = ctx.getMode();
          const latestPrepared = ctx.getPreparedAdd();
          if (ctx.isClosed() || cred === null || latestPrepared === null || latestMode.kind !== 'guided-add') return;
          if (isSameCredential(latestPrepared.previousSummary, cred)) {
            ctx.setMode({
              ...latestMode,
              statusHint: t.guidedAddSameAccountHint(cred.email ?? t.currentSessionFallback),
            });
            ctx.draw();
            return;
          }
          stopPolling();
          const suggested = chooseDefaultAlias(cred, ctx.getList().accounts);
          ctx.setMode({
            kind: 'input',
            purpose: 'add-alias',
            title: t.detectedTitle(cred.email ?? t.newAccountFallback),
            prompt: t.promptAlias,
            placeholder: suggested,
            value: '',
          });
          ctx.clearSpinner();
          ctx.draw();
        })
        .catch(() => {
          pollingInFlight = false;
        });
    }, MOTION_TIMING.addPollMs);
  };

  const startGuidedAdd = async (opts: { readonly force?: boolean } = {}): Promise<void> => {
    if (ctx.isClosed() || preparingAdd) return;
    if (opts.force !== true) {
      const probe = await probeProcessesForAction();
      if (probe.cancelled) return;
      if (probe.probeFailed || probe.processes.length > 0) {
        ctx.setMode({ kind: 'confirm-add-running', processes: probe.processes, probeFailed: probe.probeFailed });
        ctx.draw();
        return;
      }
    }
    if (ctx.isClosed() || preparingAdd) return;

    cancelQuotaRefresh(false);
    ctx.setLiveSessionQuota(null);
    const myGen = ++prepareAddGen;
    preparingAdd = true;
    pendingPrepareCancelled = false;
    ctx.setBusy(true);
    ctx.setMode({ kind: 'working', label: t.workingPreparingAdd });
    ctx.ensureSpinner();
    ctx.draw();

    const isAborted = (): boolean => ctx.isClosed() || pendingPrepareCancelled || prepareAddGen !== myGen;

    const run = async (): Promise<void> => {
      try {
        const prepared = await ctx.service.prepareAddAccount({ force: opts.force === true, autoSaveUnsaved: true });
        if (isAborted()) {
          await rollbackAbortedPrepare(prepared, myGen);
          return;
        }
        ctx.setPreparedAdd(prepared);
        await ctx.refreshState();
        if (isAborted()) {
          await rollbackAbortedPrepare(prepared, myGen);
          return;
        }
        const previousLabel = prepared.previousAccount?.alias ?? prepared.previousSummary?.email ?? null;
        ctx.setMode({
          kind: 'guided-add',
          previousLabel,
          autoSavedAlias: prepared.autoSavedAccount?.alias ?? null,
          detected: null,
          statusHint: null,
        });
        ctx.ensureSpinner();
        ctx.draw();
        startPolling();
      } catch (err: unknown) {
        if (!ctx.isClosed() && prepareAddGen === myGen) {
          ctx.setMode({ kind: 'idle' });
          ctx.clearSpinner();
          ctx.setToast('err', sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Add failed.'));
        }
      } finally {
        if (prepareAddGen === myGen) {
          preparingAdd = false;
          prepareAddTask = null;
          ctx.setBusy(false);
          if (!ctx.isClosed()) ctx.draw();
        }
      }
    };

    prepareAddTask = run();
    await prepareAddTask;
  };

  return {
    startGuidedAdd,
    cancelGuidedAdd,
    isPreparingAdd: () => preparingAdd,
    cancelPendingAdd: () => {
      if (preparingAdd) pendingPrepareCancelled = true;
    },
    awaitPendingAddCleanup: async () => {
      if (prepareAddTask !== null) await prepareAddTask;
    },
    stopPolling,
  };
}
