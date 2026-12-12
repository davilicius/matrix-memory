// Disposable executable DEV candidate. The installed server.mjs is unchanged.
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import postgres from 'postgres';
import { createOAuthVerifier } from './oauth-verifier.mjs';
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
const previous = process.env.MATRIX4_DEV_ARTIFACT === 'previous_lexical';
if (process.env.MATRIX4_DEV_ARTIFACT && !['pinned_es', 'previous_lexical'].includes(process.env.MATRIX4_DEV_ARTIFACT))
  throw new Error('invalid_dev_artifact');
const dbOptions = { path: root + '/.s.PGSQL.5432', prepare: false, connect_timeout: 5, max: 2 };
const auth = postgres('postgres://matrix_dev_auth@localhost/matrix_dev', dbOptions);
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
  verifyToken: createOAuthVerifier({ issuer, audience: resource, fetcher }),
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
    const response = await handler(new Request(resource, { method: incoming.method,
      headers: incoming.headers,
      body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks) }));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.writeHead(500, { 'cache-control': 'no-store' });
    outgoing.end('Request failed');
  }
});
server.on('error', () => { process.exitCode = 1; });
server.listen(socket, () => process.stdout.write('READY\n'));
async function shutdown() {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  await Promise.allSettled([backendFactory.close(), auth.end()]);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
