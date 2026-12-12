-- Generated from five pinned, public, versioned SQL sources by scripts/build-portable-rpcs.py.

-- DEV projection only: auth.uid() -> transaction-local matrix.owner (never a client payload).

-- archive_memory_version now derives from the later INVOKER source.

-- Its DEV trigger runs on every update; the source function filters substantive changes.

-- memory_context search_path public -> empty.

-- No historical migration is replayed wholesale. No production catalog definition is embedded.

create or replace function public.set_memory_node_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if row(
    old.event_key, old.memory_type, old.title, old.content, old.summary, old.occurred_at,
    old.ended_at, old.valid_from, old.valid_to, old.place_text, old.importance,
    old.emotional_intensity, old.emotional_valence, old.confidence, old.truth_status,
    old.lifecycle_status, old.access_level, old.source_id, old.life_period_id, old.parent_id,
    old.metadata
  ) is distinct from row(
    new.event_key, new.memory_type, new.title, new.content, new.summary, new.occurred_at,
    new.ended_at, new.valid_from, new.valid_to, new.place_text, new.importance,
    new.emotional_intensity, new.emotional_valence, new.confidence, new.truth_status,
    new.lifecycle_status, new.access_level, new.source_id, new.life_period_id, new.parent_id,
    new.metadata
  ) then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end
$function$;

create trigger memory_nodes_set_updated_at before update on public.memory_nodes
for each row execute function public.set_memory_node_updated_at();

create or replace function public.archive_memory_version()
returns trigger language plpgsql security invoker set search_path = '' as $m$
declare next_version integer; substantive_change boolean;
begin
  substantive_change := row(
    old.event_key,old.memory_type,old.title,old.content,old.summary,old.occurred_at,
    old.ended_at,old.valid_from,old.valid_to,old.place_text,old.importance,
    old.emotional_intensity,old.emotional_valence,old.confidence,old.truth_status,
    old.lifecycle_status,old.access_level,old.source_id,old.life_period_id,old.parent_id,old.metadata
  ) is distinct from row(
    new.event_key,new.memory_type,new.title,new.content,new.summary,new.occurred_at,
    new.ended_at,new.valid_from,new.valid_to,new.place_text,new.importance,
    new.emotional_intensity,new.emotional_valence,new.confidence,new.truth_status,
    new.lifecycle_status,new.access_level,new.source_id,new.life_period_id,new.parent_id,new.metadata
  );
  if not substantive_change then return new; end if;
  select coalesce(max(mv.version_no),0)+1 into next_version
  from public.memory_versions mv where mv.memory_node_id=old.id;
  insert into public.memory_versions(owner_id,memory_node_id,version_no,snapshot,change_reason)
  values(
    old.owner_id,old.id,next_version,
    to_jsonb(old)-'fts'-'embedding'-'embedding_status'-'embedding_input_hash'
      -'embedding_updated_at'-'embedding_error'-'recall_count'-'last_recalled_at'-'updated_at',
    coalesce(current_setting('app.change_reason',true),'Actualización de memoria')
  );
  return new;
end $m$;

create trigger memory_nodes_archive_version before update on public.memory_nodes
for each row execute function public.archive_memory_version();

create or replace function public.memory_context(
  p_seed_ids uuid[],
  p_hops integer default 1
)
returns table (
  node_id uuid,
  depth integer,
  activation double precision,
  memory_type text,
  title text,
  summary text,
  occurred_at timestamptz,
  truth_status text
)
language sql
stable
security invoker
set search_path = ''
as $$
with recursive walk(node_id, depth, activation, path) as (
  select n.id, 0, 1.0::double precision, array[n.id]
  from public.memory_nodes n
  where n.owner_id = nullif(current_setting('matrix.owner',true),'')::uuid
    and n.id = any(p_seed_ids)
    and n.lifecycle_status = 'active'

  union all

  select
    case when e.source_node_id = w.node_id then e.target_node_id else e.source_node_id end,
    w.depth + 1,
    w.activation * e.weight::double precision * 0.75,
    w.path || case when e.source_node_id = w.node_id then e.target_node_id else e.source_node_id end
  from walk w
  join public.memory_edges e
    on e.owner_id = nullif(current_setting('matrix.owner',true),'')::uuid
   and (e.source_node_id = w.node_id or e.target_node_id = w.node_id)
  where w.depth < least(greatest(p_hops, 0), 2)
    and not (
      case when e.source_node_id = w.node_id then e.target_node_id else e.source_node_id end
      = any(w.path)
    )
),
ranked as (
  select w.node_id, min(w.depth) as depth, max(w.activation) as activation
  from walk w
  group by w.node_id
)
select
  n.id,
  r.depth,
  r.activation,
  n.memory_type,
  n.title,
  n.summary,
  n.occurred_at,
  n.truth_status
from ranked r
join public.memory_nodes n on n.id = r.node_id
where n.owner_id = nullif(current_setting('matrix.owner',true),'')::uuid
order by r.depth, r.activation desc, n.importance desc;
$$;

CREATE OR REPLACE FUNCTION public.matrix_remember(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_auth_id uuid := nullif(current_setting('matrix.owner',true),'')::uuid;
  v_owner_id uuid;
  v_payload_owner uuid;
  v_event_key text;
  v_memory_id uuid;
  v_source_id uuid;
  v_life_period_id uuid;
  v_parent_id uuid;
  v_entity jsonb;
  v_entity_id uuid;
  v_entity_ids uuid[] := '{}'::uuid[];
  v_relation jsonb;
  v_target_id uuid;
  v_relation_id uuid;
  v_relation_ids uuid[] := '{}'::uuid[];
  v_source jsonb;
  v_occurred_at timestamptz;
  v_existing record;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload must be a JSON object';
  end if;

  v_payload_owner := nullif(btrim(p_payload->>'owner_id'), '')::uuid;

  if v_auth_id is not null then
    if v_payload_owner is not null and v_payload_owner <> v_auth_id then
      raise exception 'owner_id does not match the authenticated user';
    end if;
    v_owner_id := v_auth_id;
  else
    if current_user not in ('postgres', 'service_role', 'supabase_admin') then
      raise exception 'an authenticated user or privileged server role is required';
    end if;
    v_owner_id := v_payload_owner;
  end if;

  if v_owner_id is null then
    raise exception 'owner_id is required for server-side calls';
  end if;

  v_event_key := nullif(btrim(p_payload->>'event_key'), '');
  if v_event_key is null then
    raise exception 'event_key is required';
  end if;
  if length(v_event_key) > 200 then
    raise exception 'event_key must be 200 characters or fewer';
  end if;

  if nullif(btrim(p_payload->>'memory_type'), '') is null then
    raise exception 'memory_type is required';
  end if;
  if nullif(btrim(p_payload->>'title'), '') is null then
    raise exception 'title is required';
  end if;
  if nullif(btrim(p_payload->>'content'), '') is null then
    raise exception 'content is required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_owner_id::text || ':' || v_event_key, 0)
  );

  select n.id, n.source_id
    into v_existing
  from public.memory_nodes n
  where n.owner_id = v_owner_id
    and n.event_key = v_event_key;

  if found then
    return jsonb_build_object(
      'status', 'existing',
      'event_key', v_event_key,
      'memory_id', v_existing.id,
      'source_id', v_existing.source_id,
      'entity_ids', coalesce((
        select jsonb_agg(me.entity_id order by me.entity_id)
        from public.memory_entities me
        where me.owner_id = v_owner_id
          and me.memory_node_id = v_existing.id
      ), '[]'::jsonb),
      'relation_ids', coalesce((
        select jsonb_agg(e.id order by e.id)
        from public.memory_edges e
        where e.owner_id = v_owner_id
          and e.source_node_id = v_existing.id
      ), '[]'::jsonb)
    );
  end if;

  v_occurred_at := nullif(btrim(p_payload->>'occurred_at'), '')::timestamptz;
  v_parent_id := nullif(btrim(p_payload->>'parent_id'), '')::uuid;

  if v_parent_id is not null and not exists (
    select 1 from public.memory_nodes n
    where n.id = v_parent_id and n.owner_id = v_owner_id
  ) then
    raise exception 'parent_id does not belong to the owner or does not exist';
  end if;

  v_life_period_id := nullif(btrim(p_payload->>'life_period_id'), '')::uuid;
  if v_life_period_id is not null then
    if not exists (
      select 1 from public.life_periods lp
      where lp.id = v_life_period_id and lp.owner_id = v_owner_id
    ) then
      raise exception 'life_period_id does not belong to the owner or does not exist';
    end if;
  else
    select lp.id
      into v_life_period_id
    from public.life_periods lp
    where lp.owner_id = v_owner_id
      and lp.starts_on <= coalesce(v_occurred_at::date, current_date)
      and (lp.ends_on is null or lp.ends_on >= coalesce(v_occurred_at::date, current_date))
    order by lp.starts_on desc nulls last
    limit 1;
  end if;

  if nullif(btrim(p_payload->>'source_id'), '') is not null then
    v_source_id := (p_payload->>'source_id')::uuid;
    if not exists (
      select 1 from public.sources s
      where s.id = v_source_id and s.owner_id = v_owner_id
    ) then
      raise exception 'source_id does not belong to the owner or does not exist';
    end if;
  else
    v_source := p_payload->'source';
    if v_source is null or jsonb_typeof(v_source) <> 'object' then
      raise exception 'source object or source_id is required';
    end if;
    if nullif(btrim(v_source->>'type'), '') is null then
      raise exception 'source.type is required';
    end if;

    insert into public.sources (
      owner_id, source_type, title, uri, storage_path, content_text,
      captured_at, checksum, metadata
    )
    values (
      v_owner_id,
      v_source->>'type',
      nullif(btrim(v_source->>'title'), ''),
      nullif(btrim(v_source->>'uri'), ''),
      nullif(btrim(v_source->>'storage_path'), ''),
      nullif(v_source->>'content_text', ''),
      nullif(btrim(v_source->>'captured_at'), '')::timestamptz,
      nullif(btrim(v_source->>'checksum'), ''),
      coalesce(v_source->'metadata', '{}'::jsonb)
    )
    returning id into v_source_id;
  end if;

  insert into public.memory_nodes (
    owner_id, event_key, memory_type, title, content, summary,
    occurred_at, ended_at, valid_from, valid_to, place_text,
    importance, emotional_intensity, emotional_valence, confidence,
    truth_status, lifecycle_status, access_level,
    source_id, life_period_id, parent_id, metadata
  )
  values (
    v_owner_id,
    v_event_key,
    p_payload->>'memory_type',
    p_payload->>'title',
    p_payload->>'content',
    nullif(p_payload->>'summary', ''),
    v_occurred_at,
    nullif(btrim(p_payload->>'ended_at'), '')::timestamptz,
    nullif(btrim(p_payload->>'valid_from'), '')::timestamptz,
    nullif(btrim(p_payload->>'valid_to'), '')::timestamptz,
    nullif(btrim(p_payload->>'place_text'), ''),
    coalesce((p_payload->>'importance')::smallint, 50),
    coalesce((p_payload->>'emotional_intensity')::smallint, 0),
    coalesce((p_payload->>'emotional_valence')::smallint, 0),
    coalesce((p_payload->>'confidence')::smallint, 70),
    coalesce(nullif(p_payload->>'truth_status', ''), 'reported'),
    coalesce(nullif(p_payload->>'lifecycle_status', ''), 'active'),
    coalesce(nullif(p_payload->>'access_level', ''), 'private'),
    v_source_id,
    v_life_period_id,
    v_parent_id,
    coalesce(p_payload->'metadata', '{}'::jsonb)
      || jsonb_build_object('event_key', v_event_key)
  )
  returning id into v_memory_id;

  if p_payload ? 'entities' and jsonb_typeof(p_payload->'entities') <> 'array' then
    raise exception 'entities must be a JSON array';
  end if;

  for v_entity in
    select value from jsonb_array_elements(coalesce(p_payload->'entities', '[]'::jsonb))
  loop
    if nullif(btrim(v_entity->>'kind'), '') is null
       or nullif(btrim(v_entity->>'name'), '') is null then
      raise exception 'each entity requires kind and name';
    end if;

    insert into public.entities as existing (
      owner_id, kind, canonical_name, aliases, description, metadata
    )
    values (
      v_owner_id,
      v_entity->>'kind',
      v_entity->>'name',
      coalesce(
        array(select jsonb_array_elements_text(coalesce(v_entity->'aliases', '[]'::jsonb))),
        '{}'::text[]
      ),
      nullif(v_entity->>'description', ''),
      coalesce(v_entity->'metadata', '{}'::jsonb)
    )
    on conflict (owner_id, kind, lower(canonical_name))
    do update set
      aliases = (
        select coalesce(array_agg(distinct alias_value order by alias_value), '{}'::text[])
        from unnest(existing.aliases || excluded.aliases) as alias_value
      ),
      description = coalesce(existing.description, excluded.description),
      metadata = existing.metadata || excluded.metadata,
      updated_at = now()
    returning id into v_entity_id;

    insert into public.memory_entities (
      owner_id, memory_node_id, entity_id, role, weight
    )
    values (
      v_owner_id,
      v_memory_id,
      v_entity_id,
      coalesce(nullif(v_entity->>'role', ''), 'mentioned'),
      coalesce((v_entity->>'weight')::numeric, 0.5)
    )
    on conflict (memory_node_id, entity_id, role)
    do update set weight = greatest(public.memory_entities.weight, excluded.weight);

    v_entity_ids := array_append(v_entity_ids, v_entity_id);
  end loop;

  if p_payload ? 'relations' and jsonb_typeof(p_payload->'relations') <> 'array' then
    raise exception 'relations must be a JSON array';
  end if;

  for v_relation in
    select value from jsonb_array_elements(coalesce(p_payload->'relations', '[]'::jsonb))
  loop
    v_target_id := nullif(btrim(v_relation->>'target_node_id'), '')::uuid;

    if v_target_id is null and nullif(btrim(v_relation->>'target_event_key'), '') is not null then
      select n.id into v_target_id
      from public.memory_nodes n
      where n.owner_id = v_owner_id
        and n.event_key = v_relation->>'target_event_key';
    end if;

    if v_target_id is null or not exists (
      select 1 from public.memory_nodes n
      where n.id = v_target_id and n.owner_id = v_owner_id
    ) then
      raise exception 'each relation requires a valid target_node_id or target_event_key owned by the user';
    end if;

    if nullif(btrim(v_relation->>'type'), '') is null then
      raise exception 'each relation requires type';
    end if;

    insert into public.memory_edges as existing (
      owner_id, source_node_id, target_node_id, relation_type,
      weight, confidence, valid_from, valid_to, source_id, metadata
    )
    values (
      v_owner_id,
      v_memory_id,
      v_target_id,
      v_relation->>'type',
      coalesce((v_relation->>'weight')::numeric, 0.5),
      coalesce((v_relation->>'confidence')::smallint, 70),
      nullif(btrim(v_relation->>'valid_from'), '')::timestamptz,
      nullif(btrim(v_relation->>'valid_to'), '')::timestamptz,
      v_source_id,
      coalesce(v_relation->'metadata', '{}'::jsonb)
    )
    on conflict (owner_id, source_node_id, target_node_id, relation_type)
    do update set
      weight = greatest(existing.weight, excluded.weight),
      confidence = greatest(existing.confidence, excluded.confidence)
    returning id into v_relation_id;

    v_relation_ids := array_append(v_relation_ids, v_relation_id);
  end loop;

  return jsonb_build_object(
    'status', 'created',
    'event_key', v_event_key,
    'memory_id', v_memory_id,
    'source_id', v_source_id,
    'life_period_id', v_life_period_id,
    'entity_ids', to_jsonb(v_entity_ids),
    'relation_ids', to_jsonb(v_relation_ids)
  );
end;
$function$;

create or replace function public.stamp_memory_supersession()
returns trigger language plpgsql security invoker set search_path = ''
as $stamp$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$stamp$;

create trigger zz_memory_supersession_stamp before update on public.memory_nodes
for each row when (old.metadata->'last_supersession' is distinct from new.metadata->'last_supersession') execute function public.stamp_memory_supersession();

create or replace function public.matrix_supersede(p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_owner uuid := nullif(current_setting('matrix.owner',true),'')::uuid;
  v_target public.memory_nodes%rowtype;
  v_existing public.memory_nodes%rowtype;
  v_new jsonb;
  v_result jsonb;
  v_key text;
  v_scope text;
  v_reason text;
  v_hash text;
  v_id uuid;
  v_expected timestamptz;
  v_edge uuid;
begin
  if v_owner is null then
    raise exception using errcode = '42501', message = 'Authenticated owner required';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or not (p_payload ?& array['target_id','expected_updated_at','scope','reason','replacement'])
    or (p_payload - array['target_id','expected_updated_at','scope','reason','replacement']) <> '{}'::jsonb then
    raise exception using errcode = '22023', message = 'Invalid replacement request';
  end if;
  v_id := (p_payload->>'target_id')::uuid;
  v_expected := (p_payload->>'expected_updated_at')::timestamptz;
  v_scope := p_payload->>'scope';
  v_reason := btrim(p_payload->>'reason');
  v_new := p_payload->'replacement';
  if v_id is null or v_expected is null or not isfinite(v_expected)
    or v_scope is null or v_scope not in ('full','partial')
    or v_reason is null or length(v_reason) not between 1 and 2000
    or jsonb_typeof(v_new) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Invalid replacement request';
  end if;
  -- No identity/lifecycle overrides or hidden replacement edges in the payload.
  if (v_new - array['event_key','memory_type','title','content','summary','source',
      'occurred_at','ended_at','valid_from','valid_to','place_text','importance',
      'confidence','truth_status','emotional_intensity','emotional_valence',
      'access_level','parent_id','life_period_id','metadata','entities','relations']) <> '{}'::jsonb
    or (v_new ? 'metadata' and jsonb_typeof(v_new->'metadata') <> 'object')
    or (v_new->'metadata') ? '_matrix_supersession'
    or (v_new ? 'relations' and jsonb_typeof(v_new->'relations') <> 'array') then
    raise exception using errcode = '22023', message = 'Invalid replacement fields';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(v_new->'relations','[]'::jsonb)) r
    where r->>'type' = 'supersedes') then
    raise exception using errcode = '22023', message = 'Use the explicit replacement target';
  end if;
  -- This operation applies immediately. Scheduling historical/future transitions
  -- requires a separate as-of contract and must not silently invalidate today.
  if nullif(v_new->>'valid_from','')::timestamptz > now()
    or nullif(v_new->>'valid_to','')::timestamptz <= now() then
    raise exception using errcode = '22023', message = 'Replacement must be currently valid';
  end if;
  v_key := btrim(v_new->>'event_key');
  if v_key is null or length(v_key) not between 3 and 200
    or v_key !~ '^[a-z0-9][a-z0-9:._-]+$' then
    raise exception using errcode = '22023', message = 'Invalid event_key';
  end if;
  v_hash := encode(sha256(convert_to(p_payload::text,'UTF8')),'hex');
  -- Same namespace/order as matrix_remember: a retry and an ordinary save with
  -- the same event_key cannot race each other into partially applied changes.
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || ':' || v_key,0));
  select * into v_existing from public.memory_nodes
    where owner_id = v_owner and event_key = v_key;
  if found then
    if v_existing.metadata #>> '{_matrix_supersession,request_hash}' is distinct from v_hash then
      raise exception using errcode = 'P4091', message = 'Replacement event_key conflict';
    end if;
    select id into v_edge from public.memory_edges
      where owner_id = v_owner and source_node_id = v_existing.id
        and target_node_id = v_id and relation_type = 'supersedes'
        and metadata->>'request_hash' = v_hash;
    if v_edge is null then
      raise exception using errcode = 'P4091', message = 'Replacement receipt needs review';
    end if;
    return jsonb_build_object('status','existing','same_operation',true,
      'event_key',v_key,'memory_id',v_existing.id,'source_id',v_existing.source_id,
      'replaced_memory_id',v_id,'scope',v_scope,'relation_id',v_edge);
  end if;
  select * into v_target from public.memory_nodes
    where id = v_id and owner_id = v_owner for update;
  if not found then
    raise exception using errcode = 'P4040', message = 'Replacement target unavailable';
  end if;
  if v_target.updated_at is distinct from v_expected
    or v_target.lifecycle_status <> 'active'
    or v_target.valid_from > now() or v_target.valid_to <= now()
    or exists (select 1 from public.memory_edges e where e.owner_id = v_owner
      and e.target_node_id = v_id and e.relation_type = 'supersedes'
      and (e.valid_from is null or e.valid_from <= now())
      and (e.valid_to is null or e.valid_to > now())
      and coalesce(e.metadata->>'supersession_scope','unreviewed') <> 'partial') then
    raise exception using errcode = 'P4090', message = 'Replacement target changed; fetch and review again';
  end if;
  v_new := v_new || jsonb_build_object('lifecycle_status','active',
    'metadata',coalesce(v_new->'metadata','{}'::jsonb) || jsonb_build_object(
      '_matrix_supersession',jsonb_build_object('request_hash',v_hash,'target_id',v_id,'scope',v_scope)),
    'relations',coalesce(v_new->'relations','[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'target_node_id',v_id,'type','supersedes','confidence',100,'weight',1,
      'metadata',jsonb_build_object('supersession_scope',v_scope,'scope',v_reason,
        'request_hash',v_hash,'reviewed_at',clock_timestamp(),
        'review_prior',jsonb_build_object('lifecycle_status',v_target.lifecycle_status,
          'updated_at',v_target.updated_at,'valid_from',v_target.valid_from,
          'valid_to',v_target.valid_to,'metadata',v_target.metadata,
          'content_sha256',encode(sha256(convert_to(v_target.content,'UTF8')),'hex'))))));
  v_result := public.matrix_remember(v_new);
  if v_result->>'status' <> 'created' then
    raise exception using errcode = 'P4091', message = 'Replacement event_key conflict';
  end if;
  select id into v_edge from public.memory_edges where owner_id = v_owner
    and source_node_id = (v_result->>'memory_id')::uuid
    and target_node_id = v_id and relation_type = 'supersedes';
  if v_edge is null then raise exception 'Replacement edge missing'; end if;
  perform set_config('app.change_reason','Matrix supersession: ' || v_scope || ' / ' || v_key,true);
  update public.memory_nodes set
    lifecycle_status = case when v_scope = 'full' then 'superseded' else lifecycle_status end,
    metadata = metadata || jsonb_build_object('last_supersession',jsonb_build_object(
      'memory_id',v_result->>'memory_id','scope',v_scope,'event_key',v_key))
    where owner_id = v_owner and id = v_id;
  -- title/content/summary and validity dates of the old memory are never changed.
  return v_result || jsonb_build_object('same_operation',true,
    'replaced_memory_id',v_id,'scope',v_scope,'relation_id',v_edge);
end;
$function$;

revoke all on function public.memory_context(uuid[],integer) from public;

revoke all on function public.matrix_remember(jsonb) from public;

revoke all on function public.matrix_supersede(jsonb) from public;

grant execute on function public.memory_context(uuid[],integer), public.matrix_remember(jsonb), public.matrix_supersede(jsonb) to matrix_app_runtime;
