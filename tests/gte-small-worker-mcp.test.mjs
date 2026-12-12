// Focal DEV integration: MCP remember -> SQL queue -> Python worker/ONNX -> MCP search.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postgres from 'postgres';
import { postgresIdentityLookup } from '../services/mcp/identity.mjs';
import { createRepositoryProjectionHandler, makeRepositoryProjectionFactory } from '../services/mcp/repository-projection.mjs';

const socket = process.env.MATRIX4_SOCKET_DIR;
const container = process.env.MATRIX4_CONTAINER;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && socket?.includes('matrix4-gte-socket.') &&
  /^matrix4-gte-[A-Za-z0-9-]+$/.test(container ?? '') && process.env.MATRIX4_MODEL_DIR);
const resource = 'https://matrix.example.test/mcp';
const issuer = 'https://synthetic.invalid';
const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';
const pinned = 'Supabase/gte-small@93b36ff09519291b77d6000d2e86bd8565378086';

function request(bearer, name, args = {}) {
  return new Request(resource, { method: 'POST', headers: {
    Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method: 'tools/call',
    params: { name, arguments: args } }) });
}

test('pinned DEV Python worker is exclusive vector source for MCP hybrid A/B', { timeout: 120000 }, async () => {
  const dbOptions = { path: socket + '/.s.PGSQL.5432', prepare: false, connect_timeout: 5, max: 2 };
  const admin = postgres('postgres://postgres@localhost/matrix_dev', dbOptions);
  const auth = postgres('postgres://matrix_dev_auth@localhost/matrix_dev', dbOptions);
  const app = makeRepositoryProjectionFactory('postgres://matrix_dev_app@localhost/matrix_dev',
    { ...dbOptions, max: 4 }, { pinnedDevModel: true });
  const lexicalApp = makeRepositoryProjectionFactory('postgres://matrix_dev_app@localhost/matrix_dev',
    { ...dbOptions, max: 2 });
  const handlerOptions = {
    // Identity stub is deliberately synthetic; OAuth/TLS is tested separately.
    verifyToken: async token => ['a', 'b'].includes(token)
      ? { issuer, subject: token, clientId: 'gte-dev', sessionId: `gte-${token}` } : false,
    lookupIdentity: postgresIdentityLookup(auth, true),
    resource, issuer, sink: () => {},
  };
  const handler = createRepositoryProjectionHandler({ ...handlerOptions,
    pinnedDevModel: true, backendFactory: app });
  const lexicalHandler = createRepositoryProjectionHandler({ ...handlerOptions,
    backendFactory: lexicalApp });
  const callWith = async (candidate, token, name, args) => {
    const response = await candidate(request(token, name, args));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.result?.isError, undefined, JSON.stringify(body));
    return body.result.structuredContent;
  };
  const call = (token, name, args) => callWith(handler, token, name, args);
  const remember = (event_key, title, content) => ({ event_key, memory_type: 'fact', title,
    content, source: { type: 'note' } });
  try {
    const aCar = await call('a', 'remember', remember('gte-a-car', 'Coche averiado', 'El coche dejó de funcionar durante el viaje'));
    const aPlant = await call('a', 'remember', remember('gte-a-plant', 'Cultivo de tomates', 'Las plantas necesitan agua'));
    const aOps = await call('a', 'remember', remember('gte-a-ops', 'Servidor de pruebas',
      'El servidor de pruebas se reinicia después de revisar la cola de trabajos'));
    const aDate = await call('a', 'remember', remember('gte-a-date', 'Encuentro ficticio',
      'El encuentro ficticio fue el 5 de enero de 2026'));
    const bCar = await call('b', 'remember', remember('gte-b-car', 'Coche averiado', 'El coche dejó de funcionar durante el viaje'));
    for (const result of [aCar, aPlant, aOps, aDate, bCar]) assert.equal(result.status, 'created');

    // Change one synthetic input before the queue drains. Its first job must
    // finish stale and only the new hash may populate the final vector.
    await admin`update public.memory_nodes set content='Las plantas necesitan riego frecuente'
      where id=${aPlant.memory_id}::uuid`;
    const query = 'automóvil descompuesto'; // No exact lexical tokens in the car memory.
    const pendingA = await call('a', 'search', { query, limit: 3, hops: 0 });
    const pendingB = await call('b', 'search', { query, limit: 3, hops: 0 });
    assert.equal(pendingA.mode, 'text_fallback');
    assert.equal(pendingB.mode, 'text_fallback');
    assert.equal(pendingA.degradation, 'pinned_dev_queue_not_ready');
    assert.equal(pendingA.hits.length, 0, 'paraphrase must not rely on exact FTS tokens');

    const output = execFileSync('python3', ['-B', 'services/embeddings/worker.py',
      '--gte-small-dev', '--ci-container', container, '--max-jobs', '10'],
    { encoding: 'utf8', timeout: 90000 });
    const report = JSON.parse(output.trim().split('\n').at(-1));
    assert.equal(report.backend, pinned);
    assert.equal(report.counts.stale, 1);
    assert.equal(report.counts.ready, 7);
    assert.equal(report.counts.retry, 0);

    const [hybridA, hybridB] = await Promise.all([
      call('a', 'search', { query, limit: 3, hops: 0 }),
      call('b', 'search', { query, limit: 3, hops: 0 }),
    ]);
    assert.equal(hybridA.mode, 'hybrid_dev_pinned');
    assert.equal(hybridB.mode, 'hybrid_dev_pinned');
    assert.equal(hybridA.hits[0].id, aCar.memory_id, 'Spanish paraphrase ranks related memory first');
    assert.ok(hybridA.hits.every(hit => [aCar.memory_id, aPlant.memory_id, aOps.memory_id, aDate.memory_id].includes(hit.id)));
    assert.deepEqual(hybridB.hits.map(hit => hit.id), [bCar.memory_id]);
    assert.equal((await call('b', 'fetch', { id: bCar.memory_id })).memory.id, bCar.memory_id);
    const crossed = await handler(request('b', 'fetch', { id: aCar.memory_id }));
    assert.equal((await crossed.json()).result.isError, true);

    const vectors = await admin`select owner_id,embedding_model,embedding_status,
      extensions.vector_dims(embedding) as dimensions from public.memory_nodes
      where id in (${aCar.memory_id}::uuid,${aPlant.memory_id}::uuid,${aOps.memory_id}::uuid,
        ${aDate.memory_id}::uuid,${bCar.memory_id}::uuid)`;
    assert.equal(vectors.length, 5);
    assert.ok(vectors.every(row => row.embedding_model === pinned && row.embedding_status === 'ready' && row.dimensions === 384));
    const requests = await admin`select owner_id,embedding_model,status,
      extensions.vector_dims(embedding) as dimensions from public.matrix_recall_requests`;
    assert.equal(requests.length, 2);
    assert.ok(requests.every(row => row.embedding_model === pinned && row.status === 'ready' && row.dimensions === 384));
    const jobs = await admin`select kind,state,attempts from matrix_jobs.embedding_jobs`;
    assert.equal(jobs.length, 8);
    assert.ok(jobs.every(job => job.state === 'done' && job.attempts === 1));

    // Fixed before looking at results. Report top-k for both paths, including
    // false positives (notably negation) rather than tuning phrases to pass.
    const evaluation = JSON.parse(readFileSync(new URL('./gte-small-spanish-eval.json', import.meta.url), 'utf8'));
    const labels = new Map([[aCar.memory_id, 'car'], [aPlant.memory_id, 'plant'],
      [aOps.memory_id, 'ops'], [aDate.memory_id, 'date']]);
    const comparison = [];
    for (const item of evaluation.cases) {
      const text = item.query ?? item.prefix + item.repeat.repeat(item.repeat_count);
      assert.ok(text.length <= 2000);
      const lexical = await callWith(lexicalHandler, 'a', 'search', { query: text, limit: 3, hops: 0 });
      const firstPinned = await call('a', 'search', { query: text, limit: 3, hops: 0 });
      assert.ok(['text_fallback', 'hybrid_dev_pinned'].includes(firstPinned.mode));
      comparison.push({ case: item.id, relevant: item.relevant,
        lexical: lexical.hits.map(hit => labels.get(hit.id) ?? 'unknown'), query: text });
    }
    execFileSync('python3', ['-B', 'services/embeddings/worker.py', '--gte-small-dev',
      '--ci-container', container, '--max-jobs', '10'], { encoding: 'utf8', timeout: 90000 });
    for (const result of comparison) {
      const hybrid = await call('a', 'search', { query: result.query, limit: 3, hops: 0 });
      assert.equal(hybrid.mode, 'hybrid_dev_pinned');
      result.hybrid = hybrid.hits.map(hit => labels.get(hit.id) ?? 'unknown');
      delete result.query;
    }
    console.log('SPANISH_TOP_K ' + JSON.stringify(comparison));

    const delayed = await call('a', 'remember', remember('gte-a-delayed',
      'automóvil descompuesto pendiente', 'Nota ficticia esperando inferencia'));
    assert.equal(delayed.status, 'created');
    const partialA = await call('a', 'search', { query, limit: 5, hops: 0 });
    const unaffectedB = await call('b', 'search', { query, limit: 3, hops: 0 });
    assert.equal(partialA.mode, 'hybrid_dev_pinned');
    assert.equal(partialA.coverage, 'partial');
    assert.equal(partialA.pending_memories, 1);
    assert.ok(partialA.hits.some(hit => hit.id === aCar.memory_id), 'ready vector remains available');
    assert.ok(partialA.hits.some(hit => hit.id === delayed.memory_id), 'pending memory participates by text');
    assert.equal(unaffectedB.coverage, 'complete');
    assert.deepEqual(unaffectedB.hits.map(hit => hit.id), [bCar.memory_id]);

    // A controlled one-job inference failure exercises finish(false), backoff,
    // then a retry. Advance only this discarded queue's available_at clock.
    let sawControlledFailure = false;
    try {
      execFileSync('python3', ['-B', 'services/embeddings/worker.py', '--gte-small-dev',
        '--ci-container', container, '--max-jobs', '1', '--fail-once-dev'],
      { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      assert.equal(error.status, 1);
      sawControlledFailure = true;
    }
    assert.ok(sawControlledFailure);
    const [queued] = await admin`select state,attempts from matrix_jobs.embedding_jobs
      where kind='memory' and resource_id=${delayed.memory_id}::uuid`;
    assert.equal(queued.state, 'queued');
    assert.equal(queued.attempts, 1);
    await admin`update matrix_jobs.embedding_jobs set available_at=now()-interval '1 second'
      where kind='memory' and resource_id=${delayed.memory_id}::uuid`;
    const retryOutput = execFileSync('python3', ['-B', 'services/embeddings/worker.py',
      '--gte-small-dev', '--ci-container', container, '--max-jobs', '2'],
    { encoding: 'utf8', timeout: 90000 });
    const retryReport = JSON.parse(retryOutput.trim().split('\n').at(-1));
    assert.equal(retryReport.counts.ready, 1);
    const recoveredA = await call('a', 'search', { query, limit: 5, hops: 0 });
    assert.equal(recoveredA.coverage, 'complete');
    assert.equal(recoveredA.pending_memories, 0);
    const [completed] = await admin`select count(*)::int as copies,max(attempts)::int as attempts,
      bool_and(state='done') as done from matrix_jobs.embedding_jobs
      where kind='memory' and resource_id=${delayed.memory_id}::uuid`;
    assert.equal(completed.copies, 1);
    assert.equal(completed.attempts, 2);
    assert.equal(completed.done, true);
    console.log(JSON.stringify({ profile: 'repository_pinned_dev', model: pinned,
      fallbackBeforeWorker: true, partialWhileDelayed: partialA.coverage,
      fullAfterRetry: recoveredA.coverage, bCoverage: unaffectedB.coverage,
      staleJobs: report.counts.stale, readyJobs: report.counts.ready,
      controlledRetryAttempts: completed.attempts, directFixtureVectors: 0 }));
  } finally {
    await Promise.allSettled([app.close(), lexicalApp.close(), auth.end(), admin.end()]);
  }
});
