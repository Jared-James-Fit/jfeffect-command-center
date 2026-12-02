#!/usr/bin/env bash
# activity_feed() and the cleo_actions task columns (20271206090000_cleo_tasks_activity.sql) on a local Postgres 16.
# Usage: PSQL="psql -h /tmp/pgact -p 54341 -U postgres" supabase/tests/activity-feed/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
PSQL=${PSQL:-psql}
DB=${DB:-activity_feed}
T=supabase/tests/activity-feed
M=supabase/migrations/20271206090000_cleo_tasks_activity.sql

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
# a card from before the migration, about Sam (its client comes from its params)
$PSQL -q -d "$DB" -v ON_ERROR_STOP=1 -c "insert into cleo_actions (id, requested_by, kind, params, summary, permission, status, done_at) values ('00000000-0000-0000-0000-0000000000e0', '00000000-0000-0000-0000-0000000000ad', 'add_client_note', '{\"client_id\": \"00000000-0000-0000-0000-0000000000c1\", \"title\": \"Old\", \"body\": \"x\"}', 'Add a note', 'client', 'done', now() - interval '3 days')"
apply $M
apply $M   # twice: the migration is idempotent
run $T/scenario.sql
echo "activity-feed: all passed"
