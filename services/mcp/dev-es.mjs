// Disposable executable DEV candidate. The installed server.mjs is unchanged.
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { chmodSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { AsyncLocalStorage } from 'node:async_hooks';
import postgres from 'postgres';
import { createOAuthVerifier } from './oauth-verifier.mjs';
import { createBridgeVerifier } from './bridge-proof.mjs';
import { postgresIdentityLookup } from './identity.mjs';
import { createRepositoryProjectionHandler, makeRepositoryProjectionFactory } from './repository-projection.mjs';

const root = process.env.MATRIX4_SOCKET_DIR;
const runnerTemp = process.env.RUNNER_TEMP && resolve(process.env.RUNNER_TEMP);
if (process.env.GITHUB_ACTIONS !== 'true' || !runnerTemp ||
    !root?.startsWith(runnerTemp + '/matrix4-gte-socket.') ||
    !/^matrix4-gte-[A-Za-z0-9-]+$/.test(process.env.MATRIX4_CONTAINER ?? '')) {
  throw new Error('disposable_runner_required');
}
const socket = join(root, 'matrix-dev-es.sock');
const idpSocket = join(root, 'matrix-dev-idp.sock');
const caPath = resolve(process.env.MATRIX4_DEV_CA ?? '');
if (!caPath.startsWith(root + '/') || !process.env.MATRIX4_DEV_CA) throw new Error('private_ca_required');
const ca = readFileSync(caPath);
const issuer = 'https://synthetic.invalid';
const resource = 'https://matrix.example.test/mcp';
const bridgeKeyPath = process.env.MATRIX4_DEV_BRIDGE_PUBLIC_KEY;
if (bridgeKeyPath && !resolve(bridgeKeyPath).startsWith(root + '/')) throw new Error('private_bridge_key_required');
const previous = process.env.MATRIX4_DEV_ARTIFACT === 'previous_lexical';
if (process.env.MATRIX4_DEV_ARTIFACT && !['pinned_es', 'previous_lexical'].includes(process.env.MATRIX4_DEV_ARTIFACT))
  throw new Error('invalid_dev_artifact');
const dbOptions = { path: root + '/.s.PGSQL.5432', prepare: false, connect_timeout: 5, max: 2 };
const auth = postgres('postgres://matrix_dev_auth@localhost/matrix_dev', dbOptions);
const replay = bridgeKeyPath ? postgres('postgres://matrix_dev_replay@localhost/matrix_dev', dbOptions) : null;
const reserve = replay ? async (proofSha256, expiresAt) => replay.begin(async sql => {
  await sql`set local role matrix_replay_writer`;
  await sql`delete from matrix_bridge.proof_nonces where expires_at < now()`;
  const rows = await sql`insert into matrix_bridge.proof_nonces(proof_sha256, expires_at)
    values (${proofSha256}, to_timestamp(${expiresAt})) on conflict do nothing returning proof_sha256`;
  return rows.length === 1;
}) : undefined;
const bridgeContext = new AsyncLocalStorage();
const verifyBridge = bridgeKeyPath ? createBridgeVerifier({ publicKey: readFileSync(bridgeKeyPath), reserve }) : null;
const backendFactory = makeRepositoryProjectionFactory('postgres://matrix_dev_app@localhost/matrix_dev',
  { ...dbOptions, max: 4 }, { pinnedDevModel: !previous });
const fetcher = url => new Promise((resolveResponse, reject) => {
  if (new URL(url).origin !== issuer) return reject(new Error('invalid_discovery_origin'));
  const request = httpsRequest({ socketPath: idpSocket, host: 'synthetic.invalid',
    servername: 'synthetic.invalid', path: new URL(url).pathname, ca, rejectUnauthorized: true,
    agent: false }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolveResponse(new Response(Buffer.concat(chunks), { status: response.statusCode })));
  });
  request.on('error', reject);
  request.end();
});
const handler = createRepositoryProjectionHandler({
  pinnedDevModel: !previous,
  verifyToken: verifyBridge
    ? async () => bridgeContext.getStore() ?? null
    : createOAuthVerifier({ issuer, audience: resource, fetcher }),
  lookupIdentity: postgresIdentityLookup(auth, true), backendFactory,
  resource, issuer, sink: () => {},
});
const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.method === 'GET' && incoming.url === '/healthz') {
      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      outgoing.end(JSON.stringify({ status: 'ok', profile: previous ? 'previous_lexical' : 'es' }));
      return;
    }
    if (incoming.url !== '/mcp') { outgoing.writeHead(404); outgoing.end(); return; }
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const bearer = /^Bearer ([A-Za-z0-9._-]+)$/.exec(incoming.headers.authorization ?? '');
    const identity = verifyBridge && bearer ? await verifyBridge(bearer[1], body) : null;
    const headers = { ...incoming.headers };
    if (verifyBridge) {
      if (!identity) { outgoing.writeHead(401, { 'cache-control': 'no-store' }); outgoing.end('Unauthorized'); return; }
      // The verified identity exists only in this request context. The MCP core
      // still applies the live session/grant lookup and owner-bound backend.
      headers.authorization = 'Bearer verified-bridge-context';
    }
    const response = await bridgeContext.run(identity, () => handler(new Request(resource, {
      method: incoming.method, headers,
      body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : body })));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { 'cache-control': 'no-store' });
    outgoing.end('Request failed');
  }
});
server.on('error', () => { process.exitCode = 1; });
server.listen(socket, () => {
  // The disposable n8n container runs as uid 1000 and reaches only this
  // runner-private bind-mounted socket. No host TCP listener is created.
  if (verifyBridge) chmodSync(socket, 0o666);
  process.stdout.write('READY\n');
});
async function shutdown() {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  await Promise.allSettled([backendFactory.close(), auth.end(), replay?.end()]);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
