import { createPublicKey, verify as verifySignature } from 'node:crypto';

const decoder = new TextDecoder('utf-8', { fatal: true });
const algorithms = new Map([
  ['RS256', 'RSA-SHA256'],
  ['ES256', 'sha256'],
]);

function decodePart(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('invalid_token');
  return Buffer.from(part, 'base64url');
}

function jsonPart(part) {
  return JSON.parse(decoder.decode(decodePart(part)));
}

function exactString(value) {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Verify a bearer token from a configured issuer. Discovery and JWKS are read
 * only from that issuer's HTTPS origin. Provisioning and grants are separate:
 * authenticate() never creates an account or infers an owner from email.
 */
export function createOAuthVerifier({ issuer, audience, fetcher = fetch, now = () => Date.now(), cacheMs = 300000 }) {
  if (!exactString(issuer) || !exactString(audience)) throw new Error('issuer_and_audience_required');
  const issuerUrl = new URL(issuer);
  if (issuerUrl.protocol !== 'https:' || issuerUrl.username || issuerUrl.password || issuerUrl.hash || issuerUrl.search || issuer.endsWith('/') || issuer !== issuerUrl.href.replace(/\/$/, '')) {
    throw new Error('invalid_issuer');
  }
  let keys = null;
  let expiresAt = 0;

  async function loadKeys(force = false) {
    if (!force && keys && now() < expiresAt) return keys;
    const discoveryUrl = new URL(issuer + '/.well-known/openid-configuration');
    const discoveryResponse = await fetcher(discoveryUrl, { signal: AbortSignal.timeout(5000) });
    if (!discoveryResponse.ok) throw new Error('identity_provider_unavailable');
    const discovery = await discoveryResponse.json();
    if (discovery.issuer !== issuer || !exactString(discovery.jwks_uri)) throw new Error('invalid_discovery');
    const jwksUrl = new URL(discovery.jwks_uri);
    if (jwksUrl.protocol !== 'https:' || jwksUrl.origin !== issuerUrl.origin || jwksUrl.username || jwksUrl.password || jwksUrl.hash) {
      throw new Error('invalid_jwks_location');
    }
    const jwksResponse = await fetcher(jwksUrl, { signal: AbortSignal.timeout(5000) });
    if (!jwksResponse.ok) throw new Error('identity_provider_unavailable');
    const jwks = await jwksResponse.json();
    if (!Array.isArray(jwks.keys) || jwks.keys.length > 20) throw new Error('invalid_jwks');
    keys = jwks.keys.filter(key => key && key.use !== 'enc' && typeof key.kid === 'string' && (!key.alg || algorithms.has(key.alg)));
    expiresAt = now() + cacheMs;
    return keys;
  }

  return async function authenticate(token) {
    if (!exactString(token) || token.length > 8192) return null;
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const header = jsonPart(parts[0]);
      const claims = jsonPart(parts[1]);
      if (!algorithms.has(header.alg) || !exactString(header.kid) || (header.typ && header.typ !== 'JWT' && header.typ !== 'at+jwt')) return null;
      const seconds = Math.floor(now() / 1000);
      if (claims.iss !== issuer || !(claims.aud === audience || (Array.isArray(claims.aud) && claims.aud.includes(audience))) ||
          !exactString(claims.sub) || !exactString(claims.client_id) || !exactString(claims.sid) ||
          !Number.isInteger(claims.exp) || claims.exp <= seconds ||
          (claims.nbf !== undefined && (!Number.isInteger(claims.nbf) || claims.nbf > seconds)) ||
          (claims.iat !== undefined && (!Number.isInteger(claims.iat) || claims.iat > seconds + 60))) return null;
      let candidates = (await loadKeys()).filter(key => key.kid === header.kid && (!key.alg || key.alg === header.alg));
      if (!candidates.length) candidates = (await loadKeys(true)).filter(key => key.kid === header.kid && (!key.alg || key.alg === header.alg));
      if (candidates.length !== 1) return null;
      const key = candidates[0];
      if ((header.alg === 'RS256' && key.kty !== 'RSA') || (header.alg === 'ES256' && key.kty !== 'EC')) return null;
      const publicKey = createPublicKey({ key, format: 'jwk' });
      const signature = decodePart(parts[2]);
      if (!verifySignature(algorithms.get(header.alg), Buffer.from(parts[0] + '.' + parts[1]),
        header.alg === 'ES256' ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey, signature)) return null;
      return { issuer: claims.iss, subject: claims.sub, clientId: claims.client_id, sessionId: claims.sid };
    } catch {
      return null;
    }
  };
}
