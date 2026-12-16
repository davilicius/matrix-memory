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

## Final combined checkout preflight (#10249)

The clean GitHub Actions checkout runs `npm ci` and
`tests/vector-baseline-ci.sh` against a fresh, networkless PostgreSQL 16
container with pgvector fixed by digest (0.8.7 default; 0.8.2 comparison).
The new **single focused** `tests/combined-dev-startup.test.mjs` starts a
synthetic HTTPS issuer and TLS edge on private Unix sockets, then calls the
Node MCP repository projection against that PostgreSQL database. It uses
separate `matrix_dev_auth` and `matrix_dev_app` LOGIN roles; the auth login
assumes `matrix_auth_reader` and the app backend assumes
`matrix_app_runtime` per transaction. `matrix_owner` remains NOLOGIN.
The two synthetic identities each call `remember` and `fetch` through the
same TLS edge, fail to fetch the other's memory, then a database session
revocation blocks A while B remains able to fetch its own row. This test
crosses the transport/database boundary; it does not retest the eight-tool
matrix or worker load. It still uses a lab TLS wrapper rather than the
installed `server.mjs` process and a synthetic issuer rather than a real IdP.

Sanitized configuration values for the runner are:

| Item | Lab value / source |
|---|---|
| Issuer | `https://synthetic.invalid`, served by a temporary Unix socket |
| MCP resource | `https://matrix.example.test/mcp`, temporary TLS socket |
| PostgreSQL | `matrix_dev` on the container's private Unix socket; TCP disabled |
| Auth/app logins | `matrix_dev_auth` / `matrix_dev_app`, created only in container |
| TLS material | New test CA/leaf, temporary files removed on exit |
| Accounts | `a` and `b` mapped to fixed synthetic owner UUIDs |

The runner stops and removes the container and socket directory on exit;
the test closes its servers/pools and deletes its TLS files. The prior
artifact `8b07e22` remains the lab return target from the preceding
preflight. On VM103 a later, separately authorized synthetic validation
would need an explicitly isolated Matrix process/socket, reviewed TLS
termination and IdP/CA configuration, checks against the dedicated Matrix
database and roles, health/auth/RLS evidence, and a return to the pinned
prior artifact without changing n8n or unrelated services. No such VM
validation, route, account enrollment or approval occurred here.

| Final area | State |
|---|---|
| Synthetic TLS/OAuth → Node MCP → PostgreSQL roles/RLS, A/B and revocation | Verified only in disposable CI |
| Previous artifact startup and bounded worker restart | Verified only in disposable CI |
| Installed TLS/IdP, VM103 service and route | Not checked |
| Hosted embedding and hybrid ranking equivalence | Not checked; pinned model/runtime and reference outputs absent |
| Real data recovery, pilot and cutover | Not checked; separate gate |

If embedding parity remains unavailable, the separately reviewed path is
the new isolated embedding space and reindex described above, with no
operation on the source under MATRIX-4.
