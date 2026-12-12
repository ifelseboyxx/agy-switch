import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
  VAULT_KEYRING_SERVICE,
} from '../../core/constants.ts';
import { resolveIndexPath } from '../../core/paths.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import type { KeyringBackend } from '../../types.ts';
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-rec-'));
}

void describe('AccountSwitcherService recovery, add-flow, and quota races', () => {
  void it('rolls back active credential if write fails during switch', async () => {
    const home = makeTempHome();
    try {
      const base = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');

      let failNextActiveWrite = false;
      const flakyKeyring: KeyringBackend = {
        platform: 'memory',
        get: (s, a) => base.get(s, a),
        delete: (s, a) => base.delete(s, a),
        checkHealth: () => base.checkHealth(),
        async set(s, a, secret) {
          if (failNextActiveWrite && s === ANTIGRAVITY_KEYRING_SERVICE) {
            failNextActiveWrite = false;
            throw new Error('simulated keyring write failure');
          }
          await base.set(s, a, secret);
        },
      };

      const svc = createAccountSwitcherService({
        keyring: flakyKeyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });

      await flakyKeyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await flakyKeyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      failNextActiveWrite = true;
      await assert.rejects(() => svc.switchAccount('alice'), /simulated keyring write failure/);
      assert.equal(await flakyKeyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobB);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('deletes dirty active entry on readback mismatch when previous slot was empty', async () => {
    const home = makeTempHome();
    try {
      const base = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const dirtyBlob = makeBlob('alice@example.com', 'at-dirty', 'rt-dirty');

      let corruptActiveWrite = false;
      const keyring: KeyringBackend = {
        platform: 'memory',
        get: (s, a) => base.get(s, a),
        delete: (s, a) => base.delete(s, a),
        checkHealth: () => base.checkHealth(),
        async set(s, a, secret) {
          if (corruptActiveWrite && s === ANTIGRAVITY_KEYRING_SERVICE) {
            corruptActiveWrite = false;
            await base.set(s, a, dirtyBlob);
            return;
          }
          await base.set(s, a, secret);
        },
      };

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await base.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await base.delete(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);

      corruptActiveWrite = true;
      await assert.rejects(() => svc.switchAccount('alice'), /readback digest does not match/i);
      assert.equal(await base.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), null);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('throws compound error when both active write and rollback fail', async () => {
    const home = makeTempHome();
    try {
      const base = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');

      let failAllActiveWrites = false;
      const keyring: KeyringBackend = {
        platform: 'memory',
        get: (s, a) => base.get(s, a),
        delete: (s, a) => base.delete(s, a),
        checkHealth: () => base.checkHealth(),
        async set(s, a, secret) {
          if (failAllActiveWrites && s === ANTIGRAVITY_KEYRING_SERVICE) {
            throw new Error('keychain unavailable');
          }
          await base.set(s, a, secret);
        },
      };

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await base.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await base.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      failAllActiveWrites = true;
      await assert.rejects(() => svc.switchAccount('alice'), /Rollback failed.*restore previous active credential/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('rolls back active keyring when index persistence fails during switch', async () => {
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
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      // Positive baseline control: normal switch persists index and switches cleanly.
      const baseline = await svc.switchAccount('alice');
      assert.equal(baseline.changed, true);
      await svc.switchAccount('bob');

      const indexPath = resolveIndexPath(home);
      await assert.rejects(
        () =>
          svc.switchAccount('alice', {
            onPhase(phase) {
              if (phase === 'verifying') {
                const target = path.join(home, 'dummy-target.json');
                fs.writeFileSync(target, '{}', 'utf8');
                fs.unlinkSync(indexPath);
                fs.symlinkSync(target, indexPath);
              }
            },
          }),
        /rolled back active OS keyring/i,
      );
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobB);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('rejects email-keyed vault blob whose decoded payload lacks email after verifying valid control', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const opaqueJson = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(
        JSON.stringify({ token: { access_token: 'at-x', refresh_token: 'rt-x' } }),
        'utf8',
      ).toString('base64')}`;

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

      const ok = await svc.switchAccount('alice');
      assert.equal(ok.changed, true);

      await keyring.set(VAULT_KEYRING_SERVICE, 'email:bob@example.com', opaqueJson);
      await assert.rejects(() => svc.switchAccount('bob'), /Vault integrity mismatch.*no email/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('fails closed on switchAccount when process probe errors unless force is passed', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      let probeShouldFail = false;

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () =>
          probeShouldFail ? Promise.reject(new Error('ps failed (exit 1)')) : Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      const ok = await svc.switchAccount('alice');
      assert.equal(ok.changed, true);

      probeShouldFail = true;
      await assert.rejects(() => svc.switchAccount('bob'), /verify whether Antigravity/i);

      const forced = await svc.switchAccount('bob', { force: true });
      assert.equal(forced.changed, true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('restores previous active credential when logoutActiveAccount fails writing post-clear index', async () => {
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
          svc.logoutActiveAccount({
            discardUnsaved: true,
            now: () => {
              clockCalls += 1;
              if (clockCalls === 2) throw new Error('post-clear logout clock failure');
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

  void it('rolls back active keyring when options.now throws during commitSwitchCredentialAndIndex', async () => {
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
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      let clockCalls = 0;
      await assert.rejects(
        () =>
          svc.switchAccount('alice', {
            now: () => {
              clockCalls += 1;
              if (clockCalls === 2) return new Date(Number.NaN);
              return new Date('2026-12-08T10:00:00.000Z');
            },
          }),
        /rolled back active OS keyring/i,
      );
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobB);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('resolves committed switchAccount even if restartDesktopApp throws', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () =>
          Promise.resolve([
            { pid: 4321, kind: 'antigravity-app', command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
          ]),
        restartDesktopApp: () => Promise.reject(new Error('open ENOENT')),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      const res = await svc.switchAccount('alice', { force: true, restartApp: true });
      assert.equal(res.changed, true);
      assert.equal(res.appRestarted, false);
      assert.equal(res.appRestartReason, 'open ENOENT');
      assert.equal(res.target.alias, 'alice');
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
