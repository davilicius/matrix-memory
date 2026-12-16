// DEV-only request-bound identity handoff. No identity is read from MCP arguments.
import { createHash, sign, verify } from 'node:crypto';

const defaultAudience = 'https://matrix.example.test/mcp';
const defaultIssuer = 'https://matrix-bridge.synthetic.invalid';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');

function operation(body) {
  if (!Buffer.isBuffer(body) || body.length > 131072) return null;
  try {
    const rpc = JSON.parse(body.toString('utf8'));
    if (Array.isArray(rpc) || rpc?.jsonrpc !== '2.0') return null;
    if (rpc.method === 'notifications/initialized')
      return rpc.id === undefined ? { name: rpc.method, id: '' } : null;
    if (!['string', 'number'].includes(typeof rpc.id)) return null;
    if (rpc.method === 'initialize')
      return typeof rpc.params?.protocolVersion === 'string' &&
        typeof rpc.params?.clientInfo?.name === 'string' &&
        typeof rpc.params?.capabilities === 'object'
        ? { name: rpc.method, id: String(rpc.id) } : null;
    if (rpc.method === 'tools/list')
      return { name: rpc.method, id: String(rpc.id) };
    if (rpc.method !== 'tools/call' ||
        typeof rpc.params?.name !== 'string' ||
        !/^[a-z_]{2,40}$/.test(rpc.params.name) ||
        typeof rpc.params.arguments !== 'object' ||
        rpc.params.arguments === null || Array.isArray(rpc.params.arguments)) return null;
    return { name: rpc.params.name, id: String(rpc.id) };
  } catch { return null; }
}

export function createBridgeIssuer({ authenticate, privateKey, now = () => Date.now(),
  audience = defaultAudience, issuer = defaultIssuer, kid = 'matrix-dev-bridge' }) {
  return async function issue(oauthToken, body) {
    const identity = await authenticate(oauthToken);
    const call = operation(body);
    if (!identity || !call) return null;
    const seconds = Math.floor(now() / 1000);
    const claims = { iss: issuer, aud: audience, sub: identity.subject,
      client_id: identity.clientId, sid: identity.sessionId, oid: identity.issuer,
      op: call.name, rid: call.id, sha256: digest(body),
      iat: seconds, exp: seconds + 20 };
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT', kid })}.${encode(claims)}`;
    return `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  };
}

export function createBridgeVerifier({ publicKey, now = () => Date.now(), reserve,
  audience = defaultAudience, issuer = defaultIssuer,
  identityIssuer = 'https://synthetic.invalid', kid = 'matrix-dev-bridge' }) {
  const seen = new Map();
  return function verifyProof(token, body) {
    try {
      if (typeof token !== 'string' || token.length > 4096) return null;
      const parts = token.split('.');
      if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      if (header.alg !== 'RS256' || header.typ !== 'JWT' || header.kid !== kid) return null;
      const unsigned = `${parts[0]}.${parts[1]}`;
      if (!verify('RSA-SHA256', Buffer.from(unsigned), publicKey, Buffer.from(parts[2], 'base64url'))) return null;
      const call = operation(body);
      const seconds = Math.floor(now() / 1000);
      if (!call || claims.iss !== issuer || claims.aud !== audience ||
          ![claims.sub, claims.client_id, claims.sid, claims.oid].every(v => typeof v === 'string' && v.length > 0 && v.length < 256) ||
          claims.oid !== identityIssuer || claims.op !== call.name ||
          claims.rid !== call.id || claims.sha256 !== digest(body) ||
          !Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) ||
          claims.iat > seconds || claims.exp <= seconds || claims.exp - claims.iat > 20) return null;
      for (const [key, expiry] of seen) if (expiry <= seconds) seen.delete(key);
      const replayKey = digest(Buffer.from(token));
      if (seen.has(replayKey)) return null;
      const identity = { issuer: claims.oid, subject: claims.sub,
        clientId: claims.client_id, sessionId: claims.sid };
      if (reserve) return Promise.resolve(reserve(replayKey, claims.exp))
        .then(ok => { if (ok) seen.set(replayKey, claims.exp); return ok ? identity : null; })
        .catch(() => null);
      seen.set(replayKey, claims.exp);
      return identity;
    } catch { return null; }
  };
}
