import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import type { DoctorReport, ListAccountsResult } from '../../types.ts';
import { formatDoctorReport } from '../format.ts';
import { LOGO_HALFBLOCK_ROWS, LOGO_PNG_BASE64 } from '../logo-data.ts';
import {
  LOGO_HALFBLOCK_HEIGHT,
  LOGO_HALFBLOCK_WIDTH,
  PIXEL_LOGO_COLS,
  PIXEL_LOGO_ROWS,
  buildKittyPlaceSequence,
  buildKittyTransmitSequence,
  detectTerminalLogoMode,
  resolveEffectiveTuiLogoMode,
  resolveTuiLogoPlacement,
} from '../logo.ts';
import { createTerminalSurface } from '../motion.ts';
import { getTuiLogoPlacement, renderTuiFrame } from '../tui-view.ts';
import type { TuiViewState } from '../tui-view.ts';
import { stripAnsi, visibleLength } from '../ui-tokens.ts';

function makeEmptyTuiState(): TuiViewState {
  const list: ListAccountsResult = {
    accounts: [],
    previousAccountId: null,
    status: {
      signedIn: false,
      credential: null,
      matchedAccount: null,
      unsaved: false,
      tokenDrifted: false,
    },
  };
  return {
    list,
    runningProcesses: [],
    cursor: 0,
    mode: { kind: 'idle' },
    toast: null,
    spinnerFrame: 0,
    reducedMotion: false,
    settledAccountId: null,
    undoAlias: null,
    suggestedSaveAlias: null,
  };
}

function makeDoctorReport(): DoctorReport {
  return {
    ok: true,
    platform: 'darwin',
    nodeVersion: 'v22.20.0',
    switchHome: '/tmp/agy-switch-test',
    checks: [{ id: 'keyring', severity: 'ok', summary: 'OS keyring reachable' }],
  };
}

void describe('terminal logo capability detection and assets', () => {
  void it('detects kitty, iterm2, halfblock fallback, and disables on non-color or CI', () => {
    assert.equal(detectTerminalLogoMode({ color: false, env: { TERM_PROGRAM: 'ghostty' } }), 'none');
    assert.equal(detectTerminalLogoMode({ color: true, env: { TERM: 'dumb', TERM_PROGRAM: 'ghostty' } }), 'none');
    assert.equal(detectTerminalLogoMode({ color: true, env: { CI: 'true', TERM_PROGRAM: 'ghostty' } }), 'none');
    assert.equal(detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'ghostty' } }), 'kitty');
    assert.equal(detectTerminalLogoMode({ color: true, env: { KITTY_WINDOW_ID: '1' } }), 'kitty');
    assert.equal(detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'WezTerm' } }), 'kitty');
    assert.equal(detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'iTerm.app' } }), 'iterm2');
    assert.equal(
      detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'ghostty', TMUX: '/tmp/tmux-1/default,1,0' } }),
      'halfblock',
    );
    assert.equal(
      detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'vscode', COLORTERM: 'truecolor' } }),
      'halfblock',
    );
    assert.equal(detectTerminalLogoMode({ color: true, env: { TERM_PROGRAM: 'Apple_Terminal' } }), 'none');
  });

  void it('ships valid embedded PNG data and exact 6x12 half-block rows', () => {
    const raw = Buffer.from(LOGO_PNG_BASE64, 'base64');
    assert.deepEqual([...raw.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(LOGO_HALFBLOCK_ROWS.length, LOGO_HALFBLOCK_HEIGHT);
    for (const row of LOGO_HALFBLOCK_ROWS) {
      assert.equal(visibleLength(row), LOGO_HALFBLOCK_WIDTH);
    }
  });

  void it('chunks Kitty transmit payloads cleanly with quiet mode and cursor-preserving placement', () => {
    const tx = buildKittyTransmitSequence();
    assert.equal(tx.startsWith('\x1b_Ga=t,f=100,t=d,i=42,q=2,m=1;'), true);
    assert.equal(tx.includes('\x1b_Gm=0;'), true);
    const place = buildKittyPlaceSequence({ mode: 'kitty', row: 1, col: 4, cols: 8, rows: 4 });
    assert.equal(place, '\x1b[1;4H\x1b_Ga=p,i=42,p=1,c=8,r=4,C=1,q=2\x1b\\');
  });

  void it('collapses TUI logo on narrow or short viewports and downgrades iterm2 in redrawing TUI', () => {
    assert.equal(resolveEffectiveTuiLogoMode('kitty', 88, 24, true), 'kitty');
    assert.equal(resolveEffectiveTuiLogoMode('kitty', 50, 24, true), 'none');
    assert.equal(resolveEffectiveTuiLogoMode('kitty', 88, 16, true), 'none');
    assert.equal(resolveEffectiveTuiLogoMode('iterm2', 88, 24, true), 'halfblock');
    assert.equal(resolveEffectiveTuiLogoMode('iterm2', 88, 18, true), 'none');
    assert.deepEqual(resolveTuiLogoPlacement('kitty', 88, 24, true), {
      mode: 'kitty',
      row: 1,
      col: 4,
      cols: PIXEL_LOGO_COLS,
      rows: PIXEL_LOGO_ROWS,
    });
    assert.equal(resolveTuiLogoPlacement('halfblock', 88, 24, true), null);
  });
});

void describe('TerminalSurface Kitty graphic lifecycle and view integration', () => {
  void it('uploads Kitty image once, reuses placement on repaint, hides on null, and deletes on leave', () => {
    const stream = new PassThrough();
    const writes: string[] = [];
    stream.on('data', (chunk: Buffer) => writes.push(chunk.toString('utf8')));

    const surface = createTerminalSurface(stream, { useAltScreen: true });
    const placement = { mode: 'kitty' as const, row: 1, col: 4, cols: 8, rows: 4 };
    surface.enter();
    surface.paint(['header'], placement);
    surface.paint(['header'], placement);
    surface.paint(['header updated'], placement);
    surface.paint(['narrow header'], null);
    surface.leave();

    assert.equal(writes.length, 5);
    assert.equal(writes[1]?.includes('a=t,f=100'), true);
    assert.equal(writes[1]?.includes('a=p,i=42,p=1'), true);
    assert.equal(writes[2]?.includes('a=t,f=100'), false);
    assert.equal(writes[2]?.includes('a=p,i=42,p=1'), true);
    assert.equal(writes[3]?.includes('a=d,d=p,i=42,p=1,q=2'), true);
    assert.equal(writes[4]?.includes('a=d,d=i,i=42,q=2'), true);
  });

  void it('renders TUI frames cleanly with kitty spacer and halfblock logo within viewport width', () => {
    const state = makeEmptyTuiState();
    const kittyViewport = { columns: 72, rows: 24, color: true, logoMode: 'kitty' as const };
    const kittyLines = renderTuiFrame(state, kittyViewport);
    assert.notEqual(getTuiLogoPlacement(kittyViewport), null);
    assert.equal(stripAnsi(kittyLines[0] ?? '').startsWith(`┌${' '.repeat(12)}◆ agy-switch`), true);
    for (const line of kittyLines) {
      assert.ok(visibleLength(line) <= 72);
    }

    const hbLines = renderTuiFrame(state, { columns: 64, rows: 24, color: true, logoMode: 'halfblock' });
    assert.equal(hbLines[0]?.includes('\x1b[38;2;'), true);
    for (const line of hbLines) {
      assert.ok(visibleLength(line) <= 64);
    }
  });

  void it('renders doctor logo headers for kitty, iterm2, and halfblock while keeping default text clean', () => {
    const report = makeDoctorReport();
    const plain = formatDoctorReport(report, { color: false });
    assert.equal(plain.includes('\x1b_G'), false);
    assert.equal(plain.includes('1337;File='), false);

    const kittyDoc = formatDoctorReport(report, { color: true, logoMode: 'kitty' });
    assert.equal(kittyDoc.includes('\x1b_Ga=T,f=100,t=d,c=8,r=4,C=1,q=2'), true);

    const itermDoc = formatDoctorReport(report, { color: true, logoMode: 'iterm2' });
    assert.equal(itermDoc.includes('\x1b]1337;File=inline=1;width=8;height=4;preserveAspectRatio=1:'), true);

    const hbDoc = formatDoctorReport(report, { color: true, logoMode: 'halfblock' });
    assert.equal(hbDoc.includes('\x1b[38;2;'), true);
    assert.equal(hbDoc.includes('agy-switch doctor'), true);
  });
});
