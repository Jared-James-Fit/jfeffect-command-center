#!/usr/bin/env python3
"""Build the SQL that merges rows from a later Lovable export into the live database.

Usage: merge-delta.py DATA_SQL OUT_SQL CUTOVER_ISO MODE
  DATA_SQL     `pg_restore -a -n public -f -` of the later export (COPY blocks)
  OUT_SQL      script to run in ONE transaction against the live database
  CUTOVER_ISO  when production moved to the new database (rows changed after it win)
  MODE         plan (ends in ROLLBACK) or apply (ends in COMMIT)

The script never deletes and never overwrites a row the live app changed after
the cutover. Per table, with a primary key:
  - rows the live database lacks are inserted (ON CONFLICT DO NOTHING);
  - rows in both are updated only when the table has updated_at, the export's is
    newer, and the live row was last changed before the cutover;
  - everything else is counted and left alone.
Triggers and foreign-key triggers are off (session_replication_role = replica),
so a merge sends no notification and runs no workflow. Sequences are moved past
the merged ids. Output: counts per table only, never row contents.
"""
import re
import sys

src, out, cutover, mode = sys.argv[1:5]
assert mode in ("plan", "apply"), mode
assert re.fullmatch(r"[0-9T:+\-. Z]+", cutover), cutover

COPY = re.compile(r'^COPY public\.("?[A-Za-z0-9_]+"?) \((.*)\) FROM stdin;$')


def ident(name: str) -> str:
    return name if name.startswith('"') else f'"{name}"'


LIVEONLY = ("EXECUTE format($q$SELECT count(*) FROM public.{t} x WHERE NOT EXISTS "
            "(SELECT 1 FROM pg_temp.{tmp} m WHERE %s)$q$, pkj) INTO liveonly;")
# A gap merge's source holds only the gap, so "live rows missing from it" means nothing.
LIVEONLY_GAP = "liveonly := 0;"

tables = []
GAP = src.endswith(".tsv")  # rows read from the old database's API: "table<TAB>json" per line
with open(src, encoding="utf-8") as f, open(out + ".data", "w", encoding="utf-8") as d:
    if GAP:
        names = []
        d.write("CREATE TEMP TABLE _raw (t text, j jsonb) ON COMMIT DROP;\nCOPY _raw FROM stdin;\n")
        for line in f:
            t, _, j = line.rstrip("\n").partition("\t")
            assert re.fullmatch(r"[a-z][a-z0-9_]{0,62}", t), t
            if t not in names:
                names.append(t)
            d.write(t + "\t" + j.replace("\\", "\\\\") + "\n")
        d.write("\\.\n")
        for name in names:
            t, tmp = ident(name), '"_m_' + name + '"'
            tables.append((t, tmp, None))
            d.write(f"CREATE TEMP TABLE {tmp} (LIKE public.{t}) ON COMMIT DROP;\n")
            d.write(f"INSERT INTO pg_temp.{tmp} SELECT (jsonb_populate_record(NULL::pg_temp.{tmp}, j)).* FROM _raw WHERE t = '{name}';\n")
    copying = False
    for line in ([] if GAP else f):
        if not copying:
            m = COPY.match(line.rstrip("\n"))
            if m:
                t, cols = ident(m.group(1)), m.group(2)
                tmp = '"_m_' + t.strip('"') + '"'
                tables.append((t, tmp, cols))
                d.write(f"CREATE TEMP TABLE {tmp} (LIKE public.{t}) ON COMMIT DROP;\n")
                d.write(f"COPY pg_temp.{tmp} ({cols}) FROM stdin;\n")
                copying = True
            continue
        d.write(line)
        if line.rstrip("\n") == "\\.":
            copying = False

with open(out, "w", encoding="utf-8") as o:
    o.write("\\set ON_ERROR_STOP 1\n")
    o.write("SET statement_timeout = 0;\nSET lock_timeout = '30s';\nSET client_min_messages = warning;\n")
    o.write("BEGIN;\n")
    o.write(f"SET LOCAL jf.merge_mode = '{mode}';\n")
    o.write("SET session_replication_role = replica;\n")
    o.write(f"\\i {out}.data\n")
    o.write("CREATE TEMP TABLE _merge_report (t text, inserted bigint, updated bigint, kept_live bigint, differs_no_stamp bigint, live_only bigint) ON COMMIT DROP;\n")
    for t, tmp, cols in tables:
        lit = t.strip('"').replace("'", "''")
        o.write(f"""
DO $m$
DECLARE
  pk text[]; pkj text; cl text; mcl text; xcl text; ucl text; umcl text; has_upd boolean; ins bigint := 0; upd bigint := 0;
  kept bigint := 0; nostamp bigint := 0; liveonly bigint := 0;
BEGIN
  SELECT array_agg(quote_ident(a.attname) ORDER BY a.attnum) INTO pk
    FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
   WHERE i.indrelid = 'public.{t}'::regclass AND i.indisprimary;
  IF pk IS NULL THEN
    INSERT INTO _merge_report VALUES ('{lit} (no primary key: skipped)', 0, 0, 0, 0, 0);
    RETURN;
  END IF;
  SELECT string_agg(format('x.%s = m.%s', c, c), ' AND ') INTO pkj FROM unnest(pk) c;
{"  cl := '" + cols.replace("'", "''") + "';" if cols is not None else "  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO cl FROM pg_attribute WHERE attrelid = 'public." + t + "'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';"}
  SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.{t}'::regclass
                  AND attname = 'updated_at' AND NOT attisdropped) INTO has_upd;
  mcl := regexp_replace(cl, '([^, ]+)', 'm.\\1', 'g');
  -- GENERATED ALWAYS identity columns can't be SET; the primary key match already makes them equal.
  SELECT string_agg(c, ', ') INTO ucl FROM unnest(string_to_array(cl, ', ')) c
   WHERE NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.{t}'::regclass
                      AND quote_ident(attname) = c AND attidentity = 'a');
  umcl := regexp_replace(ucl, '([^, ]+)', 'm.\\1', 'g');
  xcl := regexp_replace(cl, '([^, ]+)', 'x.\\1', 'g');
  IF has_upd THEN
    EXECUTE format($q$SELECT count(*) FROM public.{t} x JOIN pg_temp.{tmp} m ON %s
                      WHERE m.updated_at > x.updated_at AND x.updated_at >= %L$q$, pkj, '{cutover}') INTO kept;
    EXECUTE format($q$WITH u AS (UPDATE public.{t} x SET (%s) = ROW(%s) FROM pg_temp.{tmp} m
                      WHERE %s AND m.updated_at > x.updated_at AND x.updated_at < %L RETURNING 1)
                      SELECT count(*) FROM u$q$, ucl, umcl, pkj, '{cutover}') INTO upd;
  ELSE
    EXECUTE format($q$SELECT count(*) FROM public.{t} x JOIN pg_temp.{tmp} m ON %s
                      WHERE ROW(%s)::text IS DISTINCT FROM ROW(%s)::text$q$, pkj, xcl, mcl) INTO nostamp;
  END IF;
  EXECUTE format($q$WITH i AS (INSERT INTO public.{t} (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM pg_temp.{tmp} m
                    WHERE NOT EXISTS (SELECT 1 FROM public.{t} x WHERE %s) ON CONFLICT DO NOTHING RETURNING 1)
                    SELECT count(*) FROM i$q$, cl, mcl, pkj) INTO ins;
  {LIVEONLY_GAP if cols is None else LIVEONLY.format(t=t, tmp=tmp)}
  INSERT INTO _merge_report VALUES ('{lit}', ins, upd, kept, nostamp, liveonly);
END
$m$;
""")
    # Serial/identity columns: move each sequence past the largest id now present.
    # setval is not undone by ROLLBACK, so a plan only counts what would move.
    o.write("CREATE TEMP TABLE _merge_seq (seq text) ON COMMIT DROP;\n")
    o.write("""
DO $s$
DECLARE r record; mx bigint;
BEGIN
  FOR r IN SELECT s.oid::regclass AS seq, d.refobjid::regclass AS tbl, a.attname
             FROM pg_class s JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a','i')
             JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
            WHERE s.relkind = 'S' AND d.refobjid::regclass::text NOT LIKE 'pg_temp%'
              AND (SELECT relnamespace FROM pg_class WHERE oid = d.refobjid) = 'public'::regnamespace LOOP
    EXECUTE format('SELECT max(%I)::bigint FROM %s', r.attname, r.tbl) INTO mx;
    IF mx IS NOT NULL AND mx > coalesce((SELECT last_value FROM pg_sequences
         WHERE format('%I.%I', schemaname, sequencename)::regclass = r.seq), 0) THEN
      INSERT INTO _merge_seq VALUES (r.seq::text);
      IF current_setting('jf.merge_mode') = 'apply' THEN PERFORM setval(r.seq, mx); END IF;
    END IF;
  END LOOP;
END
$s$;
RESET session_replication_role;
""")
    o.write("\\echo 'table inserted updated kept_live(changed after cutover) differs_no_stamp(left as is) live_only(not in export)'\n")
    o.write("SELECT t, inserted, updated, kept_live, differs_no_stamp, live_only FROM _merge_report "
            "WHERE inserted + updated + kept_live + differs_no_stamp > 0 OR t LIKE '%no primary key%' ORDER BY inserted + updated DESC, t;\n")
    o.write("SELECT 'id counters moved past merged ids', count(*) FROM _merge_seq;\n")
    o.write("SELECT 'TOTAL', sum(inserted), sum(updated), sum(kept_live), sum(differs_no_stamp), sum(live_only) FROM _merge_report;\n")
    o.write("ROLLBACK;\n" if mode == "plan" else "COMMIT;\n")

print(f"tables with rows in the export: {len(tables)}; mode {mode}; cutover {cutover}")
