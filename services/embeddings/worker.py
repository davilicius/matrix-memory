#!/usr/bin/env python3
"""Bounded Matrix queue logic; CLI is CI-only, local service is manual."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib
import uuid
from gte_small_dev import MODEL as PINNED_MODEL, verify_files

ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / 'profiles/self-hosted/worker.example.toml'
HASH = re.compile(r'[0-9a-f]{32}\Z')
CONTAINER = re.compile(r'matrix4-(?:vector|gte)-[A-Za-z0-9-]+\Z')
MODEL = 'matrix-dev-deterministic-v1'


def synthetic_vector(value: str) -> str:
    """One-hot 384-vector for functional tests; not a semantic embedding."""
    position = int.from_bytes(hashlib.sha256(value.encode()).digest()[:8], 'big') % 384
    return '[' + ','.join('1' if index == position else '0' for index in range(384)) + ']'


def validate_job(job):
    if job['kind'] not in ('memory', 'query') or not HASH.fullmatch(job['input_hash']):
        raise ValueError('invalid queue job')
    if not isinstance(job['id'], int) or job['id'] < 1 or not 1 <= job['attempts'] <= 5:
        raise ValueError('invalid queue job')
    for key in ('owner_id', 'resource_id', 'lease_token'):
        uuid.UUID(job[key])
    return job


class PsqlContainer:
    def __init__(self, container):
        if not CONTAINER.fullmatch(container):
            raise ValueError('invalid disposable container name')
        self.command = ['docker', 'exec', '-i', container, 'psql', '-X', '-q', '-A', '-t',
                        '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=terse',
                        '-U', 'matrix_dev_worker', '-d', 'matrix_dev']

    def sql(self, statement):
        result = subprocess.run(self.command, input='set role matrix_embedding_worker;\n' + statement,
                                text=True, capture_output=True, check=False)
        if result.returncode:
            detail = result.stderr.strip().splitlines()[-1][:240] if result.stderr.strip() else 'no detail'
            raise RuntimeError(f'psql failed ({result.returncode}): {detail}')
        return result.stdout.strip()

    def claim(self, lease_seconds):
        rows = self.sql(f'select row_to_json(j) from matrix_jobs.claim_one({lease_seconds}) j;')
        return validate_job(json.loads(rows)) if rows else None

    def current(self, job):
        owner, resource = job['owner_id'], job['resource_id']
        if job['kind'] == 'memory':
            query = ("select row_to_json(x) from (select title,summary,content,place_text,"
                     "embedding_input_hash as current_hash from public.memory_nodes "
                     f"where id='{resource}' and owner_id='{owner}') x;")
        else:
            query = ("select row_to_json(x) from (select query_text,query_hash as current_hash "
                     "from public.matrix_recall_requests "
                     f"where id='{resource}' and owner_id='{owner}') x;")
        rows = self.sql(f"begin; set local matrix.owner='{owner}'; {query} commit;")
        return json.loads(rows) if rows else None

    def finish(self, job, success):
        result = self.sql(f"select matrix_jobs.finish({job['id']},'{job['lease_token']}',"
                          f"{'true' if success else 'false'});")
        return result == 't'

    def complete(self, job, vector, mode):
        function = {'synthetic':'complete_synthetic','pinned':'complete_pinned_dev','local':'complete_pinned_local'}[mode]
        return self.sql(f"select matrix_jobs.{function}({job['id']},"
                        f"'{job['lease_token']}','{vector}'::extensions.vector(384));")


def pinned_vector(value: str) -> str:
    result = subprocess.run(['node', str(ROOT / 'services/embeddings/gte-small-dev.mjs')],
                            input=value, text=True, capture_output=True, timeout=30, check=False)
    if result.returncode:
        raise RuntimeError(f'pinned DEV inference failed with exit {result.returncode}')
    values = json.loads(result.stdout)
    if not isinstance(values, list) or len(values) != 384 or any(
            not isinstance(x, (int, float)) or isinstance(x, bool) for x in values):
        raise RuntimeError('invalid pinned DEV vector')
    return json.dumps(values, separators=(',', ':'))


def process_one(db, lease_seconds, mode, fail_once=False):
    job = db.claim(lease_seconds)
    if job is None:
        return 'empty'
    try:
        row = db.current(job)
        if row is None or row['current_hash'] != job['input_hash']:
            return 'stale' if db.finish(job, True) else 'lost'
        if fail_once:
            raise RuntimeError('controlled disposable inference failure')
        if job['kind'] == 'memory':
            value = '\n\n'.join(row.get(key) or '' for key in
                                ('title', 'summary', 'content', 'place_text'))
        else:
            value = row['query_text']
        vector = synthetic_vector(value) if mode == 'synthetic' else pinned_vector(value)
        result = db.complete(job, vector, mode)
        if result not in ('ready', 'stale', 'lost'):
            raise RuntimeError('unexpected completion result')
        return result
    except Exception:
        db.finish(job, False)
        raise


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--synthetic-dev', action='store_true')
    mode.add_argument('--gte-small-dev', action='store_true')
    parser.add_argument('--fail-once-dev', action='store_true')
    parser.add_argument('--ci-container')
    parser.add_argument('--max-jobs', type=int, default=1)
    args = parser.parse_args()
    profile = tomllib.loads(CONFIG.read_text())
    if profile['enabled'] or profile['embedding_dimensions'] != 384 or profile['concurrency'] != 1:
        raise SystemExit('Unsafe or unsupported worker profile')
    if not ((args.synthetic_dev or args.gte_small_dev) and args.ci_container
            and os.environ.get('GITHUB_ACTIONS') == 'true'):
        raise SystemExit('Worker disabled; disposable CI mode required')
    if not 1 <= args.max_jobs <= 50 or not 5 <= profile['lease_seconds'] <= 3600:
        raise SystemExit('Worker bounds exceeded')
    if args.fail_once_dev and not (args.gte_small_dev and args.max_jobs == 1):
        raise SystemExit('Controlled failure requires one pinned DEV CI job')
    db = PsqlContainer(args.ci_container)
    selected_mode = 'pinned' if args.gte_small_dev else 'synthetic'
    if selected_mode == 'pinned':
        directory = os.environ.get('MATRIX4_MODEL_DIR')
        if not directory:
            raise SystemExit('Pinned DEV model directory required')
        verify_files(Path(directory) / 'gte-small')
    counts = {'ready': 0, 'stale': 0, 'lost': 0, 'empty': 0, 'retry': 0}
    for index in range(args.max_jobs):
        try:
            status = process_one(db, profile['lease_seconds'], selected_mode,
                                 fail_once=args.fail_once_dev and index == 0)
        except Exception as error:
            counts['retry'] += 1
            print(f'DEV worker retry: {type(error).__name__}: {error}', file=sys.stderr)
            continue
        counts[status] += 1
        if status == 'empty':
            break
    print(json.dumps({'backend': PINNED_MODEL if selected_mode == 'pinned' else MODEL,
                      'counts': counts}, sort_keys=True))
    if counts['retry'] or counts['lost']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
