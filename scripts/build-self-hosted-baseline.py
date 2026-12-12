#!/usr/bin/env python3
"""Derive the self-hosted table baseline from versioned Supabase SQL only."""

from pathlib import Path
import argparse
import difflib
import hashlib

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / 'supabase/migrations/20260723234127_create_matrix_cognitive_core.sql'
PIPELINE = ROOT / 'supabase/migrations/20260818195341_matrix_embedding_pipeline_core.sql'
REMEMBER = ROOT / 'supabase/migrations/20260818200246_reconcile_matrix_remember_contract.sql'
RECALL = ROOT / 'supabase/migrations/20260818200648_matrix_sql_semantic_recall_adapter.sql'
OUT = ROOT / 'profiles/self-hosted/migrations/0002_repository_schema.sql'


def between(path, start, end):
    data = path.read_text()
    return data[data.index(start):data.index(end)].strip()


def render():
    core = between(CORE, 'create table public.profiles (',
                   'create or replace function public.handle_new_user()')
    if core.count('references auth.users(id)') != 10 or core.count('create table public.') != 10:
        raise ValueError('Core table source changed; review derivation')
    core = core.replace('references auth.users(id)',
                        'references matrix_auth.principals(owner_id)')
    relation_guards = between(CORE,
                              'create or replace function public.validate_memory_edge_owner()',
                              'create or replace function public.archive_memory_version()')
    relation_guards = relation_guards.replace('set search_path = public', "set search_path = ''")
    pipeline = between(PIPELINE, 'alter table public.memory_nodes',
                       'create or replace function private.matrix_embedding_hash(')
    remember = between(REMEMBER, 'alter table public.memory_nodes',
                       'CREATE OR REPLACE FUNCTION public.matrix_remember(')
    recall = between(RECALL, 'create table if not exists public.matrix_recall_requests(',
                     'alter table public.matrix_recall_requests enable row level security;')
    recall = recall.replace('references auth.users(id)',
                            'references matrix_auth.principals(owner_id)')
    recall_index = between(RECALL, 'create index if not exists matrix_recall_requests_owner_status_idx',
                           "select pgmq.create('matrix_query_embedding_jobs');")
    source_hashes = '\n'.join(f'-- {p.relative_to(ROOT)} sha256={hashlib.sha256(p.read_bytes()).hexdigest()}'
                              for p in (CORE, PIPELINE, REMEMBER, RECALL))
    return f'''-- MATRIX-4 repository-derived TABLE baseline. Source mapping and hashes below.
-- This is a new-install schema projection, not an attested live Supabase schema.
-- Requires pgvector and pg_trgm; no production source, data or secrets are read.
-- Apply after 0001_identity in an empty dedicated database only.
{source_hashes}
create schema extensions;
revoke all on schema extensions from public;
create extension vector with schema extensions;
create extension pg_trgm with schema extensions;

{core}

{pipeline}

{remember}

{recall}
{recall_index}

{relation_guards}
'''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    expected = render()
    if args.check:
        actual = OUT.read_text()
        if actual != expected:
            print(''.join(difflib.unified_diff(actual.splitlines(True), expected.splitlines(True),
                                               fromfile='committed', tofile='derived')))
            raise SystemExit(1)
        print('repository schema projection matches four versioned SQL sources')
    else:
        OUT.write_text(expected)


if __name__ == '__main__':
    main()
