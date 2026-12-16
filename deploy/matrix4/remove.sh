#!/usr/bin/env bash
# Future withdrawal of exposure only. Does not erase DB, keys or other services.
set -euo pipefail
test "${1:-}" = --deactivate || { echo 'usage: remove.sh --deactivate (separate authorization required)' >&2; exit 2; }
test "$(id -u)" = 0
for unit in matrix4-worker.timer matrix4-worker.service matrix4-gateway.service \
  matrix4-proxy.service matrix4-backend.service; do
  systemctl disable --now "$unit" 2>/dev/null || true
done
pg_ctlcluster 16 matrix4 stop
if ss -H -ltn | awk '$4 ~ /:5543$|:18080$/ {found=1} END {exit !found}'; then
  echo 'Matrix listener remains; investigate before declaring withdrawal' >&2; exit 1
fi
for path in /run/matrix4/matrix.sock /run/matrix4-gateway/gateway.sock /run/postgresql/.s.PGSQL.5543; do
  test ! -S "$path" || { echo "Matrix socket remains: $path" >&2; exit 1; }
done
systemctl is-active --quiet n8n.service
systemctl is-active --quiet postgresql@16-main.service
echo 'MATRIX4_DEACTIVATED: Matrix units stopped; incumbent n8n/PG active; data and key material retained pending separate decision'
