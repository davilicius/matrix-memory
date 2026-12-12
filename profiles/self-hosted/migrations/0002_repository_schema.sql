-- MATRIX-4 repository-derived TABLE baseline. Source mapping and hashes below.
-- This is a new-install schema projection, not an attested live Supabase schema.
-- Requires pgvector and pg_trgm; no production source, data or secrets are read.
-- Apply after 0001_identity in an empty dedicated database only.
-- supabase/migrations/20260723234127_create_matrix_cognitive_core.sql sha256=fee044f0e17bf1e096f238ecc3e5ba14db8dd0862c5ee9f12cae2fe83f69dfd3
-- supabase/migrations/20260818195341_matrix_embedding_pipeline_core.sql sha256=e6d9eb1163aceaef6c8eb1c0c12a6d3e8bfc74873f1648fb14fa60a129578d8f
-- supabase/migrations/20260818200246_reconcile_matrix_remember_contract.sql sha256=930fcf05059bbd75a5d4ea060b8671a34525b41e58f78c76991be943a11f93c5
-- supabase/migrations/20260818200648_matrix_sql_semantic_recall_adapter.sql sha256=ce135671e26d9de3f777cefe98bd77e15246a961614399bf114e35bb479b11a0
create schema extensions;
revoke all on schema extensions from public;
create extension vector with schema extensions;
create extension pg_trgm with schema extensions;

create table public.profiles (
  id uuid primary key references matrix_auth.principals(owner_id) on delete cascade,
  display_name text,
  full_name text,
  birth_date date,
  timezone text not null default 'America/Mexico_City',
  default_language text not null default 'es',
  biography text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.life_periods (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  name text not null,
  description text,
  starts_on date,
  ends_on date,
  importance smallint not null default 50 check (importance between 0 and 100),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

create table public.entities (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  kind text not null check (kind in (
    'person','organization','place','project','device','technology',
    'concept','event','document','other'
  )),
  canonical_name text not null,
  aliases text[] not null default '{}',
  description text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index entities_owner_kind_name_uidx
  on public.entities (owner_id, kind, lower(canonical_name));
create index entities_name_trgm_idx
  on public.entities using gin (canonical_name extensions.gin_trgm_ops);

create table public.sources (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  source_type text not null check (source_type in (
    'conversation','document','email','photo','audio','video','note',
    'database','web','sensor','testimony','other'
  )),
  title text,
  uri text,
  storage_path text,
  content_text text,
  captured_at timestamptz,
  checksum text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memory_nodes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  memory_type text not null check (memory_type in (
    'episode','fact','decision','intention','project','reflection',
    'preference','procedure','identity','hypothesis'
  )),
  title text not null,
  content text not null,
  summary text,
  occurred_at timestamptz,
  ended_at timestamptz,
  valid_from timestamptz,
  valid_to timestamptz,
  place_text text,
  importance smallint not null default 50 check (importance between 0 and 100),
  emotional_intensity smallint not null default 0 check (emotional_intensity between 0 and 100),
  emotional_valence smallint not null default 0 check (emotional_valence between -100 and 100),
  confidence smallint not null default 70 check (confidence between 0 and 100),
  truth_status text not null default 'reported' check (truth_status in (
    'reported','verified','inferred','disputed','unknown'
  )),
  lifecycle_status text not null default 'active' check (lifecycle_status in (
    'active','superseded','archived'
  )),
  access_level text not null default 'private' check (access_level in (
    'private','trusted','family','legacy'
  )),
  source_id uuid references public.sources(id) on delete set null,
  life_period_id uuid references public.life_periods(id) on delete set null,
  parent_id uuid references public.memory_nodes(id) on delete set null,
  embedding extensions.vector(384),
  embedding_model text not null default 'Supabase/gte-small',
  fts tsvector generated always as (
    setweight(to_tsvector('spanish', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('spanish', coalesce(summary, '')), 'B') ||
    setweight(to_tsvector('spanish', coalesce(content, '')), 'C') ||
    setweight(to_tsvector('spanish', coalesce(place_text, '')), 'D')
  ) stored,
  recall_count integer not null default 0,
  last_recalled_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ended_at is null or occurred_at is null or ended_at >= occurred_at),
  check (valid_to is null or valid_from is null or valid_to >= valid_from),
  check (parent_id is null or parent_id <> id)
);

create index memory_nodes_owner_type_idx
  on public.memory_nodes (owner_id, memory_type, occurred_at desc);
create index memory_nodes_owner_status_idx
  on public.memory_nodes (owner_id, lifecycle_status);
create index memory_nodes_fts_idx
  on public.memory_nodes using gin (fts);
create index memory_nodes_embedding_hnsw_idx
  on public.memory_nodes using hnsw (embedding extensions.vector_cosine_ops);

create table public.memory_edges (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  source_node_id uuid not null references public.memory_nodes(id) on delete cascade,
  target_node_id uuid not null references public.memory_nodes(id) on delete cascade,
  relation_type text not null check (relation_type in (
    'related_to','caused','resulted_in','part_of','involves',
    'occurred_before','occurred_after','contradicts','supersedes',
    'supports','inspired','depends_on','same_topic_as','located_at'
  )),
  weight numeric(4,3) not null default 0.500 check (weight between 0 and 1),
  confidence smallint not null default 70 check (confidence between 0 and 100),
  valid_from timestamptz,
  valid_to timestamptz,
  source_id uuid references public.sources(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (source_node_id <> target_node_id),
  check (valid_to is null or valid_from is null or valid_to >= valid_from),
  unique (owner_id, source_node_id, target_node_id, relation_type)
);

create index memory_edges_source_idx
  on public.memory_edges (owner_id, source_node_id);
create index memory_edges_target_idx
  on public.memory_edges (owner_id, target_node_id);

create table public.memory_entities (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  memory_node_id uuid not null references public.memory_nodes(id) on delete cascade,
  entity_id uuid not null references public.entities(id) on delete cascade,
  role text not null default 'mentioned',
  weight numeric(4,3) not null default 0.500 check (weight between 0 and 1),
  created_at timestamptz not null default now(),
  unique (memory_node_id, entity_id, role)
);

create index memory_entities_node_idx
  on public.memory_entities (owner_id, memory_node_id);
create index memory_entities_entity_idx
  on public.memory_entities (owner_id, entity_id);

create table public.memory_versions (
  id bigint generated always as identity primary key,
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  memory_node_id uuid not null references public.memory_nodes(id) on delete cascade,
  version_no integer not null,
  snapshot jsonb not null,
  change_reason text,
  created_at timestamptz not null default now()
);

create index memory_versions_node_idx
  on public.memory_versions (owner_id, memory_node_id, version_no desc);

create table public.retrieval_history (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  query_text text not null,
  result_node_ids uuid[] not null default '{}',
  feedback smallint check (feedback between -1 and 1),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index retrieval_history_owner_created_idx
  on public.retrieval_history (owner_id, created_at desc);

create table public.legacy_directives (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  name text not null,
  beneficiary_contact text,
  instructions text not null,
  activation_condition text,
  is_active boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.memory_nodes
  add column if not exists embedding_status text not null default 'pending',
  add column if not exists embedding_input_hash text,
  add column if not exists embedding_updated_at timestamptz,
  add column if not exists embedding_error text;

do $m$ begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.memory_nodes'::regclass
      and conname = 'memory_nodes_embedding_status_check'
  ) then
    alter table public.memory_nodes add constraint memory_nodes_embedding_status_check
      check (embedding_status in ('pending','processing','ready','error'));
  end if;
end $m$;

alter table public.memory_nodes add column if not exists event_key text;
do $m$ begin
  if not exists(select 1 from pg_constraint
    where conrelid='public.memory_nodes'::regclass
      and conname='memory_nodes_event_key_check') then
    alter table public.memory_nodes add constraint memory_nodes_event_key_check
      check(event_key is null or length(btrim(event_key)) between 1 and 200);
  end if;
end $m$;
create unique index if not exists memory_nodes_owner_event_key_uidx
on public.memory_nodes(owner_id,event_key) where event_key is not null;
comment on column public.memory_nodes.event_key is
'Stable idempotency key unique per owner; prevents duplicate memories from repeated ingestion.';

create table if not exists public.matrix_recall_requests(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
 query_text text not null,query_hash text not null,embedding extensions.vector(384),
 status text not null default 'queued' check(status in('queued','processing','ready','error')),
 error text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 expires_at timestamptz not null default(now()+interval '24 hours'),unique(owner_id,query_hash)
);
create index if not exists matrix_recall_requests_owner_status_idx
on public.matrix_recall_requests(owner_id,status,updated_at desc);

create or replace function public.validate_memory_edge_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  source_owner uuid;
  target_owner uuid;
begin
  select owner_id into source_owner from public.memory_nodes where id = new.source_node_id;
  select owner_id into target_owner from public.memory_nodes where id = new.target_node_id;
  if source_owner is null or target_owner is null then
    raise exception 'Memory edge references a missing node';
  end if;
  if new.owner_id <> source_owner or new.owner_id <> target_owner then
    raise exception 'Memory edge may only connect nodes owned by the same user';
  end if;
  return new;
end;
$$;

create trigger memory_edges_validate_owner
  before insert or update on public.memory_edges
  for each row execute function public.validate_memory_edge_owner();

create or replace function public.validate_memory_entity_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  node_owner uuid;
  linked_entity_owner uuid;
begin
  select owner_id into node_owner from public.memory_nodes where id = new.memory_node_id;
  select owner_id into linked_entity_owner from public.entities where id = new.entity_id;
  if node_owner is null or linked_entity_owner is null then
    raise exception 'Memory entity link references a missing record';
  end if;
  if new.owner_id <> node_owner or new.owner_id <> linked_entity_owner then
    raise exception 'Memory entity link may only join records owned by the same user';
  end if;
  return new;
end;
$$;

create trigger memory_entities_validate_owner
  before insert or update on public.memory_entities
  for each row execute function public.validate_memory_entity_owner();
