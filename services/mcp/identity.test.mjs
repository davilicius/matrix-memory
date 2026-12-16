import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdentityGate } from './identity.mjs';

const identity = { issuer: 'https://id.example.test', subject: 'synthetic-a', clientId: 'client-a', sessionId: 'session-a' };
const owner_id = '11111111-1111-4111-8111-111111111111';

test('maps a verified principal and client grant to an internal owner', async () => {
  const gate = createIdentityGate(async input => input === identity ? { owner_id, role: 'writer' } : null);
  assert.deepEqual(await gate(identity), { ownerId: owner_id, role: 'writer' });
  assert.equal(await gate({ ...identity, subject: 'synthetic-b' }), null);
});

test('fails closed for unknown roles, malformed owner IDs, and absent identity', async () => {
  assert.equal(await createIdentityGate(async () => ({ owner_id, role: 'admin' }))(identity), null);
  assert.equal(await createIdentityGate(async () => ({ owner_id: 'bad', role: 'reader' }))(identity), null);
  assert.equal(await createIdentityGate(async () => ({ owner_id, role: 'reader' }))(null), null);
});
