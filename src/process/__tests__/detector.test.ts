import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  classifyProcessCommand,
  detectRunningAntigravityProcesses,
  parseAgyServerStatusOutput,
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
    let calls = 0;
    // Injected so a host with Antigravity installed in /usr/bin never launches the real app.
    const res = await restartDesktopAppGracefully(
      [{ pid: 99999999, kind: 'antigravity-app', command: '/usr/bin/antigravity' }],
      {
        platform: 'linux',
        waitMs: 50,
        detectProcesses: () => {
          calls += 1;
          return Promise.resolve([]);
        },
        relaunchLinuxApp: () => Promise.resolve({ ok: false, error: 'spawn antigravity ENOENT' }),
      },
    );
    assert.equal(calls >= 1, true);
    assert.equal(res.restarted, false);
    assert.match(res.reason, /relaunch.*ENOENT/i);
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

  void it('distinguishes background agy server invocations from foreground agy CLI commands', () => {
    assert.equal(
      classifyProcessCommand('/Users/dev/.local/bin/agy --log-file=/path/cli-server.log server run'),
      'agy-server',
    );
    assert.equal(classifyProcessCommand('agy server'), 'agy-server');
    assert.equal(classifyProcessCommand('agy --add-dir /tmp/ws server run'), 'agy-server');
    assert.equal(
      classifyProcessCommand('"/Users/dev/my bin/agy" --log-file "/tmp/my server.log" server run'),
      'agy-server',
    );

    assert.equal(classifyProcessCommand('agy "fix agy server bug"'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy -p server'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy --print server'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy --add-dir /tmp/server'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy --add-dir server'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy server status'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy server stop'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy server --help'), 'agy-cli');
    assert.equal(classifyProcessCommand('agy -- server run'), 'agy-cli');

    const procs = parsePosixPsOutput(
      '  555 /Users/dev/.local/bin/agy --log-file=/tmp/secret-dir/cli-server.log server run\n',
      9999,
    );
    assert.equal(procs.length, 1);
    assert.equal(procs[0]?.kind, 'agy-server');
    assert.equal(procs[0]?.command, '/Users/dev/.local/bin/agy');
  });

  void it('correlates cli-server.json PID across Windows and POSIX without promoting non-agy PIDs', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-daemon-meta-'));
    try {
      const daemonDir = path.join(tmpRoot, '.gemini', 'antigravity-cli', 'daemon');
      fs.mkdirSync(daemonDir, { recursive: true });
      const metaPath = path.join(daemonDir, 'cli-server.json');
      const env: NodeJS.ProcessEnv = { HOME: tmpRoot, USERPROFILE: tmpRoot, PATH: '' };

      fs.writeFileSync(metaPath, JSON.stringify({ pid: 1024 }), 'utf8');
      const winProcs = await detectRunningAntigravityProcesses({
        platform: 'win32',
        selfPid: 9999,
        env,
        probeServerStatus: false,
        runCommand: () =>
          Promise.resolve({
            code: 0,
            stdout: [
              '"agy.exe","1024","Console","1","45,000 K"',
              '"agy.exe","1025","Console","1","45,000 K"',
              '"Antigravity.exe","2048","Console","1","120,000 K"',
            ].join('\r\n'),
            stderr: '',
          }),
      });
      assert.deepEqual(
        winProcs.map((p) => [p.pid, p.kind]),
        [
          [1024, 'agy-server'],
          [1025, 'agy-cli'],
          [2048, 'antigravity-app'],
        ],
      );

      fs.writeFileSync(metaPath, JSON.stringify({ pid: 2048 }), 'utf8');
      const staleProcs = await detectRunningAntigravityProcesses({
        platform: 'win32',
        selfPid: 9999,
        env,
        probeServerStatus: false,
        runCommand: () =>
          Promise.resolve({
            code: 0,
            stdout: [
              '"Antigravity.exe","2048","Console","1","120,000 K"',
              '"node.exe","3072","Console","1","22,000 K"',
            ].join('\r\n'),
            stderr: '',
          }),
      });
      assert.deepEqual(
        staleProcs.map((p) => [p.pid, p.kind]),
        [[2048, 'antigravity-app']],
      );

      fs.writeFileSync(metaPath, JSON.stringify({ pid: 777 }), 'utf8');
      const posixProcs = await detectRunningAntigravityProcesses({
        platform: 'darwin',
        selfPid: 9999,
        env,
        probeServerStatus: false,
        runCommand: () =>
          Promise.resolve({
            code: 0,
            stdout: '  777 /usr/local/bin/agy --future-opt val server run\n',
            stderr: '',
          }),
      });
      assert.deepEqual(
        posixProcs.map((p) => [p.pid, p.kind]),
        [[777, 'agy-server']],
      );

      const staleStartSec = Math.floor(Date.parse('Tue Dec 8 08:00:00 2026') / 1000);
      fs.writeFileSync(metaPath, JSON.stringify({ pid: 778, startedAt: staleStartSec }), 'utf8');
      const reusedProcs = await detectRunningAntigravityProcesses({
        platform: 'darwin',
        selfPid: 9999,
        env,
        probeServerStatus: false,
        runCommand: () =>
          Promise.resolve({
            code: 0,
            stdout: '  778 Tue Dec  8 11:30:00 2026 /usr/local/bin/agy --mode auto\n',
            stderr: '',
          }),
      });
      assert.deepEqual(
        reusedProcs.map((p) => [p.pid, p.kind]),
        [[778, 'agy-cli']],
      );

      const matchedStartSec = Math.floor(Date.parse('Tue Dec 8 11:30:02 2026') / 1000);
      fs.writeFileSync(metaPath, JSON.stringify({ pid: 779, startedAt: matchedStartSec }), 'utf8');
      const matchedProcs = await detectRunningAntigravityProcesses({
        platform: 'darwin',
        selfPid: 9999,
        env,
        probeServerStatus: false,
        runCommand: () =>
          Promise.resolve({
            code: 0,
            stdout: '  779 Tue Dec  8 11:30:00 2026 /usr/local/bin/agy --future-opt val server run\n',
            stderr: '',
          }),
      });
      assert.deepEqual(
        matchedProcs.map((p) => [p.pid, p.kind]),
        [[779, 'agy-server']],
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  void it('parses agy server status output and enriches activeTurns best-effort only when agy-server is running', async () => {
    assert.deepEqual(parseAgyServerStatusOutput('Status: running\nPID: 4321\nActive turns: 2\n'), {
      running: true,
      pid: 4321,
      activeTurns: 2,
    });
    assert.deepEqual(parseAgyServerStatusOutput('Status: running\r\nPID: 4321\r\nActive turns: 0\r\n'), {
      running: true,
      pid: 4321,
      activeTurns: 0,
    });
    assert.deepEqual(parseAgyServerStatusOutput('Status: stopped\n'), {
      running: false,
      pid: null,
      activeTurns: null,
    });

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-srv-status-'));
    try {
      const isWin = process.platform === 'win32';
      const binDir = path.join(tmpRoot, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const fakeAgy = path.join(binDir, isWin ? 'agy.exe' : 'agy');
      fs.writeFileSync(fakeAgy, '#!/bin/sh\n', { mode: 0o755 });
      if (isWin) {
        const daemonDir = path.join(tmpRoot, '.gemini', 'antigravity-cli', 'daemon');
        fs.mkdirSync(daemonDir, { recursive: true });
        fs.writeFileSync(path.join(daemonDir, 'cli-server.json'), JSON.stringify({ pid: 4321 }), 'utf8');
      }
      const env: NodeJS.ProcessEnv = { HOME: tmpRoot, USERPROFILE: tmpRoot, PATH: binDir };
      const probeCmd = isWin ? 'tasklist' : 'ps';

      const calls: Array<{ cmd: string; args: readonly string[] }> = [];
      const enriched = await detectRunningAntigravityProcesses({
        platform: process.platform,
        selfPid: 9999,
        env,
        runCommand: (cmd, args) => {
          calls.push({ cmd, args });
          if (cmd === probeCmd) {
            return Promise.resolve({
              code: 0,
              stdout: isWin
                ? '"agy.exe","4321","Console","1","22,000 K"\r\n'
                : '  4321 /Users/dev/.local/bin/agy --log-file=/tmp/s.log server run\n',
              stderr: '',
            });
          }
          return Promise.resolve({ code: 0, stdout: 'Status: running\nPID: 4321\nActive turns: 3\n', stderr: '' });
        },
      });
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[1]?.args, ['server', 'status']);
      assert.equal(enriched[0]?.kind, 'agy-server');
      assert.equal(enriched[0]?.activeTurns, 3);

      let statusCalls = 0;
      const cliOnly = await detectRunningAntigravityProcesses({
        platform: process.platform,
        selfPid: 9999,
        env,
        runCommand: (cmd) => {
          if (cmd === probeCmd) {
            return Promise.resolve({
              code: 0,
              stdout: isWin ? '"agy.exe","101","Console","1","22,000 K"\r\n' : '  101 /Users/dev/.local/bin/agy\n',
              stderr: '',
            });
          }
          statusCalls += 1;
          return Promise.resolve({ code: 0, stdout: '', stderr: '' });
        },
      });
      assert.equal(statusCalls, 0);
      assert.equal(cliOnly[0]?.kind, 'agy-cli');

      const degraded = await detectRunningAntigravityProcesses({
        platform: process.platform,
        selfPid: 9999,
        env,
        runCommand: (cmd) => {
          if (cmd === probeCmd) {
            return Promise.resolve({
              code: 0,
              stdout: isWin
                ? '"agy.exe","4321","Console","1","22,000 K"\r\n'
                : '  4321 /Users/dev/.local/bin/agy server run\n',
              stderr: '',
            });
          }
          return Promise.reject(new Error('timeout'));
        },
      });
      assert.equal(degraded[0]?.kind, 'agy-server');
      assert.equal(degraded[0]?.activeTurns, undefined);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
