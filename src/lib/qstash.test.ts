import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSignatureVerifier } from './qstash';

/**
 * Signs like QStash does (HS256 JWT: issuer "Upstash", subject = destination URL, body claim =
 * base64url SHA-256 of the body), so the REAL Receiver is exercised, not a mock.
 */
const b64url = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');
function sign(key: string, url: string, body: string, opts: { expired?: boolean } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      iss: 'Upstash',
      sub: url,
      iat: now - 10,
      nbf: now - 10,
      exp: opts.expired ? now - 5 : now + 300,
      jti: 'jwt_test',
      body: b64url(createHash('sha256').update(body).digest()),
    }),
  );
  const sig = b64url(createHmac('sha256', key).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

const keys = { currentSigningKey: 'sig_current_test_key', nextSigningKey: 'sig_next_test_key' };
const url = 'https://rooftop.example.org/api/v1/internal/jobs/go-live';
const body = JSON.stringify({ mobilisationId: 'm1', expectedGoLiveAt: '2026-12-24T18:00:00.000Z' });
const verifier = createSignatureVerifier(keys);

describe('QStash signature check', () => {
  it('accepts a genuine signature (current or next key, for key rotation)', async () => {
    expect(
      await verifier.verify({ signature: sign(keys.currentSigningKey, url, body), body, url }),
    ).toBe(true);
    expect(
      await verifier.verify({ signature: sign(keys.nextSigningKey, url, body), body, url }),
    ).toBe(true);
  });

  it.each([
    ['no signature', null, body, url],
    ['wrong key', sign('someone-elses-key', url, body), body, url],
    ['body changed', sign(keys.currentSigningKey, url, body), body.replace('m1', 'm2'), url],
    [
      'signed for another endpoint',
      sign(keys.currentSigningKey, url.replace('go-live', 'end'), body),
      body,
      url,
    ],
    ['expired', sign(keys.currentSigningKey, url, body, { expired: true }), body, url],
    ['garbage', 'not-a-jwt', body, url],
  ])('rejects: %s', async (_, signature, sentBody, sentUrl) => {
    expect(await verifier.verify({ signature, body: sentBody, url: sentUrl })).toBe(false);
  });
});
