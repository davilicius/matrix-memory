-- Apply only after a reviewed canonical Matrix schema baseline in a dedicated DB.
-- This intentionally fails if any expected owner-scoped table is absent.
do $$
declare v_table text;
declare owner_column text;
begin
  foreach v_table in array array[
    'profiles','life_periods','entities','sources','memory_nodes',
    'memory_edges','memory_entities','memory_versions','retrieval_history',
    'legacy_directives','matrix_recall_requests'
  ] loop
    owner_column := case when v_table='profiles' then 'id' else 'owner_id' end;
    if to_regclass('public.' || v_table) is null then
      raise exception 'Missing canonical Matrix table: %',v_table;
    end if;
    if not exists (
      select 1 from information_schema.columns
      where table_schema='public' and table_name=v_table and column_name=owner_column
    ) then
      raise exception 'Missing Matrix owner column: %.%',v_table,owner_column;
    end if;
    execute format('alter table public.%I enable row level security',v_table);
    execute format('alter table public.%I force row level security',v_table);
    -- Restrictive policy intersects any pre-existing Supabase policies. It
    -- cannot broaden them; absent request context denies every row.
    execute format('create policy matrix_self_hosted_owner on public.%I as restrictive for all to public using (%I = nullif(current_setting(''matrix.owner'',true),'''')::uuid) with check (%I = nullif(current_setting(''matrix.owner'',true),'''')::uuid)',v_table,owner_column,owner_column);
  end loop;
end $$;
