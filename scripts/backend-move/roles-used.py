#!/usr/bin/env python3
"""Lists the roles a restore script grants to or names in policies, one per
line, so roles the new project lacks can be created first (NOLOGIN, no
rights beyond those grants). Reads statement headers only, not row data.
Usage: roles-used.py <restore.sql>
"""
import re
import sys

roles = set()
in_copy = False
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    if in_copy:
        in_copy = line.rstrip("\n") != "\\."
        continue
    if line.startswith("COPY "):
        in_copy = True
        continue
    m = None
    if line.startswith(("GRANT ", "REVOKE ")):
        m = re.search(r" (?:TO|FROM) (.+?)(?: WITH GRANT OPTION| GRANTED BY .*)?;\s*$", line)
    elif line.startswith("CREATE POLICY "):
        m = re.search(r" TO (.+?)(?: USING| WITH CHECK|;|$)", line)
    if not m:
        continue
    for r in m.group(1).split(","):
        r = r.strip().strip('"')
        if r and r.upper() not in ("PUBLIC", "CURRENT_USER", "SESSION_USER", "CURRENT_ROLE"):
            roles.add(r)
print("\n".join(sorted(roles)))
