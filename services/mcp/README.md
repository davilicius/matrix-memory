# MATRIX-4 identity foundation

This directory holds an isolated first implementation slice for the proposed
self-hosted profile. `oauth-verifier.mjs` verifies a signed access token against
a configured HTTPS issuer and resource audience, requiring subject, client and
session claims. The discovery document may name a JWKS endpoint only on the
issuer's origin. `identity.mjs` maps a verified (issuer, subject, session,
client) tuple to a preprovisioned internal owner and active application role.
There is no automatic enrollment, email based mapping or client supplied owner.

The files are **not yet an MCP server**. The existing Supabase Deno server and
its database backend remain unchanged. The SQL migration creates only the
private identity tables for a fresh, dedicated database; it does not contain
the memory schema, queue, workers, provisioning path or deployment roles.
Installers must grant `USAGE` on `matrix_auth` and `SELECT` on its three tables
only to a dedicated authorization role. Its connection must not be shared with
the memory runtime role. An IdP integration must keep session activity in sync
with revocation; the verifier alone does not establish real time revocation.

Run `node --test services/mcp/*.test.mjs` for synthetic token and mapping tests.
No service or database is changed by these tests. A deployable candidate still
requires a verified baseline, RLS and per request context for all eight tools,
the worker and queue, OAuth routing, backup and restore, load and rollback
evidence. Do not use this directory as a production configuration.
