import { createServer } from 'node:http';
import { chmodSync, unlinkSync } from 'node:fs';
import postgres from 'postgres';
import { schemas, rejectSecrets } from '../../supabase/functions/matrix-mcp/core.ts';
import { makeRepositoryProjectionFactory } from './repository-projection.mjs';
import { credentialLookup, rejectOwnerInput } from './local-credentials.mjs';

const env = process.env;
if (env.MATRIX_LOCAL_BACKEND_ENABLED !== 'true') throw new Error('local_backend_disabled');
for (const key of ['MATRIX_LOCAL_SOCKET', 'MATRIX_LOCAL_AUTH_ROLE', 'MATRIX_LOCAL_APP_ROLE'])
  if (!env[key]) throw new Error(`missing_${key.toLowerCase()}`);
if (env.MATRIX_LOCAL_AUTH_ROLE === env.MATRIX_LOCAL_APP_ROLE) throw new Error('separate_roles_required');
const connection = { host: '/run/postgresql', port: 5543, database: 'matrix', prepare: false, idle_timeout: 10 };
const auth = postgres({ ...connection, username: env.MATRIX_LOCAL_AUTH_ROLE, max: 2 });
const backendFactory = makeRepositoryProjectionFactory({ ...connection, username: env.MATRIX_LOCAL_APP_ROLE, max: 4 },
  {}, { pinnedLocalModel: env.MATRIX_LOCAL_PINNED_MODEL_ENABLED === 'true' });
const lookup = credentialLookup(auth);
const allowed = new Set(['status', 'list_recent', 'fetch', 'related', 'remember', 'supersede', 'search', 'resolve_current']);

const server = createServer(async (request, response) => {
  const reply = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  try {
    if (request.method === 'GET' && request.url === '/healthz') return reply(200, { status: 'ok' });
    if (request.method !== 'POST' || request.url !== '/v1/call') return reply(404, { error: 'not_found' });
    const match = /^Bearer (mx4_[A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
    const owner = match ? await lookup(match[1]) : null;
    if (!owner) return reply(401, { error: 'unauthorized' });
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 131072) return reply(413, { error: 'too_large' });
      chunks.push(chunk);
    }
    let call;
    try { call = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return reply(400, { error: 'invalid_json' }); }
    if (!call || Array.isArray(call) || typeof call !== 'object' ||
        Object.keys(call).some(key => !['operation', 'arguments'].includes(key)) ||
        !allowed.has(call.operation) || rejectOwnerInput(call.arguments))
      return reply(400, { error: 'invalid_call' });
    const parsed = schemas[call.operation].safeParse(call.arguments);
    if (!parsed.success) return reply(400, { error: 'invalid_arguments' });
    if (call.operation === 'remember' || call.operation === 'supersede') rejectSecrets(parsed.data);
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await backendFactory.forOwner(owner)[call.operation](parsed.data);
        break;
      } catch (error) {
        if (error?.code !== '40001' || !['search', 'resolve_current'].includes(call.operation) || attempt === 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    return reply(200, { result });
  } catch (error) {
    console.error('matrix_local_backend_error', error?.code ?? error?.name ?? 'unknown');
    return reply(503, { error: 'operation_failed' });
  }
});
server.listen(env.MATRIX_LOCAL_SOCKET, () => chmodSync(env.MATRIX_LOCAL_SOCKET, 0o660));
async function stop() {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  try { unlinkSync(env.MATRIX_LOCAL_SOCKET); } catch {}
  await Promise.allSettled([auth.end(), backendFactory.close()]);
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
