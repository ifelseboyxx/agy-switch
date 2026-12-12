import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { it, type TestContext } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  VAULT_KEYRING_SERVICE,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import { runCli } from '../main.ts';

async function setup(t: TestContext) {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-diagnostics-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const service = createAccountSwitcherService({
    keyring,
    switchHome,
    detectProcesses: () => Promise.resolve([]),
    readPassiveQuota: () => null,
  });
  const activate = (email: string) =>
    keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, JSON.stringify({ email }));
  await activate('a@example.com');
  const work = await service.saveCurrentAccount({ alias: 'work' });
  await activate('b@example.com');
  const home = await service.saveCurrentAccount({ alias: 'home' });
  const diagnostic = async (...args: string[]) => {
    const stderr = new PassThrough();
    const code = await runCli(['--lang', 'zh', ...args], { service, keyring, stderr, isTTY: false });
    assert.equal(code, 1);
    return String(stderr.read());
  };
  return { keyring, service, activate, work: work.account, home: home.account, diagnostic };
}

void it('distinguishes missing target credentials from an unprotected outgoing session', async (t) => {
  const { keyring, service, diagnostic, home } = await setup(t);
  assert.equal((await service.switchAccount('work')).changed, true);
  await service.switchAccount('home');
  await keyring.delete(VAULT_KEYRING_SERVICE, home.id);
  assert.match(await diagnostic('use', 'work'), /home.*备份.*agy-switch save/);
  await service.saveCurrentAccount();
  await service.switchAccount('work');
  await keyring.delete(VAULT_KEYRING_SERVICE, home.id);
  assert.match(await diagnostic('use', 'home'), /home.*登录.*agy-switch save/);
  assert.match(await diagnostic('use', 'home', '--lang', 'en'), /Vault credential missing for "home"/);
});

void it('directs users to inspect a mismatched backup without displaying its contents', async (t) => {
  const { keyring, service, diagnostic, work } = await setup(t);
  assert.equal((await service.switchAccount('work')).changed, true);
  await service.switchAccount('home');
  await keyring.set(VAULT_KEYRING_SERVICE, work.id, JSON.stringify({ email: work.email, revision: 2 }));
  assert.match(await diagnostic('use', 'work'), /work.*指纹.*agy-switch doctor/);
  await keyring.set(VAULT_KEYRING_SERVICE, work.id, JSON.stringify({ email: 'unknown@example.com' }));
  const mismatch = await diagnostic('use', 'work');
  assert.match(mismatch, /work.*身份.*agy-switch doctor/);
  assert.doesNotMatch(mismatch, /unknown@example/);
});

void it('suggests how to check a failed backup write', async (t) => {
  const { keyring, activate, diagnostic } = await setup(t);
  await activate('c@example.com');
  const set = keyring.set.bind(keyring);
  keyring.set = (s, a, raw) => (s === VAULT_KEYRING_SERVICE ? Promise.resolve() : set(s, a, raw));
  assert.match(await diagnostic('save', 'extra'), /extra.*校验失败.*agy-switch save/);
});

void it('asks users to check current identity after an intervening sign-in', async (t) => {
  const { keyring, diagnostic, service } = await setup(t);
  assert.equal((await service.switchAccount('work')).changed, true);
  const set = keyring.set.bind(keyring);
  keyring.set = async (s, a, raw) => {
    await set(s, a, raw);
    if (s === ANTIGRAVITY_KEYRING_SERVICE) await set(s, a, JSON.stringify({ email: 'other@example.com' }));
  };
  const message = await diagnostic('use', 'home');
  assert.match(message, /会话.*变.*agy-switch current/);
  assert.doesNotMatch(message, /未变|保持不变|已恢复/);
  assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
});

void it('keeps alias conflicts and input rules actionable in Chinese', async (t) => {
  const { diagnostic } = await setup(t);
  assert.match(await diagnostic('rename', 'work', 'home'), /别名.*home.*已.*其他/);
  assert.match(await diagnostic('rename', 'work', 'bad name'), /别名.*字母.*数字/);
  assert.match(await diagnostic('rename', 'work', 'a'.repeat(65)), /别名.*64/);
});

void it('retains typo suggestions and sanitizes the requested account', async (t) => {
  const { diagnostic } = await setup(t);
  assert.match(await diagnostic('use', 'wok'), /找不到.*wok.*work/);
  const message = await diagnostic('remove', 'ya29.private');
  assert.match(message, /找不到.*REDACTED_TOKEN/);
  assert.doesNotMatch(message, /private/);
});

void it('preserves sanitized system diagnostics without interpreting English as a known error', async (t) => {
  const { keyring, diagnostic } = await setup(t);
  keyring.get = () => Promise.reject(new Error('Active session changed. EACCES \x1b[31mya29.private'));
  const message = await diagnostic('current');
  assert.match(message, /Active session changed. EACCES .*REDACTED_TOKEN/);
  assert.doesNotMatch(message, /private/);
  assert.equal(message.includes('\x1b'), false);
});
