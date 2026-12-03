# Matrix MCP and database contracts

MCP 1.8.0 exposes up to eight tools. Discover their deployment-specific names. Reader applications can use `search`, `resolve_current`, `fetch`, `related`, `list_recent` and `status`. Writers can also use `remember`. Managers can additionally use `supersede`. OAuth binds the owner. For MCP writes, supply the fields below with a `source` object and omit `source_id` and `owner_id`.

## Database reference for the study profile

- Schema version: `1.2`
- Write RPC: `public.matrix_remember(jsonb)`
- Semantic retrieval RPC: `public.matrix_semantic_recall(jsonb)`
- Canonical retrieval RPC: `public.matrix_recall(jsonb)`
- Diagnostic primitives: `public.recall_memories(...)`, `public.memory_context(...)`
- Embedding model: `Supabase/gte-small`, 384 dimensions
- Embedding mode: asynchronous queue
- Idempotency: `event_key`, unique per owner

Required database RPC write fields:

`event_key`, `memory_type`, `title`, `content` and either `source` or `source_id`.

Allowed memory types:

`episode`, `fact`, `decision`, `intention`, `project`, `reflection`,
`preference`, `procedure`, `identity`, `hypothesis`.

Allowed truth states:

`reported`, `verified`, `inferred`, `disputed`, `unknown`.

The deployment-specific project ID, owner ID, URLs and secrets belong in runtime configuration, never in this skill.
