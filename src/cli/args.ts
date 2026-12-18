import type { CliCommand, CliLocale, ParsedCliArgs } from '../types.ts';
import { normalizeCliLocale } from './i18n.ts';

function parseLangValue(raw: string): CliLocale {
  const locale = normalizeCliLocale(raw);
  if (locale === null) {
    throw new Error(`Unsupported language "${raw}". Supported values: en, zh.`);
  }
  return locale;
}

const COMMAND_ALIASES: Readonly<Record<string, CliCommand>> = {
  list: 'list',
  ls: 'list',
  current: 'current',
  whoami: 'current',
  status: 'current',
  quota: 'quota',
  usage: 'quota',
  save: 'save',
  add: 'add',
  use: 'use',
  switch: 'use',
  rename: 'rename',
  mv: 'rename',
  remove: 'remove',
  rm: 'remove',
  delete: 'remove',
  logout: 'logout',
  doctor: 'doctor',
  help: 'help',
  version: 'version',
};

function readValueFlag(
  argv: readonly string[],
  index: number,
  shortFlag: string,
  longFlag: string,
): { readonly value: string; readonly nextIndex: number } | null {
  const token = argv[index];
  if (token === undefined) return null;
  if (token === shortFlag || token === longFlag) {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new Error(`Flag "${token}" requires a value.`);
    }
    return { value: next, nextIndex: index + 1 };
  }
  const eqPrefix = `${longFlag}=`;
  if (token.startsWith(eqPrefix)) {
    const value = token.slice(eqPrefix.length);
    if (value.length === 0) throw new Error(`Flag "${eqPrefix}" requires a non-empty value.`);
    return { value, nextIndex: index };
  }
  return null;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: CliCommand | null = null;
  const positionals: string[] = [];
  let json = false;
  let force = false;
  let discardUnsaved = false;
  let restartApp = false;
  let restartServer = false;
  let quota = false;
  let noColor = false;
  let alias: string | undefined;
  let lang: CliLocale | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === '--') {
      for (let j = i + 1; j < argv.length; j += 1) {
        const rest = argv[j];
        if (rest !== undefined) positionals.push(rest);
      }
      break;
    }

    if (token === '-h' || token === '--help') {
      command = 'help';
      continue;
    }
    if (token === '-v' || token === '--version') {
      command = 'version';
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    if (token === '-f' || token === '--force') {
      force = true;
      continue;
    }
    if (token === '--discard-unsaved') {
      discardUnsaved = true;
      continue;
    }
    if (token === '--restart-app') {
      restartApp = true;
      continue;
    }
    if (token === '--restart-server') {
      restartServer = true;
      continue;
    }
    if (token === '--quota') {
      quota = true;
      continue;
    }
    if (token === '--no-color') {
      noColor = true;
      continue;
    }
    const aliasFlag = readValueFlag(argv, i, '-a', '--alias');
    if (aliasFlag !== null) {
      alias = aliasFlag.value;
      i = aliasFlag.nextIndex;
      continue;
    }
    const langFlag = readValueFlag(argv, i, '-l', '--lang');
    if (langFlag !== null) {
      lang = parseLangValue(langFlag.value);
      i = langFlag.nextIndex;
      continue;
    }
    if (token === '-' && command === null) {
      command = 'use';
      positionals.push('-');
      continue;
    }
    if (token === '-' && command === 'use') {
      positionals.push('-');
      continue;
    }
    if (token.startsWith('-')) {
      throw new Error(`Unknown flag: ${token}. Run "agy-switch --help" for usage.`);
    }

    if (command === null) {
      const resolved = COMMAND_ALIASES[token.toLowerCase()];
      if (resolved === undefined) {
        throw new Error(`Unknown command: ${token}. Run "agy-switch --help" for usage.`);
      }
      command = resolved;
    } else {
      positionals.push(token);
    }
  }

  return {
    command: command ?? 'tui',
    positionals,
    json,
    force,
    discardUnsaved,
    restartApp,
    restartServer,
    quota,
    noColor,
    alias,
    lang,
  };
}
