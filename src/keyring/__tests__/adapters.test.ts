import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { CommandRunOptions, CommandRunner } from '../../types.ts';
import { deleteVaultSecret, readVaultSecret, writeVaultSecret } from '../chunked.ts';
import { createLinuxKeyring } from '../linux.ts';
import { createMacosKeyring } from '../macos.ts';
import { createMemoryKeyring } from '../memory.ts';
import { createWindowsKeyring } from '../windows.ts';

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin?: string;
}

void describe('macOS keyring adapter', () => {
  void it('deletes existing item before writing via security -i stdin without passing secret in argv', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        return Promise.resolve({
          code: 44,
          stdout: '',
          stderr: 'The specified item could not be found in the keychain.',
        });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    const secret = 'go-keyring-base64:eyJ0b2tlbiI6InNlY3JldCJ9';
    await keyring.set('gemini', 'antigravity', secret);

    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0]?.args, ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w']);
    assert.deepEqual(calls[1]?.args, ['delete-generic-password', '-s', 'gemini', '-a', 'antigravity']);
    assert.deepEqual(calls[2]?.args, ['-i']);
    assert.equal(calls[2]?.args.includes('-U'), false);
    assert.equal(calls[2]?.args.join(' ').includes(secret), false);
    assert.equal(calls[2]?.stdin?.includes(`-w "${secret}"`), true);
  });

  void it('restores previous value when security -i write fails and reports restore status', async () => {
    const calls: RecordedCall[] = [];
    let interactiveAttempt = 0;
    const oldSecret = 'go-keyring-base64:OLD_SECRET_PAYLOAD';
    const newSecret = 'opaque-secret-that-must-never-leak-12345';
    let stored: string | null = oldSecret;
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        if (stored === null) {
          return Promise.resolve({
            code: 44,
            stdout: '',
            stderr: 'The specified item could not be found in the keychain.',
          });
        }
        return Promise.resolve({ code: 0, stdout: `${stored}\n`, stderr: '' });
      }
      if (args[0] === 'delete-generic-password') {
        stored = null;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (args[0] === '-i') {
        interactiveAttempt += 1;
        if (interactiveAttempt === 1) {
          return Promise.resolve({ code: 1, stdout: '', stderr: `security: SecKeychain error ${newSecret}` });
        }
        stored = oldSecret;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(
      () => keyring.set('gemini', 'antigravity', newSecret),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /restored/i);
        assert.equal(msg.includes(newSecret), false);
        return true;
      },
    );
    const restoreCall = calls.filter((c) => c.args[0] === '-i')[1];
    assert.equal(restoreCall?.stdin?.includes(`-w "${oldSecret}"`), true);
  });

  void it('restores previous value when security -i rejects with a command error', async () => {
    const calls: RecordedCall[] = [];
    let interactiveAttempt = 0;
    const oldSecret = 'go-keyring-base64:OLD_SECRET_PAYLOAD';
    let stored: string | null = oldSecret;
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        if (stored === null) {
          return Promise.resolve({
            code: 44,
            stdout: '',
            stderr: 'The specified item could not be found in the keychain.',
          });
        }
        return Promise.resolve({ code: 0, stdout: `${stored}\n`, stderr: '' });
      }
      if (args[0] === 'delete-generic-password') {
        stored = null;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (args[0] === '-i') {
        interactiveAttempt += 1;
        if (interactiveAttempt === 1) {
          return Promise.reject(new Error('Command timed out after 8000ms: /usr/bin/security'));
        }
        stored = oldSecret;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(() => keyring.set('gemini', 'antigravity', 'go-keyring-base64:NEW'), /restored/i);
    const restoreCall = calls.filter((c) => c.args[0] === '-i')[1];
    assert.equal(restoreCall?.stdin?.includes(`-w "${oldSecret}"`), true);
  });

  void it('deletes a committed entry observed on readback after security -i timeout before restoring previous', async () => {
    const oldSecret = 'go-keyring-base64:OLD_SECRET_PAYLOAD';
    const newSecret = 'go-keyring-base64:NEW_SECRET_COMMITTED_BEFORE_TIMEOUT';
    let stored: string | null = oldSecret;
    let interactiveAttempt = 0;
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === 'find-generic-password') {
        if (stored === null) {
          return Promise.resolve({
            code: 44,
            stdout: '',
            stderr: 'The specified item could not be found in the keychain.',
          });
        }
        return Promise.resolve({ code: 0, stdout: `${stored}\n`, stderr: '' });
      }
      if (args[0] === 'delete-generic-password') {
        stored = null;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (args[0] === '-i') {
        interactiveAttempt += 1;
        if (interactiveAttempt === 1) {
          stored = newSecret;
          return Promise.reject(new Error('Command timed out after 8000ms: /usr/bin/security'));
        }
        if (stored !== null) {
          return Promise.resolve({
            code: 1,
            stdout: '',
            stderr: 'security: SecKeychainItemCreateFromContent: errSecDuplicateItem',
          });
        }
        stored = oldSecret;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(() => keyring.set('gemini', 'antigravity', newSecret), /restored/i);
    assert.equal(stored, oldSecret);
  });

  void it('reports unrecoverable clear when both security -i write and restore fail', async () => {
    const oldSecret = 'go-keyring-base64:OLD_SECRET_PAYLOAD';
    let stored: string | null = oldSecret;
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === 'find-generic-password') {
        if (stored === null) {
          return Promise.resolve({
            code: 44,
            stdout: '',
            stderr: 'The specified item could not be found in the keychain.',
          });
        }
        return Promise.resolve({ code: 0, stdout: `${stored}\n`, stderr: '' });
      }
      if (args[0] === 'delete-generic-password') {
        stored = null;
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      }
      if (args[0] === '-i') {
        return Promise.resolve({ code: 1, stdout: '', stderr: 'security: SecKeychainItemCreateFromContent failed' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(() => keyring.set('gemini', 'antigravity', 'go-keyring-base64:NEW'), /could not be restored/i);
  });

  void it('does not claim slot remains empty when post-failure readback fails', async () => {
    let findCalls = 0;
    const runner: CommandRunner = (_command, args) => {
      if (args[0] === 'find-generic-password') {
        findCalls += 1;
        if (findCalls === 1) {
          return Promise.resolve({
            code: 44,
            stdout: '',
            stderr: 'The specified item could not be found in the keychain.',
          });
        }
        return Promise.resolve({
          code: 36,
          stdout: '',
          stderr: 'security: SecKeychainSearchCopyNext: interaction not allowed',
        });
      }
      if (args[0] === '-i') {
        return Promise.reject(new Error('Command timed out'));
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    await assert.rejects(
      () => keyring.set('gemini', 'antigravity', 'go-keyring-base64:NEW'),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /could not be verified/i);
        assert.equal(/remains empty/i.test(msg), false);
        return true;
      },
    );
  });

  void it('encodes non-ASCII or space-bearing secrets with -X hex over stdin', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args[0] === 'find-generic-password') {
        return Promise.resolve({ code: 44, stdout: '', stderr: 'could not be found in the keychain' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createMacosKeyring({ runCommand: runner });
    const secret = '{"note": "has spaces and \\"quotes\\""}';
    await keyring.set('agy-switch-vault', 'email:a@b.com', secret);

    const expectedHex = Buffer.from(secret, 'utf8').toString('hex');
    assert.equal(calls[2]?.stdin?.includes(`-X "${expectedHex}"`), true);
  });

  void it('returns null on errSecItemNotFound (exit 44) and rejects unsafe identifiers', async () => {
    const runner: CommandRunner = () =>
      Promise.resolve({ code: 44, stdout: '', stderr: 'The specified item could not be found in the keychain.' });
    const keyring = createMacosKeyring({ runCommand: runner });

    assert.equal(await keyring.get('gemini', 'antigravity'), null);
    await assert.rejects(() => keyring.get('gemini"injected', 'antigravity'), /Unsafe macOS Keychain/);
  });
});

void describe('Linux keyring adapter', () => {
  void it('stores secrets via stdin into login collection and falls back to default collection', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (args.includes('--collection=login')) {
        return Promise.resolve({ code: 1, stdout: '', stderr: 'collection login not found' });
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    };

    const keyring = createLinuxKeyring({ runCommand: runner });
    await keyring.set('gemini', 'antigravity', 'secret-linux-blob');

    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.args.includes('--collection=login'), true);
    assert.equal(calls[0]?.stdin, 'secret-linux-blob');
    assert.equal(calls[1]?.args.includes('--collection=login'), false);
    assert.equal(calls[1]?.stdin, 'secret-linux-blob');
    assert.equal(
      calls.every((c) => !c.args.join(' ').includes('secret-linux-blob')),
      true,
    );
  });
});

void describe('Windows keyring adapter', () => {
  void it('passes PowerShell script and base64 payload via stdin without leaking secret in argv', async () => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options?: CommandRunOptions) => {
      calls.push({ command, args, stdin: options?.stdin });
      if (options?.stdin?.includes('[AgySwitchCredInterop]::CredWrite(')) {
        return Promise.resolve({ code: 0, stdout: 'OK\n', stderr: '' });
      }
      const b64 = Buffer.from('{"token":{"refresh_token":"win-rt"}}', 'utf8').toString('base64');
      return Promise.resolve({ code: 0, stdout: `FOUND:${b64}\n`, stderr: '' });
    };

    const keyring = createWindowsKeyring({ runCommand: runner });
    const payload = '{"token":{"refresh_token":"win-rt"}}';
    await keyring.set('gemini', 'antigravity', payload);
    const readback = await keyring.get('gemini', 'antigravity');

    assert.equal(readback, payload);
    assert.equal(calls[0]?.args.includes('-Command'), true);
    assert.equal(calls[0]?.args.includes('-'), true);
    assert.equal(calls[0]?.args.join(' ').includes('win-rt'), false);
  });

  void it('distinguishes Win32 1168 NOT_FOUND from unexpected empty stdout on get', async () => {
    const scripts: string[] = [];
    let mode: 'not-found' | 'empty' = 'not-found';
    const runner: CommandRunner = (_command, _args, options?: CommandRunOptions) => {
      scripts.push(options?.stdin ?? '');
      if (mode === 'not-found') {
        return Promise.resolve({ code: 0, stdout: 'NOT_FOUND\n', stderr: '' });
      }
      return Promise.resolve({ code: 0, stdout: '\n', stderr: '' });
    };

    const keyring = createWindowsKeyring({ runCommand: runner });
    assert.equal(await keyring.get('gemini', 'antigravity'), null);
    assert.equal(scripts[0]?.includes('GetLastWin32Error()'), true);
    assert.equal(scripts[0]?.includes('1168'), true);

    mode = 'empty';
    await assert.rejects(() => keyring.get('gemini', 'antigravity'), /Unexpected response/);
  });

  void it('redacts PowerShell echoed base64 secret from CredWrite failure diagnostics', async () => {
    const secret = 'opaque-windows-secret-token-xyz';
    const b64 = Buffer.from(secret, 'utf8').toString('base64');
    const runner: CommandRunner = () =>
      Promise.resolve({
        code: 1,
        stdout: '',
        stderr: `At line:5 char:1\n+ $bytes = [Convert]::FromBase64String('${b64}')\nCredWrite failed with Win32 error 1312`,
      });

    const keyring = createWindowsKeyring({ runCommand: runner });
    await assert.rejects(
      () => keyring.set('gemini', 'antigravity', secret),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /Win32 error 1312/);
        assert.equal(msg.includes(b64), false);
        assert.equal(msg.includes(secret), false);
        return true;
      },
    );
  });
});

void describe('chunked vault storage', () => {
  void it('uses two-generation chunk keys so interrupted overwrites preserve previous chunks', async () => {
    const base = createMemoryKeyring();
    const secretA = `go-keyring-base64:${'A'.repeat(8000)}`;
    const secretB = `go-keyring-base64:${'B'.repeat(8000)}`;

    await writeVaultSecret(base, 'agy-switch-vault', 'email:big@example.com', secretA);
    assert.equal(await readVaultSecret(base, 'agy-switch-vault', 'email:big@example.com'), secretA);
    assert.notEqual(await base.get('agy-switch-vault', 'email:big@example.com#g.0.0'), null);

    let failNextChunk = false;
    const flaky = {
      ...base,
      set(service: string, account: string, secret: string): Promise<void> {
        if (account.includes('#g.1.1') && failNextChunk) {
          return Promise.reject(new Error('injected mid-write chunk failure'));
        }
        return base.set(service, account, secret);
      },
    };
    failNextChunk = true;
    await assert.rejects(
      () => writeVaultSecret(flaky, 'agy-switch-vault', 'email:big@example.com', secretB),
      /injected mid-write chunk failure/,
    );
    // Previous generation must still read cleanly and partial new generation must be cleaned.
    assert.equal(await readVaultSecret(base, 'agy-switch-vault', 'email:big@example.com'), secretA);
    assert.equal(await base.get('agy-switch-vault', 'email:big@example.com#g.1.0'), null);

    // Succeeding overwrite switches to gen 1 and removes gen 0 chunks.
    failNextChunk = false;
    await writeVaultSecret(flaky, 'agy-switch-vault', 'email:big@example.com', secretB);
    assert.equal(await readVaultSecret(base, 'agy-switch-vault', 'email:big@example.com'), secretB);
    assert.equal(await base.get('agy-switch-vault', 'email:big@example.com#g.0.0'), null);
    assert.notEqual(await base.get('agy-switch-vault', 'email:big@example.com#g.1.0'), null);
  });

  void it('detects tampered chunks after verifying valid readback control', async () => {
    const backend = createMemoryKeyring();
    const largeSecret = `go-keyring-base64:${'X'.repeat(8000)}`;

    await writeVaultSecret(backend, 'agy-switch-vault', 'email:big@example.com', largeSecret);
    assert.equal(await readVaultSecret(backend, 'agy-switch-vault', 'email:big@example.com'), largeSecret);

    await backend.set('agy-switch-vault', 'email:big@example.com#g.0.0', 'TAMPERED');
    await assert.rejects(
      () => readVaultSecret(backend, 'agy-switch-vault', 'email:big@example.com'),
      /Integrity check failed/,
    );
  });

  void it('self-heals a corrupt manifest on overwrite and cleans up chunks on shrink/delete', async () => {
    const backend = createMemoryKeyring();
    const largeSecret = `go-keyring-base64:${'Y'.repeat(8000)}`;
    await writeVaultSecret(backend, 'agy-switch-vault', 'email:heal@example.com', largeSecret);

    await backend.set('agy-switch-vault', 'email:heal@example.com', 'agy-switch-chunked-v2:BROKEN');
    const smallSecret = 'go-keyring-base64:short';
    await writeVaultSecret(backend, 'agy-switch-vault', 'email:heal@example.com', smallSecret);

    assert.equal(await readVaultSecret(backend, 'agy-switch-vault', 'email:heal@example.com'), smallSecret);
    assert.equal(await backend.get('agy-switch-vault', 'email:heal@example.com#g.0.0'), null);
    assert.equal(await deleteVaultSecret(backend, 'agy-switch-vault', 'email:heal@example.com'), true);
    assert.equal(await readVaultSecret(backend, 'agy-switch-vault', 'email:heal@example.com'), null);
  });

  void it('propagates real chunk deletion failures instead of swallowing them in deleteVaultSecret', async () => {
    const base = createMemoryKeyring();
    const largeSecret = `go-keyring-base64:${'Z'.repeat(8000)}`;
    await writeVaultSecret(base, 'agy-switch-vault', 'email:del@example.com', largeSecret);

    const failingDelete = {
      ...base,
      delete(service: string, account: string): Promise<boolean> {
        if (account.includes('#g.0.1')) {
          return Promise.reject(new Error('keychain locked during delete'));
        }
        return base.delete(service, account);
      },
    };
    await assert.rejects(
      () => deleteVaultSecret(failingDelete, 'agy-switch-vault', 'email:del@example.com'),
      /keychain locked during delete/,
    );
    // Primary manifest stays intact so retry can finish cleanup.
    assert.notEqual(await base.get('agy-switch-vault', 'email:del@example.com'), null);
  });

  void it('does not fail an already-committed writeVaultSecret when post-commit old-chunk cleanup throws', async () => {
    const base = createMemoryKeyring();
    const secretA = `go-keyring-base64:${'A'.repeat(8000)}`;
    const secretB = `go-keyring-base64:${'B'.repeat(8000)}`;
    await writeVaultSecret(base, 'agy-switch-vault', 'email:post@example.com', secretA);

    const flakyCleanup = {
      ...base,
      delete(service: string, account: string): Promise<boolean> {
        if (account.endsWith('#g.0.0')) {
          return Promise.reject(new Error('transient keychain lock during cleanup'));
        }
        return base.delete(service, account);
      },
    };

    await writeVaultSecret(flakyCleanup, 'agy-switch-vault', 'email:post@example.com', secretB);
    assert.equal(await readVaultSecret(base, 'agy-switch-vault', 'email:post@example.com'), secretB);
    // Subsequent chunks in the old generation were still cleaned best-effort despite #g.0.0 throwing.
    assert.equal(await base.get('agy-switch-vault', 'email:post@example.com#g.0.1'), null);
  });

  void it('sweeps sparse orphan chunks even when chunk index 0 is already missing', async () => {
    const base = createMemoryKeyring();
    const secretA = `go-keyring-base64:${'C'.repeat(8000)}`;
    await writeVaultSecret(base, 'agy-switch-vault', 'email:sparse@example.com', secretA);
    await base.delete('agy-switch-vault', 'email:sparse@example.com#g.0.0');
    await base.set('agy-switch-vault', 'email:sparse@example.com', 'agy-switch-chunked-v2:CORRUPT');

    await writeVaultSecret(base, 'agy-switch-vault', 'email:sparse@example.com', 'go-keyring-base64:short');
    assert.equal(await base.get('agy-switch-vault', 'email:sparse@example.com#g.0.1'), null);
    assert.equal(await base.get('agy-switch-vault', 'email:sparse@example.com#g.0.2'), null);
  });

  void it('sweeps tail and legacy orphan chunks during deleteVaultSecret', async () => {
    const base = createMemoryKeyring();
    const secretA = `go-keyring-base64:${'D'.repeat(8000)}`;
    await writeVaultSecret(base, 'agy-switch-vault', 'email:tail@example.com', secretA);
    await base.set('agy-switch-vault', 'email:tail@example.com#g.0.9', 'orphan-tail');
    await base.set('agy-switch-vault', 'email:tail@example.com#chunk.2', 'orphan-legacy');

    assert.equal(await deleteVaultSecret(base, 'agy-switch-vault', 'email:tail@example.com'), true);
    assert.equal(await base.get('agy-switch-vault', 'email:tail@example.com#g.0.9'), null);
    assert.equal(await base.get('agy-switch-vault', 'email:tail@example.com#chunk.2'), null);
  });
});
