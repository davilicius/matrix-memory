// One disposable process-level DEV acceptance test; no installed services.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import { test } from 'node:test';
import postgres from 'postgres';

const root = process.env.MATRIX4_SOCKET_DIR;
const container = process.env.MATRIX4_CONTAINER;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && root?.includes('matrix4-gte-socket.') &&
  /^matrix4-gte-[A-Za-z0-9-]+$/.test(container ?? ''));
const issuer = 'https://synthetic.invalid';
const resource = 'https://matrix.example.test/mcp';
const idpSocket = join(root, 'matrix-dev-idp.sock');
const nodeSocket = join(root, 'matrix-dev-es.sock');
const edgeSocket = join(root, 'matrix-dev-edge.sock');
const caPath = join(root, 'matrix-dev-ca.pem');
const caKey = join(root, 'matrix-dev-ca.key');
const keyPath = join(root, 'matrix-dev-leaf.key');
const certPath = join(root, 'matrix-dev-leaf.pem');
const csrPath = join(root, 'matrix-dev-leaf.csr');
const extPath = join(root, 'matrix-dev-ext.cnf');
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'dev-es', alg: 'RS256', use: 'sig' };
function token(subject) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [{ typ: 'at+jwt', alg: 'RS256', kid: 'dev-es' },
    { iss: issuer, aud: resource, sub: subject, client_id: 'gte-dev',
      sid: `gte-${subject}`, iat: now - 1, exp: now + 300 }]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), pair.privateKey).toString('base64url');
}
function request(path, body, bearer, ca) {
  return new Promise((resolve, reject) => {
    const client = https.request({ socketPath: edgeSocket, host: 'matrix.example.test',
      servername: 'matrix.example.test', path, method: body ? 'POST' : 'GET',
      ca, rejectUnauthorized: true, agent: false,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25' } : {}) },
    }, response => {
      const chunks = [];
      const authorized = response.socket.authorized;
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode,
        text: Buffer.concat(chunks).toString(), authorized }));
    });
    client.on('error', reject);
    client.end(body);
  });
}
async function listen(server, path) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  assert.equal(server.address(), path);
}
async function close(server) {
  if (!server) return;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
async function startNode(artifact) {
  const child = spawn('node', ['services/mcp/dev-es.mjs'], { cwd: process.cwd(),
    env: { ...process.env, MATRIX4_DEV_CA: caPath, MATRIX4_DEV_ARTIFACT: artifact },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString().slice(0, 1000); });
  await Promise.race([
    new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => { if (chunk.toString().includes('READY')) resolve(); });
      child.once('exit', code => reject(new Error(`DEV process exited ${code}: ${stderr.slice(-500)}`)));
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('DEV startup timeout')), 10000)),
  ]);
  return child;
}
async function stopNode(child) {
  if (!child) return;
  const ended = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(new Error('DEV shutdown timeout')), 10000))]);
}
test('executable es candidate: private OAuth, queue worker, semantic recall and reversible stop',
  { timeout: 120000 }, async () => {
    const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=Matrix DEV CA', '-keyout', caKey, '-out', caPath);
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=matrix.example.test',
      '-keyout', keyPath, '-out', csrPath);
    writeFileSync(extPath, '[v3_req]\nsubjectAltName=DNS:matrix.example.test,DNS:synthetic.invalid\n');
    openssl('x509', '-req', '-in', csrPath, '-CA', caPath, '-CAkey', caKey,
      '-CAcreateserial', '-days', '1', '-out', certPath, '-extfile', extPath, '-extensions', 'v3_req');
    const ca = readFileSync(caPath);
    const tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
    const idp = https.createServer(tls, (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/.well-known/openid-configuration')
        res.end(JSON.stringify({ issuer, jwks_uri: issuer + '/keys' }));
      else if (req.url === '/keys') res.end(JSON.stringify({ keys: [jwk] }));
      else { res.writeHead(404); res.end('{}'); }
    });
    const edge = https.createServer(tls, (incoming, outgoing) => {
      const upstream = http.request({ socketPath: nodeSocket, path: incoming.url,
        method: incoming.method, headers: incoming.headers }, response => {
        outgoing.writeHead(response.statusCode, response.headers);
        response.pipe(outgoing);
      });
      upstream.on('error', () => { outgoing.writeHead(502); outgoing.end(); });
      incoming.pipe(upstream);
    });
    const db = postgres('postgres://postgres@localhost/matrix_dev',
      { path: root + '/.s.PGSQL.5432', prepare: false, max: 1 });
    let node;
    try {
      await db`insert into matrix_auth.principals(issuer,subject,owner_id,active) values
        (${issuer},'c','33333333-3333-4333-8333-333333333333',true),
        (${issuer},'d','44444444-4444-4444-8444-444444444444',true)`;
      await db`insert into matrix_auth.sessions(principal_id,session_id,active)
        select id,'gte-'||subject,true from matrix_auth.principals where subject in ('c','d')`;
      await db`insert into matrix_auth.grants(owner_id,client_id,role,active)
        select owner_id,'gte-dev','manager',true from matrix_auth.principals where subject in ('c','d')`;
      await listen(idp, idpSocket);
      await listen(edge, edgeSocket);
      node = await startNode('pinned_es');
      assert.deepEqual(JSON.parse((await request('/healthz', undefined, undefined, ca)).text),
        { status: 'ok', profile: 'es' });
      const call = async (subject, name, args = {}) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name, arguments: args } });
        const response = await request('/mcp', body, token(subject), ca);
        assert.equal(response.authorized, true);
        const result = JSON.parse(response.text).result;
        assert.equal(response.status, 200, response.text);
        assert.equal(result.isError, undefined, response.text);
        return result.structuredContent;
      };
      const notes = [];
      for (const subject of ['c', 'd']) {
        const saved = await call(subject, 'remember', { event_key: `exec-${subject}-bike`,
          memory_type: 'fact', title: 'Bicicleta dañada',
          content: 'La bicicleta dejó de funcionar porque se rompió la cadena.',
          source: { type: 'note' } });
        assert.equal(saved.status, 'created');
        notes.push(saved.memory_id);
      }
      assert.notEqual(notes[0], notes[1]);
      const query = 'vehículo de pedales estropeado';
      for (const subject of ['c', 'd']) {
        const pending = await call(subject, 'search', { query, limit: 3, hops: 0 });
        assert.equal(pending.mode, 'text_fallback');
        assert.equal(pending.language_profile, 'es');
      }
      const report = JSON.parse(execFileSync('python3', ['-B', 'services/embeddings/worker.py',
        '--gte-small-dev', '--ci-container', container, '--max-jobs', '4'],
      { encoding: 'utf8', timeout: 90000 }).trim().split('\n').at(-1));
      assert.equal(report.counts.ready, 4);
      assert.equal(report.counts.retry, 0);
      const aSearch = await call('c', 'search', { query, limit: 3, hops: 0 });
      const bSearch = await call('d', 'search', { query, limit: 3, hops: 0 });
      assert.equal(aSearch.mode, 'hybrid_dev_pinned');
      assert.equal(bSearch.mode, 'hybrid_dev_pinned');
      assert.deepEqual(aSearch.hits.map(hit => hit.id), [notes[0]]);
      assert.deepEqual(bSearch.hits.map(hit => hit.id), [notes[1]]);
      const currentA = await call('c', 'resolve_current', { query, limit: 3 });
      const currentB = await call('d', 'resolve_current', { query, limit: 3 });
      assert.equal(currentA.mode, 'hybrid_dev_pinned');
      assert.equal(currentB.mode, 'hybrid_dev_pinned');
      assert.deepEqual(currentA.current_candidates.map(hit => hit.id), [notes[0]]);
      assert.deepEqual(currentB.current_candidates.map(hit => hit.id), [notes[1]]);
      assert.equal((await db`select rolcanlogin from pg_roles where rolname='matrix_owner'`)[0].rolcanlogin, false);
      assert.equal((await db`select count(*)::int as n from matrix_jobs.embedding_jobs
        where resource_id in (${notes[0]}::uuid,${notes[1]}::uuid) and state='done'`)[0].n, 2);
      await stopNode(node); node = null;
      node = await startNode('previous_lexical');
      const previousHealth = JSON.parse((await request('/healthz', undefined, undefined, ca)).text);
      assert.equal(previousHealth.profile, 'previous_lexical');
      const previous = await call('c', 'search', { query, limit: 3, hops: 0 });
      assert.equal(previous.mode, 'text_fallback');
      await stopNode(node); node = null;
      node = await startNode('pinned_es');
      const restored = await call('c', 'search', { query, limit: 3, hops: 0 });
      assert.equal(restored.mode, 'hybrid_dev_pinned');
      assert.deepEqual(restored.hits.map(hit => hit.id), [notes[0]]);
      console.log('EXECUTABLE_ES_DEV ' + JSON.stringify({ profile: 'es',
        sample: { query, relevant: 'bicicleta', lexical_hits: 0, hybrid_top1: 'bicicleta' },
        a_b_isolated: true, worker_ready: report.counts.ready, direct_fixture_vectors: 0,
        previous_profile_started: true, candidate_restarted: true, private_tls: true }));
    } finally {
      await Promise.allSettled([stopNode(node), close(edge), close(idp), db.end()]);
    }
  });
