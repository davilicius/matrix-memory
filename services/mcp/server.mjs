import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import postgres from 'postgres';
import { makeBackendFactory } from '../../supabase/functions/matrix-mcp/db.ts';
import { createOAuthVerifier } from './oauth-verifier.mjs';
import { postgresIdentityLookup } from './identity.mjs';
import { createSelfHostedHandler } from './runtime.mjs';

const required = ['MATRIX_ISSUER', 'MATRIX_RESOURCE', 'MATRIX_AUTH_DATABASE_URL', 'MATRIX_MEMORY_DATABASE_URL'];
for (const name of required) if (!process.env[name]) throw new Error(`missing_${name.toLowerCase()}`);
const issuer = process.env.MATRIX_ISSUER;
const resource = process.env.MATRIX_RESOURCE;
const port = Number(process.env.MATRIX_PORT ?? '8787');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid_port');
if (process.env.MATRIX_AUTH_DATABASE_URL === process.env.MATRIX_MEMORY_DATABASE_URL) throw new Error('separate_database_roles_required');

const authSql = postgres(process.env.MATRIX_AUTH_DATABASE_URL, { prepare: false, max: 2, idle_timeout: 10, connect_timeout: 5 });
const backendFactory = makeBackendFactory(process.env.MATRIX_MEMORY_DATABASE_URL, 4);
const handler = createSelfHostedHandler({
  verifyToken: createOAuthVerifier({ issuer, audience: resource }),
  lookupIdentity: postgresIdentityLookup(authSql),
  backendFactory,
  resource,
  issuer,
});

const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.url === '/healthz' && incoming.method === 'GET') {
      outgoing.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      outgoing.end('ok');
      return;
    }
    if (!incoming.url?.startsWith('/mcp')) {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) for (const item of value) headers.append(name, item);
      else if (value !== undefined) headers.set(name, value);
    }
    const request = new Request(new URL(incoming.url, 'http://127.0.0.1:' + port), {
      method: incoming.method,
      headers,
      body: incoming.method === 'GET' || incoming.method === 'HEAD' ? undefined : Readable.toWeb(incoming),
      duplex: 'half',
    });
    const response = await handler(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    outgoing.writeHead(500, { 'Cache-Control': 'no-store' });
    outgoing.end('Request failed');
  }
});

server.listen(port, '127.0.0.1');
async function shutdown() {
  server.close();
  await Promise.allSettled([authSql.end(), backendFactory.close()]);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
