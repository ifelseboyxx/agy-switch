import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCli } from '../src/cli/main.ts';
import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  APP_NAME,
  APP_VERSION,
  GO_KEYRING_BASE64_PREFIX,
} from '../src/core/constants.ts';
import { createMacosKeyring } from '../src/keyring/macos.ts';
import { createMemoryKeyring } from '../src/keyring/memory.ts';
import { createAccountSwitcherService } from '../src/service/switcher.ts';
import type { DoctorReport } from '../src/types.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT_CLI_PATH = path.join(ROOT_DIR, 'dist', 'cli.mjs');

function makeBlob(email: string, accessToken: string, refreshToken: string): string {
  const json = JSON.stringify({
    token: { access_token: accessToken, refresh_token: refreshToken, expiry: '2026-12-08T18:00:00Z' },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function captureStream(): { stream: PassThrough; read: () => string } {
  const stream = new PassThrough();
  const chunks: string[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
  return { stream, read: () => chunks.join('') };
}

void describe('CLI integration (in-process + built artifact)', () => {
  void it('confirms and removes the same account when one alias matches another email', async () => {
    const switchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-remove-'));
    try {
      const keyring = createMemoryKeyring();
      const service = createAccountSwitcherService({ keyring, switchHome, readPassiveQuota: () => null });
      for (const [name, alias] of [
        ['alice', 'work'],
        ['bob', 'alice@example.com'],
      ] as const) {
        await keyring.set(
          ANTIGRAVITY_KEYRING_SERVICE,
          ANTIGRAVITY_KEYRING_ACCOUNT,
          makeBlob(`${name}@example.com`, name, name),
        );
        await service.saveCurrentAccount({ alias });
      }
      const stdin = new PassThrough();
      const out = captureStream();
      out.stream.once('data', () => stdin.end('y\n'));
      const code = await runCli(['remove', 'alice@example.com', '--no-color'], {
        stdin,
        stdout: out.stream,
        isTTY: true,
        keyring,
        service,
      });
      assert.equal(code, 0);
      assert.match(out.read(), /Remove "alice@example.com <bob@example.com>"/);
      assert.deepEqual(
        (await service.listAccounts()).accounts.map((a) => a.alias),
        ['work'],
      );
    } finally {
      fs.rmSync(switchHome, { recursive: true, force: true });
    }
  });

  void it('runs built dist/cli.mjs --version and --help cleanly', () => {
    const versionOut = execFileSync(process.execPath, [BUILT_CLI_PATH, '--version'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(versionOut.trim(), `${APP_NAME} ${APP_VERSION}`);

    const helpOut = execFileSync(process.execPath, [BUILT_CLI_PATH, '--help'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(helpOut.includes('Zero-network OS-keyring account switcher'), true);
  });

  void it('executes save, list, use, rename, remove, and doctor end-to-end without leaking secrets', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-e2e-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const secretA = makeBlob('alpha@example.com', 'secret-at-alpha', 'secret-rt-alpha');
      const secretB = makeBlob('beta@example.com', 'secret-at-beta', 'secret-rt-beta');
      const nowMs = Date.now();
      const reset5hMs = nowMs + 5 * 60 * 60 * 1000;
      const resetWeeklyMs = nowMs + 7 * 24 * 60 * 60 * 1000;
      const service = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        isOfficialCliAvailable: () => true,
        fetchOfficialUsage: () =>
          Promise.resolve({
            capturedAt: new Date(nowMs).toISOString(),
            source: 'agy-usage',
            buckets: [
              {
                id: 'gemini-5h',
                remainingFraction: 0.75,
                resetTimeIso: new Date(reset5hMs).toISOString(),
                resetTimeSec: Math.floor(reset5hMs / 1000),
              },
              {
                id: 'gemini-weekly',
                remainingFraction: 0.91,
                resetTimeIso: new Date(resetWeeklyMs).toISOString(),
                resetTimeSec: Math.floor(resetWeeklyMs / 1000),
              },
            ],
          }),
      });
      const env: NodeJS.ProcessEnv = { AGY_SWITCH_HOME: switchHome, HOME: tmpRoot, USERPROFILE: tmpRoot };

      const invoke = async (argv: readonly string[]): Promise<{ code: number; out: string; err: string }> => {
        const out = captureStream();
        const err = captureStream();
        const code = await runCli(argv, {
          stdout: out.stream,
          stderr: err.stream,
          isTTY: false,
          env,
          keyring,
          service,
        });
        return { code, out: out.read(), err: err.read() };
      };

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretA);
      const saveA = await invoke(['save', 'alpha', '--json']);
      assert.equal(saveA.code, 0);
      assert.equal(saveA.out.includes('secret-at-alpha'), false);
      assert.equal(saveA.out.includes('secret-rt-alpha'), false);

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretB);
      const saveB = await invoke(['save', 'beta']);
      assert.equal(saveB.code, 0);

      const useA = await invoke(['use', 'alpha', '--json']);
      assert.equal(useA.code, 0);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), secretA);

      const currentRes = await invoke(['current', '--json']);
      assert.equal(currentRes.code, 0);
      const currentJson = JSON.parse(currentRes.out) as { matchedAccount?: { alias: string } };
      assert.equal(currentJson.matchedAccount?.alias, 'alpha');

      const renameRes = await invoke(['rename', 'alpha', 'work']);
      assert.equal(renameRes.code, 0);

      const listRes = await invoke(['list', '--json']);
      assert.equal(listRes.code, 0);
      assert.equal(listRes.out.includes('work'), true);
      assert.equal(listRes.out.includes('secret-rt-alpha'), false);

      const quotaRes = await invoke(['quota', '--json']);
      assert.equal(quotaRes.code, 0);
      const quotaJson = JSON.parse(quotaRes.out) as { persisted: boolean; quota: { source: string } };
      assert.equal(quotaJson.persisted, true);
      assert.equal(quotaJson.quota.source, 'agy-usage');

      const listHuman = await invoke(['list']);
      assert.equal(listHuman.code, 0);
      assert.equal(listHuman.out.includes('QUOTA'), true);
      assert.equal(listHuman.out.includes('75%'), true);

      const docRes = await invoke(['doctor', '--json']);
      assert.equal(docRes.code, 0);
      const report = JSON.parse(docRes.out) as DoctorReport;
      assert.equal(report.ok, true);

      const rmRes = await invoke(['remove', 'beta']);
      assert.equal(rmRes.code, 0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('preserves committed switch output when use --quota refresh fails and redacts process args in JSON', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-e2e-f08-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const secretA = makeBlob('alpha@example.com', 'at-a', 'rt-a');
      const secretB = makeBlob('beta@example.com', 'at-b', 'rt-b');
      const service = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () =>
          Promise.resolve([{ pid: 777, kind: 'agy-cli', command: '/usr/bin/agy --secret-arg=supersecret' }]),
        readPassiveQuota: () => null,
        isOfficialCliAvailable: () => true,
        fetchOfficialUsage: () => Promise.reject(new Error('quota CLI failed: ya29.leaked_token_123')),
      });
      const env: NodeJS.ProcessEnv = { AGY_SWITCH_HOME: switchHome, HOME: tmpRoot, USERPROFILE: tmpRoot };

      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretA);
      await service.saveCurrentAccount({ alias: 'alpha' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretB);
      await service.saveCurrentAccount({ alias: 'beta' });

      const out = captureStream();
      const err = captureStream();
      const code = await runCli(['use', 'alpha', '--force', '--quota', '--json'], {
        stdout: out.stream,
        stderr: err.stream,
        isTTY: false,
        env,
        keyring,
        service,
      });

      assert.equal(code, 0);
      assert.equal(await keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), secretA);
      const parsed = JSON.parse(out.read()) as {
        changed: boolean;
        quotaError?: string;
        runningProcesses: Array<{ pid: number; kind: string; command?: string }>;
      };
      assert.equal(parsed.changed, true);
      assert.ok(typeof parsed.quotaError === 'string' && parsed.quotaError.length > 0);
      assert.equal(parsed.quotaError.includes('ya29.leaked_token_123'), false);
      assert.equal(parsed.runningProcesses[0]?.command, undefined);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('catches non-TTY add errors inside runCli and requires --force for remove --json on TTY', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-e2e-f09-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const secretA = makeBlob('alpha@example.com', 'at-a', 'rt-a');
      const service = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretA);
      await service.saveCurrentAccount({ alias: 'alpha' });
      await keyring.set(
        ANTIGRAVITY_KEYRING_SERVICE,
        ANTIGRAVITY_KEYRING_ACCOUNT,
        makeBlob('beta@example.com', 'at-b', 'rt-b'),
      );
      await service.saveCurrentAccount({ alias: 'beta' });

      const env: NodeJS.ProcessEnv = { AGY_SWITCH_HOME: switchHome, HOME: tmpRoot, USERPROFILE: tmpRoot };

      // F09: add on non-TTY must resolve exit code 1 with formatted stderr (never reject!).
      const outAdd = captureStream();
      const errAdd = captureStream();
      const addCode = await runCli(['add'], {
        stdout: outAdd.stream,
        stderr: errAdd.stream,
        isTTY: false,
        env,
        keyring,
        service,
      });
      assert.equal(addCode, 1);
      assert.match(errAdd.read(), /interactive terminal/i);

      // Positive baseline control on TTY: remove --json --force succeeds.
      const outRmForce = captureStream();
      const errRmForce = captureStream();
      const rmForceCode = await runCli(['remove', 'beta', '--json', '--force'], {
        stdout: outRmForce.stream,
        stderr: errRmForce.stream,
        isTTY: true,
        env,
        keyring,
        service,
      });
      assert.equal(rmForceCode, 0);
      assert.equal((await service.listAccounts()).accounts.length, 1);

      // F16: remove --json on TTY without --force must fail and keep remaining account.
      const outRm = captureStream();
      const errRm = captureStream();
      const rmCode = await runCli(['remove', 'alpha', '--json'], {
        stdout: outRm.stream,
        stderr: errRm.stream,
        isTTY: true,
        env,
        keyring,
        service,
      });
      assert.equal(rmCode, 1);
      assert.match(errRm.read(), /--force/i);
      assert.equal((await service.listAccounts()).accounts.length, 1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('prevents use --quota and current --quota from misattributing quota under concurrent account switch', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-e2e-r209-'));
    try {
      const switchHome = path.join(tmpRoot, 'switch-home');
      const keyring = createMemoryKeyring();
      const secretA = makeBlob('alpha@example.com', 'at-a', 'rt-a');
      const secretB = makeBlob('beta@example.com', 'at-b', 'rt-b');
      const baseSvc = createAccountSwitcherService({
        keyring,
        switchHome,
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        isOfficialCliAvailable: () => true,
        fetchOfficialUsage: () =>
          Promise.resolve({
            capturedAt: '2026-12-08T12:00:00.000Z',
            source: 'agy-usage',
            buckets: [{ id: 'gemini-5h', remainingFraction: 0.42, resetTimeIso: null, resetTimeSec: null }],
          }),
      });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretA);
      await baseSvc.saveCurrentAccount({ alias: 'alpha' });
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, secretB);
      await baseSvc.saveCurrentAccount({ alias: 'beta' });
      const env: NodeJS.ProcessEnv = { AGY_SWITCH_HOME: switchHome, HOME: tmpRoot, USERPROFILE: tmpRoot };

      // Positive baseline control for use --quota: stable active account attaches quota cleanly.
      const outUseOk = captureStream();
      const errUseOk = captureStream();
      const useOkCode = await runCli(['use', 'alpha', '--quota', '--json'], {
        stdout: outUseOk.stream,
        stderr: errUseOk.stream,
        isTTY: false,
        env,
        keyring,
        service: baseSvc,
      });
      assert.equal(useOkCode, 0);
      const useOkJson = JSON.parse(outUseOk.read()) as { target: { alias: string }; quota?: unknown };
      assert.equal(useOkJson.target.alias, 'alpha');
      assert.ok(useOkJson.quota !== undefined);

      // 1) use beta --quota when active account switches back to alpha before refreshActiveQuota starts.
      let raceUse = true;
      const useRacedSvc = {
        ...baseSvc,
        async refreshActiveQuota(opts?: Parameters<typeof baseSvc.refreshActiveQuota>[0]) {
          if (raceUse) {
            raceUse = false;
            await baseSvc.switchAccount('alpha');
          }
          return baseSvc.refreshActiveQuota(opts);
        },
      };
      const outUse = captureStream();
      const errUse = captureStream();
      const useCode = await runCli(['use', 'beta', '--quota', '--json'], {
        stdout: outUse.stream,
        stderr: errUse.stream,
        isTTY: false,
        env,
        keyring,
        service: useRacedSvc,
      });
      assert.equal(useCode, 0);
      const useJson = JSON.parse(outUse.read()) as {
        target: { alias: string };
        quota?: unknown;
        quotaError?: string;
      };
      assert.equal(useJson.target.alias, 'beta');
      assert.equal(useJson.quota, undefined);
      assert.match(useJson.quotaError ?? '', /changed|mismatched/i);

      // 2) current --quota positive control when active stays stable, then race between refresh and getCurrentStatus.
      await baseSvc.switchAccount('alpha');
      const outCurOk = captureStream();
      const errCurOk = captureStream();
      const curOkCode = await runCli(['current', '--quota', '--json'], {
        stdout: outCurOk.stream,
        stderr: errCurOk.stream,
        isTTY: false,
        env,
        keyring,
        service: baseSvc,
      });
      assert.equal(curOkCode, 0);
      const curOkJson = JSON.parse(outCurOk.read()) as { matchedAccount?: { alias: string }; quota?: unknown };
      assert.equal(curOkJson.matchedAccount?.alias, 'alpha');
      assert.ok(curOkJson.quota !== undefined);

      // Race between refresh and getCurrentStatus across two email-less unsaved sessions must also be caught.
      const opaque1 = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(JSON.stringify({ token: { refresh_token: 'rt-o1' } }), 'utf8').toString('base64')}`;
      const opaque2 = `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(JSON.stringify({ token: { refresh_token: 'rt-o2' } }), 'utf8').toString('base64')}`;
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, opaque1);
      let raceOpaque = true;
      const opaqueRacedSvc = {
        ...baseSvc,
        async getCurrentStatus() {
          if (raceOpaque) {
            raceOpaque = false;
            await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, opaque2);
          }
          return baseSvc.getCurrentStatus();
        },
      };
      const outCurRace = captureStream();
      const errCurRace = captureStream();
      const curRaceCode = await runCli(['current', '--quota', '--json'], {
        stdout: outCurRace.stream,
        stderr: errCurRace.stream,
        isTTY: false,
        env,
        keyring,
        service: opaqueRacedSvc,
      });
      assert.equal(curRaceCode, 1);
      assert.equal(outCurRace.read().trim(), '');
      assert.match(errCurRace.read(), /changed while refreshing quota/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it(
    'switches real macOS disposable Keychain via built dist/cli.mjs without touching login keychain',
    {
      skip: process.platform !== 'darwin',
    },
    async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-kc-e2e-'));
      const keychainPath = path.join(tmpRoot, 'disposable.keychain-db');
      const switchHome = path.join(tmpRoot, 'switch-home');

      try {
        execFileSync('/usr/bin/security', ['create-keychain', '-p', 'ephemeral-test-pass', keychainPath], {
          timeout: 5000,
        });
        execFileSync('/usr/bin/security', ['unlock-keychain', '-p', 'ephemeral-test-pass', keychainPath], {
          timeout: 5000,
        });

        const kc = createMacosKeyring({ keychainPath });
        const blob1 = makeBlob('one@example.com', 'at-one', 'rt-one');
        const blob2 = makeBlob('two@example.com', 'at-two', 'rt-two');
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          AGY_SWITCH_HOME: switchHome,
          AGY_SWITCH_MACOS_KEYCHAIN: keychainPath,
          HOME: tmpRoot,
        };

        await kc.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blob1);
        execFileSync(process.execPath, [BUILT_CLI_PATH, 'save', 'one'], { env, encoding: 'utf8', timeout: 8000 });

        await kc.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, blob2);
        execFileSync(process.execPath, [BUILT_CLI_PATH, 'save', 'two'], { env, encoding: 'utf8', timeout: 8000 });

        execFileSync(process.execPath, [BUILT_CLI_PATH, 'use', 'one', '--force'], {
          env,
          encoding: 'utf8',
          timeout: 8000,
        });
        assert.equal(await kc.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT), blob1);

        const doctorOut = execFileSync(process.execPath, [BUILT_CLI_PATH, 'doctor', '--json'], {
          env,
          encoding: 'utf8',
          timeout: 8000,
        });
        const report = JSON.parse(doctorOut) as DoctorReport;
        assert.equal(report.ok, true);
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  );
});
