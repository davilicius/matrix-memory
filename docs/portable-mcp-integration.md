# MATRIX-4: MCP to repository PostgreSQL projection

This is a synthetic, disposable DEV profile, not a canonical schema certificate or an operational service. It uses GitHub `main` at `8042cf61d36f1df3e953a03a540f73e20d90e209` (including PR #10 merge `c4870f7d26fdd1d5a23f25b012cd129d1633d492`, MCP 1.8.0 and contract 1.2) and PR #12's checked-in SQL. Migration history is code provenance, not proof of a live schema. Private catalog metadata and fingerprints belong in Jira only.

`services/mcp/repository-projection.mjs` advertises six operations after disposable PostgreSQL tests pass. The identity gate resolves a synthetic JWT and grant before the backend sets `matrix.owner` for one transaction. A separate application role executes SQL under FORCE RLS. `status` reports `schema_version: null` and `canonical_contract: unverified` because the canonical schema-info RPC has not been ported or compared.

| Tool | Versioned source | PostgreSQL DEV evidence | Remaining evidence |
| --- | --- | --- | --- |
| `status` | MCP 1.8.0 `core.ts`/`db.ts`, projected nodes | Owner counts, role catalog, unverified label | Canonical `matrix_schema_info`, deployed health/version semantics |
| `fetch` | MCP 1.8.0 `db.ts`, `temporal.ts`, projected tables | Own record, cross-owner denial, history and counter | Current canonical columns, grants, temporal edge cases |
| `list_recent` | MCP 1.8.0 `db.ts` | Owner-scoped keyset cursor | Canonical column/index and cursor compatibility |
| `related` | MCP 1.8.0 `db.ts`; `memory_context` in `20260723234127_create_matrix_cognitive_core.sql` | One-hop relation and cross-owner denial under real SQL/RLS | Canonical function definition and two-hop edge cases |
| `remember` | MCP 1.8.0 `db.ts`; `matrix_remember` in `20260818200246_reconcile_matrix_remember_contract.sql` | Source/relation insert, duplicate key, concurrent retries and cross-owner rollback | Canonical body, triggers, grants and complete entity semantics |
| `supersede` | MCP 1.8.0 `db.ts`; `matrix_supersede` in `20261112222820_atomic_memory_supersession.sql` | Atomic full replacement, retry, version archive, stale timestamp rollback and cross-owner denial | Canonical body, trigger order and partial/edge cases |
| `search` | MCP 1.8.0 `db.ts`; versioned recall RPCs and spelling | Absent from DEV catalog | Canonical RPCs, text/spelling behavior and compatible embedding model |
| `resolve_current` | MCP 1.8.0 `db.ts`, `current-topic.ts`, `temporal.ts` | Absent from DEV catalog | Search and successor/topic semantics |

`scripts/build-portable-rpcs.py` pins four checked-in SQL files by SHA-256 and generates only six needed functions plus three triggers in `0006_portable_rpcs.sql`. Its `--check` mode confirms that the committed output still follows those files. The precise DEV transforms are:

1. `auth.uid()` becomes the transaction-local `matrix.owner` UUID in `memory_context`, `matrix_remember` and `matrix_supersede`. A client payload cannot set the authoritative owner.
2. `archive_memory_version` changes from `SECURITY DEFINER` to `INVOKER`, and its search path becomes empty so the archive trigger respects FORCE RLS. `memory_context` also receives an empty search path. Other selected RPC bodies remain derived from their versioned source.
3. The separate DEV authorization schema/grants replace the hosted auth catalog. The 11 memory tables use FORCE RLS. The DEV profile omits hosted schema-info/search/semantic RPCs and hosted-only extensions.

Catalog fingerprints can change with PostgreSQL formatting, extension versions, security context and these transforms. A hash mismatch alone establishes neither drift nor equivalence. Disposable runs check the public SQL's own function behavior and projected schema; they do not promote a versioned definition to a live canonical definition. If the private comparison indicates substantive divergence, the precise read-only definitions for DOT to inspect are `memory_context`, `matrix_remember`, `matrix_supersede`, their update/archive triggers, referenced columns, RLS policies and function grants. Search and schema-info RPCs remain separate unverified work.

`tests/repository-mcp.test.mjs` calls the MCP handler against PostgreSQL 16 and pgvector with two synthetic identities. The default pinned comparison is pgvector 0.8.7; a separate workflow tests 0.8.2. Both use no network, published port or persistent DB volume and discard the container and Unix socket. These runs verify migration compatibility and synthetic behavior, not embedding or live RPC equivalence. The worker uses a deterministic synthetic backend. A compatible, fixed and authorized embedding model is still needed before semantic evidence. This DEV profile is not a candidate for real accounts or cutover.
