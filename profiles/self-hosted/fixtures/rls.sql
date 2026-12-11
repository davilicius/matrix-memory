-- Synthetic in-memory PostgreSQL fixture. Never apply to an existing database.
create role matrix_fixture_runtime nologin;
create schema matrix_fixture;
grant usage on schema matrix_fixture to matrix_fixture_runtime;

create table matrix_fixture.memories (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  event_key text not null,
  title text not null,
  content text not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id,id),
  unique (owner_id,event_key)
);
create table matrix_fixture.relations (
  owner_id uuid not null,
  source_id uuid not null,
  target_id uuid not null,
  relation_type text not null,
  primary key (owner_id,source_id,target_id,relation_type),
  foreign key (owner_id,source_id) references matrix_fixture.memories(owner_id,id),
  foreign key (owner_id,target_id) references matrix_fixture.memories(owner_id,id)
);
create table matrix_fixture.query_cache (
  owner_id uuid not null,
  query text not null,
  result_ids uuid[] not null,
  primary key (owner_id,query)
);
create table matrix_fixture.history (
  owner_id uuid not null,
  id uuid not null default gen_random_uuid(),
  operation text not null,
  result_id uuid,
  primary key (owner_id,id)
);

do $$
declare name text;
begin
  foreach name in array array['memories','relations','query_cache','history'] loop
    execute format('alter table matrix_fixture.%I enable row level security',name);
    execute format('alter table matrix_fixture.%I force row level security',name);
    execute format('create policy own on matrix_fixture.%I to matrix_fixture_runtime using (owner_id = nullif(current_setting(''matrix.owner'',true),'''')::uuid) with check (owner_id = nullif(current_setting(''matrix.owner'',true),'''')::uuid)',name);
    execute format('grant select,insert,update,delete on matrix_fixture.%I to matrix_fixture_runtime',name);
  end loop;
end $$;
