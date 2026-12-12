import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import postgres from 'postgres';
import { createOAuthVerifier } from '../services/mcp/oauth-verifier.mjs';
import { postgresIdentityLookup } from '../services/mcp/identity.mjs';
import { createRepositoryProjectionHandler, makeRepositoryProjectionFactory } from '../services/mcp/repository-projection.mjs';

const socket = process.env.MATRIX4_SOCKET_DIR;
if (!process.env.GITHUB_ACTIONS || !socket?.includes('matrix4-socket.')) {
  throw new Error('Disposable GitHub Actions Unix socket required');
}
const issuer = 'https://synthetic.invalid';
const resource = 'https://synthetic.invalid/mcp';
const owners = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'lab-key', alg: 'RS256', use: 'sig' };

function token(subject, session, overrides = {}) {
  const header = { typ: 'at+jwt', alg: 'RS256', kid: 'lab-key' };
  const claims = { iss: issuer, aud: resource, sub: subject, client_id: 'lab-client', sid: session,
    iat: Math.floor(Date.now() / 1000) - 10, exp: Math.floor(Date.now() / 1000) + 300, ...overrides };
  const input = [header, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), pair.privateKey).toString('base64url');
}

async function call(handler, bearer, method, params) {
  const response = await handler(new Request(resource, { method: 'POST', headers: {
    Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }));
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { plain: text }; }
  return { status: response.status, body };
}

test('MCP 1.8.0 portable reads use actual repository SQL, PostgreSQL roles and two synthetic identities', { timeout: 30000 }, async () => {
  const options = { path: socket + '/.s.PGSQL.5432', prepare: false, max: 4, connect_timeout: 5 };
  const admin = postgres('postgres://postgres@localhost/matrix_dev', options);
  const auth = postgres('postgres://matrix_dev_auth@localhost/matrix_dev', { ...options, max: 2 });
  const app = makeRepositoryProjectionFactory('postgres://matrix_dev_app@localhost/matrix_dev', options);
  try {
    // Lab-only NOINHERIT logins assume their separate roles per transaction.
    for (const [index, owner] of owners.entries()) {
      const principal = (await admin`select id from matrix_auth.principals where owner_id=${owner}::uuid`)[0].id;
      await admin`insert into matrix_auth.sessions(principal_id,session_id,active)
        values(${principal}::uuid,${'session-' + index},true)`;
      await admin`insert into matrix_auth.grants(owner_id,client_id,role,active)
        values(${owner}::uuid,'lab-client','reader',true)`;
    }
    const verifyToken = createOAuthVerifier({ issuer, audience: resource, fetcher: async url =>
      String(url).endsWith('/.well-known/openid-configuration')
        ? Response.json({ issuer, jwks_uri: issuer + '/keys' })
        : Response.json({ keys: [jwk] }),
    });
    const lookupIdentity = postgresIdentityLookup(auth, true);
    assert.equal((await lookupIdentity({ issuer, subject: 'a', clientId: 'lab-client',
      sessionId: 'session-0' })).owner_id, owners[0]);
    const handler = createRepositoryProjectionHandler({ verifyToken,
      lookupIdentity, backendFactory: app, resource, issuer, sink: () => {} });
    const a = token('a', 'session-0');
    const b = token('b', 'session-1');

    const catalog = await call(handler, a, 'tools/list', {});
    assert.equal(catalog.status, 200);
    assert.deepEqual(catalog.body.result.tools.map(item => item.name).sort(), ['fetch', 'list_recent', 'status']);

    const statusA = await call(handler, a, 'tools/call', { name: 'status', arguments: {} });
    const statusB = await call(handler, b, 'tools/call', { name: 'status', arguments: {} });
    assert.equal(statusA.body.result.structuredContent.memories, 2);
    assert.equal(statusB.body.result.structuredContent.memories, 1);
    assert.equal(statusA.body.result.structuredContent.schema_version, null);
    assert.equal(statusA.body.result.structuredContent.canonical_contract, 'unverified');
    assert.deepEqual(statusA.body.result.structuredContent.permissions.sort(), ['fetch', 'list_recent', 'status']);

    const listA = await call(handler, a, 'tools/call', { name: 'list_recent', arguments: { limit: 1 } });
    const first = listA.body.result.structuredContent;
    assert.equal(first.items.length, 1);
    assert.ok(first.next_cursor);
    const second = (await call(handler, a, 'tools/call', { name: 'list_recent',
      arguments: { limit: 1, cursor: first.next_cursor } })).body.result.structuredContent;
    assert.equal(second.items.length, 1);
    assert.notEqual(first.items[0].id, second.items[0].id);
    const listB = (await call(handler, b, 'tools/call', { name: 'list_recent', arguments: {} })).body.result.structuredContent;
    assert.equal(listB.items.length, 1);
    assert.ok(![first.items[0].id, second.items[0].id].includes(listB.items[0].id));

    const idA = first.items[0].id;
    const idB = listB.items[0].id;
    const own = await call(handler, a, 'tools/call', { name: 'fetch', arguments: { id: idA } });
    assert.equal(own.body.result.structuredContent.memory.id, idA);
    assert.equal(own.body.result.structuredContent.memory.currentness, 'active_candidate');
    assert.ok(!Object.hasOwn(own.body.result.structuredContent.memory, 'embedding'));
    assert.equal((await call(handler, b, 'tools/call', { name: 'fetch', arguments: { id: idA } })).body.result.isError, true);
    assert.equal((await call(handler, a, 'tools/call', { name: 'fetch', arguments: { id: idB } })).body.result.isError, true);
    const unavailable = await call(handler, a, 'tools/call', { name: 'related', arguments: { id: idA } });
    assert.ok(unavailable.body.error || unavailable.body.result?.isError);

    assert.equal((await admin`select recall_count from public.memory_nodes where id=${idA}::uuid`)[0].recall_count, 1);
    assert.equal((await admin`select count(*)::int as n from public.retrieval_history where owner_id=${owners[0]}::uuid`)[0].n, 1);
    assert.equal((await admin`select count(*)::int as n from public.retrieval_history where owner_id=${owners[1]}::uuid`)[0].n, 0);
    await assert.rejects(auth`select count(*) from public.memory_nodes`, /permission denied/);
    const memoryLogin = postgres('postgres://matrix_dev_app@localhost/matrix_dev', options);
    try { await assert.rejects(memoryLogin`select count(*) from matrix_auth.principals`, /permission denied/); }
    finally { await memoryLogin.end(); }
    await admin`update matrix_auth.sessions set active=false where session_id='session-1'`;
    assert.equal((await call(handler, b, 'tools/call', { name: 'status', arguments: {} })).status, 403);
    assert.equal((await call(handler, token('a', 'session-0', { aud: 'https://wrong.invalid' }),
      'tools/call', { name: 'status', arguments: {} })).status, 401);
    console.log('MCP repository projection PASS: catalog 3/8, status/list_recent/fetch, owner RLS, history, role separation, revocation');
  } finally {
    await Promise.allSettled([app.close(), auth.end(), admin.end()]);
  }
});
