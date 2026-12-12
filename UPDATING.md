# Daily spot update

This is how the daily update adds newly found GTA 6 spots to the app. The app picks up
`data/locations.json` by itself the next time the player's phone is online. No app update needed.

## Steps

1. Note the date in `data/locations.json` → `updated`. Look for spots published or confirmed since then:
   collectibles (Cocaine Flamingos, cards, WAiNK scans, magazines, meditation spots, street art and so on),
   stunts, activities, unique weapons, standout vehicles, secrets and missables.
   Use public written guides and news (for example PowerPyx, IGN, GameRant, Dexerto, Push Square,
   GamesRadar, VGC), and Reddit only to back something up.
2. Backfill: step 1 only catches new finds, so each run also adds a batch of about 25 spots that
   older written guides already cover. Count each category's gap first (its `total` minus the spots
   it already has) and work on the biggest gaps first. The same rules apply. Back each spot with two
   guides where you can, and spread a batch over several guides so no single guide's list is copied.
   For cards, put the tier in the title (for example `Leroy Rook card, Bronze (Vice City Narcos)`)
   so a later tier of the same card isn't skipped as a duplicate.
3. If `lists/` holds a list from the player, merge it too (see **The player's lists** below).
4. For each spot, write a short description **in your own words**: where it is and what to do,
   plus any code. Put the site names you used in `src`.
5. Place it with `place` (a name from the places list in `data/locations.json`) plus small `dx`/`dy`
   offsets, or exact `u`/`v` if a source gives map coordinates. Leave `approx` true unless the exact
   spot is confirmed.
6. Put them in a temporary JSON file shaped as `tools/add_spots.py` describes, then run
   `python3 tools/add_spots.py new.json`. It skips duplicates and bumps the version. Don't commit the temporary file.
7. If anything was added: commit `data/locations.json` with a message like
   `Daily update 2026-12-11: 6 new spots`, then push to `main`.

## The player's lists

The player may upload a missing-spots list (a `.md` or `.pdf` file such as `missing-spots-2026-12-11.pdf`)
to `lists/`. Entries look like `156. Title`, followed by `Region:`, `Coords: x 65, y 53`, `Category:` and `Note:`
lines; addenda at the end add newer entries. For a PDF, `pdftotext -layout` gives the text. Lists are cumulative,
so most entries repeat from earlier days. To merge one:

1. Convert the coordinates. They're percentages of the whole printable sheet, border included:
   `u = (x/100 - 0.033) / 0.934` and `v = (y/100 - 0.025) / 0.95`. The file may say `u = x/100`; that's off by up to 0.03.
2. Match entries to the map by name, not by distance. Skip anything already on the map in any category.
   If a guide-based spot is the same thing, merge the list's details into it rather than adding a second pin.
3. Pick the category from the list's section. Vehicles go to `freecars` (`standout` for Standout variants).
   Secrets go to `mysteries` (stops on the Russo bunker trail to `bunkers`). Clothing and most Shops & Services go to
   `shops`, except gun stores (`gunstores`), mod shops (`modshops`), gyms (`gyms`), payday loans (`payday`) and
   fences (`fences`). Garages go to `safehouses`, WAiNK Curiosities to `wainks`, 1010 murals to `murals`,
   Masks to `outfits`, Credit to `creditcheck` and Heist to `heists`. Activities & Venues go to `races`, `drones`
   or `side` when they're one of those, otherwise to `shops`. Everything else goes to the category with the same name.
4. Use the note as the description. Drop the "district-level; exact spot needs in-game GPS" boilerplate and
   any references to the list's own pin numbers. If a converted position is far from the area the entry names,
   or lands in a lake or the sea, place it in the named area instead.
5. Add them with `src: "Your list"` and `approx: true`. Leave out anything the list says came from map data.
   Never copy personal details into the repo: no names, account names or social handles, whether the player's or
   those of people whose posts a list cites. Rewrite those parts of a note, and keep them out of commit messages too.
6. Move the merged file to `lists/merged/`, and commit it with the data as
   `Add N spots from the player's list YYYY-MM-DD`, separately from the daily update commit.

Spots already on the map stay as they are, unless the list says outright that something about them is wrong.

## Rules

- Never copy MapGenie's (or any other interactive map's) location data, write-ups or icons, and don't
  use them to confirm a spot either. That includes map pages such as libertycity.net/map, gtaboss.gg's map,
  GTABase's map and finalboss.io's map, and list articles that say they were built from map data.
- Each category has its own `color` and `ink` in `data/locations.json`, and an `icon` from `icons.js` (Lucide, ISC).
  If a category is ever added, give it a color no other category with pins already uses.
- Don't lift one guide's whole list wholesale. Add spots you can describe in your own words,
  preferably backed by more than one source.
- Never add the map image (or any Rockstar artwork) to this repo. Each player loads their own copy
  on their phone. `.gitignore` blocks image files and zips for that reason.
- Keep the player's own spots (`src: "Your list"` / `"Your pins"`) exactly as they are, unless they send a fix.
- If the player sends a backup exported from the app, merge it with `--backup` so their moved pins and
  added spots go into the shared data.
- When the app's code changes (not just the data), run `python3 tools/bump_build.py` — it bumps `VERSION` in `sw.js` and `BUILD` in `app.js` together so phones fetch the new files and show an update prompt. Never bump one without the other.
- Before committing a data change, run `python3 tools/validate.py` and only commit if it passes. The app also validates on the phone and keeps the last good copy if a merge is malformed, but a bad commit still means the update never reaches the player.
