#!/usr/bin/env python3
"""
Re-signs the Storage links stored in database rows after the backend move.

A few rows keep a full signed Storage URL instead of a bucket path: voice-note
and sound attachments in public.messages.attachments (jsonb) and
public.chat_sounds.media_url. Those URLs name the old project's host and carry
its token, so they stop working once the old project is gone. This signs the
same file on the new project, for the time the old link still had left (at
least a day), and swaps the URL in place.

Runs after copy-files (the file must already be in the new project; signing a
missing file fails the run before anything is written). All updates go in one
transaction with triggers off (session_replication_role = replica, as the
restore does), so updated_at, message history and audit rows are untouched.
Idempotent: a second run finds nothing on the old host.

Logs counts only: URLs carry client ids and tokens.

Env: NEW_DB, SB_TOKEN, REF, PSQL, OLD_HOST (default: the Lovable Cloud project), DRY_RUN=1.
"""
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

NEW_DB = os.environ["NEW_DB"]
SB_TOKEN = os.environ["SB_TOKEN"]
REF = os.environ["REF"]
PSQL = os.environ.get("PSQL", "psql")
OLD_HOST = os.environ.get("OLD_HOST", "ojrsinmwkqfuukfmtryx.supabase.co")
DRY_RUN = os.environ.get("DRY_RUN") == "1"
NEW_BASE = f"https://{REF}.supabase.co/storage/v1"
MGMT = "https://api.supabase.com"
UA = "jfeffect-backend-move/1 (+https://github.com/Jared-James-Fit/jfeffect-command-center)"
MIN_S = 86400
URL_RE = re.compile(r"https://" + re.escape(OLD_HOST) + r"/storage/v1/object/(sign|public)/([^\"\s?]+)(\?[^\"\s]*)?")


def sql(query, *, json_out=False):
    out = subprocess.run(
        [PSQL, NEW_DB, "-X", "-v", "ON_ERROR_STOP=1", "-At", "-c", query],
        check=True, capture_output=True, text=True,
    ).stdout.strip()
    return json.loads(out or "null") if json_out else out


def api(method, url, *, token, body=None):
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode())
    req.add_header("User-Agent", UA)
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"null")


def seconds_left(query):
    """Time the old link had left, from its token's exp (not verified: only used as a lifetime)."""
    tok = urllib.parse.parse_qs((query or "?")[1:]).get("token", [""])[0]
    try:
        payload = tok.split(".")[1]
        exp = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["exp"]
        return max(MIN_S, int(exp - time.time()))
    except Exception:
        return 365 * MIN_S


def lit(s):
    if "$u$" in s:
        sys.exit("::error::unexpected text in a URL")
    return f"$u${s}$u$"


keys = api("GET", f"{MGMT}/v1/projects/{REF}/api-keys?reveal=true", token=SB_TOKEN)
service = next((k["api_key"] for k in keys if k.get("name") == "service_role" and k.get("api_key")), None) \
    or next((k["api_key"] for k in keys if k.get("type") == "secret" and k.get("api_key")), None)
if not service:
    sys.exit("::error::no service key returned for the new project")
print(f"::add-mask::{service}", flush=True)

like = f"%{OLD_HOST}%"
rows = sql(f"""select coalesce(json_agg(r), '[]') from (
  select 'messages' t, id::text, attachments::text v from public.messages where attachments::text like {lit(like)}
  union all
  select 'chat_sounds', id::text, media_url from public.chat_sounds where media_url like {lit(like)}) r""", json_out=True)
print(f"Rows naming the old host: messages {sum(r['t'] == 'messages' for r in rows)}, "
      f"chat_sounds {sum(r['t'] == 'chat_sounds' for r in rows)}", flush=True)
if not rows:
    print("Nothing to re-sign.")
    sys.exit(0)

new_url = {}
for r in rows:
    for m in URL_RE.finditer(r["v"]):
        old = m.group(0)
        if old in new_url:
            continue
        kind, obj = m.group(1), m.group(2)
        bucket, _, path = urllib.parse.unquote(obj).partition("/")
        if kind == "public":
            new_url[old] = f"{NEW_BASE}/object/public/{obj}"
            continue
        enc = "/".join(urllib.parse.quote(p, safe="") for p in path.split("/"))
        signed = api("POST", f"{NEW_BASE}/object/sign/{urllib.parse.quote(bucket, safe='')}/{enc}",
                     token=service, body={"expiresIn": seconds_left(m.group(3))})
        rel = signed.get("signedURL") or signed.get("signedUrl")
        if not rel:
            sys.exit("::error::the new project would not sign one of the files (not copied yet?)")
        new_url[old] = NEW_BASE + rel
print(f"Links signed on the new project: {len(new_url)}", flush=True)

stmts = []
for r in rows:
    v = r["v"]
    for old, new in new_url.items():
        v = v.replace(old, new)
    if OLD_HOST in v:
        sys.exit("::error::a row names the old host in a form this script doesn't know; nothing changed")
    if r["t"] == "messages":
        stmts.append(f"update public.messages set attachments = {lit(v)}::jsonb where id = '{r['id']}'::uuid;")
    else:
        stmts.append(f"update public.chat_sounds set media_url = {lit(v)} where id = '{r['id']}'::uuid;")

if DRY_RUN:
    print(f"DRY_RUN: would update {len(stmts)} rows.")
    sys.exit(0)

sql("begin; set local session_replication_role = replica; " + " ".join(stmts) + " commit;")
left = sql(f"""select (select count(*) from public.messages where attachments::text like {lit(like)})
  + (select count(*) from public.chat_sounds where media_url like {lit(like)})""")
print(f"Updated {len(stmts)} rows; rows still naming the old host: {left}")
if left != "0":
    sys.exit(1)
