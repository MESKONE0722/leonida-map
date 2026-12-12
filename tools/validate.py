#!/usr/bin/env python3
"""Validate data/locations.json before committing a daily merge.

Mirrors validData() in app.js: the app rejects malformed data on the phone
and keeps the last good copy, but a bad commit still means the update never
reaches the player. Run this first; only commit when it passes.

Usage: python3 tools/validate.py [path/to/locations.json]
"""
import json
import math
import sys
from pathlib import Path

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "data" / "locations.json"

try:
    data = json.loads(path.read_text())
except Exception as e:
    print(f"FAIL: cannot parse {path}: {e}")
    sys.exit(1)

errors = []

if data.get("app") != "leonida-map":
    errors.append("app is not 'leonida-map'")

for key in ("locations", "groups", "categories"):
    if not isinstance(data.get(key), list):
        errors.append(f"{key} is missing or not a list")

if not errors:
    group_ids = {g.get("id") for g in data["groups"] if isinstance(g, dict)}
    cat_ids = set()
    for c in data["categories"]:
        if not isinstance(c, dict) or not c.get("id"):
            errors.append(f"category without an id: {c!r}")
            continue
        if c["id"] in cat_ids:
            errors.append(f"duplicate category id: {c['id']}")
        cat_ids.add(c["id"])
        if c.get("group") not in group_ids:
            errors.append(f"category {c['id']} points at unknown group {c.get('group')!r}")

    seen = set()
    for loc in data["locations"]:
        if not isinstance(loc, dict):
            errors.append(f"location is not an object: {loc!r}")
            continue
        lid = loc.get("id")
        if not isinstance(lid, str) or not lid:
            errors.append(f"location without a string id: {loc!r}")
            continue
        if lid in seen:
            errors.append(f"duplicate location id: {lid}")
        seen.add(lid)
        if loc.get("cat") not in cat_ids:
            errors.append(f"{lid}: unknown category {loc.get('cat')!r}")
        for axis in ("u", "v"):
            val = loc.get(axis)
            if not isinstance(val, (int, float)) or not math.isfinite(val) or not 0 <= val <= 1:
                errors.append(f"{lid}: {axis}={val!r} is not a finite number in [0, 1]")

if errors:
    print(f"FAIL: {len(errors)} problem(s) in {path}:")
    for e in errors[:50]:
        print(f"  - {e}")
    if len(errors) > 50:
        print(f"  ... and {len(errors) - 50} more")
    sys.exit(1)

print(f"OK: {len(data['locations'])} locations, {len(data['categories'])} categories, "
      f"{len(data['groups'])} groups, version {data.get('version')}")
