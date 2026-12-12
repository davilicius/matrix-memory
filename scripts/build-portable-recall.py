#!/usr/bin/env python3
"""Derive DEV lexical recall from checked-in SQL; no live catalog access."""
import argparse
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'supabase/migrations/20261021215133_server_recall_owner_scope.sql'
EXPECTED = '9b074100bf002ad729f540c7913d7c7daedc1b744354ae8aaba8d10951eed6c4'
OUT = ROOT / 'profiles/self-hosted/migrations/0007_portable_recall.sql'


def definition(sql, name):
    marker = f'create or replace function public.{name}('
    start = sql.lower().rfind(marker)
    if start < 0:
        raise ValueError(f'missing current definition: {name}')
    end = sql.find('$matrix_function$;', start)
    if end < 0:
        raise ValueError(f'missing terminator: {name}')
    return sql[start:end + len('$matrix_function$;')].strip()


def build():
    raw = SOURCE.read_bytes()
    if hashlib.sha256(raw).hexdigest() != EXPECTED:
        raise ValueError('versioned recall source changed')
    sql = raw.decode()
    owner = "nullif(current_setting('matrix.owner',true),'')::uuid"
    functions = []
    for name in ('recall_memories', 'matrix_recall'):
        body = definition(sql, name)
        if body.count('auth.uid()') != 1:
            raise ValueError(f'expected one auth.uid() in {name}')
        functions.append(body.replace('auth.uid()', owner))
    return '\n\n'.join([
        '-- DEV lexical projection of the two current, public, versioned recall functions.',
        '-- auth.uid() -> transaction-local matrix.owner; no semantic model is enabled.',
        '-- The versioned semantic RPC needs a hosted private queue and is not installed.',
        *functions,
        'revoke all on function public.recall_memories(text,extensions.vector,integer,text[],timestamptz,timestamptz) from public;',
        'revoke all on function public.matrix_recall(jsonb) from public;',
        'grant execute on function public.recall_memories(text,extensions.vector,integer,text[],timestamptz,timestamptz), public.matrix_recall(jsonb) to matrix_app_runtime;',
    ]) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    generated = build()
    if args.check:
        if OUT.read_text() != generated:
            raise SystemExit('portable recall differs from pinned source')
    else:
        OUT.write_text(generated)
