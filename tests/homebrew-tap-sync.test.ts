import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { syncHomebrewFormula } from '../scripts/sync-formula.mts';
import {
  decideHomebrewTapSync,
  type ParsedGhHttpResponse,
  parseGhApiHttpResponse,
  planHomebrewTapWrite,
  syncHomebrewTap,
} from '../scripts/sync-homebrew-tap.mts';

const VALID_SHA = 'a'.repeat(40);

function makeRemoteFileResponse(
  formulaBody: string,
  overrides: Partial<Record<'type' | 'sha' | 'encoding' | 'content', unknown>> = {},
): ParsedGhHttpResponse {
  const payload = {
    type: 'file',
    sha: VALID_SHA,
    encoding: 'base64',
    content: Buffer.from(formulaBody, 'utf8').toString('base64'),
    ...overrides,
  };
  return parseGhApiHttpResponse(`HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(payload)}`);
}

void describe('homebrew tap sync', () => {
  void it('gates Homebrew tap sync to the latest stable release with a token', () => {
    // Positive control: latest stable release with token is permitted.
    assert.equal(
      decideHomebrewTapSync({ tag: 'v0.1.1', isPrerelease: false, isLatest: true, hasToken: true }).shouldSync,
      true,
    );

    assert.throws(() =>
      decideHomebrewTapSync({ tag: 'release/v0.1.1', isPrerelease: false, isLatest: true, hasToken: true }),
    );
    assert.equal(
      decideHomebrewTapSync({ tag: 'v0.2.0-rc.1', isPrerelease: true, isLatest: false, hasToken: true }).shouldSync,
      false,
    );
    assert.equal(
      decideHomebrewTapSync({ tag: 'v0.2.0-rc.1', isPrerelease: false, isLatest: true, hasToken: true }).shouldSync,
      false,
    );
    assert.equal(
      decideHomebrewTapSync({ tag: 'v0.1.2', isPrerelease: false, isLatest: false, hasToken: true }).shouldSync,
      false,
    );
    assert.equal(
      decideHomebrewTapSync({ tag: 'v0.1.1', isPrerelease: false, isLatest: true, hasToken: false }).shouldSync,
      false,
    );
  });

  void it('plans create, idempotent noop, and compare-and-swap update payloads', () => {
    const formula = 'class AgySwitch < Formula\nend\n';
    const base64WithWrap = `${Buffer.from(formula, 'utf8').toString('base64').slice(0, 12)}\n${Buffer.from(formula, 'utf8').toString('base64').slice(12)}\n`;

    const parsed404 = parseGhApiHttpResponse(
      'HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"message":"Not Found"}',
    );
    assert.equal(parsed404.status, 404);
    const created = planHomebrewTapWrite({ formulaContent: formula, remote: parsed404, tag: 'v0.1.1', branch: 'main' });
    assert.equal(created.action, 'create');
    assert.equal(created.payload.sha, undefined);
    assert.equal(created.payload.branch, 'main');
    assert.equal(Buffer.from(created.payload.content, 'base64').toString('utf8'), formula);

    const noop = planHomebrewTapWrite({
      formulaContent: formula,
      remote: makeRemoteFileResponse(formula, { sha: '1'.repeat(40), content: base64WithWrap }),
      tag: 'v0.1.1',
      branch: 'main',
    });
    assert.equal(noop.action, 'noop');

    const shaOld = '2'.repeat(40);
    const oldWithCommentAndInlineOpt =
      'class AgySwitch < Formula\n  # url "https://github.com/ifelseboyxx/agy-switch/releases/download/v9.9.9/agy-switch.mjs"\n  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.0/agy-switch.mjs", using: :nounzip\nend\n';
    const updated = planHomebrewTapWrite({
      formulaContent: formula,
      remote: makeRemoteFileResponse(oldWithCommentAndInlineOpt, { sha: shaOld }),
      tag: 'v0.1.2',
      branch: 'main',
    });
    assert.equal(updated.action, 'update');
    assert.equal(updated.payload.sha, shaOld);

    const newerFormula =
      'class AgySwitch < Formula\n  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.2.0/agy-switch.mjs"\nend\n';
    const noDowngrade = planHomebrewTapWrite({
      formulaContent: formula,
      remote: makeRemoteFileResponse(newerFormula, { sha: '3'.repeat(40) }),
      tag: 'v0.1.2',
      branch: 'main',
    });
    assert.equal(noDowngrade.action, 'noop');
    assert.match(noDowngrade.reason, /newer version v0\.2\.0/);

    const parsed500 = parseGhApiHttpResponse('HTTP/2.0 500 Internal Server Error\r\n\r\n{"message":"boom"}');
    assert.throws(() =>
      planHomebrewTapWrite({ formulaContent: formula, remote: parsed500, tag: 'v0.1.2', branch: 'main' }),
    );
  });

  void it('fails closed on malformed Contents API payloads or ambiguous remote formula URLs', () => {
    const targetFormula =
      'class AgySwitch < Formula\n  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.2/agy-switch.mjs"\nend\n';
    const validOldFormula =
      'class AgySwitch < Formula\n  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.0/agy-switch.mjs"\nend\n';
    const planWith = (remote: ParsedGhHttpResponse) =>
      planHomebrewTapWrite({ formulaContent: targetFormula, remote, tag: 'v0.1.2', branch: 'main' });

    // Positive control: valid file metadata and unique active release URL passes.
    assert.equal(planWith(makeRemoteFileResponse(validOldFormula)).action, 'update');

    assert.throws(() => planWith(makeRemoteFileResponse(validOldFormula, { type: 'dir' })), /type/i);
    assert.throws(() => planWith(makeRemoteFileResponse(validOldFormula, { sha: 'deadbeef' })), /sha/i);
    assert.throws(
      () => planWith(makeRemoteFileResponse(validOldFormula, { content: '%%%not-valid-base64%%%' })),
      /base64/i,
    );
    assert.throws(
      () =>
        planWith(makeRemoteFileResponse(validOldFormula, { content: Buffer.from([0xff, 0xfe]).toString('base64') })),
      /utf-8/i,
    );

    const commentedOnly =
      'class AgySwitch < Formula\n  # url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.0/agy-switch.mjs"\nend\n';
    assert.throws(() => planWith(makeRemoteFileResponse(commentedOnly)), /version/i);

    const noUrl = 'class AgySwitch < Formula\n  desc "no url"\nend\n';
    assert.throws(() => planWith(makeRemoteFileResponse(noUrl)), /version/i);

    const duplicateUrls = [
      'class AgySwitch < Formula',
      '  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.0/agy-switch.mjs"',
      '  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.2.0/agy-switch.mjs"',
      'end',
      '',
    ].join('\n');
    assert.throws(() => planWith(makeRemoteFileResponse(duplicateUrls)), /version/i);
  });

  void it('executes syncHomebrewTap safely through gh api with fail-closed GET and redacted errors', (t) => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-switch-tap-'));
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const tag = 'v0.1.2';
    fs.writeFileSync(path.join(rootDir, 'package.json'), JSON.stringify({ version: tag.slice(1) }));
    fs.mkdirSync(path.join(rootDir, 'dist'));
    fs.writeFileSync(path.join(rootDir, 'dist', 'cli.mjs'), '// test CLI');
    syncHomebrewFormula(rootDir);
    const calls: Array<{ args: readonly string[]; input: string | undefined; tokenPresent: boolean }> = [];
    const result = syncHomebrewTap({
      rootDir,
      tag,
      isPrerelease: false,
      isLatest: true,
      token: 'ghp_test_only_token',
      runGhApi: (args, input, env) => {
        calls.push({ args, input, tokenPresent: env.GH_TOKEN === 'ghp_test_only_token' });
        for (const arg of args) {
          assert.equal(arg.includes('ghp_test_only_token'), false);
        }
        if (args.includes('PUT')) {
          return { exitCode: 0, stdout: 'HTTP/2.0 201 Created\r\n\r\n{"commit":{"sha":"abc"}}', stderr: '' };
        }
        return { exitCode: 1, stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', stderr: '' };
      },
    });
    assert.equal(result.status, 'create');
    assert.equal(calls.length, 2);
    assert.equal(
      calls.every((c) => c.tokenPresent),
      true,
    );
    assert.equal(typeof calls[1]?.input, 'string');

    // GET returning HTTP 200 with non-zero exit code fails closed and falls back to body when stderr is blank.
    assert.throws(
      () =>
        syncHomebrewTap({
          rootDir,
          tag,
          isPrerelease: false,
          isLatest: true,
          token: 'ghp_test_only_token',
          runGhApi: () => ({
            exitCode: 1,
            stdout: 'HTTP/2.0 200 OK\r\n\r\n{"message":"truncated-body"}',
            stderr: '   \n',
          }),
        }),
      /GET.*exit=1.*truncated-body/i,
    );

    const secret = 'ghp_super_secret_token_value';
    assert.throws(
      () =>
        syncHomebrewTap({
          rootDir,
          tag,
          isPrerelease: false,
          isLatest: true,
          token: secret,
          runGhApi: (args) => {
            if (args.includes('PUT')) {
              return {
                exitCode: 1,
                stdout: 'HTTP/2.0 422 Unprocessable Entity\r\n\r\n{"message":"failed"}',
                stderr: `leaked ${secret} ${'x'.repeat(2000)}`,
              };
            }
            return { exitCode: 1, stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', stderr: '' };
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(secret), false);
        assert.equal(err.message.includes('[REDACTED]'), true);
        assert.equal(err.message.length <= 700, true);
        return true;
      },
    );
  });
});
