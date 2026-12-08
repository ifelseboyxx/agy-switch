import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  CliLocale,
  DecodedCredentialSummary,
  ListAccountsResult,
  RunningProcessInfo,
} from '../types.ts';
import { getTuiMessages, type TuiMessages } from './i18n.ts';
import {
  renderTuiLogoHeader,
  resolveEffectiveTuiLogoMode,
  resolveTuiLogoPlacement,
  type TerminalLogoMode,
  type TerminalLogoPlacement,
} from './logo.ts';
import { formatQuotaCompactBadge, formatQuotaDetailLine } from './quota-format.ts';
import {
  GLYPH,
  SPINNER_FRAMES,
  accent,
  clipAnsiLine,
  danger,
  formatIdentity,
  formatRelativeTime,
  muted,
  padEndVisible,
  strong,
  success,
  truncateEnd,
  visibleLength,
  warning,
} from './ui-tokens.ts';

export type TuiToastTone = 'ok' | 'info' | 'warn' | 'err';

export interface TuiToast {
  readonly tone: TuiToastTone;
  readonly text: string;
  readonly settled: boolean;
}

export type TuiMode =
  | { readonly kind: 'idle' }
  | {
      readonly kind: 'input';
      readonly purpose: 'save' | 'rename' | 'add-alias';
      readonly title: string;
      readonly prompt: string;
      readonly placeholder: string;
      readonly value: string;
      readonly targetAlias?: string;
    }
  | {
      readonly kind: 'confirm-remove';
      readonly target: AccountRecord;
    }
  | {
      readonly kind: 'confirm-switch-unsaved';
      readonly target: AccountRecord;
      readonly activeEmail: string | null;
      readonly suggestedAlias: string;
    }
  | {
      readonly kind: 'confirm-switch-running';
      readonly target: AccountRecord;
      readonly processes: readonly RunningProcessInfo[];
      readonly autoSaveUnsaved: boolean;
      readonly discardUnsaved: boolean;
      readonly probeFailed?: boolean;
    }
  | {
      readonly kind: 'confirm-add-running';
      readonly processes: readonly RunningProcessInfo[];
      readonly probeFailed?: boolean;
    }
  | {
      readonly kind: 'guided-add';
      readonly previousLabel: string | null;
      readonly autoSavedAlias: string | null;
      readonly detected: DecodedCredentialSummary | null;
      readonly statusHint: string | null;
    }
  | {
      readonly kind: 'working';
      readonly label: string;
    };

export interface TuiViewState {
  readonly list: ListAccountsResult;
  readonly runningProcesses: readonly RunningProcessInfo[];
  readonly cursor: number;
  readonly mode: TuiMode;
  readonly toast: TuiToast | null;
  readonly spinnerFrame: number;
  readonly reducedMotion: boolean;
  readonly settledAccountId: string | null;
  readonly undoAlias: string | null;
  readonly suggestedSaveAlias: string | null;
  readonly quotaRefreshing?: boolean;
  readonly canRefreshQuota?: boolean;
  readonly liveSessionQuota?: AccountQuotaSnapshot | null;
  readonly nowMs?: number;
}

export interface TuiViewport {
  readonly columns: number;
  readonly rows: number;
  readonly color: boolean;
  readonly logoMode?: TerminalLogoMode;
  readonly locale?: CliLocale;
}

export function getTuiLogoPlacement(viewport: TuiViewport): TerminalLogoPlacement | null {
  return resolveTuiLogoPlacement(
    viewport.logoMode ?? 'none',
    Math.max(36, viewport.columns),
    viewport.rows,
    viewport.color,
  );
}

function rail(color: boolean, focused: boolean = false): string {
  return focused ? accent(GLYPH.railFocus, color) : muted(GLYPH.rail, color);
}

function formatProcessSummary(procs: readonly RunningProcessInfo[], t: TuiMessages, probeFailed?: boolean): string {
  if (probeFailed === true) return t.processProbeUnknown;
  const hasApp = procs.some((p) => p.kind === 'antigravity-app');
  const hasCli = procs.some((p) => p.kind === 'agy-cli');
  if (hasApp && hasCli) return t.processBoth;
  if (hasApp) return 'Antigravity.app';
  return 'agy CLI';
}

interface TuiRenderContext {
  readonly state: TuiViewState;
  readonly cols: number;
  readonly color: boolean;
  readonly locale: CliLocale;
  readonly t: TuiMessages;
}

function renderActiveStrip(ctx: TuiRenderContext): string[] {
  const { state, cols, color, locale, t } = ctx;
  const lines: string[] = [];
  const { status } = state.list;
  const r = rail(color);

  if (status.signedIn && status.credential !== null) {
    const email = stripTerminalControlChars(status.credential.email ?? t.unknownEmail);
    if (status.matchedAccount !== null) {
      const alias = stripTerminalControlChars(status.matchedAccount.alias);
      const idText = cols >= 64 ? `${success(alias, color)} ${muted(`<${email}>`, color)}` : success(alias, color);
      const syncTag = status.tokenDrifted ? warning(t.tagRefreshedAutoSync, color) : muted(t.tagVaulted, color);
      lines.push(
        `${r}  ${muted(t.labelActive, color)}${success(GLYPH.active, color)} ${idText}${cols >= 56 ? syncTag : ''}`,
      );
    } else {
      const emailShort = truncateEnd(email, Math.max(16, cols - 34));
      lines.push(
        `${r}  ${muted(t.labelActive, color)}${warning(GLYPH.warn, color)} ${warning(t.tagUnsaved, color)} <${emailShort}>`,
      );
    }
  } else {
    lines.push(`${r}  ${muted(t.labelActive, color)}${muted(`${GLYPH.inactive} ${t.notSignedIn}`, color)}`);
  }

  if (state.runningProcesses.length > 0) {
    const procLabel = formatProcessSummary(state.runningProcesses, t);
    lines.push(
      `${r}  ${muted(t.labelNotice, color)}${warning(GLYPH.warn, color)} ${warning(t.processRunning(procLabel), color)}`,
    );
  }

  const nowMs = state.nowMs ?? Date.now();
  const activeQuota = status.matchedAccount?.lastQuota ?? state.liveSessionQuota ?? null;
  if (state.quotaRefreshing === true) {
    const spin = state.reducedMotion
      ? accent(GLYPH.dot, color)
      : accent(SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length] ?? '◐', color);
    lines.push(`${r}  ${muted(t.labelQuota, color)}${spin} ${muted(t.quotaRefreshing, color)}`);
  } else if (activeQuota !== null) {
    const detail = formatQuotaDetailLine(activeQuota, color, nowMs, {
      compact: cols < 86,
      includeAge: cols >= 72,
      locale,
    });
    if (detail.length > 0) {
      lines.push(`${r}  ${muted(t.labelQuota, color)}${detail}`);
    }
  }

  return lines;
}

function renderAccountRows(ctx: TuiRenderContext): string[] {
  const { state, cols, color, locale, t } = ctx;
  const { accounts, status } = state.list;
  const r = rail(color);
  const lines: string[] = [];

  if (accounts.length === 0) {
    if (status.signedIn && status.credential !== null) {
      const email = status.credential.email ?? t.activeSessionFallback;
      const aliasHint = state.suggestedSaveAlias ?? 'default';
      lines.push(`${r}  ${t.emptySignedInReady(email)}`);
      lines.push(`${r}  ${accent(t.emptySignedInSaveHint(aliasHint), color)} ${muted(t.emptySignedInAddHint, color)}`);
    } else {
      lines.push(`${r}  ${muted(t.emptyNoAccounts, color)}`);
      lines.push(`${r}  ${t.emptySignInPrefix}${accent('[s]', color)}${t.emptySignInSuffix}`);
    }
    return lines;
  }

  const activeId = status.matchedAccount?.id ?? null;
  const nowMs = state.nowMs ?? Date.now();
  const hasAnyQuota = accounts.some((a) => a.lastQuota !== undefined && a.lastQuota !== null);
  const showQuota = hasAnyQuota && cols >= 74;
  const compactQuota = cols < 98;
  const showTime = showQuota ? cols >= 94 : cols >= 68;
  const showEmail = cols >= 44;
  const aliasMax = Math.min(20, Math.max(8, ...accounts.map((a) => visibleLength(a.alias))));
  const quotaBadges = showQuota
    ? accounts.map((a) => formatQuotaCompactBadge(a.lastQuota, color, nowMs, compactQuota, locale))
    : [];
  const quotaColWidth = showQuota ? Math.min(24, Math.max(5, ...quotaBadges.map((b) => visibleLength(b)))) : 0;
  const reservedTail = (showQuota ? quotaColWidth + 2 : 0) + (showTime ? 12 : 0);
  const emailMax = Math.max(12, Math.min(34, cols - aliasMax - reservedTail - 14));

  for (let i = 0; i < accounts.length; i += 1) {
    const acc = accounts[i];
    if (acc === undefined) continue;
    const focused = i === state.cursor && state.mode.kind === 'idle';
    const isActive = acc.id === activeId;
    const justSettled = state.settledAccountId === acc.id;

    const leftBar = rail(color, focused);
    const pointer = focused ? accent(GLYPH.pointer, color) : ' ';
    const dot = isActive ? success(GLYPH.active, color) : muted(GLYPH.inactive, color);
    const numTag = accounts.length <= 9 && cols >= 60 ? muted(`${i + 1}`, color) : '';
    const numPrefix = numTag.length > 0 ? `${numTag} ` : '';

    const aliasRaw = padEndVisible(truncateEnd(stripTerminalControlChars(acc.alias), aliasMax), aliasMax);
    const aliasText = isActive ? success(aliasRaw, color) : focused ? strong(aliasRaw, color) : aliasRaw;

    const emailPadded = padEndVisible(truncateEnd(stripTerminalControlChars(acc.email ?? '-'), emailMax), emailMax);
    const emailPart = showEmail ? `  ${focused ? emailPadded : muted(emailPadded, color)}` : '';

    let quotaPart = '';
    if (showQuota) {
      const badge = quotaBadges[i] ?? '';
      const shownBadge = badge.length > 0 ? badge : muted('-', color);
      quotaPart = `  ${padEndVisible(shownBadge, quotaColWidth)}`;
    }

    let tailPart = '';
    if (justSettled) {
      tailPart = `  ${success(`${GLYPH.ok} ${t.settledActive}`, color)}`;
    } else if (showTime) {
      const rel = formatRelativeTime(acc.lastSwitchedAt, nowMs, locale);
      tailPart = `  ${muted(rel, color)}`;
    }

    lines.push(`${leftBar} ${pointer} ${numPrefix}${dot} ${aliasText}${emailPart}${quotaPart}${tailPart}`);
  }

  return lines;
}

function renderModeDrawer(ctx: TuiRenderContext): string[] {
  const { state, color, t } = ctx;
  const { mode } = state;
  const branch = accent(GLYPH.railBranch, color);
  const r = rail(color);

  if (mode.kind === 'idle') return [];

  if (mode.kind === 'working') {
    const glyph = state.reducedMotion
      ? accent(GLYPH.dot, color)
      : accent(SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length] ?? '◐', color);
    return [r, `${branch}  ${glyph} ${strong(mode.label, color)}`];
  }

  if (mode.kind === 'input') {
    const shown =
      mode.value.length > 0
        ? strong(mode.value, color)
        : mode.placeholder.length > 0
          ? muted(mode.placeholder, color)
          : '';
    const cursorBlock = accent('_', color);
    return [r, `${branch}  ${accent(mode.title, color)}`, `${r}  ${mode.prompt}${shown}${cursorBlock}`];
  }

  if (mode.kind === 'confirm-remove') {
    const label = formatIdentity(mode.target.alias, mode.target.email);
    return [
      r,
      `${branch}  ${danger(GLYPH.warn, color)} ${strong(t.confirmRemoveTitle(label), color)}`,
      `${r}  ${muted(t.confirmRemoveHint, color)}`,
    ];
  }

  if (mode.kind === 'confirm-switch-unsaved') {
    const emailLabel = mode.activeEmail ?? t.currentSessionFallback;
    return [
      r,
      `${branch}  ${warning(GLYPH.warn, color)} ${strong(t.confirmUnsavedTitle(emailLabel), color)}`,
      `${r}  ${accent(t.confirmUnsavedSaveAction(mode.suggestedAlias), color)}  ${muted(t.confirmUnsavedOtherActions, color)}`,
    ];
  }

  if (mode.kind === 'confirm-switch-running') {
    const procLabel = formatProcessSummary(mode.processes, t, mode.probeFailed);
    const hasApp = mode.processes.some((p) => p.kind === 'antigravity-app');
    const actionLine = hasApp
      ? `${accent(t.confirmRunningRestartAction, color)}  ${muted(t.confirmRunningSwitchOnlyActions, color)}`
      : `${accent(t.confirmRunningAnywayAction, color)}  ${muted(t.confirmCancelAction, color)}`;
    const title = mode.probeFailed === true ? procLabel : t.confirmRunningTitle(procLabel);
    return [
      r,
      `${branch}  ${warning(GLYPH.warn, color)} ${strong(title, color)} ${muted(t.confirmRunningHint, color)}`,
      `${r}  ${actionLine}`,
    ];
  }

  if (mode.kind === 'confirm-add-running') {
    const procLabel = formatProcessSummary(mode.processes, t, mode.probeFailed);
    const title = mode.probeFailed === true ? procLabel : t.confirmAddRunningTitle(procLabel);
    return [
      r,
      `${branch}  ${warning(GLYPH.warn, color)} ${strong(title, color)} ${muted(t.confirmAddRunningHint, color)}`,
      `${r}  ${accent(t.confirmAddRunningAnywayAction, color)}  ${muted(t.confirmCancelAction, color)}`,
    ];
  }

  const spin = state.reducedMotion
    ? accent(GLYPH.dot, color)
    : accent(SPINNER_FRAMES[state.spinnerFrame % SPINNER_FRAMES.length] ?? '◐', color);
  const backupNote =
    mode.autoSavedAlias !== null
      ? t.guidedAddAutoSaved(mode.autoSavedAlias)
      : mode.previousLabel !== null
        ? t.guidedAddBackedUp(mode.previousLabel)
        : t.guidedAddReady;
  const lines = [
    r,
    `${branch}  ${accent(`${GLYPH.brand} ${t.guidedAddTitle}`, color)} ${muted(t.guidedAddSubtitle, color)}`,
    `${r}  ${muted(backupNote, color)}`,
    `${r}  ${t.guidedAddStep1Prefix}${strong('agy', color)}${t.guidedAddStep1Mid}${strong('Antigravity App', color)}${t.guidedAddStep1Suffix}`,
    `${r}  2. ${spin} ${t.guidedAddStep2}`,
  ];
  if (mode.statusHint !== null) {
    lines.push(`${r}  ${warning(GLYPH.warn, color)} ${warning(mode.statusHint, color)}`);
  }
  return lines;
}

function renderToast(toast: TuiToast | null, color: boolean): string[] {
  if (toast === null) return [];
  const r = rail(color);
  const safeText = stripTerminalControlChars(toast.text);
  if (toast.settled) {
    return [r, `${r}  ${muted(`${GLYPH.dot} ${safeText}`, color)}`];
  }
  const badge =
    toast.tone === 'ok'
      ? success(GLYPH.ok, color)
      : toast.tone === 'warn'
        ? warning(GLYPH.warn, color)
        : toast.tone === 'err'
          ? danger(GLYPH.fail, color)
          : accent(GLYPH.dot, color);
  const body = toast.tone === 'err' ? danger(safeText, color) : safeText;
  return [r, `${r}  ${badge} ${body}`];
}

function renderFooter(ctx: TuiRenderContext): string {
  const { state, cols, color, t } = ctx;
  const end = muted(GLYPH.railEnd, color);
  const { mode, list } = state;

  if (mode.kind === 'input') return `${end}  ${muted(t.footerInput, color)}`;
  if (mode.kind === 'confirm-remove') {
    return `${end}  ${danger(t.footerRemoveConfirm, color)}  ${muted(t.footerRemoveKeep, color)}`;
  }
  if (mode.kind === 'confirm-switch-unsaved') return `${end}  ${muted(t.footerUnsaved, color)}`;
  if (mode.kind === 'confirm-switch-running') {
    const hasApp = mode.processes.some((p) => p.kind === 'antigravity-app');
    return `${end}  ${muted(hasApp ? t.footerRunningApp : t.footerRunningCli, color)}`;
  }
  if (mode.kind === 'confirm-add-running') return `${end}  ${muted(t.footerAddRunning, color)}`;
  if (mode.kind === 'guided-add') return `${end}  ${muted(t.footerGuidedCancel(mode.previousLabel), color)}`;
  if (mode.kind === 'working') return `${end}  ${muted(t.footerWorking, color)}`;

  const hints: string[] = [];
  if (list.accounts.length === 0) {
    if (list.status.signedIn) hints.push(t.footerEmptySave);
    if (state.canRefreshQuota === true) {
      hints.push(state.quotaRefreshing === true ? t.footerCancelQuota : t.footerQuota);
    }
    hints.push(t.footerAdd, t.footerRefresh, t.footerQuit);
    return `${end}  ${muted(hints.join('  '), color)}`;
  }

  const focused = list.accounts[state.cursor];
  const isFocusedActive = focused !== undefined && focused.id === list.status.matchedAccount?.id;
  const compact = cols < 78;

  if (list.accounts.length > 1) hints.push(compact ? t.footerMoveCompact : t.footerMove);
  if (!isFocusedActive) hints.push(t.footerSwitch);
  else if (list.status.tokenDrifted) hints.push(t.footerSync);
  if (list.status.signedIn && list.status.unsaved) hints.push(t.footerSave);
  if (state.canRefreshQuota === true) {
    hints.push(state.quotaRefreshing === true ? t.footerCancelQuota : t.footerQuota);
  }
  if (state.undoAlias !== null) hints.push(compact ? t.footerUndoCompact : t.footerUndo(state.undoAlias));
  hints.push(t.footerAdd);
  if (!compact) hints.push(t.footerRename, t.footerRemove);
  hints.push(t.footerQuit);

  return `${end}  ${muted(hints.join('  '), color)}`;
}

export function renderTuiFrame(state: TuiViewState, viewport: TuiViewport): string[] {
  const cols = Math.max(36, viewport.columns);
  const { color } = viewport;
  const locale = viewport.locale ?? 'en';
  const t = getTuiMessages(locale);
  const topCorner = muted(GLYPH.railTop, color);
  const r = rail(color);

  const effectiveLogo = resolveEffectiveTuiLogoMode(viewport.logoMode ?? 'none', cols, viewport.rows, color);
  let headerLines: string[];
  if (effectiveLogo === 'none') {
    const badge =
      cols >= 62 ? `  ${muted(t.headerBadgeWide, color)}` : cols >= 46 ? `  ${muted(t.headerBadgeNarrow, color)}` : '';
    headerLines = [
      `${topCorner}  ${accent(`${GLYPH.brand} ${APP_NAME}`, color)} ${muted(`v${APP_VERSION}`, color)}${badge}`,
    ];
  } else {
    headerLines = renderTuiLogoHeader({
      mode: effectiveLogo,
      color,
      topCorner,
      railPrefix: r,
      accountCount: state.list.accounts.length,
      locale,
    });
  }

  const ctx: TuiRenderContext = { state, cols, color, locale, t };
  const lines: string[] = [
    ...headerLines,
    r,
    ...renderActiveStrip(ctx),
    r,
    ...renderAccountRows(ctx),
    ...renderModeDrawer(ctx),
    ...renderToast(state.toast, color),
    r,
    renderFooter(ctx),
  ];

  const clipped = lines.map((line) => clipAnsiLine(line, cols));
  if (viewport.rows > 4 && clipped.length > viewport.rows) {
    return clipped.slice(0, viewport.rows);
  }
  return clipped;
}
