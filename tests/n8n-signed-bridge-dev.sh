#!/usr/bin/env bash
# One focused DEV integration: official unpublished n8n, signed bridge, real PG.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
cd "$(dirname "$0")/.."
stage=guard
trap 'printf "N8N_SIGNED_BRIDGE_FAIL stage=%s\n" "$stage" >&2' ERR
n8n_image='docker.n8n.io/n8nio/n8n@sha256:9cb60554716a0ab11a966e79ed65171e1bbf00b6d262ba12aa119bba22eb6000'
pg_image='pgvector/pgvector@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f'
suffix="${GITHUB_RUN_ID:-dev}-${GITHUB_RUN_ATTEMPT:-1}"
n8n="matrix4-n8n-bridge-$suffix"
pg="matrix4-gte-$suffix"
socket_dir="$(mktemp -d "${RUNNER_TEMP}/matrix4-gte-socket.XXXXXX")"
chmod 0777 "$socket_dir"
cleanup() {
  docker rm -f "$n8n" "$pg" >/dev/null 2>&1 || true
  if docker container inspect "$n8n" >/dev/null 2>&1 ||
     docker container inspect "$pg" >/dev/null 2>&1; then
    printf '%s\n' 'N8N_SIGNED_BRIDGE_CLEANUP_FAIL container remains' >&2
    exit 1
  fi
  rm -rf -- "$socket_dir"
  test ! -e "$socket_dir"
  printf '%s\n' 'N8N_SIGNED_BRIDGE_CLEANUP containers_absent=true socket_dir_absent=true'
}
trap cleanup EXIT
export MATRIX4_SOCKET_DIR="$socket_dir" MATRIX4_N8N_CONTAINER="$n8n" MATRIX4_CONTAINER="$pg"
stage=pull
docker pull --quiet "$n8n_image" >/dev/null
docker pull --quiet "$pg_image" >/dev/null
stage=postgres_start
docker run --detach --rm --network none --name "$pg" --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /var/lib/postgresql/data:rw,size=512m \
  --mount "type=bind,source=$socket_dir,target=/run/matrix4" \
  -e POSTGRES_HOST_AUTH_METHOD=trust "$pg_image" \
  -c listen_addresses='' -c unix_socket_directories=/var/run/postgresql,/run/matrix4 >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$pg" pg_isready -q -U postgres; then break; fi
  sleep 1
done
docker exec "$pg" pg_isready -q -U postgres
sql() { docker exec -i "$pg" psql -X -q -A -t -v ON_ERROR_STOP=1 -U postgres -d "${1:-matrix_dev}"; }
as_owner() { { printf 'set role matrix_owner;\n'; cat "$1"; } | sql; }
stage=postgres_schema
cat profiles/self-hosted/migrations/0000_roles.sql | sql postgres
printf 'create database matrix_dev owner matrix_owner;\n' | sql postgres
printf 'revoke all on database matrix_dev from public;\n' | sql
cat profiles/self-hosted/migrations/0001_extensions.sql | sql
for file in 0001_identity.sql 0002_repository_schema.sql 0002_owner_rls.sql \
  0003_role_grants.sql 0004_embedding_queue.sql 0005_synthetic_completion.sql \
  0006_portable_rpcs.sql 0007_portable_recall.sql 0008_pinned_dev_embedding.sql 0009_bridge_replay.sql; do
  as_owner "profiles/self-hosted/migrations/$file"
done
cat <<'SQL' | sql
create role matrix_dev_app login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_dev_auth login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_dev_replay login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant matrix_app_runtime to matrix_dev_app;
grant matrix_auth_reader to matrix_dev_auth;
grant matrix_replay_writer to matrix_dev_replay;
grant connect on database matrix_dev to matrix_dev_app,matrix_dev_auth,matrix_dev_replay;
insert into matrix_auth.principals(issuer,subject,owner_id,active) values
 ('https://synthetic.invalid','a','11111111-1111-4111-8111-111111111111',true),
 ('https://synthetic.invalid','b','22222222-2222-4222-8222-222222222222',true);
insert into matrix_auth.sessions(principal_id,session_id,active)
 select id,'gte-'||subject,true from matrix_auth.principals;
insert into matrix_auth.grants(owner_id,client_id,role,active)
 select owner_id,'gte-dev','manager',true from matrix_auth.principals;
SQL
stage=n8n_start
docker run --detach --rm --network none --name "$n8n" \
  --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /home/node/.n8n:rw,size=128m,uid=1000,gid=1000 \
  --mount "type=bind,source=$socket_dir,target=/run/matrix4" \
  --mount "type=bind,source=$PWD/tests/fixtures/n8n-matrix-bridge.json,target=/tmp/matrix-workflow.json,readonly" \
  --mount "type=bind,source=$PWD/tests/fixtures/n8n-matrix-proxy.mjs,target=/tmp/matrix-proxy.mjs,readonly" \
  --mount "type=bind,source=$PWD/tests/fixtures/n8n-matrix-client.mjs,target=/tmp/matrix-client.mjs,readonly" \
  --mount "type=bind,source=$PWD/tests/fixtures/n8n-matrix-activate.mjs,target=/tmp/matrix-activate.mjs,readonly" \
  -e N8N_DIAGNOSTICS_ENABLED=false -e N8N_VERSION_NOTIFICATIONS_ENABLED=false \
  -e N8N_TEMPLATES_ENABLED=false -e N8N_METRICS=false \
  -e EXECUTIONS_DATA_SAVE_ON_SUCCESS=none -e EXECUTIONS_DATA_SAVE_ON_ERROR=none \
  -e EXECUTIONS_DATA_SAVE_ON_PROGRESS=false "$n8n_image" >/dev/null
test "$(docker exec "$n8n" n8n --version)" = 2.29.10
stage=n8n_ready
# /healthz is liveness; owner setup needs completed initialization and REST routes.
n8n_ready() {
  timeout 8s docker exec "$n8n" node -e "Promise.all(['/healthz/readiness','/rest/settings'].map(path=>fetch('http://127.0.0.1:5678'+path,{signal:AbortSignal.timeout(5000)}))).then(([ready,settings])=>process.exit(ready.status===200&&settings.status===200?0:1)).catch(()=>process.exit(1))"
}
for _ in $(seq 1 45); do
  if n8n_ready; then break; fi
  sleep 2
done
n8n_ready
stage=n8n_import_publish
docker exec "$n8n" n8n import:workflow --input=/tmp/matrix-workflow.json >"$RUNNER_TEMP/n8n-bridge-import.log" 2>&1
docker exec "$n8n" node /tmp/matrix-activate.mjs
stage=private_boundary
test "$(docker inspect "$n8n" --format '{{.HostConfig.NetworkMode}}')" = none
test "$(docker inspect "$pg" --format '{{.HostConfig.NetworkMode}}')" = none
test -z "$(docker port "$n8n")"
test -z "$(docker port "$pg")"
stage=gateway_mcp_trial
node --test tests/n8n-gateway-mcp-dev.test.mjs
printf '%s\n' 'N8N_SIGNED_BRIDGE_DEV trial_completed=true cleanup_pending=trap'
