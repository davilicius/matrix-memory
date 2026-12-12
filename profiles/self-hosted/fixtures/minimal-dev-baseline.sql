-- Synthetic compatibility fixture only. This is not the canonical Matrix baseline.
-- Apply only to an empty, disposable database with matrix_dev_runtime present.
create table public.profiles (id uuid primary key, marker text);

do $$
declare name text;
begin
  foreach name in array array[
    'life_periods','entities','sources','memory_nodes','memory_edges',
    'memory_entities','memory_versions','retrieval_history',
    'legacy_directives','matrix_recall_requests'
  ] loop
    execute format('create table public.%I (owner_id uuid not null, marker text)', name);
  end loop;
  foreach name in array array[
    'profiles','life_periods','entities','sources','memory_nodes','memory_edges',
    'memory_entities','memory_versions','retrieval_history',
    'legacy_directives','matrix_recall_requests'
  ] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('create policy fixture_allow_runtime on public.%I for all to matrix_dev_runtime using (true) with check (true)', name);
    execute format('grant select,insert,update,delete on public.%I to matrix_dev_runtime', name);
  end loop;
end $$;
