#!/usr/bin/env bash
# Reports what a database export contains: format, versions, entries by type,
# which schemas carry data, and whether the key tables (logins, files, jobs,
# migrations) have data. Names and counts only, never row contents.
# Usage: inventory.sh <dir holding the export>   (PG_RESTORE overrides the binary)
set -euo pipefail
PGR=${PG_RESTORE:-pg_restore}
cd "$1"
for f in *; do
  case "$(file -b "$f")" in
    Zip*) unzip -q "$f" -d unpacked && rm -f "$f" ;;
    *tar\ archive*) mkdir -p unpacked && tar -xf "$f" -C unpacked && rm -f "$f" ;;
    gzip*) gunzip -f "$f" ;;
  esac
done
KEY_TABLES='auth.users auth.identities auth.mfa_factors auth.sessions storage.buckets storage.objects cron.job vault.secrets drizzle.__drizzle_migrations'

report_archive() { # $1: custom-format file or directory-format dir
  local toc; toc=$(mktemp)
  "$PGR" -l "$1" > "$toc"
  grep -E '^; +(Archive created at|dbname|TOC Entries|Compression|Format|Dumped from database version|Dumped by pg_dump version)' "$toc" | sed 's/^; */  /' || true
  echo "-- entries by type:"
  grep -v '^;' "$toc" | awk 'NF { t=$4; if ($5 ~ /^(DATA|SET|CONSTRAINT|ACL|VIEW|SECURITY|OWNED|TRIGGER|INDEX)$/) t=t" "$5; print t }' | sort | uniq -c | sort -rn
  echo "-- table data by schema:"
  grep -v '^;' "$toc" | awk '$4=="TABLE" && $5=="DATA" { print $6 }' | sort | uniq -c | sort -rn
  echo "-- key tables:"
  for t in $KEY_TABLES; do
    if grep -v '^;' "$toc" | awk -v s="${t%%.*}" -v n="${t#*.}" '$4=="TABLE" && $5=="DATA" && $6==s && $7==n { f=1 } END { exit !f }'; then echo "  $t: data"; else echo "  $t: NO DATA"; fi
  done
  rm -f "$toc"
}

report_sql() {
  echo "-- plain SQL: statements by kind"
  grep -Eo '^(CREATE (OR REPLACE )?[A-Z]+( [A-Z]+)?|ALTER [A-Z]+|COPY|INSERT INTO)' "$1" | sort | uniq -c | sort -rn | head -30
  echo "-- COPY / INSERT targets by schema:"
  grep -Eo '^(COPY|INSERT INTO) "?[A-Za-z_]+"?\.' "$1" | awk '{ print $NF }' | tr -d '".' | sort | uniq -c | sort -rn
  echo "-- key tables:"
  for t in $KEY_TABLES; do
    s=${t%%.*}; n=${t#*.}
    if grep -Eq "^(COPY|INSERT INTO) \"?$s\"?\.\"?$n\"?[ (]" "$1"; then echo "  $t: data"; else echo "  $t: NO DATA"; fi
  done
  grep -m2 -E '^-- Dumped (from|by)' "$1" | sed 's/^/  /' || true
}

find . -name toc.dat -printf '%h\n' | sort -u > .dirs
find . -type f ! -name .dirs | sort | while read -r f; do
  d=$(dirname "$f")
  if grep -qxF "$d" .dirs; then
    [ "$(basename "$f")" = toc.dat ] || continue
    echo "=== $d (directory-format archive)"; report_archive "$d"; continue
  fi
  echo "=== $f ($(stat -c %s "$f") bytes, $(file -b "$f" | cut -c1-50))"
  if [ "$(head -c5 "$f")" = "PGDMP" ]; then report_archive "$f"
  elif grep -qm1 -E '^(CREATE|COPY|INSERT INTO|SET )' "$f"; then report_sql "$f"
  else echo "  (not a database dump)"; fi
done
rm -f .dirs
