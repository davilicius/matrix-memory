-- Dedicated Matrix PostgreSQL instance only. Run as matrix_owner after 0008.
-- A unique digest survives Matrix process restarts; no bearer/proof is stored.
create schema if not exists matrix_bridge;
revoke all on schema matrix_bridge from public;
create table if not exists matrix_bridge.proof_nonces (
  proof_sha256 text primary key check (length(proof_sha256) = 43),
  expires_at timestamptz not null
);
create index if not exists matrix_bridge_proof_expiry on matrix_bridge.proof_nonces(expires_at);
revoke all on all tables in schema matrix_bridge from public;
grant usage on schema matrix_bridge to matrix_replay_writer;
grant select, insert, delete on matrix_bridge.proof_nonces to matrix_replay_writer;
