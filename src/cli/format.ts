import { APP_NAME } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import type {
  AccountRecord,
  CliLocale,
  CurrentStatus,
  DoctorReport,
  LogoutResult,
  RemoveAccountResult,
  RenameAccountResult,
  SaveAccountResult,
  SwitchAccountResult,
} from '../types.ts';
import { getCliMessages } from './i18n-cli.ts';
import { formatAppRestartReason, formatServerRestartReason } from './i18n.ts';
import { renderDoctorLogoHeader, type TerminalLogoMode } from './logo.ts';
import { formatQuotaCompactBadge, formatQuotaDetailLine } from './quota-format.ts';
import {
  GLYPH,
  accent,
  danger,
  formatIdentity,
  formatRelativeTime,
  muted,
  padEndVisible,
  strong,
  success,
  visibleLength,
  warning,
} from './ui-tokens.ts';

export interface FormatStyle {
  readonly color: boolean;
  readonly logoMode?: TerminalLogoMode;
  readonly locale?: CliLocale;
}

export function formatShortTimestamp(iso: string | null): string {
  if (iso === null) return '-';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return stripTerminalControlChars(iso);
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

export function formatHelpText(locale: CliLocale = 'en'): string {
  return getCliMessages(locale).helpText;
}

export function formatCurrentStatus(status: CurrentStatus, style: FormatStyle, nowMs: number = Date.now()): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  if (!status.signedIn || status.credential === null) {
    return `${warning(GLYPH.inactive, style.color)} ${c.noActiveSession}\n`;
  }
  const email = stripTerminalControlChars(status.credential.email ?? c.unknownEmail);
  const fp = status.credential.tokenFingerprint.slice(0, 8);
  const auth = stripTerminalControlChars(status.credential.authMethod ?? 'unknown');
  const lines: string[] = [];

  if (status.matchedAccount !== null) {
    const alias = stripTerminalControlChars(status.matchedAccount.alias);
    const meta = muted(`auth:${auth} ${GLYPH.dot} fp:${fp}`, style.color);
    const drift = status.tokenDrifted ? warning(c.tagRefreshedOnSwitch, style.color) : muted(c.tagVaulted, style.color);
    lines.push(`${success(GLYPH.active, style.color)} ${strong(alias, style.color)} <${email}>  ${meta}${drift}`);
    const quotaLine = formatQuotaDetailLine(status.matchedAccount.lastQuota, style.color, nowMs, {
      includeAge: true,
      locale,
    });
    if (quotaLine.length > 0) {
      lines.push(`  ${muted(c.labelQuota, style.color)}  ${quotaLine}`);
    }
  } else {
    const meta = muted(`auth:${auth} ${GLYPH.dot} fp:${fp}`, style.color);
    lines.push(`${warning(GLYPH.warn, style.color)} ${warning(c.tagUnsaved, style.color)} <${email}>  ${meta}`);
    lines.push(muted(c.saveHint, style.color));
  }
  return `${lines.join('\n')}\n`;
}

export function formatAccountList(
  accounts: readonly AccountRecord[],
  status: CurrentStatus,
  style: FormatStyle,
  nowMs: number = Date.now(),
): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  const lines: string[] = [];
  if (accounts.length === 0) {
    lines.push(c.emptyNoAccounts);
    if (status.signedIn) {
      lines.push(c.emptyActiveHint(status.credential?.email ?? c.unknownEmail));
    } else {
      lines.push(c.emptySignInHint);
    }
    return `${lines.join('\n')}\n`;
  }

  const activeId = status.matchedAccount?.id ?? null;
  const safeAccounts = accounts.map((a) => ({
    raw: a,
    alias: stripTerminalControlChars(a.alias),
    email: stripTerminalControlChars(a.email ?? '-'),
    authMethod: stripTerminalControlChars(a.authMethod ?? '-'),
  }));
  const aliasWidth = Math.max(visibleLength(c.colAlias), 5, ...safeAccounts.map((a) => visibleLength(a.alias)));
  const emailWidth = Math.max(visibleLength(c.colEmail), 5, ...safeAccounts.map((a) => visibleLength(a.email)));
  const authWidth = Math.max(visibleLength(c.colAuth), 10);
  const quotaBadges = accounts.map((a) => formatQuotaCompactBadge(a.lastQuota, style.color, nowMs, false, locale));
  const showQuota = quotaBadges.some((badge) => badge.length > 0);
  const quotaWidth = showQuota
    ? Math.max(visibleLength(c.colQuota), 5, ...quotaBadges.map((b) => visibleLength(b)))
    : 0;

  const headerQuota = showQuota ? `  ${padEndVisible(c.colQuota, quotaWidth)}` : '';
  lines.push(
    muted(
      `  ${padEndVisible(c.colAlias, aliasWidth)}  ${padEndVisible(c.colEmail, emailWidth)}  ${padEndVisible(c.colAuth, authWidth)}${headerQuota}  ${c.colLastSwitched}`,
      style.color,
    ),
  );
  for (let i = 0; i < safeAccounts.length; i += 1) {
    const item = safeAccounts[i];
    if (item === undefined) continue;
    const acc = item.raw;
    const isActive = acc.id === activeId;
    const marker = isActive ? success(GLYPH.active, style.color) : muted(GLYPH.inactive, style.color);
    const aliasPadded = padEndVisible(item.alias, aliasWidth);
    const aliasText = isActive ? success(aliasPadded, style.color) : aliasPadded;
    const emailText = padEndVisible(item.email, emailWidth);
    const authText = muted(padEndVisible(item.authMethod, authWidth), style.color);
    let quotaCell = '';
    if (showQuota) {
      const badge = quotaBadges[i] ?? '';
      const rawBadge = badge.length > 0 ? badge : muted('-', style.color);
      quotaCell = `  ${padEndVisible(rawBadge, quotaWidth)}`;
    }
    const switchedText = muted(formatRelativeTime(acc.lastSwitchedAt, nowMs, locale), style.color);
    lines.push(`${marker} ${aliasText}  ${emailText}  ${authText}${quotaCell}  ${switchedText}`);
  }

  if (status.signedIn && status.unsaved) {
    lines.push('');
    lines.push(`${warning(GLYPH.warn, style.color)} ${c.listUnsavedWarn(status.credential?.email ?? c.unknownEmail)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatSaveResult(result: SaveAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  const tag = success(GLYPH.ok, style.color);
  const identity = strong(formatIdentity(result.account.alias, result.account.email), style.color);
  return `${tag} ${c.saveResult(result.created, identity)}\n`;
}

export function formatSwitchResult(
  result: SwitchAccountResult,
  style: FormatStyle,
  nowMs: number = Date.now(),
): string {
  const locale = style.locale ?? 'en';
  const c = getCliMessages(locale);
  const tag = success(GLYPH.ok, style.color);
  const lines: string[] = [];
  const targetLabel = strong(formatIdentity(result.target.alias, result.target.email), style.color);

  if (!result.changed) {
    lines.push(`${tag} ${c.switchAlreadyUsing(targetLabel, result.autoSavedPrevious)}`);
    const quotaLine = formatQuotaDetailLine(result.target.lastQuota, style.color, nowMs, { includeAge: true, locale });
    if (quotaLine.length > 0) {
      lines.push(`  ${muted(c.labelQuota, style.color)}  ${quotaLine}`);
    }
    return `${lines.join('\n')}\n`;
  }

  const fromLabel = result.previousAccount?.alias ?? c.noneAccount;
  lines.push(`${tag} ${c.switchDone(fromLabel, targetLabel)}`);
  const quotaLine = formatQuotaDetailLine(result.target.lastQuota, style.color, nowMs, { includeAge: true, locale });
  if (quotaLine.length > 0) {
    lines.push(`  ${muted(c.labelQuota, style.color)}  ${quotaLine}`);
  }
  if (result.autoSavedUnsavedAccount !== undefined && result.autoSavedUnsavedAccount !== null) {
    lines.push(muted(c.switchAutoSavedUnsaved(result.autoSavedUnsavedAccount.alias), style.color));
  } else if (result.autoSavedPrevious && result.previousAccount !== null) {
    lines.push(muted(c.switchAutoSyncedPrev(result.previousAccount.alias), style.color));
  }
  if (result.appRestarted) {
    lines.push(muted(c.switchRestartedApp, style.color));
  } else if (result.appRestartReason !== undefined) {
    lines.push(
      `  ${warning(GLYPH.warn, style.color)} ${formatAppRestartReason(result.appRestartReason, result.runningProcesses, locale)}`,
    );
  }
  if (result.serverRestarted) {
    lines.push(muted(c.switchRestartedServer, style.color));
  } else if (result.serverRestartReason !== undefined) {
    lines.push(
      `  ${warning(GLYPH.warn, style.color)} ${formatServerRestartReason(result.serverRestartReason, result.runningProcesses, locale)}`,
    );
  }
  const desktopHandled = result.appRestarted || result.appRestartReason !== undefined;
  const serverHandled = result.serverRestarted || result.serverRestartReason !== undefined;
  const remaining = result.runningProcesses.filter(
    (p) => (!desktopHandled || p.kind !== 'antigravity-app') && (!serverHandled || p.kind !== 'agy-server'),
  );
  if (remaining.length > 0) {
    const kinds = [...new Set(remaining.map((p) => p.kind))].join(', ');
    const hasServer = remaining.some((p) => p.kind === 'agy-server');
    lines.push(`  ${warning(GLYPH.warn, style.color)} ${c.switchRunningProcs(kinds, hasServer)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatRenameResult(result: RenameAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  return `${success(GLYPH.ok, style.color)} ${c.renameResult(result.previousAlias, result.account.alias)}\n`;
}

export function formatRemoveResult(result: RemoveAccountResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  const label = formatIdentity(result.removed.alias, result.removed.email);
  const lines = [`${success(GLYPH.ok, style.color)} ${c.removeResult(label)}`];
  if (result.wasActive) {
    lines.push(muted(c.removeKeptActive, style.color));
  }
  return `${lines.join('\n')}\n`;
}

export function formatLogoutResult(result: LogoutResult, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  if (!result.cleared) {
    return `${warning(GLYPH.inactive, style.color)} ${c.logoutNoSession}\n`;
  }
  const lines = [`${success(GLYPH.ok, style.color)} ${c.logoutCleared}`];
  if (result.autoSavedAccount !== null) {
    lines.push(muted(c.logoutAutoSynced(result.autoSavedAccount.alias), style.color));
  }
  return `${lines.join('\n')}\n`;
}

export function formatDoctorReport(report: DoctorReport, style: FormatStyle): string {
  const c = getCliMessages(style.locale ?? 'en');
  const titleLine = `${accent(`${GLYPH.brand} ${APP_NAME} doctor`, style.color)} ${muted(`(${report.platform}, Node ${report.nodeVersion})`, style.color)}`;
  const homeLine = muted(c.doctorSwitchHome(report.switchHome), style.color);
  const subtitleLine = muted(c.doctorSubtitle, style.color);
  const logoLines =
    style.color && style.logoMode !== undefined
      ? renderDoctorLogoHeader(titleLine, homeLine, subtitleLine, style.logoMode)
      : null;
  const lines =
    logoLines !== null
      ? [...logoLines]
      : [titleLine, muted(`  ${c.doctorSwitchHome(report.switchHome)}`, style.color), ''];
  for (const check of report.checks) {
    const badge =
      check.severity === 'ok'
        ? success(GLYPH.ok, style.color)
        : check.severity === 'warn'
          ? warning(GLYPH.warn, style.color)
          : danger(GLYPH.fail, style.color);
    lines.push(`  ${badge} ${strong(check.id, style.color)}: ${stripTerminalControlChars(check.summary)}`);
    if (check.detail !== undefined && check.detail.length > 0) {
      lines.push(`    ${muted(stripTerminalControlChars(check.detail), style.color)}`);
    }
  }
  lines.push('');
  lines.push(
    report.ok
      ? `${success(GLYPH.ok, style.color)} ${success(c.doctorHealthy, style.color)}`
      : `${danger(GLYPH.fail, style.color)} ${danger(c.doctorIssues, style.color)}`,
  );
  return `${lines.join('\n')}\n`;
}
