import { stripTerminalControlChars } from '../core/guards.ts';
import type { CliLocale } from '../types.ts';

export const GLYPH: {
  readonly brand: string;
  readonly railTop: string;
  readonly rail: string;
  readonly railFocus: string;
  readonly railBranch: string;
  readonly railEnd: string;
  readonly active: string;
  readonly inactive: string;
  readonly pointer: string;
  readonly ok: string;
  readonly warn: string;
  readonly fail: string;
  readonly dot: string;
  readonly arrow: string;
} = {
  brand: '◆',
  railTop: '┌',
  rail: '│',
  railFocus: '│',
  railBranch: '├',
  railEnd: '└',
  active: '●',
  inactive: '○',
  pointer: '›',
  ok: '✓',
  warn: '!',
  fail: '✗',
  dot: '·',
  arrow: '->',
};

export const SPINNER_FRAMES: readonly string[] = ['◐', '◓', '◑', '◒'];

const ESC_CHAR = '\x1b';
const MONTHS: readonly string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function paint(text: string, code: string, color: boolean): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function accent(text: string, color: boolean): string {
  return paint(text, '36;1', color);
}

export function success(text: string, color: boolean): string {
  return paint(text, '32;1', color);
}

export function warning(text: string, color: boolean): string {
  return paint(text, '33;1', color);
}

export function danger(text: string, color: boolean): string {
  return paint(text, '31;1', color);
}

export function muted(text: string, color: boolean): string {
  return paint(text, '2', color);
}

export function strong(text: string, color: boolean): string {
  return paint(text, '1', color);
}

export function stripAnsi(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === ESC_CHAR && text[i + 1] === '[') {
      let j = i + 2;
      while (j < text.length) {
        const ch = text.charCodeAt(j);
        if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)) {
          j += 1;
          break;
        }
        j += 1;
      }
      i = j;
      continue;
    }
    out += text[i] ?? '';
    i += 1;
  }
  return out;
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function charDisplayWidth(cp: number): number {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function visibleLength(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (let i = 0; i < plain.length;) {
    const cp = plain.codePointAt(i);
    if (cp === undefined) break;
    width += charDisplayWidth(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return width;
}

export function padEndVisible(text: string, width: number): string {
  const pad = Math.max(0, width - visibleLength(text));
  return pad > 0 ? `${text}${' '.repeat(pad)}` : text;
}

function takeDisplayWidth(text: string, maxCols: number): string {
  let out = '';
  let width = 0;
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    const w = charDisplayWidth(cp);
    if (width + w > maxCols) break;
    out += text.slice(i, i + step);
    width += w;
    i += step;
  }
  return out;
}

export function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    let line = takeDisplayWidth(rest, width);
    if (line.length === 0) break;
    if (line.length < rest.length && rest[line.length] !== ' ') {
      const space = line.lastIndexOf(' ');
      if (space > 0 && visibleLength(line.slice(0, space)) >= width / 2) line = line.slice(0, space);
    }
    lines.push(line.trimEnd());
    rest = rest.slice(line.length).trimStart();
  }
  return lines;
}

export function truncateEnd(text: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  if (visibleLength(text) <= maxCols) return text;
  if (maxCols <= 3) return takeDisplayWidth(text, maxCols);
  return `${takeDisplayWidth(text, maxCols - 3)}...`;
}

export function clipAnsiLine(line: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  if (visibleLength(line) <= maxCols) return line;
  const target = Math.max(1, maxCols - 1);
  let visible = 0;
  let out = '';
  let i = 0;
  let hadAnsi = false;

  while (i < line.length && visible < target) {
    if (line[i] === '\x1b' && line[i + 1] === '[') {
      const end = line.indexOf('m', i);
      if (end !== -1) {
        out += line.slice(i, end + 1);
        hadAnsi = true;
        i = end + 1;
        continue;
      }
    }
    const cp = line.codePointAt(i);
    if (cp === undefined) break;
    const step = cp > 0xffff ? 2 : 1;
    const width = charDisplayWidth(cp);
    if (visible + width > target) break;
    out += line.slice(i, i + step);
    visible += width;
    i += step;
  }

  return hadAnsi ? `${out}\x1b[0m` : out;
}

export function maskEmail(email: string): string {
  const safe = stripTerminalControlChars(email);
  const at = safe.lastIndexOf('@');
  if (at <= 0 || at === safe.length - 1) return '***';
  const name = Array.from(safe.slice(0, at));
  const prefix = name.slice(0, Math.min(2, name.length - 1)).join('');
  return `${prefix}***${safe.slice(at)}`;
}

export function formatIdentity(alias: string, email: string | null): string {
  const safeAlias = stripTerminalControlChars(alias);
  if (email === null) return safeAlias;
  return `${safeAlias} <${stripTerminalControlChars(email)}>`;
}

interface RelativeTimeFormatter {
  readonly justNow: string;
  readonly minutesAgo: (n: number) => string;
  readonly hoursAgo: (n: number) => string;
  readonly daysAgo: (n: number) => string;
  readonly monthDay: (dt: Date) => string;
}

const RELATIVE_TIME_FORMATTERS: Readonly<Record<CliLocale, RelativeTimeFormatter>> = {
  en: {
    justNow: 'just now',
    minutesAgo: (n) => `${n}m ago`,
    hoursAgo: (n) => `${n}h ago`,
    daysAgo: (n) => `${n}d ago`,
    monthDay: (dt) => `${MONTHS[dt.getUTCMonth()] ?? 'Jan'} ${dt.getUTCDate()}`,
  },
  zh: {
    justNow: '刚刚',
    minutesAgo: (n) => `${n}分钟前`,
    hoursAgo: (n) => `${n}小时前`,
    daysAgo: (n) => `${n}天前`,
    monthDay: (dt) => `${dt.getUTCMonth() + 1}月${dt.getUTCDate()}日`,
  },
};

export function formatRelativeTime(iso: string | null, nowMs: number = Date.now(), locale: CliLocale = 'en'): string {
  if (iso === null) return '-';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return stripTerminalControlChars(iso);
  const fmt = RELATIVE_TIME_FORMATTERS[locale];
  const diffSec = Math.floor((nowMs - parsed) / 1000);
  if (diffSec < 45) return fmt.justNow;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return fmt.minutesAgo(diffMin);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return fmt.hoursAgo(diffHr);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return fmt.daysAgo(diffDay);
  return fmt.monthDay(new Date(parsed));
}
