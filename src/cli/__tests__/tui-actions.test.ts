import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type {
  AccountQuotaSnapshot,
  AccountSwitcherService,
  ListAccountsResult,
  PreparedAddSession,
  RunningProcessInfo,
} from '../../types.ts';
import { createTuiActions, type TuiSessionContext } from '../tui-actions.ts';
import type { TuiMode, TuiToast } from '../tui-view.ts';
import { runInteractiveTui } from '../tui.ts';

function makeBlob(email: string, rt: string): string {
  const json = JSON.stringify({
    token: { access_token: `at-${rt}`, refresh_token: rt },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function makeFakeTtyStreams(): {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  input: PassThrough;
  output: PassThrough;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const stdin = Object.assign(input, {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  }) as unknown as NodeJS.ReadStream;
  const stdout = Object.assign(output, {
    isTTY: true,
    columns: 100,
    rows: 30,
  }) as unknown as NodeJS.WriteStream;
  return { stdin, stdout, input, output };
}

void describe('TUI actions and lifecycle guards', () => {
  void it('rolls back active slot and leaks no timer when Ctrl+C arrives during in-flight prepareAddAccount', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-f04-'));
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'rt-alice');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);

      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await baseSvc.saveCurrentAccount({ alias: 'alice' });

      let releasePrepare: (() => void) | null = null;
      let rollbackCalled = 0;
      let probeCalls = 0;
      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        async prepareAddAccount(opts): Promise<PreparedAddSession> {
          const prepared = await baseSvc.prepareAddAccount(opts);
          await new Promise<void>((resolve) => {
            releasePrepare = resolve;
          });
          return prepared;
        },
        async rollbackAddAccount(prepared): Promise<boolean> {
          rollbackCalled += 1;
          return baseSvc.rollbackAddAccount(prepared);
        },
        probeActiveCredential() {
          probeCalls += 1;
          return baseSvc.probeActiveCredential();
        },
      };

      const { stdin, stdout, input } = makeFakeTtyStreams();
      const tuiPromise = runInteractiveTui(wrappedSvc, { stdin, stdout, color: false, env: { NO_COLOR: '1' } });

      // Wait briefly for initial render, then press 'a' to trigger prepareAddAccount.
      await new Promise((r) => setTimeout(r, 20));
      input.write('a');
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(releasePrepare !== null, 'prepareAddAccount should be in flight');

      // Press Ctrl+C while prepareAddAccount is still pending, then let prepare settle.
      input.write('\u0003');
      await new Promise((r) => setTimeout(r, 20));
      (releasePrepare as () => void)();

      const exitCode = await tuiPromise;
      assert.equal(exitCode, 0);
      assert.equal(rollbackCalled, 1);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
      // Wait longer than poll interval to ensure no polling timer leaked.
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(probeCalls, 0);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('prompts instead of forcing prepareAddAccount when processes are running after verifying idle baseline', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-add-'));
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'rt-alice');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      let running: readonly RunningProcessInfo[] = [];

      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve(running),
        readPassiveQuota: () => null,
      });
      await baseSvc.saveCurrentAccount({ alias: 'alice' });

      let prepareForceArg: boolean | undefined;
      let prepareCalls = 0;
      let preparedRef: PreparedAddSession | null = null;
      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        prepareAddAccount(opts) {
          prepareCalls += 1;
          prepareForceArg = opts?.force;
          return baseSvc.prepareAddAccount(opts);
        },
      };

      let mode: TuiMode = { kind: 'idle' };
      const list: ListAccountsResult = await wrappedSvc.listAccounts();
      const ctx: TuiSessionContext = {
        service: wrappedSvc,
        getList: () => list,
        setRunningProcesses: () => undefined,
        getMode: () => mode,
        setMode: (next) => {
          mode = next;
        },
        setBusy: () => undefined,
        isClosed: () => false,
        setUndoAlias: () => undefined,
        setExitSummary: () => undefined,
        getPreparedAdd: () => preparedRef,
        setPreparedAdd: (next) => {
          preparedRef = next;
        },
        setQuotaRefreshing: () => undefined,
        setLiveSessionQuota: () => undefined,
        suggestedSaveAlias: () => 'alice',
        draw: () => undefined,
        ensureSpinner: () => undefined,
        clearSpinner: () => undefined,
        clearSettle: () => undefined,
        setToast: () => undefined,
        triggerSettleHighlight: () => undefined,
        refreshState: () => Promise.resolve(),
      };

      const actions = createTuiActions(ctx);
      // Positive baseline control: idle environment enters guided-add without forcing.
      await actions.startGuidedAdd();
      assert.equal(prepareCalls, 1);
      assert.equal(prepareForceArg, false);
      assert.equal(ctx.getMode().kind, 'guided-add');
      await actions.cancelGuidedAdd();

      // Refusal assertion: running process prompts confirmation without calling prepareAddAccount.
      running = [{ pid: 4242, kind: 'agy-cli', command: '/usr/local/bin/agy' }];
      prepareCalls = 0;
      await actions.startGuidedAdd();
      assert.equal(prepareCalls, 0);
      assert.equal(ctx.getMode().kind, 'confirm-add-running');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('skips stale toast after refreshState when quota refresh was cancelled or TUI closed', async () => {
    let closed = false;
    let releaseRefreshState: (() => void) | null = null;
    const toasts: TuiToast[] = [];
    const quotaSnap: AccountQuotaSnapshot = {
      capturedAt: '2026-12-08T12:00:00.000Z',
      source: 'agy-usage',
      buckets: [{ id: 'gemini-5h', remainingFraction: 0.8, resetTimeIso: null, resetTimeSec: null }],
    };

    const fakeSvc = {
      switchHome: '/tmp',
      isOfficialQuotaCliAvailable: () => true,
      refreshActiveQuota: () =>
        Promise.resolve({ account: null, email: 'alice@example.com', quota: quotaSnap, persisted: false }),
    } as unknown as AccountSwitcherService;

    const ctx: TuiSessionContext = {
      service: fakeSvc,
      getList: () => ({
        accounts: [],
        status: { signedIn: true, credential: null, matchedAccount: null, unsaved: true, tokenDrifted: false },
        previousAccountId: null,
      }),
      setRunningProcesses: () => undefined,
      getMode: () => ({ kind: 'idle' }),
      setMode: () => undefined,
      setBusy: () => undefined,
      isClosed: () => closed,
      setUndoAlias: () => undefined,
      setExitSummary: () => undefined,
      getPreparedAdd: () => null,
      setPreparedAdd: () => undefined,
      setQuotaRefreshing: () => undefined,
      setLiveSessionQuota: () => undefined,
      suggestedSaveAlias: () => null,
      draw: () => undefined,
      ensureSpinner: () => undefined,
      clearSpinner: () => undefined,
      clearSettle: () => undefined,
      setToast: (tone, text) => {
        toasts.push({ tone, text, settled: false });
      },
      triggerSettleHighlight: () => undefined,
      refreshState: () =>
        new Promise<void>((resolve) => {
          releaseRefreshState = resolve;
        }),
    };

    const actions = createTuiActions(ctx);
    actions.refreshQuota();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(releaseRefreshState !== null, 'refreshState should be awaiting');

    // Close TUI while refreshState() is still awaiting.
    closed = true;
    actions.cancelQuotaRefresh(false);
    (releaseRefreshState as () => void)();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(toasts.length, 0);
  });

  void it('clears the spinner interval timer when TUI action finishes and returns to idle', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-r203-'));
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    const liveIntervals = new Set<ReturnType<typeof setInterval>>();
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const id = origSetInterval(...args);
      liveIntervals.add(id);
      return id;
    }) as typeof setInterval;
    globalThis.clearInterval = ((id?: ReturnType<typeof setInterval>) => {
      if (id !== undefined) liveIntervals.delete(id);
      return origClearInterval(id);
    }) as typeof clearInterval;

    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'rt-alice');
      const blobB = makeBlob('bob@example.com', 'rt-bob');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      const { stdin, stdout, input } = makeFakeTtyStreams();
      const tuiPromise = runInteractiveTui(svc, { stdin, stdout, color: true, env: { TERM: 'xterm-256color' } });

      await new Promise((r) => setTimeout(r, 20));
      // Cursor starts on bob (index 1); move up to alice and press Enter to switch.
      input.write('k');
      await new Promise((r) => setTimeout(r, 15));
      input.write('\r');
      await new Promise((r) => setTimeout(r, 60));

      assert.equal(liveIntervals.size, 0, 'Spinner interval should be cleared once switch returns to idle');

      input.write('q');
      assert.equal(await tuiPromise, 0);
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      for (const id of liveIntervals) origClearInterval(id);
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('serializes TUI process probe against double-press re-entrancy and cancels on Esc', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-r208-'));
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'rt-alice');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);

      let probeCalls = 0;
      let prepareCalls = 0;
      let releaseProbe: (() => void) | null = null;
      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => {
          probeCalls += 1;
          if (probeCalls === 1) return Promise.resolve([]);
          return new Promise((resolve) => {
            releaseProbe = () => resolve([]);
          });
        },
        readPassiveQuota: () => null,
      });
      await baseSvc.saveCurrentAccount({ alias: 'alice' });

      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        prepareAddAccount(opts) {
          prepareCalls += 1;
          return baseSvc.prepareAddAccount(opts);
        },
      };

      const { stdin, stdout, input } = makeFakeTtyStreams();
      const tuiPromise = runInteractiveTui(wrappedSvc, { stdin, stdout, color: false, env: { NO_COLOR: '1' } });
      await new Promise((r) => setTimeout(r, 20));

      // Double-press 'a' while detectRunningProcesses() is pending.
      input.write('a');
      input.write('a');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(probeCalls, 2, 'Second "a" press must not launch a concurrent process probe');
      assert.ok(releaseProbe !== null);

      // Press Esc while probe is in flight, then let probe resolve; prepareAddAccount must NOT run.
      input.write('\u001b');
      await new Promise((r) => setTimeout(r, 15));
      (releaseProbe as () => void)();
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(prepareCalls, 0);
      input.write('q');
      assert.equal(await tuiPromise, 0);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('discards out-of-order refreshState completions in runInteractiveTui so older reads cannot clobber newer state', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-r211-'));
    try {
      const keyring = createMemoryKeyring();
      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });

      let listCall = 0;
      let releaseSlowFirstRefresh: (() => void) | null = null;
      const staleEmpty = await baseSvc.listAccounts();
      const blobA = makeBlob('alice@example.com', 'rt-alice');

      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        async listAccounts() {
          listCall += 1;
          if (listCall === 1) return staleEmpty;
          if (listCall === 2) {
            await new Promise<void>((resolve) => {
              releaseSlowFirstRefresh = resolve;
            });
            return staleEmpty;
          }
          return baseSvc.listAccounts();
        },
      };

      const { stdin, stdout, input, output } = makeFakeTtyStreams();
      const frames: string[] = [];
      output.on('data', (chunk: Buffer) => frames.push(chunk.toString('utf8')));

      const tuiPromise = runInteractiveTui(wrappedSvc, { stdin, stdout, color: false, env: { NO_COLOR: '1' } });
      await new Promise((r) => setTimeout(r, 20));

      // Trigger first refresh ('r' on empty list) which blocks on listCall === 2.
      input.write('r');
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(releaseSlowFirstRefresh !== null);

      // Save alice in background, then trigger a second refresh ('r') which resolves immediately with alice.
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await baseSvc.saveCurrentAccount({ alias: 'alice' });
      input.write('r');
      await new Promise((r) => setTimeout(r, 30));

      // Now release the older stale empty refresh; it must NOT overwrite alice in the TUI!
      frames.length = 0;
      (releaseSlowFirstRefresh as () => void)();
      await new Promise((r) => setTimeout(r, 30));

      // Pressing 'j' redraws or keeps alice visible; verify 'alice' wasn't wiped back to empty state.
      input.write('\r');
      await new Promise((r) => setTimeout(r, 20));
      const joined = frames.join('');
      assert.equal(joined.includes('alice'), true);

      input.write('q');
      assert.equal(await tuiPromise, 0);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
