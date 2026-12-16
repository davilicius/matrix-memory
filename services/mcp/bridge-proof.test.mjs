import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { createBridgeIssuer, createBridgeVerifier } from './bridge-proof.mjs';

test('signed DEV handoff binds authenticated subject, operation, body, audience, expiry and replay', async () => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let time = 1_700_000_000_000;
  const identity = { issuer: 'https://synthetic.invalid', subject: 'a',
    clientId: 'gte-dev', sessionId: 'gte-a' };
  const issue = createBridgeIssuer({ authenticate: async token => token === 'valid-oauth' ? identity : null,
    privateKey: pair.privateKey, now: () => time });
  const verify = createBridgeVerifier({ publicKey: pair.publicKey, now: () => time });
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'tools/call',
    params: { name: 'fetch', arguments: { id: 'synthetic' } } }));
  assert.equal(await issue('invalid-oauth', body), null);
  const proof = await issue('valid-oauth', body);
  assert.equal(verify(proof, Buffer.from(body.toString().replace('synthetic', 'another'))), null);
  assert.deepEqual(verify(proof, body), identity);
  assert.equal(verify(proof, body), null, 'same signed request cannot replay');
  time += 21_000;
  assert.equal(verify(await issue('valid-oauth', body), body)?.subject, 'a');
  time += 21_000;
  assert.equal(verify(proof, body), null, 'expired proof fails closed');
});
