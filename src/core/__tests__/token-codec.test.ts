import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { GO_KEYRING_BASE64_PREFIX } from '../constants.ts';
import { decodeCredentialOffline, deriveProfileId, extractEmailFromJwtOffline } from '../token-codec.ts';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${header}.${body}.sig`;
}

function makeGoKeyringBlob(payload: Record<string, unknown>): string {
  return `${GO_KEYRING_BASE64_PREFIX}${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')}`;
}

void describe('token-codec', () => {
  void it('decodes go-keyring-base64 payload with id_token_email offline', () => {
    const raw = makeGoKeyringBlob({
      token: {
        access_token: 'secret-access-1',
        refresh_token: 'secret-refresh-1',
        expiry: '2026-12-08T14:00:00Z',
      },
      auth_method: 'consumer',
      id_token_email: 'Alice@Example.com',
    });

    const summary = decodeCredentialOffline(raw);
    assert.equal(summary.format, 'go-keyring-base64');
    assert.equal(summary.email, 'alice@example.com');
    assert.equal(summary.authMethod, 'consumer');
    assert.equal(summary.hasRefreshToken, true);
    assert.equal(summary.expiryMs, Date.parse('2026-12-08T14:00:00Z'));
    assert.equal(deriveProfileId(summary), 'email:alice@example.com');
    assert.equal(JSON.stringify(summary).includes('secret-access-1'), false);
    assert.equal(JSON.stringify(summary).includes('secret-refresh-1'), false);
  });

  void it('extracts email from JWT id_token when id_token_email is absent', () => {
    const jwt = makeFakeJwt({ email: 'Bob@Example.com', sub: '123' });
    assert.equal(extractEmailFromJwtOffline(jwt), 'bob@example.com');

    const raw = makeGoKeyringBlob({
      token: { access_token: 'a1', refresh_token: 'r1' },
      id_token: jwt,
    });
    const summary = decodeCredentialOffline(raw);
    assert.equal(summary.email, 'bob@example.com');
  });

  void it('decodes raw JSON payloads used on Windows Credential Manager', () => {
    const raw = JSON.stringify({
      token: { access_token: 'win-at', refresh_token: 'win-rt', expiry: 1_796_700_000 },
      auth_method: 'consumer',
      id_token_email: 'win@example.com',
    });

    const summary = decodeCredentialOffline(raw);
    assert.equal(summary.format, 'raw-json');
    assert.equal(summary.email, 'win@example.com');
    assert.equal(summary.expiryMs, 1_796_700_000_000);
  });

  void it('keeps tokenFingerprint stable across access_token refreshes while updating payloadFingerprint', () => {
    const blob1 = makeGoKeyringBlob({
      token: { access_token: 'access-v1', refresh_token: 'stable-refresh' },
      id_token_email: 'user@example.com',
    });
    const blob2 = makeGoKeyringBlob({
      token: { access_token: 'access-v2', refresh_token: 'stable-refresh' },
      id_token_email: 'user@example.com',
    });

    const s1 = decodeCredentialOffline(blob1);
    const s2 = decodeCredentialOffline(blob2);
    assert.equal(s1.tokenFingerprint, s2.tokenFingerprint);
    assert.notEqual(s1.payloadFingerprint, s2.payloadFingerprint);
  });

  void it('falls back to opaque summary and fingerprint profile id for non-JSON blobs', () => {
    const summary = decodeCredentialOffline('opaque-token-blob');
    assert.equal(summary.format, 'opaque');
    assert.equal(summary.email, null);
    assert.equal(summary.hasRefreshToken, false);
    assert.match(deriveProfileId(summary), /^fp:[a-f0-9]{16}$/);
  });

  void it('rejects control characters in email and constrains authMethod charset/length after valid baseline', () => {
    const valid = decodeCredentialOffline(
      makeGoKeyringBlob({
        token: { access_token: 'at', refresh_token: 'rt' },
        id_token_email: 'good@example.com',
        auth_method: 'consumer',
      }),
    );
    assert.equal(valid.email, 'good@example.com');
    assert.equal(valid.authMethod, 'consumer');

    const raw = makeGoKeyringBlob({
      token: { access_token: 'at', refresh_token: 'rt' },
      id_token_email: 'evil\u001b[31m@example.com',
      auth_method: 'consumer\u001b]52;c;AAAA\u0007',
    });
    const summary = decodeCredentialOffline(raw);
    assert.equal(summary.email, null);
    assert.equal(summary.authMethod, null);

    const overlyLong = makeGoKeyringBlob({
      token: { access_token: 'at', refresh_token: 'rt' },
      id_token_email: 'good@example.com',
      auth_method: 'a'.repeat(40),
    });
    const summary2 = decodeCredentialOffline(overlyLong);
    assert.equal(summary2.email, 'good@example.com');
    assert.equal(summary2.authMethod, null);
  });
});
