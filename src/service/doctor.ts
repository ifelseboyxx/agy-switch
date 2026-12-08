import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { lstatIfPresentSync } from '../core/fs-utils.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveIndexPath, resolveLegacyCliTokenPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { readVaultSecret } from '../keyring/chunked.ts';
import { detectRunningAntigravityProcesses } from '../process/detector.ts';
import { findAccountByCredential, readAccountIndexSync } from '../store/account-store.ts';
import type { DoctorCheck, DoctorDeps, DoctorReport } from '../types.ts';
import { assertVaultIdentityMatches } from './guards.ts';

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const switchHome = deps.switchHome ?? resolveSwitchHome(env);
  const vaultService = deps.vaultService ?? VAULT_KEYRING_SERVICE;
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningAntigravityProcesses({ platform }));

  const checks: DoctorCheck[] = [];

  if (isSupportedNodeVersion(nodeVersion)) {
    checks.push({ id: 'runtime-node', severity: 'ok', summary: `Node ${nodeVersion} satisfies ${NODE_RANGE_LABEL}` });
  } else {
    checks.push({
      id: 'runtime-node',
      severity: 'fail',
      summary: `Node ${nodeVersion} does not satisfy ${NODE_RANGE_LABEL}`,
    });
  }

  const keyringHealth = await deps.keyring.checkHealth();
  checks.push({
    id: 'keyring-health',
    severity: keyringHealth.ok ? 'ok' : 'fail',
    summary: keyringHealth.backend,
    detail: keyringHealth.detail,
  });

  const homeStat = lstatIfPresentSync(switchHome);
  if (homeStat?.isSymbolicLink()) {
    checks.push({
      id: 'switch-home',
      severity: 'fail',
      summary: 'Switch home directory is a symlink (rejected for security)',
      detail: switchHome,
    });
  } else {
    checks.push({
      id: 'switch-home',
      severity: 'ok',
      summary: homeStat === null ? 'Switch home will be created on first save (mode 0700)' : 'Switch home directory OK',
      detail: switchHome,
    });
  }

  let accounts: ReturnType<typeof readAccountIndexSync>['accounts'] = [];
  try {
    const index = readAccountIndexSync(switchHome);
    accounts = index.accounts;
    checks.push({
      id: 'account-index',
      severity: 'ok',
      summary: `Sanitized account index valid (${accounts.length} saved account${accounts.length === 1 ? '' : 's'})`,
      detail: resolveIndexPath(switchHome),
    });
  } catch (err: unknown) {
    checks.push({
      id: 'account-index',
      severity: 'fail',
      summary: 'Account index unreadable or invalid',
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Account index error.'),
    });
  }

  if (keyringHealth.ok) {
    try {
      const rawActive = await deps.keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
      if (rawActive === null || rawActive.trim().length === 0) {
        checks.push({
          id: 'active-session',
          severity: 'warn',
          summary: 'No active Antigravity session in OS keyring (gemini:antigravity)',
        });
      } else {
        const decoded = decodeCredentialOffline(rawActive);
        const matched = findAccountByCredential(accounts, decoded);
        const label = decoded.email ?? `fp:${decoded.tokenFingerprint.slice(0, 8)}`;
        if (matched === null) {
          checks.push({
            id: 'active-session',
            severity: 'warn',
            summary: `Active session (${label}) is not yet saved in vault`,
            detail: 'Run "agy-switch save" to archive it safely.',
          });
        } else {
          const drifted = matched.payloadFingerprint !== decoded.payloadFingerprint;
          checks.push({
            id: 'active-session',
            severity: 'ok',
            summary: `Active session matched saved account "${matched.alias}" (${label})`,
            detail: drifted ? 'Active token has refreshed since last save; will auto-sync on next switch.' : undefined,
          });
        }
      }
    } catch (err: unknown) {
      checks.push({
        id: 'active-session',
        severity: 'fail',
        summary: 'Failed to inspect active OS keyring entry',
        detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Active keyring check error.'),
      });
    }

    let missingCount = 0;
    let mismatchCount = 0;
    for (const acc of accounts) {
      try {
        const raw = await readVaultSecret(deps.keyring, vaultService, acc.id);
        if (raw === null) {
          missingCount += 1;
          continue;
        }
        const decoded = decodeCredentialOffline(raw);
        assertVaultIdentityMatches(acc, decoded);
        if (
          decoded.tokenFingerprint !== acc.tokenFingerprint ||
          decoded.payloadFingerprint !== acc.payloadFingerprint
        ) {
          mismatchCount += 1;
        }
      } catch {
        mismatchCount += 1;
      }
    }

    if (missingCount > 0 || mismatchCount > 0) {
      checks.push({
        id: 'vault-integrity',
        severity: 'fail',
        summary: `Vault integrity issue (${missingCount} missing, ${mismatchCount} mismatched)`,
        detail: 'Re-sign in to affected accounts and run "agy-switch save", or remove stale entries.',
      });
    } else {
      checks.push({
        id: 'vault-integrity',
        severity: 'ok',
        summary: `All ${accounts.length} vaulted keyring slot${accounts.length === 1 ? '' : 's'} verified`,
      });
    }
  }

  const legacyCliPath = resolveLegacyCliTokenPath(env);
  if (lstatIfPresentSync(legacyCliPath) !== null) {
    checks.push({
      id: 'legacy-cli-token-file',
      severity: 'warn',
      summary: 'Detected fallback plaintext token file in ~/.gemini/antigravity-cli/',
      detail: `${legacyCliPath} may shadow OS keyring in some CLI versions; consider signing out cleanly and removing it.`,
    });
  } else {
    checks.push({
      id: 'legacy-cli-token-file',
      severity: 'ok',
      summary: 'No conflicting plaintext CLI fallback token file found',
    });
  }

  try {
    const running = await detectProcesses();
    if (running.length > 0) {
      checks.push({
        id: 'running-processes',
        severity: 'warn',
        summary: `Detected ${running.length} running Antigravity process${running.length === 1 ? '' : 'es'}`,
        detail: running.map((p) => `${p.kind} (pid ${p.pid})`).join(', '),
      });
    } else {
      checks.push({
        id: 'running-processes',
        severity: 'ok',
        summary: 'No running Antigravity processes detected',
      });
    }
  } catch (err: unknown) {
    checks.push({
      id: 'running-processes',
      severity: 'warn',
      summary: 'Unable to probe running Antigravity processes',
      detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'Process probe failed.'),
    });
  }

  return {
    ok: !checks.some((c) => c.severity === 'fail'),
    platform,
    nodeVersion,
    switchHome,
    checks,
  };
}
