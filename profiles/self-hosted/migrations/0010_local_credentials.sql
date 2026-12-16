-- Optional local backend boundary. Apply only in the dedicated Matrix DB.
-- No credential or principal is provisioned by this migration.
create table matrix_auth.backend_credentials (
  token_sha256 bytea primary key check (length(token_sha256) = 32),
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  active boolean not null default false,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (not active or revoked_at is null)
);
revoke all on matrix_auth.backend_credentials from public;
grant select on matrix_auth.backend_credentials to matrix_auth_reader;
