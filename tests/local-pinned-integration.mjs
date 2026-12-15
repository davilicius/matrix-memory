// VM103 destination test: private backend, pinned local worker, synthetic A/B.
// Run as root only against the isolated matrix database. No vector fixtures.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { request } from 'node:http';
import { spawnSync } from 'node:child_process';

const pg = sql => {
  const r = spawnSync('runuser', ['-u', 'postgres', '--', 'psql', '-X', '-A', '-t', '-q',
    '-v', 'ON_ERROR_STOP=1', '-h', '/run/postgresql', '-p', '5543', '-d', 'matrix'],
  { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`isolated SQL failed: ${r.stderr.trim().slice(0, 180)}`);
  return r.stdout.trim();
};
const worker = () => {
  const r = spawnSync('systemctl', ['start', 'matrix4-worker.service'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, `worker failed: ${r.stderr.trim().slice(0, 180)}`);
};
const call = (token, operation, args = {}) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ operation, arguments: args });
  const started = performance.now();
  const req = request({ socketPath: '/run/matrix4/local.sock', path: '/v1/call', method: 'POST', agent: false,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }, res => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data), ms: performance.now() - started }));
  });
  req.on('error', error => reject(new Error(`${operation}: ${error.code ?? error.message}`, { cause: error })));
  req.end(body);
});
const ownerA = randomUUID(), ownerB = randomUUID();
const tokenA = `mx4_${randomBytes(32).toString('base64url')}`;
const tokenB = `mx4_${randomBytes(32).toString('base64url')}`;
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const key = `matrix4-stage5-${randomBytes(8).toString('hex')}`;
const model = 'Supabase/gte-small@93b36ff09519291b77d6000d2e86bd8565378086';
const memory = (suffix, title, content) => ({ event_key: `${key}-${suffix}`, memory_type: 'fact',
  title, content, source: { type: 'note', title: 'Ficción de integración' } });
let created = false;
try {
  pg(`insert into matrix_auth.principals(issuer,subject,owner_id,active) values
    ('https://synthetic.invalid','${key}-a','${ownerA}',true),
    ('https://synthetic.invalid','${key}-b','${ownerB}',true);
    insert into matrix_auth.backend_credentials(token_sha256,owner_id,active) values
    (decode('${tokenHash(tokenA)}','hex'),'${ownerA}',true),
    (decode('${tokenHash(tokenB)}','hex'),'${ownerB}',true);`);
  created = true;
  const a = await call(tokenA, 'remember', memory('a-car', 'Coche averiado',
    'El coche dejó de funcionar durante el viaje ficticio'));
  const b = await call(tokenB, 'remember', memory('b-car', 'Coche averiado',
    'El coche dejó de funcionar durante el viaje ficticio'));
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(a.body.result.status, 'created'); assert.equal(b.body.result.status, 'created');
  const idA = a.body.result.memory_id, idB = b.body.result.memory_id;
  assert.notEqual(idA, idB);
  const query = 'automóvil descompuesto';
  const pendingA = await call(tokenA, 'search', { query, limit: 3, hops: 0 });
  const pendingB = await call(tokenB, 'search', { query, limit: 3, hops: 0 });
  const lexical = await call(tokenA, 'search', { query: 'coche averiado', limit: 3, hops: 0 });
  console.log('stage=fallback_before_worker');
  assert.equal(pendingA.body.result.mode, 'text_fallback');
  assert.equal(pendingB.body.result.mode, 'text_fallback');
  assert.equal(pendingA.body.result.hits.length, 0, 'Spanish paraphrase has no lexical match');
  assert.equal(lexical.body.result.mode, 'text_fallback');
  assert.equal(lexical.body.result.hits[0].id, idA);
  worker(); // Two memory and two query embeddings.
  worker(); // Remaining lexical query embedding; each run stays within four.
  console.log('stage=worker_completed');
  const ready = pg(`select count(*) from public.memory_nodes where owner_id in ('${ownerA}','${ownerB}')
    and embedding_status='ready' and embedding_model='${model}' and extensions.vector_dims(embedding)=384;`);
  assert.equal(ready, '2');
  const queryReady = pg(`select count(*) from public.matrix_recall_requests where owner_id in ('${ownerA}','${ownerB}')
    and status='ready' and embedding_model='${model}' and extensions.vector_dims(embedding)=384;`);
  assert.equal(queryReady, '3');
  const hybridA = await call(tokenA, 'search', { query, limit: 3, hops: 0 });
  const hybridB = await call(tokenB, 'search', { query, limit: 3, hops: 0 });
  console.log('stage=hybrid_search_completed');
  for (const result of [hybridA, hybridB]) {
    assert.equal(result.status, 200);
    assert.equal(result.body.result.mode, 'hybrid_pinned_local');
    assert.equal(result.body.result.coverage, 'complete');
  }
  assert.equal(hybridA.body.result.hits[0].id, idA);
  assert.equal(hybridB.body.result.hits[0].id, idB);
  const fused = await call(tokenA, 'search', { query: 'coche averiado', limit: 3, hops: 0 });
  assert.equal(fused.body.result.mode, 'hybrid_pinned_local');
  assert.equal(fused.body.result.semantic, true);
  assert.equal(fused.body.result.hits[0].id, idA);
  assert.ok(!JSON.stringify(hybridA.body.result).includes(idB));
  assert.ok(!JSON.stringify(hybridB.body.result).includes(idA));
  const current = await call(tokenA, 'resolve_current', { query, limit: 3 });
  console.log('stage=resolve_current_completed');
  assert.equal(current.status, 200);
  assert.ok(!JSON.stringify(current.body.result).includes(idB));
  const delayed = await call(tokenA, 'remember', memory('a-bike', 'Bicicleta rota',
    'La bicicleta necesitó reparación en el taller ficticio'));
  assert.equal(delayed.status, 200);
  const partial = await call(tokenA, 'search', { query, limit: 3, hops: 0 });
  assert.equal(partial.body.result.mode, 'hybrid_pinned_local');
  assert.equal(partial.body.result.coverage, 'partial');
  assert.equal(partial.body.result.pending_memories, 1);
  const unavailable = await call(tokenA, 'search', { query: 'vehículo sin marcha', limit: 3, hops: 0 });
  console.log('stage=partial_and_fallback_completed');
  assert.equal(unavailable.body.result.mode, 'text_fallback');
  assert.ok(unavailable.body.result.degradation);
  // The worker is manual and remains stopped. Retry must release the token,
  // defer the job, and refuse a stale token. No vector is injected here.
  const claim = JSON.parse(pg('select row_to_json(j) from matrix_jobs.claim_one(5) j;'));
  assert.equal(pg(`select matrix_jobs.finish(${claim.id},gen_random_uuid(),true);`), 'f');
  assert.equal(pg(`select matrix_jobs.finish(${claim.id},'${claim.lease_token}',false);`), 't');
  const retry = pg(`select state||':'||attempts||':'||(lease_token is null)||':'||(available_at>now())
    from matrix_jobs.embedding_jobs where id=${claim.id};`);
  assert.equal(retry, 'queued:1:true:true');
  pg(`update public.memory_nodes set embedding_model='incompatible-test-revision'
    where id='${idA}' and owner_id='${ownerA}';`);
  const mismatchA = await call(tokenA, 'search', { query, limit: 3, hops: 0 });
  const stillB = await call(tokenB, 'search', { query, limit: 3, hops: 0 });
  console.log('stage=revision_mismatch_completed');
  assert.equal(mismatchA.body.result.mode, 'text_fallback');
  assert.equal(stillB.body.result.mode, 'hybrid_pinned_local');
  pg(`update matrix_auth.backend_credentials set active=false,revoked_at=now()
    where token_sha256=decode('${tokenHash(tokenA)}','hex');`);
  assert.equal((await call(tokenA, 'search', { query })).status, 401);
  assert.equal((await call(tokenB, 'search', { query })).status, 200);
  const bounded = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    call(tokenB, i % 2 ? 'list_recent' : 'search', i % 2 ? { limit: 3 } : { query, limit: 3, hops: 0 })));
  console.log('stage=bounded_load_completed');
  assert.ok(bounded.every(x => x.status === 200));
  console.log(JSON.stringify({ test: 'local-pinned-integration', result: 'PASS',
    vectors: { memory: Number(ready), query: Number(queryReady), dimensions: 384 },
    paraphrase_lexical_hits: pendingA.body.result.hits.length,
    literal_lexical_hits: lexical.body.result.hits.length,
    fused_semantic: fused.body.result.semantic,
    hybrid_top_own: [hybridA.body.result.hits[0].id === idA, hybridB.body.result.hits[0].id === idB],
    partial: partial.body.result.coverage, fallback: unavailable.body.result.mode,
    mismatch: mismatchA.body.result.mode, retry, revoked: true,
    bounded_requests: bounded.length, max_request_ms: Math.round(Math.max(...bounded.map(x => x.ms))) }));
} finally {
  if (created) pg(`delete from matrix_auth.principals where owner_id in ('${ownerA}','${ownerB}');`);
  const remaining = pg(`select (select count(*) from matrix_auth.principals)::text||','||
    (select count(*) from matrix_auth.backend_credentials)||','||
    (select count(*) from public.memory_nodes)||','||
    (select count(*) from public.sources)||','||
    (select count(*) from public.retrieval_history)||','||
    (select count(*) from public.matrix_recall_requests)||','||
    (select count(*) from matrix_jobs.embedding_jobs);`);
  console.log(`synthetic_cleanup_counts=${remaining}`);
  assert.equal(remaining, '0,0,0,0,0,0,0');
}
