#!/usr/bin/env python3
"""Bounded pinned-model worker for the dedicated local Matrix instance.
Disabled unless the destination-specific service configuration enables it.
No Docker, shared PostgreSQL instance, network fetch or synthetic vector.
"""
import json
import os
from pathlib import Path
import sys
from worker import PsqlContainer, process_one
from gte_small_dev import MODEL, verify_files

class LocalMatrix(PsqlContainer):
    def __init__(self, socket_dir, database, role):
        if socket_dir != '/run/postgresql' or database != 'matrix' or role != 'matrix_worker_login':
            raise ValueError('invalid dedicated Matrix connection')
        self.command = ['psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                        '-v', 'VERBOSITY=terse', '-h', socket_dir, '-p', '5543', '-U', role, '-d', database]

def main():
    if os.environ.get('MATRIX_WORKER_ENABLED') != 'true':
        raise SystemExit('worker_disabled')
    socket_dir = os.environ.get('MATRIX_PG_SOCKET_DIR', '')
    database = os.environ.get('MATRIX_PG_DATABASE', '')
    role = os.environ.get('MATRIX_WORKER_LOGIN', '')
    model_dir = os.environ.get('MATRIX_MODEL_DIR', '')
    if not all((socket_dir, database, role, model_dir)):
        raise SystemExit('missing_worker_configuration')
    verify_files(Path(model_dir) / 'gte-small')
    os.environ['MATRIX_PINNED_MODEL_VERIFIED'] = 'true'
    os.environ['MATRIX4_MODEL_DIR'] = model_dir
    db = LocalMatrix(socket_dir, database, role)
    counts = {'ready': 0, 'stale': 0, 'lost': 0, 'empty': 0, 'retry': 0}
    for _ in range(4):
        try:
            status = process_one(db, 60, 'local')
            counts[status] += 1
            if status == 'empty':
                break
        except Exception:
            counts['retry'] += 1
            break
    print(json.dumps({'backend': MODEL, 'counts': counts}, sort_keys=True))
    if counts['retry'] or counts['lost']:
        raise SystemExit(1)

if __name__ == '__main__':
    main()
