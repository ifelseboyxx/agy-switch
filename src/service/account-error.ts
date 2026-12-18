import { sanitizeDiagnosticText } from '../core/guards.ts';

type AccountIssue =
  | {
      readonly code:
        | 'backup-missing'
        | 'backup-stale'
        | 'backup-fingerprint'
        | 'backup-identity'
        | 'backup-verification'
        | 'credential-verification'
        | 'alias-conflict';
      readonly alias: string;
    }
  | { readonly code: 'account-missing'; readonly query: string; readonly suggestion: string | undefined }
  | { readonly code: 'process-probe' | 'unsaved'; readonly detail: string }
  | { readonly code: 'process-running'; readonly detail: string; readonly hasServer?: boolean }
  | { readonly code: 'session-changed' | 'no-session' | 'no-previous' | 'alias-exhausted' }
  | { readonly code: 'probe-cancelled' | 'running-cancelled' | 'unsaved-cancelled' }
  | { readonly code: 'rollback-failed'; readonly sessionChanged: boolean; readonly detail: string }
  | { readonly code: 'index-failed' };

export class AccountError extends Error {
  readonly issue: AccountIssue;

  constructor(issue: AccountIssue, message: string, options?: ErrorOptions) {
    super(message, options);
    this.issue = issue;
  }
}

export function sessionChanged(): AccountError {
  return new AccountError({ code: 'session-changed' }, 'Active session changed. Check "agy-switch current" and retry.');
}

export function backupFingerprintMismatch(alias: string): AccountError {
  return new AccountError(
    { code: 'backup-fingerprint', alias },
    `Vault fingerprint mismatch for "${alias}". Run "agy-switch doctor" to inspect.`,
  );
}

export function rollbackFailure(error: unknown): AccountIssue {
  return {
    code: 'rollback-failed',
    sessionChanged: error instanceof AccountError && error.issue.code === 'session-changed',
    detail: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error), ''),
  };
}
