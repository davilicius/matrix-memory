-- Fresh, dedicated database bootstrap only. Never apply to an installed cluster.
-- Database creation and CONNECT grants are an explicit separate installation step.
create role matrix_owner nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_app_runtime nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_auth_reader nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_embedding_worker nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_replay_writer nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
