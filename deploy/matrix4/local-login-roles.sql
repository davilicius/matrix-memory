-- Run only in the dedicated cluster after 0010_local_credentials.sql.
-- PostgreSQL peer maps must bind the dedicated OS user to these two logins;
-- do not allow TCP or a generic peer map.
create role matrix_auth_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role matrix_app_login login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant matrix_auth_reader to matrix_auth_login;
grant matrix_app_runtime to matrix_app_login;
grant connect on database matrix to matrix_auth_login, matrix_app_login;
