#!/usr/bin/env python3
"""Add new spots to data/locations.json, skipping duplicates, and bump the data version.

Usage:
  python3 tools/add_spots.py NEW.json [--backup BACKUP.json] [--dry-run]

NEW.json looks like:
  {"spots": [
     {"cat": "flamingos", "title": "Belpoint docks", "desc": "On the dock at the southeast end.",
      "area": "Belpoint, Mariana County", "place": "Belpoint", "dx": 0.01, "dy": 0.005,
      "src": "PowerPyx, IGN"}
   ],
   "fixes": [ {"id": "g-flamingos-belpoint-docks", "u": 0.19, "v": 0.55} ]}

- Position: give "u" and "v" (0..1 across and down the map), or a "place" from the places list
  in data/locations.json plus optional "dx"/"dy" offsets. Spots placed from a written description
  stay approx=true until someone confirms the exact spot.
- "fixes" correct the position or text of existing spots (by id); a fixed position counts as exact
  unless the fix also says "approx": true.
- --backup merges a backup exported from the app: pins the player moved become the new positions,
  and pins they added become spots from their own list.
"""
import argparse, datetime, json, math, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data', 'locations.json')


def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', (s or '').lower()).strip('-')[:48]


def words(s):
    return {w for w in re.findall(r'[a-z0-9]+', (s or '').lower()) if len(w) > 2}


def is_dup(a, b):
    if a['cat'] != b['cat']:
        return False
    if slug(a['title']) == slug(b['title']):
        return True
    dist = math.hypot(a['u'] - b['u'], (a['v'] - b['v']) * 1.4)
    wa, wb = words(a['title'] + ' ' + a.get('desc', '')), words(b['title'] + ' ' + b.get('desc', ''))
    overlap = len(wa & wb) / max(1, min(len(wa), len(wb)))
    return dist < 0.004 and overlap >= 0.5


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('new', nargs='?')
    ap.add_argument('--backup')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    data = json.load(open(DATA))
    cats = {c['id'] for c in data['categories']}
    places = {p['name'].lower(): p for p in data['places']}
    locs = data['locations']
    ids = {l['id'] for l in locs}
    today = datetime.date.today().isoformat()
    added, skipped, fixed = [], [], []

    def add(spot, prefix, approx_default, src_default):
        cat = spot.get('cat')
        if cat not in cats:
            raise SystemExit(f"unknown category '{cat}' for '{spot.get('title')}'. Categories: {sorted(cats)}")
        if 'u' in spot and 'v' in spot:
            u, v = float(spot['u']), float(spot['v'])
        else:
            p = places.get((spot.get('place') or '').lower())
            if not p:
                raise SystemExit(f"'{spot.get('title')}': give u/v or a known place (not '{spot.get('place')}')")
            u, v = p['u'] + float(spot.get('dx', 0)), p['v'] + float(spot.get('dy', 0))
        if not (0 <= u <= 1 and 0 <= v <= 1):
            raise SystemExit(f"'{spot.get('title')}' is off the map ({u:.3f}, {v:.3f})")
        new = dict(cat=cat, title=spot['title'].strip(), desc=(spot.get('desc') or '').strip(),
                   area=(spot.get('area') or '').strip(), u=round(u, 5), v=round(v, 5),
                   approx=bool(spot.get('approx', approx_default)), src=spot.get('src') or src_default, added=today)
        dup = next((l for l in locs if is_dup(new, l)), None)
        if dup:
            skipped.append(f"{new['title']} (already have: {dup['title']})")
            return
        base = f"{prefix}-{cat}-{slug(new['title'])}"
        nid, n = base, 2
        while nid in ids:
            nid, n = f"{base}-{n}", n + 1
        new['id'] = nid
        locs.append(new); ids.add(nid); added.append(f"[{cat}] {new['title']}")

    if a.new:
        payload = json.load(open(a.new))
        for s in payload.get('spots', []):
            add(s, 'g', True, 'Public guides')
        for f in payload.get('fixes', []):
            l = next((x for x in locs if x['id'] == f.get('id')), None)
            if not l:
                skipped.append(f"fix for unknown id {f.get('id')}")
                continue
            for k in ('title', 'desc', 'area', 'cat'):
                if f.get(k):
                    l[k] = f[k]
            if 'u' in f and 'v' in f:
                l['u'], l['v'] = round(float(f['u']), 5), round(float(f['v']), 5)
                l['approx'] = bool(f.get('approx', False))   # a confirmed spot is exact; a guide-based fix stays a best guess
            fixed.append(l['title'])

    if a.backup:
        b = json.load(open(a.backup))
        if b.get('app') != 'leonida-map' or b.get('kind') != 'backup':
            raise SystemExit('that file is not a Leonida Map backup')
        for lid, pos in (b.get('overrides') or {}).items():
            l = next((x for x in locs if x['id'] == lid), None)
            if l:
                l['u'], l['v'], l['approx'] = round(pos['u'], 5), round(pos['v'], 5), False
                fixed.append(l['title'] + ' (moved by player)')
        for p in b.get('mypins') or []:
            if p.get('cat') == 'mine':
                continue                     # private notes stay private
            add(dict(p, approx=False), 'you', False, 'Your list')

    if not (added or fixed):
        print('Nothing new. Skipped:', *skipped, sep='\n  ')
        return 0
    prev = data.get('version', '')
    n = int(prev.rsplit('-', 1)[1]) + 1 if prev.startswith(today.replace('-', '.')) else 1
    data['version'] = f"{today.replace('-', '.')}-{n}"
    data['updated'] = today
    print(f"version {prev} -> {data['version']}")
    print(f"added {len(added)}:", *added, sep='\n  ')
    if fixed:
        print(f"fixed {len(fixed)}:", *fixed, sep='\n  ')
    if skipped:
        print(f"skipped {len(skipped)}:", *skipped, sep='\n  ')
    if not a.dry_run:
        tmp = DATA + '.tmp'
        json.dump(data, open(tmp, 'w'), ensure_ascii=False, separators=(',', ':'))
        json.load(open(tmp))
        os.replace(tmp, DATA)
        print('saved', DATA)
    return 0


if __name__ == '__main__':
    sys.exit(main())
