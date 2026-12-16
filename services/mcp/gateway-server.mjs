// Installed gateway entry point. No listener or real access without explicit
// nonsecret configuration and an external IdP with online introspection.
import { readFileSync } from 'node:fs';
import { createOAuthVerifier } from './oauth-verifier.mjs';
import { createBridgeIssuer } from './bridge-proof.mjs';
import { createGatewayHandler, createGatewayHttpServer } from './gateway.mjs';

const env = process.env;
if (env.MATRIX_GATEWAY_ENABLED !== 'true' || env.MATRIX_GATEWAY_MODE !== 'real')
  throw new Error('gateway_disabled');
const required = ['MATRIX_IDP_ISSUER','MATRIX_IDP_AUDIENCE','MATRIX_IDP_INTROSPECTION_URL',
  'MATRIX_IDP_INTROSPECTION_AUTH_FILE','MATRIX_SIGNING_KEY_FILE','MATRIX_PROOF_ISSUER',
  'MATRIX_PROOF_AUDIENCE','MATRIX_PROOF_KID','MATRIX_N8N_PRIVATE_URL','MATRIX_GATEWAY_SOCKET'];
for (const key of required) if (!env[key]) throw new Error('missing_' + key.toLowerCase());
const issuer = new URL(env.MATRIX_IDP_ISSUER);
const introspection = new URL(env.MATRIX_IDP_INTROSPECTION_URL);
const n8n = new URL(env.MATRIX_N8N_PRIVATE_URL);
if (issuer.protocol !== 'https:' || introspection.protocol !== 'https:' ||
  issuer.origin !== introspection.origin || n8n.protocol !== 'http:' ||
  n8n.hostname !== '127.0.0.1' || !n8n.pathname.startsWith('/webhook/'))
  throw new Error('invalid_private_boundary');
const secret = readFileSync(env.MATRIX_IDP_INTROSPECTION_AUTH_FILE, 'utf8').trim();
if (!/^[A-Za-z0-9+/=]+$/.test(secret)) throw new Error('invalid_introspection_auth_file');
const verifyJwt = createOAuthVerifier({ issuer: env.MATRIX_IDP_ISSUER, audience: env.MATRIX_IDP_AUDIENCE });
async function authenticate(token) {
  const identity = await verifyJwt(token);
  if (!identity) return null;
  try {
    const response = await fetch(introspection, { method: 'POST',
      headers: { authorization: 'Basic ' + secret, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }), signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const live = await response.json();
    if (live.active !== true || live.iss !== identity.issuer ||
        live.sub !== identity.subject || live.sid !== identity.sessionId ||
        live.client_id !== identity.clientId ||
        !(live.aud === env.MATRIX_IDP_AUDIENCE ||
          (Array.isArray(live.aud) && live.aud.includes(env.MATRIX_IDP_AUDIENCE)))) return null;
    return identity;
  } catch { return null; }
}
const issue = createBridgeIssuer({ authenticate,
  privateKey: readFileSync(env.MATRIX_SIGNING_KEY_FILE),
  issuer: env.MATRIX_PROOF_ISSUER, audience: env.MATRIX_PROOF_AUDIENCE,
  kid: env.MATRIX_PROOF_KID });
const forward = (proof, body) => fetch(n8n, { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-matrix-proof': proof },
  body, signal: AbortSignal.timeout(10000) });
const server = createGatewayHttpServer(createGatewayHandler({ issue, forward,
  resource: env.MATRIX_PROOF_AUDIENCE, authorizationServer: env.MATRIX_IDP_ISSUER }));
server.listen(env.MATRIX_GATEWAY_SOCKET);
process.once('SIGTERM', () => server.close());
