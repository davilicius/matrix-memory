# MATRIX-4 access and return proposal (sanitized DEV)

This document is a plan, not an installed route or IdP validation. The prior
Unix-socket TLS/OAuth lab and VM103 isolated pgvector trial are separate
evidence. No real account, data, endpoint, n8n workflow, service or shared
database is changed by this proposal.

## Boundaries and sequence

| Boundary | Pinned candidate and preflight | Remaining real gate |
|---|---|---|
| Client → n8n HTTPS/OAuth/MCP doorway | The synthetic TLS edge checks issuer/JWKS, audience, session and revocation before passing a verified principal to Node. Use a private, Matrix-only upstream in the same VM. | Review the existing n8n gateway's actual OAuth/MCP behavior, approved IdP, TLS chain, route, audience, client registration and revocation. Do not treat a bearer header or n8n workflow as trusted identity without verification. |
| n8n → Node MCP | Node `services/mcp` has the eight-tool handler, per-request identity binding and health endpoint. Give only a Matrix-scoped upstream access to its private listener; limit concurrency and request size. | Verify the installed transport and end-to-end client handshake with authorized test identities before any account enrollment. No public endpoint from MATRIX-4. |
| Node → PostgreSQL | `matrix_dev_auth` resolves issuer/subject/session/client through an auth-only role; `matrix_dev_app` assumes `matrix_app_runtime` per transaction with `matrix.owner`. `matrix_owner` stays NOLOGIN. | On the dedicated Matrix database, review actual roles, grants, RLS/FORCE and pool limits. The application role must have no access to other databases in the shared cluster. Audit connection grants before enabling anything. |
| Python worker → PostgreSQL | `services/embeddings/worker.py` is disabled by default, has a separate queue role, leases, retries and bounded jobs. Its current backend is synthetic. | Approve a pinned production model and reindex strategy, capacity, resource caps, queue monitoring and operational recovery. Never route the synthetic backend to real data. |

Proposed sanitized configuration shape (values are examples, not credentials):

```text
MATRIX_ISSUER=https://issuer.example.test
MATRIX_RESOURCE=https://matrix.example.test/mcp
MATRIX_NODE_UPSTREAM=private Matrix-only listener
MATRIX_AUTH_DB_ROLE=dedicated auth reader
MATRIX_APP_DB_ROLE=dedicated RLS runtime
MATRIX_WORKER_ENABLED=false
```

Keep Node, Python and the dedicated database separately configured and
supervised on the same VM. n8n is the doorway only; it must not hold an
unscoped database role or silently become the memory engine. Keep credentials
outside Git and logs. No values above indicate a real route or installed role.

## Public model and reindex decision

The focal GitHub Actions job downloads only the fixed public `Supabase/gte-small`
ONNX, tokenizer and config files by full revision and exact size/SHA-256,
then uses locked `@huggingface/transformers` with `mean` pooling and
normalization. Query and stored synthetic memories use the same function and
PostgreSQL 16/pgvector 0.8.7. It probes Spanish identical text, a related
phrase and an unrelated phrase through the versioned `matrix_recall` SQL.
The source model card says the model was trained for English, so Spanish
paraphrase quality is measured as a limitation, not assumed. This job does not
prove parity with the hosted `Supabase.ai.Session('gte-small')` runtime or
replace the disabled synthetic Python worker.

The follow-up focal profile `repository_pinned_dev` is **off by default** and
requires the disposable CI guard. Only its synthetic CI script applies
`0008_pinned_dev_embedding.sql`; the normal reconstruction remains at `0007`.
`remember` enqueues memory input; `search` enqueues a query input per owner;
the Python worker verifies all six file pins and calls a local Node ONNX
subprocess with network model loading disabled. SQL completion writes vectors
only while owner, input hash and lease token match. A changed input leaves an
old job stale, and a query or memory awaiting the queue yields an explicit
Spanish FTS fallback. The test exercises the MCP handler with synthetic
identities and actual PostgreSQL RLS. Its token verifier is a fixture, so this
does not add evidence for a real IdP. It does not insert test vectors directly.
Memory and query vectors are marked with the same full model revision. The
handler uses ready vectors of that revision and owner; pending rows participate
only through FTS and return `coverage: partial` with a pending count. A
non-null incompatible/stale vector causes text fallback rather than mixing
spaces. If the query vector or every compatible memory vector is absent, it
also falls back to text. The generation check and recall share a repeatable-read
snapshot; an expired query cache entry is requeued. The narrow DEV query cache
is not a production reindex manager.

The fixed synthetic Spanish probe in `tests/gte-small-spanish-eval.json`
declares relevance before the run and prints lexical and hybrid top three for
paraphrase, operations, negation, a date and long input. These are observations
from a tiny fictional corpus, not an accuracy estimate. The local model helper
truncates at **512 tokens**; long input can omit later evidence. [Supabase's
published model guide](https://supabase.com/docs/guides/functions/ai-models)
describes `gte-small` as English-focused, so Spanish ranking and negation need
separate review before any real use. The focal test also delays a new A memory,
keeps B at full coverage, injects one controlled inference failure in the CI
worker, advances only the disposable queue clock, and checks one successful
retry without a duplicate job.

If hosted output references remain unavailable, request a **separate approved
embedding space**, not an in-place mixed vector index: pin model/runtime and
input recipe; generate all authorized memory and query-cache embeddings in
isolated staging under the same revision; verify owner partitioning, dimensions,
normalization, ranking, queue retry/stale-input behavior and capacity; keep
old vectors until a reviewed atomic read switch. For real content this is a
MATRIX-5 decision after source authorization and the recovery gate. A rollback
switches the Matrix read generation and worker artifact together; any writes
after a switch require a reconciled return plan. No reindexing runs in this DEV
test.

## Return and MATRIX-5 handoff

Pin the previous Matrix artifact and sanitized configuration before any
installation. If the isolated Matrix process fails, stop its traffic at the
Matrix-only route, stop only its worker, restore the previous artifact, and
check health, OAuth revocation, RLS and queue idempotency. Other n8n routes and
shared PostgreSQL databases stay untouched. A database schema/data return
requires a separately reviewed recovery procedure; there is no DEV backup.

MATRIX-5 can begin only after David's GO: approve real IdP/route and dedicated
database access; verify encrypted off-host Matrix backup and isolated restore;
verify real transport and account onboarding; approve scoped pilot and rollback
window; then decide cutover separately. MATRIX-4 evidence alone cannot open a
real account, pilot, route, merge or cutover.
