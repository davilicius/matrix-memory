#!/usr/bin/env bash
# Focused disposable model/SQL exercise; separate from the established baseline.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
cd "$(dirname "$0")/.."
container="matrix4-gte-${GITHUB_RUN_ID:-dev}-${GITHUB_RUN_ATTEMPT:-1}"
socket_dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/matrix4-gte-socket.XXXXXX")"
model_dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/matrix4-gte-model.XXXXXX")"
chmod 0777 "$socket_dir"
cleanup() { docker stop "$container" >/dev/null 2>&1 || true; rm -rf -- "$socket_dir" "$model_dir"; }
trap cleanup EXIT
export MATRIX4_SOCKET_DIR="$socket_dir" MATRIX4_MODEL_DIR="$model_dir"
export MATRIX4_CONTAINER="$container"
python3 -B tests/fetch-gte-small-dev.py
docker run --detach --rm --network none --name "$container" \
  --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /var/lib/postgresql/data:rw,size=512m \
  --mount "type=bind,source=$socket_dir,target=/run/matrix4" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  pgvector/pgvector@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f \
  -c listen_addresses='' -c unix_socket_directories=/var/run/postgresql,/run/matrix4 >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$container" pg_isready -q -U postgres; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -q -U postgres
sql() {
  docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 \
    -U postgres -d "${1:-matrix_dev}"
}
as_owner() { { printf 'set role matrix_owner;\n'; cat "$1"; } | sql; }
cat profiles/self-hosted/migrations/0000_roles.sql | sql postgres
printf 'create database matrix_dev owner matrix_owner;\n' | sql postgres
printf 'revoke all on database matrix_dev from public;\n' | sql
cat profiles/self-hosted/migrations/0001_extensions.sql | sql
for file in \
  0001_identity.sql 0002_repository_schema.sql 0002_owner_rls.sql \
  0003_role_grants.sql 0004_embedding_queue.sql 0005_synthetic_completion.sql \
  0006_portable_rpcs.sql 0007_portable_recall.sql; do
  as_owner "profiles/self-hosted/migrations/$file"
done
as_owner profiles/self-hosted/migrations/0008_pinned_dev_embedding.sql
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
insert into matrix_auth.sessions(principal_id,session_id,active)
 select id,'gte-'||subject,true from matrix_auth.principals;
insert into matrix_auth.grants(owner_id,client_id,role,active)
 select owner_id,'gte-dev','manager',true from matrix_auth.principals;
SQL
test "$(printf "select extversion from pg_extension where extname='vector';" | sql)" = '0.8.7'
test "$(printf "select rolcanlogin from pg_roles where rolname='matrix_owner';" | sql)" = f
node --test tests/gte-small-worker-mcp.test.mjs
node --test tests/dev-es-executable.test.mjs
echo 'pinned ONNX worker/MCP/queue and executable Spanish DEV integration PASS; disposable container removed'
