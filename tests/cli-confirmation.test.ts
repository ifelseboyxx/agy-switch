import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { it } from 'node:test';

import { runCli } from '../src/cli/main.ts';
import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE } from '../src/core/constants.ts';
import { createMemoryKeyring } from '../src/keyring/memory.ts';
import { createAccountSwitcherService } from '../src/service/switcher.ts';

void it('keeps the original use target while confirming an unsaved login', async (t) => {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-confirm-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const service = createAccountSwitcherService({
    switchHome,
    keyring,
    detectProcesses: () => Promise.resolve([]),
    readPassiveQuota: () => null,
  });
  const activate = (email: string) =>
    keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, JSON.stringify({ email }));
  await activate('alice@example.com');
  await service.saveCurrentAccount({ alias: 'work' });
  await activate('bob@example.com');
  await service.saveCurrentAccount({ alias: 'personal' });
  await activate('other@example.com');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const prompt = once(stdout, 'data', { signal: AbortSignal.timeout(5000) });
  const pending = runCli(['use', 'work', '--no-color'], { stdin, stdout, isTTY: true, keyring, service });
  await prompt;
  await service.renameAccount('work', 'renamed');
  await service.renameAccount('personal', 'work');
  stdin.end('y\n');
  assert.equal(await pending, 0);
  assert.equal((await service.getCurrentStatus()).credential?.email, 'alice@example.com');
});

void it('explains a skipped desktop restart in Chinese without hiding running CLI sessions', async (t) => {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-restart-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const service = createAccountSwitcherService({
    switchHome,
    keyring,
    detectProcesses: () => Promise.resolve([{ pid: 123, kind: 'agy-cli', command: 'agy' }]),
    readPassiveQuota: () => null,
  });
  await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, 'sample');
  await service.saveCurrentAccount({ alias: 'work' });
  await service.logoutActiveAccount({ force: true });
  const stdout = new PassThrough();
  let output = '';
  stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  const code = await runCli(['use', 'work', '--lang', 'zh', '--force', '--restart-app'], {
    stdout,
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(code, 0);
  assert.match(output, /未检测到.*桌面端/);
  assert.match(output, /agy-cli.*重启/);
});

void it('surfaces agy-server activeTurns in use --json and bilingual CLI warnings', async (t) => {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-srv-cli-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const service = createAccountSwitcherService({
    switchHome,
    keyring,
    detectProcesses: () =>
      Promise.resolve([
        { pid: 5001, kind: 'agy-server', command: '/usr/local/bin/agy --secret=nope', activeTurns: 2 },
        { pid: 5002, kind: 'agy-cli', command: '/usr/local/bin/agy' },
      ]),
    readPassiveQuota: () => null,
  });
  await keyring.set(
    ANTIGRAVITY_KEYRING_SERVICE,
    ANTIGRAVITY_KEYRING_ACCOUNT,
    JSON.stringify({ email: 'a@example.com' }),
  );
  await service.saveCurrentAccount({ alias: 'work' });
  await keyring.set(
    ANTIGRAVITY_KEYRING_SERVICE,
    ANTIGRAVITY_KEYRING_ACCOUNT,
    JSON.stringify({ email: 'b@example.com' }),
  );
  await service.saveCurrentAccount({ alias: 'personal' });

  const errZh = new PassThrough();
  const blockedCode = await runCli(['use', 'work', '--lang', 'zh', '--no-color'], {
    stdout: new PassThrough(),
    stderr: errZh,
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(blockedCode, 1);
  assert.match(String(errZh.read()), /后台 agy server.*agy server stop \/ agy server restart/);

  const outJson = new PassThrough();
  let jsonRaw = '';
  outJson.on('data', (chunk: Buffer) => {
    jsonRaw += chunk.toString('utf8');
  });
  const okCode = await runCli(['use', 'work', '--force', '--json'], {
    stdout: outJson,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(okCode, 0);
  const parsed = JSON.parse(jsonRaw) as {
    runningProcesses: Array<{ pid: number; kind: string; activeTurns?: number; command?: string }>;
  };
  assert.deepEqual(parsed.runningProcesses, [
    { pid: 5001, kind: 'agy-server', activeTurns: 2 },
    { pid: 5002, kind: 'agy-cli' },
  ]);

  const outZh = new PassThrough();
  let zhText = '';
  outZh.on('data', (chunk: Buffer) => {
    zhText += chunk.toString('utf8');
  });
  const zhCode = await runCli(['use', 'personal', '--force', '--lang', 'zh', '--no-color'], {
    stdout: outZh,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(zhCode, 0);
  assert.match(zhText, /agy-server.*agy server restart/);
});

void it('handles --restart-server in CLI output for idle restart and active-turn skip', async (t) => {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-srv-restart-cli-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  let running: Array<{ pid: number; kind: 'agy-server'; command: string; activeTurns?: number }> = [
    { pid: 6001, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 },
  ];
  let restartCalls = 0;
  let forceFail = false;
  const service = createAccountSwitcherService({
    switchHome,
    keyring,
    detectProcesses: () => Promise.resolve(running),
    restartAgyServer: (procs) => {
      restartCalls += 1;
      if (forceFail) {
        return Promise.resolve({ restarted: false, reason: 'Failed to restart background agy server: spawn EACCES' });
      }
      const busy = procs.some((p) => p.kind === 'agy-server' && (p.activeTurns ?? 0) > 0);
      if (busy) {
        return Promise.resolve({ restarted: false, reason: 'Background agy server has 2 active turns.' });
      }
      if (procs.some((p) => p.kind === 'agy-server' && p.activeTurns === undefined)) {
        return Promise.resolve({
          restarted: false,
          reason:
            'Could not verify whether background agy server has active turns; skipped automatic restart. Run "agy server restart --wait" manually.',
        });
      }
      return Promise.resolve({ restarted: true, reason: 'Gracefully restarted background agy server.' });
    },
    readPassiveQuota: () => null,
  });
  await keyring.set(
    ANTIGRAVITY_KEYRING_SERVICE,
    ANTIGRAVITY_KEYRING_ACCOUNT,
    JSON.stringify({ email: 'a@example.com' }),
  );
  await service.saveCurrentAccount({ alias: 'work' });
  await keyring.set(
    ANTIGRAVITY_KEYRING_SERVICE,
    ANTIGRAVITY_KEYRING_ACCOUNT,
    JSON.stringify({ email: 'b@example.com' }),
  );
  await service.saveCurrentAccount({ alias: 'personal' });

  const outOk = new PassThrough();
  let okText = '';
  outOk.on('data', (chunk: Buffer) => {
    okText += chunk.toString('utf8');
  });
  const okCode = await runCli(['use', 'work', '--force', '--restart-server', '--lang', 'zh', '--no-color'], {
    stdout: outOk,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(okCode, 0);
  assert.equal(restartCalls, 1);
  assert.match(okText, /已优雅重启后台 agy server/);
  assert.doesNotMatch(okText, /检测到正在运行的进程/);

  running = [{ pid: 6001, kind: 'agy-server' as const, command: '/usr/local/bin/agy', activeTurns: 2 }];
  const outBusy = new PassThrough();
  let busyText = '';
  outBusy.on('data', (chunk: Buffer) => {
    busyText += chunk.toString('utf8');
  });
  const busyCode = await runCli(['use', 'personal', '--force', '--restart-server', '--lang', 'zh', '--no-color'], {
    stdout: outBusy,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(busyCode, 0);
  assert.match(busyText, /2 个活跃轮次.*agy server restart --wait/);
  assert.doesNotMatch(busyText, /检测到正在运行的进程/);

  forceFail = true;
  const outFail = new PassThrough();
  let failText = '';
  outFail.on('data', (chunk: Buffer) => {
    failText += chunk.toString('utf8');
  });
  const failCode = await runCli(['use', 'work', '--force', '--restart-server', '--lang', 'zh', '--no-color'], {
    stdout: outFail,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(failCode, 0);
  assert.match(failText, /spawn EACCES/);

  forceFail = false;
  running = [{ pid: 6001, kind: 'agy-server', command: '/usr/local/bin/agy' }];
  const outUnknown = new PassThrough();
  let unknownText = '';
  outUnknown.on('data', (chunk: Buffer) => {
    unknownText += chunk.toString('utf8');
  });
  const unknownCode = await runCli(['use', 'personal', '--force', '--restart-server', '--lang', 'zh', '--no-color'], {
    stdout: outUnknown,
    stderr: new PassThrough(),
    isTTY: false,
    keyring,
    service,
  });
  assert.equal(unknownCode, 0);
  assert.match(unknownText, /无法确认后台 agy server 是否有活跃轮次.*agy server restart --wait/);
});
