import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/core/fs-utils.ts';
import { listRemoteSemverTags, runGitOrThrow } from './lib/release-git.mts';
import {
  findPreviousReleaseTag,
  isHighestStableTag,
  isPrereleaseVersion,
  isStrictSemverTag,
} from './lib/release-version.mts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GIT_COMMIT_SHA_RE = /^[0-9a-f]{40}$/;

export interface RemoteReleaseMetaInput {
  readonly tag: string;
  readonly verifiedCommit: string;
  readonly tagLsRemoteOutput: string;
  readonly remoteTags: readonly string[];
}

export interface RemoteReleaseMeta {
  readonly prevTag: string;
  readonly isPrerelease: boolean;
  readonly isLatest: boolean;
}

export function parsePeeledRemoteTagCommit(lsRemoteOutput: string, tag: string): string | null {
  const directRef = `refs/tags/${tag}`;
  const peeledRef = `${directRef}^{}`;
  let directSha: string | null = null;
  let peeledSha: string | null = null;

  for (const rawLine of lsRemoteOutput.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;
    const parts = trimmed.split(/\s+/);
    const sha = parts[0] ?? '';
    const ref = parts[1] ?? '';
    if (!GIT_COMMIT_SHA_RE.test(sha)) continue;
    if (ref === peeledRef) {
      peeledSha = sha;
    } else if (ref === directRef) {
      directSha = sha;
    }
  }

  return peeledSha ?? directSha;
}

export function resolveRemoteReleaseMeta(input: RemoteReleaseMetaInput): RemoteReleaseMeta {
  if (!isStrictSemverTag(input.tag)) {
    throw new Error(`Invalid release tag: '${input.tag}'.`);
  }
  if (!GIT_COMMIT_SHA_RE.test(input.verifiedCommit)) {
    throw new Error(`Invalid verified commit SHA: '${input.verifiedCommit || 'missing'}'.`);
  }
  const remoteCommit = parsePeeledRemoteTagCommit(input.tagLsRemoteOutput, input.tag);
  if (remoteCommit === null || remoteCommit !== input.verifiedCommit) {
    throw new Error(
      `Refusing release action: remote tag ${input.tag} resolves to '${remoteCommit ?? 'missing'}', expected '${input.verifiedCommit}'.`,
    );
  }
  return {
    prevTag: findPreviousReleaseTag(input.tag, input.remoteTags) ?? '',
    isPrerelease: isPrereleaseVersion(input.tag),
    isLatest: isHighestStableTag(input.tag, input.remoteTags),
  };
}

if (isMainEntry(import.meta.url)) {
  try {
    const tag = process.env['RELEASE_TAG'] ?? '';
    const verifiedCommit = process.env['VERIFIED_COMMIT'] ?? '';
    if (!isStrictSemverTag(tag)) {
      throw new Error(`Invalid RELEASE_TAG: '${tag}'.`);
    }
    const tagLsRemoteOutput = runGitOrThrow(DEFAULT_ROOT, [
      'ls-remote',
      'origin',
      `refs/tags/${tag}`,
      `refs/tags/${tag}^{}`,
    ]);
    const remoteTags = listRemoteSemverTags(DEFAULT_ROOT);
    if (remoteTags === null) {
      throw new Error('Failed to list remote v* tags from origin.');
    }
    const meta = resolveRemoteReleaseMeta({
      tag,
      verifiedCommit,
      tagLsRemoteOutput,
      remoteTags,
    });
    process.stdout.write(
      `${meta.prevTag}|${meta.isPrerelease ? 'true' : 'false'}|${meta.isLatest ? 'true' : 'false'}\n`,
    );
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[FAIL] ${detail}\n`);
    process.exitCode = 1;
  }
}
