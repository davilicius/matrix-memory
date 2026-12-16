#!/usr/bin/env bash
# Future operation only. Never run without a separate destination authorization.
# Builds a NEW 16/matrix4 cluster; never addresses 16/main or existing n8n.
set -euo pipefail
test "${1:-}" = --apply || { echo 'usage: install.sh --apply (separate authorization required)' >&2; exit 2; }
test "$(id -u)" = 0
root="$(cd "$(dirname "$0")/../.." && pwd)"
test -f "$root/package-lock.json"
test -x /usr/lib/postgresql/16/bin/postgres
test -x /usr/bin/pg_createcluster
test -r /usr/share/postgresql/16/extension/vector.control
grep -q "default_version = '0.8.7'" /usr/share/postgresql/16/extension/vector.control
if pg_lsclusters -h | awk '$1=="16" && $2=="matrix4" {found=1} END {exit !found}'; then
  echo 'dedicated cluster collision; stop' >&2; exit 1
fi
for name in matrix_gateway matrix_backend matrix_proxy matrix_worker; do
  if id "$name" >/dev/null 2>&1; then echo "OS user collision: $name" >&2; exit 1; fi
done
getent group matrix_socket >/dev/null && { echo 'OS group collision: matrix_socket' >&2; exit 1; }
test ! -e /opt/matrix4
test ! -e /etc/matrix4
for name in backend gateway proxy worker; do
  test ! -e "/etc/systemd/system/matrix4-$name.service"
done
test ! -e /etc/systemd/system/matrix4-worker.timer
if ss -H -ltn | awk '$4 ~ /:5543$|:18080$/ {found=1} END {exit !found}'; then
  echo 'private port collision; stop' >&2; exit 1
fi
groupadd --system matrix_socket
for name in matrix_gateway matrix_backend matrix_proxy matrix_worker; do
  useradd --system --user-group --no-create-home --shell /usr/sbin/nologin "$name"
done
usermod -aG matrix_socket matrix_backend
usermod -aG matrix_socket matrix_proxy
install -d -m 0755 /opt/matrix4
install -d -m 0750 -o root -g root /etc/matrix4
install -d -m 0755 /opt/matrix4/current
# Only this checkout enters the new prefix. No shared service or route is changed.
tar -C "$root" --exclude=.git --exclude=node_modules -cf - . | tar -C /opt/matrix4/current -xf -
cd /opt/matrix4/current
npm ci --no-audit --no-fund
pg_createcluster 16 matrix4 --port 5543 --start-conf manual
conf=/etc/postgresql/16/matrix4
cat >"$conf/pg_hba.conf" <<'HBA'
local all postgres peer
local matrix matrix_app_login peer map=matrix4
local matrix matrix_auth_login peer map=matrix4
local matrix matrix_replay_login peer map=matrix4
local matrix matrix_worker_login peer map=matrix4
local all all reject
HBA
cat >"$conf/pg_ident.conf" <<'IDENT'
matrix4 matrix_backend matrix_app_login
matrix4 matrix_backend matrix_auth_login
matrix4 matrix_backend matrix_replay_login
matrix4 matrix_worker matrix_worker_login
IDENT
cat >>"$conf/postgresql.conf" <<'PGCONFIG'
listen_addresses = ''
port = 5543
unix_socket_directories = '/run/postgresql'
max_connections = 20
shared_buffers = '128MB'
PGCONFIG
pg_ctlcluster 16 matrix4 start
trap 'pg_ctlcluster 16 matrix4 stop || true' EXIT
pg() { runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -h /run/postgresql -p 5543 -d "${1:-postgres}"; }
pg postgres <profiles/self-hosted/migrations/0000_roles.sql
printf "create database matrix owner matrix_owner;\n" | pg postgres
printf "revoke all on database matrix from public;\n" | pg postgres
pg matrix <profiles/self-hosted/migrations/0001_extensions.sql
for file in 0001_identity 0002_repository_schema 0002_owner_rls 0003_role_grants \
  0004_embedding_queue 0005_synthetic_completion 0006_portable_rpcs \
  0007_portable_recall 0008_pinned_dev_embedding 0009_bridge_replay; do
  { printf 'set role matrix_owner;\n'; cat "profiles/self-hosted/migrations/$file.sql"; } | pg matrix
done
cat <<'SQL' | pg postgres
create role matrix_app_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_auth_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_replay_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_worker_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant matrix_app_runtime to matrix_app_login;
grant matrix_auth_reader to matrix_auth_login;
grant matrix_replay_writer to matrix_replay_login;
grant matrix_embedding_worker to matrix_worker_login;
grant connect on database matrix to matrix_app_login,matrix_auth_login,matrix_replay_login,matrix_worker_login;
SQL
for kind in app auth replay; do
  install -o matrix_backend -g matrix_backend -m 0600 /dev/null "/etc/matrix4/$kind.dsn"
done
printf 'postgres://matrix_app_login@/matrix?host=/run/postgresql&port=5543\n' >/etc/matrix4/app.dsn
printf 'postgres://matrix_auth_login@/matrix?host=/run/postgresql&port=5543\n' >/etc/matrix4/auth.dsn
printf 'postgres://matrix_replay_login@/matrix?host=/run/postgresql&port=5543\n' >/etc/matrix4/replay.dsn
for name in backend gateway proxy worker; do
  install -m 0640 -o root -g "matrix_$name" "deploy/matrix4/$name.env.example" "/etc/matrix4/$name.env"
  install -m 0644 "deploy/matrix4/matrix4-$name.service" "/etc/systemd/system/matrix4-$name.service"
done
install -m 0644 deploy/matrix4/matrix4-worker.timer /etc/systemd/system/matrix4-worker.timer
systemctl daemon-reload
pg_ctlcluster 16 matrix4 stop
trap - EXIT
echo 'MATRIX4_STAGED_DISABLED: dedicated cluster and units created; no n8n workflow imported, no route published, no service enabled'
