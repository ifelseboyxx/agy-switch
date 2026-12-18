import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import type { AccountRecord, ListAccountsResult } from '../../types.ts';
import { createTerminalSurface, isReducedMotion } from '../motion.ts';
import { renderTuiFrame } from '../tui-view.ts';
import type { TuiViewState } from '../tui-view.ts';
import { stripAnsi, visibleLength } from '../ui-tokens.ts';

function makeAccount(alias: string, email: string, lastSwitchedAt: string | null): AccountRecord {
  return {
    id: `email:${email}`,
    alias,
    email,
    authMethod: 'consumer',
    tokenFingerprint: `fp-${alias}`,
    payloadFingerprint: `pf-${alias}`,
    savedAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    lastSwitchedAt,
  };
}

function makeBaseState(overrides: Partial<TuiViewState> = {}): TuiViewState {
  const work = makeAccount('work', 'alice.work@company.com', '2026-12-08T09:42:00Z');
  const personal = makeAccount('personal', 'alice.dev@gmail.com', '2026-12-07T18:15:00Z');
  const list: ListAccountsResult = {
    accounts: [work, personal],
    previousAccountId: personal.id,
    status: {
      signedIn: true,
      credential: {
        format: 'go-keyring-base64',
        email: work.email,
        authMethod: 'consumer',
        expiryMs: null,
        hasRefreshToken: true,
        tokenFingerprint: work.tokenFingerprint,
        payloadFingerprint: work.payloadFingerprint,
      },
      matchedAccount: work,
      unsaved: false,
      tokenDrifted: false,
    },
  };
  return {
    list,
    runningProcesses: [],
    cursor: 1,
    mode: { kind: 'idle' },
    toast: null,
    spinnerFrame: 0,
    reducedMotion: false,
    settledAccountId: null,
    undoAlias: null,
    suggestedSaveAlias: null,
    nowMs: Date.parse('2026-12-08T09:46:00Z'),
    ...overrides,
  };
}

void describe('TUI view progressive disclosure & responsive rendering', () => {
  void it('hides running-process notice, Save hint, Undo hint, and quota chrome when irrelevant', () => {
    const lines = renderTuiFrame(makeBaseState(), { columns: 88, rows: 24, color: false });
    const text = lines.join('\n');
    assert.equal(text.includes('Notice'), false);
    assert.equal(text.includes('Quota'), false);
    assert.equal(text.includes('[g] Quota'), false);
    assert.equal(text.includes('[s] Save'), false);
    assert.equal(text.includes('[u] Undo'), false);
    assert.equal(text.includes('[Enter] Switch'), true);
  });

  void it('renders active quota strip, per-account quota badges with offline reset, and non-blocking refresh state', () => {
    const base = makeBaseState({ canRefreshQuota: true });
    const work = base.list.accounts[0]!;
    const personal = base.list.accounts[1]!;
    const workWithQuota: AccountRecord = {
      ...work,
      lastQuota: {
        capturedAt: '2026-12-08T09:44:00Z',
        source: 'agy-hud',
        buckets: [
          {
            id: 'gemini-5h',
            remainingFraction: 0.67,
            resetTimeIso: '2026-12-08T13:29:00Z',
            resetTimeSec: Date.parse('2026-12-08T13:29:00Z') / 1000,
          },
          {
            id: 'gemini-weekly',
            remainingFraction: 0.92,
            resetTimeIso: '2026-12-15T05:00:00Z',
            resetTimeSec: Date.parse('2026-12-15T05:00:00Z') / 1000,
          },
        ],
      },
    };
    const personalExpired: AccountRecord = {
      ...personal,
      lastQuota: {
        capturedAt: '2026-12-07T18:00:00Z',
        source: 'agy-usage',
        buckets: [
          {
            id: 'gemini-5h',
            remainingFraction: 0.12,
            resetTimeIso: '2026-12-07T23:00:00Z',
            resetTimeSec: Date.parse('2026-12-07T23:00:00Z') / 1000,
          },
        ],
      },
    };
    const state: TuiViewState = {
      ...base,
      list: {
        ...base.list,
        accounts: [workWithQuota, personalExpired],
        status: { ...base.list.status, matchedAccount: workWithQuota },
      },
    };

    const wide = renderTuiFrame(state, { columns: 102, rows: 24, color: false }).join('\n');
    assert.equal(wide.includes('Quota'), true);
    assert.equal(wide.includes('Gemini 5h 67% (3h43m)'), true);
    assert.equal(wide.includes('100% (reset)'), true);
    assert.equal(wide.includes('[g] Quota'), true);

    const refreshing = renderTuiFrame(
      { ...state, quotaRefreshing: true },
      { columns: 92, rows: 24, color: false },
    ).join('\n');
    assert.equal(refreshing.includes('Refreshing via official agy usage'), true);
    assert.equal(refreshing.includes('[Esc] Cancel quota'), true);

    const narrow = renderTuiFrame(state, { columns: 46, rows: 24, color: true });
    for (const line of narrow) {
      assert.ok(visibleLength(line) <= 46, `Expected <= 46 cols, got ${visibleLength(line)}: ${stripAnsi(line)}`);
    }
  });

  void it('surfaces Undo, running-process notice, and settled highlight only when relevant', () => {
    const state = makeBaseState({
      cursor: 0,
      undoAlias: 'personal',
      settledAccountId: 'email:alice.work@company.com',
      runningProcesses: [{ pid: 99, kind: 'antigravity-app', command: 'Antigravity' }],
    });
    const text = renderTuiFrame(state, { columns: 92, rows: 24, color: false }).join('\n');
    assert.equal(text.includes('Antigravity.app running'), true);
    assert.equal(text.includes('[u] Switch back to personal'), true);
    assert.equal(text.includes('✓ active'), true);
    assert.equal(text.includes('[Enter] Switch'), false);
  });

  void it('clips every rendered line cleanly within narrow terminal widths without wrapping', () => {
    const state = makeBaseState({
      mode: {
        kind: 'confirm-switch-running',
        expectedActiveFingerprint: null,
        target: makeAccount('personal', 'alice.dev@gmail.com', null),
        processes: [{ pid: 99, kind: 'antigravity-app', command: 'Antigravity' }],
        autoSaveUnsaved: false,
      },
    });
    const lines = renderTuiFrame(state, { columns: 44, rows: 24, color: true });
    for (const line of lines) {
      assert.ok(visibleLength(line) <= 44, `Expected <= 44 cols, got ${visibleLength(line)}: ${stripAnsi(line)}`);
    }
  });

  void it('renders destructive remove drawer requiring explicit [y] rather than Enter', () => {
    const target = makeAccount('personal', 'alice.dev@gmail.com', null);
    const text = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target } }), {
      columns: 88,
      rows: 24,
      color: false,
    }).join('\n');
    assert.equal(text.includes('[y] Remove'), true);
    assert.equal(text.includes('[n / Esc] Keep'), true);
    assert.equal(text.includes('[Enter]'), false);
  });

  void it('renders Chinese TUI header, status strip, quota, and footer with ASCII hotkeys when locale is zh', () => {
    const base = makeBaseState({
      canRefreshQuota: true,
      undoAlias: 'personal',
      settledAccountId: 'email:alice.work@company.com',
      runningProcesses: [{ pid: 99, kind: 'antigravity-app', command: 'Antigravity' }],
    });
    const work = base.list.accounts[0]!;
    const personal = base.list.accounts[1]!;
    const workWithQuota: AccountRecord = {
      ...work,
      lastQuota: {
        capturedAt: '2026-12-08T09:44:00Z',
        source: 'agy-hud',
        buckets: [
          {
            id: 'gemini-5h',
            remainingFraction: 0.67,
            resetTimeIso: '2026-12-08T13:29:00Z',
            resetTimeSec: Date.parse('2026-12-08T13:29:00Z') / 1000,
          },
        ],
      },
    };
    const personalExpired: AccountRecord = {
      ...personal,
      lastQuota: {
        capturedAt: '2026-12-07T18:00:00Z',
        source: 'agy-usage',
        buckets: [
          {
            id: 'gemini-5h',
            remainingFraction: 0.12,
            resetTimeIso: '2026-12-07T23:00:00Z',
            resetTimeSec: Date.parse('2026-12-07T23:00:00Z') / 1000,
          },
        ],
      },
    };
    const state: TuiViewState = {
      ...base,
      list: {
        ...base.list,
        accounts: [workWithQuota, personalExpired],
        status: { ...base.list.status, matchedAccount: workWithQuota },
      },
    };

    const zhWide = renderTuiFrame(state, {
      columns: 108,
      rows: 24,
      color: true,
      logoMode: 'kitty',
      locale: 'zh',
    })
      .map(stripAnsi)
      .join('\n');
    assert.equal(zhWide.includes('零网络请求 · 系统原生钥匙串'), true);
    assert.equal(zhWide.includes('2 个已保存账号 · 本地隔离'), true);
    assert.equal(zhWide.includes('当前  ● work'), true);
    assert.equal(zhWide.includes('· 已保存'), true);
    assert.equal(zhWide.includes('提示  ! Antigravity.app 运行中'), true);
    assert.equal(zhWide.includes('额度  Gemini 5h 67% (3h43m)'), true);
    assert.equal(zhWide.includes('100% (已重置)'), true);
    assert.equal(zhWide.includes('✓ 当前活跃'), true);
    assert.equal(zhWide.includes('[↑↓/1-9] 移动'), true);
    assert.equal(zhWide.includes('[Enter] 切换'), true);
    assert.equal(zhWide.includes('[g] 额度'), true);
    assert.equal(zhWide.includes('[u] 切回 personal'), true);
    assert.equal(zhWide.includes('[q] 退出'), true);
  });

  void it('renders Chinese destructive remove drawer requiring explicit [y] rather than Enter', () => {
    const personal = makeAccount('personal', 'alice.dev@gmail.com', null);
    const removeZh = renderTuiFrame(makeBaseState({ mode: { kind: 'confirm-remove', target: personal } }), {
      columns: 88,
      rows: 24,
      color: false,
      locale: 'zh',
    }).join('\n');
    assert.equal(removeZh.includes('[y] 删除'), true);
    assert.equal(removeZh.includes('[n / Esc] 保留'), true);
    assert.equal(removeZh.includes('[Enter]'), false);
  });

  void it('clips narrow Chinese TUI lines strictly within CJK display width', () => {
    const personal = makeAccount('personal', 'alice.dev@gmail.com', null);
    const narrowZh = renderTuiFrame(
      makeBaseState({
        mode: {
          kind: 'confirm-switch-running',
          expectedActiveFingerprint: null,
          target: personal,
          processes: [{ pid: 99, kind: 'antigravity-app', command: 'Antigravity' }],
          autoSaveUnsaved: false,
        },
      }),
      { columns: 44, rows: 24, color: true, locale: 'zh' },
    );
    for (const line of narrowZh) {
      assert.ok(visibleLength(line) <= 44, `Expected <= 44 cols, got ${visibleLength(line)}: ${stripAnsi(line)}`);
    }
  });

  void it('renders agy-server idle/activeTurns status and confirmation hints in English and Chinese within narrow widths', () => {
    const personal = makeAccount('personal', 'alice.dev@gmail.com', null);

    const enIdle = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
      }),
      { columns: 88, rows: 24, color: false, locale: 'en' },
    ).join('\n');
    assert.equal(enIdle.includes('agy server running'), true);
    assert.equal(enIdle.includes('active turn'), false);

    const enBusy = renderTuiFrame(
      makeBaseState({
        runningProcesses: [
          { pid: 99, kind: 'antigravity-app', command: 'Antigravity' },
          { pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 2 },
        ],
      }),
      { columns: 100, rows: 24, color: false, locale: 'en' },
    ).join('\n');
    assert.equal(enBusy.includes('Antigravity.app & agy server (2 active turns) running'), true);

    const zhBusy = renderTuiFrame(
      makeBaseState({
        runningProcesses: [{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 2 }],
      }),
      { columns: 88, rows: 24, color: false, locale: 'zh' },
    ).join('\n');
    assert.equal(zhBusy.includes('agy server (2 个活跃轮次) 运行中'), true);

    for (const locale of ['en', 'zh'] as const) {
      const confirmState = makeBaseState({
        mode: {
          kind: 'confirm-switch-running',
          expectedActiveFingerprint: null,
          target: personal,
          processes: [{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 1 }],
          autoSaveUnsaved: false,
        },
      });
      const wideText = renderTuiFrame(confirmState, { columns: 96, rows: 24, color: false, locale }).join('\n');
      assert.match(
        wideText,
        locale === 'zh' ? /后台 agy server.*停止或重启/s : /background agy server.*stopped\/restarted/s,
      );

      const narrow = renderTuiFrame(confirmState, { columns: 44, rows: 24, color: true, locale });
      for (const line of narrow) {
        assert.ok(visibleLength(line) <= 44, `Expected <= 44 cols, got ${visibleLength(line)}: ${stripAnsi(line)}`);
      }
      assert.match(wideText, locale === 'zh' ? /\[Enter\] 仅切换/ : /\[Enter\] Switch only/);

      const idleServerConfirm = makeBaseState({
        mode: {
          kind: 'confirm-switch-running',
          expectedActiveFingerprint: null,
          target: personal,
          processes: [{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 }],
          autoSaveUnsaved: false,
        },
      });
      const idleServerText = renderTuiFrame(idleServerConfirm, { columns: 96, rows: 24, color: false, locale }).join(
        '\n',
      );
      assert.match(idleServerText, locale === 'zh' ? /\[Enter\] 切换并重启服务/ : /\[Enter\] Switch & restart server/);

      const bothConfirm = makeBaseState({
        mode: {
          kind: 'confirm-switch-running',
          expectedActiveFingerprint: null,
          target: personal,
          processes: [
            { pid: 99, kind: 'antigravity-app', command: 'Antigravity' },
            { pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy', activeTurns: 0 },
          ],
          autoSaveUnsaved: false,
        },
      });
      const bothText = renderTuiFrame(bothConfirm, { columns: 96, rows: 24, color: false, locale }).join('\n');
      assert.match(
        bothText,
        locale === 'zh' ? /\[Enter\] 切换并重启 App 与服务/ : /\[Enter\] Switch & restart App\/server/,
      );

      const unknownTurnsConfirm = makeBaseState({
        mode: {
          kind: 'confirm-switch-running',
          expectedActiveFingerprint: null,
          target: personal,
          processes: [{ pid: 4321, kind: 'agy-server', command: '/usr/local/bin/agy' }],
          autoSaveUnsaved: false,
        },
      });
      const unknownTurnsText = renderTuiFrame(unknownTurnsConfirm, {
        columns: 96,
        rows: 24,
        color: false,
        locale,
      }).join('\n');
      assert.match(unknownTurnsText, locale === 'zh' ? /\[Enter\] 仅切换/ : /\[Enter\] Switch only/);
    }

    const guidedEn = renderTuiFrame(
      makeBaseState({
        mode: { kind: 'guided-add', previousLabel: 'work', autoSavedAlias: null, statusHint: null },
      }),
      { columns: 88, rows: 24, color: false, locale: 'en' },
    ).join('\n');
    assert.equal(guidedEn.includes('agy login'), true);
    const guidedZh = renderTuiFrame(
      makeBaseState({
        mode: { kind: 'guided-add', previousLabel: 'work', autoSavedAlias: null, statusHint: null },
      }),
      { columns: 88, rows: 24, color: false, locale: 'zh' },
    ).join('\n');
    assert.equal(guidedZh.includes('agy login'), true);
  });
});

void describe('TerminalSurface & reduced motion', () => {
  void it('uses alternate screen, DEC 2026 synchronized output, and skips duplicate frames', () => {
    const stream = new PassThrough();
    const writes: string[] = [];
    stream.on('data', (chunk: Buffer) => writes.push(chunk.toString('utf8')));

    const surface = createTerminalSurface(stream, { useAltScreen: true });
    surface.enter();
    surface.paint(['line 1', 'line 2']);
    surface.paint(['line 1', 'line 2']);
    surface.leave();

    assert.equal(writes.length, 3);
    assert.equal(writes[0]?.includes('\x1b[?1049h'), true);
    assert.equal(writes[1]?.includes('\x1b[?2026h'), true);
    assert.equal(writes[1]?.includes('\x1b[?2026l'), true);
    assert.equal(writes[1]?.includes('\x1b[2J'), false);
    assert.equal(writes[2]?.includes('\x1b[?1049l'), true);
    assert.equal(writes[2]?.includes('\x1b[?25h'), true);
  });

  void it('respects REDUCED_MOTION, CI, TERM=dumb, and --no-color', () => {
    assert.equal(isReducedMotion({ REDUCED_MOTION: '1' }, true), true);
    assert.equal(isReducedMotion({ AGY_SWITCH_REDUCED_MOTION: '1' }, true), true);
    assert.equal(isReducedMotion({ CI: 'true' }, true), true);
    assert.equal(isReducedMotion({ TERM: 'dumb' }, true), true);
    assert.equal(isReducedMotion({}, false), true);
    assert.equal(isReducedMotion({}, true), false);
  });
});
