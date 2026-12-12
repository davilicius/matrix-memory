# MATRIX-4 repository schema baseline and disposable verification

This is a **repository-derived table projection**, not an attested snapshot of
the live canonical schema. No live Supabase service, data, credentials or
database was read to produce it. The source is the already versioned SQL in
`supabase/migrations/`; `supabase/production-history.json` records the applied
history through November 2026, but explicitly says that history is not a
portable fresh install.
The manifest and `docs/production-sync-2026-11.md` match their blobs in
historical main commit `0dc82e19d9d7f4b511ca8cbb7f54dc22046d1fff`
byte for byte. That commit documents the import; it does not attest the
current live schema.

## Source mapping

`scripts/build-self-hosted-baseline.py` deterministically builds
`profiles/self-hosted/migrations/0002_repository_schema.sql` from four files:

| Versioned source | Projected objects |
| --- | --- |
| `20260723234127_create_matrix_cognitive_core.sql` | Ten tables, columns, constraints, indexes and same-owner edge/entity guards |
| `20260818195341_matrix_embedding_pipeline_core.sql` | Memory embedding columns and status constraint |
| `20260818200246_reconcile_matrix_remember_contract.sql` | Owner-scoped `event_key` and uniqueness |
| `20260818200648_matrix_sql_semantic_recall_adapter.sql` | Query cache table and index |

Source SHA-256 values are embedded in the generated SQL. The principal
structural substitution is `auth.users(id)` →
`matrix_auth.principals(owner_id)`; this preserves stable owner UUIDs while
removing the dependency on Supabase Auth. The two relation guards also receive
an empty `search_path` as a local hardening change.
The derivation retains pgvector `vector(384)`, HNSW and pg_trgm declarations.
Extension creation is a separate bootstrap step under the disposable database
administrator because the non-login table owner need not hold extension
installation privileges.
It does not silently import the historical workers, cron jobs, Vault access,
grants or RPC functions. `python3 -B scripts/build-self-hosted-baseline.py
--check` fails if the committed projection differs from its source.

## Fresh disposable order

`0000_roles.sql` defines four separate NOLOGIN roles; a fresh dedicated
database must then be created with `matrix_owner` as owner. In that empty
database, apply `0001_extensions.sql` as its bootstrap administrator, then
`0001_identity.sql`, `0002_repository_schema.sql`,
`0002_owner_rls.sql`, `0003_role_grants.sql`,
`0004_embedding_queue.sql` and the DEV-only `0005_synthetic_completion.sql`,
in that order. The role grants give the runtime
role memory access under FORCE RLS, the authorization role read access only to
the private identity tables, and the worker role column-limited memory/cache
access plus queue function access. The worker cannot read the queue table
directly. No role has LOGIN in the versioned profile; deployment login
principals and other-database CONNECT isolation remain unprovisioned.

`python3 -B tests/repository-reconstruction.py` builds a PostgreSQL 16 cluster
under a unique temporary directory, uses a private Unix socket with TCP
disabled, applies the migrations, checks 11 tables and 11 FORCE RLS tables,
two synthetic owners with the same event key, owner isolation, denied cross
insert and relation, authorization/worker ACLs, and queue claim/retry/token
fencing, including two distinct concurrent claims. It stops the process and
removes the scratch directory. It does not
connect to the installed cluster. When pgvector is unavailable, the test
substitutes `real[]` for vector columns **in memory only** and omits the HNSW
index. The committed migration remains unchanged. The test output explicitly
identifies this projection; it does not verify vector dimensions, operators,
HNSW, embedding compatibility or full canonical reconstruction.

The separate `vector-baseline` GitHub Actions job runs
`tests/vector-baseline-ci.sh` against a PostgreSQL 16 / pgvector 0.8.7 image
pinned by manifest digest. It uses a disposable tmpfs database with Docker
networking disabled and no published ports. It applies the committed SQL
**unchanged**, asserts `vector(384)` and HNSW, and creates three synthetic
login identities only inside that container to test runtime, authorization
and worker permissions. `matrix_owner` remains NOLOGIN. The test invokes the
bounded synthetic Python worker and verifies memory and query vectors,
retry and lease recovery. CI success demonstrates this exact disposable
profile, not equivalence with the historical embedding model or live schema.

## Remaining source and functional gaps

The historical SQL has Supabase-specific `auth.uid()`, API roles and
`SECURITY DEFINER` functions. This baseline does not include the canonical
`matrix_remember`, `matrix_recall`, `matrix_semantic_recall`,
`matrix_supersede`, `recall_memories`, version archive or all updated-at
triggers. The eight MCP tools still use their synthetic backend tests; they
have not been exercised against this projected PostgreSQL schema. The SQL
queue is a bounded proposal with a lease and token fence. The sanitized
`worker.example.toml` records the intended processing limits and is disabled.
`services/embeddings/worker.py` can be enabled only for the disposable CI
container with an explicit synthetic flag. Its deterministic one-hot vector
tests the queue and write path, not semantic equivalence. There is no pinned
real embedding model, production worker configuration, OAuth integration or
full canonical RPC coverage. No sanitized n8n workflow is needed for
this database-local queue; no n8n workflow was changed or exported.

The next source dependency is an **authorized, schema-only attestation of the
current canonical objects**, including function bodies, grants, extension
versions and any migration drift, or an equivalent reviewed, versioned clean
install artifact. It must be obtained through a separately approved route;
this work does not query or export Supabase production. A disposable
PostgreSQL environment with pgvector is also required to execute the
committed migration unchanged; the pinned CI runner supplies one for this
bounded trial. Then adapt the remaining SQL functions to
transaction-local owner context, select and verify a pinned real model,
and rerun the eight tools end to end before calling this an operational
candidate. MATRIX-5 retains recovery and real-account approval gates.
