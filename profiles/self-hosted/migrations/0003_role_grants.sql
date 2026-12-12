-- Apply as matrix_owner after repository schema and 0002_owner_rls, in an
-- empty dedicated database. Login principals are not provisioned here.
revoke all on schema public from public;
revoke all on all tables in schema public from public;
revoke all on all sequences in schema public from public;
revoke all on schema matrix_auth from public;
revoke all on all tables in schema matrix_auth from public;

grant usage on schema public to matrix_app_runtime, matrix_embedding_worker;
grant usage on schema extensions to matrix_embedding_worker;
grant usage on schema matrix_auth to matrix_auth_reader;
grant select on all tables in schema matrix_auth to matrix_auth_reader;

do $$
declare name text;
begin
  foreach name in array array[
    'profiles','life_periods','entities','sources','memory_nodes',
    'memory_edges','memory_entities','memory_versions','retrieval_history',
    'legacy_directives','matrix_recall_requests'
  ] loop
    execute format('grant select,insert,update,delete on public.%I to matrix_app_runtime', name);
    execute format('create policy matrix_runtime_permit on public.%I for all to matrix_app_runtime using (true) with check (true)', name);
  end loop;
end $$;
grant usage,select on all sequences in schema public to matrix_app_runtime;

grant select on public.memory_nodes, public.matrix_recall_requests to matrix_embedding_worker;
grant update (embedding,embedding_status,embedding_updated_at,embedding_error)
  on public.memory_nodes to matrix_embedding_worker;
grant update (embedding,status,error,updated_at,expires_at)
  on public.matrix_recall_requests to matrix_embedding_worker;
create policy matrix_worker_memory_permit on public.memory_nodes
  for all to matrix_embedding_worker using (true) with check (true);
create policy matrix_worker_query_permit on public.matrix_recall_requests
  for all to matrix_embedding_worker using (true) with check (true);
-- The non-login owner may run narrow SECURITY DEFINER completion functions
-- under FORCE RLS only after setting a transaction-local owner context.
create policy matrix_owner_memory_permit on public.memory_nodes
  for all to matrix_owner using (true) with check (true);
create policy matrix_owner_query_permit on public.matrix_recall_requests
  for all to matrix_owner using (true) with check (true);
