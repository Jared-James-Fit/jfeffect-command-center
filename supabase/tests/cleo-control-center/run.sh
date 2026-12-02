#!/usr/bin/env bash
# Cleo's Control Center database tests (20271206090000_cleo_control_center.sql) on a local Postgres 16.
# Usage: PSQL="psql -h /tmp/pgcleo -p 54340 -U postgres" supabase/tests/cleo-control-center/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
PSQL=${PSQL:-psql}
DB=${DB:-cleo_control}
T=supabase/tests/cleo-control-center
M=supabase/migrations/20271206090000_cleo_control_center.sql

$PSQL -q -c "drop database if exists $DB" -c "create database $DB"
run() {
  local out
  if ! out=$($PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -t -f "$1" 2>&1); then
    echo "$out" | grep -E "ok:|ASSERT|ERROR" || echo "$out"
    echo "FAILED in $1" >&2
    exit 1
  fi
  echo "$out" | grep -E "ok:|passed" || true
}
apply() { for f in "$@"; do PGOPTIONS='-c client_min_messages=warning' $PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -t -f $f >/dev/null; done; }

run $T/schema.sql
apply $M
apply $M   # twice: the migration is idempotent
run $T/scenario.sql
echo "cleo-control-center: passed"
