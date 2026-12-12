#!/usr/bin/env bash
# Database tests for My exercises (0059 coach exercises + 0061 everyone) on a local Postgres 16.
# Usage: PSQL="psql -h /tmp/pgce -p 54339 -U postgres" supabase/tests/member-exercises/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
PSQL=${PSQL:-psql}
DB=${DB:-member_exercises}
T=supabase/tests/member-exercises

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
migrate() {
  # drizzle's breakpoints are comments to psql
  PGOPTIONS='-c client_min_messages=warning' $PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -t -f "$1" >/dev/null
}

run $T/schema.sql
migrate drizzle/migrations/0059_coach_exercises.sql
migrate drizzle/migrations/0061_member_exercises.sql
migrate drizzle/migrations/0061_member_exercises.sql   # twice: idempotent
run $T/scenario.sql
