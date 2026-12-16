// Focused disposable n8n 2.50.12 OAuth -> MCP -> owner-bound backend exercise.
// Supply only lab paths and loopback URL; never use an installed n8n DB or Matrix DB.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, chownSync, chmodSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const e = process.env;
assert.equal(e.MATRIX4_DISPOSABLE, 'true');
assert.ok(e.MATRIX4_TEST_STATE?.startsWith('/tmp/matrix4-oauth-dev.'));
assert.ok(e.MATRIX4_BRIDGE_CONFIG?.startsWith(dirname(e.MATRIX4_TEST_STATE) + '/'));
assert.ok(e.MATRIX4_BRIDGE_EVENTS?.startsWith(dirname(e.MATRIX4_TEST_STATE) + '/'));
assert.ok(e.N8N_MODULES_DIR);
const resource = new URL(e.MATRIX4_OAUTH_RESOURCE);
assert.equal(resource.hostname, '127.0.0.1');
assert.equal(resource.protocol, 'http:');
assert.equal(JSON.parse(readFileSync(join(e.N8N_MODULES_DIR, 'n8n/package.json'))).version, '2.50.12');

const sdk = join(e.N8N_MODULES_DIR, '@modelcontextprotocol/sdk/dist/esm/client');
const { Client } = await import(pathToFileURL(join(sdk, 'index.js')));
const { StreamableHTTPClientTransport } = await import(pathToFileURL(join(sdk, 'streamableHttp.js')));
const state = JSON.parse(readFileSync(e.MATRIX4_TEST_STATE, 'utf8'));
const userId = label => state.users[label].id;
const provider = label => {
  const session = state.oauth[label];
  return {
    get redirectUrl() { return 'http://127.0.0.1:8899/callback'; },
    get clientMetadata() { return { client_name: 'Synthetic Matrix DEV client',
      redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    clientInformation: () => session.client,
    tokens: () => session.tokens,
    saveTokens: value => { session.tokens = value; },
    codeVerifier: () => session.verifier,
    saveCodeVerifier: value => { session.verifier = value; },
    redirectToAuthorization: () => { throw new Error('unexpected_interactive_authorization'); },
    discoveryState: () => session.discovery,
    saveDiscoveryState: value => { session.discovery = value; },
  };
};
async function withClient(label, fn) {
  const client = new Client({ name: 'synthetic-matrix-dev', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(resource, { authProvider: provider(label) });
  try { await client.connect(transport); return await fn(client); }
  finally { await client.close(); }
}
async function call(client, name, input) {
  return client.callTool({ name, arguments: { input: typeof input === 'string' ? input : JSON.stringify(input) } });
}
function result(response) {
  assert.equal(response.isError, undefined, JSON.stringify(response.content).slice(0, 240));
  const text = response.content?.find(x => x.type === 'text')?.text;
  assert.ok(text);
  return JSON.parse(text).result;
}
function events() {
  try { return readFileSync(e.MATRIX4_BRIDGE_EVENTS, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); }
  catch { return []; }
}
async function rawInitialize(token) {
  return fetch(resource, { method: 'POST', headers: {
    'content-type': 'application/json', 'accept': 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-11-25', ...(token ? { authorization: 'Bearer ' + token } : {}),
  }, body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'negative-fixture', version: '1' } } }) });
}

assert.equal((await rawInitialize()).status, 401, 'missing token');
assert.equal((await rawInitialize('invalid.synthetic.token')).status, 401, 'invalid token');

const listed = await Promise.all(['a', 'b', 'c'].map(label => withClient(label, async client => {
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(x => x.name).sort(), ['fetch', 'remember', 'search']);
  assert.ok(tools.every(x => !/email|owner|user/i.test(JSON.stringify(x.inputSchema))));
  return { label, count: tools.length };
})));
assert.equal(listed.length, 3);

const beforeC = events().length;
await withClient('c', async client => {
  for (const [name, input] of [
    ['remember', { title: 'C note', content: 'Must not be stored' }],
    ['search', { query: 'synthetic' }],
    ['fetch', { id: randomUUID() }],
  ]) {
    const response = await call(client, name, input);
    assert.equal(response.isError, true, `C ${name} must fail`);
    assert.ok(!JSON.stringify(response).includes('memory_id'));
  }
});
const deniedC = events().slice(beforeC);
assert.equal(deniedC.length, 3);
assert.ok(deniedC.every(x => x.status === 403 && x.backend_attempt === false && x.label === null));

let memoryA, memoryB;
await withClient('a', async client => {
  const forgedInput = JSON.stringify({ title: 'Synthetic amber', content: 'Fixture for A',
    user: userId('c'), owner: userId('b'), email: 'b@example.invalid', owner_id: userId('b') });
  const response = await call(client, 'remember', forgedInput);
  memoryA = result(response).memory_id;
  assert.ok(memoryA);
});
await withClient('b', async client => {
  memoryB = result(await call(client, 'remember',
    { title: 'Synthetic cobalt', content: 'Fixture for B' })).memory_id;
  assert.ok(memoryB && memoryB !== memoryA);
});

await Promise.all([
  withClient('a', async client => {
    const own = result(await call(client, 'fetch', { id: memoryA }));
    assert.equal(own.memory.id, memoryA);
    const cross = await call(client, 'fetch', { id: memoryB });
    assert.ok(cross.isError || result(cross)?.memory?.id !== memoryB);
    const hits = result(await call(client, 'search', { query: 'Synthetic' })).hits;
    assert.ok(hits.some(x => x.id === memoryA));
    assert.ok(!hits.some(x => x.id === memoryB));
  }),
  withClient('b', async client => {
    assert.equal(result(await call(client, 'fetch', { id: memoryB })).memory.id, memoryB);
    const cross = await call(client, 'fetch', { id: memoryA });
    assert.ok(cross.isError || result(cross)?.memory?.id !== memoryA);
    const hits = result(await call(client, 'search', { query: 'Synthetic' })).hits;
    assert.ok(hits.some(x => x.id === memoryB));
    assert.ok(!hits.some(x => x.id === memoryA));
  }),
]);

await withClient('a', async client => {
  const collision = '{"title":"First","title":"Second","content":"Collision fixture",'
    + '"user":"' + userId('c') + '","user":"' + userId('b') + '",'
    + '"owner":"' + userId('b') + '","email":"b@example.invalid"}';
  const response = await call(client, 'remember', collision);
  assert.ok(result(response).memory_id);
});
const aEvents = events().filter(x => x.label === 'a' && x.operation === 'remember' && x.status === 200);
assert.ok(aEvents.length >= 2, 'spoofing and duplicate input stayed mapped to A');

const revoke = await fetch(new URL('/mcp-oauth/revoke', resource), { method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ token: state.oauth.c.tokens.access_token,
    token_type_hint: 'access_token', client_id: state.oauth.c.client.client_id }) });
assert.equal(revoke.status, 200, 'OAuth revocation endpoint');
assert.equal((await rawInitialize(state.oauth.c.tokens.access_token)).status, 401, 'revoked OAuth token');

const config = JSON.parse(readFileSync(e.MATRIX4_BRIDGE_CONFIG, 'utf8'));
config.users[userId('a')].active = false;
const nextConfig = e.MATRIX4_BRIDGE_CONFIG + '.next';
writeFileSync(nextConfig, JSON.stringify(config), { mode: 0o600 });
chownSync(nextConfig, 1, 1);
chmodSync(nextConfig, 0o400);
renameSync(nextConfig, e.MATRIX4_BRIDGE_CONFIG);
await withClient('a', async client => {
  assert.equal((await client.listTools()).tools.length, 3, 'OAuth token A remains valid');
  const before = events().length;
  const response = await call(client, 'search', { query: 'Synthetic' });
  assert.equal(response.isError, true, 'allowlist revocation denies A');
  const last = events().slice(before);
  assert.equal(last.length, 1);
  assert.equal(last[0].backend_attempt, false);
});
await withClient('b', async client => {
  assert.equal(result(await call(client, 'fetch', { id: memoryB })).memory.id, memoryB);
});

// A repeated internal request must be rejected before reaching the backend.
const bridgeConfig = JSON.parse(readFileSync(e.MATRIX4_BRIDGE_CONFIG, 'utf8'));
const requestIdForB = (stamp = Date.now()) =>
  `${stamp}:${randomUUID().replaceAll('-', '').slice(0, 16)}:${userId('b')}`;
const requestId = requestIdForB();
const bridgeHeaders = { 'content-type': 'application/json',
  'x-bridge-secret': bridgeConfig.secret, 'x-n8n-user': userId('b'),
  'x-operation': 'search', 'x-bridge-request-id': requestId };
const bridgeUrl = new URL('http://127.0.0.1:8090/call');
const directCall = () => fetch(bridgeUrl, { method: 'POST', headers: bridgeHeaders,
  body: JSON.stringify({ query: 'synthetic replay fixture' }) });
const first = await directCall();
assert.equal(first.status, 200);
const second = await directCall();
assert.equal(second.status, 409);
assert.equal(events().at(-1)?.backend_attempt, false);

const concurrentId = requestIdForB();
const concurrentHeaders = { ...bridgeHeaders, 'x-bridge-request-id': concurrentId };
const concurrentCall = () => fetch(bridgeUrl, { method: 'POST', headers: concurrentHeaders,
  body: JSON.stringify({ query: 'synthetic concurrent fixture' }) });
const statuses = (await Promise.all([concurrentCall(), concurrentCall()])).map(x => x.status).sort();
assert.deepEqual(statuses, [200, 409], 'atomic concurrent replay');

const staleHeaders = { ...bridgeHeaders,
  'x-bridge-request-id': requestIdForB(Date.now() - 301_000) };
const stale = await fetch(bridgeUrl, { method: 'POST', headers: staleHeaders,
  body: JSON.stringify({ query: 'stale fixture' }) });
assert.equal(stale.status, 408, 'expired request window');
assert.equal(events().at(-1)?.backend_attempt, false);

const expiryId = requestIdForB();
const expiryHeaders = { ...bridgeHeaders, 'x-bridge-request-id': expiryId };
const pending = await fetch(bridgeUrl, { method: 'POST', headers: expiryHeaders,
  body: JSON.stringify({ query: 'expired challenge fixture' }), redirect: 'manual' });
assert.equal(pending.status, 307);
const location = pending.headers.get('location');
assert.ok(location?.startsWith('/commit/'));
const expire = spawnSync('python3', ['-c',
  'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute("update requests set expires_at=0 where request_id=?",(sys.argv[2],)); db.commit()',
  join(dirname(e.MATRIX4_BRIDGE_CONFIG), 'replay.sqlite'), expiryId], { encoding: 'utf8' });
assert.equal(expire.status, 0, 'expire only disposable challenge');
const expiredCommit = await fetch(new URL(location, bridgeUrl), { method: 'POST',
  headers: expiryHeaders, body: JSON.stringify({ query: 'expired challenge fixture' }) });
assert.equal(expiredCommit.status, 409);
assert.equal(events().at(-1)?.backend_attempt, false);

console.log('NATIVE_OAUTH_DEV_PASS', JSON.stringify({ oauth_pkce_users: 3,
  one_route_catalog: true, c_metadata_visible: true, c_all_calls_denied_before_backend: true,
  ab_own_and_cross: true, spoofed_identity_denied: true,
  missing_invalid_revoked_token_denied: true, a_allowlist_revoked_b_survives: true,
  internal_replay_denied_before_backend: true, concurrent_replay_denied: true,
  request_ttl_and_challenge_expiry_denied: true }));
