#!/bin/sh
# Runs once, when the database volume is first created (postgres image hook).
# FiberCore must NOT connect as a superuser: superusers bypass row-level
# security even when it is FORCEd, which would break tenant isolation (D11).
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v pw="$FC_DB_PASSWORD" <<'SQL'
CREATE ROLE fibercore LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pw';
CREATE DATABASE fibercore OWNER fibercore;
REVOKE ALL ON DATABASE fibercore FROM PUBLIC;
SQL
