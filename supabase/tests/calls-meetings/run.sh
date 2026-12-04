#!/usr/bin/env bash
# The Calls & Meetings migration's database tests (20271210103000_calls_and_meetings.sql) on a local Postgres 16.
# Usage: PSQL="psql -h /tmp/pgcm -p 54341 -U postgres" supabase/tests/calls-meetings/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
PSQL=${PSQL:-psql}
DB=${DB:-calls_meetings}
T=supabase/tests/calls-meetings
M=supabase/migrations/20271210103000_calls_and_meetings.sql
J=supabase/migrations/20271210103100_calls_and_meetings_schedule.sql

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
apply "$M" "$J"
apply "$M" "$J"   # twice: both migrations are idempotent
run $T/scenario.sql
