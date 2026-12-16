import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const names = ['profiles','life_periods','entities','sources','memory_nodes','memory_edges','memory_entities','memory_versions','retrieval_history','legacy_directives','matrix_recall_requests'];
const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';

test('canonical owner RLS migration fails on missing schema and restricts broad prior policies', { timeout: 20000 }, async () => {
  const db = new PGlite();
  try {
    const migration = readFileSync(new URL('../../profiles/self-hosted/migrations/0002_owner_rls.sql', import.meta.url), 'utf8');
    await assert.rejects(db.exec(migration), /Missing canonical Matrix table/);
    await db.exec('create role matrix_runtime nologin');
    for (const name of names) {
      const column = name === 'profiles' ? 'id' : 'owner_id';
      await db.exec(`create table public.${name} (${column} uuid not null, value text not null); alter table public.${name} enable row level security; create policy existing_allow on public.${name} for all to matrix_runtime using (true) with check (true); grant select,insert on public.${name} to matrix_runtime`);
    }
    await db.exec(migration);
    const policies = (await db.query("select count(*)::int n from pg_policies where policyname='matrix_self_hosted_owner'")).rows[0].n;
    assert.equal(policies, names.length);
    const forced = (await db.query("select count(*)::int n from pg_class where relname=any($1::text[]) and relforcerowsecurity", [names])).rows[0].n;
    assert.equal(forced, names.length);
    await db.query('insert into public.memory_nodes(owner_id,value) values($1,$2),($3,$4)', [ownerA, 'alpha', ownerB, 'beta']);
    await db.transaction(async tx => {
      await tx.exec('set local role matrix_runtime');
      assert.equal((await tx.query('select count(*)::int n from public.memory_nodes')).rows[0].n, 0);
      await tx.query("select set_config('matrix.owner',$1,true)", [ownerA]);
      assert.deepEqual((await tx.query('select value from public.memory_nodes')).rows.map(row => row.value), ['alpha']);
    });
    await assert.rejects(db.transaction(async tx => {
      await tx.exec('set local role matrix_runtime');
      await tx.query("select set_config('matrix.owner',$1,true)", [ownerA]);
      await tx.query('insert into public.memory_nodes(owner_id,value) values($1,$2)', [ownerB, 'forged']);
    }), /row-level security policy/);
  } finally {
    await db.close();
  }
});
