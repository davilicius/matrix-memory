-- Disposable CI-only integration. Never apply to an installed Matrix database.
-- The ordinary profile stops at 0007 and keeps its synthetic worker disabled.
alter table public.matrix_recall_requests add column embedding_model text;

create function matrix_jobs.complete_pinned_dev(
  p_id bigint,p_token uuid,p_embedding extensions.vector(384)
) returns text language plpgsql security definer set search_path = '' as $$
declare
  job matrix_jobs.embedding_jobs%rowtype;
  changed integer;
  pinned constant text := 'Supabase/gte-small@93b36ff09519291b77d6000d2e86bd8565378086';
begin
  select * into job from matrix_jobs.embedding_jobs j where j.id=p_id for update;
  if not found or job.state<>'leased' or job.lease_token is distinct from p_token
     or job.lease_until<now() then
    return 'lost';
  end if;
  if p_embedding is null or extensions.vector_dims(p_embedding)<>384 then
    raise exception 'pinned DEV vector must have 384 dimensions';
  end if;
  perform pg_catalog.set_config('matrix.owner',job.owner_id::text,true);
  if job.kind='memory' then
    update public.memory_nodes n
      set embedding=p_embedding,embedding_model=pinned,embedding_status='ready',
          embedding_updated_at=now(),embedding_error=null
      where n.id=job.resource_id and n.owner_id=job.owner_id
        and n.embedding_input_hash=job.input_hash;
  elsif job.kind='query' then
    update public.matrix_recall_requests r
      set embedding=p_embedding,embedding_model=pinned,status='ready',
          error=null,updated_at=now(),expires_at=now()+interval '24 hours'
      where r.id=job.resource_id and r.owner_id=job.owner_id
        and r.query_hash=job.input_hash;
  else
    raise exception 'unsupported job kind';
  end if;
  get diagnostics changed = row_count;
  update matrix_jobs.embedding_jobs j set state='done',lease_until=null,
    lease_token=null,updated_at=now() where j.id=p_id;
  return case when changed=1 then 'ready' else 'stale' end;
end $$;
revoke all on function matrix_jobs.complete_pinned_dev(bigint,uuid,extensions.vector) from public;
grant execute on function matrix_jobs.complete_pinned_dev(bigint,uuid,extensions.vector)
  to matrix_embedding_worker;
