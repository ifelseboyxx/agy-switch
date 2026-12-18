import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseCliArgs } from '../args.ts';

void describe('parseCliArgs', () => {
  void it('defaults to tui when invoked with no arguments', () => {
    const parsed = parseCliArgs([]);
    assert.equal(parsed.command, 'tui');
    assert.equal(parsed.json, false);
    assert.equal(parsed.force, false);
  });

  void it('parses subcommand aliases and boolean/value flags', () => {
    const parsed = parseCliArgs(['switch', 'work', '--force', '--restart-app', '--restart-server', '--json']);
    assert.equal(parsed.command, 'use');
    assert.deepEqual(parsed.positionals, ['work']);
    assert.equal(parsed.force, true);
    assert.equal(parsed.restartApp, true);
    assert.equal(parsed.restartServer, true);
    assert.equal(parsed.json, true);

    const saved = parseCliArgs(['save', '--alias=personal']);
    assert.equal(saved.command, 'save');
    assert.equal(saved.alias, 'personal');
  });

  void it('parses "-" shortcut for switching back to previous account', () => {
    const bareDash = parseCliArgs(['-']);
    assert.equal(bareDash.command, 'use');
    assert.deepEqual(bareDash.positionals, ['-']);

    const useDash = parseCliArgs(['use', '-', '--restart-app']);
    assert.equal(useDash.command, 'use');
    assert.deepEqual(useDash.positionals, ['-']);
    assert.equal(useDash.restartApp, true);
  });

  void it('parses quota subcommand aliases and --quota flag', () => {
    const quotaCmd = parseCliArgs(['usage', '--json']);
    assert.equal(quotaCmd.command, 'quota');
    assert.equal(quotaCmd.json, true);

    const currentWithQuota = parseCliArgs(['current', '--quota']);
    assert.equal(currentWithQuota.command, 'current');
    assert.equal(currentWithQuota.quota, true);

    const useWithQuota = parseCliArgs(['use', 'work', '--quota']);
    assert.equal(useWithQuota.command, 'use');
    assert.equal(useWithQuota.quota, true);
  });

  void it('parses --lang / -l flags with case-insensitive en/zh normalization', () => {
    assert.equal(parseCliArgs([]).lang, undefined);
    assert.equal(parseCliArgs(['--lang', 'zh']).lang, 'zh');
    assert.equal(parseCliArgs(['-l', 'zh-CN']).lang, 'zh');
    assert.equal(parseCliArgs(['--lang=zh_CN']).lang, 'zh');
    assert.equal(parseCliArgs(['--lang=EN']).lang, 'en');
    assert.equal(parseCliArgs(['--lang', 'en-US', 'list']).command, 'list');
    assert.equal(parseCliArgs(['--lang', 'en-US', 'list']).lang, 'en');
  });

  void it('rejects missing or unsupported --lang values', () => {
    assert.throws(() => parseCliArgs(['--lang']), /requires a value/);
    assert.throws(() => parseCliArgs(['--lang=']), /requires a non-empty value/);
    assert.throws(() => parseCliArgs(['--lang', 'fr']), /Unsupported language/);
    assert.throws(() => parseCliArgs(['--lang', 'zh-foo']), /Unsupported language/);
  });

  void it('rejects unknown flags and commands', () => {
    assert.throws(() => parseCliArgs(['--nonexistent']), /Unknown flag/);
    assert.throws(() => parseCliArgs(['unknown-cmd']), /Unknown command/);
    assert.throws(() => parseCliArgs(['save', '--alias']), /requires a value/);
  });
});
