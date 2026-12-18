import os from 'node:os';
import path from 'node:path';

import { APP_NAME } from './constants.ts';
import { nonEmptyStr } from './guards.ts';

export function resolveHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return nonEmptyStr(env.HOME) ?? nonEmptyStr(env.USERPROFILE) ?? os.homedir();
}

export function resolveGeminiRoot(env: NodeJS.ProcessEnv = process.env): string {
  const cliHome = nonEmptyStr(env.GEMINI_CLI_HOME);
  if (cliHome !== undefined) {
    return path.join(path.resolve(cliHome), '.gemini');
  }
  return path.join(resolveHomeDir(env), '.gemini');
}

export function resolveSwitchHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = nonEmptyStr(env.AGY_SWITCH_HOME);
  if (override !== undefined) {
    const resolved = path.resolve(override);
    if (resolved === path.parse(resolved).root) {
      throw new Error(`Refusing to use filesystem root as AGY_SWITCH_HOME: ${resolved}`);
    }
    return resolved;
  }
  return path.join(resolveGeminiRoot(env), APP_NAME);
}

export function resolveIndexPath(switchHome: string): string {
  return path.join(switchHome, 'accounts.json');
}

export function resolveLockPath(switchHome: string): string {
  return path.join(switchHome, '.lock');
}

export function resolveLegacyCliTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveGeminiRoot(env), 'antigravity-cli', 'antigravity-oauth-token');
}

export function resolveCliCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveGeminiRoot(env), 'antigravity-cli', 'cache');
}

export function resolveCliServerMetadataPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveGeminiRoot(env), 'antigravity-cli', 'daemon', 'cli-server.json');
}
