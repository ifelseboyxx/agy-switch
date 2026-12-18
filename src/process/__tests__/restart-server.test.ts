import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { restartAgyServerGracefully } from '../restart.ts';

void describe('restartAgyServerGracefully', () => {
  void it('skips without invoking agy when no agy-server is running or active turns are in progress', async () => {
    let called = 0;
    const runCommand = () => {
      called += 1;
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const noneRes = await restartAgyServerGracefully([{ pid: 100, kind: 'agy-cli', command: '/usr/local/bin/agy' }], {
      runCommand,
    });
    assert.equal(noneRes.restarted, false);
    assert.match(noneRes.reason, /not running/i);
    assert.equal(called, 0);

    const busyRes = await restartAgyServerGracefully(
      [{ pid: 200, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 2 }],
      { runCommand },
    );
    assert.equal(busyRes.restarted, false);
    assert.match(busyRes.reason, /2 active turns.*agy server restart --wait/i);
    assert.equal(called, 0);

    const unknownRes = await restartAgyServerGracefully(
      [{ pid: 201, kind: 'agy-server', command: '/usr/local/bin/agy' }],
      { runCommand },
    );
    assert.equal(unknownRes.restarted, false);
    assert.match(unknownRes.reason, /Could not verify.*agy server restart --wait/i);
    assert.equal(called, 0);
  });

  void it('invokes official agy server restart when idle and handles missing CLI or command errors', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-srv-restart-'));
    try {
      const binDir = path.join(tmpRoot, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const agyName = process.platform === 'win32' ? 'agy.exe' : 'agy';
      const fakeAgy = path.join(binDir, agyName);
      fs.writeFileSync(fakeAgy, '#!/bin/sh\n', { mode: 0o755 });

      const missingRes = await restartAgyServerGracefully(
        [{ pid: 300, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
        { env: { PATH: '', HOME: tmpRoot }, platform: process.platform },
      );
      assert.equal(missingRes.restarted, false);
      assert.match(missingRes.reason, /not found on PATH/i);

      const observed: Array<{ cmd: string; args: readonly string[] }> = [];
      const okRes = await restartAgyServerGracefully(
        [{ pid: 300, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
        {
          env: { PATH: binDir, HOME: tmpRoot },
          platform: process.platform,
          runCommand: (cmd, args) => {
            observed.push({ cmd, args });
            return Promise.resolve({ code: 0, stdout: 'Shared CLI server restarted.', stderr: '' });
          },
        },
      );
      assert.equal(okRes.restarted, true);
      assert.deepEqual(observed, [{ cmd: fakeAgy, args: ['server', 'restart'] }]);

      const failRes = await restartAgyServerGracefully(
        [{ pid: 300, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
        {
          env: { PATH: binDir, HOME: tmpRoot },
          platform: process.platform,
          runCommand: () => Promise.resolve({ code: 1, stdout: '', stderr: 'active turns detected' }),
        },
      );
      assert.equal(failRes.restarted, false);
      assert.match(failRes.reason, /Failed to restart background agy server.*active turns detected/i);

      const throwRes = await restartAgyServerGracefully(
        [{ pid: 300, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
        {
          env: { PATH: binDir, HOME: tmpRoot },
          platform: process.platform,
          runCommand: () => Promise.reject(new Error('spawn EACCES')),
        },
      );
      assert.equal(throwRes.restarted, false);
      assert.match(throwRes.reason, /spawn EACCES/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
