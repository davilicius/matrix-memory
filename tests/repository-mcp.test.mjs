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

test('MCP 1.8.0 portable reads and atomic writes use repository SQL and two synthetic identities', { timeout: 30000 }, async () => {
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
    assert.deepEqual(catalog.body.result.tools.map(item => item.name).sort(), ['fetch', 'list_recent', 'related', 'resolve_current', 'search', 'status']);
    assert.match(catalog.body.result.tools.find(item => item.name === 'search').description, /DEV léxico/);
    assert.match(catalog.body.result.tools.find(item => item.name === 'resolve_current').description, /DEV léxico/);

    const statusA = await call(handler, a, 'tools/call', { name: 'status', arguments: {} });
    const statusB = await call(handler, b, 'tools/call', { name: 'status', arguments: {} });
    assert.equal(statusA.body.result.structuredContent.memories, 2);
    assert.equal(statusB.body.result.structuredContent.memories, 1);
    assert.equal(statusA.body.result.structuredContent.schema_version, null);
    assert.equal(statusA.body.result.structuredContent.canonical_contract, 'unverified');
    assert.deepEqual(statusA.body.result.structuredContent.permissions.sort(), ['fetch', 'list_recent', 'related', 'resolve_current', 'search', 'status']);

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
    const unrelated = await call(handler, a, 'tools/call', { name: 'related', arguments: { id: idA } });
    assert.equal(unrelated.body.result.structuredContent.id, idA);
    assert.equal(unrelated.body.result.structuredContent.memories.length, 0);
    assert.equal((await call(handler, b, 'tools/call', { name: 'related', arguments: { id: idA } })).body.result.isError, true);

    assert.equal((await admin`select recall_count from public.memory_nodes where id=${idA}::uuid`)[0].recall_count, 1);
    assert.equal((await admin`select count(*)::int as n from public.retrieval_history where owner_id=${owners[0]}::uuid`)[0].n, 1);
    assert.equal((await admin`select count(*)::int as n from public.retrieval_history where owner_id=${owners[1]}::uuid`)[0].n, 0);
    await assert.rejects(auth`select count(*) from public.memory_nodes`, /permission denied/);
    const memoryLogin = postgres('postgres://matrix_dev_app@localhost/matrix_dev', options);
    try { await assert.rejects(memoryLogin`select count(*) from matrix_auth.principals`, /permission denied/); }
    finally { await memoryLogin.end(); }

    await admin`update matrix_auth.grants set role='manager' where owner_id=${owners[0]}::uuid`;
    assert.deepEqual((await call(handler, a, 'tools/list', {})).body.result.tools.map(item => item.name).sort(),
      ['fetch', 'list_recent', 'related', 'remember', 'resolve_current', 'search', 'status', 'supersede']);
    const replacement = (event_key, title, relations = []) => ({
      event_key, memory_type: 'fact', title, content: 'Synthetic content for ' + title,
      source: { type: 'note', title: 'Synthetic source' }, relations,
    });
    const newArgs = replacement('synthetic:a:related', 'A related memory',
      [{ target_node_id: idA, type: 'related_to' }]);
    const saved = (await call(handler, a, 'tools/call', { name: 'remember', arguments: newArgs })).body.result;
    assert.equal(saved.isError, undefined, JSON.stringify(saved));
    const newId = saved.structuredContent.memory_id;
    assert.ok(newId);
    const retry = (await call(handler, a, 'tools/call', { name: 'remember', arguments: newArgs })).body.result;
    assert.equal(retry.structuredContent.status, 'existing');
    assert.equal(retry.structuredContent.memory_id, newId);
    assert.equal(retry.structuredContent.same_content, true);
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where owner_id=${owners[0]}::uuid and event_key='synthetic:a:related'`)[0].n, 1);
    const related = (await call(handler, a, 'tools/call', { name: 'related', arguments: { id: idA, hops: 1 } })).body.result;
    assert.equal(related.isError, undefined, JSON.stringify(related));
    assert.ok(related.structuredContent.memories.some(item => item.node_id === newId || item.id === newId));
    assert.ok(related.structuredContent.direct_relations.some(item => item.source_node_id === newId && item.target_node_id === idA));
    assert.equal((await call(handler, b, 'tools/call', { name: 'related', arguments: { id: newId } })).body.result.isError, true);
    const hopTwo = (await call(handler, a, 'tools/call', { name: 'remember', arguments:
      replacement('synthetic:a:hop2', 'Second hop', [{ target_node_id: newId, type: 'related_to' }]) })).body.result;
    assert.equal(hopTwo.isError, undefined, JSON.stringify(hopTwo));
    const hopTwoId = hopTwo.structuredContent.memory_id;
    const oneHop = (await call(handler, a, 'tools/call', { name: 'related', arguments: { id: idA, hops: 1 } })).body.result.structuredContent;
    const twoHops = (await call(handler, a, 'tools/call', { name: 'related', arguments: { id: idA, hops: 2 } })).body.result.structuredContent;
    assert.ok(!oneHop.memories.some(item => item.node_id === hopTwoId || item.id === hopTwoId));
    assert.ok(twoHops.memories.some(item => item.node_id === hopTwoId || item.id === hopTwoId));
    assert.equal((await call(handler, b, 'tools/call', { name: 'related', arguments: { id: hopTwoId, hops: 2 } })).body.result.isError, true);

    const spanish = (await call(handler, a, 'tools/call', { name: 'remember', arguments: {
      ...replacement('synthetic:a:spanish', 'Proyecto Chilango documentación'),
      content: 'Decisión documentada del proyecto Chilango para pruebas sintéticas.',
      entities: [{ kind: 'project', name: 'Proyecto Chilango' }],
      occurred_at: '2026-01-20T12:00:00Z',
    } })).body.result;
    assert.equal(spanish.isError, undefined, JSON.stringify(spanish));
    const spanishId = spanish.structuredContent.memory_id;
    const lexical = (await call(handler, a, 'tools/call', { name: 'search', arguments: {
      query: 'proyecto Chilango', limit: 8, hops: 1,
    } })).body.result;
    assert.equal(lexical.isError, undefined, JSON.stringify(lexical));
    assert.equal(lexical.structuredContent.mode, 'text_fallback');
    assert.equal(lexical.structuredContent.semantic, false);
    assert.equal(lexical.structuredContent.semantic_equivalence, 'unverified');
    assert.ok(lexical.structuredContent.hits.some(item => item.id === spanishId));
    const filtered = (await call(handler, a, 'tools/call', { name: 'search', arguments: {
      query: 'Chilango', memory_types: ['decision'], limit: 8,
    } })).body.result.structuredContent;
    assert.equal(filtered.hits.length, 0);
    const after = (await call(handler, a, 'tools/call', { name: 'search', arguments: {
      query: 'Chilango', occurred_after: '2027-01-01T00:00:00Z', limit: 8,
    } })).body.result.structuredContent;
    assert.equal(after.hits.length, 0);
    const misspelled = (await call(handler, a, 'tools/call', { name: 'search', arguments: {
      query: 'Chilangoo', limit: 8,
    } })).body.result;
    assert.equal(misspelled.isError, undefined, JSON.stringify(misspelled));
    assert.equal(misspelled.structuredContent.hits.length, 0);
    assert.ok(misspelled.structuredContent.spelling_candidates.some(item => item.id === spanishId),
      JSON.stringify({ context: misspelled.structuredContent.spelling_context,
        candidates: misspelled.structuredContent.spelling_candidates.map(item => item.title) }));
    const current = (await call(handler, a, 'tools/call', { name: 'resolve_current', arguments: {
      query: 'Proyecto Chilango', limit: 8,
    } })).body.result;
    assert.equal(current.isError, undefined, JSON.stringify(current));
    assert.equal(current.structuredContent.mode, 'text_fallback');
    assert.equal(current.structuredContent.degradation, 'lexical_dev_only');
    assert.ok(current.structuredContent.recent_topic_candidates.some(item => item.id === spanishId));
    const noCrossSearch = (await call(handler, b, 'tools/call', { name: 'search', arguments: {
      query: 'Chilango', limit: 8,
    } })).body.result.structuredContent;
    assert.equal(noCrossSearch.hits.length, 0);
    assert.equal(noCrossSearch.spelling_candidates.length, 0);
    assert.equal((await call(handler, b, 'tools/call', { name: 'resolve_current', arguments: {
      query: 'Proyecto Chilango', limit: 8,
    } })).body.result.structuredContent.recent_topic_candidates.length, 0);

    await admin`update matrix_auth.grants set role='manager' where owner_id=${owners[1]}::uuid`;
    const crossArgs = replacement('synthetic:b:cross', 'Cross account attempt',
      [{ target_node_id: idA, type: 'related_to' }]);
    assert.equal((await call(handler, b, 'tools/call', { name: 'remember', arguments: crossArgs })).body.result.isError, true);
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where owner_id=${owners[1]}::uuid and event_key='synthetic:b:cross'`)[0].n, 0);
    const bSaved = (await call(handler, b, 'tools/call', { name: 'remember', arguments: replacement('synthetic:shared', 'B private') })).body.result;
    const aSaved = (await call(handler, a, 'tools/call', { name: 'remember', arguments: replacement('synthetic:shared', 'A private') })).body.result;
    assert.equal(bSaved.isError, undefined, JSON.stringify(bSaved));
    assert.equal(aSaved.isError, undefined, JSON.stringify(aSaved));
    assert.notEqual(bSaved.structuredContent.memory_id, aSaved.structuredContent.memory_id);
    const concurrentArgs = replacement('synthetic:a:concurrent', 'A concurrent retry');
    const concurrent = await Promise.all(Array.from({ length: 3 }, () =>
      call(handler, a, 'tools/call', { name: 'remember', arguments: concurrentArgs })));
    assert.ok(concurrent.every(item => !item.body.result?.isError), JSON.stringify(concurrent));
    assert.deepEqual(concurrent.map(item => item.body.result.structuredContent.status).sort(),
      ['created', 'existing', 'existing']);
    assert.equal(new Set(concurrent.map(item => item.body.result.structuredContent.memory_id)).size, 1);
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where owner_id=${owners[0]}::uuid and event_key='synthetic:a:concurrent'`)[0].n, 1);

    const target = (await call(handler, a, 'tools/call', { name: 'fetch', arguments: { id: idA } })).body.result.structuredContent.memory;
    const supersedeArgs = { target_id: idA, expected_updated_at: target.updated_at, scope: 'full',
      reason: 'Synthetic correction', replacement: replacement('synthetic:a:supersede', 'A corrected memory') };
    const superseded = (await call(handler, a, 'tools/call', { name: 'supersede', arguments: supersedeArgs })).body.result;
    assert.equal(superseded.isError, undefined, JSON.stringify(superseded));
    const supersedeRetry = (await call(handler, a, 'tools/call', { name: 'supersede', arguments: supersedeArgs })).body.result;
    assert.equal(supersedeRetry.isError, undefined, JSON.stringify(supersedeRetry));
    assert.equal(supersedeRetry.structuredContent.status, 'existing');
    assert.equal((await admin`select lifecycle_status from public.memory_nodes where id=${idA}::uuid`)[0].lifecycle_status, 'superseded');
    assert.equal((await admin`select count(*)::int as n from public.memory_edges where owner_id=${owners[0]}::uuid and target_node_id=${idA}::uuid and relation_type='supersedes'`)[0].n, 1);
    assert.equal((await admin`select count(*)::int as n from public.memory_versions where owner_id=${owners[0]}::uuid and memory_node_id=${idA}::uuid`)[0].n, 1);
    const partialTarget = (await call(handler, a, 'tools/call', { name: 'fetch', arguments: { id: newId } })).body.result.structuredContent.memory;
    const partialArgs = { target_id: newId, expected_updated_at: partialTarget.updated_at, scope: 'partial',
      reason: 'Synthetic limited correction', replacement: replacement('synthetic:a:partial', 'A partial correction') };
    const partial = (await call(handler, a, 'tools/call', { name: 'supersede', arguments: partialArgs })).body.result;
    assert.equal(partial.isError, undefined, JSON.stringify(partial));
    assert.equal(partial.structuredContent.scope, 'partial');
    assert.equal((await admin`select lifecycle_status from public.memory_nodes where id=${newId}::uuid`)[0].lifecycle_status, 'active');
    const versions = await admin`select version_no,snapshot->>'lifecycle_status' as prior_status,change_reason
      from public.memory_versions where owner_id=${owners[0]}::uuid and memory_node_id=${newId}::uuid`;
    assert.equal(versions.length, 1);
    assert.equal(versions[0].version_no, 1);
    assert.equal(versions[0].prior_status, 'active');
    assert.match(versions[0].change_reason, /Matrix supersession: partial/);
    assert.equal((await call(handler, a, 'tools/call', { name: 'fetch', arguments: { id: newId } })).body.result.structuredContent.memory.currentness,
      'partially_replaced');
    const partialRetry = (await call(handler, a, 'tools/call', { name: 'supersede', arguments: partialArgs })).body.result;
    assert.equal(partialRetry.structuredContent.status, 'existing');
    assert.equal((await admin`select count(*)::int as n from public.memory_versions where owner_id=${owners[0]}::uuid and memory_node_id=${newId}::uuid`)[0].n, 1);
    const stale = (await call(handler, a, 'tools/call', { name: 'supersede', arguments: {
      ...supersedeArgs, replacement: replacement('synthetic:a:stale', 'A stale correction'),
    } })).body.result;
    assert.equal(stale.isError, true);
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where owner_id=${owners[0]}::uuid and event_key='synthetic:a:stale'`)[0].n, 0);
    assert.equal((await call(handler, b, 'tools/call', { name: 'supersede', arguments: {
      ...supersedeArgs, replacement: replacement('synthetic:b:supersede', 'B cross attempt'),
    } })).body.result.isError, true);
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where owner_id=${owners[1]}::uuid and event_key='synthetic:b:supersede'`)[0].n, 0);
    await admin`update matrix_auth.sessions set active=false where session_id='session-1'`;
    assert.equal((await call(handler, b, 'tools/call', { name: 'status', arguments: {} })).status, 403);
    assert.equal((await call(handler, token('a', 'session-0', { aud: 'https://wrong.invalid' }),
      'tools/call', { name: 'status', arguments: {} })).status, 401);
    console.log('MCP repository projection PASS: catalog 8/8 DEV lexical, two-hop related, partial archive, idempotent writes, spelling, temporal, two owners, FORCE RLS');
  } finally {
    await Promise.allSettled([app.close(), auth.end(), admin.end()]);
  }
});
