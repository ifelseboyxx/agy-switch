import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'oxc-parser';

import { extractReleaseNotes, formatInstallHeader, updateChangelogContent } from '../scripts/lib/release-changelog.mts';
import {
  findPreviousReleaseTag,
  isHighestStableTag,
  isStrictSemverTag,
  replaceTopLevelJsonVersion,
  resolveNextVersion,
} from '../scripts/lib/release-version.mts';
import { runReleaseCli } from '../scripts/release.mts';
import { parsePeeledRemoteTagCommit, resolveRemoteReleaseMeta } from '../scripts/verify-release-ref.mts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

void describe('release tooling', () => {
  void it('validates strict single-segment semver tags and computes release ordering', () => {
    assert.equal(isStrictSemverTag('v0.1.0'), true);
    assert.equal(isStrictSemverTag('v0.2.0-rc.1'), true);
    assert.equal(isStrictSemverTag('v0.1.0+build.1'), false);
    assert.equal(isStrictSemverTag('release/v0.1.0'), false);

    assert.equal(resolveNextVersion('0.1.0', 'patch'), '0.1.1');
    assert.equal(resolveNextVersion('0.1.0', 'minor'), '0.2.0');
    assert.equal(resolveNextVersion('0.1.0', 'prerelease', 'rc'), '0.1.1-rc.1');
    assert.equal(resolveNextVersion('0.1.1-rc.1', 'prerelease'), '0.1.1-rc.2');
    assert.equal(resolveNextVersion('0.1.1-rc.2', 'patch'), '0.1.1');

    const tags = ['v0.1.0', 'v0.2.0-rc.1', 'v0.2.0'];
    assert.equal(findPreviousReleaseTag('v0.2.0', tags), 'v0.1.0');
    assert.equal(findPreviousReleaseTag('v0.2.0-rc.2', tags), 'v0.2.0-rc.1');
    assert.equal(isHighestStableTag('v0.2.0', tags), true);
    assert.equal(isHighestStableTag('v0.1.0', tags), false);
    assert.equal(isHighestStableTag('v0.3.0-rc.1', tags), false);
  });

  void it('updates only top-level package version while preserving JSON formatting', () => {
    const raw = '{\n  "name": "agy-switch",\n  "version": "0.1.0",\n  "nested": { "version": "9.9.9" }\n}\n';
    const next = replaceTopLevelJsonVersion(raw, '0.1.1');
    assert.equal(next.includes('"version": "0.1.1"'), true);
    assert.equal(next.includes('"nested": { "version": "9.9.9" }'), true);
  });

  void it('extracts validated v0.1.0 notes from root CHANGELOG.md with install header', () => {
    const chunks: string[] = [];
    const errors: string[] = [];
    const code = runReleaseCli(['notes', 'v0.1.0', '--with-install-header', '--prev-tag', ''], {
      rootDir: ROOT_DIR,
      stdout: {
        write: (s: string) => {
          chunks.push(s);
          return true;
        },
      },
      stderr: {
        write: (s: string) => {
          errors.push(s);
          return true;
        },
      },
    });
    assert.equal(code, 0, errors.join(''));
    const output = chunks.join('');
    assert.equal(output.includes('## Install or Upgrade (Zero-Build)'), true);
    assert.equal(output.includes('brew install ifelseboyxx/tap/agy-switch'), true);
    assert.equal(output.includes('brew tap ifelseboyxx/agy-switch'), false);
    assert.equal(output.includes('--version v0.1.0'), true);
    assert.equal(output.includes('### Highlights'), true);
    assert.equal(output.includes('agy-switch.mjs'), true);
  });

  void it('omits the stable-only Homebrew command from prerelease notes', () => {
    assert.match(formatInstallHeader('v0.2.0'), /brew install/);
    const prerelease = formatInstallHeader('v0.2.0-rc.1');
    assert.doesNotMatch(prerelease, /brew install/);
    assert.match(prerelease, /--version v0\.2\.0-rc\.1/);
  });

  void it('rejects TODO placeholders and pictographic emoji during strict release note extraction', () => {
    const valid = updateChangelogContent(null, {
      tag: 'v0.1.0',
      dateIso: '2026-12-08',
      commits: [],
      prevTag: null,
    });
    assert.equal(extractReleaseNotes(valid, 'v0.1.0', null).includes('### Highlights'), true);

    const withTodo = `${fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf8')}\n<!-- TODO: pending -->\n`;
    assert.throws(() => extractReleaseNotes(withTodo, 'v0.1.0', null), /TODO/);

    const withEmoji = valid.replace('First official public release', 'First official \u{1F680} public release');
    assert.throws(() => extractReleaseNotes(withEmoji, 'v0.1.0', null), /emoji/i);
  });

  void it('peels remote tag commits and computes latest/prev release metadata consistently', () => {
    const tagObjSha = '1'.repeat(40);
    const commitSha = 'a'.repeat(40);
    const otherSha = 'b'.repeat(40);

    const annotatedLsRemote = `${tagObjSha}\trefs/tags/v0.1.1\n${commitSha}\trefs/tags/v0.1.1^{}\n`;
    const lightweightLsRemote = `${commitSha}\trefs/tags/v0.1.1\n`;

    assert.equal(parsePeeledRemoteTagCommit(annotatedLsRemote, 'v0.1.1'), commitSha);
    assert.equal(parsePeeledRemoteTagCommit(lightweightLsRemote, 'v0.1.1'), commitSha);
    assert.equal(parsePeeledRemoteTagCommit('', 'v0.1.1'), null);

    // Positive control: matching peeled commit resolves metadata cleanly.
    const latestMeta = resolveRemoteReleaseMeta({
      tag: 'v0.1.1',
      verifiedCommit: commitSha,
      tagLsRemoteOutput: annotatedLsRemote,
      remoteTags: ['v0.1.0', 'v0.1.1', 'v0.2.0-rc.1'],
    });
    assert.deepEqual(latestMeta, { prevTag: 'v0.1.0', isPrerelease: false, isLatest: true });

    const nonLatestMeta = resolveRemoteReleaseMeta({
      tag: 'v0.1.1',
      verifiedCommit: commitSha,
      tagLsRemoteOutput: lightweightLsRemote,
      remoteTags: ['v0.1.0', 'v0.1.1', 'v0.2.0'],
    });
    assert.deepEqual(nonLatestMeta, { prevTag: 'v0.1.0', isPrerelease: false, isLatest: false });

    // Refusals: mismatched commit or missing tag must throw.
    assert.throws(
      () =>
        resolveRemoteReleaseMeta({
          tag: 'v0.1.1',
          verifiedCommit: otherSha,
          tagLsRemoteOutput: annotatedLsRemote,
          remoteTags: ['v0.1.1'],
        }),
      /expected/i,
    );
    assert.throws(
      () =>
        resolveRemoteReleaseMeta({
          tag: 'v0.1.1',
          verifiedCommit: commitSha,
          tagLsRemoteOutput: '',
          remoteTags: ['v0.1.1'],
        }),
      /missing/i,
    );
  });

  void it('keeps release scripts import graph free of third-party node_modules dependencies', () => {
    const queue = [
      path.join(ROOT_DIR, 'scripts', 'release.mts'),
      path.join(ROOT_DIR, 'scripts', 'sync-homebrew-tap.mts'),
      path.join(ROOT_DIR, 'scripts', 'verify-release-ref.mts'),
    ];
    const visited = new Set<string>();
    const thirdParty: string[] = [];

    while (queue.length > 0) {
      const current = queue.pop();
      if (current === undefined || visited.has(current)) continue;
      visited.add(current);
      const parsed = parseSync(current, fs.readFileSync(current, 'utf8'));
      const specs = [
        ...parsed.module.staticImports.map((imp) => imp.moduleRequest.value),
        ...parsed.module.staticExports
          .flatMap((exp) => exp.entries)
          .map((entry) => entry.moduleRequest?.value)
          .filter((v): v is string => typeof v === 'string'),
      ];
      for (const spec of specs) {
        if (spec.startsWith('node:')) continue;
        if (spec.startsWith('./') || spec.startsWith('../')) {
          queue.push(path.resolve(path.dirname(current), spec));
          continue;
        }
        thirdParty.push(`${path.relative(ROOT_DIR, current)} -> ${spec}`);
      }
    }

    assert.deepEqual(thirdParty, []);
    assert.equal(visited.size >= 6, true);
  });
});
