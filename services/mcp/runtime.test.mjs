import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createOAuthVerifier } from './oauth-verifier.mjs';
import { postgresIdentityLookup } from './identity.mjs';
import { createSelfHostedHandler } from './runtime.mjs';
import { fixtureBackendFactory } from './test-backend.mjs';

const issuer = 'https://id.example.test/realm';
const resource = 'https://matrix.example.test/mcp';
const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
function token(subject, clientId, sessionId, overrides = {}, key = pair.privateKey) {
  const header = { typ: 'at+jwt', alg: 'RS256', kid: 'fixture-key' };
  const claims = { iss: issuer, aud: resource, sub: subject, client_id: clientId, sid: sessionId, iat: Math.floor(Date.now() / 1000) - 10, exp: Math.floor(Date.now() / 1000) + 300, ...overrides };
  const input = [header, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), key).toString('base64url');
}
function sqlTag(db) {
  return async (strings, ...values) => {
    const query = strings.reduce((text, piece, index) => text + piece + (index < values.length ? '$' + (index + 1) : ''), '');
    return (await db.query(query, values)).rows;
  };
}
function request(bearer, name, args = {}) {
  return new Request(resource, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method: 'tools/call', params: { name, arguments: args } }),
  });
}
async function invoke(handler, bearer, name, args = {}) {
  const response = await handler(request(bearer, name, args));
  return { status: response.status, body: await response.json().catch(() => null) };
}
const memory = (event_key, title, content, relations) => ({ event_key, memory_type: 'fact', title, content, source: { type: 'note' }, ...(relations ? { relations } : {}) });

test('eight MCP tools use verified owner, RLS, independent cache/history and fail closed across concurrent accounts', { timeout: 30000 }, async () => {
  const db = new PGlite();
  try {
    await db.exec(readFileSync(new URL('../../profiles/self-hosted/migrations/0001_identity.sql', import.meta.url), 'utf8'));
    await db.exec(readFileSync(new URL('../../profiles/self-hosted/fixtures/rls.sql', import.meta.url), 'utf8'));
    for (const [subject, owner, client, session] of [['synthetic-a', ownerA, 'client-a', 'session-a'], ['synthetic-b', ownerB, 'client-b', 'session-b']]) {
      const principal = (await db.query('insert into matrix_auth.principals(issuer,subject,owner_id,active) values($1,$2,$3,true) returning id', [issuer, subject, owner])).rows[0];
      await db.query('insert into matrix_auth.sessions(principal_id,session_id,active) values($1,$2,true)', [principal.id, session]);
      await db.query('insert into matrix_auth.grants(owner_id,client_id,role,active) values($1,$2,$3,true)', [owner, client, 'manager']);
    }
    const verifyToken = createOAuthVerifier({ issuer, audience: resource, fetcher: async url =>
      String(url).endsWith('/.well-known/openid-configuration')
        ? Response.json({ issuer, jwks_uri: issuer + '/keys' })
        : Response.json({ keys: [jwk] }),
    });
    const handler = createSelfHostedHandler({ verifyToken, lookupIdentity: postgresIdentityLookup(sqlTag(db)), backendFactory: fixtureBackendFactory(db), resource, issuer, sink: () => {} });
    const a = token('synthetic-a', 'client-a', 'session-a');
    const b = token('synthetic-b', 'client-b', 'session-b');
    const first = await invoke(handler, a, 'remember', memory('same:event', 'Alpha', 'alpha-secret'));
    assert.equal(first.status, 200);
    const idA = first.body.result.structuredContent.memory_id;
    const duplicate = await invoke(handler, a, 'remember', memory('same:event', 'Alpha', 'alpha-secret'));
    assert.equal(duplicate.body.result.structuredContent.status, 'existing');
    const other = await invoke(handler, b, 'remember', memory('same:event', 'Beta', 'beta-secret'));
    assert.equal(other.status, 200);
    const idB = other.body.result.structuredContent.memory_id;
    assert.notEqual(idA, idB);
    await db.transaction(async tx => {
      await tx.exec('set local role matrix_fixture_runtime');
      assert.equal((await tx.query('select count(*)::int n from matrix_fixture.memories')).rows[0].n, 0);
      await tx.query("select set_config('matrix.owner',$1,true)", [ownerA]);
      assert.equal((await tx.query('select count(*)::int n from matrix_fixture.memories')).rows[0].n, 1);
    });
    await assert.rejects(db.transaction(async tx => {
      await tx.exec('set local role matrix_fixture_runtime');
      await tx.query("select set_config('matrix.owner',$1,true)", [ownerA]);
      await tx.query('insert into matrix_fixture.memories(owner_id,event_key,title,content) values($1,$2,$3,$4)', [ownerB, 'forged', 'Forged', 'synthetic']);
    }), /row-level security policy/);

    for (const [bearer, expected] of [[a, idA], [b, idB]]) {
      const listed = await invoke(handler, bearer, 'list_recent');
      assert.deepEqual(listed.body.result.structuredContent.items.map(item => item.id), [expected]);
      const status = await invoke(handler, bearer, 'status');
      assert.equal(status.body.result.structuredContent.memories, 1);
      const fetched = await invoke(handler, bearer, 'fetch', { id: expected });
      assert.equal(fetched.body.result.structuredContent.memory.id, expected);
      const related = await invoke(handler, bearer, 'related', { id: expected });
      assert.deepEqual(related.body.result.structuredContent.relations, []);
    }
    const aSearch = await invoke(handler, a, 'search', { query: 'alpha-secret' });
    assert.deepEqual(aSearch.body.result.structuredContent.hits.map(hit => hit.id), [idA]);
    const bSearch = await invoke(handler, b, 'search', { query: 'alpha-secret' });
    assert.deepEqual(bSearch.body.result.structuredContent.hits, []);
    const current = await invoke(handler, a, 'resolve_current', { query: 'alpha-secret' });
    assert.deepEqual(current.body.result.structuredContent.hits.map(hit => hit.id), [idA]);

    const crossFetch = await invoke(handler, b, 'fetch', { id: idA });
    assert.equal(crossFetch.body.result.isError, true);
    const crossRelated = await invoke(handler, b, 'related', { id: idA });
    assert.equal(crossRelated.body.result.isError, true);
    const crossRelation = await invoke(handler, b, 'remember', memory('bad:relation', 'Bad', 'synthetic', [{ type: 'related_to', target_node_id: idA }]));
    assert.equal(crossRelation.body.result.isError, true);
    assert.equal((await invoke(handler, b, 'status')).body.result.structuredContent.memories, 1);

    const before = (await invoke(handler, a, 'fetch', { id: idA })).body.result.structuredContent.memory.updated_at;
    const replacement = await invoke(handler, a, 'supersede', { target_id: idA, expected_updated_at: new Date(before).toISOString(), scope: 'full', reason: 'synthetic correction', replacement: memory('alpha:replacement', 'Alpha newer', 'alpha-new') });
    assert.equal(replacement.status, 200);
    const relation = await invoke(handler, a, 'related', { id: idA });
    assert.equal(relation.body.result.structuredContent.relations.length, 1);
    const deniedSupersede = await invoke(handler, b, 'supersede', { target_id: idA, expected_updated_at: new Date(before).toISOString(), scope: 'full', reason: 'synthetic', replacement: memory('beta:bad', 'Bad', 'synthetic') });
    assert.equal(deniedSupersede.body.result.isError, true);

    const concurrent = await Promise.all(Array.from({ length: 12 }, (_, i) => invoke(handler, i % 2 ? b : a, 'search', { query: i % 2 ? 'beta-secret' : 'alpha-secret' })));
    concurrent.forEach((result, i) => assert.deepEqual(result.body.result.structuredContent.hits.map(hit => hit.id), [i % 2 ? idB : idA]));
    const cache = (await db.query('select owner_id,query,result_ids from matrix_fixture.query_cache where query=$1 order by owner_id', ['alpha-secret'])).rows;
    assert.deepEqual(cache.map(row => [row.owner_id, row.result_ids]), [[ownerA, [idA]], [ownerB, []]]);
    const history = (await db.query('select owner_id,result_id from matrix_fixture.history where result_id is not null')).rows;
    assert.ok(history.every(row => row.owner_id === ownerA ? row.result_id !== idB : row.result_id !== idA));

    await db.query('update matrix_auth.grants set role=$1 where owner_id=$2', ['reader', ownerB]);
    assert.equal((await invoke(handler, b, 'remember', memory('beta:denied', 'Denied', 'synthetic'))).status, 403);
    await db.query('update matrix_auth.sessions set active=false where session_id=$1', ['session-b']);
    assert.equal((await invoke(handler, b, 'status')).status, 403);
    assert.equal((await invoke(handler, token('synthetic-a', 'client-a', 'session-a', { aud: 'https://other.example.test' }), 'status')).status, 401);
    const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
    assert.equal((await invoke(handler, token('synthetic-a', 'client-a', 'session-a', {}, foreign.privateKey), 'status')).status, 401);
  } finally {
    await db.close();
  }
});
