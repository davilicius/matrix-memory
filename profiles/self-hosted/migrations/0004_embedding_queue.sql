-- Dedicated Matrix queue; no pgmq, pg_cron, pg_net or Vault dependency.
-- Apply only to a fresh, dedicated database as matrix_owner.
create schema matrix_jobs;
revoke all on schema matrix_jobs from public;

create table matrix_jobs.embedding_jobs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('memory','query')),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  resource_id uuid not null,
  input_hash text not null check (input_hash ~ '^[0-9a-f]{32}$'),
  state text not null default 'queued' check (state in ('queued','leased','done','dead')),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  available_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, owner_id, resource_id, input_hash),
  check ((state = 'leased') = (lease_until is not null and lease_token is not null))
);
create index embedding_jobs_claim_idx
  on matrix_jobs.embedding_jobs(available_at,id)
  where state in ('queued','leased');
revoke all on matrix_jobs.embedding_jobs from public;

create function matrix_jobs.input_hash(p_title text,p_summary text,p_content text,p_place text)
returns text language sql immutable set search_path = '' as $$
  select pg_catalog.md5(pg_catalog.concat_ws(E'\n\n',coalesce(p_title,''),
    coalesce(p_summary,''),coalesce(p_content,''),coalesce(p_place,'')))
$$;
create function matrix_jobs.prepare_memory()
returns trigger language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  h := matrix_jobs.input_hash(new.title,new.summary,new.content,new.place_text);
  if tg_op = 'INSERT' or h is distinct from old.embedding_input_hash then
    new.embedding := null;
    new.embedding_status := 'pending';
    new.embedding_input_hash := h;
    new.embedding_updated_at := null;
    new.embedding_error := null;
  end if;
  return new;
end $$;
create trigger matrix_prepare_memory before insert or update of title,summary,content,place_text
  on public.memory_nodes for each row execute function matrix_jobs.prepare_memory();

create function matrix_jobs.enqueue_memory()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.embedding_status = 'pending' and (tg_op = 'INSERT'
      or new.embedding_input_hash is distinct from old.embedding_input_hash) then
    insert into matrix_jobs.embedding_jobs(kind,owner_id,resource_id,input_hash)
      values('memory',new.owner_id,new.id,new.embedding_input_hash)
      on conflict (kind,owner_id,resource_id,input_hash) do update
      set state='queued',attempts=0,available_at=now(),lease_until=null,
          lease_token=null,updated_at=now()
      where matrix_jobs.embedding_jobs.state in ('done','dead');
  end if;
  return new;
end $$;
create trigger matrix_enqueue_memory after insert or update of title,summary,content,place_text
  on public.memory_nodes for each row execute function matrix_jobs.enqueue_memory();

create function matrix_jobs.enqueue_query()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'queued' and (tg_op = 'INSERT'
      or new.query_hash is distinct from old.query_hash
      or old.status is distinct from 'queued') then
    insert into matrix_jobs.embedding_jobs(kind,owner_id,resource_id,input_hash)
      values('query',new.owner_id,new.id,new.query_hash)
      on conflict (kind,owner_id,resource_id,input_hash) do update
      set state='queued',attempts=0,available_at=now(),lease_until=null,
          lease_token=null,updated_at=now()
      where matrix_jobs.embedding_jobs.state in ('done','dead');
  end if;
  return new;
end $$;
create trigger matrix_enqueue_query after insert or update of query_text,query_hash,status
  on public.matrix_recall_requests for each row execute function matrix_jobs.enqueue_query();

create function matrix_jobs.claim_one(p_lease_seconds integer default 60)
returns table(id bigint,kind text,owner_id uuid,resource_id uuid,input_hash text,
              attempts smallint,lease_token uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if p_lease_seconds not between 5 and 3600 then
    raise exception 'invalid lease duration';
  end if;
  update matrix_jobs.embedding_jobs j
    set state='dead',lease_until=null,lease_token=null,updated_at=now()
  where j.state='leased' and j.lease_until<now() and j.attempts>=5;
  return query
  with selected as (
    select j.id from matrix_jobs.embedding_jobs j
    where j.attempts<5 and ((j.state='queued' and j.available_at<=now())
       or (j.state='leased' and j.lease_until<now()))
    order by j.available_at,j.id for update skip locked limit 1
  )
  update matrix_jobs.embedding_jobs j
    set state='leased', attempts=j.attempts+1,
        lease_until=now()+make_interval(secs=>p_lease_seconds),
        lease_token=gen_random_uuid(), updated_at=now()
  from selected s where j.id=s.id
  returning j.id,j.kind,j.owner_id,j.resource_id,j.input_hash,j.attempts,j.lease_token;
end $$;

create function matrix_jobs.finish(p_id bigint,p_token uuid,p_success boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  update matrix_jobs.embedding_jobs j
  set state=case when p_success then 'done' when j.attempts>=5 then 'dead' else 'queued' end,
      lease_until=null,lease_token=null,
      available_at=case when p_success or j.attempts>=5 then j.available_at
                        else now()+make_interval(secs=>least(3600,10*(2^(j.attempts-1))::integer)) end,
      updated_at=now()
  where j.id=p_id and j.state='leased' and j.lease_token=p_token
    and j.lease_until>=now();
  get diagnostics changed = row_count;
  return changed=1;
end $$;

revoke all on all functions in schema matrix_jobs from public;
grant usage on schema matrix_jobs to matrix_embedding_worker;
grant execute on function matrix_jobs.claim_one(integer),matrix_jobs.finish(bigint,uuid,boolean)
  to matrix_embedding_worker;
