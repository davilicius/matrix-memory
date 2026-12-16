// One disposable end-to-end DEV startup: TLS -> OAuth -> PostgreSQL roles/RLS.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { createOAuthVerifier } from '../services/mcp/oauth-verifier.mjs';
import { postgresIdentityLookup } from '../services/mcp/identity.mjs';
import { createRepositoryProjectionHandler, makeRepositoryProjectionFactory } from '../services/mcp/repository-projection.mjs';

const socketDir = process.env.MATRIX4_SOCKET_DIR;
if (process.env.GITHUB_ACTIONS !== 'true' || !socketDir?.includes('matrix4-socket.')) {
  throw new Error('Disposable GitHub Actions PostgreSQL socket required');
}
const issuer = 'https://synthetic.invalid';
const resource = 'https://matrix.example.test/mcp';
const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'combined-dev', alg: 'RS256', use: 'sig' };

function token(subject, session) {
  const now = Math.floor(Date.now() / 1000);
  const parts = [{ typ: 'at+jwt', alg: 'RS256', kid: 'combined-dev' },
    { iss: issuer, aud: resource, sub: subject, client_id: 'combined-dev', sid: session,
      iat: now - 1, exp: now + 300 }];
  const unsigned = parts.map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  return unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), pair.privateKey).toString('base64url');
}

function tlsRequest(socketPath, hostname, ca, path, body, bearer) {
  return new Promise((resolve, reject) => {
    const req = https.request({ socketPath, host: hostname, servername: hostname, path,
      method: body ? 'POST' : 'GET', ca, rejectUnauthorized: true, agent: false,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        ...(body ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25' } : {}) },
    }, response => {
      const chunks = [];
      const authorized = response.socket.authorized;
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString(), authorized }));
    });
    req.on('error', reject);
    req.end(body);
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

test('private HTTPS OAuth reaches DEV PostgreSQL roles, owner RLS and real session revocation', { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'matrix4-combined-'));
  const idSocket = join(root, 'issuer.sock');
  const mcpSocket = join(root, 'mcp.sock');
  const caPath = join(root, 'ca.pem');
  const caKey = join(root, 'ca.key');
  const keyPath = join(root, 'leaf.key');
  const certPath = join(root, 'leaf.pem');
  const csr = join(root, 'leaf.csr');
  const ext = join(root, 'extensions.cnf');
  const dbSocket = socketDir + '/.s.PGSQL.5432';
  const dbOptions = { path: dbSocket, prepare: false, connect_timeout: 5, max: 2 };
  const admin = postgres('postgres://postgres@localhost/matrix_dev', dbOptions);
  const auth = postgres('postgres://matrix_dev_auth@localhost/matrix_dev', dbOptions);
  const app = makeRepositoryProjectionFactory('postgres://matrix_dev_app@localhost/matrix_dev', { ...dbOptions, max: 4 });
  let idServer;
  let mcpServer;
  try {
    const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Matrix DEV CA', '-keyout', caKey, '-out', caPath);
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=matrix.example.test', '-keyout', keyPath, '-out', csr);
    writeFileSync(ext, '[v3_req]\nsubjectAltName=DNS:matrix.example.test,DNS:synthetic.invalid\n');
    openssl('x509', '-req', '-in', csr, '-CA', caPath, '-CAkey', caKey, '-CAcreateserial', '-days', '1',
      '-out', certPath, '-extfile', ext, '-extensions', 'v3_req');
    const ca = readFileSync(caPath);
    const tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
    idServer = https.createServer(tls, (req, res) => {
      if (req.url === '/.well-known/openid-configuration') res.end(JSON.stringify({ issuer, jwks_uri: issuer + '/keys' }));
      else if (req.url === '/keys') res.end(JSON.stringify({ keys: [jwk] }));
      else { res.writeHead(404); res.end(); }
    });
    await listen(idServer, idSocket);
    const fetcher = async url => {
      const result = await tlsRequest(idSocket, 'synthetic.invalid', ca, new URL(url).pathname);
      assert.equal(result.authorized, true);
      return new Response(result.text, { status: result.status });
    };
    for (const [subject, owner, session] of [['a', ownerA, 'combined-a'], ['b', ownerB, 'combined-b']]) {
      const principal = (await admin`select id from matrix_auth.principals where issuer=${issuer} and subject=${subject}`)[0];
      assert.ok(principal?.id);
      await admin`insert into matrix_auth.sessions(principal_id,session_id,active)
        values(${principal.id}::uuid,${session},true)`;
      await admin`insert into matrix_auth.grants(owner_id,client_id,role,active)
        values(${owner}::uuid,'combined-dev','manager',true)`;
    }
    const handler = createRepositoryProjectionHandler({
      verifyToken: createOAuthVerifier({ issuer, audience: resource, fetcher }),
      lookupIdentity: postgresIdentityLookup(auth, true), backendFactory: app,
      resource, issuer, sink: () => {},
    });
    mcpServer = https.createServer(tls, async (req, res) => {
      try {
        if (req.url === '/healthz' && req.method === 'GET') { res.writeHead(200); res.end('ok'); return; }
        if (req.url !== '/mcp') { res.writeHead(404); res.end(); return; }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const response = await handler(new Request(resource, { method: req.method,
          headers: req.headers, body: Buffer.concat(chunks) }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch { res.writeHead(500); res.end(); }
    });
    await listen(mcpServer, mcpSocket);
    assert.equal((await tlsRequest(mcpSocket, 'matrix.example.test', ca, '/healthz')).status, 200);
    const call = async (bearer, name, args) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name, arguments: args } });
      const response = await tlsRequest(mcpSocket, 'matrix.example.test', ca, '/mcp', body, bearer);
      assert.equal(response.authorized, true);
      let result;
      try { result = JSON.parse(response.text)?.result; } catch { result = undefined; }
      return { status: response.status, result };
    };
    const a = token('a', 'combined-a');
    const b = token('b', 'combined-b');
    const saved = [];
    for (const [bearer, key] of [[a, 'combined-a'], [b, 'combined-b']]) {
      const result = await call(bearer, 'remember', { event_key: key, memory_type: 'fact', title: key,
        content: 'Synthetic combined startup', source: { type: 'note' } });
      assert.equal(result.status, 200);
      assert.equal(result.result?.isError, undefined, JSON.stringify(result.result));
      assert.equal(result.result.structuredContent.status, 'created');
      saved.push(result.result.structuredContent.memory_id);
    }
    assert.notEqual(saved[0], saved[1]);
    for (const [bearer, own, other] of [[a, saved[0], saved[1]], [b, saved[1], saved[0]]]) {
      assert.equal((await call(bearer, 'fetch', { id: own })).result.structuredContent.memory.id, own);
      assert.equal((await call(bearer, 'fetch', { id: other })).result.isError, true);
    }
    assert.equal((await admin`select count(*)::int as n from public.memory_nodes where event_key in ('combined-a','combined-b')`)[0].n, 2);
    await admin`update matrix_auth.sessions set active=false where session_id='combined-a'`;
    assert.equal((await call(a, 'fetch', { id: saved[0] })).status, 403);
    assert.equal((await call(b, 'fetch', { id: saved[1] })).result.structuredContent.memory.id, saved[1]);
    console.log('combined DEV PASS: private TLS/OIDC -> Node MCP -> auth reader/app roles -> PostgreSQL RLS; A revoked, B active');
  } finally {
    await Promise.allSettled([close(mcpServer), close(idServer), app.close(), auth.end(), admin.end()]);
    rmSync(root, { recursive: true, force: true });
  }
});
