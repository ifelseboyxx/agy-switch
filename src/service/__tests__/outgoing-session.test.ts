import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  VAULT_KEYRING_SERVICE,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { RunningProcessInfo } from '../../types.ts';
import { createAccountSwitcherService } from '../switcher.ts';

async function setup(t: TestContext) {
  const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-outgoing-'));
  t.after(() => fs.rmSync(switchHome, { recursive: true, force: true }));
  const keyring = createMemoryKeyring();
  const processes: RunningProcessInfo[] = [];
  const service = createAccountSwitcherService({
    keyring,
    switchHome,
    detectProcesses: () => Promise.resolve(processes),
    readPassiveQuota: () => null,
  });
  const activate = (email: string, revision: number) =>
    keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, JSON.stringify({ email, revision }));
  await activate('a@example.com', 1);
  await service.saveCurrentAccount({ alias: 'alice' });
  await activate('b@example.com', 1);
  const { account } = await service.saveCurrentAccount({ alias: 'bob' });
  return { service, keyring, account, activate, processes };
}

for (const action of ['use', 'add', 'logout'] as const) {
  void it(`protects the active login on ${action} when only its index entry survives`, async (t) => {
    const { service, keyring, account } = await setup(t);
    const leave = {
      use: () => service.switchAccount('alice'),
      add: () => service.prepareAddAccount(),
      logout: () => service.logoutActiveAccount(),
    };
    await leave[action]();
    assert.notEqual((await service.getCurrentStatus()).matchedAccount?.id, account.id);
    await service.switchAccount('bob');
    await keyring.delete(VAULT_KEYRING_SERVICE, account.id);
    await assert.rejects(leave[action], /vault.*agy-switch save/i);
    assert.equal((await service.getCurrentStatus()).credential?.payloadFingerprint, account.payloadFingerprint);
  });
}

for (const action of ['use', 'logout', 'add'] as const) {
  void it(`keeps a new credential written during the ${action} process prompt`, async (t) => {
    const { service, activate, processes, account } = await setup(t);
    processes.push({ pid: 123, kind: 'agy-cli', command: 'agy' });
    const leave = (confirmProceed: () => Promise<boolean>) => {
      if (action === 'add') return service.prepareAddAccount({ confirmProceed, discardUnsaved: true });
      if (action === 'logout') return service.logoutActiveAccount({ confirmProceed });
      return service.switchAccount('alice', { confirmProceed });
    };
    await leave(() => Promise.resolve(true));
    assert.notEqual((await service.getCurrentStatus()).matchedAccount?.id, account.id);
    await service.switchAccount('bob', { force: true });
    const confirmProceed = async () => {
      await activate('b@example.com', 2);
      return true;
    };
    await assert.rejects(leave(confirmProceed), /active session changed/i);
    const status = await service.getCurrentStatus();
    assert.equal(status.matchedAccount?.id, account.id);
    assert.equal(status.tokenDrifted, true);
    await service.switchAccount('alice', { force: true });
    await service.switchAccount('bob', { force: true });
    assert.equal(
      (await service.getCurrentStatus()).credential?.payloadFingerprint,
      status.credential?.payloadFingerprint,
    );
  });
}

void it('limits discard confirmation to the unsaved session shown to the user', async (t) => {
  const { service, activate } = await setup(t);
  await activate('new@example.com', 1);
  const expectedActiveFingerprint = (await service.probeActiveCredential())?.payloadFingerprint;
  assert.ok(expectedActiveFingerprint);
  const options = { discardUnsaved: true, expectedActiveFingerprint };
  assert.equal((await service.switchAccount('alice', options)).changed, true);
  await activate('different@example.com', 1);
  await assert.rejects(service.switchAccount('bob', options), /active session changed/i);
  assert.equal((await service.getCurrentStatus()).credential?.email, 'different@example.com');
});

void it('only saves the login detected by guided add', async (t) => {
  const { service, activate } = await setup(t);
  const prepared = await service.prepareAddAccount();
  await activate('first@example.com', 1);
  const expectedPayloadFingerprint = (await service.probeActiveCredential())?.payloadFingerprint;
  assert.ok(expectedPayloadFingerprint);
  const options = { alias: 'first', expectedPayloadFingerprint };
  assert.equal((await service.completeAddAccount(prepared, options)).account.alias, 'first');
  const second = await service.prepareAddAccount();
  await activate('next@example.com', 1);
  const seen = await service.probeActiveCredential();
  await activate('another@example.com', 1);
  await assert.rejects(
    service.completeAddAccount(second, { alias: 'other', expectedPayloadFingerprint: seen?.payloadFingerprint }),
    /active session changed/i,
  );
  assert.equal((await service.getCurrentStatus()).unsaved, true);
});

void it('returns to the account active before add even with an older switch in history', async (t) => {
  const { service, activate } = await setup(t);
  await service.switchAccount('alice');
  const prepared = await service.prepareAddAccount();
  await activate('c@example.com', 1);
  await service.completeAddAccount(prepared, { alias: 'charlie' });
  assert.equal((await service.switchAccount('-')).target.alias, 'alice');
  assert.equal((await service.switchAccount('-')).target.alias, 'charlie');
});

void it('explains a skipped restart when no desktop process is detected at switch time', async (t) => {
  const { service } = await setup(t);
  const result = await service.switchAccount('alice', { restartApp: true });
  assert.equal(result.changed, true);
  assert.equal(result.appRestarted, false);
  assert.match(result.appRestartReason ?? '', /no .*desktop.*detected/i);
});

void it('refuses to activate an inconsistent backup even when the email still matches', async (t) => {
  const { service, keyring, account } = await setup(t);
  assert.equal((await service.switchAccount('alice')).changed, true);
  await service.switchAccount('bob');
  await keyring.set(
    VAULT_KEYRING_SERVICE,
    'email:a@example.com',
    JSON.stringify({ email: 'a@example.com', revision: 2 }),
  );
  await assert.rejects(service.switchAccount('alice'), /fingerprint mismatch/i);
  assert.equal((await service.getCurrentStatus()).matchedAccount?.id, account.id);
});

for (const action of ['use', 'add', 'logout'] as const) {
  void it(`does not archive a stale refresh when the login changes during the ${action} prompt`, async (t) => {
    const { service, keyring, account, activate, processes } = await setup(t);
    await activate('b@example.com', 2);
    await service.switchAccount('alice');
    await service.switchAccount('bob');
    const saved = await keyring.get(VAULT_KEYRING_SERVICE, account.id);
    assert.equal(saved, JSON.stringify({ email: 'b@example.com', revision: 2 }));
    await activate('b@example.com', 3);
    processes.push({ pid: 123, kind: 'agy-cli', command: 'agy' });
    const options = {
      async confirmProceed() {
        await activate('other@example.com', 1);
        return true;
      },
    };
    const leave = {
      use: () => service.switchAccount('alice', options),
      add: () => service.prepareAddAccount(options),
      logout: () => service.logoutActiveAccount(options),
    };
    await assert.rejects(leave[action](), /active session changed/i);
    assert.equal(await keyring.get(VAULT_KEYRING_SERVICE, account.id), saved);
    assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
  });
}

void it('keeps the index in sync when a new login arrives during outgoing backup', async (t) => {
  const { service, keyring, account, activate } = await setup(t);
  await activate('b@example.com', 2);
  const refreshed = await service.probeActiveCredential();
  assert.ok(refreshed);
  const set = keyring.set.bind(keyring);
  keyring.set = async (s, a, raw) => {
    await set(s, a, raw);
    if (s === VAULT_KEYRING_SERVICE && a === account.id) await activate('other@example.com', 1);
  };
  await assert.rejects(service.logoutActiveAccount(), /active session changed/i);
  assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
  assert.equal(
    (await service.listAccounts()).accounts.find((a) => a.id === account.id)?.payloadFingerprint,
    refreshed.payloadFingerprint,
  );
});

void it('returns the updated record when syncing a refreshed active login in place', async (t) => {
  const { service, activate } = await setup(t);
  await activate('b@example.com', 2);
  const result = await service.switchAccount('bob');
  assert.equal(result.autoSavedPrevious, true);
  assert.deepEqual(result.target, (await service.getCurrentStatus()).matchedAccount);
});

void it('does not overwrite an inconsistent outgoing backup on token drift', async (t) => {
  const { service, activate, keyring, account } = await setup(t);
  await activate('b@example.com', 2);
  assert.equal((await service.switchAccount('alice')).autoSavedPrevious, true);
  await service.switchAccount('bob');
  await activate('b@example.com', 3);
  const unexpected = JSON.stringify({ email: 'b@example.com', revision: 4 });
  await keyring.set(VAULT_KEYRING_SERVICE, account.id, unexpected);
  await assert.rejects(service.switchAccount('alice'), /vault.*fingerprint mismatch/i);
  assert.equal(await keyring.get(VAULT_KEYRING_SERVICE, account.id), unexpected);
  assert.equal((await service.getCurrentStatus()).matchedAccount?.alias, 'bob');
});

void it('keeps the last verified index record on silent vault write failure', async (t) => {
  const { service, activate, keyring, account } = await setup(t);
  assert.equal((await service.saveCurrentAccount()).account.id, account.id);
  await activate('b@example.com', 2);
  const set = keyring.set.bind(keyring);
  keyring.set = (s, a, raw) => (s === VAULT_KEYRING_SERVICE ? Promise.resolve() : set(s, a, raw));
  await assert.rejects(service.saveCurrentAccount(), /vault.*verif/i);
  assert.equal((await service.getCurrentStatus()).matchedAccount?.payloadFingerprint, account.payloadFingerprint);
});

void it('preserves a third login that appears before switch readback', async (t) => {
  const { service, activate } = await setup(t);
  assert.equal((await service.switchAccount('alice')).changed, true);
  await assert.rejects(
    service.switchAccount('bob', {
      onPhase(phase) {
        if (phase === 'verifying') void activate('other@example.com', 1);
      },
    }),
    /active session changed/i,
  );
  assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
});

void it('does not restore over a new login if post-clear indexing fails', async (t) => {
  const { service, activate } = await setup(t);
  const control = await service.prepareAddAccount();
  assert.equal(await service.rollbackAddAccount(control), true);
  let calls = 0;
  await assert.rejects(
    service.prepareAddAccount({
      now() {
        if (++calls === 2) {
          void activate('other@example.com', 1);
          throw new Error('clock failure');
        }
        return new Date();
      },
    }),
    /active session changed/i,
  );
  assert.equal((await service.getCurrentStatus()).credential?.email, 'other@example.com');
});
