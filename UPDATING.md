# Daily spot update

This is how the daily update adds newly found GTA 6 spots to the app. The app picks up
`data/locations.json` by itself the next time the player's phone is online. No app update needed.

## Steps

1. Note the date in `data/locations.json` → `updated`. Look for spots published or confirmed since then:
   collectibles (Cocaine Flamingos, cards, WAiNK scans, magazines, meditation spots, street art and so on),
   stunts, activities, unique weapons, standout vehicles, secrets and missables.
   Use public written guides and news (for example PowerPyx, IGN, GameRant, Dexerto, Push Square,
   GamesRadar, VGC), and Reddit only to back something up.
2. For each spot, write a short description **in your own words**: where it is and what to do,
   plus any code. Put the site names you used in `src`.
3. Place it with `place` (a name from the places list in `data/locations.json`) plus small `dx`/`dy`
   offsets, or exact `u`/`v` if a source gives map coordinates. Leave `approx` true unless the exact
   spot is confirmed.
4. Put them in a temporary JSON file shaped as `tools/add_spots.py` describes, then run
   `python3 tools/add_spots.py new.json`. It skips duplicates and bumps the version. Don't commit the temporary file.
5. If anything was added: commit `data/locations.json` with a message like
   `Daily update 2026-12-11: 6 new spots`, then push to `main`.

## Rules

- Never copy MapGenie's (or any other interactive map's) location data, write-ups or icons.
- Each category has its own `color` and `ink` in `data/locations.json`, and an `icon` from `icons.js` (Lucide, ISC).
  If a category is ever added, give it a color no other category with pins already uses.
- Don't lift one guide's whole list wholesale. Add spots you can describe in your own words,
  preferably backed by more than one source.
- Never add the map image (or any Rockstar artwork) to this repo. Each player loads their own copy
  on their phone. `.gitignore` blocks image files and zips for that reason.
- Keep the player's own spots (`src: "Your list"` / `"Your pins"`) exactly as they are, unless they send a fix.
- If the player sends a backup exported from the app, merge it with `--backup` so their moved pins and
  added spots go into the shared data.
- When the app's code changes (not just the data), bump `VERSION` in `sw.js` so phones fetch the new files.
