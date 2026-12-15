import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { AccountQuotaSnapshot } from '../../types.ts';
import { fetchActiveQuotaViaOfficialCli, findOfficialAgyBinary, parseOfficialAgyUsageJson } from '../agy-usage.ts';
import { readLatestAgyHudQuota } from '../hud-reader.ts';
import {
  formatQuotaResetDuration,
  formatRemainingQuotaPct,
  parseResetTimeSec,
  resolveQuotaBuckets,
  sanitizeQuotaSnapshot,
} from '../normalize.ts';

function makeTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-quota-test-'));
}

void describe('quota normalization & offline window reset math', () => {
  void it('computes active remaining pct and automatically resets expired windows offline', () => {
    const snapshot: AccountQuotaSnapshot = {
      capturedAt: '2026-12-08T06:00:00Z',
      source: 'agy-hud',
      buckets: [
        {
          id: 'gemini-5h',
          remainingFraction: 0.42,
          resetTimeIso: '2026-12-08T10:00:00Z',
          resetTimeSec: Date.parse('2026-12-08T10:00:00Z') / 1000,
        },
        {
          id: 'gemini-weekly',
          remainingFraction: 0.88,
          resetTimeIso: '2026-12-15T05:00:00Z',
          resetTimeSec: Date.parse('2026-12-15T05:00:00Z') / 1000,
        },
      ],
    };

    // Before 5h reset (08:30Z -> 1h30m left).
    const before = resolveQuotaBuckets(snapshot, Date.parse('2026-12-08T08:30:00Z'));
    assert.equal(before.length, 2);
    assert.equal(before[0]?.id, 'gemini-5h');
    assert.equal(before[0]?.pctText, '42%');
    assert.equal(before[0]?.windowExpired, false);
    assert.equal(formatQuotaResetDuration(before[0]?.resetRemainingSec ?? null), '1h30m');

    // After 5h reset (10:05Z -> 5h window expired and resets offline to 100%, weekly stays 88%).
    const after = resolveQuotaBuckets(snapshot, Date.parse('2026-12-08T10:05:00Z'));
    assert.equal(after[0]?.id, 'gemini-5h');
    assert.equal(after[0]?.windowExpired, true);
    assert.equal(after[0]?.remainingPct, 100);
    assert.equal(after[0]?.pctText, '100%');
    assert.equal(after[0]?.resetRemainingSec, null);
    assert.equal(after[1]?.id, 'gemini-weekly');
    assert.equal(after[1]?.windowExpired, false);
    assert.equal(after[1]?.pctText, '88%');
  });

  void it('formats boundary percentages accurately', () => {
    assert.equal(formatRemainingQuotaPct(100).text, '100%');
    assert.equal(formatRemainingQuotaPct(99.4).text, '99%');
    assert.equal(formatRemainingQuotaPct(0.4).text, '<1%');
    assert.equal(formatRemainingQuotaPct(0).text, '0%');
  });

  void it('sanitizes untrusted snapshot objects and drops unsafe prototype keys', () => {
    const validControl = sanitizeQuotaSnapshot({
      capturedAt: '2026-12-08T06:00:00Z',
      source: 'agy-usage',
      buckets: [{ id: 'gemini-5h', remainingFraction: 0.5, resetTimeIso: '2026-12-08T12:00:00Z', resetTimeSec: null }],
    });
    assert.ok(validControl !== null);
    assert.equal(validControl.buckets.length, 1);

    const cleaned = sanitizeQuotaSnapshot({
      capturedAt: '2026-12-08T06:00:00Z',
      source: 'agy-usage',
      buckets: [
        { id: '__proto__', remainingFraction: 0.5, resetTimeIso: null, resetTimeSec: null },
        { id: 'gemini-5h', remainingFraction: 1.5, resetTimeIso: '1970-01-01T00:00:00Z', resetTimeSec: 0 },
      ],
    });
    assert.ok(cleaned !== null);
    assert.equal(cleaned.buckets.length, 1);
    assert.equal(cleaned.buckets[0]?.id, 'gemini-5h');
    assert.equal(cleaned.buckets[0]?.remainingFraction, 1);
    assert.equal(cleaned.buckets[0]?.resetTimeIso, null);
    assert.equal(cleaned.buckets[0]?.resetTimeSec, null);
  });

  void it('bounds out-of-range resetTimeSec without throwing Date RangeError', () => {
    assert.equal(parseResetTimeSec(null, 1_796_731_200).resetTimeIso, '2026-12-08T12:00:00.000Z');
    const overflow = parseResetTimeSec(null, 1e15);
    assert.equal(overflow.resetTimeIso, null);
    assert.equal(overflow.resetTimeSec, null);
  });

  void it('strips C0, ANSI, and C1 control characters from unknown quota bucket ids and labels', () => {
    const rawSnapshot = {
      capturedAt: '2026-12-08T06:00:00Z',
      source: 'agy-usage' as const,
      buckets: [
        {
          id: 'custom-\u009b31m\u0085\u001b[32mbucket\u009f',
          remainingFraction: 0.5,
          resetTimeIso: null,
          resetTimeSec: null,
        },
      ],
    };

    const sanitized = sanitizeQuotaSnapshot(rawSnapshot);
    assert.ok(sanitized !== null);
    assert.equal(sanitized.buckets[0]?.id, 'custom-31mbucket');

    const resolvedRaw = resolveQuotaBuckets(rawSnapshot, Date.parse('2026-12-08T06:01:00Z'));
    assert.equal(resolvedRaw[0]?.label, 'custom-31mbucket');
    assert.equal(resolvedRaw[0]?.shortLabel, 'custom-31mbucket');
  });
});

void describe('passive agy-hud snapshot reader', () => {
  void it('reads the freshest agy-hud envelope and strictly enforces minUpdatedAtMs attribution floor', () => {
    const dir = makeTmpDir();
    try {
      const olderMs = Date.parse('2026-12-08T09:00:00Z');
      const newerMs = Date.parse('2026-12-08T09:30:00Z');
      const nowMs = Date.parse('2026-12-08T09:35:00Z');

      fs.writeFileSync(
        path.join(dir, 'agy_hud_snapshot_conv-old.json'),
        JSON.stringify({
          v: 2,
          updatedAtMs: olderMs,
          quota: {
            'gemini-5h': { remainingFraction: 0.25, resetTimeIso: '2026-12-08T12:00:00Z', resetTimeSec: 1796731200 },
          },
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'agy_hud_snapshot_conv-new.json'),
        JSON.stringify({
          v: 2,
          updatedAtMs: newerMs,
          quota: {
            'gemini-5h': { remainingFraction: 0.72, resetTimeIso: '2026-12-08T14:00:00Z', resetTimeSec: 1796738400 },
            'gemini-weekly': {
              remainingFraction: 0.91,
              resetTimeIso: '2026-12-15T05:00:00Z',
              resetTimeSec: 1797310800,
            },
          },
        }),
      );
      fs.writeFileSync(path.join(dir, 'agy_hud_snapshot_corrupt.json'), '{not-json');

      // Unfloored reads newest valid envelope.
      const unfloored = readLatestAgyHudQuota({ cacheDir: dir, nowMs });
      assert.ok(unfloored !== null);
      assert.equal(unfloored.source, 'agy-hud');
      assert.equal(unfloored.capturedAt, new Date(newerMs).toISOString());
      assert.equal(unfloored.buckets[0]?.id, 'gemini-5h');
      assert.equal(unfloored.buckets[0]?.remainingFraction, 0.72);

      // Floor at 09:31Z strictly rejects the 09:30Z envelope (prevents cross-account misattribution).
      const afterSwitchFloor = Date.parse('2026-12-08T09:31:00Z');
      assert.equal(readLatestAgyHudQuota({ cacheDir: dir, minUpdatedAtMs: afterSwitchFloor, nowMs }), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('returns null silently when agy-hud cache directory does not exist', () => {
    assert.equal(readLatestAgyHudQuota({ cacheDir: path.join(os.tmpdir(), 'nonexistent-agy-hud-dir-xyz') }), null);
  });
});

void describe('official agy usage --json parser & binary discovery', () => {
  void it('parses official agy usage --json payload and normalizes epoch reset times', () => {
    const sample = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', remaining_fraction: 0.9177, reset_time: '2026-12-15T05:42:49Z' },
                { id: 'gemini-5h', remaining_fraction: 0.6708, reset_time: '2026-12-08T10:42:49Z' },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                { id: '3p-5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
              ],
            },
          ],
        },
      },
    });

    const parsed = parseOfficialAgyUsageJson(sample, new Date('2026-12-08T07:00:00Z'));
    assert.equal(parsed.source, 'agy-usage');
    assert.equal(parsed.capturedAt, '2026-12-08T07:00:00.000Z');
    assert.deepEqual(
      parsed.buckets.map((b) => b.id),
      ['gemini-5h', 'gemini-weekly', '3p-5h', '3p-weekly'],
    );
    assert.equal(parsed.buckets[2]?.resetTimeIso, null);
    assert.equal(parsed.buckets[2]?.resetTimeSec, null);
  });

  void it('discovers executable agy binary from PATH and fetches via injected command runner', async () => {
    const dir = makeTmpDir();
    try {
      const binName = process.platform === 'win32' ? 'agy.exe' : 'agy';
      const fakeBin = path.join(dir, binName);
      fs.writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

      const env: NodeJS.ProcessEnv = { PATH: dir, HOME: dir, USERPROFILE: dir };
      assert.equal(findOfficialAgyBinary(env), fakeBin);
      assert.equal(findOfficialAgyBinary({ PATH: '', HOME: path.join(dir, 'empty-home') }), null);
      const relativeDir = path.relative(process.cwd(), dir);
      // Across Windows drives path.relative returns an absolute path, so there is no relative entry to test.
      if (!path.isAbsolute(relativeDir)) {
        assert.equal(findOfficialAgyBinary({ PATH: relativeDir, HOME: path.join(dir, 'empty-home') }), null);
      }
      if (process.platform !== 'win32') {
        const home = path.join(dir, 'home');
        fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
        fs.copyFileSync(fakeBin, path.join(home, '.local', 'bin', 'agy'));
        assert.equal(findOfficialAgyBinary({ PATH: '', HOME: home }), path.join(home, '.local', 'bin', 'agy'));
        assert.equal(findOfficialAgyBinary({ PATH: '', HOME: path.relative(process.cwd(), home) }), null);
      }

      let invokedArgs: readonly string[] = [];
      const fetched = await fetchActiveQuotaViaOfficialCli({
        env,
        runCommand: (_cmd, args) => {
          invokedArgs = args;
          return Promise.resolve({
            code: 0,
            stdout: JSON.stringify({
              status: 'SUCCESS',
              command: {
                name: 'usage',
                data: {
                  groups: [
                    {
                      name: 'Gemini Models',
                      buckets: [{ id: 'gemini-5h', remaining_fraction: 0.55, reset_time: '2026-12-08T12:00:00Z' }],
                    },
                  ],
                },
              },
            }),
            stderr: '',
          });
        },
      });
      assert.deepEqual(invokedArgs, ['usage', '--json']);
      assert.equal(fetched.buckets[0]?.remainingFraction, 0.55);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('redacts raw tokens and terminal escapes from agy usage failure diagnostics', async () => {
    const dir = makeTmpDir();
    try {
      const binName = process.platform === 'win32' ? 'agy.cmd' : 'agy';
      const fakeBin = path.join(dir, binName);
      fs.writeFileSync(fakeBin, '#!/bin/sh\necho ok\n', { mode: 0o755 });
      const env: NodeJS.ProcessEnv = { PATH: dir, HOME: dir, USERPROFILE: dir };

      await assert.rejects(
        () =>
          fetchActiveQuotaViaOfficialCli({
            env,
            runCommand: () =>
              Promise.resolve({
                code: 1,
                stdout: '',
                stderr: 'auth failed: \u001b[31mya29.secret_access_token_xyz go-keyring-base64:SECRETBLOB\u001b[0m',
              }),
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.equal(msg.includes('ya29.secret_access_token_xyz'), false);
          assert.equal(msg.includes('SECRETBLOB'), false);
          assert.equal(msg.includes('\u001b['), false);
          return true;
        },
      );

      assert.throws(
        () =>
          parseOfficialAgyUsageJson(
            JSON.stringify({ status: 'ERROR', error: 'token 1//super_secret_refresh_token_12345 expired' }),
          ),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.equal(msg.includes('1//super_secret_refresh_token_12345'), false);
          return true;
        },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Needs real Windows paths: a POSIX temp dir is root-relative on win32 and is rightly not a trusted PATH entry.
  void it(
    'invokes Windows .cmd shims safely via cmd.exe verbatim args and rejects unsafe batch paths',
    { skip: process.platform !== 'win32' },
    async () => {
      const dir = makeTmpDir();
      try {
        const cmdShim = path.join(dir, 'agy.cmd');
        fs.writeFileSync(cmdShim, '@echo off\r\n', 'utf8');
        const env: NodeJS.ProcessEnv = { PATH: dir, ComSpec: 'C:\\Windows\\System32\\cmd.exe' };

        let calledCmd = '';
        let calledArgs: readonly string[] = [];
        let verbatimFlag: boolean | undefined;
        const fetched = await fetchActiveQuotaViaOfficialCli({
          env,
          platform: 'win32',
          runCommand: (cmd, args, opts) => {
            calledCmd = cmd;
            calledArgs = args;
            verbatimFlag = opts?.windowsVerbatimArguments;
            return Promise.resolve({
              code: 0,
              stdout: JSON.stringify({
                status: 'SUCCESS',
                command: {
                  name: 'usage',
                  data: {
                    groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.8 }] }],
                  },
                },
              }),
              stderr: '',
            });
          },
        });
        assert.equal(calledCmd, 'C:\\Windows\\System32\\cmd.exe');
        assert.deepEqual(calledArgs, ['/d', '/s', '/c', `""${cmdShim}" usage --json"`]);
        assert.equal(verbatimFlag, true);
        assert.equal(fetched.buckets[0]?.remainingFraction, 0.8);

        // Untrusted ComSpec falls back to cmd.exe.
        await fetchActiveQuotaViaOfficialCli({
          env: { PATH: dir, ComSpec: 'C:\\evil\\not-cmd.exe' },
          platform: 'win32',
          runCommand: (cmd) => {
            calledCmd = cmd;
            return Promise.resolve({
              code: 0,
              stdout: JSON.stringify({
                status: 'SUCCESS',
                command: {
                  name: 'usage',
                  data: { groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', remaining_fraction: 0.5 }] }] },
                },
              }),
              stderr: '',
            });
          },
        });
        assert.equal(calledCmd, 'cmd.exe');

        const unsafeDir = path.join(dir, 'bad&dir');
        fs.mkdirSync(unsafeDir);
        fs.writeFileSync(path.join(unsafeDir, 'agy.cmd'), '@echo off\r\n', 'utf8');
        await assert.rejects(
          () =>
            fetchActiveQuotaViaOfficialCli({
              env: { PATH: unsafeDir, ComSpec: 'cmd.exe' },
              platform: 'win32',
              runCommand: () => Promise.resolve({ code: 0, stdout: '', stderr: '' }),
            }),
          /unsafe Windows batch path/i,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
