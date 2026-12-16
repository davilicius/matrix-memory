# Disposable DEV reconstruction from GitHub

This check rebuilds the **available** self-hosted identity and RLS slice from
a clean checkout. It uses only synthetic UUIDs and rows. It does not connect
to an installed Matrix database, Supabase, n8n, an IdP, or a live PostgreSQL
cluster. It does not back up or restore production data.

## Run from a clean checkout

Use a new disposable directory and the existing PR branch:

```sh
git clone --single-branch --branch proposal/self-hosted-multiuser \
  https://github.com/davilicius/matrix-memory.git matrix-memory-dev
cd matrix-memory-dev
git rev-parse HEAD
git status --short
npm ci --no-audit --no-fund
npm run check
npm test
node --test services/mcp/*.test.mjs
python3 -B tests/check-production-history.py
python3 -B tests/dev-reconstruction.py
```

The final command requires root, a local `postgres` OS account, and
PostgreSQL 16 binaries at `/usr/lib/postgresql/16/bin`. It creates a unique
temporary cluster and private Unix socket, disables TCP, initializes an empty
`matrix_dev` database, applies `0001_identity.sql`, and verifies that
`0002_owner_rls.sql` fails without its required baseline. It then applies the
clearly marked **minimal synthetic** fixture and the RLS migration. The
script checks three private authorization tables, eleven forced RLS tables,
no-context denial, A/B separation, a denied cross-owner insert, transaction
context reset, and twelve concurrent requests with measured session overlap.
It stops the temporary
cluster and removes its scratch directory before reporting success.

`minimal-dev-baseline.sql` contains only the table and owner columns needed
to exercise the RLS migration. It is a test fixture, **not** the canonical
Matrix schema and must never be applied to an installed database. The
temporary runtime role has no password and is reachable only through the
private socket of the temporary cluster. This check does not alter the
installed `matrix_owner` role or `matrix_memory` database.

## Limits and next dependency

This proves a clean checkout can install its locked Node dependencies and
reconstruct the current identity/RLS slice in a fresh PostgreSQL 16 process.
It does not prove the eight tools against canonical SQL, embeddings, queue
leasing, worker restart, OAuth client reconnection, HTTPS, or a complete
deployment. The next implementation step is a reviewed canonical baseline
and separate runtime/authorization/worker roles. Then add the worker, queue,
sanitized workflow definitions, and a full clean-build test. Keep recovery
and real-account acceptance behind the separate approval gate.

The subsequent [repository-derived table projection](repository-baseline.md)
and its PostgreSQL test cover more of the relational schema and a database
queue. They retain explicit source and pgvector limits; they do not turn this
minimal fixture into a canonical baseline or an operational candidate.
