import path from 'node:path';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { buildOfficialAgyCommand, findOfficialAgyBinary } from '../core/executable.ts';
import { readRegularFileSync } from '../core/fs-utils.ts';
import { isRecord, sanitizeDiagnosticText, stripTerminalControlChars } from '../core/guards.ts';
import { resolveCliServerMetadataPath } from '../core/paths.ts';
import type {
  AgyServerStatusSnapshot,
  AntigravityProcessKind,
  CommandRunner,
  ProcessDetectorOptions,
  RunningProcessInfo,
} from '../types.ts';

const PROCESS_PROBE_TIMEOUT_MS = 4000;
const SERVER_STATUS_TIMEOUT_MS = 1500;
const MAX_CLI_SERVER_META_BYTES = 16 * 1024;
const PID_START_DRIFT_TOLERANCE_MS = 120_000;
const SELF_TOOL_BASENAMES: ReadonlySet<string> = new Set([
  'agy-switch',
  'agy-switch.exe',
  'agy-hud',
  'agy-hud.exe',
  'agy-fast',
  'agy-fast.exe',
]);
const AGY_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--add-dir',
  '--agent',
  '--conversation',
  '--cwd',
  '-r',
  '--effort',
  '--hub-port',
  '--input-format',
  '--json-schema',
  '--log-file',
  '--mode',
  '--model',
  '--output-format',
  '--print-timeout',
  '--project',
  '--prompt-interactive',
  '-i',
  '--resume',
  '--settings',
]);
const AGY_NON_SERVER_FLAGS: ReadonlySet<string> = new Set([
  '-c',
  '--continue',
  '--hub',
  '--no-server',
  '-p',
  '--print',
  '--prompt',
  '--remote-control',
  '--server',
]);
const DESKTOP_APP_EXE_RE =
  /^"?(?:\/(?:(?!\s\/)[^\r\n])*?\/antigravity\.app\/contents\/macos\/antigravity|(?:[A-Za-z]:)?\\(?:(?!\s[A-Za-z]:\\)[^\r\n])*?\\antigravity\\antigravity\.exe)(?:"|\s|$)/i;
const SERVER_STATUS_RUNNING_RE = /^Status:\s*running\b/im;
const SERVER_STATUS_PID_RE = /^PID:\s*(\d+)\b/im;
const SERVER_STATUS_ACTIVE_TURNS_RE = /^Active turns:\s*(\d+)\b/im;

function extractExecutableToken(commandLine: string): string {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return '';
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed.charAt(0);
    const closeIdx = trimmed.indexOf(quote, 1);
    return closeIdx > 1 ? trimmed.slice(1, closeIdx) : trimmed.slice(1);
  }
  const firstSpace = trimmed.search(/\s/);
  return firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
}

function tokenizeCommandLine(commandLine: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine.charAt(i);
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < commandLine.length) {
        const next = commandLine.charAt(i + 1);
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
          continue;
        }
      }
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < commandLine.length) {
      const next = commandLine.charAt(i + 1);
      if (/\s/.test(next) || next === '"' || next === "'" || next === '\\') {
        current += next;
        inToken = true;
        i += 1;
        continue;
      }
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (inToken) tokens.push(current);
  return tokens;
}

function isAgyServerInvocation(tokens: readonly string[]): boolean {
  let i = 1;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined || token === '--' || token === '-h' || token === '--help') return false;
    if (AGY_NON_SERVER_FLAGS.has(token)) return false;
    if (AGY_VALUE_FLAGS.has(token)) {
      i += 2;
      continue;
    }
    if (token.startsWith('-')) {
      i += 1;
      continue;
    }
    if (token !== 'server') return false;

    i += 1;
    while (i < tokens.length) {
      const next = tokens[i];
      if (next === undefined) break;
      if (next === '--' || next === '-h' || next === '--help') return false;
      if (AGY_VALUE_FLAGS.has(next)) {
        i += 2;
        continue;
      }
      if (next.startsWith('-')) {
        i += 1;
        continue;
      }
      return next === 'run' && !tokens.slice(i + 1).some((arg) => arg === '-h' || arg === '--help');
    }
    return true;
  }
  return false;
}

export function classifyProcessCommand(commandLine: string): AntigravityProcessKind | null {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return null;

  const exeToken = extractExecutableToken(trimmed);
  const baseName = path.basename(exeToken.replace(/\\/g, '/')).toLowerCase();
  if (SELF_TOOL_BASENAMES.has(baseName)) {
    return null;
  }

  if (DESKTOP_APP_EXE_RE.test(trimmed)) {
    return 'antigravity-app';
  }

  if (baseName === 'agy' || baseName === 'agy.exe') {
    return isAgyServerInvocation(tokenizeCommandLine(trimmed)) ? 'agy-server' : 'agy-cli';
  }
  if (baseName === 'antigravity' || baseName === 'antigravity.exe') {
    return 'antigravity-app';
  }
  return null;
}

function extractCommandIdentity(commandLine: string): string {
  const trimmed = commandLine.trim();
  const desktopMatch = DESKTOP_APP_EXE_RE.exec(trimmed);
  if (desktopMatch !== null) {
    return stripTerminalControlChars(desktopMatch[0].trim().replace(/^"|"$/g, ''));
  }
  return stripTerminalControlChars(extractExecutableToken(trimmed));
}

const POSIX_PS_WITH_LSTART_RE =
  /^(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/;

export function parsePosixPsOutput(stdout: string, selfPid: number = process.pid): RunningProcessInfo[] {
  const results: RunningProcessInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const withStart = POSIX_PS_WITH_LSTART_RE.exec(line);
    const plain = withStart === null ? /^(\d+)\s+(.+)$/.exec(line) : null;
    const pid = Number(withStart?.[1] ?? plain?.[1]);
    const startedAt = withStart !== null ? (withStart[2]?.replace(/\s+/g, ' ').trim() ?? undefined) : undefined;
    const rawCommand = (withStart?.[3] ?? plain?.[2] ?? '').trim();
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid || rawCommand.length === 0) continue;
    const kind = classifyProcessCommand(rawCommand);
    if (kind !== null) {
      results.push({
        pid,
        kind,
        command: extractCommandIdentity(rawCommand),
        ...(startedAt !== undefined ? { startedAt } : {}),
      });
    }
  }
  return results;
}

export function parseWindowsTasklistOutput(stdout: string, selfPid: number = process.pid): RunningProcessInfo[] {
  const results: RunningProcessInfo[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const cols = line.split('","').map((col) => col.replace(/^"|"$/g, ''));
    const imageName = cols[0] ?? '';
    const pid = Number(cols[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid) continue;
    const kind = classifyProcessCommand(imageName);
    if (kind !== null) {
      results.push({ pid, kind, command: imageName });
    }
  }
  return results;
}

export function parseAgyServerStatusOutput(stdout: string): AgyServerStatusSnapshot {
  const running = SERVER_STATUS_RUNNING_RE.test(stdout);
  const pidMatch = SERVER_STATUS_PID_RE.exec(stdout);
  const parsedPid = pidMatch?.[1] !== undefined ? Number.parseInt(pidMatch[1], 10) : Number.NaN;
  const pid = Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : null;

  const turnsMatch = SERVER_STATUS_ACTIVE_TURNS_RE.exec(stdout);
  const parsedTurns = turnsMatch?.[1] !== undefined ? Number.parseInt(turnsMatch[1], 10) : Number.NaN;
  const activeTurns = Number.isInteger(parsedTurns) && parsedTurns >= 0 ? parsedTurns : null;

  return { running, pid, activeTurns };
}

interface CliServerMeta {
  readonly pid: number;
  readonly startedAtMs: number | null;
}

function parseMetaStartedAtMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readCliServerMetaSync(env: NodeJS.ProcessEnv): CliServerMeta | null {
  try {
    const raw = readRegularFileSync(resolveCliServerMetadataPath(env), MAX_CLI_SERVER_META_BYTES);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const pid = parsed.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
    return { pid, startedAtMs: parseMetaStartedAtMs(parsed.startedAt) };
  } catch {
    return null;
  }
}

function matchesCliServerMeta(proc: RunningProcessInfo, meta: CliServerMeta): boolean {
  if (proc.pid !== meta.pid || proc.kind !== 'agy-cli') return false;
  if (meta.startedAtMs === null || proc.startedAt === undefined) return true;
  const procStartMs = Date.parse(proc.startedAt);
  if (!Number.isFinite(procStartMs)) return true;
  return Math.abs(procStartMs - meta.startedAtMs) <= PID_START_DRIFT_TOLERANCE_MS;
}

async function probeAgyServerStatus(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  runCommand: CommandRunner,
  timeoutMs: number,
): Promise<AgyServerStatusSnapshot | null> {
  const binPath = findOfficialAgyBinary(env, platform);
  if (binPath === null) return null;
  try {
    const spec = buildOfficialAgyCommand(binPath, ['server', 'status'], env, platform);
    const res = await runCommand(spec.command, spec.args, {
      env,
      timeoutMs: Math.min(SERVER_STATUS_TIMEOUT_MS, timeoutMs),
      ...(spec.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    });
    if (res.code !== 0) return null;
    return parseAgyServerStatusOutput(res.stdout);
  } catch {
    return null;
  }
}

export async function detectRunningAntigravityProcesses(
  options: ProcessDetectorOptions = {},
): Promise<readonly RunningProcessInfo[]> {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const selfPid = options.selfPid ?? process.pid;
  const timeoutMs = Math.max(1, options.timeoutMs ?? PROCESS_PROBE_TIMEOUT_MS);
  const env = options.env ?? process.env;

  let rawProcs: RunningProcessInfo[];
  if (platform === 'win32') {
    const res = await runCommand('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs });
    if (res.code !== 0) {
      const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
      throw new Error(`Windows process probe failed (tasklist): ${detail}`);
    }
    rawProcs = parseWindowsTasklistOutput(res.stdout, selfPid);
  } else {
    const res = await runCommand('ps', ['-axo', 'pid=,lstart=,command='], {
      timeoutMs,
      env: { ...env, LC_ALL: 'C', LANG: 'C' },
    });
    if (res.code !== 0) {
      const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
      throw new Error(`POSIX process probe failed (ps): ${detail}`);
    }
    rawProcs = parsePosixPsOutput(res.stdout, selfPid);
  }

  const serverMeta = readCliServerMetaSync(env);
  let detected =
    serverMeta === null
      ? rawProcs
      : rawProcs.map((proc) =>
          matchesCliServerMeta(proc, serverMeta) ? { ...proc, kind: 'agy-server' as const } : proc,
        );

  if (options.probeServerStatus !== false && detected.some((proc) => proc.kind === 'agy-server')) {
    const status = await probeAgyServerStatus(env, platform, runCommand, timeoutMs);
    if (status !== null && status.running && status.activeTurns !== null) {
      const activeTurns = status.activeTurns;
      detected = detected.map((proc) =>
        proc.kind === 'agy-server' && (status.pid === null || proc.pid === status.pid)
          ? { ...proc, activeTurns }
          : proc,
      );
    }
  }
  return detected;
}
