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
