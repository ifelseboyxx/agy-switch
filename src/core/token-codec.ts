import { createHash } from 'node:crypto';

import type { CredentialFormat, DecodedCredentialSummary } from '../types.ts';
import { GO_KEYRING_BASE64_PREFIX } from './constants.ts';
import { isRecord, nonEmptyStr, normalizeAuthMethod, normalizeEmail } from './guards.ts';

const HASH_PREFIX_REFRESH = 'refresh:';
const HASH_PREFIX_RAW = 'raw:';
const MS_EPOCH_THRESHOLD = 10_000_000_000;

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function decodeBase64UrlToUtf8(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

export function extractEmailFromJwtOffline(jwt: string): string | null {
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  const payloadSegment = parts[1];
  if (payloadSegment === undefined || payloadSegment.length === 0) return null;
  const decoded = decodeBase64UrlToUtf8(payloadSegment);
  if (decoded === null) return null;
  try {
    const parsed: unknown = JSON.parse(decoded);
    if (!isRecord(parsed)) return null;
    return normalizeEmail(nonEmptyStr(parsed.email));
  } catch {
    return null;
  }
}

function parseExpiryMs(rawExpiry: unknown): number | null {
  if (typeof rawExpiry === 'number' && Number.isFinite(rawExpiry) && rawExpiry > 0) {
    return rawExpiry > MS_EPOCH_THRESHOLD ? Math.round(rawExpiry) : Math.round(rawExpiry * 1000);
  }
  if (typeof rawExpiry === 'string' && rawExpiry.trim().length > 0) {
    const parsed = Date.parse(rawExpiry);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function tryDecodeJsonPayload(rawSecret: string): {
  format: CredentialFormat;
  payload: Record<string, unknown> | null;
} {
  const trimmed = rawSecret.trim();
  if (trimmed.startsWith(GO_KEYRING_BASE64_PREFIX)) {
    const b64 = trimmed.slice(GO_KEYRING_BASE64_PREFIX.length);
    try {
      const jsonText = Buffer.from(b64, 'base64').toString('utf8');
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return { format: 'go-keyring-base64', payload: parsed };
      }
    } catch {
      return { format: 'opaque', payload: null };
    }
    return { format: 'opaque', payload: null };
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        return { format: 'raw-json', payload: parsed };
      }
    } catch {
      return { format: 'opaque', payload: null };
    }
  }

  return { format: 'opaque', payload: null };
}

export function decodeCredentialOffline(rawSecret: string): DecodedCredentialSummary {
  const trimmed = rawSecret.trim();
  const payloadFingerprint = sha256Hex(trimmed);
  const { format, payload } = tryDecodeJsonPayload(trimmed);

  if (payload === null) {
    return {
      format,
      email: null,
      authMethod: null,
      expiryMs: null,
      hasRefreshToken: false,
      tokenFingerprint: sha256Hex(`${HASH_PREFIX_RAW}${trimmed}`),
      payloadFingerprint,
    };
  }

  const tokenObj = isRecord(payload.token) ? payload.token : null;
  const refreshToken =
    nonEmptyStr(tokenObj?.refresh_token) ??
    nonEmptyStr(tokenObj?.refreshToken) ??
    nonEmptyStr(payload.refresh_token) ??
    nonEmptyStr(payload.refreshToken);

  const directEmail =
    normalizeEmail(nonEmptyStr(payload.id_token_email)) ??
    normalizeEmail(nonEmptyStr(payload.email)) ??
    normalizeEmail(nonEmptyStr(tokenObj?.email));

  const idToken =
    nonEmptyStr(payload.id_token) ??
    nonEmptyStr(payload.idToken) ??
    nonEmptyStr(tokenObj?.id_token) ??
    nonEmptyStr(tokenObj?.idToken);

  const email = directEmail ?? (idToken !== undefined ? extractEmailFromJwtOffline(idToken) : null);
  const authMethod = normalizeAuthMethod(nonEmptyStr(payload.auth_method) ?? nonEmptyStr(payload.authMethod));
  const expiryMs = parseExpiryMs(tokenObj?.expiry ?? payload.expiry);

  const tokenFingerprint =
    refreshToken !== undefined
      ? sha256Hex(`${HASH_PREFIX_REFRESH}${refreshToken}`)
      : sha256Hex(`${HASH_PREFIX_RAW}${trimmed}`);

  return {
    format,
    email,
    authMethod,
    expiryMs,
    hasRefreshToken: refreshToken !== undefined,
    tokenFingerprint,
    payloadFingerprint,
  };
}

export function deriveProfileId(summary: DecodedCredentialSummary): string {
  if (summary.email !== null) {
    return `email:${summary.email}`;
  }
  return `fp:${summary.tokenFingerprint.slice(0, 16)}`;
}
