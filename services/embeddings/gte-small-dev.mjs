// Called only by the bounded Python worker after SHA-256 verification.
import assert from 'node:assert/strict';
import { pipeline, env } from '@huggingface/transformers';

assert.ok(process.env.GITHUB_ACTIONS === 'true' || process.env.MATRIX_PINNED_MODEL_VERIFIED === 'true');
assert.ok(process.env.MATRIX4_MODEL_DIR);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = `${process.env.MATRIX4_MODEL_DIR}/`;
env.cacheDir = `${process.env.MATRIX4_MODEL_DIR}/cache`;

let text = '';
for await (const chunk of process.stdin) {
  text += chunk;
  if (text.length > 8192) throw new Error('embedding input too long');
}
if (!text.trim()) throw new Error('embedding input empty');
const embedder = await pipeline('feature-extraction', 'gte-small', { device: 'cpu', dtype: 'fp32' });
try {
  const result = await embedder(text, { pooling: 'mean', normalize: true,
    truncation: true, max_length: 512 });
  const vector = Array.from(result.data);
  if (vector.length !== 384 || vector.some(value => !Number.isFinite(value))) throw new Error('invalid model output');
  const norm = Math.hypot(...vector);
  if (Math.abs(norm - 1) > 0.0001) throw new Error('model output not normalized');
  process.stdout.write(JSON.stringify(vector));
} finally {
  await embedder.dispose();
}
