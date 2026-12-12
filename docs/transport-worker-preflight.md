# MATRIX-4 disposable transport and worker preflight

This is a synthetic DEV exercise of the PR #12 candidate, not an installation
or proof of a real IdP. CI `tests/transport-preflight.test.mjs` creates a
temporary CA and leaf certificate with OpenSSL, starts an OIDC discovery/JWKS
issuer and an HTTPS wrapper around the actual MCP handler on **Unix sockets**,
and removes the keys and sockets on exit. No TCP listener, DNS route, public
service, account or external IdP is used. The test checks CA and hostname
validation, `/healthz`, A/B owner binding, a fresh TLS request after a closed
connection, revocation of A's synthetic session, continued B access and an
untrusted CA rejection. It uses an in-memory backend, so existing PostgreSQL
RLS evidence remains separate. The installed candidate's `server.mjs` still
listens on loopback HTTP and would require an approved TLS terminator and
network/IdP design before any real installation. The prior commit
`8b07e221b2bbd82ef03078316ee29e467d62341a` is checked out separately
in CI and its handler is started under the same private transport exercise;
this is a clean lab startup of the previous artifact, not an operational
rollback.

The changed PostgreSQL 16/pgvector CI exercise creates 24 synthetic queue
jobs in the discarded container. Worker process one is bounded to 7 jobs and
exits with 17 pending; process two starts independently and must finish all
17. The gate is 24/24 ready, 24 completed queue rows with one attempt each,
one row per resource and total elapsed time at most 180 seconds. The existing
expired-lease recovery remains a separate check. These times are CI sample
times, not RTO or capacity promises. All test database roles, Unix sockets,
temporary TLS material and rows disappear with the runner/container. The
worker remains disabled by default and uses deterministic synthetic vectors.

## Planned installation and return (not executed)

1. Obtain a reviewed real IdP issuer, audience, client/session claims,
   revocation behavior, CA chain and TLS termination design. Approve any
   network route and configuration separately. Verify the dedicated database
   roles and grants with real account onboarding in its own gate.
2. Pin the exact application artifact and configuration, then install behind
   the approved HTTPS terminator. Check health and OAuth end to end before
   enabling traffic. Start the worker only after its model and queue contract
   are approved, observing lease, retries and backlog.
3. If a release fails, stop traffic to it and switch only the Matrix endpoint
   and worker artifact to the previous pinned release, keeping the database
   and other services untouched. Verify health, auth and queue idempotency.
   A schema or data rollback would need a separate reviewed plan and the
   MATRIX-5 recovery gate before real data. None of these actions occurred.

## Public model inventory and reindex alternative

The repository's versioned `matrix-embedding-worker` and
`matrix-query-embedding-worker` use `Supabase.ai.Session('gte-small')`; the
versioned schema says `Supabase/gte-small`, `vector(384)`, and the recall RPC
combines lexical and vector candidates. The public
[Supabase/gte-small model card](https://huggingface.co/Supabase/gte-small)
describes 384 dimensions, a 512-token limit, mean pooling and normalized
JavaScript examples, and says it is for English text. The public
[Supabase hybrid-search guide](https://supabase.com/docs/guides/ai/hybrid-search)
describes lexical/vector fusion by RRF and requires query and stored vectors
from the same model. These references are compatibility clues, not a pinned
revision of the hosted runtime. The repo has no authorized model weights
checksum, tokenizer/runtime pins or synthetic reference outputs tied to the
actual hosted implementation. No model was downloaded or executed here.

If parity cannot be shown, the alternative is a **new, separately approved**
embedding space: pin a model and runtime, reindex all authorized Matrix
content and query cache in isolated staging, validate dimension, owner/RLS,
worker retries and ranking on synthetic and specifically authorized samples,
then use a reviewed atomic switch with a return plan. This cannot run against
the source or with real data under MATRIX-4. The lexical DEV fallback and
synthetic worker do not establish semantic or hybrid equivalence.
