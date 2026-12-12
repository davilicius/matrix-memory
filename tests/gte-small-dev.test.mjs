import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pipeline, env } from '@huggingface/transformers';
import postgres from 'postgres';

const socket = process.env.MATRIX4_SOCKET_DIR;
const modelDir = process.env.MATRIX4_MODEL_DIR;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && socket && modelDir);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = `${modelDir}/`;
env.cacheDir = `${modelDir}/cache`;

test('pinned public ONNX gte-small: Spanish synthetic hybrid and A/B RLS', async () => {
  const embedder = await pipeline('feature-extraction', 'gte-small', { device: 'cpu', dtype: 'fp32' });
  const embed = async (text) => {
    const result = await embedder(text, { pooling: 'mean', normalize: true });
    const vector = Array.from(result.data);
    assert.equal(vector.length, 384);
    const norm = Math.hypot(...vector);
    assert.ok(Math.abs(norm - 1) < 0.0001, `normalization: ${norm}`);
    return vector;
  };
  const rows = [
    ['11111111-1111-4111-8111-111111111111', 'factura de fibra óptica', 'factura de fibra óptica'],
    ['11111111-1111-4111-8111-111111111111', 'Pago de internet doméstico', 'La conexión doméstica se pagó el lunes'],
    ['11111111-1111-4111-8111-111111111111', 'Cultivo de tomates', 'Las plantas necesitan agua'],
    ['22222222-2222-4222-8222-222222222222', 'factura de fibra óptica', 'factura de fibra óptica'],
  ];
  const admin = postgres({ host: socket, database: 'matrix_dev', username: 'postgres', max: 1 });
  const app = postgres({ host: socket, database: 'matrix_dev', username: 'matrix_dev_app', max: 2 });
  try {
    const inserted = [];
    for (const [owner, title, content] of rows) {
      const [row] = await admin`
        insert into public.memory_nodes(owner_id,memory_type,title,content)
        values (${owner},'fact',${title},${content}) returning id,owner_id`;
      // The versioned before-insert trigger clears stale vectors and queues work.
      // Complete only this synthetic row after its input has been recorded.
      await admin`update public.memory_nodes set embedding=${JSON.stringify(await embed(content))}::extensions.vector,
        embedding_status='ready' where id=${row.id}`;
      inserted.push(row);
    }
    const query = 'factura de fibra óptica';
    const queryVector = await embed(query);
    const recall = async (owner, vector) => app.begin(async (tx) => {
      await tx`set role matrix_app_runtime`;
      await tx`select set_config('matrix.owner', ${owner}, true)`;
      const [row] = await tx`select public.matrix_recall(${tx.json({ query, query_embedding: vector, limit: 4, hops: 0 })}) as result`;
      return row.result;
    });
    const a = await recall(rows[0][0], queryVector);
    const b = await recall(rows[3][0], queryVector);
    assert.equal(a.semantic, true);
    assert.equal(b.semantic, true);
    assert.equal(a.hits[0].id, inserted[0].id, 'identical Spanish query ranks first');
    assert.equal(b.hits[0].id, inserted[3].id);
    assert.ok(a.hits.every((hit) => inserted.slice(0, 3).some((row) => row.id === hit.id)));
    assert.ok(b.hits.every((hit) => hit.id === inserted[3].id));
    assert.equal(a.hits.length, 3, 'vector candidates include memory without exact lexical match');
    const gapQuery = await embed('automóvil descompuesto');
    const gapMemory = await embed('coche averiado');
    const cosine = gapQuery.reduce((sum, value, i) => sum + value * gapMemory[i], 0);
    console.log(JSON.stringify({ model: 'Supabase/gte-small', revision: '93b36ff09519291b77d6000d2e86bd8565378086', dimensions: 384, normalized: true, topA: 'exact synthetic match', topB: 'exact synthetic match', aHits: a.hits.length, bHits: b.hits.length, spanishParaphraseCosine: Number(cosine.toFixed(4)) }));
  } finally {
    await app.end();
    await admin.end();
    await embedder.dispose();
  }
});
