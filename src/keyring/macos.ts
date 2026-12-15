import { defaultCommandRunner } from '../core/command-runner.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { KeyringBackend, KeyringHealth, MacosKeyringOptions } from '../types.ts';

const SECURITY_BIN = '/usr/bin/security';
const ERR_SEC_ITEM_NOT_FOUND = 44;
const MAX_INTERACTIVE_TOKEN_CHARS = 3800;
const SAFE_KEYCHAIN_ARG_RE = /^[A-Za-z0-9._:@+#/-]+$/;
const SAFE_ASCII_SECRET_RE = /^[A-Za-z0-9+/=:_.-]+$/;

function assertSafeIdentifier(label: string, value: string): void {
  if (value.length === 0 || !SAFE_KEYCHAIN_ARG_RE.test(value)) {
    throw new Error(`Unsafe macOS Keychain ${label} identifier.`);
  }
}

function assertSafeKeychainPath(keychainPath: string): void {
  if (/[\r\n"\\]/.test(keychainPath)) {
    throw new Error('Unsafe macOS Keychain path.');
  }
}

function buildInteractiveAddLine(service: string, account: string, secret: string, keychainPath?: string): string {
  assertSafeIdentifier('service', service);
  assertSafeIdentifier('account', account);
  if (keychainPath !== undefined) {
    assertSafeKeychainPath(keychainPath);
  }
  const targetSuffix = keychainPath !== undefined ? ` "${keychainPath}"` : '';

  if (SAFE_ASCII_SECRET_RE.test(secret) && secret.length <= MAX_INTERACTIVE_TOKEN_CHARS) {
    return `add-generic-password -s "${service}" -a "${account}" -w "${secret}"${targetSuffix}\n`;
  }

  const hex = Buffer.from(secret, 'utf8').toString('hex');
  if (hex.length > MAX_INTERACTIVE_TOKEN_CHARS) {
    throw new Error('Secret exceeds macOS /usr/bin/security interactive stdin limit.');
  }
  return `add-generic-password -s "${service}" -a "${account}" -X "${hex}"${targetSuffix}\n`;
}

function isNotFoundFailure(code: number, stderr: string): boolean {
  return code === ERR_SEC_ITEM_NOT_FOUND || /could not be found in the keychain/i.test(stderr);
}

export function createMacosKeyring(options: MacosKeyringOptions = {}): KeyringBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const keychainPath = options.keychainPath;

  const withTarget = (args: readonly string[]): string[] =>
    keychainPath !== undefined ? [...args, keychainPath] : [...args];

  const deleteEntry = async (service: string, account: string): Promise<boolean> => {
    assertSafeIdentifier('service', service);
    assertSafeIdentifier('account', account);
    const res = await runCommand(SECURITY_BIN, withTarget(['delete-generic-password', '-s', service, '-a', account]));
    if (res.code === 0) return true;
    if (isNotFoundFailure(res.code, res.stderr)) return false;
    const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
    throw new Error(`macOS Keychain delete failed (exit ${res.code}): ${detail}`);
  };

  const getEntry = async (service: string, account: string): Promise<string | null> => {
    assertSafeIdentifier('service', service);
    assertSafeIdentifier('account', account);
    const res = await runCommand(
      SECURITY_BIN,
      withTarget(['find-generic-password', '-s', service, '-a', account, '-w']),
    );
    if (res.code === 0) {
      return res.stdout.replace(/\r?\n$/, '');
    }
    if (isNotFoundFailure(res.code, res.stderr)) return null;
    const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
    throw new Error(`macOS Keychain read failed (exit ${res.code}): ${detail}`);
  };

  const scrubInteractiveDetail = (raw: string, fallback: string, secrets: readonly string[]): string => {
    let scrubbed = raw;
    for (const secret of secrets) {
      if (secret.length === 0) continue;
      scrubbed = scrubbed.split(secret).join('[REDACTED]');
      const hex = Buffer.from(secret, 'utf8').toString('hex');
      if (hex.length > 0) {
        scrubbed = scrubbed.split(hex).join('[REDACTED]');
      }
    }
    return sanitizeDiagnosticText(scrubbed, fallback);
  };

  const writeInteractive = async (
    addLine: string,
    secretsToScrub: readonly string[],
  ): Promise<{ ok: boolean; detail: string }> => {
    try {
      const res = await runCommand(SECURITY_BIN, ['-i'], { stdin: addLine });
      if (res.code === 0 && !/security:\s+SecKeychain/i.test(res.stderr)) {
        return { ok: true, detail: '' };
      }
      return { ok: false, detail: scrubInteractiveDetail(res.stderr, `exit ${res.code}`, secretsToScrub) };
    } catch (err: unknown) {
      return {
        ok: false,
        detail: scrubInteractiveDetail(
          err instanceof Error ? err.message : String(err),
          'security -i failed',
          secretsToScrub,
        ),
      };
    }
  };

  const probeSlotAfterFailure = async (service: string, account: string): Promise<string | null | undefined> => {
    try {
      return await getEntry(service, account);
    } catch {
      return undefined;
    }
  };

  const recoverFailedWrite = async (
    service: string,
    account: string,
    secret: string,
    previous: string | null,
    detail: string,
  ): Promise<never> => {
    const observed = await probeSlotAfterFailure(service, account);

    if (previous !== null) {
      if (observed === previous) {
        throw new Error(`macOS Keychain write failed (${detail}); previous entry was restored.`);
      }
      if (observed !== null && observed !== secret && observed !== undefined) {
        throw new Error(
          `macOS Keychain write failed (${detail}); previous entry could not be restored because the slot holds a different entry.`,
        );
      }
      let restored = false;
      try {
        if (observed === secret) {
          await deleteEntry(service, account);
        }
        const restoreLine = buildInteractiveAddLine(service, account, previous, keychainPath);
        const restoreRes = await writeInteractive(restoreLine, [previous]);
        restored = restoreRes.ok;
      } catch {
        restored = false;
      }
      if (restored) {
        throw new Error(`macOS Keychain write failed (${detail}); previous entry was restored.`);
      }
      throw new Error(
        `macOS Keychain write failed (${detail}); previous entry could not be restored and the slot state could not be verified.`,
      );
    }

    if (observed === null) {
      throw new Error(`macOS Keychain write failed (${detail}); slot remains empty.`);
    }
    if (observed === secret) {
      try {
        await deleteEntry(service, account);
      } catch {
        throw new Error(`macOS Keychain write failed (${detail}); entry may have been written and cleanup failed.`);
      }
      throw new Error(`macOS Keychain write failed (${detail}); slot remains empty.`);
    }
    throw new Error(`macOS Keychain write failed (${detail}); slot state could not be verified.`);
  };

  return {
    platform: 'darwin',

    get: getEntry,

    async set(service: string, account: string, secret: string): Promise<void> {
      const addLine = buildInteractiveAddLine(service, account, secret, keychainPath);
      const previous = await getEntry(service, account);
      // Not `add-generic-password -U`: an in-place update keeps the ACL of an item Antigravity created, which
      // cannot be verified without the real login keychain. A crash between delete and add empties only this slot;
      // callers keep a second copy (vault backup before an active write, active slot during save) to recover from.
      await deleteEntry(service, account);

      const writeRes = await writeInteractive(addLine, [secret]);
      if (writeRes.ok) return;

      await recoverFailedWrite(service, account, secret, previous, writeRes.detail);
    },

    delete: deleteEntry,

    async checkHealth(): Promise<KeyringHealth> {
      try {
        const res = await runCommand(SECURITY_BIN, withTarget(['show-keychain-info']));
        if (res.code === 0) {
          return {
            ok: true,
            backend: 'macOS Keychain (/usr/bin/security -i)',
            detail:
              keychainPath !== undefined
                ? `Custom keychain accessible: ${keychainPath}`
                : 'Default login keychain is accessible.',
          };
        }
        return {
          ok: false,
          backend: 'macOS Keychain (/usr/bin/security -i)',
          detail: sanitizeDiagnosticText(res.stderr, `Keychain inaccessible (exit ${res.code}).`),
        };
      } catch (err: unknown) {
        return {
          ok: false,
          backend: 'macOS Keychain (/usr/bin/security -i)',
          detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Keychain check failed.'),
        };
      }
    },
  };
}
