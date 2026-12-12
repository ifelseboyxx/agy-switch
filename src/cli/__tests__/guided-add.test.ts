import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, type TestContext } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { AccountSwitcherService } from '../../types.ts';
import { runCliGuidedAdd } from '../guided-add.ts';
import { runCli } from '../main.ts';
import { askLine } from '../prompts.ts';
import { makeFakeTtyStreams } from './tty.ts';

function makeBlob(email: string, rt: string): string {
  const json = JSON.stringify({
    token: { access_token: `at-${rt}`, refresh_token: rt },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function setupCancellation(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-cli-cancel-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const service = createAccountSwitcherService({
    keyring,
    switchHome: home,
    detectProcesses: () => Promise.resolve([]),
    readPassiveQuota: () => null,
  });
  const activate = (name: string) =>
    keyring.set(
      ANTIGRAVITY_KEYRING_SERVICE,
      ANTIGRAVITY_KEYRING_ACCOUNT,
      makeBlob(`${name}@example.com`, `rt-${name}`),
    );
  const cancel = async (locale: string, afterPrepare: () => Promise<void>) => {
    const { stdin, stdout, output } = makeFakeTtyStreams();
    const stderr = new PassThrough();
    const wrapped: AccountSwitcherService = {
      ...service,
      async prepareAddAccount(opts) {
        const prepared = await service.prepareAddAccount(opts);
        await afterPrepare();
        process.emit('SIGINT', 'SIGINT');
        return prepared;
      },
    };
    const code = await runCli(['add', '--lang', locale, '--no-color'], {
      stdin,
      stdout,
      stderr,
      keyring,
      service: wrapped,
      isTTY: true,
    });
    assert.equal(code, 1);
    return { out: String(output.read() ?? ''), err: String(stderr.read() ?? '') };
  };
  return { service, activate, cancel };
}

void describe('CLI prompts and guided add cancellation', () => {
  void it('cancels askLine on Esc when cancelOnEsc is enabled after verifying normal text baseline', async () => {
    const okIn = new PassThrough();
    const okOut = new PassThrough();
    const okPromise = askLine({ input: okIn, output: okOut }, 'Alias: ', { cancelOnEsc: true });
    okIn.write('work\n');
    assert.equal(await okPromise, 'work');

    const escIn = new PassThrough();
    const escOut = new PassThrough();
    const escPromise = askLine({ input: escIn, output: escOut }, 'Alias: ', { cancelOnEsc: true });
    escIn.write('\u001b');
    assert.equal(await escPromise, null);
  });

  void it('reports a new unsaved login retained during cancellation in both locales', async (t) => {
    const { activate, cancel } = setupCancellation(t);
    await activate('alice');
    const zh = await cancel('zh', () => activate('bob'));
    assert.match(zh.out, /保留.*未保存.*agy-switch save/);
    assert.doesNotMatch(zh.out, /已恢复/);
    const en = await cancel('en', () => activate('charlie'));
    assert.match(en.out, /kept.*not saved.*agy-switch save/i);
  });

  void it('does not ask to save a retained login already in the vault', async (t) => {
    const { service, activate, cancel } = setupCancellation(t);
    await activate('bob');
    await service.saveCurrentAccount({ alias: 'bob' });
    await activate('alice');
    const { out } = await cancel('zh', () => activate('bob'));
    assert.match(out, /已取消/);
    assert.doesNotMatch(out, /已恢复|agy-switch save/);
  });

  void it('reports a silent restore failure as an unconfirmed cancellation', async (t) => {
    const { service, activate, cancel } = setupCancellation(t);
    await activate('alice');
    service.rollbackAddAccount = () => Promise.resolve(true);
    const { out } = await cancel('zh', () => Promise.resolve());
    assert.match(out, /已取消/);
    assert.doesNotMatch(out, /已恢复|agy-switch save/);
  });

  void it('surfaces a sanitized rollback error after interrupting preparation', async (t) => {
    const { service, activate, cancel } = setupCancellation(t);
    await activate('alice');
    service.rollbackAddAccount = () => Promise.reject(new Error('EACCES ya29.private'));
    const { out, err } = await cancel('zh', () => Promise.resolve());
    assert.match(err, /恢复.*agy-switch current.*EACCES/);
    assert.doesNotMatch(err, /private/);
    assert.doesNotMatch(out, /已恢复/);
  });

  void it('rolls back prepared session when SIGINT arrives during prepareAddAccount in CLI guided add', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-cli-add-r208-'));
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
      let rollbackCount = 0;
      const wrappedSvc: AccountSwitcherService = {
        ...baseSvc,
        async prepareAddAccount(opts) {
          const prepared = await baseSvc.prepareAddAccount(opts);
          await new Promise<void>((resolve) => {
            releasePrepare = resolve;
          });
          return prepared;
        },
        async rollbackAddAccount(prepared) {
          rollbackCount += 1;
          return baseSvc.rollbackAddAccount(prepared);
        },
      };

      const { stdin, stdout, output } = makeFakeTtyStreams();
      const addPromise = runCliGuidedAdd(wrappedSvc, stdin, stdout, {
        force: true,
        discardUnsaved: false,
        json: false,
        color: false,
        reducedMotion: true,
        interactive: true,
      });

      await new Promise((r) => setTimeout(r, 20));
      assert.ok(releasePrepare !== null);
      process.emit('SIGINT', 'SIGINT');
      (releasePrepare as () => void)();

      const code = await addPromise;
      assert.equal(code, 1);
      assert.equal(rollbackCount, 1);
      assert.match(String(output.read()), /Restored previous active account/);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

void it('stops waiting and restores the original login when the keyring probe fails', async (t) => {
  const { service, activate } = setupCancellation(t);
  await activate('alice');
  const { stdin, stdout, input } = makeFakeTtyStreams();
  const stderr = new PassThrough();
  let calls = 0;
  service.probeActiveCredential = () => {
    if (++calls > 1) input.write('\u001b');
    return Promise.reject(new Error('EACCES ya29.private'));
  };
  const code = await runCli(['add', '--no-color'], {
    stdin,
    stdout,
    stderr,
    service,
    keyring: createMemoryKeyring(),
    isTTY: true,
  });
  assert.equal(code, 1);
  assert.equal(calls, 1);
  assert.equal((await service.getCurrentStatus()).credential?.email, 'alice@example.com');
  const detail = String(stderr.read());
  assert.match(detail, /EACCES/);
  assert.doesNotMatch(detail, /private/);
});
