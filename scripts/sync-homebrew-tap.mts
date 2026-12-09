import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { compareSemver, isPrereleaseVersion, isStrictSemverTag, parseSemver } from './lib/release-version.mts';
import {
  checkHomebrewFormula,
  FORMULA_ASSET_NAME,
  FORMULA_POSIX_PATH,
  FORMULA_REPO_URL,
  readExpectedFormula,
} from './sync-formula.mts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_TAP_REPO: string = 'ifelseboyxx/homebrew-tap';
export const DEFAULT_TAP_BRANCH: string = 'main';
const TAP_FORMULA_PATH = FORMULA_POSIX_PATH;

const HTTP_STATUS_LINE_RE = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})\b/i;
const GIT_BLOB_SHA_RE = /^[0-9a-f]{40}$/;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const ACTIVE_URL_DIRECTIVE_RE = /^\s*url\s+/;
const ESCAPED_REPO_URL = FORMULA_REPO_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ESCAPED_ASSET_NAME = FORMULA_ASSET_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ACTIVE_FORMULA_RELEASE_URL_RE = new RegExp(
  `^\\s*url\\s+"${ESCAPED_REPO_URL}/releases/download/([^/"\\s]+)/${ESCAPED_ASSET_NAME}"(?:\\s*,.*)?\\s*$`,
);
const MAX_ERROR_DETAIL_CHARS = 500;

export interface TapSyncGateInput {
  readonly tag: string;
  readonly isPrerelease: boolean;
  readonly isLatest: boolean;
  readonly hasToken: boolean;
}

export interface TapSyncGateDecision {
  readonly shouldSync: boolean;
  readonly reason: string;
}

export interface ParsedGhHttpResponse {
  readonly status: number;
  readonly body: string;
}

export interface TapContentPayload {
  readonly message: string;
  readonly content: string;
  readonly branch: string;
  readonly sha?: string;
}

export type TapWritePlan =
  | { readonly action: 'noop'; readonly reason: string }
  | { readonly action: 'create'; readonly payload: TapContentPayload }
  | { readonly action: 'update'; readonly payload: TapContentPayload };

export interface TapWritePlanInput {
  readonly formulaContent: string;
  readonly remote: ParsedGhHttpResponse;
  readonly tag: string;
  readonly branch: string;
}

export interface GhApiRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type GhApiRunner = (
  args: readonly string[],
  input: string | undefined,
  env: NodeJS.ProcessEnv,
) => GhApiRunResult;

export interface SyncHomebrewTapOptions {
  readonly rootDir?: string;
  readonly tag: string;
  readonly isPrerelease: boolean;
  readonly isLatest: boolean;
  readonly token: string;
  readonly runGhApi?: GhApiRunner;
}

export type SyncHomebrewTapResult =
  | { readonly status: 'skipped'; readonly reason: string }
  | { readonly status: 'noop'; readonly reason: string }
  | { readonly status: 'create' | 'update'; readonly commitMessage: string };

export function decideHomebrewTapSync(input: TapSyncGateInput): TapSyncGateDecision {
  if (!isStrictSemverTag(input.tag)) {
    throw new Error(`Invalid release tag for Homebrew tap sync: '${input.tag}'.`);
  }
  if (input.isPrerelease || isPrereleaseVersion(input.tag)) {
    return { shouldSync: false, reason: `Skipping Homebrew tap sync for prerelease tag ${input.tag}.` };
  }
  if (!input.isLatest) {
    return { shouldSync: false, reason: `Skipping Homebrew tap sync for non-latest tag ${input.tag}.` };
  }
  if (!input.hasToken) {
    return { shouldSync: false, reason: 'HOMEBREW_TAP_TOKEN not configured; skipping Homebrew tap sync.' };
  }
  return { shouldSync: true, reason: `Syncing latest stable release ${input.tag} to Homebrew tap.` };
}

export function parseGhApiHttpResponse(rawOutput: string): ParsedGhHttpResponse {
  let remaining = rawOutput;
  let status: number | null = null;

  while (HTTP_STATUS_LINE_RE.test(remaining)) {
    const match = HTTP_STATUS_LINE_RE.exec(remaining);
    if (match?.[1] !== undefined) {
      status = Number.parseInt(match[1], 10);
    }
    const sepMatch = /\r?\n\r?\n/.exec(remaining);
    if (sepMatch === null) {
      remaining = '';
      break;
    }
    remaining = remaining.slice(sepMatch.index + sepMatch[0].length);
  }

  if (status === null) {
    throw new Error('Failed to parse HTTP status from gh api response.');
  }
  return { status, body: remaining.trim() };
}

function formatSafeErrorDetail(rawDetail: string, token: string): string {
  let sanitized = rawDetail.trim();
  if (token.length > 0 && sanitized.includes(token)) {
    sanitized = sanitized.split(token).join('[REDACTED]');
  }
  if (sanitized.length > MAX_ERROR_DETAIL_CHARS) {
    return `${sanitized.slice(0, MAX_ERROR_DETAIL_CHARS)}...[truncated]`;
  }
  return sanitized;
}

function decodeStrictBase64Utf8(rawContent: string): string {
  const compact = rawContent.replace(/[\r\n]/g, '');
  if (!STRICT_BASE64_RE.test(compact)) {
    throw new Error('GitHub Contents API response contains malformed base64 "content".');
  }
  const bytes = Buffer.from(compact, 'base64');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('GitHub Contents API response contains invalid UTF-8 bytes.');
  }
}

function parseRemoteContentJson(body: string): { readonly sha: string; readonly decoded: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON body from GitHub Contents API: ${detail}`);
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Unexpected non-object JSON payload from GitHub Contents API.');
  }
  const record = parsed as Record<string, unknown>;
  const type = record['type'];
  const sha = record['sha'];
  const content = record['content'];
  const encoding = record['encoding'];
  if (type !== 'file') {
    throw new Error(`GitHub Contents API response has unexpected "type": ${String(type)}.`);
  }
  if (typeof sha !== 'string' || !GIT_BLOB_SHA_RE.test(sha)) {
    throw new Error('GitHub Contents API response is missing a valid 40-hex "sha" field.');
  }
  if (encoding !== 'base64' || typeof content !== 'string') {
    throw new Error('GitHub Contents API response is missing base64-encoded "content".');
  }
  const decoded = decodeStrictBase64Utf8(content);
  return { sha, decoded };
}

function extractUniqueRemoteFormulaTag(formulaContent: string): string {
  const activeUrlLines: string[] = [];
  for (const line of formulaContent.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    if (ACTIVE_URL_DIRECTIVE_RE.test(line)) {
      activeUrlLines.push(line);
    }
  }
  if (activeUrlLines.length !== 1) {
    throw new Error(
      `Unable to determine unique release version from remote ${TAP_FORMULA_PATH} (found ${activeUrlLines.length} active url directives); refusing to overwrite.`,
    );
  }
  const match = ACTIVE_FORMULA_RELEASE_URL_RE.exec(activeUrlLines[0] ?? '');
  const tag = match?.[1];
  if (tag === undefined || !isStrictSemverTag(tag)) {
    throw new Error(
      `Unable to parse strict SemVer release version from remote ${TAP_FORMULA_PATH} url directive; refusing to overwrite.`,
    );
  }
  return tag;
}

export function planHomebrewTapWrite(input: TapWritePlanInput): TapWritePlan {
  if (!isStrictSemverTag(input.tag)) {
    throw new Error(`Invalid release tag: '${input.tag}'.`);
  }
  const encodedContent = Buffer.from(input.formulaContent, 'utf8').toString('base64');

  if (input.remote.status === 404) {
    return {
      action: 'create',
      payload: {
        message: `chore(agy-switch): add formula for ${input.tag}`,
        content: encodedContent,
        branch: input.branch,
      },
    };
  }

  if (input.remote.status !== 200) {
    throw new Error(`Unexpected GitHub API status ${input.remote.status} while reading remote formula.`);
  }

  const remote = parseRemoteContentJson(input.remote.body);
  if (remote.decoded === input.formulaContent) {
    return { action: 'noop', reason: 'Remote formula already matches local Formula/agy-switch.rb.' };
  }

  const remoteTag = extractUniqueRemoteFormulaTag(remote.decoded);
  const remoteSemver = parseSemver(remoteTag);
  const targetSemver = parseSemver(input.tag);
  if (remoteSemver === null || targetSemver === null) {
    throw new Error(`Failed to compare SemVer versions (remote='${remoteTag}', target='${input.tag}').`);
  }
  if (compareSemver(remoteSemver, targetSemver) > 0) {
    return {
      action: 'noop',
      reason: `Skipping downgrade: remote formula already tracks newer version ${remoteTag}.`,
    };
  }

  return {
    action: 'update',
    payload: {
      message: `chore(agy-switch): update formula to ${input.tag}`,
      content: encodedContent,
      branch: input.branch,
      sha: remote.sha,
    },
  };
}

function defaultRunGhApi(args: readonly string[], input: string | undefined, env: NodeJS.ProcessEnv): GhApiRunResult {
  const res = spawnSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (res.error !== undefined) {
    throw new Error(`Failed to execute gh api: ${res.error.message}`);
  }
  return {
    exitCode: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

interface GhApiClient {
  readonly runGhApi: GhApiRunner;
  readonly env: NodeJS.ProcessEnv;
  readonly token: string;
}

function invokeGhApi(
  client: GhApiClient,
  label: string,
  args: readonly string[],
  input?: string,
): { readonly raw: GhApiRunResult; readonly parsed: ParsedGhHttpResponse } {
  const raw = client.runGhApi(args, input, client.env);
  if (raw.stdout.trim().length === 0) {
    const detail = formatSafeErrorDetail(raw.stderr, client.token);
    throw new Error(`gh api ${label} returned empty response (exit=${raw.exitCode}): ${detail}`);
  }
  return { raw, parsed: parseGhApiHttpResponse(raw.stdout) };
}

export function syncHomebrewTap(options: SyncHomebrewTapOptions): SyncHomebrewTapResult {
  const rootDir = options.rootDir ?? DEFAULT_ROOT;
  const runGhApi = options.runGhApi ?? defaultRunGhApi;

  const gate = decideHomebrewTapSync({
    tag: options.tag,
    isPrerelease: options.isPrerelease,
    isLatest: options.isLatest,
    hasToken: options.token.trim().length > 0,
  });
  if (!gate.shouldSync) {
    return { status: 'skipped', reason: gate.reason };
  }

  const formulaErrors = checkHomebrewFormula(rootDir);
  if (formulaErrors.length > 0) {
    throw new Error(`Local formula parity check failed: ${formulaErrors.join('; ')}`);
  }

  const { version, expected: formulaContent } = readExpectedFormula(rootDir);
  if (`v${version}` !== options.tag) {
    throw new Error(`Release tag ${options.tag} does not match package.json version v${version}.`);
  }

  const apiEnv: NodeJS.ProcessEnv = { ...process.env, GH_TOKEN: options.token };
  delete apiEnv['GITHUB_TOKEN'];
  const client: GhApiClient = { runGhApi, env: apiEnv, token: options.token };

  const { raw: getRaw, parsed: remote } = invokeGhApi(client, 'GET', [
    '-i',
    `repos/${DEFAULT_TAP_REPO}/contents/${TAP_FORMULA_PATH}?ref=${encodeURIComponent(DEFAULT_TAP_BRANCH)}`,
  ]);
  if (remote.status === 200 && getRaw.exitCode !== 0) {
    const detail = formatSafeErrorDetail(getRaw.stderr.trim() || remote.body, options.token);
    throw new Error(`gh api GET returned HTTP 200 with exit=${getRaw.exitCode}: ${detail}`);
  }
  const plan = planHomebrewTapWrite({
    formulaContent,
    remote,
    tag: options.tag,
    branch: DEFAULT_TAP_BRANCH,
  });

  if (plan.action === 'noop') {
    return { status: 'noop', reason: plan.reason };
  }

  const { raw: putRaw, parsed: putParsed } = invokeGhApi(
    client,
    'PUT',
    ['-i', '--method', 'PUT', `repos/${DEFAULT_TAP_REPO}/contents/${TAP_FORMULA_PATH}`, '--input', '-'],
    JSON.stringify(plan.payload),
  );
  if (putRaw.exitCode !== 0 || (putParsed.status !== 200 && putParsed.status !== 201)) {
    const detail = formatSafeErrorDetail(putRaw.stderr.trim() || putParsed.body, options.token);
    throw new Error(
      `Failed to sync ${DEFAULT_TAP_REPO}/${TAP_FORMULA_PATH} (exit=${putRaw.exitCode}, http=${putParsed.status}): ${detail}`,
    );
  }

  return { status: plan.action, commitMessage: plan.payload.message };
}

if (isMainEntry(import.meta.url)) {
  try {
    const result = syncHomebrewTap({
      tag: process.env['RELEASE_TAG'] ?? '',
      isPrerelease: process.env['IS_PRERELEASE'] === 'true',
      isLatest: process.env['IS_LATEST'] === 'true',
      token: process.env['GH_TOKEN'] ?? '',
    });
    if (result.status === 'skipped' || result.status === 'noop') {
      process.stdout.write(`[OK] ${result.reason}\n`);
    } else {
      process.stdout.write(`[OK] Homebrew tap ${result.status}: ${result.commitMessage}\n`);
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[FAIL] ${detail}\n`);
    process.exitCode = 1;
  }
}
