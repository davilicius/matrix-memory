#!/usr/bin/env python3
"""Derive DEV-only RPCs from checked-in SQL; never read a live database."""
import argparse
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    'core': ('supabase/migrations/20260723234127_create_matrix_cognitive_core.sql', 'fee044f0e17bf1e096f238ecc3e5ba14db8dd0862c5ee9f12cae2fe83f69dfd3'),
    'remember': ('supabase/migrations/20260818200246_reconcile_matrix_remember_contract.sql', '930fcf05059bbd75a5d4ea060b8671a34525b41e58f78c76991be943a11f93c5'),
    'updated': ('supabase/migrations/20260818202958_separate_matrix_updated_at_triggers.sql', '8736b59011a7524a5e768a17282b4c87d340c491caa5d5800b01b0c64328544b'),
    'supersede': ('supabase/migrations/20261112222820_atomic_memory_supersession.sql', '4d81ae76951ff298598cb6f9d7fd5d645a903f530ca2fa0a6915d50e4f1a34e6'),
}
OUT = ROOT / 'profiles/self-hosted/migrations/0006_portable_rpcs.sql'


def source(name):
    path, expected = SOURCES[name]
    raw = (ROOT / path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError(f'versioned source changed: {path}')
    return raw.decode()


def definition(sql, name, terminator):
    marker = f'function public.{name}('
    start = sql.lower().find(marker)
    if start < 0:
        raise ValueError(f'missing function {name}')
    start = sql.rfind('\n', 0, start) + 1
    end = sql.find(terminator, start)
    if end < 0:
        raise ValueError(f'missing terminator {name}')
    return sql[start:end + len(terminator)].strip()


def replace_exact(value, old, new, count):
    if value.count(old) != count:
        raise ValueError(f'expected {count} occurrences of {old}, got {value.count(old)}')
    return value.replace(old, new)


def build():
    owner = "nullif(current_setting('matrix.owner',true),'')::uuid"
    core, remember, updated, supersede = (source(name) for name in SOURCES)
    updated_fn = definition(updated, 'set_memory_node_updated_at', '$function$;')
    archive_fn = definition(core, 'archive_memory_version', '$$;')
    archive_fn = replace_exact(archive_fn, 'security definer', 'security invoker', 1)
    archive_fn = replace_exact(archive_fn, 'set search_path = public', "set search_path = ''", 1)
    context_fn = definition(core, 'memory_context', '$$;')
    context_fn = replace_exact(context_fn, 'auth.uid()', owner, 3)
    context_fn = replace_exact(context_fn, 'set search_path = public', "set search_path = ''", 1)
    remember_fn = definition(remember, 'matrix_remember', '$function$;')
    remember_fn = replace_exact(remember_fn, 'auth.uid()', owner, 1)
    stamp_fn = definition(supersede, 'stamp_memory_supersession', '$stamp$;')
    supersede_fn = definition(supersede, 'matrix_supersede', '$function$;')
    supersede_fn = replace_exact(supersede_fn, 'auth.uid()', owner, 1)
    parts = [
        '-- Generated from four pinned, public, versioned SQL sources by scripts/build-portable-rpcs.py.',
        '-- DEV projection only: auth.uid() -> transaction-local matrix.owner (never a client payload).',
        '-- archive_memory_version SECURITY DEFINER -> INVOKER, search_path public -> empty',
        '-- to preserve FORCE RLS. memory_context search_path public -> empty.',
        '-- No historical migration is replayed wholesale. No production catalog definition is embedded.',
        updated_fn,
        'create trigger memory_nodes_set_updated_at before update on public.memory_nodes\nfor each row execute function public.set_memory_node_updated_at();',
        archive_fn,
        "create trigger memory_nodes_archive_version before update on public.memory_nodes\nfor each row when (old.title is distinct from new.title or old.content is distinct from new.content or old.summary is distinct from new.summary or old.memory_type is distinct from new.memory_type or old.truth_status is distinct from new.truth_status or old.lifecycle_status is distinct from new.lifecycle_status or old.occurred_at is distinct from new.occurred_at or old.valid_from is distinct from new.valid_from or old.valid_to is distinct from new.valid_to) execute function public.archive_memory_version();",
        context_fn,
        remember_fn,
        stamp_fn,
        "create trigger zz_memory_supersession_stamp before update on public.memory_nodes\nfor each row when (old.metadata->'last_supersession' is distinct from new.metadata->'last_supersession') execute function public.stamp_memory_supersession();",
        supersede_fn,
        'revoke all on function public.memory_context(uuid[],integer) from public;',
        'revoke all on function public.matrix_remember(jsonb) from public;',
        'revoke all on function public.matrix_supersede(jsonb) from public;',
        'grant execute on function public.memory_context(uuid[],integer), public.matrix_remember(jsonb), public.matrix_supersede(jsonb) to matrix_app_runtime;',
    ]
    return '\n\n'.join(parts) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    generated = build()
    if args.check:
        if OUT.read_text() != generated:
            raise SystemExit('portable RPC migration differs from pinned sources')
    else:
        OUT.write_text(generated)
