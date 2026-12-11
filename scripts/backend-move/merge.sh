#!/usr/bin/env bash
# Merge rows from a later Lovable export into the live database (scripts/backend-move/merge-delta.py).
# MODE=plan: one transaction, counts only, ROLLBACK. MODE=apply: the same, COMMIT.
# Prints table names and counts only, never row contents.
set -euo pipefail
cd "$1"
[ -n "${NEW_DB:-}" ] || { echo "::error::NEW_SUPABASE_DB_URL is not set"; exit 1; }
case "${MODE:-}" in plan|apply) ;; *) echo "::error::MODE must be plan or apply"; exit 1 ;; esac
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
dump=$(for f in $(find . -type f); do if file -b "$f" | grep -q 'PostgreSQL custom database dump'; then echo "$f"; fi; done | head -1)
[ -n "$dump" ] || { echo "::error::no pg_dump archive found"; exit 1; }
umask 077
t0=$(date +%s)
"$PG_BIN/pg_restore" -a -n public -f data.sql "$dump"
python3 -I "$HERE/merge-delta.py" data.sql merge.sql "${CUTOVER:?}" "$MODE"
"$PG_BIN/psql" "$NEW_DB" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=terse -P pager=off -f merge.sql \
  2> err.txt || { echo "::error::merge failed and was rolled back; nothing changed"; sed -E "s/'[^']*'/'…'/g" err.txt | head -5; exit 1; }
echo "$MODE finished in $(( $(date +%s) - t0 ))s ($([ "$MODE" = apply ] && echo committed || echo rolled back: nothing changed))"
shred -u data.sql merge.sql merge.sql.data err.txt
