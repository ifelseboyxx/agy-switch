import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { atomicWritePrivateFileSync, ensurePrivateDirSync, readRegularFileSync, withFileLock } from '../fs-utils.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-fs-'));
}

void describe('fs-utils', () => {
  void it('writes and reads private regular files atomically', () => {
    const dir = makeTempDir();
    try {
      const target = path.join(dir, 'sub', 'accounts.json');
      atomicWritePrivateFileSync(target, '{"version":1}\n');
      assert.equal(readRegularFileSync(target, 1024), '{"version":1}\n');
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(target).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(target)).mode & 0o777, 0o700);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses symlinked files on read and write after verifying regular file control', () => {
    const dir = makeTempDir();
    try {
      const realFile = path.join(dir, 'real.json');
      atomicWritePrivateFileSync(realFile, '{"ok":true}');
      assert.equal(readRegularFileSync(realFile, 1024), '{"ok":true}');

      const linkPath = path.join(dir, 'link.json');
      fs.symlinkSync(realFile, linkPath);
      assert.throws(() => readRegularFileSync(linkPath, 1024), /symlink/i);
      assert.throws(() => atomicWritePrivateFileSync(linkPath, '{"hack":true}'), /symlink/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses symlinked directory in ensurePrivateDirSync', () => {
    const dir = makeTempDir();
    try {
      const realSub = path.join(dir, 'real-dir');
      ensurePrivateDirSync(realSub);
      assert.equal(fs.statSync(realSub).isDirectory(), true);

      const linkDir = path.join(dir, 'link-dir');
      fs.symlinkSync(realSub, linkDir);
      assert.throws(() => ensurePrivateDirSync(linkDir), /symlink/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('serializes concurrent tasks with withFileLock and cleans up lock file', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      const events: string[] = [];

      const first = withFileLock(lockPath, async () => {
        events.push('first:start');
        await new Promise((resolve) => setTimeout(resolve, 60));
        events.push('first:end');
        return 1;
      });

      await new Promise((resolve) => setTimeout(resolve, 15));
      const second = withFileLock(lockPath, () => {
        events.push('second:run');
        return Promise.resolve(2);
      });

      const results = await Promise.all([first, second]);
      assert.deepEqual(results, [1, 2]);
      assert.deepEqual(events, ['first:start', 'first:end', 'second:run']);
      assert.equal(fs.existsSync(lockPath), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('reclaims stale lock left by a dead PID', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      fs.writeFileSync(lockPath, '99999999:0\n', 'utf8');
      const past = new Date(Date.now() - 120_000);
      fs.utimesSync(lockPath, past, past);

      const value = await withFileLock(lockPath, () => Promise.resolve('acquired'), { staleMs: 1000 });
      assert.equal(value, 'acquired');
      assert.equal(fs.existsSync(lockPath), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('stores ownership nonce in lock file and does not delete a lock replaced by another holder', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      let observedContent = '';

      await withFileLock(lockPath, () => {
        observedContent = fs.readFileSync(lockPath, 'utf8').trim();
        fs.unlinkSync(lockPath);
        fs.writeFileSync(lockPath, `${process.pid}:${Date.now()}:other-holder-nonce\n`, 'utf8');
        return Promise.resolve();
      });

      assert.match(observedContent, /^\d+:\d+:[a-f0-9]{32}$/);
      assert.equal(fs.existsSync(lockPath), true);
      assert.match(fs.readFileSync(lockPath, 'utf8'), /other-holder-nonce/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses symlinked ancestor directories on ensurePrivateDirSync and atomicWritePrivateFileSync', () => {
    const dir = makeTempDir();
    try {
      const realParent = path.join(dir, 'real-parent');
      fs.mkdirSync(realParent);
      const validFile = path.join(realParent, 'nested', 'accounts.json');
      atomicWritePrivateFileSync(validFile, '{"ok":true}');
      assert.equal(readRegularFileSync(validFile, 1024), '{"ok":true}');

      const linkParent = path.join(dir, 'link-parent');
      fs.symlinkSync(realParent, linkParent);
      assert.throws(() => ensurePrivateDirSync(path.join(linkParent, 'nested')), /symlink/i);
      assert.throws(() => atomicWritePrivateFileSync(path.join(linkParent, 'nested', 'hack.json'), '{}'), /symlink/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('does not chmod pre-existing directories when called via ensurePrivateDirSync', () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir();
    try {
      const sharedDir = path.join(dir, 'preexisting-shared');
      fs.mkdirSync(sharedDir, { mode: 0o755 });
      fs.chmodSync(sharedDir, 0o755);

      ensurePrivateDirSync(sharedDir);
      assert.equal(fs.statSync(sharedDir).mode & 0o777, 0o755);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('defers stale-lock unlink while another live process holds the reclaim guard lock', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      const reclaimPath = `${lockPath}.reclaim`;
      const past = new Date(Date.now() - 120_000);

      // Positive control: stale lock without active reclaim guard is reclaimed cleanly.
      fs.writeFileSync(lockPath, '99999999:0:dead\n', 'utf8');
      fs.utimesSync(lockPath, past, past);
      const baseline = await withFileLock(lockPath, () => Promise.resolve('reclaimed'), { staleMs: 1000 });
      assert.equal(baseline, 'reclaimed');

      // With an active live-PID reclaim guard, contender must NOT unlink lockPath.
      fs.writeFileSync(lockPath, '99999999:0:dead\n', 'utf8');
      fs.utimesSync(lockPath, past, past);
      fs.writeFileSync(reclaimPath, `${process.pid}:${Date.now()}:active-reclaim\n`, 'utf8');

      await assert.rejects(
        () => withFileLock(lockPath, () => Promise.resolve('should-not-run'), { timeoutMs: 100, staleMs: 1000 }),
        /Timed out waiting for lock file/,
      );
      assert.equal(fs.existsSync(lockPath), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('recovers when a previous reclaimer crashed and left a stale reclaim guard lock', async () => {
    const dir = makeTempDir();
    try {
      const lockPath = path.join(dir, '.lock');
      const reclaimPath = `${lockPath}.reclaim`;
      const past = new Date(Date.now() - 120_000);

      fs.writeFileSync(lockPath, '99999999:0:dead\n', 'utf8');
      fs.utimesSync(lockPath, past, past);
      fs.writeFileSync(reclaimPath, '99999999:0:dead-reclaim\n', 'utf8');
      fs.utimesSync(reclaimPath, past, past);

      const recovered = await withFileLock(lockPath, () => Promise.resolve('recovered'), {
        timeoutMs: 500,
        staleMs: 1000,
      });
      assert.equal(recovered, 'recovered');
      assert.equal(fs.existsSync(lockPath), false);
      assert.equal(fs.existsSync(reclaimPath), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('refuses POSIX FIFO at readRegularFileSync and withFileLock without blocking', async () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir();
    try {
      const regularPath = path.join(dir, 'regular.json');
      atomicWritePrivateFileSync(regularPath, '{"ok":true}');
      assert.equal(readRegularFileSync(regularPath, 1024), '{"ok":true}');

      const regularLock = path.join(dir, 'regular.lock');
      assert.equal(await withFileLock(regularLock, () => Promise.resolve('ok')), 'ok');

      const fifoPath = path.join(dir, 'trap.fifo');
      execFileSync('mkfifo', [fifoPath]);
      assert.throws(() => readRegularFileSync(fifoPath, 1024), /regular file/i);

      const startedAt = Date.now();
      await assert.rejects(
        () => withFileLock(fifoPath, () => Promise.resolve('never'), { timeoutMs: 5000, staleMs: 1000 }),
        /regular lock file/i,
      );
      assert.equal(Date.now() - startedAt < 1000, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
