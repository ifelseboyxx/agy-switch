import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  VAULT_KEYRING_SERVICE,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountSwitcherService, CliLocale, RunningProcessInfo } from '../../types.ts';
import { runInteractiveTui } from '../tui.ts';
import { makeFakeTtyStreams } from './tty.ts';

interface Session {
  readonly service: AccountSwitcherService;
  readonly signIn: (name: string) => Promise<void>;
  readonly resize: (columns: number, rows: number) => string;
  readonly deleteBackup: (id: string) => Promise<boolean>;
  readonly start: (locale?: CliLocale) => Promise<string>;
  readonly press: (key: string) => Promise<string>;
  readonly nextFrame: () => Promise<string>;
  readonly openDesktop: () => void;
  readonly setRunning: (procs: readonly RunningProcessInfo[]) => void;
  readonly getServerRestartCalls: () => number;
}

async function withSession(check: (session: Session) => Promise<void>): Promise<void> {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-session-'));
  const keyring = createMemoryKeyring();
  let runningProcesses: readonly RunningProcessInfo[] = [];
  let serverRestartCalls = 0;
  const service = createAccountSwitcherService({
    keyring,
    switchHome,
    detectProcesses: () => Promise.resolve(runningProcesses),
    restartDesktopApp: () => Promise.resolve({ restarted: false, reason: 'Reopen manually.' }),
    restartAgyServer: () => {
      serverRestartCalls += 1;
      return Promise.resolve({ restarted: true });
    },
    readPassiveQuota: () => null,
    isOfficialCliAvailable: () => true,
    fetchOfficialUsage: () =>
      Promise.resolve({
        capturedAt: new Date().toISOString(),
        source: 'agy-usage',
        buckets: [{ id: 'gemini-5h', remainingFraction: 0.42, resetTimeIso: null, resetTimeSec: null }],
      }),
  });
  const { input, output, stdin, stdout } = makeFakeTtyStreams();
  let running: Promise<number> | undefined;
  let frame = '';
  output.on('data', (chunk: Buffer) => {
    frame = chunk.toString('utf8');
  });
  try {
    await check({
      service,
      openDesktop() {
        runningProcesses = [{ kind: 'antigravity-app', pid: 123, command: 'Antigravity' }];
      },
      setRunning(procs) {
        runningProcesses = procs;
      },
      getServerRestartCalls() {
        return serverRestartCalls;
      },
      signIn: (name) =>
        keyring.set(
          ANTIGRAVITY_KEYRING_SERVICE,
          ANTIGRAVITY_KEYRING_ACCOUNT,
          JSON.stringify({ email: `${name}@example.com` }),
        ),
      resize(columns, rows) {
        Object.assign(stdout, { columns, rows });
        stdout.emit('resize');
        return frame;
      },
      deleteBackup: (id) => keyring.delete(VAULT_KEYRING_SERVICE, id),
      async start(locale = 'en') {
        running = runInteractiveTui(service, { stdin, stdout, color: false, locale });
        await setImmediate();
        return frame;
      },
      async press(key) {
        input.write(key);
        await setImmediate();
        return frame;
      },
      async nextFrame() {
        await once(output, 'data', { signal: AbortSignal.timeout(5000) });
        return frame;
      },
    });
  } finally {
    if (running !== undefined) {
      input.write('\u0003');
      await running;
    }
    fs.rmSync(switchHome, { recursive: true, force: true });
  }
}

void it('discards live quota on external sign-in for an unsaved account', () =>
  withSession(async ({ signIn, start, press }) => {
    await signIn('alice');
    await start();
    assert.match(await press('g'), /42%/);
    await signIn('bob');
    const frame = await press('r');
    assert.match(frame, /bo\*\*\*@example\.com/);
    assert.doesNotMatch(frame, /42%/);
  }));

void it('removes the account confirmed on screen if its alias is reassigned', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await service.saveCurrentAccount({ alias: 'work' });
    await signIn('bob');
    await service.saveCurrentAccount({ alias: 'personal' });
    await start();
    await press('1');
    assert.match(await press('d'), /work/);
    await service.renameAccount('work', 'renamed');
    await service.renameAccount('personal', 'work');
    await press('y');
    assert.deepEqual(
      (await service.listAccounts()).accounts.map((a) => a.email),
      ['bob@example.com'],
    );
  }));

void it('discards quota results when the login changes before rendering the updated account list', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await start();
    assert.match(await press('g'), /42%/);
    const refresh = service.refreshActiveQuota.bind(service);
    service.refreshActiveQuota = async (options) => {
      const result = await refresh(options);
      await signIn('bob');
      return result;
    };
    const frame = await press('g');
    assert.match(frame, /bo\*\*\*@example\.com/);
    assert.match(frame, /Active account changed/);
    assert.doesNotMatch(frame, /42%/);
  }));

void it('undo uses the saved previous account across TUI sessions and alias changes', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await service.saveCurrentAccount({ alias: 'work' });
    await signIn('bob');
    await service.saveCurrentAccount({ alias: 'personal' });
    await service.switchAccount('work');
    assert.match(await start(), /Switch back to personal/);
    await service.renameAccount('personal', 'renamed');
    await press('u');
    assert.equal((await service.getCurrentStatus()).credential?.email, 'bob@example.com');
  }));

void it('binds the unsaved-session save confirmation to the displayed account', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('work');
    await service.saveCurrentAccount({ alias: 'work' });
    await signIn('alice');
    await start();
    const prompt = await press('\r');
    assert.match(prompt, /alice@example.com/);
    assert.doesNotMatch(prompt, /\[d\]/);
    await press('\r');
    assert.equal((await service.getCurrentStatus()).credential?.email, 'work@example.com');
    await signIn('bob');
    assert.match(await press('\r'), /Refreshed Antigravity credential status/);
    assert.match(await press('\r'), /bob@example.com/);
    await signIn('carol');
    assert.match(await press('\r'), /Active session changed/);
    assert.equal((await service.getCurrentStatus()).credential?.email, 'carol@example.com');
    assert.deepEqual(
      (await service.listAccounts()).accounts.map((a) => a.alias),
      ['work', 'alice'],
    );
  }));

void it('masks emails until details open, and Esc closes details before quitting', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await service.saveCurrentAccount({ alias: 'work' });
    const initial = await start();
    assert.match(initial, /al\*\*\*@example\.com/);
    assert.doesNotMatch(initial, /alice@example\.com/);
    assert.match(initial, /\[i\] Details/);
    const opened = await press('i');
    assert.match(opened, /work <alice@example\.com>/);
    assert.match(opened, /\[i\/Esc\] Hide/);
    const closed = await press('\u001b');
    assert.doesNotMatch(closed, /alice@example\.com/);
    assert.match(closed, /\[i\] Details/);
  }));

void it('refreshes status when Enter is pressed on the active account', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await service.saveCurrentAccount({ alias: 'work' });
    assert.match(await start(), /\[Enter\] Refresh/);
    assert.match(await press('\r'), /Refreshed Antigravity credential status/);
  }));

void it('shows alias errors in place instead of truncating or dropping input', () =>
  withSession(async ({ signIn, service, start, press }) => {
    await signIn('alice');
    await start();
    await press('s');
    assert.doesNotMatch(await press('x'.repeat(64)), /64/);
    const tooLong = await press('y');
    assert.match(tooLong, /up to 64 characters/);
    await press('\r');
    assert.equal((await service.listAccounts()).accounts.length, 0);
    assert.doesNotMatch(await press('\u007f'), /up to 64 characters/);
    assert.match(await press('\u00e9'), /letters A-Z/);
  }));

void it('rejects a different login while entering an alias after detection', () =>
  withSession(async ({ signIn, service, start, press, nextFrame }) => {
    await start();
    await press('a');
    await signIn('work');
    assert.match(await nextFrame(), /Detected <work@example.com>/);
    await press('\r');
    assert.equal((await service.listAccounts()).accounts[0]?.alias, 'work');
    await press('a');
    await signIn('alice');
    assert.match(await nextFrame(), /Detected <alice@example.com>/);
    await signIn('bob');
    assert.match(await press('\r'), /Active session changed/);
    assert.deepEqual(
      (await service.listAccounts()).accounts.map((a) => a.alias),
      ['work'],
    );
  }));

void it('shows why the requested desktop restart did not complete after switching', () =>
  withSession(async ({ signIn, service, start, press, openDesktop }) => {
    await signIn('work');
    await service.saveCurrentAccount({ alias: 'work' });
    await signIn('personal');
    await service.saveCurrentAccount({ alias: 'personal' });
    openDesktop();
    await start();
    await press('1');
    await press('\r');
    const frame = await press('\r');
    assert.match(frame, /Reopen manually/);
    assert.equal((await service.getCurrentStatus()).credential?.email, 'work@example.com');
  }));

for (const action of ['switch', 'add'] as const) {
  void it(`keeps a different saved login that appears during the TUI ${action} prompt`, () =>
    withSession(async ({ signIn, service, start, press, openDesktop }) => {
      for (const alias of ['work', 'other', 'personal']) {
        await signIn(alias);
        await service.saveCurrentAccount({ alias });
      }
      openDesktop();
      await start();
      const prompt = async () => {
        await press('1');
        await press(action === 'add' ? 'a' : '\r');
      };
      await prompt();
      await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, action === 'add' ? undefined : 'work');
      if (action === 'add') await press('\u001b');
      else {
        await press('3');
        await press('\r');
        await press('\r');
      }
      await prompt();
      await signIn('other');
      const result = await press('\r');
      assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'other');
      assert.match(result, /ot\*\*\*@example\.com/);
    }));
}

void it('offers a usable alias for an email starting with punctuation during guided add', () =>
  withSession(async ({ signIn, service, start, press, nextFrame }) => {
    await start();
    await press('a');
    await signIn('_team');
    assert.match(await nextFrame(), /Detected <_team@example.com>/);
    await press('\r');
    assert.equal((await service.getCurrentStatus()).matchedAccount?.email, '_team@example.com');
  }));

void it('follows selection and only accepts destructive confirmation while visible', () =>
  withSession(async ({ signIn, service, start, press, resize }) => {
    for (let i = 1; i <= 9; i++) {
      await signIn('user' + i);
      await service.saveCurrentAccount({ alias: 'user' + i });
    }
    resize(80, 12);
    const initial = await start('zh');
    assert.match(initial, /›.*user9/);
    assert.match(initial, /\[q\] 退出/);
    assert.match(await press('1'), /›.*user1/);
    await press('9');
    const prompt = await press('d');
    assert.match(prompt, /删除.*user9/);
    assert.equal(prompt.match(/\[y\]/g)?.length, 1);
    resize(28, 4);
    await press('y');
    assert.equal((await service.listAccounts()).accounts.length, 9);
    assert.match(resize(80, 12), /\[y\] 删除/);
    await press('y');
    assert.equal((await service.listAccounts()).accounts.length, 8);
  }));

void it('saves a first login made outside the TUI without a manual refresh', () =>
  withSession(async ({ signIn, service, start, press }) => {
    assert.match(await start(), /\[s\]/);
    await signIn('first');
    assert.match(await press('s'), /Save <first@example.com>/);
    await press('\r');
    assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'first');
  }));

void it('keeps the undo target in focus through running-app confirmation', () =>
  withSession(async ({ signIn, service, start, press, openDesktop }) => {
    for (const alias of ['work', 'personal']) {
      await signIn(alias);
      await service.saveCurrentAccount({ alias });
    }
    await service.switchAccount('work');
    openDesktop();
    await start();
    const prompt = await press('u');
    assert.match(prompt, /work -> personal/);
    assert.match(prompt, /›.*personal/);
    assert.equal(prompt.match(/\[Enter\]/g)?.length, 1);
    await press('\u001b');
    await signIn('guest');
    await press('s');
    await press('\u001b');
    await press('2');
    assert.match(await press('\r'), /guest@example.com -> personal/);
  }));

void it('distinguishes restoring a backup from keeping a detected login on cancel', () =>
  withSession(async ({ signIn, service, start, press, nextFrame }) => {
    await signIn('first');
    await service.saveCurrentAccount({ alias: 'first' });
    await start();
    const waiting = await press('a');
    assert.match(waiting, /2\/3/);
    assert.doesNotMatch(waiting, /Not signed in|›.*first/);
    assert.match(await press('\u001b'), /restored.*first/i);
    await press('a');
    await signIn('other');
    const detected = await nextFrame();
    assert.match(detected, /3\/3.*Detected <other@example.com>/);
    assert.match(detected, /Active.*ot\*\*\*@example\.com/);
    assert.doesNotMatch(detected, /Not signed in|›.*first/);
    const cancelled = await press('\u001b');
    assert.match(cancelled, /kept.*\[s\]/i);
    assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
  }));

void it('shows a complete recovery command for missing backups in Chinese', () =>
  withSession(async ({ signIn, service, start, press, resize, deleteBackup }) => {
    await signIn('work');
    const saved = await service.saveCurrentAccount({ alias: 'work' });
    await deleteBackup(saved.account.id);
    await signIn('personal');
    await service.saveCurrentAccount({ alias: 'personal' });
    resize(48, 12);
    await start('zh');
    await press('1');
    const failed = await press('\r');
    assert.match(failed, /找不到.*work.*备份/);
    assert.match(failed, /agy-switch save/);
    await signIn('work');
    const recovery = await press('s');
    assert.match(recovery, /保存 <work@example.com>/);
    assert.doesNotMatch(recovery, /找不到/);
  }));

void it('keeps the first save shortcut visible in narrow terminals', () =>
  withSession(async ({ start, resize }) => {
    resize(40, 10);
    assert.match(await start('zh'), /\[s\].*保存/);
  }));

void it('explains how to check the current login after a failed restore', () =>
  withSession(async ({ start, press, service, signIn }) => {
    await signIn('first');
    await start('zh');
    await press('a');
    service.rollbackAddAccount = () => Promise.reject(new Error('EACCES ya29.private'));
    const failure = await press('\u001b');
    assert.match(failure, /恢复.*agy-switch current/);
    assert.match(failure, /EACCES/);
    assert.doesNotMatch(failure, /private|已恢复/);
  }));

void it('restarts idle agy server on Enter, skips on s, and never auto-restarts when turns are active', () =>
  withSession(async ({ signIn, service, start, press, setRunning, getServerRestartCalls }) => {
    await signIn('work');
    await service.saveCurrentAccount({ alias: 'work' });
    await signIn('personal');
    await service.saveCurrentAccount({ alias: 'personal' });

    setRunning([{ kind: 'agy-server', pid: 500, command: '/usr/local/bin/agy', activeTurns: 0 }]);
    await start('zh');
    await press('1');
    const promptIdle = await press('\r');
    assert.match(promptIdle, /\[Enter\] 切换并重启服务/);
    const switched = await press('\r');
    assert.match(switched, /已重启服务/);
    assert.equal(getServerRestartCalls(), 1);

    await press('2');
    await press('\r');
    await press('s');
    assert.equal(getServerRestartCalls(), 1);

    setRunning([{ kind: 'agy-server', pid: 500, command: '/usr/local/bin/agy', activeTurns: 2 }]);
    await press('1');
    const promptBusy = await press('\r');
    assert.match(promptBusy, /\[Enter\] 仅切换/);
    await press('\r');
    assert.equal(getServerRestartCalls(), 1);
    assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'work');
  }));
