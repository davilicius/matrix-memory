import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createOAuthVerifier } from './oauth-verifier.mjs';

const issuer = 'https://id.example.test';
const audience = 'https://matrix.example.test/mcp';
const clock = Date.parse('2026-12-11T06:00:00Z');
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'one', alg: 'RS256', use: 'sig' };
let discoveryCalls = 0;
const fetcher = async url => {
  if (String(url).endsWith('/.well-known/openid-configuration')) {
    discoveryCalls++;
    return Response.json({ issuer, jwks_uri: issuer + '/keys' });
  }
  if (String(url) === issuer + '/keys') return Response.json({ keys: [jwk] });
  throw new Error('unexpected_url');
};
const authenticate = createOAuthVerifier({ issuer, audience, fetcher, now: () => clock });
function token(overrides = {}, options = {}) {
  const header = { typ: 'at+jwt', alg: 'RS256', kid: 'one', ...options.header };
  const claims = { iss: issuer, aud: audience, sub: 'synthetic-a', client_id: 'synthetic-client', sid: 'synthetic-session', iat: clock / 1000 - 60, exp: clock / 1000 + 300, ...overrides };
  const input = [header, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  const signature = sign('RSA-SHA256', Buffer.from(input), options.key ?? pair.privateKey);
  return input + '.' + signature.toString('base64url');
}

test('accepts verified issuer, resource, client, session and subject; caches JWKS', async () => {
  assert.deepEqual(await authenticate(token()), { issuer, subject: 'synthetic-a', clientId: 'synthetic-client', sessionId: 'synthetic-session' });
  assert.ok(await authenticate(token({ sub: 'synthetic-b' })));
  assert.equal(discoveryCalls, 1);
});

test('rejects invalid signature, issuer, audience, expiry, future nbf, and missing binding', async () => {
  const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
  for (const value of [
    token({}, { key: foreign.privateKey }), token({ iss: 'https://other.example.test' }),
    token({ aud: 'https://another.example.test/mcp' }), token({ exp: clock / 1000 }),
    token({ nbf: clock / 1000 + 1 }), token({ client_id: undefined }), token({ sid: undefined }),
    token({}, { header: { alg: 'none' } }), 'not-a-jwt',
  ]) assert.equal(await authenticate(value), null);
});

test('rejects issuer discovery that moves JWKS to another origin', async () => {
  const bad = createOAuthVerifier({ issuer, audience, fetcher: async () => Response.json({ issuer, jwks_uri: 'https://other.example.test/keys' }) });
  assert.equal(await bad(token()), null);
});

test('supports a path scoped issuer and JWKs without an alg field', async () => {
  const pathIssuer = issuer + '/realm';
  const seen = [];
  const verifier = createOAuthVerifier({ issuer: pathIssuer, audience, now: () => clock, fetcher: async url => {
    seen.push(String(url));
    return String(url).endsWith('/.well-known/openid-configuration')
      ? Response.json({ issuer: pathIssuer, jwks_uri: issuer + '/realm/keys' })
      : Response.json({ keys: [{ ...jwk, alg: undefined }] });
  } });
  assert.ok(await verifier(token({ iss: pathIssuer })));
  assert.equal(seen[0], pathIssuer + '/.well-known/openid-configuration');
});
