#!/usr/bin/env python3
"""Chooses which entries of a Lovable Cloud (Supabase) database export are
restored into a fresh Supabase project.

The new project already has Supabase's own schemas (auth, storage, realtime,
vault, cron, ...) at its own versions, so their definitions are never
replayed. What is restored:
  - every schema the app owns (public, drizzle, supabase_migrations) in full:
    tables, data, functions, policies, triggers, grants;
  - extensions (CREATE EXTENSION IF NOT EXISTS);
  - logins: every auth table's rows but auth's own bookkeeping, so user IDs,
    password hashes, identities, two-step factors and sessions carry over;
  - file records: storage.buckets / objects / prefixes rows;
  - the app's own triggers and policies on auth / storage tables (e.g. the
    new-user trigger and bucket policies) that the new project lacks.
Never restored: scheduled jobs (cron), vault secrets (encrypted with the old
project's key), realtime internals, queue contents (queues are re-created
empty), default privileges and event triggers.

Usage: restore-filter.py <toc.txt from pg_restore -l> <target.json> <out list>
Prints a names-and-counts summary; never reads row contents.
"""
import json
import sys
from collections import Counter

TYPES = sorted(
    """TABLE DATA|TABLE ATTACH|INDEX ATTACH|FK CONSTRAINT|CHECK CONSTRAINT|SEQUENCE SET|SEQUENCE OWNED BY|
ROW SECURITY|DEFAULT ACL|PUBLICATION TABLES IN SCHEMA|PUBLICATION TABLE|
EVENT TRIGGER|MATERIALIZED VIEW DATA|MATERIALIZED VIEW|FOREIGN TABLE|
TEXT SEARCH DICTIONARY|TEXT SEARCH CONFIGURATION|PROCEDURAL LANGUAGE|
LARGE OBJECT|DATABASE PROPERTIES|DEFAULT|SCHEMA|EXTENSION|TABLE|VIEW|INDEX|
CONSTRAINT|SEQUENCE|FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN|TRIGGER|POLICY|
RULE|ACL|COMMENT|PUBLICATION|COLLATION|OPERATOR|CAST""".replace("\n", "").split("|"),
    key=len,
    reverse=True,
)
MANAGED = {
    "auth", "storage", "realtime", "vault", "cron", "extensions", "graphql",
    "graphql_public", "net", "pgsodium", "pgsodium_masks", "supabase_functions",
    "pgbouncer", "pgmq", "pg_catalog", "_realtime", "_analytics", "-",
}
# pgmq's schema comes with the extension, which restore.sh creates (with the
# queues) before the restore, so the app's triggers on queue tables apply.
APP_SCHEMAS_CREATED = {"drizzle", "supabase_migrations"}
AUTH_SKIP_DATA = {"schema_migrations", "instances"}
STORAGE_DATA = {"buckets", "objects", "prefixes"}


def parse(line):
    head, rest = line.split(";", 1)
    toks = rest.strip().split(" ")
    body = " ".join(toks[2:])
    for t in TYPES:
        if body.startswith(t + " "):
            after = body[len(t) + 1 :].split(" ")
            return t, after[0], " ".join(after[1:-1]), after[-1]
    raise SystemExit(f"unknown TOC entry type: {line[:120]}")


def decide(typ, schema, name, target):
    tables, trig, pol = target["tables"], target["triggers"], target["policies"]
    if typ == "EXTENSION":
        return True, "extension (IF NOT EXISTS)"
    if typ == "SCHEMA":
        if name in target["schemas"]:
            return False, "schema exists"
        if name in APP_SCHEMAS_CREATED or name not in MANAGED:
            return True, "app schema"
        return False, "managed schema"
    if typ in ("DEFAULT ACL", "EVENT TRIGGER"):
        return False, typ.lower()
    if typ == "PUBLICATION":
        return (name not in target["publications"]), "publication"
    if typ == "COMMENT":
        if schema in MANAGED or name.startswith("EXTENSION ") or name == "SCHEMA public":
            return False, "managed comment"
        return True, "app"
    if typ == "ACL" and (schema in MANAGED or name.startswith("SCHEMA ")):
        return False, "managed grant"
    if schema not in MANAGED:
        return True, "app"
    # Supabase-managed schemas from here on.
    if typ in ("TRIGGER", "POLICY"):
        key = f"{schema}.{name}"
        have = trig if typ == "TRIGGER" else pol
        if key in have:
            return False, f"{typ.lower()} exists"
        return True, f"app {typ.lower()} on {schema}"
    if typ == "TABLE DATA":
        if f"{schema}.{name}" not in tables:
            return False, "no such table in target"
        if schema == "auth" and name not in AUTH_SKIP_DATA:
            return True, "logins"
        if schema == "storage" and name in STORAGE_DATA:
            return True, "file records"
        return False, f"{schema} data"
    if typ == "SEQUENCE SET" and schema == "auth":
        return True, "logins"
    return False, f"{schema} {typ.lower()}"


def main():
    toc_path, target_path, out_path = sys.argv[1:4]
    target = {k: (set(v) if isinstance(v, list) else v) for k, v in json.load(open(target_path)).items()}
    kept, skipped = Counter(), Counter()
    managed_kept = []
    queues = set()
    out = []
    lines = [l.rstrip("\n") for l in open(toc_path)]
    known = set(target["schemas"]) | MANAGED
    for line in lines:
        if line and not line.startswith(";"):
            typ, schema, name, _ = parse(line)
            if typ == "SCHEMA":
                known.add(name)
    for line in lines:
        if not line or line.startswith(";"):
            out.append(line)
            continue
        typ, schema, name, _owner = parse(line)
        if schema not in known:
            raise SystemExit(f"unparsed TOC entry (schema {schema!r}): {typ} ...")
        if schema == "pgmq" and typ == "TABLE" and name.startswith("q_"):
            queues.add(name[2:])
        keep, why = decide(typ, schema, name, target)
        if keep:
            kept[(typ, schema if schema in MANAGED else "app")] += 1
            if schema in MANAGED and typ != "EXTENSION":
                managed_kept.append(f"{typ} {schema}.{name}")
            out.append(line)
        else:
            skipped[why] += 1
            out.append(";" + line)
    open(out_path, "w").write("\n".join(out) + "\n")
    print("-- kept (type, schema):")
    for (t, s), n in sorted(kept.items()):
        print(f"  {n:6d}  {t} [{s}]")
    print("-- skipped (reason):")
    for why, n in skipped.most_common():
        print(f"  {n:6d}  {why}")
    print("-- kept in Supabase-managed schemas:")
    for m in sorted(managed_kept):
        print(f"  {m}")
    print("-- queues seen in the export: " + (", ".join(sorted(queues)) or "none (extension-owned)"))


if __name__ == "__main__":
    main()
