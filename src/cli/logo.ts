import { APP_NAME, APP_VERSION } from '../core/constants.ts';
import type { CliLocale } from '../types.ts';
import { getTuiMessages } from './i18n.ts';
import { LOGO_HALFBLOCK_HEIGHT, LOGO_HALFBLOCK_ROWS, LOGO_HALFBLOCK_WIDTH, LOGO_PNG_BASE64 } from './logo-data.ts';
import { GLYPH, accent, muted } from './ui-tokens.ts';

export type TerminalLogoMode = 'kitty' | 'iterm2' | 'halfblock' | 'none';

export interface TerminalLogoPlacement {
  readonly mode: 'kitty';
  readonly row: number;
  readonly col: number;
  readonly cols: number;
  readonly rows: number;
}

export interface LogoDetectOptions {
  readonly color: boolean;
  readonly env?: NodeJS.ProcessEnv;
}

export interface TuiLogoHeaderInput {
  readonly mode: 'kitty' | 'halfblock';
  readonly color: boolean;
  readonly topCorner: string;
  readonly railPrefix: string;
  readonly accountCount: number;
  readonly locale?: CliLocale;
}

export const PIXEL_LOGO_COLS = 8;
export const PIXEL_LOGO_ROWS = 4;
export const LOGO_MIN_VIEWPORT_COLS = 58;
export const PIXEL_LOGO_MIN_ROWS = 18;
export const HALFBLOCK_LOGO_MIN_ROWS = 20;

const KITTY_IMAGE_ID = 42;
const KITTY_PLACEMENT_ID = 1;
const KITTY_CHUNK_SIZE = 4096;
const TUI_LOGO_ROW = 1;
const TUI_LOGO_COL = 4;

export function detectTerminalLogoMode(options: LogoDetectOptions): TerminalLogoMode {
  if (!options.color) return 'none';
  const env = options.env ?? process.env;
  const term = (env.TERM ?? '').toLowerCase();
  if (term === 'dumb' || env.CI === '1' || env.CI === 'true') return 'none';

  const termProgram = (env.TERM_PROGRAM ?? '').toLowerCase();
  const inMultiplexer = Boolean(env.TMUX) || Boolean(env.STY);

  if (!inMultiplexer) {
    if (
      Boolean(env.KITTY_WINDOW_ID) ||
      termProgram === 'ghostty' ||
      termProgram === 'wezterm' ||
      term.includes('kitty') ||
      term.includes('ghostty')
    ) {
      return 'kitty';
    }
    if (termProgram === 'iterm.app' || Boolean(env.ITERM_SESSION_ID)) {
      return 'iterm2';
    }
  }

  const colorterm = (env.COLORTERM ?? '').toLowerCase();
  if (termProgram === 'apple_terminal' && colorterm !== 'truecolor' && colorterm !== '24bit') {
    return 'none';
  }
  const supportsTrueColor =
    colorterm === 'truecolor' ||
    colorterm === '24bit' ||
    Boolean(env.WT_SESSION) ||
    termProgram === 'vscode' ||
    termProgram === 'warpterminal' ||
    termProgram === 'hyper' ||
    termProgram === 'alacritty' ||
    termProgram === 'ghostty' ||
    termProgram === 'wezterm' ||
    termProgram === 'iterm.app' ||
    Boolean(env.KITTY_WINDOW_ID) ||
    inMultiplexer;

  return supportsTrueColor ? 'halfblock' : 'none';
}

export function resolveEffectiveTuiLogoMode(
  mode: TerminalLogoMode,
  cols: number,
  rows: number,
  color: boolean,
): 'kitty' | 'halfblock' | 'none' {
  if (!color || mode === 'none' || cols < LOGO_MIN_VIEWPORT_COLS) return 'none';
  if (mode === 'kitty') {
    return rows >= PIXEL_LOGO_MIN_ROWS ? 'kitty' : 'none';
  }
  return rows >= HALFBLOCK_LOGO_MIN_ROWS ? 'halfblock' : 'none';
}

export function resolveTuiLogoPlacement(
  mode: TerminalLogoMode,
  cols: number,
  rows: number,
  color: boolean,
): TerminalLogoPlacement | null {
  const effective = resolveEffectiveTuiLogoMode(mode, cols, rows, color);
  if (effective !== 'kitty') return null;
  return {
    mode: 'kitty',
    row: TUI_LOGO_ROW,
    col: TUI_LOGO_COL,
    cols: PIXEL_LOGO_COLS,
    rows: PIXEL_LOGO_ROWS,
  };
}

function buildKittyChunkedSequence(headerParams: string, base64Png: string): string {
  const chunks: string[] = [];
  for (let offset = 0; offset < base64Png.length; offset += KITTY_CHUNK_SIZE) {
    const slice = base64Png.slice(offset, offset + KITTY_CHUNK_SIZE);
    const more = offset + KITTY_CHUNK_SIZE < base64Png.length ? 1 : 0;
    if (offset === 0) {
      chunks.push(`\x1b_G${headerParams},m=${more};${slice}\x1b\\`);
    } else {
      chunks.push(`\x1b_Gm=${more};${slice}\x1b\\`);
    }
  }
  return chunks.join('');
}

export function buildKittyTransmitSequence(base64Png: string = LOGO_PNG_BASE64): string {
  return buildKittyChunkedSequence(`a=t,f=100,t=d,i=${KITTY_IMAGE_ID},q=2`, base64Png);
}

export function buildKittyPlaceSequence(placement: TerminalLogoPlacement): string {
  return `\x1b[${placement.row};${placement.col}H\x1b_Ga=p,i=${KITTY_IMAGE_ID},p=${KITTY_PLACEMENT_ID},c=${placement.cols},r=${placement.rows},C=1,q=2\x1b\\`;
}

export function buildKittyDeletePlacementSequence(): string {
  return `\x1b_Ga=d,d=p,i=${KITTY_IMAGE_ID},p=${KITTY_PLACEMENT_ID},q=2\x1b\\`;
}

export function buildKittyDeleteImageSequence(): string {
  return `\x1b_Ga=d,d=i,i=${KITTY_IMAGE_ID},q=2\x1b\\`;
}

export function renderTuiLogoHeader(input: TuiLogoHeaderInput): string[] {
  const t = getTuiMessages(input.locale ?? 'en');
  const title = `${accent(`${GLYPH.brand} ${APP_NAME}`, input.color)} ${muted(`v${APP_VERSION}`, input.color)}`;
  const subtitle = muted(t.headerSubtitle, input.color);
  const summary = muted(t.vaultSummary(input.accountCount), input.color);

  if (input.mode === 'kitty') {
    const pad = ' '.repeat(PIXEL_LOGO_COLS);
    return [
      `${input.topCorner}  ${pad}  ${title}`,
      `${input.railPrefix}  ${pad}  ${subtitle}`,
      `${input.railPrefix}  ${pad}  ${summary}`,
      `${input.railPrefix}  ${pad}`,
    ];
  }

  const rows = LOGO_HALFBLOCK_ROWS;
  const blank = ' '.repeat(LOGO_HALFBLOCK_WIDTH);
  return [
    `${input.topCorner}  ${rows[0] ?? blank}`,
    `${input.railPrefix}  ${rows[1] ?? blank}  ${title}`,
    `${input.railPrefix}  ${rows[2] ?? blank}  ${subtitle}`,
    `${input.railPrefix}  ${rows[3] ?? blank}  ${summary}`,
    `${input.railPrefix}  ${rows[4] ?? blank}`,
    `${input.railPrefix}  ${rows[5] ?? blank}`,
  ];
}

export function renderDoctorLogoHeader(
  titleLine: string,
  homeLine: string,
  subtitleLine: string,
  mode: TerminalLogoMode,
): string[] | null {
  if (mode === 'none') return null;

  if (mode === 'halfblock') {
    const rows = LOGO_HALFBLOCK_ROWS;
    const blank = ' '.repeat(LOGO_HALFBLOCK_WIDTH);
    return [
      `  ${rows[0] ?? blank}`,
      `  ${rows[1] ?? blank}  ${titleLine}`,
      `  ${rows[2] ?? blank}  ${homeLine}`,
      `  ${rows[3] ?? blank}  ${subtitleLine}`,
      `  ${rows[4] ?? blank}`,
      `  ${rows[5] ?? blank}`,
      '',
    ];
  }

  const textCol = PIXEL_LOGO_COLS + 5;
  const moveCol = `\x1b[${textCol}G`;
  const reserve = '\n'.repeat(PIXEL_LOGO_ROWS);
  const graphicPrefix =
    mode === 'kitty'
      ? `${reserve}\x1b[${PIXEL_LOGO_ROWS}A  ${buildKittyChunkedSequence(`a=T,f=100,t=d,c=${PIXEL_LOGO_COLS},r=${PIXEL_LOGO_ROWS},C=1,q=2`, LOGO_PNG_BASE64)}`
      : `${reserve}\x1b[${PIXEL_LOGO_ROWS}A  \x1b]1337;File=inline=1;width=${PIXEL_LOGO_COLS};height=${PIXEL_LOGO_ROWS};preserveAspectRatio=1:${LOGO_PNG_BASE64}\x07\x1b[${PIXEL_LOGO_ROWS - 1}A`;

  return [
    `${graphicPrefix}${moveCol}${titleLine}`,
    `${moveCol}${homeLine}`,
    `${moveCol}${subtitleLine}`,
    `${moveCol}`,
    '',
  ];
}

export { LOGO_HALFBLOCK_HEIGHT, LOGO_HALFBLOCK_WIDTH };
