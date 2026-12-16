-- Apply only to the dedicated matrix database after 0011. Peer mapping in the
-- dedicated cluster binds this LOGIN to the non-root matrix_worker OS account.
create role matrix_worker_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant matrix_embedding_worker to matrix_worker_login;
grant connect on database matrix to matrix_worker_login;
