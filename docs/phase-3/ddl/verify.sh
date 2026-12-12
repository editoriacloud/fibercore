#!/usr/bin/env bash
# Applies the reference DDL to a fresh database as a NON-superuser owner
# (simulating cPanel / managed PostgreSQL) and runs the behavioural checks.
#
# Usage: PGHOST=localhost PGUSER=fc_owner PGPASSWORD=... PGDATABASE=fibercore_verify ./verify.sh
# The target database must exist, be empty, and be owned by PGUSER.
set -euo pipefail
cd "$(dirname "$0")"

export PGOPTIONS='-c client_min_messages=warning'
for f in $(ls [0-9][0-9][0-9]_*.sql | sort); do
  echo "applying $f"
  psql -X -q -v ON_ERROR_STOP=1 -f "$f" >/dev/null
done

echo "running verify.sql"
psql -X -q -v ON_ERROR_STOP=1 -f verify.sql
