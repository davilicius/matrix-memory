-- Fresh dedicated database only. Apply as its bootstrap administrator.
-- No extension binaries are installed here; this fails if they are absent.
create schema extensions;
revoke all on schema extensions from public;
create extension vector with schema extensions;
create extension pg_trgm with schema extensions;
grant usage on schema extensions to matrix_owner;
grant usage on schema extensions to matrix_embedding_worker;
grant usage on schema extensions to matrix_app_runtime;
