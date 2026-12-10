# Leonida Map

An offline GTA 6 map for your phone: collectibles, secrets, vehicles, activities and your own spots,
with found tracking, search, filters and notes. New spots arrive with a daily update.

**Open it:** https://meskone0722.github.io/leonida-map/

## Install on iPhone

1. Open the link above in Safari, tap **Share**, then **Add to Home Screen**.
2. Open it from the Home Screen. Tap **Open Rockstar's page** and download the
   **Leonida Map – Printable** file from Rockstar's GTA VI artwork page.
3. Tap **Load the map** and pick the download (the .zip works as it is). It's saved on the phone
   and works with no signal from then on.

## How it works

- Rockstar's map is never stored here. Each player loads their own copy, and it stays on their device.
- Spots live in `data/locations.json`. The app checks for a newer copy whenever it's online.
- Found spots, notes, your own pins and moved pins are saved on the phone. **Backup** in the menu exports them.
- `UPDATING.md` describes the daily update. `tools/add_spots.py` adds spots without duplicates.

Unofficial fan tool, not affiliated with Rockstar Games or Take-Two. Icons: Lucide (ISC). Map engine: Leaflet (BSD-2).
See `LICENSES.txt`.
