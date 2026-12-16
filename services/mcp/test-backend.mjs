// Only for the in-memory RLS integration test. This is not the deployment backend.
export function fixtureBackendFactory(db) {
  function forOwner(ownerId) {
    async function transaction(fn) {
      return db.transaction(async tx => {
        await tx.exec('set local role matrix_fixture_runtime');
        await tx.query("select set_config('matrix.owner',$1,true)", [ownerId]);
        return fn(tx);
      });
    }
    async function select(query, values = []) {
      return transaction(async tx => (await tx.query(query, values)).rows);
    }
    const search = async ({ query, limit = 6 }) => transaction(async tx => {
      const cached = (await tx.query('select result_ids from matrix_fixture.query_cache where query=$1', [query])).rows[0];
      let ids = cached?.result_ids;
      if (!ids) {
        const rows = (await tx.query('select id from matrix_fixture.memories where title ilike $1 or content ilike $1 order by updated_at desc,id limit $2', ['%' + query + '%', limit])).rows;
        ids = rows.map(row => row.id);
        await tx.query('insert into matrix_fixture.query_cache(owner_id,query,result_ids) values($1,$2,$3)', [ownerId, query, ids]);
      }
      await tx.query('insert into matrix_fixture.history(owner_id,operation,result_id) values($1,$2,$3)', [ownerId, 'search', ids[0] ?? null]);
      return { hits: (await tx.query('select id,title,content from matrix_fixture.memories where id=any($1::uuid[])', [ids])).rows, mode: 'text_fixture' };
    });
    return {
      search,
      resolve_current: async args => ({ ...await search(args), currentness: 'fixture_only' }),
      fetch: async ({ id }) => transaction(async tx => {
        const row = (await tx.query('select id,title,content,updated_at from matrix_fixture.memories where id=$1', [id])).rows[0];
        if (!row) throw new Error('Recuerdo no encontrado.');
        await tx.query('insert into matrix_fixture.history(owner_id,operation,result_id) values($1,$2,$3)', [ownerId, 'fetch', id]);
        return { memory: row };
      }),
      related: async ({ id }) => transaction(async tx => {
        const exists = (await tx.query('select id from matrix_fixture.memories where id=$1', [id])).rows.length;
        if (!exists) throw new Error('Recuerdo no encontrado.');
        return { relations: (await tx.query('select source_id,target_id,relation_type from matrix_fixture.relations where source_id=$1 or target_id=$1', [id])).rows };
      }),
      list_recent: async ({ limit = 10 }) => ({ items: await select('select id,event_key,title from matrix_fixture.memories order by updated_at desc,id limit $1', [limit]) }),
      remember: async args => transaction(async tx => {
        const prior = (await tx.query('select id from matrix_fixture.memories where event_key=$1', [args.event_key])).rows[0];
        if (prior) return { status: 'existing', memory_id: prior.id };
        const row = (await tx.query('insert into matrix_fixture.memories(owner_id,event_key,title,content) values($1,$2,$3,$4) returning id', [ownerId, args.event_key, args.title, args.content])).rows[0];
        for (const relation of args.relations ?? []) {
          if (relation.target_node_id) await tx.query('insert into matrix_fixture.relations(owner_id,source_id,target_id,relation_type) values($1,$2,$3,$4)', [ownerId, row.id, relation.target_node_id, relation.type]);
        }
        return { status: 'created', memory_id: row.id };
      }),
      supersede: async args => transaction(async tx => {
        const target = (await tx.query('select id,updated_at from matrix_fixture.memories where id=$1', [args.target_id])).rows[0];
        if (!target) throw new Error('Recuerdo no encontrado.');
        if (new Date(target.updated_at).toISOString() !== new Date(args.expected_updated_at).toISOString()) throw new Error('stale_target');
        const prior = (await tx.query('select id from matrix_fixture.memories where event_key=$1', [args.replacement.event_key])).rows[0];
        if (prior) return { status: 'existing', replacement_id: prior.id };
        const replacement = (await tx.query('insert into matrix_fixture.memories(owner_id,event_key,title,content) values($1,$2,$3,$4) returning id', [ownerId, args.replacement.event_key, args.replacement.title, args.replacement.content])).rows[0];
        await tx.query('insert into matrix_fixture.relations(owner_id,source_id,target_id,relation_type) values($1,$2,$3,$4)', [ownerId, replacement.id, target.id, 'supersedes']);
        return { status: 'created', replacement_id: replacement.id };
      }),
      status: async () => ({ status: 'ok', memories: (await select('select count(*)::int n from matrix_fixture.memories'))[0].n }),
    };
  }
  return { forOwner };
}
