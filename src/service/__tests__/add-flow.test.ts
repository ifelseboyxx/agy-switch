import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../switcher.ts';

function makeBlob(email: string, accessToken: string, refreshToken: string): string {
  const json = JSON.stringify({
    token: { access_token: accessToken, refresh_token: refreshToken, expiry: '2026-12-08T16:00:00Z' },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-addflow-'));
}

void describe('AccountSwitcherService guided add flow & rollback guards', () => {
  void it('completes guided add for a new account and rejects completing with the same account', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });

      // Positive baseline control: signing in as bob completes cleanly.
      const preparedOk = await svc.prepareAddAccount();
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), null);
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      const added = await svc.completeAddAccount(preparedOk, { alias: 'personal' });
      assert.equal(added.created, true);
      assert.equal(added.account.alias, 'personal');

      // Refusal assertion: signing back into the same active account (bob) is rejected.
      const preparedSame = await svc.prepareAddAccount();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await assert.rejects(() => svc.completeAddAccount(preparedSame), /same account/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('restores previous account on rollbackAddAccount when active slot is empty or unchanged', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });

      const prepared = await svc.prepareAddAccount();
      assert.equal(await svc.rollbackAddAccount(prepared), true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('refuses to clobber a concurrent unrelated login during rollbackAddAccount after verifying empty-slot control', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });

      // Positive baseline control: empty slot restores cleanly.
      const preparedControl = await svc.prepareAddAccount();
      assert.equal(await svc.rollbackAddAccount(preparedControl), true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);

      // Refusal assertion: concurrent unrelated login must not be overwritten.
      const prepared = await svc.prepareAddAccount();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      assert.equal(await svc.rollbackAddAccount(prepared), false);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobB);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('does not overwrite a concurrent same-email re-login with a newer token during rollbackAddAccount', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const oldAlice = makeBlob('alice@example.com', 'at-old', 'rt-old');
      const freshAlice = makeBlob('alice@example.com', 'at-fresh', 'rt-fresh');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, oldAlice);
      await svc.saveCurrentAccount({ alias: 'alice' });

      // Positive baseline control: empty active slot restores cleanly.
      const preparedControl = await svc.prepareAddAccount();
      assert.equal(await svc.rollbackAddAccount(preparedControl), true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), oldAlice);

      // Refusal assertion: fresh re-login under same email must not be overwritten.
      const prepared = await svc.prepareAddAccount();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, freshAlice);
      assert.equal(await svc.rollbackAddAccount(prepared), false);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), freshAlice);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('restores previous active credential when prepareAddAccount fails writing post-clear index', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const unsavedBlob = makeBlob('unsaved@example.com', 'at-u', 'rt-u');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, unsavedBlob);
      let clockCalls = 0;
      await assert.rejects(
        () =>
          svc.prepareAddAccount({
            discardUnsaved: true,
            now: () => {
              clockCalls += 1;
              if (clockCalls === 2) throw new Error('post-clear clock failure');
              return new Date('2026-12-08T10:00:00.000Z');
            },
          }),
        /restored previous active credential/i,
      );
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), unsavedBlob);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
