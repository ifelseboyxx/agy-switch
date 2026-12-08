import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { defaultCommandRunner } from '../command-runner.ts';

void describe('defaultCommandRunner', () => {
  void it('executes a command and delivers stdin cleanly', async () => {
    const script =
      "let data = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (c) => { data += c; }); process.stdin.on('end', () => process.stdout.write(data.toUpperCase()));";
    const res = await defaultCommandRunner(process.execPath, ['-e', script], { stdin: 'hello' });
    assert.equal(res.code, 0);
    assert.equal(res.stdout, 'HELLO');
    assert.equal(res.stderr, '');
  });

  void it('ignores stdin EPIPE when child exits before reading large stdin', async () => {
    const payload = 'x'.repeat(256 * 1024);
    const res = await defaultCommandRunner(process.execPath, ['-e', 'process.exit(0);'], { stdin: payload });
    assert.equal(res.code, 0);
  });

  void it('aborts and rejects when stdout exceeds output cap', async () => {
    const script = "process.stdout.write('A'.repeat(5 * 1024 * 1024));";
    await assert.rejects(
      () => defaultCommandRunner(process.execPath, ['-e', script], { timeoutMs: 5000 }),
      /output.*limit|exceeded/i,
    );
  });

  void it('settles within bounded grace time even if child ignores SIGTERM', async () => {
    const script = "process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 2500);";
    const start = Date.now();
    await assert.rejects(() => defaultCommandRunner(process.execPath, ['-e', script], { timeoutMs: 80 }), /timed out/i);
    const elapsed = Date.now() - start;
    assert.equal(elapsed < 1800, true, `Expected bounded timeout settlement, got ${elapsed}ms`);
  });

  void it('rejects immediately when passed an already-aborted AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();
    const start = Date.now();
    await assert.rejects(
      () => defaultCommandRunner(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { signal: controller.signal }),
      /aborted/i,
    );
    assert.equal(Date.now() - start < 1000, true);
  });
});
