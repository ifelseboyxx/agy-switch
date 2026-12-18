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
import { decodeCredentialOffline } from '../../core/token-codec.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { readAccountIndexSync } from '../../store/account-store.ts';
import { buildHelperBinaryCheck, runDoctor } from '../doctor.ts';
import { assertVaultIdentityMatches } from '../guards.ts';
import { createAccountSwitcherService } from '../switcher.ts';

function makeBlob(email: string): string {
  const json = JSON.stringify({
    token: { access_token: 'at', refresh_token: `rt-${email}` },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

void describe('doctor', () => {
  void it('reports healthy state when keyring, index, and vault slots match', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });

      assert.equal(report.ok, true);
      assert.equal(report.checks.find((c) => c.id === 'vault-integrity')?.severity, 'ok');
      assert.equal(report.checks.find((c) => c.id === 'legacy-cli-token-file')?.severity, 'ok');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('flags missing vault blobs after verifying healthy baseline', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-missing-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));
      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const baseline = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(baseline.ok, true);

      await keyring.delete(VAULT_KEYRING_SERVICE, 'email:alice@example.com');
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(report.ok, false);
      const issue = report.checks.find((c) => c.id === 'vault-integrity');
      assert.equal(issue?.severity, 'fail');
      assert.match(issue?.detail ?? '', /alice.*missing.*agy-switch save/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('warns when legacy plaintext CLI token file exists', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-legacy-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const legacyDir = path.join(tmpRoot, '.gemini', 'antigravity-cli');
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(path.join(legacyDir, 'antigravity-oauth-token'), 'stale-token', 'utf8');

      const keyring = createMemoryKeyring();
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(report.checks.find((c) => c.id === 'legacy-cli-token-file')?.severity, 'warn');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('fails vault-integrity on tampered-fingerprint vault blobs after verifying healthy baseline', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-fp-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const baseline = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(baseline.ok, true);

      const tamperedSameEmail = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(
        JSON.stringify({
          token: { access_token: 'tampered-at', refresh_token: 'tampered-rt' },
          auth_method: 'consumer',
          id_token_email: 'alice@example.com',
        }),
        'utf8',
      ).toString('base64')}`;
      await keyring.set(VAULT_KEYRING_SERVICE, 'email:alice@example.com', tamperedSameEmail);

      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(report.ok, false);
      assert.equal(report.checks.find((c) => c.id === 'vault-integrity')?.severity, 'fail');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('fails vault-integrity when email-keyed vault blob lacks email after verifying healthy baseline', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-noemail-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const baseline = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(baseline.ok, true);

      const noEmailBlob = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(
        JSON.stringify({ token: { access_token: 'at', refresh_token: 'rt-alice@example.com' } }),
        'utf8',
      ).toString('base64')}`;
      await keyring.set(VAULT_KEYRING_SERVICE, 'email:alice@example.com', noEmailBlob);
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(report.ok, false);
      assert.equal(report.checks.find((c) => c.id === 'vault-integrity')?.severity, 'fail');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('warns in running-processes check when process probing fails', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-probe-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.reject(new Error('ps exited with code 1')),
      });
      assert.equal(report.checks.find((c) => c.id === 'running-processes')?.severity, 'warn');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('rejects email-keyed index records with missing or mismatched email after valid baseline', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-email-id-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const validIndex = readAccountIndexSync(switchHome);
      assert.equal(validIndex.accounts[0]?.id, 'email:alice@example.com');
      assert.equal(validIndex.accounts[0]?.email, 'alice@example.com');
      const baselineReport = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(baselineReport.ok, true);

      const indexPath = path.join(switchHome, 'accounts.json');
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as {
        version: number;
        accounts: Array<Record<string, unknown>>;
      };
      parsed.accounts[0] = { ...parsed.accounts[0], email: null };
      fs.writeFileSync(indexPath, JSON.stringify(parsed, null, 2), 'utf8');

      assert.throws(() => readAccountIndexSync(switchHome), /email/i);
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      assert.equal(report.ok, false);
      assert.equal(report.checks.find((c) => c.id === 'account-index')?.severity, 'fail');

      // Direct guard check: matching email credential passes, then no-email credential fails even when record.email is null.
      const firstAccount = validIndex.accounts[0];
      assert.ok(firstAccount !== undefined);
      const syntheticRecord = { ...firstAccount, email: null };
      assertVaultIdentityMatches(syntheticRecord, decodeCredentialOffline(makeBlob('alice@example.com')));
      const noEmailBlob = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(
        JSON.stringify({ token: { access_token: 'at', refresh_token: 'rt-alice@example.com' } }),
        'utf8',
      ).toString('base64')}`;
      assert.throws(
        () => assertVaultIdentityMatches(syntheticRecord, decodeCredentialOffline(noEmailBlob)),
        /Vault integrity mismatch/,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('rejects malformed fingerprints, non-ISO timestamps, or secret markers in accounts.json', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-schema-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      const svc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await svc.saveCurrentAccount({ alias: 'alice' });

      const indexPath = path.join(switchHome, 'accounts.json');
      const validRaw = fs.readFileSync(indexPath, 'utf8');
      assert.equal(readAccountIndexSync(switchHome).accounts.length, 1);

      const badFp = JSON.parse(validRaw) as { version: number; accounts: Array<Record<string, unknown>> };
      badFp.accounts[0] = { ...badFp.accounts[0], tokenFingerprint: 'short-invalid-fp' };
      fs.writeFileSync(indexPath, JSON.stringify(badFp, null, 2), 'utf8');
      assert.throws(() => readAccountIndexSync(switchHome), /fingerprint/i);

      const badDate = JSON.parse(validRaw) as { version: number; accounts: Array<Record<string, unknown>> };
      badDate.accounts[0] = { ...badDate.accounts[0], savedAt: 'foo 1' };
      fs.writeFileSync(indexPath, JSON.stringify(badDate, null, 2), 'utf8');
      assert.throws(() => readAccountIndexSync(switchHome), /timestamp/i);

      const badFloor = JSON.parse(validRaw) as {
        version: number;
        activeQuotaFloorAt?: unknown;
        accounts: Array<Record<string, unknown>>;
      };
      badFloor.activeQuotaFloorAt = 'foo 1';
      fs.writeFileSync(indexPath, JSON.stringify(badFloor, null, 2), 'utf8');
      assert.throws(() => readAccountIndexSync(switchHome), /timestamp/i);

      const badId = JSON.parse(validRaw) as { version: number; accounts: Array<Record<string, unknown>> };
      badId.accounts[0] = { ...badId.accounts[0], id: 'custom:arbitrary-id' };
      fs.writeFileSync(indexPath, JSON.stringify(badId, null, 2), 'utf8');
      assert.throws(() => readAccountIndexSync(switchHome), /account id/i);

      const secretRaw = validRaw.replace('"consumer"', '"go-keyring-base64:LEAKED"');
      fs.writeFileSync(indexPath, secretRaw, 'utf8');
      assert.throws(() => readAccountIndexSync(switchHome), /credential material|secret/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('lists resolved helper paths and warns about relative PATH entries', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doctor-path-'));
    try {
      const agyName = process.platform === 'win32' ? 'agy.exe' : 'agy';
      fs.writeFileSync(path.join(dir, agyName), '#!/bin/sh\n', { mode: 0o755 });
      const clean = buildHelperBinaryCheck({ PATH: dir, HOME: dir }, process.platform);
      assert.equal(clean.severity, 'ok');
      assert.equal(clean.detail?.includes(`agy=${path.join(dir, agyName)}`), true);

      const sep = process.platform === 'win32' ? ';' : ':';
      const tainted = buildHelperBinaryCheck({ PATH: ['.', '', dir].join(sep), HOME: dir }, process.platform);
      assert.equal(tainted.severity, 'warn');
      // Windows drops empty entries (a trailing ";" is routine there), so only "." is reported.
      const ignored = process.platform === 'win32' ? '"."' : '".", ""';
      assert.equal(tainted.detail?.includes(`Ignored PATH entries: ${ignored}.`), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('distinguishes matching vs stale plaintext CLI token files without leaking raw tokens', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-cli-token-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const legacyDir = path.join(tmpRoot, '.gemini', 'antigravity-cli');
      const tokenPath = path.join(legacyDir, 'antigravity-oauth-token');
      fs.mkdirSync(legacyDir, { recursive: true });

      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alice@example.com'));

      fs.writeFileSync(
        tokenPath,
        JSON.stringify({
          token: { access_token: 'secret-at-match', refresh_token: 'rt-alice@example.com' },
          id_token_email: 'alice@example.com',
        }),
        'utf8',
      );
      const matchedReport = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      const matchedCheck = matchedReport.checks.find((c) => c.id === 'legacy-cli-token-file');
      assert.equal(matchedCheck?.severity, 'warn');
      assert.match(matchedCheck?.summary ?? '', /matches active keyring account/i);
      assert.match(matchedCheck?.detail ?? '', /agy server/i);
      assert.equal(JSON.stringify(matchedCheck).includes('secret-at-match'), false);
      assert.equal(JSON.stringify(matchedCheck).includes('rt-alice@example.com'), false);

      fs.writeFileSync(
        tokenPath,
        JSON.stringify({
          token: { access_token: 'secret-at-other', refresh_token: 'rt-bob@example.com' },
          id_token_email: 'bob@example.com',
        }),
        'utf8',
      );
      const staleReport = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      const staleCheck = staleReport.checks.find((c) => c.id === 'legacy-cli-token-file');
      assert.equal(staleCheck?.severity, 'warn');
      assert.match(staleCheck?.summary ?? '', /different account than OS keyring/i);
      assert.match(staleCheck?.detail ?? '', /agy server/i);
      assert.equal(JSON.stringify(staleCheck).includes('secret-at-other'), false);

      await keyring.delete(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
      const signedOutReport = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () => Promise.resolve([]),
      });
      const signedOutCheck = signedOutReport.checks.find((c) => c.id === 'legacy-cli-token-file');
      assert.equal(signedOutCheck?.severity, 'warn');
      assert.match(signedOutCheck?.summary ?? '', /no active session/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('reports running agy-server with activeTurns and stop/restart guidance', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-doc-srv-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const report = await runDoctor({
        keyring,
        switchHome,
        env: { HOME: tmpRoot, USERPROFILE: tmpRoot },
        detectProcesses: () =>
          Promise.resolve([{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 2 }]),
      });
      const procCheck = report.checks.find((c) => c.id === 'running-processes');
      assert.equal(procCheck?.severity, 'warn');
      assert.match(procCheck?.summary ?? '', /background agy server/i);
      assert.match(procCheck?.detail ?? '', /agy-server \(pid 4321, 2 active turns\)/);
      assert.match(procCheck?.detail ?? '', /agy server stop.*agy server restart/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
