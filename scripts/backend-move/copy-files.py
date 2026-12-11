#!/usr/bin/env python3
"""
Loads the Storage files into the new Supabase project after restore.sh has
restored the database (which brings back every file's storage.objects row,
but not the bytes).

Bytes come from the R2 backup (the nightly mirror, storage/<bucket>/<path>),
fetched through 15-minute links from the backend-export hook, so this job
never holds the R2 keys. Each download must match R2's size and MD5 before it
is uploaded; with READBACK=1 each upload is read back from the new project
and must hash the same.

Restartable: what is done is kept in backend_move.copied in the new database,
so a later run copies only what is missing (the cutover window copies just the
files added since the rehearsal). Upload is an upsert onto the restored row,
which keeps its id; owner, owner_id, user_metadata and created_at are put back
from a snapshot taken before the first upload. Bucket size and type limits are
lifted for the copy and restored after it.

Logs bucket names and counts only: paths can carry client ids.

Env: NEW_DB, SB_TOKEN, REF, APP, PSQL, ACTIONS_ID_TOKEN_REQUEST_URL/TOKEN,
READBACK (1 = verify every upload by reading it back), LIMIT (max files, for tests).
"""
import concurrent.futures
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request

NEW_DB = os.environ["NEW_DB"]
SB_TOKEN = os.environ["SB_TOKEN"]
REF = os.environ["REF"]
APP = os.environ.get("APP", "https://jfeffect.com")
PSQL = os.environ.get("PSQL", "psql")
READBACK = os.environ.get("READBACK", "1") == "1"
LIMIT = int(os.environ.get("LIMIT", "0") or 0)
BATCH = 20
WORKERS = max(1, int(os.environ.get("WORKERS", "6") or 6))  # files copied at once within a batch
STORAGE = os.environ.get("STORAGE_URL") or f"https://{REF}.supabase.co/storage/v1"
MGMT = os.environ.get("MGMT_URL", "https://api.supabase.com")
UA = "jfeffect-backend-move/1 (+https://github.com/Jared-James-Fit/jfeffect-command-center)"
EXPORT_BUCKET = r"^database_export_[0-9_]+$"
MIN_FILE_LIMIT = 500 * 1024 * 1024  # largest file today is 369 MiB

laps = []
t0 = time.time()


def lap(label, since):
    laps.append((label, round(time.time() - since)))
    print(f"[timing] {label}: {round(time.time() - since)}s", flush=True)


def sql(query, *, json_out=False):
    out = subprocess.run(
        [PSQL, NEW_DB, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c", query],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    return json.loads(out or "null") if json_out else out


def api(method, url, *, token, body=None):
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode())
    # Cloudflare's bot protection on jfeffect.com refuses Python's default User-Agent (403).
    req.add_header("User-Agent", UA)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read() or b"null")


def oidc():
    url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=jfeffect-backend-move"
    req = urllib.request.Request(url)
    req.add_header("User-Agent", UA)
    req.add_header("Authorization", "bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"])
    with urllib.request.urlopen(req, timeout=30) as r:
        tok = json.loads(r.read())["value"]
    print(f"::add-mask::{tok}", flush=True)
    return tok


def curl(args):
    return subprocess.run(["curl", "-sS", "--retry", "3", "--retry-all-errors", *args],
                           capture_output=True, text=True)


def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(8 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def enc(path):
    return "/".join(urllib.parse.quote(p, safe="") for p in path.split("/"))


# 1. The new project's service key (masked) and a file size limit that fits every file.
start = time.time()
keys = api("GET", f"{MGMT}/v1/projects/{REF}/api-keys?reveal=true", token=SB_TOKEN)
service = next((k["api_key"] for k in keys if k.get("name") == "service_role" and k.get("api_key")), None) \
    or next((k["api_key"] for k in keys if k.get("type") == "secret" and k.get("api_key")), None)
if not service:
    sys.exit("::error::no service key returned for the new project")
print(f"::add-mask::{service}", flush=True)
cfg = api("GET", f"{MGMT}/v1/projects/{REF}/config/storage", token=SB_TOKEN)
if int(cfg.get("fileSizeLimit") or 0) < MIN_FILE_LIMIT:
    api("PATCH", f"{MGMT}/v1/projects/{REF}/config/storage", token=SB_TOKEN,
        body={"fileSizeLimit": MIN_FILE_LIMIT})
    print(f"Raised the project file size limit from {cfg.get('fileSizeLimit')} to {MIN_FILE_LIMIT} bytes")

# 2. Bookkeeping schema, owner snapshot (first run only), limits lifted.
sql(f"""
create schema if not exists backend_move;
create table if not exists backend_move.copied (bucket_id text, name text, size bigint, md5 text,
  at timestamptz default now(), primary key (bucket_id, name));
create table if not exists backend_move.owners as
  select id, bucket_id, name, owner, owner_id, user_metadata, created_at from storage.objects where false;
insert into backend_move.owners
  select id, bucket_id, name, owner, owner_id, user_metadata, created_at from storage.objects o
  where not exists (select 1 from backend_move.owners s where s.bucket_id = o.bucket_id and s.name = o.name);
create table if not exists backend_move.bucket_limits as
  select id, file_size_limit, allowed_mime_types from storage.buckets where false;
insert into backend_move.bucket_limits select id, file_size_limit, allowed_mime_types from storage.buckets b
  where not exists (select 1 from backend_move.bucket_limits l where l.id = b.id);
update storage.buckets set file_size_limit = null, allowed_mime_types = null;
""")
todo = sql(f"""
select coalesce(json_agg(json_build_object('b', bucket_id, 'n', name,
  's', coalesce((metadata->>'size')::bigint, 0), 'm', coalesce(metadata->>'mimetype', 'application/octet-stream'),
  'c', coalesce(metadata->>'cacheControl', 'max-age=3600')) order by bucket_id, name), '[]')
from storage.objects o
where bucket_id !~ '{EXPORT_BUCKET}'
  and not exists (select 1 from backend_move.copied c where c.bucket_id = o.bucket_id and c.name = o.name)
""", json_out=True)
total = sql(f"select count(*) from storage.objects where bucket_id !~ '{EXPORT_BUCKET}'")
if LIMIT:
    todo = todo[:LIMIT]
print(f"Files in the restored database: {total}; still to copy: {len(todo)} "
      f"({sum(f['s'] for f in todo)} bytes)", flush=True)
lap("prepare", start)

RESTORE_LIMITS = """update storage.buckets b set file_size_limit = l.file_size_limit, allowed_mime_types = l.allowed_mime_types
  from backend_move.bucket_limits l where l.id = b.id"""

# 3. Copy, in batches of BATCH links. Bucket limits go back even if this stops early.
start = time.time()
done = failed = missing = 0
done_bytes = 0
errors = {}
work = tempfile.mkdtemp()
lock = threading.Lock()


def fail(bucket, why):
    global failed
    with lock:
        failed += 1
        errors[f"{bucket}: {why}"] = errors.get(f"{bucket}: {why}", 0) + 1


def copy_one(f, link, tmp):
    """Download from R2, check, upload, read back, record. Returns bytes copied or None."""
    print(f"::add-mask::{link['url']}", flush=True)
    r = curl(["-f", "-o", tmp, link["url"]])
    if r.returncode != 0:
        return fail(f["b"], "download failed")
    size, md5 = os.path.getsize(tmp), md5_of(tmp)
    if size != link["size"] or md5 != link["md5"]:
        return fail(f["b"], "download differs from R2")
    if size != f["s"]:
        return fail(f["b"], "R2 copy size differs from the database row")
    url = f"{STORAGE}/object/{urllib.parse.quote(f['b'], safe='')}/{enc(f['n'])}"
    r = curl(["-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-T", tmp, url,
              "-H", f"Authorization: Bearer {service}", "-H", f"apikey: {service}",
              "-H", "x-upsert: true", "-H", f"Content-Type: {f['m']}",
              "-H", f"cache-control: {f['c']}"])
    if r.stdout.strip() != "200":
        return fail(f["b"], f"upload HTTP {r.stdout.strip() or r.returncode}")
    if READBACK:
        r = curl(["-f", "-o", tmp, f"{STORAGE}/object/authenticated/{urllib.parse.quote(f['b'], safe='')}/{enc(f['n'])}",
                  "-H", f"Authorization: Bearer {service}", "-H", f"apikey: {service}"])
        if r.returncode != 0 or md5_of(tmp) != md5:
            return fail(f["b"], "read-back differs")
    sql("insert into backend_move.copied (bucket_id, name, size, md5) values ("
        + ", ".join("'" + str(v).replace("'", "''") + "'" for v in (f["b"], f["n"], size, md5))
        + ") on conflict (bucket_id, name) do update set size = excluded.size, md5 = excluded.md5, at = now()")
    return size


def run_one(job):
    f, link, slot = job
    tmp = os.path.join(work, f"f{slot}")
    try:
        return copy_one(f, link, tmp)
    finally:
        if os.path.exists(tmp):
            subprocess.run(["shred", "-u", tmp])


try:
    with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for i in range(0, len(todo), BATCH):
            batch = todo[i:i + BATCH]
            keys = [f"storage/{f['b']}/{f['n']}" for f in batch]
            links = api("POST", f"{APP}/api/public/hooks/backend-export", token=oidc(), body={"files": keys})
            if links.get("error"):
                sys.exit(f"::error::backend-export refused the batch: {links['error']}")
            by_key = {l["key"]: l for l in links["links"]}
            jobs = []
            for slot, (f, key) in enumerate(zip(batch, keys)):
                link = by_key.get(key)
                if not link:
                    missing += 1
                    fail(f["b"], "not in the R2 backup")
                    continue
                jobs.append((f, link, slot))
            for size in pool.map(run_one, jobs):
                if size is not None:
                    done += 1
                    done_bytes += size
            print(f"  {min(i + BATCH, len(todo))}/{len(todo)} done, {failed} failed, {done_bytes} bytes", flush=True)
finally:
    sql(RESTORE_LIMITS)
os.rmdir(work)
lap("copy" + (" with read-back" if READBACK else ""), start)

# 4. Owners and limits back; checks.
start = time.time()
restored = sql("""
with u as (
  update storage.objects o set owner = s.owner, owner_id = s.owner_id,
    user_metadata = s.user_metadata, created_at = s.created_at
  from backend_move.owners s where s.bucket_id = o.bucket_id and s.name = o.name
    and (o.owner is distinct from s.owner or o.owner_id is distinct from s.owner_id
      or o.user_metadata is distinct from s.user_metadata or o.created_at is distinct from s.created_at)
  returning 1) select count(*) from u;
""").splitlines()[-1]
check = sql(f"""
select json_build_object(
  'files', (select count(*) from storage.objects where bucket_id !~ '{EXPORT_BUCKET}'),
  'copied', (select count(*) from backend_move.copied c join storage.objects o using (bucket_id, name)),
  'size_mismatch', (select count(*) from backend_move.copied c join storage.objects o using (bucket_id, name)
     where (o.metadata->>'size')::bigint is distinct from c.size),
  'id_changed', (select count(*) from backend_move.owners s join storage.objects o using (bucket_id, name) where o.id <> s.id),
  'owner_differs', (select count(*) from backend_move.owners s join storage.objects o using (bucket_id, name)
     where o.owner_id is distinct from s.owner_id or o.owner is distinct from s.owner),
  'per_bucket', (select json_object_agg(bucket_id, n) from (select o.bucket_id, count(*) n from storage.objects o
     where bucket_id !~ '{EXPORT_BUCKET}' and not exists (select 1 from backend_move.copied c
       where c.bucket_id = o.bucket_id and c.name = o.name) group by 1) x))
""", json_out=True)
lap("owners, limits, checks", start)

print(f"Copied this run: {done} files, {done_bytes} bytes; failed {failed} (not in R2: {missing}); "
      f"owner fields put back on {restored} rows")
for e, n in sorted(errors.items()):
    print(f"  FAIL {e} x{n}")
print("Check: " + json.dumps(check))
print("[timing] total: " + str(round(time.time() - t0)) + "s")
ok = (check["copied"] == check["files"] and not check["size_mismatch"] and not check["id_changed"]
      and not check["owner_differs"] and failed == 0)
print("FILES " + ("VERIFIED: every file is in the new project and matches the R2 backup" if ok else "NOT COMPLETE"))
sys.exit(0 if ok else 1)
