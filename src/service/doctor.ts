import { ANTIGRAVITY_KEYRING_ACCOUNT, ANTIGRAVITY_KEYRING_SERVICE, VAULT_KEYRING_SERVICE } from '../core/constants.ts';
import { findOfficialAgyBinary, partitionPathEntries, resolveTrustedCommand } from '../core/executable.ts';
import { lstatIfPresentSync, readRegularFileSync } from '../core/fs-utils.ts';
import { isSupportedNodeVersion, NODE_RANGE_LABEL, sanitizeDiagnosticText } from '../core/guards.ts';
import { resolveIndexPath, resolveLegacyCliTokenPath, resolveSwitchHome } from '../core/paths.ts';
import { decodeCredentialOffline } from '../core/token-codec.ts';
import { readVaultSecret } from '../keyring/chunked.ts';
import { detectRunningAntigravityProcesses } from '../process/detector.ts';
import { findAccountByCredential, readAccountIndexSync } from '../store/account-store.ts';
import type { DecodedCredentialSummary, DoctorCheck, DoctorDeps, DoctorReport } from '../types.ts';
import {
  assertVaultIdentityMatches,
  formatRunningProcessList,
  isSameCredential,
  matchesVaultFingerprints,
} from './guards.ts';

const MAX_LEGACY_TOKEN_FILE_BYTES = 64 * 1024;

// Mirrors the bare command names passed to defaultCommandRunner and restart.ts on each platform.
const HELPER_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  darwin: ['osascript', 'open', 'ps'],
  linux: ['secret-tool', 'ps', 'antigravity'],
  win32: ['powershell.exe', 'tasklist', 'taskkill', 'cmd.exe'],
};

export function buildHelperBinaryCheck(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): DoctorCheck {
  const resolved = (HELPER_COMMANDS[platform] ?? []).map(
    (name) => `${name}=${resolveTrustedCommand(name, env, platform) ?? 'not found'}`,
  );
  resolved.push(`agy=${findOfficialAgyBinary(env, platform) ?? 'not found'}`);
  const { rejected } = partitionPathEntries(env, platform);
  if (rejected.length === 0) {
    return {
      id: 'helper-binaries',
      severity: 'ok',
      summary: 'Helper binaries resolve from absolute locations only',
      detail: resolved.join(', '),
    };
  }
  const shown = rejected.map((entry) => JSON.stringify(entry)).join(', ');
  return {
    id: 'helper-binaries',
    severity: 'warn',
    summary: `PATH contains ${rejected.length} relative or empty entr${rejected.length === 1 ? 'y' : 'ies'}; agy-switch ignores them`,
    detail: `Ignored PATH entries: ${shown}. Resolved: ${resolved.join(', ')}. Remove relative entries from PATH.`,
  };
}

type ActiveKeyringState =
  | { readonly kind: 'signed-in'; readonly decoded: DecodedCredentialSummary }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'unavailable' };

function buildLegacyCliTokenCheck(legacyCliPath: string, activeState: ActiveKeyringState): DoctorCheck {
  const stat = lstatIfPresentSync(legacyCliPath);
  if (stat === null) {
    return {
      id: 'legacy-cli-token-file',
      severity: 'ok',
      summary: 'No conflicting plaintext CLI fallback token file found',
    };
  }

  let fileDecoded: DecodedCredentialSummary | null = null;
  if (!stat.isSymbolicLink() && stat.isFile()) {
    try {
      const raw = readRegularFileSync(legacyCliPath, MAX_LEGACY_TOKEN_FILE_BYTES);
      if (raw !== null && raw.trim().length > 0) {
        fileDecoded = decodeCredentialOffline(raw);
      }
    } catch {
      fileDecoded = null;
    }
  }

  if (fileDecoded !== null && (fileDecoded.email !== null || fileDecoded.hasRefreshToken)) {
    if (activeState.kind === 'signed-in') {
      if (isSameCredential(activeState.decoded, fileDecoded)) {
        return {
          id: 'legacy-cli-token-file',
          severity: 'warn',
          summary: 'Detected plaintext CLI token file in ~/.gemini/antigravity-cli/ (matches active keyring account)',
          detail: `${legacyCliPath} is used by "agy server" file-based auth and legacy fallback. Because agy-switch only updates OS keyring, stop or restart "agy server" around switches.`,
        };
      }
      return {
        id: 'legacy-cli-token-file',
        severity: 'warn',
        summary: 'Detected stale plaintext CLI token file pointing to a different account than OS keyring',
        detail: `${legacyCliPath} does not match the active OS keyring session and may cause "agy server" or fallback auth to use stale credentials.`,
      };
    }
    if (activeState.kind === 'signed-out') {
      return {
        id: 'legacy-cli-token-file',
        severity: 'warn',
        summary:
          'Detected plaintext CLI token file in ~/.gemini/antigravity-cli/ while OS keyring has no active session',
        detail: `${legacyCliPath} may still be read by "agy server" file-based auth or CLI fallback even after OS keyring logout.`,
      };
    }
  }

  return {
    id: 'legacy-cli-token-file',
    severity: 'warn',
    summary: 'Detected plaintext CLI token file in ~/.gemini/antigravity-cli/',
    detail: `${legacyCliPath} may be read by "agy server" file-based auth or legacy fallback instead of OS keyring; consider signing out cleanly and removing it.`,
  };
}

export async function runDoctor(deps: DoctorDeps): Promise<DoctorReport> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const switchHome = deps.switchHome ?? resolveSwitchHome(env);
  const vaultService = deps.vaultService ?? VAULT_KEYRING_SERVICE;
  const detectProcesses = deps.detectProcesses ?? (() => detectRunningAntigravityProcesses({ platform, env }));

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

  let activeState: ActiveKeyringState = { kind: 'unavailable' };
  if (keyringHealth.ok) {
    try {
      const rawActive = await deps.keyring.get(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT);
      if (rawActive === null || rawActive.trim().length === 0) {
        activeState = { kind: 'signed-out' };
        checks.push({
          id: 'active-session',
          severity: 'warn',
          summary: 'No active Antigravity session in OS keyring (gemini:antigravity)',
        });
      } else {
        const decoded = decodeCredentialOffline(rawActive);
        activeState = { kind: 'signed-in', decoded };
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

    const issues: string[] = [];
    for (const acc of accounts) {
      let raw: string | null;
      try {
        raw = await readVaultSecret(deps.keyring, vaultService, acc.id);
      } catch {
        issues.push(`"${acc.alias}" (unreadable, check keyring access and chunk integrity)`);
        continue;
      }
      if (raw === null) {
        issues.push(`"${acc.alias}" (missing)`);
        continue;
      }
      const decoded = decodeCredentialOffline(raw);
      try {
        assertVaultIdentityMatches(acc, decoded);
      } catch {
        issues.push(`"${acc.alias}" (identity mismatch)`);
        continue;
      }
      if (!matchesVaultFingerprints(acc, decoded)) {
        issues.push(`"${acc.alias}" (fingerprint mismatch)`);
      }
    }

    if (issues.length > 0) {
      checks.push({
        id: 'vault-integrity',
        severity: 'fail',
        summary: `Vault integrity issues in ${issues.length} of ${accounts.length} saved accounts`,
        detail: `${issues.join(', ')}. For each missing or mismatched backup, sign in to that account and run "agy-switch save".`,
      });
    } else {
      checks.push({
        id: 'vault-integrity',
        severity: 'ok',
        summary: `All ${accounts.length} vaulted keyring slot${accounts.length === 1 ? '' : 's'} verified`,
      });
    }
  }

  checks.push(buildLegacyCliTokenCheck(resolveLegacyCliTokenPath(env), activeState));

  checks.push(buildHelperBinaryCheck(env, platform));

  try {
    const running = await detectProcesses();
    if (running.length > 0) {
      const hasServer = running.some((p) => p.kind === 'agy-server');
      const procDetail = formatRunningProcessList(running);
      checks.push({
        id: 'running-processes',
        severity: 'warn',
        summary: hasServer
          ? `Detected ${running.length} running Antigravity process${running.length === 1 ? '' : 'es'} (includes background agy server)`
          : `Detected ${running.length} running Antigravity process${running.length === 1 ? '' : 'es'}`,
        detail: hasServer
          ? `${procDetail}. Background "agy server" keeps its loaded token until stopped or restarted ("agy server stop" / "agy server restart").`
          : procDetail,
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
