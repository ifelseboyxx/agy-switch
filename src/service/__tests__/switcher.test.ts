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
import type { RunningProcessInfo } from '../../types.ts';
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-svc-'));
}

void describe('AccountSwitcherService', () => {
  void it('saves accounts into OS keyring vault and keeps accounts.json free of raw secrets', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-alice-1', 'rt-alice-1');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      const saved = await svc.saveCurrentAccount({ alias: 'work' });
      assert.equal(saved.created, true);
      assert.equal(saved.account.alias, 'work');
      assert.equal(saved.account.email, 'alice@example.com');

      const indexRaw = fs.readFileSync(resolveIndexPath(home), 'utf8');
      assert.equal(indexRaw.includes('at-alice-1'), false);
      assert.equal(indexRaw.includes('rt-alice-1'), false);
      assert.equal(indexRaw.includes(GO_KEYRING_BASE64_PREFIX), false);
      assert.equal(await keyring.get(VAULT_KEYRING_SERVICE, 'email:alice@example.com'), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('auto-syncs refreshed token of outgoing account before switching to target account', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA1 = makeBlob('alice@example.com', 'at-alice-v1', 'rt-alice');
      const blobA2 = makeBlob('alice@example.com', 'at-alice-v2-refreshed', 'rt-alice');
      const blobB = makeBlob('bob@example.com', 'at-bob-v1', 'rt-bob');

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA1);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA2);
      const res = await svc.switchAccount('bob');

      assert.equal(res.changed, true);
      assert.equal(res.autoSavedPrevious, true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobB);
      assert.equal(await keyring.get(VAULT_KEYRING_SERVICE, 'email:alice@example.com'), blobA2);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('blocks switching from an unsaved session after verifying saved-session baseline passes', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobSaved1 = makeBlob('saved1@example.com', 'at-s1', 'rt-s1');
      const blobSaved2 = makeBlob('saved2@example.com', 'at-s2', 'rt-s2');
      const blobUnsaved = makeBlob('unsaved@example.com', 'at-u', 'rt-u');

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobSaved1);
      await svc.saveCurrentAccount({ alias: 'saved1' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobSaved2);
      await svc.saveCurrentAccount({ alias: 'saved2' });

      // Positive baseline control: switching from a saved session succeeds.
      const baseline = await svc.switchAccount('saved1');
      assert.equal(baseline.changed, true);

      // Refusal assertion: unsaved active session is protected.
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobUnsaved);
      await assert.rejects(() => svc.switchAccount('saved1'), /not saved/i);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobUnsaved);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('allows switching away from an unsaved session when discardUnsaved is set', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobSaved = makeBlob('saved@example.com', 'at-s', 'rt-s');
      const blobUnsaved = makeBlob('unsaved@example.com', 'at-u', 'rt-u');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobSaved);
      await svc.saveCurrentAccount({ alias: 'saved' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobUnsaved);

      const allowed = await svc.switchAccount('saved', { discardUnsaved: true });
      assert.equal(allowed.changed, true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobSaved);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('blocks switching when Antigravity processes are active after verifying idle baseline passes', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      let running: RunningProcessInfo[] = [];

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve(running),
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      // Positive baseline control: idle environment switches cleanly.
      const baseline = await svc.switchAccount('alice');
      assert.equal(baseline.changed, true);

      // Refusal assertion: active desktop process blocks switch without --force.
      running = [
        { pid: 4321, kind: 'antigravity-app', command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
      ];
      await assert.rejects(() => svc.switchAccount('bob'), /while Antigravity is running/i);

      running = [{ pid: 5555, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 2 }];
      await assert.rejects(
        () => svc.switchAccount('bob'),
        /agy-server \(pid 5555, 2 active turns\).*agy server stop.*agy server restart/i,
      );
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('restarts desktop app gracefully when force and restartApp are passed', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const running: RunningProcessInfo[] = [
        { pid: 4321, kind: 'antigravity-app', command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
      ];
      let restartCalled = false;

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve(running),
        restartDesktopApp: () => {
          restartCalled = true;
          return Promise.resolve({ restarted: true });
        },
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      const res = await svc.switchAccount('alice', { force: true, restartApp: true });
      assert.equal(res.changed, true);
      assert.equal(res.appRestarted, true);
      assert.equal(res.serverRestarted, false);
      assert.equal(restartCalled, true);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('restarts background agy server gracefully and keeps committed switch if restart fails or throws', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      let running: RunningProcessInfo[] = [
        { pid: 5555, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 },
      ];
      let restartBehavior: 'ok' | 'throw' = 'ok';
      let calls = 0;
      const phases: string[] = [];

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve(running),
        restartAgyServer: () => {
          calls += 1;
          if (restartBehavior === 'throw') return Promise.reject(new Error('agy ENOENT'));
          return Promise.resolve({ restarted: true });
        },
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      const okRes = await svc.switchAccount('alice', {
        force: true,
        restartServer: true,
        onPhase: (phase) => phases.push(phase),
      });
      assert.equal(okRes.changed, true);
      assert.equal(okRes.serverRestarted, true);
      assert.equal(okRes.serverRestartReason, undefined);
      assert.equal(calls, 1);
      assert.equal(phases.includes('restarting-server'), true);

      restartBehavior = 'throw';
      const errRes = await svc.switchAccount('bob', { force: true, restartServer: true });
      assert.equal(errRes.changed, true);
      assert.equal(errRes.serverRestarted, false);
      assert.match(errRes.serverRestartReason ?? '', /agy ENOENT/);
      assert.equal((await svc.getCurrentStatus()).matchedAccount?.alias, 'bob');

      running = [];
      const noneRes = await svc.switchAccount('alice', { force: true, restartServer: true });
      assert.equal(noneRes.serverRestarted, false);
      assert.match(noneRes.serverRestartReason ?? '', /No running background agy server/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('rejects switching if vaulted blob identity mismatches index metadata after verifying intact control', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob' });

      // Positive baseline control: intact alice vault switches cleanly.
      const baseline = await svc.switchAccount('alice');
      assert.equal(baseline.changed, true);
      await svc.switchAccount('bob');

      // Refusal assertion: corrupt alice's vault slot with bob's token.
      await keyring.set(VAULT_KEYRING_SERVICE, 'email:alice@example.com', blobB);
      await assert.rejects(() => svc.switchAccount('alice'), /Vault integrity mismatch/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('renames a saved account alias without modifying active keyring session', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await svc.saveCurrentAccount({ alias: 'work' });
      const renamed = await svc.renameAccount('work', 'corp');
      assert.equal(renamed.previousAlias, 'work');
      assert.equal(renamed.account.alias, 'corp');
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('removes a vault record while keeping the active keyring session intact', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await svc.saveCurrentAccount({ alias: 'corp' });
      const removed = await svc.removeAccount('corp');
      assert.equal(removed.wasActive, true);
      assert.equal(removed.vaultDeleted, true);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blobA);
      assert.equal((await svc.listAccounts()).accounts.length, 0);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('derives smart default alias from email local-part when alias is omitted', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });
      await keyring.set(
        ANTIGRAVITY_KEYRING_SERVICE,
        ANTIGRAVITY_KEYRING_ACCOUNT,
        makeBlob('alice.work@company.com', 'at-w', 'rt-w'),
      );
      const saved = await svc.saveCurrentAccount();
      assert.equal(saved.account.alias, 'alice.work');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('toggles between previous and current accounts using "-"', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await keyring.set(
        ANTIGRAVITY_KEYRING_SERVICE,
        ANTIGRAVITY_KEYRING_ACCOUNT,
        makeBlob('alice.work@company.com', 'at-w', 'rt-w'),
      );
      await svc.saveCurrentAccount({ alias: 'work' });
      await keyring.set(
        ANTIGRAVITY_KEYRING_SERVICE,
        ANTIGRAVITY_KEYRING_ACCOUNT,
        makeBlob('alice.dev@gmail.com', 'at-p', 'rt-p'),
      );
      await svc.saveCurrentAccount({ alias: 'personal' });

      const phases: string[] = [];
      const toggled = await svc.switchAccount('-', { onPhase: (p) => phases.push(p) });
      assert.equal(toggled.target.alias, 'work');
      assert.equal(phases.includes('writing-keyring'), true);
      assert.equal(phases.includes('verifying'), true);

      const flippedBack = await svc.switchAccount('-');
      assert.equal(flippedBack.target.alias, 'personal');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('suggests closest saved alias on typo query', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });
      await keyring.set(
        ANTIGRAVITY_KEYRING_SERVICE,
        ANTIGRAVITY_KEYRING_ACCOUNT,
        makeBlob('alice.dev@gmail.com', 'at-p', 'rt-p'),
      );
      await svc.saveCurrentAccount({ alias: 'personal' });

      await assert.rejects(() => svc.switchAccount('personl'), /Did you mean "personal"\?/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('auto-saves unsaved active session before switching when autoSaveUnsaved is enabled', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobWork = makeBlob('alice.work@company.com', 'at-w', 'rt-w');
      const blobUnsaved = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobWork);
      await svc.saveCurrentAccount({ alias: 'work' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobUnsaved);

      const autoSaved = await svc.switchAccount('work', { autoSaveUnsaved: true });
      assert.equal(autoSaved.changed, true);
      assert.equal(autoSaved.autoSavedUnsavedAccount?.alias, 'bob');
      assert.equal(await keyring.get(VAULT_KEYRING_SERVICE, 'email:bob@example.com'), blobUnsaved);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
