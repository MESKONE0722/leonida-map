#!/usr/bin/env python3
"""Bump the app build stamp in sw.js (VERSION) and app.js (BUILD) together.

Phones cache the app shell by VERSION; if it doesn't change on a code
update, installed users keep running the old code. BUILD is the same stamp
shown in the app's settings. They must always match, so bump both here
instead of editing either file by hand.

Usage: python3 tools/bump_build.py
"""
import re
import sys
from datetime import date
from pathlib import Path

root = Path(__file__).resolve().parent.parent
today = date.today().isoformat()

stamps = {}
for name, pattern in (("sw.js", r"const VERSION = '([^']+)'"), ("app.js", r"const BUILD = '([^']+)'")):
    text = (root / name).read_text()
    m = re.search(pattern, text)
    if not m:
        print(f"FAIL: no build stamp found in {name}")
        sys.exit(1)
    stamps[name] = m.group(1)

current = stamps["sw.js"]
if stamps["app.js"] != current:
    print(f"WARNING: stamps disagree (sw.js {current}, app.js {stamps['app.js']}); aligning both")

# Next stamp: today's date plus a counter that increments within the day.
if current.startswith(today + "-"):
    try:
        n = int(current.rsplit("-", 1)[1]) + 1
    except ValueError:
        n = 1
else:
    n = 1
new = f"{today}-{n}"

for name, pattern in (("sw.js", r"(const VERSION = ')[^']+(')"), ("app.js", r"(const BUILD = ')[^']+(')")):
    text = (root / name).read_text()
    text, count = re.subn(pattern, rf"\g<1>{new}\g<2>", text, count=1)
    if count != 1:
        print(f"FAIL: could not update {name}")
        sys.exit(1)
    (root / name).write_text(text)

print(f"Build stamp: {current} -> {new} (sw.js + app.js)")
