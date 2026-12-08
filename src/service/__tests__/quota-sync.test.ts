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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-qsync-'));
}

void describe('AccountSwitcherService quota sync guards', () => {
  void it('attributes passive agy-hud quota with floor and blocks stale bleed onto newly switched account', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');

      let passiveSnapshot = {
        capturedAt: '2026-12-08T09:00:00.000Z',
        source: 'agy-hud' as const,
        buckets: [
          {
            id: 'gemini-5h',
            remainingFraction: 0.64,
            resetTimeIso: '2026-12-08T12:00:00Z',
            resetTimeSec: Date.parse('2026-12-08T12:00:00Z') / 1000,
          },
        ],
      };

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: (minUpdatedAtMs) => {
          const ts = Date.parse(passiveSnapshot.capturedAt);
          if (minUpdatedAtMs !== null && ts <= minUpdatedAtMs) return null;
          return passiveSnapshot;
        },
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date('2026-12-08T09:01:00Z') });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob', now: () => new Date('2026-12-08T09:02:00Z') });

      await svc.switchAccount('alice', { now: () => new Date('2026-12-08T09:03:00Z') });
      passiveSnapshot = { ...passiveSnapshot, capturedAt: '2026-12-08T09:04:00.000Z' };
      await svc.switchAccount('bob', { now: () => new Date('2026-12-08T09:05:00Z') });

      const listed = await svc.listAccounts();
      assert.equal(listed.accounts.find((a) => a.alias === 'alice')?.lastQuota?.buckets[0]?.remainingFraction, 0.64);
      assert.equal(listed.accounts.find((a) => a.alias === 'bob')?.lastQuota, undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('floors single-account passive snapshots by savedAt so stale HUD data cannot bleed', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const passiveSnap = {
        capturedAt: '2026-12-08T09:00:00.000Z',
        source: 'agy-hud' as const,
        buckets: [{ id: 'gemini-5h', remainingFraction: 0.3, resetTimeIso: null, resetTimeSec: null }],
      };
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: (minUpdatedAtMs) => {
          const ts = Date.parse(passiveSnap.capturedAt);
          if (minUpdatedAtMs !== null && ts <= minUpdatedAtMs) return null;
          return passiveSnap;
        },
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      const savedA = await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date('2026-12-08T10:00:00.000Z') });
      assert.equal(savedA.account.lastQuota, undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('samples activeQuotaFloorAt after interactive confirmation wait completes', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      let nowMs = Date.parse('2026-12-08T10:00:00.000Z');
      let passiveSnap = {
        capturedAt: '2026-12-08T09:00:00.000Z',
        source: 'agy-hud' as const,
        buckets: [{ id: 'gemini-5h', remainingFraction: 0.3, resetTimeIso: null, resetTimeSec: null }],
      };

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([{ pid: 1234, kind: 'agy-cli', command: 'agy' }]),
        readPassiveQuota: (minUpdatedAtMs) => {
          const ts = Date.parse(passiveSnap.capturedAt);
          if (minUpdatedAtMs !== null && ts <= minUpdatedAtMs) return null;
          return passiveSnap;
        },
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date(nowMs) });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      nowMs = Date.parse('2026-12-08T10:01:00.000Z');
      await svc.saveCurrentAccount({ alias: 'bob', now: () => new Date(nowMs) });

      nowMs = Date.parse('2026-12-08T10:01:30.000Z');
      await svc.switchAccount('alice', {
        now: () => new Date(nowMs),
        confirmProceed: () => {
          passiveSnap = { ...passiveSnap, capturedAt: '2026-12-08T10:02:00.000Z' };
          nowMs = Date.parse('2026-12-08T10:03:30.000Z');
          return Promise.resolve(true);
        },
      });
      const listed = await svc.listAccounts();
      assert.equal(listed.accounts.find((a) => a.alias === 'alice')?.lastQuota, undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('persists official quota when active account stays stable and discards ABA switches', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      let triggerAba = false;

      let svcRef: ReturnType<typeof createAccountSwitcherService> | null = null;
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        fetchOfficialUsage: async () => {
          if (triggerAba && svcRef !== null) {
            triggerAba = false;
            await svcRef.switchAccount('bob', { now: () => new Date('2026-12-08T11:01:00.000Z') });
            await svcRef.switchAccount('alice', { now: () => new Date('2026-12-08T11:02:00.000Z') });
          }
          return {
            capturedAt: '2026-12-08T11:03:00.000Z',
            source: 'agy-usage',
            buckets: [{ id: 'gemini-5h', remainingFraction: 0.9, resetTimeIso: null, resetTimeSec: null }],
          };
        },
      });
      svcRef = svc;

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date('2026-12-08T11:00:00.000Z') });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob', now: () => new Date('2026-12-08T11:00:10.000Z') });
      await svc.switchAccount('alice', { now: () => new Date('2026-12-08T11:00:20.000Z') });

      const ok = await svc.refreshActiveQuota();
      assert.equal(ok.persisted, true);
      assert.equal(ok.account?.alias, 'alice');

      triggerAba = true;
      await assert.rejects(() => svc.refreshActiveQuota(), /changed while refreshing quota/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('detects same-millisecond ABA switches via activeSessionEpoch after verifying stable baseline', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');
      const frozenDate = new Date('2026-12-08T11:00:00.000Z');
      let triggerSameMsAba = false;

      let svcRef: ReturnType<typeof createAccountSwitcherService> | null = null;
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        fetchOfficialUsage: async () => {
          if (triggerSameMsAba && svcRef !== null) {
            triggerSameMsAba = false;
            await svcRef.switchAccount('bob', { now: () => frozenDate });
            await svcRef.switchAccount('alice', { now: () => frozenDate });
          }
          return {
            capturedAt: '2026-12-08T11:05:00.000Z',
            source: 'agy-usage',
            buckets: [{ id: 'gemini-5h', remainingFraction: 0.77, resetTimeIso: null, resetTimeSec: null }],
          };
        },
      });
      svcRef = svc;

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => frozenDate });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob', now: () => frozenDate });
      await svc.switchAccount('alice', { now: () => frozenDate });

      // Positive baseline control: stable session persists cleanly.
      const baseline = await svc.refreshActiveQuota();
      assert.equal(baseline.persisted, true);

      // Same-millisecond ABA switch must still be caught via monotonic activeSessionEpoch.
      triggerSameMsAba = true;
      await assert.rejects(() => svc.refreshActiveQuota(), /changed while refreshing quota/i);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('aborts without writing accounts.json when AbortSignal triggers during in-lock active read', async () => {
    const home = makeTempHome();
    try {
      const baseKeyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      let abortController: AbortController | null = null;
      let activeReadsRemainingBeforeAbort = 0;
      const keyring = {
        ...baseKeyring,
        async get(service: string, account: string) {
          const val = await baseKeyring.get(service, account);
          if (service === ANTIGRAVITY_KEYRING_SERVICE && abortController !== null) {
            activeReadsRemainingBeforeAbort -= 1;
            if (activeReadsRemainingBeforeAbort === 0) {
              abortController.abort();
              abortController = null;
            }
          }
          return val;
        },
      };

      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        fetchOfficialUsage: () =>
          Promise.resolve({
            capturedAt: '2026-12-08T11:05:00.000Z',
            source: 'agy-usage',
            buckets: [{ id: 'gemini-5h', remainingFraction: 0.61, resetTimeIso: null, resetTimeSec: null }],
          }),
      });
      await baseKeyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date('2026-12-08T11:00:00.000Z') });

      // Positive baseline: non-aborted refresh persists.
      const ok = await svc.refreshActiveQuota({ now: () => new Date('2026-12-08T11:04:00.000Z') });
      assert.equal(ok.persisted, true);

      // Abort during in-lock readActiveSecret() (2nd active read) must not persist the newer snapshot.
      const controller = new AbortController();
      abortController = controller;
      activeReadsRemainingBeforeAbort = 2;
      await assert.rejects(
        () => svc.refreshActiveQuota({ signal: controller.signal, now: () => new Date('2026-12-08T11:06:00.000Z') }),
        /cancelled/i,
      );
      const listed = await svc.listAccounts();
      assert.equal(listed.accounts.find((a) => a.alias === 'alice')?.lastQuota?.capturedAt, '2026-12-08T11:04:00.000Z');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  void it('does not return a rejected passive quota snapshot when concurrent switch invalidates persistence', async () => {
    const home = makeTempHome();
    try {
      const keyring = createMemoryKeyring();
      const blobA = makeBlob('alice@example.com', 'at-a', 'rt-a');
      const blobB = makeBlob('bob@example.com', 'at-b', 'rt-b');

      let passiveMode: 'off' | 'valid' | 'raced' = 'off';
      const svc = createAccountSwitcherService({
        keyring,
        switchHome: home,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => {
          if (passiveMode === 'off') return null;
          if (passiveMode === 'valid') {
            return {
              capturedAt: '2026-12-08T11:30:00.000Z',
              source: 'agy-hud',
              buckets: [{ id: 'gemini-5h', remainingFraction: 0.5, resetTimeIso: null, resetTimeSec: null }],
            };
          }
          void keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
          return {
            capturedAt: '2026-12-08T12:00:00.000Z',
            source: 'agy-hud',
            buckets: [{ id: 'gemini-5h', remainingFraction: 0.11, resetTimeIso: null, resetTimeSec: null }],
          };
        },
      });

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobA);
      await svc.saveCurrentAccount({ alias: 'alice', now: () => new Date('2026-12-08T11:00:00Z') });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blobB);
      await svc.saveCurrentAccount({ alias: 'bob', now: () => new Date('2026-12-08T11:01:00Z') });
      await svc.switchAccount('alice', { now: () => new Date('2026-12-08T11:02:00Z') });

      // Positive baseline: non-raced passive quota persists and is returned.
      passiveMode = 'valid';
      const baseline = await svc.listAccounts();
      assert.equal(baseline.accounts.find((a) => a.alias === 'alice')?.lastQuota?.buckets[0]?.remainingFraction, 0.5);

      // Raced passive quota (active switched to bob mid-read) must NOT return the rejected 0.11 snapshot.
      passiveMode = 'raced';
      const listed = await svc.listAccounts();
      assert.equal(listed.accounts.find((a) => a.alias === 'alice')?.lastQuota?.buckets[0]?.remainingFraction, 0.5);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
