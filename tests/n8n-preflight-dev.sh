#!/usr/bin/env bash
# Preflight only: no route, workflow activation, real credentials or installed instance.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test -n "${RUNNER_TEMP:-}"
image='docker.n8n.io/n8nio/n8n@sha256:9cb60554716a0ab11a966e79ed65171e1bbf00b6d262ba12aa119bba22eb6000'
name="matrix4-n8n-preflight-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker pull --quiet "$image" >/dev/null
test "$(docker image inspect "$image" --format '{{.Id}}' | cut -c1-7)" = sha256:
docker run --detach --rm --network none --name "$name" \
  --memory 1g --cpus 2 --pids-limit 256 \
  --tmpfs /home/node/.n8n:rw,size=128m,uid=1000,gid=1000 \
  -e N8N_DIAGNOSTICS_ENABLED=false \
  -e N8N_VERSION_NOTIFICATIONS_ENABLED=false \
  -e N8N_TEMPLATES_ENABLED=false \
  "$image" >/dev/null
test "$(docker exec "$name" n8n --version)" = 2.29.10
health=0
for _ in $(seq 1 45); do
  if docker exec "$name" node -e "fetch('http://127.0.0.1:5678/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    health=1
    break
  fi
  sleep 2
done
test "$health" = 1
test "$(docker inspect "$name" --format '{{.HostConfig.NetworkMode}}')" = none
test "$(docker inspect "$name" --format '{{json .HostConfig.PortBindings}}')" = null
printf '%s\n' 'N8N_PREFLIGHT_DEV version=2.29.10 digest_pinned=true health=true network=none ports=none config=ephemeral oauth_flow=not_proven'
