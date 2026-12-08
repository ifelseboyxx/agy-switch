import { normalizeAlias, sanitizeDiagnosticText } from '../core/guards.ts';
import type {
  AccountRecord,
  DecodedCredentialSummary,
  RunningProcessInfo,
  SwitchAccountOptions,
  SwitchGuardPrompt,
} from '../types.ts';

export function chooseDefaultAlias(summary: DecodedCredentialSummary, existing: readonly AccountRecord[]): string {
  const taken = new Set(existing.map((acc) => acc.alias.toLowerCase()));
  const candidates: string[] = [];

  if (summary.email !== null) {
    const localPart = summary.email.split('@')[0] ?? '';
    const cleanedLocal = localPart.replace(/[^A-Za-z0-9._+-]/g, '-').replace(/^-+|-+$/g, '');
    if (cleanedLocal.length > 0 && cleanedLocal.length <= 64) {
      candidates.push(cleanedLocal);
    }
    candidates.push(summary.email);
  } else {
    candidates.push(`account-${summary.tokenFingerprint.slice(0, 8)}`);
  }

  for (const rawCandidate of candidates) {
    const normalized = normalizeAlias(rawCandidate);
    if (!taken.has(normalized.toLowerCase())) return normalized;
  }

  const fallbackBase = normalizeAlias(candidates[0] ?? `account-${summary.tokenFingerprint.slice(0, 8)}`);
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = normalizeAlias(`${fallbackBase}-${suffix}`);
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  throw new Error('Unable to generate a unique alias; pass --alias explicitly.');
}

export function assertAliasAvailable(
  accounts: readonly AccountRecord[],
  alias: string,
  ignoreAccountId?: string,
): void {
  const lower = alias.toLowerCase();
  const conflict = accounts.find((acc) => acc.alias.toLowerCase() === lower && acc.id !== ignoreAccountId);
  if (conflict !== undefined) {
    throw new Error(`Alias "${alias}" is already used by account "${conflict.email ?? conflict.id}".`);
  }
}

export function isSameCredential(a: DecodedCredentialSummary | null, b: DecodedCredentialSummary): boolean {
  if (a === null) return false;
  if (a.email !== null && b.email !== null && a.email === b.email) return true;
  return a.tokenFingerprint === b.tokenFingerprint;
}

export function assertVaultIdentityMatches(record: AccountRecord, decoded: DecodedCredentialSummary): void {
  const idEmail = record.id.startsWith('email:') ? record.id.slice('email:'.length) : null;
  if (idEmail !== null && record.email !== null && idEmail !== record.email) {
    throw new Error(`Vault integrity mismatch for "${record.alias}": account id does not match email.`);
  }
  const expectedEmail = record.email ?? idEmail;
  if (expectedEmail !== null) {
    if (decoded.email === null) {
      throw new Error(
        `Vault integrity mismatch for "${record.alias}": expected "${expectedEmail}" but decoded credential has no email.`,
      );
    }
    if (expectedEmail !== decoded.email) {
      throw new Error(
        `Vault integrity mismatch for "${record.alias}": expected "${expectedEmail}" but found "${decoded.email}".`,
      );
    }
    return;
  }
  if (record.tokenFingerprint !== decoded.tokenFingerprint) {
    throw new Error(`Vault fingerprint mismatch for "${record.alias}". Run "agy-switch doctor" to inspect.`);
  }
}

export async function detectAndCheckProcessGuard(
  detectProcesses: () => Promise<readonly RunningProcessInfo[]>,
  options: SwitchAccountOptions,
): Promise<readonly RunningProcessInfo[]> {
  let running: readonly RunningProcessInfo[];
  try {
    running = await detectProcesses();
  } catch (err: unknown) {
    if (options.force === true) {
      return [];
    }
    const detail = sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'process probe failed');
    const prompt: SwitchGuardPrompt = {
      reason: 'process-probe-failed',
      message: `Unable to verify whether Antigravity processes are running (${detail}).`,
    };
    if (options.confirmProceed !== undefined) {
      const allowed = await options.confirmProceed(prompt);
      if (!allowed) {
        throw new Error('Operation cancelled because running Antigravity processes could not be verified.');
      }
      return [];
    }
    throw new Error(
      `Unable to verify whether Antigravity is running (${detail}). Close active sessions and re-run with --force to override.`,
    );
  }
  await checkProcessGuard(running, options);
  return running;
}

export async function checkProcessGuard(
  running: readonly RunningProcessInfo[],
  options: SwitchAccountOptions,
): Promise<void> {
  if (running.length === 0 || options.force === true) return;
  const summary = running.map((p) => `${p.kind} (pid ${p.pid})`).join(', ');
  const prompt: SwitchGuardPrompt = {
    reason: 'running-processes',
    message: `Active Antigravity process detected: ${summary}. Active sessions will not pick up the new account until restarted.`,
    processes: running,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new Error('Operation cancelled because Antigravity is currently running.');
    }
    return;
  }
  throw new Error(
    `Refused to modify credentials while Antigravity is running (${summary}). Close active sessions first or pass --force.`,
  );
}

export async function checkUnsavedActiveGuard(
  activeSummary: DecodedCredentialSummary,
  options: SwitchAccountOptions,
): Promise<void> {
  if (options.discardUnsaved === true) return;
  const label = activeSummary.email ?? `fingerprint:${activeSummary.tokenFingerprint.slice(0, 8)}`;
  const prompt: SwitchGuardPrompt = {
    reason: 'unsaved-active',
    message: `Current active session (${label}) is not saved in the vault. Switching without saving will lose this session.`,
    activeEmail: activeSummary.email,
  };
  if (options.confirmProceed !== undefined) {
    const allowed = await options.confirmProceed(prompt);
    if (!allowed) {
      throw new Error('Operation cancelled to protect unsaved active session. Run "agy-switch save" first.');
    }
    return;
  }
  throw new Error(
    `Current active session (${label}) is not saved. Run "agy-switch save" first or pass --discard-unsaved.`,
  );
}
