import { spawn } from 'node:child_process';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { buildOfficialAgyCommand, findOfficialAgyBinary, resolveTrustedCommand } from '../core/executable.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type {
  LinuxRelaunchResult,
  RestartDesktopOptions,
  RestartDesktopResult,
  RestartServerOptions,
  RestartServerResult,
  RunningProcessInfo,
} from '../types.ts';
import { detectRunningAntigravityProcesses } from './detector.ts';

const GRACEFUL_WAIT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const RELAUNCH_TIMEOUT_MS = 4000;
const SERVER_RESTART_TIMEOUT_MS = 15_000;

type BoundedDetectFn = (options?: { readonly timeoutMs?: number }) => Promise<readonly RunningProcessInfo[]>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function remainingBudgetMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

async function safeDetect(detect: BoundedDetectFn, timeoutMs: number): Promise<readonly RunningProcessInfo[] | null> {
  if (timeoutMs <= 0) return null;
  try {
    return await detect({ timeoutMs });
  } catch {
    return null;
  }
}

async function waitForDesktopExit(detect: BoundedDetectFn, deadline: number): Promise<boolean> {
  while (true) {
    const remaining = remainingBudgetMs(deadline);
    if (remaining <= 0) return false;
    const running = await safeDetect(detect, remaining);
    if (running !== null && !running.some((proc) => proc.kind === 'antigravity-app')) {
      return true;
    }
    const sleepMs = Math.min(POLL_INTERVAL_MS, remainingBudgetMs(deadline));
    if (sleepMs <= 0) return false;
    await sleep(sleepMs);
  }
}

async function verifyMatchingAppPids(
  detect: BoundedDetectFn,
  candidates: readonly RunningProcessInfo[],
  timeoutMs: number,
): Promise<readonly RunningProcessInfo[]> {
  const live = await safeDetect(detect, timeoutMs);
  if (live === null) return [];
  const candidateByPid = new Map(candidates.map((proc) => [proc.pid, proc]));
  return live.filter((proc) => {
    if (proc.kind !== 'antigravity-app') return false;
    const expected = candidateByPid.get(proc.pid);
    if (expected === undefined || expected.command !== proc.command) return false;
    if (expected.startedAt !== undefined) {
      return proc.startedAt === expected.startedAt;
    }
    return true;
  });
}

function spawnDetachedLinuxApp(): Promise<LinuxRelaunchResult> {
  return new Promise((resolve) => {
    const executable = resolveTrustedCommand('antigravity', process.env, 'linux');
    if (executable === null) {
      resolve({ ok: false, error: 'antigravity was not found in trusted locations' });
      return;
    }
    let settled = false;
    const child = spawn(executable, [], { detached: true, stdio: 'ignore' });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: err.message });
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve({ ok: true });
    });
  });
}

export async function restartDesktopAppGracefully(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartDesktopOptions = {},
): Promise<RestartDesktopResult> {
  const appProcs = runningProcesses.filter((proc) => proc.kind === 'antigravity-app');
  if (appProcs.length === 0) {
    return { restarted: false, reason: 'Antigravity desktop app is not running.' };
  }

  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const waitMs = Math.max(0, options.waitMs ?? GRACEFUL_WAIT_MS);
  const deadline = Date.now() + waitMs;
  const detect: BoundedDetectFn =
    options.detectProcesses ??
    ((detectOpts) =>
      detectRunningAntigravityProcesses({
        platform,
        runCommand,
        timeoutMs: detectOpts?.timeoutMs,
        probeServerStatus: false,
      }));

  if (platform === 'darwin') {
    const quitBudget = remainingBudgetMs(deadline);
    if (quitBudget > 0) {
      await runCommand('osascript', ['-e', 'tell application "Antigravity" to quit'], {
        timeoutMs: quitBudget,
      }).catch(() => undefined);
    }
    const phase1Deadline = Math.min(deadline, Date.now() + Math.ceil(remainingBudgetMs(deadline) * 0.6));
    let exited = await waitForDesktopExit(detect, phase1Deadline);
    if (!exited && remainingBudgetMs(deadline) > 0) {
      const verified = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
      for (const proc of verified) {
        try {
          process.kill(proc.pid, 'SIGTERM');
        } catch {
          // Process may have already exited.
        }
      }
      exited = await waitForDesktopExit(detect, deadline);
    }
    if (!exited) {
      return {
        restarted: false,
        reason: 'Antigravity desktop app did not exit gracefully; skipped force kill. Restart it manually.',
      };
    }
    try {
      const relaunch = await runCommand('open', ['-a', 'Antigravity'], { timeoutMs: RELAUNCH_TIMEOUT_MS });
      if (relaunch.code !== 0) {
        const detail = sanitizeDiagnosticText(relaunch.stderr, `exit ${relaunch.code}`);
        return { restarted: false, reason: `Failed to relaunch Antigravity: ${detail}` };
      }
      return { restarted: true, reason: 'Gracefully restarted Antigravity desktop app.' };
    } catch (err: unknown) {
      const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'relaunch failed');
      return { restarted: false, reason: `Failed to relaunch Antigravity: ${detail}` };
    }
  }

  if (platform === 'linux') {
    const verified = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
    for (const proc of verified) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        // Process may have already exited.
      }
    }
    const exited = await waitForDesktopExit(detect, deadline);
    if (!exited) {
      return {
        restarted: false,
        reason: 'Antigravity desktop app did not exit on SIGTERM; skipped force kill. Restart it manually.',
      };
    }
    const relaunch = await (options.relaunchLinuxApp ?? spawnDetachedLinuxApp)();
    if (!relaunch.ok) {
      const detail = sanitizeDiagnosticText(relaunch.error ?? '', 'spawn failed');
      return { restarted: false, reason: `Failed to relaunch Antigravity: ${detail}` };
    }
    return { restarted: true, reason: 'Gracefully restarted Antigravity desktop app.' };
  }

  const verifiedWin = await verifyMatchingAppPids(detect, appProcs, remainingBudgetMs(deadline));
  for (const proc of verifiedWin) {
    const killBudget = remainingBudgetMs(deadline);
    if (killBudget <= 0) break;
    await runCommand('taskkill', ['/PID', String(proc.pid)], { timeoutMs: killBudget }).catch(() => undefined);
  }
  const exited = await waitForDesktopExit(detect, deadline);
  if (!exited) {
    return {
      restarted: false,
      reason: 'Antigravity desktop app did not exit gracefully; skipped force termination. Restart it manually.',
    };
  }
  return { restarted: false, reason: 'Closed Antigravity desktop app gracefully; please reopen it from Start Menu.' };
}

export async function restartAgyServerGracefully(
  runningProcesses: readonly RunningProcessInfo[],
  options: RestartServerOptions = {},
): Promise<RestartServerResult> {
  const serverProcs = runningProcesses.filter((proc) => proc.kind === 'agy-server');
  if (serverProcs.length === 0) {
    return { restarted: false, reason: 'Background agy server is not running.' };
  }

  const activeTurns = serverProcs.reduce(
    (sum, proc) => sum + (proc.activeTurns !== undefined && proc.activeTurns > 0 ? proc.activeTurns : 0),
    0,
  );
  if (activeTurns > 0) {
    return {
      restarted: false,
      reason: `Background agy server has ${activeTurns} active ${activeTurns === 1 ? 'turn' : 'turns'}; skipped automatic restart to avoid interrupting running work. Run "agy server restart --wait" when ready.`,
    };
  }
  if (serverProcs.some((proc) => proc.activeTurns === undefined)) {
    return {
      restarted: false,
      reason:
        'Could not verify whether background agy server has active turns; skipped automatic restart. Run "agy server restart --wait" manually.',
    };
  }

  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const timeoutMs = Math.max(1, options.timeoutMs ?? SERVER_RESTART_TIMEOUT_MS);

  const binPath = findOfficialAgyBinary(env, platform);
  if (binPath === null) {
    return {
      restarted: false,
      reason: 'Official "agy" CLI not found on PATH; run "agy server restart" manually.',
    };
  }

  try {
    const spec = buildOfficialAgyCommand(binPath, ['server', 'restart'], env, platform);
    const res = await runCommand(spec.command, spec.args, {
      env,
      timeoutMs,
      ...(spec.windowsVerbatimArguments === true ? { windowsVerbatimArguments: true } : {}),
    });
    if (res.code !== 0) {
      const rawOutput = res.stderr.trim().length > 0 ? res.stderr : res.stdout;
      const detail = sanitizeDiagnosticText(rawOutput, `exit ${res.code}`);
      return { restarted: false, reason: `Failed to restart background agy server: ${detail}` };
    }
    return { restarted: true, reason: 'Gracefully restarted background agy server.' };
  } catch (err: unknown) {
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'restart failed');
    return { restarted: false, reason: `Failed to restart background agy server: ${detail}` };
  }
}
