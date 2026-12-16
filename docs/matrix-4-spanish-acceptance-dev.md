# MATRIX-4 Spanish semantic acceptance, disposable DEV

This is a source and test record for the draft PR. It does not certify hosted
model equivalence, general Spanish relevance, or a real route.

## Versioned sources and the remembered prefix

| Area | Active source | What remains in this DEV candidate |
|---|---|---|
| Normal MCP route | `main` `8042cf61d36f1df3e953a03a540f73e20d90e209`, including PR #10 merge `c4870f7d26fdd1d5a23f25b012cd129d1633d492`; `supabase/functions/matrix-mcp/db.ts` | `search` calls semantic recall first, then labels text fallback only when the queue is unavailable. `resolve_current` consumes `search` results. |
| Spanish FTS | `supabase/migrations/20261021215133_server_recall_owner_scope.sql`, projected in `profiles/self-hosted/migrations/0007_portable_recall.sql` | `websearch_to_tsquery('spanish', ...)` and weighted FTS fields. No query prefix. |
| Orthography | PR #10, `supabase/functions/matrix-mcp/spelling.ts` and `spelling-db.ts` | Separate bounded evidence; it does not rewrite the query or enter RRF. |
| Semantic vectors and hybrid fusion | `0007_portable_recall.sql`; pinned DEV queue/model in `0008_pinned_dev_embedding.sql`, `db.ts`, `services/embeddings/worker.py` | pgvector cosine plus Spanish FTS through the versioned RRF weights. Same model revision, owner, input hash and snapshot guards. ONNX is the public pinned model, not a proved hosted equivalent. |
| Query/passage prefixes | Historical experiment `7aff0366a2328a68ed920d8d9ba08abffb3e16f7`, `tools/retrieval_eval/models.json` and `evaluate.py` | `query: ` and `passage: ` belong to **multilingual E5** in an unmerged shadow evaluation. The GTE entry explicitly has empty prefixes. No prefix was added to the active or DEV GTE path. |

The candidate profile is the existing `repository_pinned_dev` handler and
backend, with the eight MCP operations, per-request synthetic identity lookup,
separate app/auth/worker roles and PostgreSQL RLS. `search` uses ready semantic
vectors in the nominal handler path, including `resolve_current` because it
calls `search`. It is guarded to disposable CI, off by default, and does not
configure the installed Node server or worker. A query or index without a
compatible ready vector gives labelled `text_fallback`. Ranking disagreement
never silently switches to text.

The candidate's **language profile is `es`**. Its embedding space is the
disposable DEV database's `vector(384)` column and query cache, labelled by
the exact stored model string
`Supabase/gte-small@93b36ff09519291b77d6000d2e86bd8565378086`.
The input recipe is `title`, `summary`, `content`, `place_text` joined with two
newlines for memory, and the original query text for queries. The pinned
runtime uses local ONNX FP32, tokenizer files checked by size/SHA-256, mean
pooling, L2 normalization and explicit truncation at 512 tokens; GTE uses no
query or passage prefix. Recall uses pgvector cosine, Spanish FTS, the
versioned RRF weights and separate spelling evidence. Owner, model revision
and input hash are checked before using a vector. The language label does not
make the English-focused model Spanish-trained. A future language or recipe
change requires a separately labelled and indexed embedding generation; this
profile does not switch languages or search across them.

`resolve_current` now keeps an explicitly contradicted active memory in
`needs_review` with `currentness: conflicted_candidate`; it does not place that
memory in `current_candidates`. `conflicts` retains both references. This is
an evidence classification, not an inference that a sentence is negated.
Unlinked opposing claims still require source review. The response also
retains the search's `retrieval_coverage` separately from the bounded context
coverage label.

## Fixed focal comparison

`tests/matrix4-spanish-decision-dev.json` declares the fictional questions and
known targets before execution: a paraphrase without common lexical words,
opposed rules, a similar named entity, and a replaced current decision. The
test calls the PR's lexical profile and the pinned hybrid profile with the
same A account, then calls `resolve_current` on the hybrid profile. All vectors
come from the bounded Python worker and pinned local ONNX; no fixture inserts
vector values. B remains a separate owner. Top three, conflicts, currentness,
failures and queue results must be reported as observed. This corpus is small
and is not a general quality estimate. The model truncates at 512 tokens and
Supabase describes its hosted `gte-small` model as English-focused.

## Pending real gates

Compare authorized hosted reference outputs with this pinned model and a
separate topic-disjoint Spanish holdout, especially negation and entity
disambiguation. If the public model misses the minimum, propose a pinned
Spanish-capable model and reindex a separate vector space after approval;
never mix vector generations. Real IdP, TLS, route, capacity, recovery and
account validation remain outside this DEV test and require their own gates.
