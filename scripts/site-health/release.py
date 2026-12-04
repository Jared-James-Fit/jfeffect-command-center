#!/usr/bin/env python3
"""Compare the production web response with main and recorded release evidence."""

import datetime
import json
import os
import re
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

SITE = "https://jfeffect.com/"
SHA = re.compile(r"[0-9a-f]{40}")
FINGERPRINT = re.compile(r"[0-9a-f]{64}")
SIGNED_DEPLOYMENT = re.compile(r"(psr2\.[0-9a-f-]{36}\.[0-9]+)\.[A-Za-z0-9_-]+")


class ReleaseMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.metadata = {}

    def handle_starttag(self, tag, attributes):
        if tag == "meta":
            meta = dict(attributes)
            if meta.get("name") in {"jf-build", "jf-release-revision", "jf-release-source"}:
                self.metadata[meta["name"]] = meta.get("content") or ""


def production():
    request = urllib.request.Request(
        SITE, headers={"Cache-Control": "no-cache", "User-Agent": "jfeffect-release-verification"}
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            if response.geturl() != SITE or response.headers.get_content_type() != "text/html":
                return {"error": "Production did not serve HTML at the expected URL."}
            parser = ReleaseMetadata()
            parser.feed(response.read(4 * 1024 * 1024).decode("utf-8", errors="replace"))
            revision = parser.metadata.get("jf-release-revision", "")
            source = parser.metadata.get("jf-release-source", "")
            deployment = response.headers.get("x-deployment-id", "")
            signed = SIGNED_DEPLOYMENT.fullmatch(deployment)
            return {
                "revision": revision if SHA.fullmatch(revision) else None,
                "source": source if FINGERPRINT.fullmatch(source) else None,
                "build": parser.metadata.get("jf-build"),
                "deployment": signed.group(1) if signed else deployment or None,
                "cache_control": response.headers.get("cache-control"),
            }
    except (OSError, ValueError) as error:
        return {"error": str(error)}


def matches_main(live, main_revision, main_source):
    if live.get("revision") not in {None, main_revision}:
        return False
    # A Cloud build may come from a Git-free source archive.
    if live.get("source") and main_source:
        return live["source"] == main_source
    return live.get("revision") == main_revision


def read_record(path):
    return json.loads(path.read_text()) if path.is_file() else None


def write_record(path, record):
    path.write_text(json.dumps(record, indent=2) + "\n")


def main():
    directory = Path(os.environ["RELEASE_REPORT_DIR"])
    main_revision = os.environ["GITHUB_MAIN_REVISION"]
    main_source = os.environ.get("GITHUB_MAIN_SOURCE")
    live = production()
    published = matches_main(live, main_revision, main_source)
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    prior = read_record(directory / "prior" / "release.json") or {}
    attestation = prior.get("latest_operator_check")
    last_verified = prior.get("last_successful_production_verification")
    manual = os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
    if manual:
        lovable = os.environ.get("LOVABLE_SYNC_REVISION", "").strip()
        if lovable and not SHA.fullmatch(lovable):
            raise SystemExit("Enter the full 40-character SHA from the Lovable editor.")
        attestation = {
            "checked_at": checked_at,
            "github_main": main_revision,
            "lovable_sync": lovable or None,
            "production_revision": main_revision if published else live.get("revision"),
            "backend": os.environ.get("BACKEND_STATUS", "unknown"),
            "migrations": os.environ.get("OUTSTANDING_MIGRATIONS", "").strip() or None,
            "smoke": os.environ.get("SMOKE_STATUS", "pending"),
        }

    current = attestation and attestation["github_main"] == main_revision
    verified_checks = (
        current and published and live.get("build") not in {None, "", "dev"}
        and attestation["lovable_sync"] == main_revision
        and attestation["production_revision"] == main_revision
        and attestation["backend"] == "verified"
        and (attestation["migrations"] or "").lower() == "none"
        and attestation["smoke"] == "passed"
    )
    if manual and verified_checks:
        last_verified = {"verified_at": checked_at, "github_main": main_revision, "production": live}
    blocked = current and (
        attestation["backend"] == "blocked"
        or attestation["smoke"] == "blocked"
        or (attestation["migrations"] or "").lower() not in {"", "none"}
    )
    if verified_checks and last_verified and all(
        last_verified["production"].get(key) == live.get(key) for key in ("revision", "source", "build", "deployment")
    ):
        status = "verified"
    elif blocked:
        status = "blocked"
    else:
        status = "deployed" if published else "merged"

    record = {
        "status": status,
        "checked_at": checked_at,
        "github_main": main_revision,
        "expected_source_fingerprint": main_source,
        "production_matches_main": published,
        "production": live,
        "latest_operator_check": attestation,
        "operator_check_matches_main": bool(current),
        "last_successful_production_verification": last_verified,
    }
    write_record(directory / "release.json", record)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        summary.write(f"## JF Effect production release\n\n**{status}**\n\n")
        summary.write("```json\n" + json.dumps(record, indent=2) + "\n```\n")


if __name__ == "__main__":
    main()
