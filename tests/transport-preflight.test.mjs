// Disposable transport exercise. All TLS endpoints are private Unix sockets.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createOAuthVerifier } from '../services/mcp/oauth-verifier.mjs';

const issuer = 'https://id.example.test';
const resource = 'https://matrix.example.test/mcp';
const owners = new Map([['a', '11111111-1111-4111-8111-111111111111'], ['b', '22222222-2222-4222-8222-222222222222']]);
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keyPair.publicKey.export({ format: 'jwk' }), kid: 'lab', alg: 'RS256', use: 'sig' };

function issue(subject, session = 'session-1') {
  const now = Math.floor(Date.now() / 1000);
  const values = [
    { typ: 'at+jwt', alg: 'RS256', kid: 'lab' },
    { iss: issuer, aud: resource, sub: subject, client_id: 'lab-client', sid: session, iat: now, exp: now + 300 },
  ];
  const signed = values.map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return signed + '.' + sign('RSA-SHA256', Buffer.from(signed), keyPair.privateKey).toString('base64url');
}

function request(socketPath, host, ca, path, method = 'GET', body, token) {
  return new Promise((resolve, reject) => {
    const client = https.request({ socketPath, host, servername: host, path, method, ca, rejectUnauthorized: true, agent: false,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } : {}) },
    }, response => {
      const chunks = [];
      const authorized = response.socket.authorized;
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString(), authorized }));
    });
    client.on('error', reject);
    client.end(body);
  });
}

async function listen(server, socketPath) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socketPath, resolve); });
}
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

test('private HTTPS, synthetic CA/OAuth, health, reconnect and revocation', { timeout: 30000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'matrix4-transport-'));
  const cert = join(root, 'cert.pem');
  const key = join(root, 'key.pem');
  const caCert = join(root, 'ca.pem');
  const caKey = join(root, 'ca.key');
  const csr = join(root, 'cert.csr');
  const extensions = join(root, 'extensions.cnf');
  const idSocket = join(root, 'id.sock');
  const mcpSocket = join(root, 'mcp.sock');
  const run = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Matrix DEV CA', '-keyout', caKey, '-out', caCert);
  run('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=matrix.example.test', '-keyout', key, '-out', csr);
  writeFileSync(extensions, '[v3_req]\nsubjectAltName=DNS:matrix.example.test,DNS:id.example.test\n');
  run('x509', '-req', '-in', csr, '-CA', caCert, '-CAkey', caKey, '-CAcreateserial', '-days', '1', '-out', cert,
    '-extfile', extensions, '-extensions', 'v3_req');
  const ca = readFileSync(caCert);
  const options = { key: readFileSync(key), cert: readFileSync(cert) };
  const id = https.createServer(options, (incoming, outgoing) => {
    if (incoming.url === '/.well-known/openid-configuration') outgoing.end(JSON.stringify({ issuer, jwks_uri: issuer + '/keys' }));
    else if (incoming.url === '/keys') outgoing.end(JSON.stringify({ keys: [jwk] }));
    else { outgoing.writeHead(404); outgoing.end(); }
  });
  const active = new Set(['a:session-1', 'b:session-1']);
  let mcp;
  let tlsConnections = 0;
  try {
    await listen(id, idSocket);
    assert.equal(id.address(), idSocket);
    const fetcher = async url => {
      const response = await request(idSocket, 'id.example.test', ca, new URL(url).pathname);
      assert.equal(response.authorized, true);
      return new Response(response.body, { status: response.status });
    };
    const { createSelfHostedHandler } = await import(pathToFileURL(join(process.env.MATRIX4_PREVIOUS_ROOT ?? process.cwd(), 'services/mcp/runtime.mjs')));
    const handler = createSelfHostedHandler({
      verifyToken: createOAuthVerifier({ issuer, audience: resource, fetcher }),
      lookupIdentity: async identity => active.has(`${identity.subject}:${identity.sessionId}`) && owners.has(identity.subject)
        ? { owner_id: owners.get(identity.subject), role: 'reader' } : null,
      backendFactory: { forOwner: ownerId => ({ status: async () => ({ owner: ownerId, status: 'ok' }) }) },
      resource, issuer, sink: () => {}, enabledOperations: ['status'], profile: 'dev',
    });
    mcp = https.createServer(options, async (incoming, outgoing) => {
      if (incoming.url === '/healthz') { outgoing.writeHead(200); outgoing.end('ok'); return; }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const response = await handler(new Request(resource, { method: incoming.method, headers: incoming.headers,
        body: Buffer.concat(chunks) }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    });
    mcp.on('secureConnection', () => { tlsConnections++; });
    await listen(mcp, mcpSocket);
    assert.equal(mcp.address(), mcpSocket);
    assert.deepEqual(await request(mcpSocket, 'matrix.example.test', ca, '/healthz'), { status: 200, body: 'ok', authorized: true });
    const call = subject => request(mcpSocket, 'matrix.example.test', ca, '/mcp', 'POST', JSON.stringify({ jsonrpc: '2.0', id: 1,
      method: 'tools/call', params: { name: 'status', arguments: {} } }), issue(subject));
    for (const subject of ['a', 'b']) {
      const first = await call(subject);
      assert.equal(first.status, 200);
      assert.equal(first.authorized, true);
      assert.equal(JSON.parse(first.body).result.structuredContent.owner, owners.get(subject));
    }
    // A new TLS request and fresh bearer after the first connection closes.
    const beforeReconnect = tlsConnections;
    assert.equal((await call('a')).status, 200);
    assert.equal(tlsConnections, beforeReconnect + 1);
    active.delete('a:session-1');
    assert.equal((await call('a')).status, 403);
    assert.equal((await call('b')).status, 200);
    await assert.rejects(request(mcpSocket, 'matrix.example.test', Buffer.from('untrusted'), '/healthz'));
    console.log('transport: private TLS/CA, health, A/B, reconnect and revocation PASS');
  } finally {
    if (mcp) await close(mcp);
    await close(id);
    rmSync(root, { recursive: true, force: true });
  }
});
