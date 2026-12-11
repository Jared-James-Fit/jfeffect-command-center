#!/usr/bin/env bash
# Applies pending Drizzle migrations to the database in DB_URL, the way
# Lovable's managed runner did, with no Lovable involved:
#   1. export the live ledger (drizzle.__drizzle_migrations);
#   2. preflight.mjs checks it against the journal: no hash drift, no skipped
#      entries, and the pending queue must equal EXPECT_PENDING exactly;
#   3. APPLY=1 runs every pending file and records it (hash = sha256 of the
#      file, created_at = the journal's "when") in ONE transaction: any error
#      and nothing is kept;
#   4. preflight again: nothing may be left pending.
# Env: DB_URL, PSQL, EXPECT_PENDING (comma-separated tags, or "none"), APPLY (1 to write).
set -euo pipefail
: "${DB_URL:?}" "${EXPECT_PENDING:?EXPECT_PENDING is required (the approved tags, or none)}"
PSQL=("${PSQL:-psql}" "$DB_URL" -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
sha=$(git rev-parse HEAD)

ledger() {
  "${PSQL[@]}" -c "select json_build_object('rows', coalesce(json_agg(json_build_object('created_at', created_at::text, 'hash', hash) order by created_at), '[]'))
                   from drizzle.__drizzle_migrations" > "$work/ledger.json"
}
preflight() {
  local args=(--commit "$sha" --since "$sha" --ledger "$work/ledger.json")
  if [ "$1" != none ]; then IFS=, read -ra tags <<< "$1"; for t in "${tags[@]}"; do args+=(--expect-pending "$t"); done; fi
  node scripts/release/preflight.mjs "${args[@]}" > "$work/report.json" || { cat "$work/report.json"; return 1; }
}

ledger
echo "Ledger rows: $(python3 -c "import json;print(len(json.load(open('$work/ledger.json'))['rows']))")"
preflight "$EXPECT_PENDING"
pending=$(python3 -c "import json;print(' '.join(f\"{e['tag']}:{e['when']}:{e['sha256']}\" for e in json.load(open('$work/report.json'))['unappliedJournal']))")
echo "Pending: ${pending:-none}"
[ -n "$pending" ] || { echo "Nothing to apply."; exit 0; }
[ "${APPLY:-0}" = 1 ] || { echo "Dry run: nothing written (APPLY=1 applies)."; exit 0; }

{
  echo "BEGIN;"
  for e in $pending; do
    IFS=: read -r tag when hash <<< "$e"
    [ "$(sha256sum "drizzle/migrations/$tag.sql" | cut -d' ' -f1)" = "$hash" ] || { echo "hash changed: $tag" >&2; exit 1; }
    echo "\\echo applying $tag"
    cat "drizzle/migrations/$tag.sql"; echo
    echo "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('$hash', $when);"
  done
  echo "COMMIT;"
} > "$work/apply.sql"
t0=$(date +%s)
"${PSQL[@]}" -f "$work/apply.sql"
echo "[timing] applied in $(( $(date +%s) - t0 ))s"

ledger
preflight none
echo "Recorded; nothing left pending."
