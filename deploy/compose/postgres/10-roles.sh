#!/bin/sh
# Run once by the image of PostgreSQL, on an empty data directory: the roles of docs/guides/store.md.
# The passwords are read by the database's own tool from their files and are on no command line.
set -eu
psql --set=ON_ERROR_STOP=1 --username="${POSTGRES_USER:-postgres}" --dbname=postgres <<'SQL'
\set owner_password `cat /run/secrets/owner-password`
\set service_password `cat /run/secrets/service-password`
\set backup_password `cat /run/secrets/backup-password`
CREATE ROLE ameen_app NOLOGIN;
CREATE ROLE ameen_owner LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'owner_password';
CREATE ROLE ameen_service LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'service_password' IN ROLE ameen_app;
-- Sees the rows of every tenant, for a copy that is complete, and may write none.
CREATE ROLE ameen_backup LOGIN NOSUPERUSER BYPASSRLS PASSWORD :'backup_password' IN ROLE pg_read_all_data;
CREATE DATABASE ameen OWNER ameen_owner;
REVOKE ALL ON DATABASE ameen FROM PUBLIC;
GRANT CONNECT ON DATABASE ameen TO ameen_app, ameen_backup;
\connect ameen
CREATE EXTENSION IF NOT EXISTS vector;
SQL
