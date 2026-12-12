import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import {
  ANTIGRAVITY_KEYRING_ACCOUNT,
  ANTIGRAVITY_KEYRING_SERVICE,
  GO_KEYRING_BASE64_PREFIX,
} from '../../core/constants.ts';
import { createMemoryKeyring } from '../../keyring/memory.ts';
import { createAccountSwitcherService } from '../../service/switcher.ts';
import type { DoctorReport } from '../../types.ts';
import { formatHelpText } from '../format.ts';
import { normalizeCliLocale, resolveCliLocale } from '../i18n.ts';
import { runCli } from '../main.ts';
import { clipAnsiLine, formatRelativeTime, stripAnsi, truncateEnd, visibleLength } from '../ui-tokens.ts';

function makeBlob(email: string): string {
  const json = JSON.stringify({
    token: { access_token: 'at', refresh_token: 'rt', expiry: '2026-12-08T18:00:00Z' },
    auth_method: 'consumer',
    id_token_email: email,
  });
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(json, 'utf8').toString('base64')}`;
}

function createFakeTtyStreams(
  columns: number = 96,
  rows: number = 24,
): {
  stdin: PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (mode: boolean) => void };
  stdout: PassThrough & { isTTY: boolean; columns: number; rows: number };
  readOut: () => string;
  waitForText: (needle: string) => Promise<void>;
} {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
    },
  });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns, rows });
  const chunks: string[] = [];
  const waiters: Array<{ needle: string; resolve: () => void }> = [];
  stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk.toString('utf8'));
    const full = stripAnsi(chunks.join(''));
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i];
      if (w !== undefined && full.includes(w.needle)) {
        waiters.splice(i, 1);
        w.resolve();
      }
    }
  });
  return {
    stdin,
    stdout,
    readOut: () => chunks.join(''),
    waitForText: (needle: string) => {
      if (stripAnsi(chunks.join('')).includes(needle)) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for TUI output: ${needle}`)), 2000);
        waiters.push({
          needle,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        });
      });
    },
  };
}

async function runCliIsolated(
  argv: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly seededEmail?: string } = {},
): Promise<string> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-i18n-'));
  try {
    const keyring = createMemoryKeyring();
    if (options.seededEmail !== undefined) {
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob(options.seededEmail));
    }
    const service = createAccountSwitcherService({
      keyring,
      switchHome: path.join(tmpRoot, 'home'),
      detectProcesses: () => Promise.resolve([]),
      readPassiveQuota: () => null,
      isOfficialCliAvailable: () => false,
    });
    const fakeDoctor: DoctorReport = {
      ok: true,
      platform: 'darwin',
      nodeVersion: 'v24.1.0',
      switchHome: '~/.gemini/agy-switch',
      checks: [{ id: 'keyring-health', severity: 'ok', summary: 'macOS Keychain reachable' }],
    };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const chunks: string[] = [];
    stdout.on('data', (c: Buffer) => chunks.push(c.toString('utf8')));
    const code = await runCli(argv, {
      stdout,
      stderr,
      isTTY: false,
      env: options.env ?? {},
      keyring,
      service,
      runDoctorFn: () => Promise.resolve(fakeDoctor),
    });
    assert.equal(code, 0);
    return chunks.join('');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

void describe('CLI locale normalization and resolution', () => {
  void it('normalizes standard en/zh tags and rejects invalid tags', () => {
    assert.equal(normalizeCliLocale('en'), 'en');
    assert.equal(normalizeCliLocale('en-US'), 'en');
    assert.equal(normalizeCliLocale('zh'), 'zh');
    assert.equal(normalizeCliLocale('zh-CN'), 'zh');
    assert.equal(normalizeCliLocale('zh_CN.UTF-8'), 'zh');
    assert.equal(normalizeCliLocale('zh_Hans'), 'zh');
    assert.equal(normalizeCliLocale('zh-foo'), null);
    assert.equal(normalizeCliLocale('fr'), null);
    assert.equal(normalizeCliLocale(''), null);
  });

  void it('defaults to en when no flag is provided and honors explicit locale', () => {
    assert.equal(resolveCliLocale(undefined), 'en');
    assert.equal(resolveCliLocale('en'), 'en');
    assert.equal(resolveCliLocale('zh'), 'zh');
  });
});

void describe('CJK display width and localized relative time', () => {
  void it('measures East Asian full-width characters as 2 terminal columns and clips without splitting', () => {
    assert.equal(visibleLength('中文'), 4);
    assert.equal(visibleLength('┌  当前  ● work'), 15);
    assert.equal(visibleLength('\x1b[36;1m零网络请求\x1b[0m'), 10);

    const clipped = clipAnsiLine('\x1b[32;1m当前账号已切换完成\x1b[0m', 10);
    assert.ok(visibleLength(clipped) <= 10, `got width ${visibleLength(clipped)}: ${stripAnsi(clipped)}`);
    assert.equal(clipped.endsWith('\x1b[0m'), true);
    assert.equal(stripAnsi(clipped), '当前账号');
    assert.equal(truncateEnd('当前账号已切换', 10), '当前账...');
  });

  void it('formats relative timestamps in English by default and Chinese when zh is selected', () => {
    const nowMs = Date.parse('2026-12-08T10:00:00Z');
    assert.equal(formatRelativeTime('2026-12-08T09:59:40Z', nowMs), 'just now');
    assert.equal(formatRelativeTime('2026-12-08T09:56:00Z', nowMs), '4m ago');
    assert.equal(formatRelativeTime('2026-12-08T09:59:40Z', nowMs, 'zh'), '刚刚');
    assert.equal(formatRelativeTime('2026-12-08T09:56:00Z', nowMs, 'zh'), '4分钟前');
    assert.equal(formatRelativeTime('2026-12-07T19:00:00Z', nowMs, 'zh'), '15小时前');
    assert.equal(formatRelativeTime('2026-12-05T10:00:00Z', nowMs, 'zh'), '3天前');
    assert.equal(formatRelativeTime('2026-11-20T10:00:00Z', nowMs, 'zh'), '11月20日');
  });
});

void describe('CLI language switching', () => {
  void it('keeps English help by default even under Chinese system LANG', async () => {
    const out = await runCliIsolated(['--help'], { env: { LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8' } });
    assert.equal(out.includes('Zero-network OS-keyring account switcher'), true);
    assert.equal(out.includes('--lang'), true);
  });

  void it('renders aligned Chinese help columns when --lang zh is passed', async () => {
    const out = await runCliIsolated(['--help', '--lang', 'zh']);
    assert.equal(out.includes('零网络请求'), true);
    const usageLine = formatHelpText('zh')
      .split('\n')
      .find((line) => line.includes('use <目标>'));
    assert.ok(usageLine !== undefined);
    const descStart = visibleLength(usageLine.slice(0, usageLine.indexOf('切换至已保存账号')));
    assert.equal(descStart, 37);
  });

  void it('renders Chinese list and doctor output while keeping --json contract unchanged', async () => {
    const zhList = await runCliIsolated(['list', '-l', 'zh']);
    assert.equal(zhList.includes('系统钥匙串 Vault 中暂无已保存账号'), true);

    const zhDoctor = await runCliIsolated(['doctor', '--lang=zh']);
    assert.equal(zhDoctor.includes('配置目录:'), true);
    assert.equal(zhDoctor.includes('状态: 健康'), true);

    const zhJson = await runCliIsolated(['list', '--lang', 'zh', '--json']);
    const parsed = JSON.parse(zhJson) as { accounts: unknown[] };
    assert.deepEqual(parsed.accounts, []);
  });
});

void describe('Interactive TUI language switching', () => {
  const launchTui = async (
    argv: readonly string[],
    env: NodeJS.ProcessEnv,
    waitInitial: string,
    waitSaveDrawer: string,
  ): Promise<string> => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tui-i18n-'));
    try {
      const keyring = createMemoryKeyring();
      await keyring.set(ANTIGRAVITY_KEYRING_SERVICE, ANTIGRAVITY_KEYRING_ACCOUNT, makeBlob('alex.work@acme.example'));
      const service = createAccountSwitcherService({
        keyring,
        switchHome: path.join(tmpRoot, 'home'),
        detectProcesses: () => Promise.resolve([]),
        readPassiveQuota: () => null,
        isOfficialCliAvailable: () => false,
      });
      await service.saveCurrentAccount({ alias: 'work' });

      const { stdin, stdout, readOut, waitForText } = createFakeTtyStreams();
      const stderr = new PassThrough();
      const done = runCli(argv, { stdin, stdout, stderr, isTTY: true, env, keyring, service });
      await waitForText(waitInitial);
      stdin.write('s');
      await waitForText(waitSaveDrawer);
      stdin.write('\u001b');
      stdin.write('q');
      const code = await done;
      assert.equal(code, 0);
      return stripAnsi(readOut());
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  };

  void it('launches interactive TUI in English by default even under Chinese system LANG', async () => {
    const out = await launchTui(
      [],
      { LANG: 'zh_CN.UTF-8', TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      'Active',
      'Save <alex.work@acme.example>',
    );
    assert.equal(out.includes('Active'), true);
    assert.equal(out.includes('Save <alex.work@acme.example>'), true);
  });

  void it('launches interactive TUI in Chinese when --lang zh is passed', async () => {
    const out = await launchTui(
      ['--lang', 'zh'],
      { TERM: 'xterm-256color', REDUCED_MOTION: '1' },
      '当前  ● work',
      '保存 <alex.work@acme.example>',
    );
    assert.equal(out.includes('当前  ● work'), true);
    assert.equal(out.includes('保存 <alex.work@acme.example>'), true);
    assert.equal(out.includes('[q] 退出'), true);
  });
});
