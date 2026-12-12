# MATRIX-4: first MCP to repository PostgreSQL integration

This is a synthetic, disposable DEV projection. It is not a canonical schema
certificate or an operational server profile. The source is current GitHub
`main` at `8042cf61d36f1df3e953a03a540f73e20d90e209` (including PR #10 merge
`c4870f7d26fdd1d5a23f25b012cd129d1633d492`) plus PR #12's versioned
repository schema. The merge fixes MCP 1.8.0, contract 1.2 and Spanish spelling
behavior. Neither GitHub history nor an applied-migrations list proves the
state of a live Supabase schema.

`services/mcp/repository-projection.mjs` binds the existing verified identity
gate to a PostgreSQL backend with a separate application role. Only
`status`, `list_recent` and `fetch` appear in this profile's MCP catalog. The
normal eight-tool backend and the deployed Supabase entry point retain their
existing behavior. `fetch` and `list_recent` execute their versioned 1.8.0 SQL
from `supabase/functions/matrix-mcp/db.ts`, under transaction-local
`matrix_app_runtime` and `matrix.owner`; no literal fixture backend is used.
`fetch` retains its pagination, source/entity fields, recall counter, history
entry and bounded successor annotation. `status` uses the same owner-scoped
counts but returns `schema_version: null`, `profile: repository_projection`
and `canonical_contract: unverified`: the schema-info RPC is absent.

| MCP tool | Versioned contract and SQL source | DEV integration | Remaining equivalence evidence |
| --- | --- | --- | --- |
| `status` | MCP 1.8.0 `core.ts`/`db.ts`; `matrix_schema_info()` in `20260818195506_matrix_canonical_recall_1_2.sql` | Owner counts and index state from projected `memory_nodes`, explicit unverified contract label | Canonical schema-info RPC, deployed schema/version and health semantics |
| `fetch` | MCP 1.8.0 `db.ts` direct SQL, `temporal.ts`; projected nodes, sources, entities, edges, history | Same versioned read path and side effects under real PostgreSQL RLS | Compare source schema, grants, temporal edge cases and output against authorized canonical artifact |
| `list_recent` | MCP 1.8.0 `db.ts` direct SQL; projected nodes | Same active/type/keyset cursor SQL under real PostgreSQL RLS | Canonical column/index drift and cursor compatibility |
| `related` | MCP 1.8.0 `db.ts`; `public.memory_context()` in versioned contract SQL | Not advertised | Review/port `memory_context()` and two-hop semantics, then compare canonical output |
| `search` | MCP 1.8.0 `db.ts`; `matrix_semantic_recall`, `matrix_recall`, spelling in PR #10 | Not advertised | Canonical RPCs, text/Spanish spelling behavior, embedding model equivalence |
| `resolve_current` | MCP 1.8.0 `db.ts`, `current-topic.ts`, `temporal.ts`; calls `search` | Not advertised | Search/RPC behavior, topic and successor semantics, model equivalence |
| `remember` | MCP 1.8.0 `db.ts`; `matrix_remember()` in contract 1.2 SQL | Not advertised | Canonical write RPC, source/entity/relation/idempotency semantics |
| `supersede` | MCP 1.8.0 `db.ts`; `matrix_supersede()` in `20261112222820_atomic_memory_supersession.sql` | Not advertised | Atomic contract, expected timestamp and conflict/idempotency semantics |

`tests/repository-mcp.test.mjs` calls the actual MCP handler against the
versioned SQL in PostgreSQL 16 + pgvector 0.8.7 in GitHub Actions. The
container has no network or published port; an empty temporary Unix-socket
directory is its only bind mount. Two synthetic JWT identities use distinct
lab login roles for authorization and memory. The test checks the three-tool
catalog, per-owner counts, list cursor, fetched memory, missing cross-owner
rows, recall/history side effects, role separation, session revocation and
invalid audience. It does not read live Supabase, run a model or install
anything on VM103. The CI script stops the container and removes its socket
directory.

The exact missing decision is an authorized clean, reviewed artifact of the
current canonical schema and RPC contracts, including extension versions and
drift status. A separately pinned compatible embedding model is required for
semantic equivalence. Until those exist, the other five tools stay absent
from this DEV catalog and this profile is not a candidate for real accounts.
