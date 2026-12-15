# Workers de embeddings Matrix

El servicio local `worker-service.py` reutiliza la cola y la inferencia ONNX
fijada, bajo la unidad manual `matrix4-worker.service`. Su contrato persistente
es `0011_pinned_local_embedding.sql`; `0008_pinned_dev_embedding.sql` permanece
sólo en CI. Ver [evidencia del punto 5](../../docs/matrix-4-point5-local-hybrid.md).

## Worker sintético desechable

`worker.py` is disabled by `profiles/self-hosted/worker.example.toml` and has
no real-model mode. Its only entry point requires `--synthetic-dev`, a
`matrix4-vector-*` container name, and `GITHUB_ACTIONS=true`. The CI containers
compare PostgreSQL 16 + pgvector 0.8.7 and 0.8.2, each pinned by digest, with no network and no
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
assertion. The versioned source identifies that model name and 384 dimensions
but does not contain an approved artifact revision, weight checksum or
tokenizer/runtime pin. Before any real-model mode, a separate reviewed
manifest must fix artifact source/revision/checksums, tokenizer, pooling,
normalization, runtime version and comparison vectors. No real-model mode or
download is added here. MCP's DEV lexical search explicitly excludes these
synthetic vectors from semantic ranking.
