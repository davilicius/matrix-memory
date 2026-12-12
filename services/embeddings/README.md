# Disposable synthetic embedding worker

`worker.py` is disabled by `profiles/self-hosted/worker.example.toml` and has
no real-model mode. Its only entry point requires `--synthetic-dev`, a
`matrix4-vector-*` container name, and `GITHUB_ACTIONS=true`. The CI container
has PostgreSQL 16 + pgvector 0.8.7 pinned by digest, no network and no
published port. Login identities in it are synthetic; `matrix_owner` remains
NOLOGIN. No database URI, password, OAuth credential or model weight is
embedded in this source.

One worker run processes at most 50 jobs, sequentially. It claims a bounded
lease through `matrix_jobs.claim_one`, reads only the claimed owner under
transaction-local RLS context, checks the current input hash, and generates
a deterministic 384-dimensional one-hot vector. The DEV-only
`matrix_jobs.complete_synthetic` function locks the job, validates token and
lease, writes only when owner/resource/hash still match, and marks the job
done in the same transaction. Stale inputs are acknowledged without writing;
errors release the job to the queue's bounded retry/backoff path. Expired
leases can be reclaimed; five attempts end in `dead`.

This is a functional queue/worker test. The one-hot vector is **not** a
semantic embedding and is not compatible with `Supabase/gte-small` by
assertion. A real model requires separately reviewed, pinned artifacts,
tokenization, pooling, normalization and comparison tests before any use.
The historical SQL RPCs and eight MCP tools are outside this worker test.
