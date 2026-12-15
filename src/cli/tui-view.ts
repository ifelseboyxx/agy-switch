import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import { stripTerminalControlChars } from '../core/guards.ts';
import type {
  AccountQuotaSnapshot,
  AccountRecord,
  CliLocale,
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
import { formatProcessSummary, renderDrawer, renderFooter } from './tui-drawer.ts';
import {
  GLYPH,
  SPINNER_FRAMES,
  accent,
  clipAnsiLine,
  formatRelativeTime,
  maskEmail,
  muted,
  padEndVisible,
  strong,
  success,
  truncateEnd,
  visibleLength,
  warning,
  wrapText,
} from './ui-tokens.ts';

export type TuiToastTone = 'ok' | 'info' | 'warn' | 'err';

export interface TuiToast {
  readonly tone: TuiToastTone;
  readonly text: string;
  readonly settled: boolean;
}

export interface UnsavedDecision {
  readonly autoSaveUnsaved: boolean;
  readonly expectedActiveFingerprint: string | null;
}

export type TuiMode =
  | { readonly kind: 'idle' }
  | ({
      readonly kind: 'input';
      readonly title: string;
      readonly prompt: string;
      readonly placeholder: string;
      readonly value: string;
      readonly error?: string;
    } & (
      | { readonly purpose: 'save' | 'add-alias'; readonly expectedPayloadFingerprint: string }
      | { readonly purpose: 'rename'; readonly targetId: string }
    ))
  | {
      readonly kind: 'confirm-remove';
      readonly target: AccountRecord;
    }
  | {
      readonly kind: 'confirm-switch-unsaved';
      readonly target: AccountRecord;
      readonly expectedActiveFingerprint: string;
      readonly activeEmail: string | null;
      readonly suggestedAlias: string;
    }
  | (UnsavedDecision & {
      readonly kind: 'confirm-switch-running';
      readonly target: AccountRecord;
      readonly processes: readonly RunningProcessInfo[];
      readonly probeFailed?: boolean;
    })
  | {
      readonly kind: 'confirm-add-running';
      readonly expectedActiveFingerprint: string | null;
      readonly processes: readonly RunningProcessInfo[];
      readonly probeFailed?: boolean;
    }
  | {
      readonly kind: 'guided-add';
      readonly previousLabel: string | null;
      readonly autoSavedAlias: string | null;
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
  readonly details?: boolean;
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

export interface TuiRenderContext {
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

  if (state.mode.kind === 'guided-add' && !status.signedIn) {
    lines.push(`${r}  ${muted(t.labelActive, color)}${accent(t.waitingForLogin, color)}`);
  } else if (status.signedIn && status.credential !== null) {
    const email = status.credential.email !== null ? maskEmail(status.credential.email) : t.unknownEmail;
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

  if (state.runningProcesses.length > 0 && state.mode.kind === 'idle') {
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

function renderAccountRows(ctx: TuiRenderContext, focus: number): string[] {
  const { state, cols, color, locale, t } = ctx;
  const { accounts, status } = state.list;
  const r = rail(color);
  const lines: string[] = [];

  if (accounts.length === 0) {
    if (state.mode.kind !== 'idle') return [];
    const hint = (text: string) => wrapText(stripTerminalControlChars(text), cols - 3);
    if (status.signedIn && status.credential !== null) {
      const email = status.credential.email !== null ? maskEmail(status.credential.email) : t.activeSessionFallback;
      const aliasHint = state.suggestedSaveAlias ?? 'default';
      lines.push(...hint(t.emptySignedInReady(email)).map((line) => `${r}  ${line}`));
      lines.push(...hint(t.emptySignedInSaveHint(aliasHint)).map((line) => `${r}  ${accent(line, color)}`));
    } else {
      lines.push(...hint(t.emptyNoAccounts).map((line) => `${r}  ${muted(line, color)}`));
      lines.push(...hint(t.emptySignIn).map((line) => `${r}  ${line}`));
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
    const focused =
      i === focus &&
      (state.mode.kind === 'idle' ||
        'target' in state.mode ||
        (state.mode.kind === 'input' && state.mode.purpose === 'rename'));
    const isActive = acc.id === activeId;
    const justSettled = state.settledAccountId === acc.id;

    const leftBar = rail(color, focused);
    const pointer = focused ? accent(GLYPH.pointer, color) : ' ';
    const dot = isActive ? success(GLYPH.active, color) : muted(GLYPH.inactive, color);
    const numTag = accounts.length <= 9 && cols >= 60 ? muted(`${i + 1}`, color) : '';
    const numPrefix = numTag.length > 0 ? `${numTag} ` : '';

    const aliasRaw = padEndVisible(truncateEnd(stripTerminalControlChars(acc.alias), aliasMax), aliasMax);
    const aliasText = isActive ? success(aliasRaw, color) : focused ? strong(aliasRaw, color) : aliasRaw;

    const emailPadded = padEndVisible(truncateEnd(acc.email !== null ? maskEmail(acc.email) : '-', emailMax), emailMax);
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

interface TuiFrame {
  readonly lines: string[];
  readonly interactive: boolean;
}

export function layoutTuiFrame(state: TuiViewState, viewport: TuiViewport): TuiFrame {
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
  const drawer = renderDrawer(ctx);
  const footer = renderFooter(ctx);
  const { rows } = viewport;
  const { mode, list } = state;
  const modal = mode.kind !== 'idle' || state.details === true;
  const required = footer.length + (modal ? drawer.length : 2);
  if (viewport.columns < 36 || rows < 6 || required > rows) {
    return { lines: [clipAnsiLine(t.resize, viewport.columns)], interactive: false };
  }

  const focus = 'target' in mode ? list.accounts.findIndex((a) => a.id === mode.target.id) : state.cursor;
  const accounts = renderAccountRows(ctx, focus);
  const active = renderActiveStrip(ctx);
  const space = rows - footer.length;
  const feedback = modal ? drawer : drawer.slice(0, Math.max(0, space - 2));
  let remaining = space - feedback.length;
  const keep = Math.min(remaining, accounts.length, 1);
  const strip = active.slice(0, Math.min(active.length, remaining - keep));
  remaining -= strip.length;
  const header = remaining >= headerLines.length + keep ? headerLines : [];
  remaining -= header.length;
  const gaps = Math.min(Math.max(0, remaining - accounts.length), feedback.length > 0 ? 4 : 3);
  const count = remaining - gaps;
  const start = Math.max(0, Math.min(focus - Math.floor(count / 2), accounts.length - count));
  const lines = [
    ...header,
    ...(gaps >= 3 ? [r] : []),
    ...strip,
    ...(gaps >= 2 ? [r] : []),
    ...accounts.slice(start, start + count),
    ...(gaps >= 1 && feedback.length > 0 ? [r] : []),
    ...feedback,
    ...(gaps >= 4 || (gaps >= 1 && feedback.length === 0) ? [r] : []),
    ...footer,
  ];
  return { lines: lines.map((line) => clipAnsiLine(line, cols)), interactive: true };
}

export function renderTuiFrame(state: TuiViewState, viewport: TuiViewport): string[] {
  return layoutTuiFrame(state, viewport).lines;
}
