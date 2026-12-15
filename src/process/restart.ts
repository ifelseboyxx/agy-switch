import { spawn } from 'node:child_process';

import { defaultCommandRunner } from '../core/command-runner.ts';
import { resolveTrustedCommand } from '../core/executable.ts';
import { sanitizeDiagnosticText } from '../core/guards.ts';
import type { LinuxRelaunchResult, RestartDesktopOptions, RestartDesktopResult, RunningProcessInfo } from '../types.ts';
import { detectRunningAntigravityProcesses } from './detector.ts';

const GRACEFUL_WAIT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const RELAUNCH_TIMEOUT_MS = 4000;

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
    ((detectOpts) => detectRunningAntigravityProcesses({ platform, runCommand, timeoutMs: detectOpts?.timeoutMs }));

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
