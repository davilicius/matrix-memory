# MATRIX-4 identity foundation

This directory holds an isolated first implementation slice for the proposed
self-hosted profile. `oauth-verifier.mjs` verifies a signed access token against
a configured HTTPS issuer and resource audience, requiring subject, client and
session claims. The discovery document may name a JWKS endpoint only on the
issuer's origin. `identity.mjs` maps a verified (issuer, subject, session,
client) tuple to a preprovisioned internal owner and active application role.
There is no automatic enrollment, email based mapping or client supplied owner.

The Node adapter now routes a verified request to a per-owner instance of the
existing eight-tool backend over one bounded PostgreSQL pool. It keeps token
verification and grant lookup separate from memory queries. The existing
Supabase Deno entry point remains unchanged. The published SQL creates only
private identity tables and an owner-restricting RLS migration to apply after
a reviewed canonical baseline; it does not contain the baseline, queue,
workers, provisioning path or deployment roles.
Installers must grant `USAGE` on `matrix_auth` and `SELECT` on its three tables
only to a dedicated authorization role. Its connection must not be shared with
the memory runtime role. An IdP integration must keep session activity in sync
with revocation; the verifier alone does not establish real time revocation.

Run `node --test services/mcp/*.test.mjs` on Node 24 for synthetic token,
mapping, MCP and RLS tests. The database is PGlite in memory. The fixture
backend intentionally implements reduced semantics: its eight-tool test
proves verified owner routing, application grants and isolation of rows,
relations, cache and history under concurrent requests; it does not certify
the real SQL functions, hybrid retrieval, embeddings or supersession contract.
PGlite serializes database work, so the test does not prove simultaneous
PostgreSQL connections or pool reuse under load.
No service or shared database is changed by these tests.

## Acceptance by phase

- **MATRIX-4** uses synthetic data only. Verify a clean rebuild from versioned
  sources without database backups, VM images or snapshots. The candidate still
  needs a verified canonical baseline, scoped runtime roles, worker and queue,
  OAuth routing and revocation, load tests and rollback evidence.
- **MATRIX-5** requires an encrypted off-host Matrix backup and an isolated
  restore test before introducing real data. Pilot approval is separate.

See the [rebuild and recovery guide](../../docs/self-hosted-recovery-gate.md).
