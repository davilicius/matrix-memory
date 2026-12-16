#!/usr/bin/env bash
# Disposable GitHub Actions only: exact pgvector schema, no SQL substitution.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
command -v docker >/dev/null
cd "$(dirname "$0")/.."

# Both PostgreSQL 16 images are pinned Docker Hub manifest digests. The 0.8.2
# variant is an independent manual comparison, never the default PR gate.
case "${MATRIX4_VECTOR_VARIANT:-087}" in
  087) image='pgvector/pgvector@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f'; vector_version='0.8.7' ;;
  082) image='pgvector/pgvector@sha256:00ba258a66dac104fd5171074a0084462a64a1369d8513f3d0a634e2f24d15bc'; vector_version='0.8.2' ;;
  *) echo 'Unsupported fixed pgvector variant' >&2; exit 2 ;;
esac
container="matrix4-vector-${GITHUB_RUN_ID:-dev}-${GITHUB_RUN_ATTEMPT:-1}"
socket_dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/matrix4-socket.XXXXXX")"
chmod 0777 "$socket_dir"
cleanup() { docker stop "$container" >/dev/null 2>&1 || true; rm -rf -- "$socket_dir"; }
trap cleanup EXIT

# No published port, external network or persistent volume. The empty bind
# directory exposes only this container's Unix socket to the Node CI test.
docker run --detach --rm --network none \
  --name "$container" --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /var/lib/postgresql/data:rw,size=512m \
  --mount "type=bind,source=$socket_dir,target=/run/matrix4" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  "$image" -c listen_addresses='' -c unix_socket_directories=/var/run/postgresql,/run/matrix4 >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$container" pg_isready -q -U postgres; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -q -U postgres

sql() {
  local database="${1:-matrix_dev}" user="${2:-postgres}"
  docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 \
    -U "$user" -d "$database"
}
as_owner() {
  { printf 'set role matrix_owner;\n'; cat "$1"; } | sql
}

test "$(printf 'show server_version_num;' | sql postgres)" -ge 160000
test "$(printf 'show server_version_num;' | sql postgres)" -lt 170000
cat profiles/self-hosted/migrations/0000_roles.sql | sql postgres
printf 'create database matrix_dev owner matrix_owner;\n' | sql postgres
printf 'revoke all on database matrix_dev from public;\n' | sql
cat profiles/self-hosted/migrations/0001_extensions.sql | sql
test "$(printf "select extversion from pg_extension where extname='vector';" | sql)" = "$vector_version"
python3 -B scripts/build-self-hosted-baseline.py --check
python3 -B scripts/build-portable-rpcs.py --check
python3 -B scripts/build-portable-recall.py --check
as_owner profiles/self-hosted/migrations/0001_identity.sql
as_owner profiles/self-hosted/migrations/0002_repository_schema.sql
as_owner profiles/self-hosted/migrations/0002_owner_rls.sql
as_owner profiles/self-hosted/migrations/0003_role_grants.sql
as_owner profiles/self-hosted/migrations/0004_embedding_queue.sql
as_owner profiles/self-hosted/migrations/0005_synthetic_completion.sql
as_owner profiles/self-hosted/migrations/0006_portable_rpcs.sql
as_owner profiles/self-hosted/migrations/0007_portable_recall.sql

# Inspect only definitions created from public repository SQL inside this
# discarded database. Emit booleans, never function text or catalog hashes.
rpc_contract_count="$(cat <<'SQL' | sql
select count(*) from pg_proc where oid in (
 'public.memory_context(uuid[],integer)'::regprocedure,
 'public.matrix_remember(jsonb)'::regprocedure,
 'public.matrix_supersede(jsonb)'::regprocedure
) and not prosecdef and position('matrix.owner' in pg_get_functiondef(oid))>0
  and position('auth.uid()' in pg_get_functiondef(oid))=0;
SQL
)"
echo "DEV RPC owner/invoker catalog count: $rpc_contract_count"
test "$rpc_contract_count" = 3
archive_contract_count="$(cat <<'SQL' | sql
select count(*) from pg_proc where oid='public.archive_memory_version()'::regprocedure
 and not prosecdef and proconfig[1] like 'search_path=%';
SQL
)"
echo "DEV archive invoker/path catalog count: $archive_contract_count"
test "$archive_contract_count" = 1
trigger_contract_count="$(cat <<'SQL' | sql
select count(*) from pg_trigger where not tgisinternal and tgname in
 ('memory_nodes_set_updated_at','memory_nodes_archive_version','zz_memory_supersession_stamp');
SQL
)"
echo "DEV source trigger catalog count: $trigger_contract_count"
test "$trigger_contract_count" = 3

test "$(printf "select count(*) from pg_class where relforcerowsecurity and relname in ('profiles','life_periods','entities','sources','memory_nodes','memory_edges','memory_entities','memory_versions','retrieval_history','legacy_directives','matrix_recall_requests');" | sql)" = 11
test "$(printf "select am.amname from pg_class i join pg_am am on am.oid=i.relam where i.relname='memory_nodes_embedding_hnsw_idx';" | sql)" = hnsw
test "$(printf "select extensions.vector_dims(('['||string_agg('0',',')||']')::extensions.vector(384)) from generate_series(1,384);" | sql)" = 384

# Login identities exist only inside this discarded container. matrix_owner
# remains NOLOGIN. The app cannot connect with the owner role or bypass RLS.
cat <<'SQL' | sql
create role matrix_dev_app login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_dev_auth login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_dev_worker login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant matrix_app_runtime to matrix_dev_app;
grant matrix_auth_reader to matrix_dev_auth;
grant matrix_embedding_worker to matrix_dev_worker;
grant connect on database matrix_dev to matrix_dev_app,matrix_dev_auth,matrix_dev_worker;
insert into matrix_auth.principals(issuer,subject,owner_id,active) values
 ('https://synthetic.invalid','a','11111111-1111-4111-8111-111111111111',true),
 ('https://synthetic.invalid','b','22222222-2222-4222-8222-222222222222',true);
SQL
test "$(printf 'select rolcanlogin from pg_roles where rolname=\x27matrix_owner\x27;' | sql)" = f
test "$(printf 'set role matrix_app_runtime; select session_user,current_user;' | sql matrix_dev matrix_dev_app)" = 'matrix_dev_app|matrix_app_runtime'
for owner in 11111111-1111-4111-8111-111111111111 22222222-2222-4222-8222-222222222222; do
  printf "set role matrix_app_runtime; begin; set local matrix.owner='%s'; insert into public.memory_nodes(owner_id,memory_type,title,content,event_key) values ('%s','fact','synthetic','synthetic','shared-key'); commit;\n" "$owner" "$owner" | sql matrix_dev matrix_dev_app
done
test "$(printf 'set role matrix_app_runtime; select count(*) from public.memory_nodes;' | sql matrix_dev matrix_dev_app)" = 0
for owner in 11111111-1111-4111-8111-111111111111 22222222-2222-4222-8222-222222222222; do
  test "$(printf "set role matrix_app_runtime; begin; set local matrix.owner='%s'; select count(*) from public.memory_nodes; commit;" "$owner" | sql matrix_dev matrix_dev_app)" = 1
done
test "$(printf 'set role matrix_auth_reader; select count(*) from matrix_auth.principals;' | sql matrix_dev matrix_dev_auth)" = 2
printf "set role matrix_app_runtime; begin; set local matrix.owner='11111111-1111-4111-8111-111111111111'; insert into public.matrix_recall_requests(owner_id,query_text,query_hash) values ('11111111-1111-4111-8111-111111111111','synthetic question','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'); commit;" | sql matrix_dev matrix_dev_app

# One failed attempt is retried; the test advances only this disposable queue's
# clock instead of waiting through backoff. The worker uses the actual lab role.
claimed="$(printf 'set role matrix_embedding_worker; select id,lease_token from matrix_jobs.claim_one(5);' | sql matrix_dev matrix_dev_worker)"
IFS='|' read -r retry_id retry_token <<< "$claimed"
test "$(printf "set role matrix_embedding_worker; select matrix_jobs.finish(%s,'%s',false);" "$retry_id" "$retry_token" | sql matrix_dev matrix_dev_worker)" = t
printf "update matrix_jobs.embedding_jobs set available_at=now()-interval '1 second' where id=%s;" "$retry_id" | sql
python3 -B services/embeddings/worker.py --synthetic-dev --ci-container "$container" --max-jobs 4
test "$(printf "select count(*) from public.memory_nodes where embedding_status='ready' and extensions.vector_dims(embedding)=384;" | sql)" = 2
test "$(printf "select count(*) from public.matrix_recall_requests where status='ready' and extensions.vector_dims(embedding)=384;" | sql)" = 1
test "$(printf "select attempts from matrix_jobs.embedding_jobs where id=%s;" "$retry_id" | sql)" = 2

# Simulate a stopped worker holding one lease; the next run reclaims it.
printf "set role matrix_app_runtime; begin; set local matrix.owner='11111111-1111-4111-8111-111111111111'; insert into public.memory_nodes(owner_id,memory_type,title,content,event_key) values ('11111111-1111-4111-8111-111111111111','fact','restart','synthetic','restart-key'); commit;" | sql matrix_dev matrix_dev_app
stale_lease="$(printf 'set role matrix_embedding_worker; select id from matrix_jobs.claim_one(5);' | sql matrix_dev matrix_dev_worker)"
sleep 6
python3 -B services/embeddings/worker.py --synthetic-dev --ci-container "$container" --max-jobs 2
test "$(printf "select state,attempts from matrix_jobs.embedding_jobs where id=%s;" "$stale_lease" | sql)" = 'done|2'
test "$(printf "select count(*) from public.memory_nodes where embedding_status='ready' and extensions.vector_dims(embedding)=384;" | sql)" = 3
MATRIX4_SOCKET_DIR="$socket_dir" node --test tests/repository-mcp.test.mjs
MATRIX4_SOCKET_DIR="$socket_dir" node --test tests/combined-dev-startup.test.mjs

# New bounded-load/restart exercise: leave work pending after the first real
# worker process exits, then start a second process against the same queue.
# No row or result can be completed twice. These are synthetic CI rows only.
# The preceding MCP fixture may enqueue other synthetic work; defer only those
# prior jobs in this discarded database so the measured batch is 24 exact jobs.
printf "update matrix_jobs.embedding_jobs set available_at=now()+interval '1 day' where state='queued';" | sql
printf "set role matrix_app_runtime; begin; set local matrix.owner='11111111-1111-4111-8111-111111111111'; insert into public.memory_nodes(owner_id,memory_type,title,content,event_key) select '11111111-1111-4111-8111-111111111111','fact','load-'||n,'synthetic','load-'||n from generate_series(1,24) n; commit;" | sql matrix_dev matrix_dev_app
load_started=$SECONDS
python3 -B services/embeddings/worker.py --synthetic-dev --ci-container "$container" --max-jobs 7
test "$(printf "select count(*) from matrix_jobs.embedding_jobs where state='queued' and resource_id in (select id from public.memory_nodes where event_key like 'load-%%');" | sql)" = 17
python3 -B services/embeddings/worker.py --synthetic-dev --ci-container "$container" --max-jobs 25
load_elapsed=$((SECONDS-load_started))
test "$load_elapsed" -le 180
test "$(printf "select count(*) from public.memory_nodes where event_key like 'load-%%' and embedding_status='ready' and extensions.vector_dims(embedding)=384;" | sql)" = 24
test "$(printf "select count(*) from matrix_jobs.embedding_jobs where state='done' and attempts=1 and resource_id in (select id from public.memory_nodes where event_key like 'load-%%');" | sql)" = 24
test "$(printf "select count(*) from (select resource_id from matrix_jobs.embedding_jobs where resource_id in (select id from public.memory_nodes where event_key like 'load-%%') group by resource_id having count(*)<>1) duplicates;" | sql)" = 0
echo "synthetic worker process restart with 17 pending, 24/24 done once in ${load_elapsed}s (limit 180s) PASS"
echo "exact-vector baseline and synthetic worker: PostgreSQL 16, pgvector $vector_version, vector(384), HNSW, lab roles, retry and lease recovery PASS; container discarded"
