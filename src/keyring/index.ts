import { nonEmptyStr } from '../core/guards.ts';
import type { KeyringBackend, PlatformKeyringOptions } from '../types.ts';
import { createLinuxKeyring } from './linux.ts';
import { createMacosKeyring } from './macos.ts';
import { createWindowsKeyring } from './windows.ts';

export function createPlatformKeyring(options: PlatformKeyringOptions = {}): KeyringBackend {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === 'darwin') {
    return createMacosKeyring({
      runCommand: options.runCommand,
      keychainPath: nonEmptyStr(env.AGY_SWITCH_MACOS_KEYCHAIN),
    });
  }
  if (platform === 'linux') {
    return createLinuxKeyring({ runCommand: options.runCommand });
  }
  if (platform === 'win32') {
    return createWindowsKeyring({ runCommand: options.runCommand });
  }
  throw new Error(`Unsupported operating system platform for keyring access: ${platform}`);
}

export { deleteVaultSecret, readVaultSecret, writeVaultSecret } from './chunked.ts';
export { defaultCommandRunner } from '../core/command-runner.ts';
export { createLinuxKeyring } from './linux.ts';
export { createMacosKeyring } from './macos.ts';
export { createMemoryKeyring } from './memory.ts';
export { createWindowsKeyring } from './windows.ts';
