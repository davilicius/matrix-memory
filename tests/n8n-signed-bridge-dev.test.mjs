import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import postgres from 'postgres';
import { createOAuthVerifier } from '../services/mcp/oauth-verifier.mjs';
import { createBridgeIssuer } from '../services/mcp/bridge-proof.mjs';

const root = process.env.MATRIX4_SOCKET_DIR;
const n8n = process.env.MATRIX4_N8N_CONTAINER;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && root?.includes('matrix4-gte-socket.') &&
  /^matrix4-n8n-bridge-[A-Za-z0-9-]+$/.test(n8n ?? ''));
const resource = 'https://matrix.example.test/mcp';
const idp = 'https://synthetic.invalid';
const oauthAudience = 'https://matrix.example.test/bridge';
const bridgeKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const oauthKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...oauthKey.publicKey.export({ format: 'jwk' }), kid: 'synthetic-oauth', alg: 'RS256', use: 'sig' };
const authenticate = createOAuthVerifier({ issuer: idp, audience: oauthAudience,
  fetcher: async url => Response.json(url.pathname.endsWith('/keys') ? { keys: [jwk] }
    : { issuer: idp, jwks_uri: idp + '/keys' }) });
const issue = createBridgeIssuer({ authenticate, privateKey: bridgeKey.privateKey });

function oauthToken(subject) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: 'RS256', typ: 'at+jwt', kid: 'synthetic-oauth' },
    { iss: idp, aud: oauthAudience, sub: subject, client_id: 'gte-dev',
      sid: `gte-${subject}`, iat: now, exp: now + 300 },
  ].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), oauthKey.privateKey).toString('base64url');
}

function client(proof, body) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', '-i', n8n, 'node', '/tmp/matrix-client.mjs'],
      { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(JSON.parse(output)) : reject(new Error(`n8n client exited ${code}: ${error.slice(-300)}`)));
    child.stdin.end(JSON.stringify({ proof, body }));
  });
}

async function startCandidate() {
  const child = spawn('node', ['services/mcp/dev-es.mjs'], { env: {
    ...process.env, MATRIX4_DEV_CA: join(root, 'matrix-dev-ca.pem'),
    MATRIX4_DEV_BRIDGE_PUBLIC_KEY: join(root, 'matrix-bridge.pub.pem'),
    MATRIX4_DEV_ARTIFACT: 'pinned_es',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk.toString().slice(0, 500); });
  await Promise.race([
    new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => { if (chunk.toString().includes('READY')) resolve(); });
      child.once('exit', code => reject(new Error(`candidate exited ${code}: ${stderr.slice(-400)}`)));
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('candidate startup timeout')), 10000)),
  ]);
  return child;
}

async function stopCandidate(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 10000))]);
}

test('official n8n transports every authorized synthetic call to the signed Matrix DEV candidate',
  { timeout: 120000 }, async () => {
    // The private signing key and OAuth tokens never enter the n8n filesystem.
    writeFileSync(join(root, 'matrix-bridge.pub.pem'), bridgeKey.publicKey.export({ format: 'pem', type: 'spki' }));
    writeFileSync(join(root, 'matrix-dev-ca.pem'), 'unused in signed-bridge mode\n');
    const db = postgres('postgres://postgres@localhost/matrix_dev',
      { path: root + '/.s.PGSQL.5432', prepare: false, max: 1 });
    let candidate;
    try {
      candidate = await startCandidate();
      execFileSync('docker', ['exec', '-d', n8n, 'node', '/tmp/matrix-proxy.mjs'], { stdio: 'ignore' });
      let proxyReady = false;
      for (let i = 0; i < 30; i++) {
        try {
          execFileSync('docker', ['exec', n8n, 'node', '-e',
            "fetch('http://127.0.0.1:8080/').then(r=>process.exit(r.status===404?0:1)).catch(()=>process.exit(1))"], { stdio: 'ignore' });
          proxyReady = true; break;
        } catch { await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      assert.equal(proxyReady, true, 'private n8n socket proxy started');
      let passedViaN8n = 0;
      const forwardedCount = () => existsSync(join(root, 'n8n-forwarded.count'))
        ? readFileSync(join(root, 'n8n-forwarded.count'), 'utf8').trim().split('\n').length : 0;
      async function call(subject, name, args) {
        const body = JSON.stringify({ jsonrpc: '2.0', id: `bridge-${subject}-${passedViaN8n + 1}`,
          method: 'tools/call', params: { name, arguments: args } });
        const proof = await issue(oauthToken(subject), Buffer.from(body));
        assert.ok(proof, 'OAuth validated by bridge');
        const before = forwardedCount();
        const result = await client(proof, body);
        assert.equal(result.status, 200, `n8n call status ${result.status}`);
        assert.equal(forwardedCount(), before + 1, 'n8n HTTP Request forwarded this call');
        const forwarded = readFileSync(join(root, 'n8n-forwarded.count'), 'utf8').trim().split('\n').at(-1);
        assert.equal(forwarded, '200;auth=true', `Matrix upstream status/auth=${forwarded}; n8n body length=${result.body.length}`);
        assert.ok(result.body.length > 0, 'n8n returned an empty body despite Matrix 200');
        const parsed = JSON.parse(result.body);
        assert.ok(parsed.result, `MCP result missing; response keys=${Object.keys(parsed).join(',')}`);
        passedViaN8n++;
        return parsed.result;
      }
      const savedA = await call('a', 'remember', { event_key: 'bridge-a-note', memory_type: 'fact',
        title: 'Nota ficticia A', content: 'El archivo ficticio A pertenece a A.', source: { type: 'note' } });
      const savedB = await call('b', 'remember', { event_key: 'bridge-b-note', memory_type: 'fact',
        title: 'Nota ficticia B', content: 'El archivo ficticio B pertenece a B.', source: { type: 'note' } });
      assert.equal(savedA.isError, undefined); assert.equal(savedB.isError, undefined);
      const idA = savedA.structuredContent.memory_id, idB = savedB.structuredContent.memory_id;
      assert.ok(idA && idB && idA !== idB);
      assert.equal((await call('a', 'fetch', { id: idA })).structuredContent.memory.id, idA);
      assert.equal((await call('b', 'fetch', { id: idB })).structuredContent.memory.id, idB);
      assert.equal((await call('a', 'fetch', { id: idB })).isError, true);
      assert.equal((await call('b', 'fetch', { id: idA })).isError, true);
      await db`update matrix_auth.sessions set active=false where session_id='gte-a'`;
      const revokedBody = JSON.stringify({ jsonrpc: '2.0', id: 'revoked-a', method: 'tools/call',
        params: { name: 'fetch', arguments: { id: idA } } });
      const revoked = await client(await issue(oauthToken('a'), Buffer.from(revokedBody)), revokedBody);
      assert.notEqual(revoked.status, 200, 'live Matrix session revocation rejects A');
      assert.equal((await call('b', 'fetch', { id: idB })).structuredContent.memory.id, idB);
      const invalid = await client('invalid-proof', revokedBody);
      assert.notEqual(invalid.status, 200, 'invalid proof fails closed through n8n');
      const count = forwardedCount();
      assert.ok(count >= passedViaN8n + 2, 'all successful and rejected calls traversed n8n forwarder');
      console.log('N8N_SIGNED_BRIDGE_DEV ' + JSON.stringify({ official_n8n: '2.29.10',
        valid_calls_via_n8n: passedViaN8n, a_b_own: true, cross_account_denied: true,
        a_revoked: true, b_survives: true, invalid_proof_closed: true,
        matrix_profile: 'pinned_es', real_destination: 'not_tested' }));
    } finally {
      await Promise.allSettled([stopCandidate(candidate), db.end()]);
    }
  });
