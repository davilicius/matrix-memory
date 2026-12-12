#!/usr/bin/env python3
"""Exercise repository-derived tables and separated roles on disposable PG16.

If pgvector is unavailable, use an explicit real[] test projection. This never
claims to verify vector/HNSW behavior or the live canonical schema.
"""

import json
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BIN = Path('/usr/lib/postgresql/16/bin')
A = '11111111-1111-4111-8111-111111111111'
B = '22222222-2222-4222-8222-222222222222'


def call(args, sql=None, fail=False):
    result = subprocess.run(args, input=sql, text=True, capture_output=True, check=False)
    if (result.returncode != 0) != fail:
        raise RuntimeError(f'{args[0]} exited {result.returncode}: {result.stderr[-600:]}')
    return result.stdout.strip(), result.stderr.strip()


def postgres(*args):
    return ['runuser', '-u', 'postgres', '--', *map(str, args)]


def main():
    if os.geteuid() != 0 or not all((BIN / n).is_file() for n in ('initdb', 'pg_ctl', 'psql')):
        raise SystemExit('Requires root and local PostgreSQL 16 binaries')
    scratch = Path(tempfile.mkdtemp(prefix='matrix4-repo-'))
    account = pwd.getpwnam('postgres')
    os.chown(scratch, account.pw_uid, account.pw_gid)
    socket = scratch / 'socket'
    socket.mkdir(mode=0o700)
    os.chown(socket, account.pw_uid, account.pw_gid)
    data = scratch / 'data'
    log = scratch / 'postgres.log'
    started = False
    report = None

    def psql(sql, database='matrix_dev', fail=False):
        return call(postgres(BIN / 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                             '-h', socket, '-p', '65438', '-d', database), sql, fail)

    def file(path, role=None, database='matrix_dev'):
        sql = (ROOT / path).read_text()
        return psql((f'set role {role};\n' if role else '') + sql, database=database)

    try:
        call(postgres(BIN / 'initdb', '-D', data, '--no-instructions',
                      '--auth-local=trust', '--auth-host=reject'))
        options = f"-c listen_addresses='' -c unix_socket_directories={socket} -c port=65438 -c fsync=off"
        call(postgres(BIN / 'pg_ctl', '-D', data, '-l', log, '-o', options, '-w', 'start'))
        started = True
        identity = psql("select current_setting('data_directory') || '|' || "
                        "current_setting('listen_addresses') || '|' || (inet_server_addr() is null)",
                        database='postgres')[0]
        assert identity == f'{data}||true', 'Cluster identity/network mismatch'
        file('profiles/self-hosted/migrations/0000_roles.sql', database='postgres')
        psql('create database matrix_dev owner matrix_owner;', database='postgres')
        psql('revoke all on database matrix_dev from public;')
        extensions = (ROOT / 'profiles/self-hosted/migrations/0001_extensions.sql').read_text()
        baseline = (ROOT / 'profiles/self-hosted/migrations/0002_repository_schema.sql').read_text()
        vector_available = Path('/usr/share/postgresql/16/extension/vector.control').is_file()
        if not vector_available:
            extensions = extensions.replace('create extension vector with schema extensions;', '')
            baseline = baseline.replace('extensions.vector(384)', 'real[]')
            baseline = re.sub(r'create index memory_nodes_embedding_hnsw_idx\s+on public\.memory_nodes using hnsw \(embedding extensions\.vector_cosine_ops\);',
                              '', baseline)
            if 'extensions.vector' in baseline or 'using hnsw' in baseline:
                raise RuntimeError('Incomplete vector projection')
        psql(extensions)
        file('profiles/self-hosted/migrations/0001_identity.sql', 'matrix_owner')
        psql('set role matrix_owner;\n' + baseline)
        file('profiles/self-hosted/migrations/0002_owner_rls.sql', 'matrix_owner')
        file('profiles/self-hosted/migrations/0003_role_grants.sql', 'matrix_owner')
        file('profiles/self-hosted/migrations/0004_embedding_queue.sql', 'matrix_owner')

        psql(f"insert into matrix_auth.principals(issuer,subject,owner_id,active) values "
             f"('https://synthetic.invalid','a','{A}',true),"
             f"('https://synthetic.invalid','b','{B}',true)")
        tables = psql("select count(*) from pg_tables where schemaname='public' "
                      "and tablename in ('profiles','life_periods','entities','sources','memory_nodes',"
                      "'memory_edges','memory_entities','memory_versions','retrieval_history',"
                      "'legacy_directives','matrix_recall_requests')")[0]
        assert tables == '11', tables
        policies = psql("select count(*) from pg_class where relname in "
                        "('profiles','life_periods','entities','sources','memory_nodes','memory_edges',"
                        "'memory_entities','memory_versions','retrieval_history','legacy_directives',"
                        "'matrix_recall_requests') and relforcerowsecurity")[0]
        assert policies == '11', policies
        access = psql("select has_schema_privilege('matrix_app_runtime','matrix_auth','USAGE'),"
                      "has_table_privilege('matrix_auth_reader','public.memory_nodes','SELECT'),"
                      "has_table_privilege('matrix_embedding_worker','matrix_auth.principals','SELECT'),"
                      "rolcanlogin from pg_roles where rolname='matrix_owner'")[0]
        assert access == 'f|f|f|f', access
        assert psql("select count(*) from pg_roles where rolname in "
                    "('matrix_owner','matrix_app_runtime','matrix_auth_reader',"
                    "'matrix_embedding_worker') and (rolcanlogin or rolbypassrls or rolsuper)")[0] == '0'
        for who, owner, name in [('a', A, 'alpha'), ('b', B, 'beta')]:
            psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{owner}'; "
                 f"insert into public.memory_nodes(owner_id,memory_type,title,content,event_key) "
                 f"values ('{owner}','fact','{name}','synthetic','shared-key'); commit;")
        assert psql('set role matrix_app_runtime; select count(*) from public.memory_nodes;')[0] == '0'
        for owner, name in [(A, 'alpha'), (B, 'beta')]:
            got = psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{owner}'; "
                       "select title from public.memory_nodes; commit;")[0]
            assert got == name, got
        node_b = psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{B}'; "
                      "select id from public.memory_nodes; commit;")[0]
        node_a = psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{A}'; "
                      "select id from public.memory_nodes; commit;")[0]
        _, denied = psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{A}'; "
                         f"insert into public.memory_nodes(owner_id,memory_type,title,content) "
                         f"values ('{B}','fact','cross','synthetic');", fail=True)
        assert 'row-level security policy' in denied, denied
        _, denied = psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{A}'; "
                         f"insert into public.memory_edges(owner_id,source_node_id,target_node_id,relation_type) "
                         f"values ('{A}','{node_a}','{node_b}','related_to');", fail=True)
        assert 'Memory edge references a missing node' in denied, denied
        _, denied = psql('set role matrix_auth_reader; select count(*) from public.memory_nodes;', fail=True)
        assert 'permission denied' in denied, denied
        assert psql('set role matrix_auth_reader; select count(*) from matrix_auth.principals;')[0] == '2'
        _, denied = psql('set role matrix_app_runtime; select count(*) from matrix_auth.principals;', fail=True)
        assert 'permission denied' in denied, denied
        assert psql(f"set role matrix_embedding_worker; begin; set local matrix.owner='{A}'; "
                    "select count(*) from public.memory_nodes; "
                    "update public.memory_nodes set embedding_status='ready'; commit;")[0].splitlines() == ['1']
        _, denied = psql(f"set role matrix_embedding_worker; begin; set local matrix.owner='{A}'; "
                         "update public.memory_nodes set title='forbidden';", fail=True)
        assert 'permission denied' in denied, denied
        for owner in (A, B):
            psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{owner}'; "
                 f"insert into public.matrix_recall_requests(owner_id,query_text,query_hash) "
                 f"values ('{owner}','synthetic query','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'); commit;")
        assert psql('select count(*) from matrix_jobs.embedding_jobs;')[0] == '4'
        assert psql("select has_schema_privilege('matrix_app_runtime','matrix_jobs','USAGE')")[0] == 'f'
        _, denied = psql('set role matrix_embedding_worker; select count(*) from matrix_jobs.embedding_jobs;', fail=True)
        assert 'permission denied' in denied, denied
        claimed = psql('set role matrix_embedding_worker; select id,owner_id,lease_token '
                       'from matrix_jobs.claim_one(5);')[0].split('|')
        assert len(claimed) == 3 and claimed[1] == A, claimed
        job_id, _, token = claimed
        bad_token = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        assert psql(f"set role matrix_embedding_worker; select matrix_jobs.finish({job_id},'{bad_token}',true);")[0] == 'f'
        assert psql(f"set role matrix_embedding_worker; select matrix_jobs.finish({job_id},'{token}',false);")[0] == 't'
        assert psql(f"select state,attempts from matrix_jobs.embedding_jobs where id={job_id};")[0] == 'queued|1'
        assert psql(f"set role matrix_embedding_worker; select matrix_jobs.finish({job_id},'{token}',true);")[0] == 'f'
        assert psql('set role matrix_embedding_worker; select count(*) from matrix_jobs.claim_one(5);')[0] == '1'
        assert psql('select count(*) from matrix_jobs.embedding_jobs where state=\'leased\';')[0] == '1'
        # Hold the first claim transaction open so the second sees its row lock.
        def racing_claim(_):
            return psql('set role matrix_embedding_worker; begin; '
                        'select id from matrix_jobs.claim_one(5); '
                        'select pg_sleep(0.2); commit;')[0].splitlines()[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            races = list(pool.map(racing_claim, range(2)))
        assert len(races) == len(set(races)) == 2, races
        psql(f"update matrix_jobs.embedding_jobs set available_at=now()-interval '1 minute' where id={job_id};")
        again = psql('set role matrix_embedding_worker; select id,lease_token '
                     'from matrix_jobs.claim_one(5);')[0].split('|')
        assert again[0] == job_id, again
        assert psql(f"set role matrix_embedding_worker; select matrix_jobs.finish({job_id},'{again[1]}',true);")[0] == 't'
        psql(f"set role matrix_app_runtime; begin; set local matrix.owner='{A}'; "
             f"update public.memory_nodes set content='changed' where id='{node_a}'; "
             f"update public.memory_nodes set content='synthetic' where id='{node_a}'; commit;")
        assert psql(f"select state,attempts from matrix_jobs.embedding_jobs where id={job_id};")[0] == 'queued|0'
        report = {'postgres': '16', 'transport': 'private Unix socket; TCP disabled',
                  'baseline': 'repository table projection',
                  'vector': 'pgvector' if vector_available else 'real[] test projection; vector/HNSW unverified',
                  'tables': 11, 'force_rls_tables': 11, 'owner_no_login': True,
                  'runtime_auth_worker_separated': True, 'owners': 2,
                  'same_event_key_separate_owners': True, 'cross_owner_insert': 'denied',
                  'cross_owner_edge': 'denied', 'worker_column_scope': 'enforced',
                  'queue': 'memory/query enqueue, claim, retry, token fence, distinct concurrent claims and hash-return requeue verified',
                  'no_context_rows': 0}
    finally:
        stopped = not started or subprocess.run(postgres(BIN / 'pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'),
                                                capture_output=True, text=True, check=False).returncode == 0
        if not stopped:
            raise RuntimeError(f'Disposable PostgreSQL stop failed; scratch retained at {scratch}')
        shutil.rmtree(scratch)
    print(json.dumps({**report, 'cleanup': 'complete'}, sort_keys=True))


if __name__ == '__main__':
    main()
