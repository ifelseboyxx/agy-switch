import { createHash } from 'node:crypto';

import {
  CHUNK_MANIFEST_PREFIX,
  CHUNK_MANIFEST_V2_PREFIX,
  MAX_SINGLE_KEYRING_ITEM_BYTES,
  MAX_VAULT_CHUNKS,
} from '../core/constants.ts';
import type { KeyringBackend } from '../types.ts';

type ChunkGeneration = 0 | 1;

interface LegacyChunkManifest {
  readonly version: 1;
  readonly count: number;
  readonly sha256: string;
}

interface GenerationalChunkManifest {
  readonly version: 2;
  readonly gen: ChunkGeneration;
  readonly count: number;
  readonly sha256: string;
}

type ChunkManifest = LegacyChunkManifest | GenerationalChunkManifest;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function legacyChunkKey(profileId: string, chunkIndex: number): string {
  return `${profileId}#chunk.${chunkIndex}`;
}

function genChunkKey(profileId: string, gen: ChunkGeneration, chunkIndex: number): string {
  return `${profileId}#g.${gen}.${chunkIndex}`;
}

function manifestChunkKey(profileId: string, manifest: ChunkManifest, chunkIndex: number): string {
  return manifest.version === 2
    ? genChunkKey(profileId, manifest.gen, chunkIndex)
    : legacyChunkKey(profileId, chunkIndex);
}

function isChunkManifestRaw(raw: string): boolean {
  return raw.startsWith(CHUNK_MANIFEST_V2_PREFIX) || raw.startsWith(CHUNK_MANIFEST_PREFIX);
}

function parseManifest(raw: string): ChunkManifest | null {
  if (raw.startsWith(CHUNK_MANIFEST_V2_PREFIX)) {
    const body = raw.slice(CHUNK_MANIFEST_V2_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) {
      throw new Error('Corrupt chunked vault manifest.');
    }
    const gen = Number(parts[0]);
    const count = Number(parts[1]);
    const digest = parts[2] ?? '';
    if (
      (gen !== 0 && gen !== 1) ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_VAULT_CHUNKS ||
      !/^[a-f0-9]{64}$/.test(digest)
    ) {
      throw new Error('Invalid chunked vault manifest parameters.');
    }
    return { version: 2, gen, count, sha256: digest };
  }

  if (raw.startsWith(CHUNK_MANIFEST_PREFIX)) {
    const body = raw.slice(CHUNK_MANIFEST_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 2) {
      throw new Error('Corrupt chunked vault manifest.');
    }
    const count = Number(parts[0]);
    const digest = parts[1] ?? '';
    if (!Number.isInteger(count) || count < 1 || count > MAX_VAULT_CHUNKS || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('Invalid chunked vault manifest parameters.');
    }
    return { version: 1, count, sha256: digest };
  }

  return null;
}

function tryParseExistingManifest(raw: string | null): { manifest: ChunkManifest | null; corrupt: boolean } {
  if (raw === null || !isChunkManifestRaw(raw)) {
    return { manifest: null, corrupt: false };
  }
  try {
    return { manifest: parseManifest(raw), corrupt: false };
  } catch {
    return { manifest: null, corrupt: true };
  }
}

export async function readVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
): Promise<string | null> {
  const primary = await backend.get(vaultService, profileId);
  if (primary === null) return null;

  const manifest = parseManifest(primary);
  if (manifest === null) return primary;

  const parts: string[] = [];
  for (let i = 0; i < manifest.count; i += 1) {
    const chunk = await backend.get(vaultService, manifestChunkKey(profileId, manifest, i));
    if (chunk === null) {
      throw new Error(`Missing vault chunk ${i}/${manifest.count} for profile "${profileId}".`);
    }
    parts.push(chunk);
  }

  const decoded = Buffer.from(parts.join(''), 'base64').toString('utf8');
  if (sha256Hex(decoded) !== manifest.sha256) {
    throw new Error(`Integrity check failed for chunked vault profile "${profileId}".`);
  }
  return decoded;
}

async function deleteManifestChunks(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
  manifest: ChunkManifest,
  bestEffort: boolean,
): Promise<void> {
  for (let i = 0; i < manifest.count; i += 1) {
    if (!bestEffort) {
      await backend.delete(vaultService, manifestChunkKey(profileId, manifest, i));
      continue;
    }
    try {
      await backend.delete(vaultService, manifestChunkKey(profileId, manifest, i));
    } catch {
      // Best-effort post-commit cleanup must not fail a committed write.
    }
  }
}

async function sweepChunkRange(
  backend: KeyringBackend,
  vaultService: string,
  keyForIndex: (index: number) => string,
  startIndex: number,
  bestEffort: boolean,
): Promise<void> {
  for (let i = startIndex; i < MAX_VAULT_CHUNKS; i += 1) {
    if (!bestEffort) {
      await backend.delete(vaultService, keyForIndex(i));
      continue;
    }
    try {
      await backend.delete(vaultService, keyForIndex(i));
    } catch {
      // Best-effort post-commit cleanup continues past individual delete failures.
    }
  }
}

async function sweepOrphanChunks(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
  activeGen: ChunkGeneration | null,
  activeCount: number,
  bestEffort: boolean,
): Promise<void> {
  const gens: readonly ChunkGeneration[] = [0, 1];
  for (const gen of gens) {
    const startIndex = activeGen === gen ? activeCount : 0;
    await sweepChunkRange(backend, vaultService, (i) => genChunkKey(profileId, gen, i), startIndex, bestEffort);
  }
  await sweepChunkRange(backend, vaultService, (i) => legacyChunkKey(profileId, i), 0, bestEffort);
}

async function bestEffortDeleteGenPrefix(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
  gen: ChunkGeneration,
  count: number,
): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    try {
      await backend.delete(vaultService, genChunkKey(profileId, gen, i));
    } catch {
      // Preserve original write failure when unwinding staged chunks.
    }
  }
}

export async function writeVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
  secret: string,
): Promise<void> {
  const previous = await backend.get(vaultService, profileId);
  const { manifest: prevManifest, corrupt: prevCorrupt } = tryParseExistingManifest(previous);

  if (Buffer.byteLength(secret, 'utf8') <= MAX_SINGLE_KEYRING_ITEM_BYTES) {
    await backend.set(vaultService, profileId, secret);
    if (prevManifest !== null || prevCorrupt) {
      await sweepOrphanChunks(backend, vaultService, profileId, null, 0, true);
    }
    return;
  }

  const encoded = Buffer.from(secret, 'utf8').toString('base64');
  const chunks: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += MAX_SINGLE_KEYRING_ITEM_BYTES) {
    chunks.push(encoded.slice(offset, offset + MAX_SINGLE_KEYRING_ITEM_BYTES));
  }
  if (chunks.length > MAX_VAULT_CHUNKS) {
    throw new Error(`Credential payload exceeds maximum supported vault size (${MAX_VAULT_CHUNKS} chunks).`);
  }

  const nextGen: ChunkGeneration = prevManifest?.version === 2 && prevManifest.gen === 0 ? 1 : 0;
  let writtenCount = 0;
  try {
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (chunk === undefined) continue;
      await backend.set(vaultService, genChunkKey(profileId, nextGen, i), chunk);
      writtenCount = i + 1;
    }

    const manifestValue = `${CHUNK_MANIFEST_V2_PREFIX}${nextGen}:${chunks.length}:${sha256Hex(secret)}`;
    await backend.set(vaultService, profileId, manifestValue);
  } catch (err) {
    await bestEffortDeleteGenPrefix(backend, vaultService, profileId, nextGen, writtenCount);
    throw err;
  }

  await sweepOrphanChunks(backend, vaultService, profileId, nextGen, chunks.length, true);
}

export async function deleteVaultSecret(
  backend: KeyringBackend,
  vaultService: string,
  profileId: string,
): Promise<boolean> {
  const existing = await backend.get(vaultService, profileId);
  if (existing === null) return false;

  const { manifest, corrupt } = tryParseExistingManifest(existing);
  if (manifest !== null) {
    await deleteManifestChunks(backend, vaultService, profileId, manifest, false);
    if (manifest.version === 2) {
      const otherGen: ChunkGeneration = manifest.gen === 0 ? 1 : 0;
      await sweepChunkRange(
        backend,
        vaultService,
        (i) => genChunkKey(profileId, manifest.gen, i),
        manifest.count,
        false,
      );
      await sweepChunkRange(backend, vaultService, (i) => genChunkKey(profileId, otherGen, i), 0, false);
      await sweepChunkRange(backend, vaultService, (i) => legacyChunkKey(profileId, i), 0, false);
    } else {
      await sweepChunkRange(backend, vaultService, (i) => legacyChunkKey(profileId, i), manifest.count, false);
      await sweepChunkRange(backend, vaultService, (i) => genChunkKey(profileId, 0, i), 0, false);
      await sweepChunkRange(backend, vaultService, (i) => genChunkKey(profileId, 1, i), 0, false);
    }
  } else if (corrupt) {
    await sweepOrphanChunks(backend, vaultService, profileId, null, 0, false);
  }
  return backend.delete(vaultService, profileId);
}
