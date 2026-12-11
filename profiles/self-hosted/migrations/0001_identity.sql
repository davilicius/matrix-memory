-- Execute only in a dedicated Matrix database, as its migration owner.
-- This migration contains no real principals, sessions, grants or credentials.
create schema if not exists matrix_auth;
revoke all on schema matrix_auth from public;

create table if not exists matrix_auth.principals (
  id uuid primary key default gen_random_uuid(),
  issuer text not null check (issuer like 'https://%'),
  subject text not null check (length(subject) between 1 and 512),
  owner_id uuid not null unique default gen_random_uuid(),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (issuer, subject)
);

create table if not exists matrix_auth.sessions (
  principal_id uuid not null references matrix_auth.principals(id) on delete cascade,
  session_id text not null check (length(session_id) between 1 and 512),
  active boolean not null default false,
  expires_at timestamptz,
  primary key (principal_id, session_id)
);

create table if not exists matrix_auth.grants (
  owner_id uuid not null references matrix_auth.principals(owner_id) on delete cascade,
  client_id text not null check (length(client_id) between 1 and 512),
  role text not null check (role in ('reader', 'writer', 'manager')),
  active boolean not null default false,
  primary key (owner_id, client_id)
);

create index if not exists matrix_auth_active_sessions_expiry
  on matrix_auth.sessions(expires_at) where active;

revoke all on all tables in schema matrix_auth from public;
-- These private tables use schema/table ACLs; memory tables require RLS.
-- Grant SELECT only to a dedicated authorization role during installation.
-- Provisioning must use a separate administrative path and is never implicit.
