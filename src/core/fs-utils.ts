import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FILE_LOCK_STALE_MS, FILE_LOCK_TIMEOUT_MS, MAX_LOCK_FILE_BYTES } from './constants.ts';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const LOCK_RETRY_MS = 25;
const READ_CHUNK_BYTES = 16 * 1024;
const DARWIN_SYSTEM_ROOT_SYMLINKS: Readonly<Record<string, string>> = {
  '/var': 'private/var',
  '/tmp': 'private/tmp',
  '/etc': 'private/etc',
};

export function isMainEntry(importMetaUrl: string): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined || entryArg.length === 0) return false;
  try {
    const selfPath = fs.realpathSync(fileURLToPath(importMetaUrl));
    const argvPath = fs.realpathSync(path.resolve(entryArg));
    return selfPath === argvPath;
  } catch {
    return path.resolve(fileURLToPath(importMetaUrl)) === path.resolve(entryArg);
  }
}

export function lstatIfPresentSync(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export function assertNotSymlinkSync(targetPath: string): void {
  const stat = lstatIfPresentSync(targetPath);
  if (stat?.isSymbolicLink()) {
    throw new Error(`Refusing to access symlink at security boundary: ${targetPath}`);
  }
}

function isVerifiedDarwinRootSymlink(segment: string): boolean {
  if (process.platform !== 'darwin') return false;
  const expectedTarget = DARWIN_SYSTEM_ROOT_SYMLINKS[segment];
  if (expectedTarget === undefined) return false;
  try {
    return fs.readlinkSync(segment) === expectedTarget;
  } catch {
    return false;
  }
}

function splitPathSegments(resolvedPath: string): string[] {
  const { root } = path.parse(resolvedPath);
  const rel = resolvedPath.slice(root.length);
  if (rel.length === 0) return [];
  const parts = rel.split(path.sep).filter((part) => part.length > 0);
  const segments: string[] = [];
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    segments.push(current);
  }
  return segments;
}

export function assertNoSymlinkAncestorsSync(dirPath: string): void {
  const resolved = path.resolve(dirPath);
  for (const segment of splitPathSegments(resolved)) {
    const stat = lstatIfPresentSync(segment);
    if (stat === null) break;
    if (stat.isSymbolicLink()) {
      if (isVerifiedDarwinRootSymlink(segment)) continue;
      throw new Error(`Refusing to traverse symlink at security boundary: ${segment}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Expected directory but found non-directory: ${segment}`);
    }
  }
}

export function ensurePrivateDirSync(dirPath: string): void {
  const resolved = path.resolve(dirPath);
  for (const segment of splitPathSegments(resolved)) {
    const existing = lstatIfPresentSync(segment);
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        if (isVerifiedDarwinRootSymlink(segment)) continue;
        throw new Error(`Refusing to use symlinked directory: ${segment}`);
      }
      if (!existing.isDirectory()) {
        throw new Error(`Expected directory but found non-directory: ${segment}`);
      }
      continue;
    }

    try {
      fs.mkdirSync(segment, { mode: DIR_MODE });
      if (process.platform !== 'win32') {
        const dirFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_DIRECTORY ?? 0);
        const fd = fs.openSync(segment, dirFlags);
        try {
          if (!fs.fstatSync(fd).isDirectory()) {
            throw new Error(`Expected directory but found non-directory: ${segment}`);
          }
          fs.fchmodSync(fd, DIR_MODE);
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP') {
        throw new Error(`Refusing to use symlinked directory: ${segment}`);
      }
      if (code !== 'EEXIST') throw err;
      const raced = lstatIfPresentSync(segment);
      if (raced === null || raced.isSymbolicLink() || !raced.isDirectory()) {
        throw new Error(`Refusing to use symlinked or non-directory path: ${segment}`);
      }
    }
  }
}

function readBoundedFdSync(fd: number, maxBytes: number, filePath: string): string {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const chunkSize = Math.max(1, Math.min(READ_CHUNK_BYTES, maxBytes + 1));

  while (true) {
    const remainingBudget = maxBytes - totalBytes + 1;
    const toRead = Math.min(chunkSize, remainingBudget);
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = fs.readSync(fd, buf, 0, toRead, null);
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (totalBytes > maxBytes) {
      throw new Error(`File exceeds size budget (> ${maxBytes} bytes): ${filePath}`);
    }
    chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead));
  }

  return Buffer.concat(chunks, totalBytes).toString('utf8');
}

export function readRegularFileSync(filePath: string, maxBytes: number): string | null {
  assertNoSymlinkAncestorsSync(path.dirname(filePath));
  const stat = lstatIfPresentSync(filePath);
  if (stat === null) return null;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to read symlink: ${filePath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Expected regular file: ${filePath}`);
  }
  if (stat.size > maxBytes) {
    throw new Error(`File exceeds size budget (${stat.size} > ${maxBytes} bytes): ${filePath}`);
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(filePath, openFlags);
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile() || fstat.size > maxBytes) {
      throw new Error(`File metadata changed during read: ${filePath}`);
    }
    return readBoundedFdSync(fd, maxBytes, filePath);
  } finally {
    fs.closeSync(fd);
  }
}

export function atomicWritePrivateFileSync(filePath: string, content: string): void {
  const parentDir = path.dirname(filePath);
  ensurePrivateDirSync(parentDir);
  assertNotSymlinkSync(filePath);

  const tmpName = `.${path.basename(filePath)}.tmp.${process.pid}.${randomBytes(8).toString('hex')}`;
  const tmpPath = path.join(parentDir, tmpName);
  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, openFlags, FILE_MODE);
    fs.writeFileSync(fd, content, 'utf8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, FILE_MODE);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    assertNoSymlinkAncestorsSync(parentDir);
    assertNotSymlinkSync(filePath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error while unwinding.
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error if temp file was never created.
    }
    throw err;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface LockSnapshot {
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
  readonly content: string;
}

function assertValidLockTargetSync(lockPath: string): void {
  const stat = lstatIfPresentSync(lockPath);
  if (stat === null) return;
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to access symlink at security boundary: ${lockPath}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Refusing to use non-regular lock file: ${lockPath}`);
  }
}

function readLockSnapshotSync(lockPath: string): LockSnapshot | null {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(lockPath, openFlags);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    if (code === 'ELOOP') {
      throw new Error(`Refusing to access symlink at security boundary: ${lockPath}`);
    }
    throw err;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Refusing to use non-regular lock file: ${lockPath}`);
    }
    if (stat.size > MAX_LOCK_FILE_BYTES) {
      return null;
    }
    const content = readBoundedFdSync(fd, MAX_LOCK_FILE_BYTES, lockPath);
    return {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      content,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function isSameLockSnapshot(a: LockSnapshot, b: LockSnapshot): boolean {
  const inodeMatches = a.ino === 0 || b.ino === 0 || (a.dev === b.dev && a.ino === b.ino);
  return inodeMatches && a.content === b.content;
}

function isStaleLockSnapshot(snapshot: LockSnapshot, staleMs: number): boolean {
  const ageMs = Date.now() - snapshot.mtimeMs;
  if (ageMs < staleMs) return false;
  const pid = Number(snapshot.content.trim().split(':')[0]);
  return !(Number.isInteger(pid) && pid > 0 && isProcessAlive(pid));
}

function tryCreateExclusiveLockSync(lockPath: string, openFlags: number, nonce: string): LockSnapshot | null {
  const payload = `${process.pid}:${Date.now()}:${nonce}\n`;
  let fd: number;
  try {
    fd = fs.openSync(lockPath, openFlags, FILE_MODE);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw err;
  }
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    if (process.platform !== 'win32') {
      fs.fchmodSync(fd, FILE_MODE);
    }
    const stat = fs.fstatSync(fd);
    return {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: stat.mtimeMs,
      content: payload,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function tryReclaimAndAcquireStaleLock(
  lockPath: string,
  staleMs: number,
  openFlags: number,
  nonce: string,
): LockSnapshot | null {
  const snapshot = readLockSnapshotSync(lockPath);
  if (snapshot === null || !isStaleLockSnapshot(snapshot, staleMs)) {
    return null;
  }

  const reclaimPath = `${lockPath}.reclaim`;
  assertValidLockTargetSync(reclaimPath);
  const ownedReclaim = tryCreateExclusiveLockSync(reclaimPath, openFlags, randomBytes(16).toString('hex'));
  if (ownedReclaim === null) {
    const reclaimSnap = readLockSnapshotSync(reclaimPath);
    if (reclaimSnap !== null && isStaleLockSnapshot(reclaimSnap, staleMs)) {
      releaseOwnedLock(reclaimPath, reclaimSnap);
    }
    return null;
  }

  try {
    const verify = readLockSnapshotSync(lockPath);
    if (verify === null) {
      return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    }
    if (!isStaleLockSnapshot(verify, staleMs)) {
      return null;
    }
    fs.unlinkSync(lockPath);
    return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    }
    throw err;
  } finally {
    releaseOwnedLock(reclaimPath, ownedReclaim);
  }
}

function releaseOwnedLock(lockPath: string, owned: LockSnapshot): void {
  try {
    const current = readLockSnapshotSync(lockPath);
    if (current === null || !isSameLockSnapshot(owned, current)) {
      return;
    }
    fs.unlinkSync(lockPath);
  } catch {
    // Ignore if lock was already removed or replaced.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface FileLockOptions {
  readonly timeoutMs?: number;
  readonly staleMs?: number;
}

export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? FILE_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? FILE_LOCK_STALE_MS;
  const parentDir = path.dirname(lockPath);
  ensurePrivateDirSync(parentDir);

  const deadline = Date.now() + timeoutMs;
  const openFlags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const nonce = randomBytes(16).toString('hex');

  let ownedLock: LockSnapshot | null = null;
  while (ownedLock === null) {
    assertNoSymlinkAncestorsSync(parentDir);
    assertValidLockTargetSync(lockPath);
    ownedLock = tryCreateExclusiveLockSync(lockPath, openFlags, nonce);
    if (ownedLock !== null) break;
    ownedLock = tryReclaimAndAcquireStaleLock(lockPath, staleMs, openFlags, nonce);
    if (ownedLock !== null) break;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for lock file (${lockPath}). Another agy-switch process may be running.`);
    }
    await sleep(LOCK_RETRY_MS);
  }

  try {
    return await task();
  } finally {
    releaseOwnedLock(lockPath, ownedLock);
  }
}
