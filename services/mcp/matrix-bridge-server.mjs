// Matrix es candidate for a dedicated PostgreSQL 16 instance. No TCP listener.
// Service remains off unless a future destination authorization enables it.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, readFileSync, unlinkSync } from 'node:fs';
import postgres from 'postgres';
import { createBridgeVerifier } from './bridge-proof.mjs';
import { postgresIdentityLookup } from './identity.mjs';
import { createRepositoryProjectionHandler, makeRepositoryProjectionFactory } from './repository-projection.mjs';

const e = process.env;
if (e.MATRIX_BACKEND_ENABLED !== 'true' || e.MATRIX_PROFILE !== 'pinned_es')
  throw new Error('matrix_backend_disabled');
for (const name of ['MATRIX_AUTH_DSN_FILE','MATRIX_APP_DSN_FILE','MATRIX_REPLAY_DSN_FILE',
  'MATRIX_BRIDGE_PUBLIC_KEY_FILE','MATRIX_IDP_ISSUER','MATRIX_PROOF_ISSUER',
  'MATRIX_PROOF_AUDIENCE','MATRIX_PROOF_KID','MATRIX_SOCKET','MATRIX_MODEL_DIR','MATRIX_PG_SOCKET_PATH'])
  if (!e[name]) throw new Error('missing_' + name.toLowerCase());
execFileSync('python3', ['-c',
  'import sys; from pathlib import Path; from services.embeddings.gte_small_dev import verify_files; verify_files(Path(sys.argv[1]) / "gte-small")',
  e.MATRIX_MODEL_DIR], { stdio: 'ignore', timeout: 30000 });
e.MATRIX_PINNED_MODEL_VERIFIED = 'true';
const readDsn = name => readFileSync(e[name], 'utf8').trim();
const connection = { path: e.MATRIX_PG_SOCKET_PATH, prepare: false, connect_timeout: 5 };
const auth = postgres(readDsn('MATRIX_AUTH_DSN_FILE'), { ...connection, max: 2 });
const replay = postgres(readDsn('MATRIX_REPLAY_DSN_FILE'), { ...connection, max: 2 });
const backendFactory = makeRepositoryProjectionFactory(readDsn('MATRIX_APP_DSN_FILE'),
  { ...connection, max: 4 }, { pinnedDevModel: true });
const reserve = async (proofSha256, expiry) => replay.begin(async sql => {
  await sql`set local role matrix_replay_writer`;
  await sql`delete from matrix_bridge.proof_nonces where expires_at < now()`;
  const rows = await sql`insert into matrix_bridge.proof_nonces(proof_sha256,expires_at)
    values (${proofSha256},to_timestamp(${expiry})) on conflict do nothing returning proof_sha256`;
  return rows.length === 1;
});
const context = new AsyncLocalStorage();
const verify = createBridgeVerifier({ publicKey: readFileSync(e.MATRIX_BRIDGE_PUBLIC_KEY_FILE),
  reserve, issuer: e.MATRIX_PROOF_ISSUER, audience: e.MATRIX_PROOF_AUDIENCE,
  identityIssuer: e.MATRIX_IDP_ISSUER, kid: e.MATRIX_PROOF_KID });
const handler = createRepositoryProjectionHandler({ pinnedDevModel: true,
  verifyToken: async () => context.getStore() ?? null,
  lookupIdentity: postgresIdentityLookup(auth, true), backendFactory,
  resource: e.MATRIX_PROOF_AUDIENCE, issuer: e.MATRIX_IDP_ISSUER, sink: () => {} });
const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.url === '/healthz' && incoming.method === 'GET') {
      outgoing.writeHead(200, { 'content-type': 'application/json' });
      outgoing.end('{"status":"ok"}'); return;
    }
    if (incoming.url !== '/mcp' || incoming.method !== 'POST') {
      outgoing.writeHead(404); outgoing.end(); return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > 131072) { outgoing.writeHead(413); outgoing.end(); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const bearer = /^Bearer ([A-Za-z0-9._-]+)$/.exec(incoming.headers.authorization ?? '');
    const identity = bearer ? await verify(bearer[1], body) : null;
    if (!identity) { outgoing.writeHead(401); outgoing.end(); return; }
    const headers = { ...incoming.headers, authorization: 'Bearer verified-bridge-context' };
    const response = await context.run(identity, () => handler(new Request(e.MATRIX_PROOF_AUDIENCE, {
      method: 'POST', headers, body,
    })));
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch { outgoing.writeHead(503); outgoing.end(); }
});
server.listen(e.MATRIX_SOCKET, () => chmodSync(e.MATRIX_SOCKET, 0o660));
async function stop() {
  server.closeAllConnections();
  await new Promise(done => server.close(done));
  try { unlinkSync(e.MATRIX_SOCKET); } catch {}
  await Promise.allSettled([auth.end(), replay.end(), backendFactory.close()]);
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
