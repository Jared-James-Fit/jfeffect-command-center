#!/usr/bin/env python3
"""
Before wipe.sh: deletes every Storage file in the new project through the
Storage API, so the stored bytes go too (deleting storage.objects rows in SQL,
as wipe.sh does, would leave the files themselves orphaned in the backend).
Logs counts only. Env: NEW_DB, SB_TOKEN, REF, PSQL.
"""
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

NEW_DB, SB_TOKEN, REF = os.environ["NEW_DB"], os.environ["SB_TOKEN"], os.environ["REF"]
PSQL = os.environ.get("PSQL", "psql")
STORAGE = os.environ.get("STORAGE_URL") or f"https://{REF}.supabase.co/storage/v1"
MGMT = os.environ.get("MGMT_URL", "https://api.supabase.com")
UA = "jfeffect-backend-move/1 (+https://github.com/Jared-James-Fit/jfeffect-command-center)"
t0 = time.time()


def sql(q):
    out = subprocess.run([PSQL, NEW_DB, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c", q],
                         check=True, capture_output=True, text=True).stdout.strip()
    return json.loads(out or "null")


def call(method, url, token, body=None):
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode())
    # Cloudflare's bot protection on jfeffect.com refuses Python's default User-Agent (403).
    req.add_header("User-Agent", UA)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("apikey", token)
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read() or b"null")


keys = call("GET", f"{MGMT}/v1/projects/{REF}/api-keys?reveal=true", SB_TOKEN)
service = next((k["api_key"] for k in keys if k.get("name") == "service_role" and k.get("api_key")), None) \
    or next((k["api_key"] for k in keys if k.get("type") == "secret" and k.get("api_key")), None)
if not service:
    sys.exit("::error::no service key returned for the new project")
print(f"::add-mask::{service}", flush=True)

rows = sql("select coalesce(json_agg(json_build_object('b', bucket_id, 'n', name)), '[]') from storage.objects")
by_bucket = {}
for r in rows:
    by_bucket.setdefault(r["b"], []).append(r["n"])
print(f"Files to delete through the Storage API: {len(rows)} in {len(by_bucket)} buckets", flush=True)
for bucket, names in by_bucket.items():
    for i in range(0, len(names), 100):
        call("DELETE", f"{STORAGE}/object/{urllib.parse.quote(bucket, safe='')}", service,
             {"prefixes": names[i:i + 100]})
left = sql("select count(*) from storage.objects")
print(f"Storage files left after API delete: {left}")
print(f"[timing] file delete: {round(time.time() - t0)}s")
sys.exit(0 if left == 0 else 1)
