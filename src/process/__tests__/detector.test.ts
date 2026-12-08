import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  classifyProcessCommand,
  detectRunningAntigravityProcesses,
  parsePosixPsOutput,
  parseWindowsTasklistOutput,
} from '../detector.ts';
import { restartDesktopAppGracefully } from '../restart.ts';

void describe('process detector', () => {
  void it('detects agy CLI and Antigravity desktop app commands while ignoring helper tools', () => {
    assert.equal(classifyProcessCommand('/Users/dev/.local/bin/agy --mode auto'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy'), 'agy-cli');
    assert.equal(classifyProcessCommand('/Applications/Antigravity.app/Contents/MacOS/Antigravity'), 'antigravity-app');
    assert.equal(classifyProcessCommand('Antigravity.exe'), 'antigravity-app');

    assert.equal(classifyProcessCommand('node /Users/dev/agy-switch/dist/cli.mjs list'), null);
    assert.equal(classifyProcessCommand('node /Users/dev/.gemini/config/plugins/agy-fast/dist/mcp-server.mjs'), null);
    assert.equal(classifyProcessCommand('agy-hud status'), null);
    assert.equal(classifyProcessCommand('/Applications/AntigravitySwitcher.app/Contents/MacOS/applet'), null);
  });

  void it('does not falsely exclude agy CLI when arguments mention agy-switch or agy-hud', () => {
    assert.equal(classifyProcessCommand('/Users/dev/.local/bin/agy --cwd /Users/dev/work/agy-switch'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy "inspect agy-hud logs"'), 'agy-cli');
    assert.equal(
      classifyProcessCommand('/Applications/Antigravity.app/Contents/MacOS/Antigravity /Users/dev/work/agy-switch'),
      'antigravity-app',
    );
    assert.equal(classifyProcessCommand('/usr/local/bin/agy-switch use work'), null);
    assert.equal(classifyProcessCommand('node /Applications/Antigravity.app/Contents/MacOS/Antigravity'), null);
  });

  void it('throws on process probe command failure after verifying successful probe baseline', async () => {
    const ok = await detectRunningAntigravityProcesses({
      platform: 'darwin',
      runCommand: () => Promise.resolve({ code: 0, stdout: '  101 /usr/local/bin/agy\n', stderr: '' }),
    });
    assert.equal(ok.length, 1);

    await assert.rejects(
      () =>
        detectRunningAntigravityProcesses({
          platform: 'darwin',
          runCommand: () => Promise.resolve({ code: 1, stdout: '', stderr: 'ps permission denied' }),
        }),
      /process probe failed/i,
    );
  });

  void it('reports Linux relaunch spawn failure cleanly instead of crashing or falsely reporting restarted', async () => {
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    try {
      let calls = 0;
      const res = await restartDesktopAppGracefully(
        [{ pid: 99999999, kind: 'antigravity-app', command: '/usr/bin/antigravity' }],
        {
          platform: 'linux',
          waitMs: 50,
          detectProcesses: () => {
            calls += 1;
            return Promise.resolve([]);
          },
        },
      );
      assert.equal(calls >= 1, true);
      assert.equal(res.restarted, false);
      assert.match(res.reason, /relaunch/i);
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
    }
  });

  void it('parses POSIX ps output and excludes self PID', () => {
    const sample = [
      '  100 /Users/dev/.local/bin/agy --dangerously-skip-permissions',
      '  200 /Applications/Antigravity.app/Contents/MacOS/Antigravity',
      '  300 node /tmp/agy-switch/dist/cli.mjs use work',
      '  400 agy',
    ].join('\n');

    const procs = parsePosixPsOutput(sample, 400);
    assert.equal(procs.length, 2);
    assert.deepEqual(
      procs.map((p) => [p.pid, p.kind]),
      [
        [100, 'agy-cli'],
        [200, 'antigravity-app'],
      ],
    );
    // F12: process command identity must not expose arbitrary CLI arguments.
    assert.equal(procs[0]?.command.includes('--dangerously-skip-permissions'), false);
  });

  void it('parses Windows tasklist CSV output', () => {
    const sample = [
      '"agy.exe","1024","Console","1","45,000 K"',
      '"Antigravity.exe","2048","Console","1","120,000 K"',
      '"node.exe","3072","Console","1","22,000 K"',
    ].join('\r\n');

    const procs = parseWindowsTasklistOutput(sample, 9999);
    assert.deepEqual(
      procs.map((p) => [p.pid, p.kind]),
      [
        [1024, 'agy-cli'],
        [2048, 'antigravity-app'],
      ],
    );
  });

  void it('parses POSIX ps lstart start-time identity and invokes ps with C locale', async () => {
    let observedArgs: readonly string[] = [];
    let observedEnv: NodeJS.ProcessEnv | undefined;
    const procs = await detectRunningAntigravityProcesses({
      platform: 'darwin',
      selfPid: 9999,
      runCommand: (_cmd, args, opts) => {
        observedArgs = args;
        observedEnv = opts?.env;
        return Promise.resolve({
          code: 0,
          stdout: [
            '  200 Tue Dec  8 10:15:22 2026 /Applications/Antigravity.app/Contents/MacOS/Antigravity',
            '  201 Tue Dec  8 10:16:00 2026 /usr/local/bin/agy --help',
          ].join('\n'),
          stderr: '',
        });
      },
    });
    assert.deepEqual(observedArgs, ['-axo', 'pid=,lstart=,command=']);
    assert.equal(observedEnv?.LC_ALL, 'C');
    assert.equal(procs.length, 2);
    assert.equal(procs[0]?.startedAt, 'Tue Dec 8 10:15:22 2026');
    assert.equal(procs[1]?.startedAt, 'Tue Dec 8 10:16:00 2026');
  });

  void it('skips taskkill for a reused PID whose startedAt differs after verifying matching control', async () => {
    const killedPids: string[] = [];
    const runCommand = (_cmd: string, args: readonly string[]) => {
      if (_cmd === 'taskkill' && args[1] !== undefined) {
        killedPids.push(args[1]);
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    // Positive control: matching pid, command, and startedAt is targeted.
    let controlChecks = 0;
    await restartDesktopAppGracefully(
      [{ pid: 2048, kind: 'antigravity-app', command: 'Antigravity.exe', startedAt: '2026-12-08T10:00:00Z' }],
      {
        platform: 'win32',
        waitMs: 120,
        runCommand,
        detectProcesses: () => {
          controlChecks += 1;
          if (controlChecks === 1) {
            return Promise.resolve([
              { pid: 2048, kind: 'antigravity-app', command: 'Antigravity.exe', startedAt: '2026-12-08T10:00:00Z' },
            ]);
          }
          return Promise.resolve([]);
        },
      },
    );
    assert.deepEqual(killedPids, ['2048']);

    // Refusal assertion: reused PID with different startedAt must NOT be signalled.
    killedPids.length = 0;
    let mismatchChecks = 0;
    await restartDesktopAppGracefully(
      [{ pid: 2048, kind: 'antigravity-app', command: 'Antigravity.exe', startedAt: '2026-12-08T10:00:00Z' }],
      {
        platform: 'win32',
        waitMs: 120,
        runCommand,
        detectProcesses: () => {
          mismatchChecks += 1;
          if (mismatchChecks === 1) {
            return Promise.resolve([
              { pid: 2048, kind: 'antigravity-app', command: 'Antigravity.exe', startedAt: '2026-12-08T11:30:00Z' },
            ]);
          }
          return Promise.resolve([]);
        },
      },
    );
    assert.deepEqual(killedPids, []);
  });

  void it('returns restarted false cleanly when macOS open relaunch rejects', async () => {
    const res = await restartDesktopAppGracefully(
      [{ pid: 200, kind: 'antigravity-app', command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' }],
      {
        platform: 'darwin',
        waitMs: 200,
        detectProcesses: () => Promise.resolve([]),
        runCommand: (cmd) => {
          if (cmd === 'open') {
            return Promise.reject(new Error('spawn open ENOENT'));
          }
          return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        },
      },
    );
    assert.equal(res.restarted, false);
    assert.match(res.reason, /relaunch/i);
  });

  void it('bounds total restart wait to waitMs and clamps probe timeouts to remaining budget', async () => {
    const observedTimeouts: Array<number | undefined> = [];
    const startedAt = Date.now();
    const res = await restartDesktopAppGracefully(
      [{ pid: 99999999, kind: 'antigravity-app', command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' }],
      {
        platform: 'darwin',
        waitMs: 120,
        runCommand: (cmd, _args, opts) => {
          if (cmd === 'ps') {
            observedTimeouts.push(opts?.timeoutMs);
            return Promise.resolve({
              code: 0,
              stdout: '  99999999 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n',
              stderr: '',
            });
          }
          return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        },
      },
    );
    const elapsed = Date.now() - startedAt;
    assert.equal(res.restarted, false);
    assert.equal(elapsed < 400, true, `Expected restart wait < 400ms, got ${elapsed}ms`);
    assert.equal(observedTimeouts.length >= 1, true);
    assert.equal(
      observedTimeouts.every((ms) => ms !== undefined && ms <= 120),
      true,
    );
  });
});
