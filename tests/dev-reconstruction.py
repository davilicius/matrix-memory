#!/usr/bin/env python3
"""Rebuild the available self-hosted slice in a private disposable PostgreSQL 16.

Requires root and the local PostgreSQL 16 binaries. Never contacts the live cluster.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
BIN = Path('/usr/lib/postgresql/16/bin')
PORT = '65439'
OWNER_A = '11111111-1111-4111-8111-111111111111'
OWNER_B = '22222222-2222-4222-8222-222222222222'


def call(args, *, input_text=None, expected=0):
    result = subprocess.run(args, input=input_text, text=True, capture_output=True, check=False)
    if (result.returncode == 0) != (expected == 0):
        raise RuntimeError(f'{args[0]} exited {result.returncode}: {result.stderr[-500:]}')
    return result.stdout.strip(), result.stderr.strip()


def as_postgres(*args):
    return ['runuser', '-u', 'postgres', '--', *map(str, args)]


def main():
    if os.geteuid() != 0 or not all((BIN / name).is_file() for name in ('initdb', 'pg_ctl', 'psql')):
        raise SystemExit('Requires root and local PostgreSQL 16 binaries')
    pg_uid = pwd.getpwnam('postgres').pw_uid
    pg_gid = pwd.getpwnam('postgres').pw_gid
    scratch = Path(tempfile.mkdtemp(prefix='matrix4-dev-'))
    os.chown(scratch, pg_uid, pg_gid)
    socket = scratch / 'socket'
    socket.mkdir(mode=0o700)
    os.chown(socket, pg_uid, pg_gid)
    data = scratch / 'data'
    log = scratch / 'postgres.log'
    started = False
    report = None

    def psql(sql, *, database='matrix_dev', user='postgres', expected=0):
        cmd = as_postgres(BIN / 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                          '-h', socket, '-p', PORT, '-U', user, '-d', database)
        return call(cmd, input_text=sql, expected=expected)

    try:
        call(as_postgres(BIN / 'initdb', '-D', data, '--no-instructions',
                         '--auth-local=trust', '--auth-host=reject'))
        options = f"-c listen_addresses='' -c unix_socket_directories={socket} -c port={PORT} -c fsync=off"
        call(as_postgres(BIN / 'pg_ctl', '-D', data, '-l', log, '-o', options, '-w', 'start'))
        started = True
        identity = psql("select current_setting('data_directory') || '|' || current_setting('listen_addresses') || '|' || (inet_server_addr() is null)", database='postgres')[0]
        if identity != f'{data}||true':
            raise RuntimeError('Disposable PostgreSQL identity or network isolation mismatch')
        psql('create role matrix_dev_owner nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls; '
             'create role matrix_dev_runtime login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;', database='postgres')
        psql('create database matrix_dev owner matrix_dev_owner;', database='postgres')
        psql('revoke all on database matrix_dev from public; grant connect on database matrix_dev to matrix_dev_runtime;', database='postgres')

        identity_sql = (ROOT / 'profiles/self-hosted/migrations/0001_identity.sql').read_text()
        baseline_sql = (ROOT / 'profiles/self-hosted/fixtures/minimal-dev-baseline.sql').read_text()
        owner_rls_sql = (ROOT / 'profiles/self-hosted/migrations/0002_owner_rls.sql').read_text()
        psql('set role matrix_dev_owner;\n' + identity_sql)
        _, baseline_denied = psql('set role matrix_dev_owner;\n' + owner_rls_sql, expected=1)
        if 'Missing canonical Matrix table' not in baseline_denied:
            raise RuntimeError('Owner RLS migration did not reject the absent baseline')
        psql('set role matrix_dev_owner;\n' + baseline_sql)
        psql('set role matrix_dev_owner;\n' + owner_rls_sql)

        metadata = psql("select (select count(*) from pg_tables where schemaname='matrix_auth') || '|' || "
                        "(select count(*) from pg_policies where policyname='matrix_self_hosted_owner') || '|' || "
                        "(select count(*) from pg_class where relname in ('profiles','life_periods','entities','sources','memory_nodes','memory_edges','memory_entities','memory_versions','retrieval_history','legacy_directives','matrix_recall_requests') and relforcerowsecurity) || '|' || "
                        "has_schema_privilege('matrix_dev_runtime','matrix_auth','USAGE')")[0]
        if metadata != '3|11|11|false':
            raise RuntimeError(f'Migration or authorization invariant failed: {metadata}')
        psql(f"insert into public.memory_nodes(owner_id,marker) values ('{OWNER_A}','alpha'),('{OWNER_B}','beta');")
        if psql('select count(*) from public.memory_nodes;', user='matrix_dev_runtime')[0] != '0':
            raise RuntimeError('Missing owner context exposed a row')
        for owner, expected in ((OWNER_A, 'alpha'), (OWNER_B, 'beta')):
            sql = (f"begin; set local matrix.owner='{owner}'; "
                   "select marker from public.memory_nodes; commit; "
                   "select count(*) from public.memory_nodes;")
            if psql(sql, user='matrix_dev_runtime')[0].splitlines() != [expected, '0']:
                raise RuntimeError('Owner isolation or transaction context reset failed')
        _, denied = psql(f"begin; set local matrix.owner='{OWNER_A}'; "
                         f"insert into public.memory_nodes(owner_id,marker) values ('{OWNER_B}','cross');",
                         user='matrix_dev_runtime', expected=1)
        if 'row-level security policy' not in denied:
            raise RuntimeError('Cross-owner insert did not fail through RLS')

        def concurrent(index):
            owner, expected = (OWNER_A, 'alpha') if index % 2 == 0 else (OWNER_B, 'beta')
            sql = (f"begin; set local matrix.owner='{owner}'; "
                   "select marker from public.memory_nodes cross join (select pg_sleep(0.5)) as pause; commit;")
            if psql(sql, user='matrix_dev_runtime')[0] != expected:
                raise RuntimeError('Concurrent owner isolation failed')

        with ThreadPoolExecutor(max_workers=12) as executor:
            futures = [executor.submit(concurrent, index) for index in range(12)]
            simultaneous = 0
            for _ in range(20):
                active = int(psql("select count(*) from pg_stat_activity "
                                  "where datname='matrix_dev' and usename='matrix_dev_runtime' "
                                  "and state='active' and query like '%pg_sleep(0.5)%'")[0])
                simultaneous = max(simultaneous, active)
                if simultaneous == 12:
                    break
                time.sleep(0.05)
            for future in futures:
                future.result()
        if simultaneous < 2:
            raise RuntimeError('No overlapping PostgreSQL sessions observed')
        report = {'postgres': '16', 'transport': 'private Unix socket; TCP disabled',
                  'migrations': ['0001_identity', '0002_owner_rls'],
                  'missing_baseline': 'rejected', 'auth_tables': 3, 'owner_policies': 11,
                  'forced_rls_tables': 11, 'no_context_rows': 0,
                  'owner_a_rows': 1, 'owner_b_rows': 1,
                  'cross_owner_insert': 'denied', 'concurrent_requests': 12,
                  'simultaneous_sessions_observed': simultaneous}
    finally:
        stopped = not started
        if started:
            stopped = subprocess.run(as_postgres(BIN / 'pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'),
                                     capture_output=True, text=True, check=False).returncode == 0
        if not stopped:
            raise RuntimeError(f'Disposable PostgreSQL stop failed; scratch retained at {scratch}')
        shutil.rmtree(scratch)
    if report is not None:
        print(json.dumps({**report, 'cleanup': 'complete'}, sort_keys=True))


if __name__ == '__main__':
    main()
