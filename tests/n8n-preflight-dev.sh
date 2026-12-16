#!/usr/bin/env bash
# Preflight only: no route, workflow activation, real credentials or installed instance.
set -euo pipefail
stage=guard
trap 'printf "N8N_PREFLIGHT_FAIL stage=%s\n" "$stage" >&2' ERR
test "${GITHUB_ACTIONS:-}" = true
test -n "${RUNNER_TEMP:-}"
image='docker.n8n.io/n8nio/n8n@sha256:9cb60554716a0ab11a966e79ed65171e1bbf00b6d262ba12aa119bba22eb6000'
name="matrix4-n8n-preflight-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
pg_name="matrix4-n8n-pg-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
cleanup() { docker rm -f "$name" "$pg_name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
stage=pull
docker pull --quiet "$image" >/dev/null
stage=image_digest
test "$(docker image inspect "$image" --format '{{.Id}}' | cut -c1-7)" = sha256:
stage=n8n_start
docker run --detach --rm --network none --name "$name" \
  --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /home/node/.n8n:rw,size=128m,uid=1000,gid=1000 \
  --mount "type=bind,source=$PWD/tests/fixtures/n8n-mcp-preflight.json,target=/tmp/matrix-preflight.json,readonly" \
  -e N8N_DIAGNOSTICS_ENABLED=false \
  -e N8N_VERSION_NOTIFICATIONS_ENABLED=false \
  -e N8N_TEMPLATES_ENABLED=false \
  "$image" >/dev/null
stage=n8n_version
test "$(docker exec "$name" n8n --version)" = 2.29.10
stage=n8n_health
health=0
for _ in $(seq 1 45); do
  if docker exec "$name" node -e "fetch('http://127.0.0.1:5678/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    health=1
    break
  fi
  sleep 2
done
test "$health" = 1
stage=n8n_network
test "$(docker inspect "$name" --format '{{.HostConfig.NetworkMode}}')" = none
stage=n8n_ports
test -z "$(docker port "$name")"
stage=workflow_import
if ! docker exec "$name" n8n import:workflow --input=/tmp/matrix-preflight.json >"$RUNNER_TEMP/n8n-import.log" 2>&1; then
  sed -n '/[Ee]rror\|[Ff]ail\|[Ii]mport\|[Ww]orkflow/p' "$RUNNER_TEMP/n8n-import.log" | tail -12
  exit 1
fi
stage=pg_start
docker run --detach --rm --network none --name "$pg_name" \
  --memory 512m --cpus 1 --pids-limit 128 \
  --tmpfs /var/lib/postgresql/data:rw,size=256m \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  pgvector/pgvector@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f \
  -c listen_addresses='' >/dev/null
for _ in $(seq 1 30); do
  if docker exec "$pg_name" pg_isready -q -U postgres; then break; fi
  sleep 1
done
docker exec "$pg_name" pg_isready -q -U postgres
stage=pg_schema
docker exec -i "$pg_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres <<'SQL'
create role matrix_dev_app login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_owner nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create database matrix_dev owner matrix_owner;
create database unrelated_dev;
revoke all on database matrix_dev from public;
revoke all on database unrelated_dev from public;
grant connect on database matrix_dev to matrix_dev_app;
SQL
stage=pg_login
test "$(docker exec "$pg_name" psql -X -A -t -v ON_ERROR_STOP=1 -U matrix_dev_app -d matrix_dev -c 'select current_user')" = matrix_dev_app
stage=pg_denial
if docker exec "$pg_name" psql -X -q -v ON_ERROR_STOP=1 -U matrix_dev_app -d unrelated_dev -c 'select 1' >/dev/null 2>&1; then
  echo 'unexpected unrelated_dev CONNECT' >&2
  exit 1
fi
stage=pg_owner
test "$(docker exec "$pg_name" psql -X -A -t -v ON_ERROR_STOP=1 -U postgres -d postgres -c "select rolcanlogin from pg_roles where rolname='matrix_owner'")" = f
printf '%s\n' 'N8N_PREFLIGHT_DEV version=2.29.10 digest_pinned=true health=true network=none ports=none config=ephemeral oauth_flow=not_proven matrix_login=true unrelated_connect=denied owner_nologin=true'
