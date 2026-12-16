// Run as root on the isolated, explicitly authorized Matrix DB only.
// Tokens exist only in this process. The finally block removes every fixture.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { request } from 'node:http';
import { spawnSync } from 'node:child_process';

const pg = sql => {
  const result = spawnSync('runuser', ['-u', 'postgres', '--', 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-h', '/run/postgresql', '-p', '5543', '-d', 'matrix'], { input: sql, encoding: 'utf8' });
  if (result.status !== 0) throw new Error('fixture_sql_failed');
};
const pgAsApp = sql => {
  const result = spawnSync('runuser', ['-u', 'matrix_backend', '--', 'psql', '-X', '-A', '-t', '-q',
    '-v', 'ON_ERROR_STOP=1', '-h', '/run/postgresql', '-p', '5543', '-U', 'matrix_app_login', '-d', 'matrix'],
    { input: sql, encoding: 'utf8' });
  return result;
};
const call = (token, operation, args = {}, headers = {}) => new Promise((resolve, reject) => {
  const body = JSON.stringify({ operation, arguments: args });
  const req = request({ socketPath: '/run/matrix4/local.sock', path: '/v1/call', method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers } }, res => {
    let response = '';
    res.on('data', chunk => response += chunk);
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(response) }));
  });
  req.on('error', reject); req.end(body);
});
const ownerA = randomUUID(), ownerB = randomUUID();
const tokenA = `mx4_${randomBytes(32).toString('base64url')}`;
const tokenB = `mx4_${randomBytes(32).toString('base64url')}`;
const hash = token => createHash('sha256').update(token).digest('hex');
const key = `matrix4-test-${randomBytes(8).toString('hex')}`;
let created = false;
try {
  pg(`begin;
    insert into matrix_auth.principals(issuer,subject,owner_id,active)
      values ('https://synthetic.invalid','${key}-a','${ownerA}',true),
             ('https://synthetic.invalid','${key}-b','${ownerB}',true);
    insert into matrix_auth.backend_credentials(token_sha256,owner_id,active)
      values (decode('${hash(tokenA)}','hex'),'${ownerA}',true),
             (decode('${hash(tokenB)}','hex'),'${ownerB}',true);
    commit;`);
  created = true;
  const memory = who => ({ event_key: `${key}-${who}`, memory_type: 'fact',
    title: `Synthetic ${who}`, content: `Only ${who} may read this fixture`,
    source: { type: 'testimony', title: 'Synthetic integration test' } });
  const writeA = await call(tokenA, 'remember', memory('a'));
  const writeB = await call(tokenB, 'remember', memory('b'));
  assert.equal(writeA.status, 200); assert.equal(writeB.status, 200);
  const listA = await call(tokenA, 'list_recent', { limit: 10 });
  const listB = await call(tokenB, 'list_recent', { limit: 10 });
  assert.equal(listA.status, 200); assert.equal(listB.status, 200);
  const idA = listA.body.result.items[0].id;
  const idB = listB.body.result.items[0].id;
  assert.notEqual(idA, idB);
  assert.equal(listA.body.result.items.length, 1);
  assert.equal(listB.body.result.items.length, 1);
  assert.equal((await call(tokenA, 'fetch', { id: idA })).status, 200);
  assert.equal((await call(tokenB, 'fetch', { id: idB })).status, 200);
  assert.notEqual((await call(tokenA, 'fetch', { id: idB })).status, 200);
  assert.notEqual((await call(tokenB, 'fetch', { id: idA })).status, 200);
  assert.equal((await call(tokenA, 'remember', { ...memory('forged'), owner_id: ownerB })).status, 400);
  assert.equal((await call(tokenA, 'status', { owner_id: ownerB }, { 'x-owner-id': ownerB })).status, 400);
  assert.equal((await call(tokenA, 'query', { sql: 'select 1' })).status, 400);
  assert.equal((await call(tokenA, 'list_recent', { limit: 10 }, { 'x-owner-id': ownerB })).body.result.items.length, 1);
  assert.equal((await call(`mx4_${randomBytes(32).toString('base64url')}`, 'status')).status, 401);
  pg(`update matrix_auth.backend_credentials set active=false,revoked_at=now()
      where token_sha256=decode('${hash(tokenA)}','hex');`);
  assert.equal((await call(tokenA, 'list_recent', { limit: 10 })).status, 401);
  assert.equal((await call(tokenB, 'list_recent', { limit: 10 })).status, 200);
  const scoped = pgAsApp(`begin;
    set local role matrix_app_runtime;
    select set_config('matrix.owner','${ownerA}',true);
    select count(*) from public.memory_nodes;
    commit;
    begin;
    set local role matrix_app_runtime;
    select count(*) from public.memory_nodes;
    commit;`);
  assert.equal(scoped.status, 0);
  assert.deepEqual(scoped.stdout.trim().split('\n').slice(-2), ['1', '0']);
  const crossWrite = pgAsApp(`begin;
    set local role matrix_app_runtime;
    select set_config('matrix.owner','${ownerA}',true);
    insert into public.memory_nodes(owner_id,memory_type,title,content)
      values ('${ownerB}','fact','forged','forged');
    rollback;`);
  assert.notEqual(crossWrite.status, 0);
  const authTable = pgAsApp(`begin;
    set local role matrix_app_runtime;
    select count(*) from matrix_auth.backend_credentials;
    rollback;`);
  assert.notEqual(authTable.status, 0);
  const direct = spawnSync('runuser', ['-u', 'nobody', '--', 'psql', '-X', '-q', '-h', '/run/postgresql',
    '-p', '5543', '-U', 'matrix_app_login', '-d', 'matrix', '-c', 'select 1'], { encoding: 'utf8' });
  assert.notEqual(direct.status, 0);
  console.log('LOCAL_BACKEND_PASS: A/B own writes and reads, cross-owner denied, forged input denied, invalid/revoked token denied, transaction context cleared, cross-write and direct SQL denied');
} finally {
  if (created) {
    pg(`begin;
      delete from matrix_auth.principals where owner_id in ('${ownerA}','${ownerB}');
      commit;`);
  }
}
