import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import postgres from 'postgres';
import { createOAuthVerifier } from '../services/mcp/oauth-verifier.mjs';
import { createBridgeIssuer } from '../services/mcp/bridge-proof.mjs';
import { createGatewayHandler, createGatewayHttpServer } from '../services/mcp/gateway.mjs';

const root = process.env.MATRIX4_SOCKET_DIR;
const n8n = process.env.MATRIX4_N8N_CONTAINER;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && root?.includes('matrix4-gte-socket.') &&
  /^matrix4-n8n-bridge-[A-Za-z0-9-]+$/.test(n8n ?? ''));
const issuer = 'https://synthetic.invalid';
const audience = 'https://matrix.example.test/bridge';
const bridgeKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oauthKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...oauthKey.publicKey.export({ format: 'jwk' }), kid: 'synthetic-oauth', alg: 'RS256', use: 'sig' };
const authenticate = createOAuthVerifier({ issuer, audience, fetcher: async url =>
  Response.json(url.pathname.endsWith('/keys') ? { keys: [jwk] } :
    { issuer, jwks_uri: issuer + '/keys' }) });
const issue = createBridgeIssuer({ authenticate, privateKey: bridgeKey.privateKey });

function oauthToken(subject) {
  const now = Math.floor(Date.now() / 1000);
  const value = [
    { alg: 'RS256', typ: 'at+jwt', kid: 'synthetic-oauth' },
    { iss: issuer, aud: audience, sub: subject, client_id: 'gte-dev',
      sid: 'gte-' + subject, iat: now, exp: now + 300 },
  ].map(x => Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');
  return value + '.' + sign('RSA-SHA256', Buffer.from(value), oauthKey.privateKey).toString('base64url');
}
function n8nForward(proof, body) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', n8n, 'node', '/tmp/matrix-client.mjs'],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', error = '';
    child.stdout.on('data', x => { output += x; });
    child.stderr.on('data', x => { error += x; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(JSON.parse(output)) :
      reject(new Error('n8n forward failed ' + code + ': ' + error.slice(-180))));
    child.stdin.end(JSON.stringify({ proof, body: body.toString('utf8') }));
  });
}
async function startCandidate() {
  const child = spawn('node', ['services/mcp/dev-es.mjs'], { env: {
    ...process.env, MATRIX4_DEV_CA: join(root, 'matrix-dev-ca.pem'),
    MATRIX4_DEV_BRIDGE_PUBLIC_KEY: join(root, 'matrix-bridge.pub.pem'),
    MATRIX4_DEV_ARTIFACT: 'pinned_es',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', x => { stderr += x.toString().slice(0, 300); });
  await Promise.race([
    new Promise((resolve, reject) => {
      child.stdout.on('data', x => { if (x.toString().includes('READY')) resolve(); });
      child.once('exit', code => reject(new Error('candidate exited ' + code + ': ' + stderr)));
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('candidate startup timeout')), 10000)),
  ]);
  return child;
}
async function stopCandidate(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([ended, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('candidate shutdown timeout')), 10000))]);
}
const count = () => existsSync(join(root, 'n8n-forwarded.count'))
  ? readFileSync(join(root, 'n8n-forwarded.count'), 'utf8').trim().split('\n').length : 0;

test('reference MCP client negotiates and calls through real n8n with persistent replay', { timeout: 120000 }, async () => {
  writeFileSync(join(root, 'matrix-bridge.pub.pem'), bridgeKey.publicKey.export({ format: 'pem', type: 'spki' }));
  writeFileSync(join(root, 'matrix-dev-ca.pem'), 'synthetic runner only\n');
  const db = postgres('postgres://postgres@localhost/matrix_dev',
    { path: root + '/.s.PGSQL.5432', prepare: false, max: 1 });
  let candidate, gateway;
  const clients = [];
  const methods = [];
  try {
    candidate = await startCandidate();
    execFileSync('docker', ['exec', '-d', n8n, 'node', '/tmp/matrix-proxy.mjs'], { stdio: 'ignore' });
    let proxyReady = false;
    for (let i = 0; i < 30; i++) {
      try {
        execFileSync('docker', ['exec', n8n, 'node', '-e',
          "fetch('http://127.0.0.1:8080/').then(r=>process.exit(r.status===404?0:1)).catch(()=>process.exit(1))"],
        { stdio: 'ignore' });
        proxyReady = true; break;
      } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    assert.equal(proxyReady, true);
    const forward = async (proof, body) => {
      const method = JSON.parse(body.toString('utf8')).method;
      const before = count();
      const result = await n8nForward(proof, body);
      assert.equal(count(), before + 1, 'each RPC traverses official n8n HTTP Request');
      assert.equal(result.path, 'matrix-dev-signed-bridge', 'n8n response node executed');
      methods.push(method);
      return new Response(result.body || null, { status: result.status,
        headers: { 'content-type': 'application/json' } });
    };
    gateway = createGatewayHttpServer(createGatewayHandler({ issue, forward,
      resource: 'https://matrix.example.test/mcp', authorizationServer: issuer }));
    await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
    const url = new URL('http://127.0.0.1:' + gateway.address().port + '/mcp');
    async function connect(subject) {
      const token = oauthToken(subject);
      const client = new Client({ name: 'matrix-reference-' + subject, version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(url, { fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set('authorization', 'Bearer ' + token);
        return fetch(input, { ...init, headers });
      } });
      await client.connect(transport);
      clients.push(client);
      const tools = await client.listTools();
      assert.ok(tools.tools.some(x => x.name === 'fetch'));
      assert.ok(tools.tools.some(x => x.name === 'remember'));
      return client;
    }
    const a = await connect('a'), b = await connect('b');
    async function call(client, name, args) {
      const before = count();
      const result = await client.callTool({ name, arguments: args });
      assert.equal(count(), before + 1);
      return result;
    }
    const savedA = await call(a, 'remember', { event_key: 'gateway-a-note', memory_type: 'fact',
      title: 'Nota ficticia A', content: 'El archivo ficticio A pertenece a A.', source: { type: 'note' } });
    const savedB = await call(b, 'remember', { event_key: 'gateway-b-note', memory_type: 'fact',
      title: 'Nota ficticia B', content: 'El archivo ficticio B pertenece a B.', source: { type: 'note' } });
    assert.equal(savedA.isError, undefined); assert.equal(savedB.isError, undefined);
    const idA = savedA.structuredContent.memory_id, idB = savedB.structuredContent.memory_id;
    assert.ok(idA && idB && idA !== idB);
    assert.equal((await call(a, 'fetch', { id: idA })).structuredContent.memory.id, idA);
    assert.equal((await call(b, 'fetch', { id: idB })).structuredContent.memory.id, idB);
    assert.equal((await call(a, 'fetch', { id: idB })).isError, true);
    assert.equal((await call(b, 'fetch', { id: idA })).isError, true);
    await db`update matrix_auth.sessions set active=false where session_id='gte-a'`;
    await assert.rejects(() => call(a, 'fetch', { id: idA }), 'A revoked at Matrix');
    assert.equal((await call(b, 'fetch', { id: idB })).structuredContent.memory.id, idB);
    const replayBody = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 'persistent-replay',
      method: 'tools/call', params: { name: 'fetch', arguments: { id: idB } } }));
    const proof = await issue(oauthToken('b'), replayBody);
    assert.ok(proof);
    assert.equal((await n8nForward(proof, replayBody)).status, 200);
    await stopCandidate(candidate);
    candidate = await startCandidate();
    assert.equal((await n8nForward(proof, replayBody)).status, 401, 'replay denied after restart');
    assert.equal((await n8nForward('invalid-proof', replayBody)).status, 401);
    assert.equal((await call(b, 'fetch', { id: idB })).structuredContent.memory.id, idB);
    for (const method of ['initialize','notifications/initialized','tools/list','tools/call'])
      assert.ok(methods.includes(method), method + ' traversed n8n');
    console.log('MATRIX_GATEWAY_MCP_DEV ' + JSON.stringify({ sdk: '@modelcontextprotocol/client@2.4.0',
      official_n8n: '2.29.10', lifecycle_via_n8n: true, a_b_own: true,
      cross_denied: true, a_revoked: true, b_survives: true,
      replay_after_restart_denied: true, invalid_proof_denied: true,
      real_destination: 'not_tested' }));
  } finally {
    await Promise.allSettled(clients.map(x => x.close()));
    if (gateway) await new Promise(resolve => gateway.close(resolve));
    await Promise.allSettled([stopCandidate(candidate), db.end()]);
  }
});
