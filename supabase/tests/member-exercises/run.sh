#!/usr/bin/env bash
# Database tests for My exercises on a local Postgres 16, along both paths a database
# can take to 0062: production's (0059_coach_exercises, then 0059_custom_exercises on
# top, with rows made under it) and a fresh one (0059_coach_exercises only).
# Usage: PSQL="psql -h /tmp/pgce -p 54339 -U postgres" supabase/tests/member-exercises/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
PSQL=${PSQL:-psql}
T=supabase/tests/member-exercises
M=drizzle/migrations

run() {
  local out
  if ! out=$($PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -t -f "$1" 2>&1); then
    echo "$out" | grep -E "ok:|ASSERT|ERROR" || echo "$out"
    echo "FAILED in $1 ($DB)" >&2
    exit 1
  fi
  echo "$out" | grep -E "ok:|passed" || true
}
migrate() {
  PGOPTIONS='-c client_min_messages=warning' $PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -t -f "$1" >/dev/null
}
fresh() { $PSQL -q -c "drop database if exists $DB" -c "create database $DB"; run $T/schema.sql; migrate $M/0059_coach_exercises.sql; }

echo "== production's path"
DB=member_exercises_prod; fresh
migrate $M/0059_custom_exercises.sql
run $T/layered-rows.sql
migrate $M/0062_member_exercises.sql
migrate $M/0062_member_exercises.sql   # twice: idempotent
run $T/one-model.sql
run $T/scenario.sql

echo "== a fresh database"
DB=member_exercises_fresh; fresh
migrate $M/0062_member_exercises.sql
run $T/one-model.sql
run $T/scenario.sql
