/* Leonida Map: offline companion map for GTA 6. Everything the player marks is stored on the device. */
(() => {
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TILE = 512;
const BUILD = '2026-12-12-1';
const VIRTUAL_W = 3684, VIRTUAL_H = 5145;          // stand-in space when no map image is loaded (same shape as the reference map)
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const inFrame = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();   // previewed inside another page

function glyph(name) {
  const G = window.GLYPHS || {};
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${G[name] || G['map-pin'] || ''}</svg>`;
}
function hydrateIcons(root = document) { $$('[data-icon]', root).forEach(el => { if (!el.firstChild || el.dataset.done !== '1') { el.innerHTML = glyph(el.dataset.icon); el.dataset.done = '1'; } }); }

/* ---------------- storage (IndexedDB) ---------------- */
let dbPromise;
function db() {
  if (!dbPromise) dbPromise = new Promise((res, rej) => {
    const r = indexedDB.open('leonida-map', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('tiles')) d.createObjectStore('tiles');
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbPromise;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const kvGet = k => tx('kv', 'readonly', s => s.get(k)).catch(() => undefined);
let warnedStorage = false;
const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k)).catch(e => {
  if (!warnedStorage) { warnedStorage = true; toast("This browser isn't saving changes here, so they'll reset when you close it."); }
});
// Map tiles live in IndexedDB. If this browser won't store them (some embedded previews), keep them in memory for this session.
const memTiles = new Map(); let memOnly = false;
const asBlob = v => v instanceof Blob ? v : (v ? new Blob([v], { type: 'image/jpeg' }) : undefined);
const tileGet = k => memTiles.has(k) ? Promise.resolve(memTiles.get(k)) : (memOnly ? Promise.resolve(undefined) : tx('tiles', 'readonly', s => s.get(k)).then(asBlob).catch(() => undefined));
async function tileReadable(k) {
  try { const b = await tileGet(k); if (!b) return false; const bmp = await createImageBitmap(b); if (bmp.close) bmp.close(); return true; }
  catch (e) { return false; }
}
async function forgetMap() {
  S.mapMeta = null; await kvSet('mapMeta', null); await tilesClear(); memTiles.clear();
}
const tileStored = k => tx('tiles', 'readonly', s => s.get(k)).then(v => !!v).catch(() => false);   // really saved, not just in memory
const tilesClear = async () => { memTiles.clear(); try { await tx('tiles', 'readwrite', s => s.clear()); memOnly = false; } catch (e) { memOnly = true; } };
const tilesPut = async entries => {
  if (!memOnly) {
    try {
      const bufs = []; for (const [k, v] of entries) bufs.push([k, await v.arrayBuffer()]);
      await tx('tiles', 'readwrite', s => { for (const [k, b] of bufs) s.put(b, k); });
      return;
    } catch (e) { memOnly = true; }
  }
  for (const [k, v] of entries) memTiles.set(k, v);
};

/* ---------------- state ---------------- */
const S = {
  data: null, groups: new Map(), cats: new Map(), locs: new Map(), places: [],
  found: {}, notes: {}, mypins: [], overrides: {}, hidden: new Set(), newIds: new Set(),
  settings: { hideFound: false, onlyNew: false, showEmpty: false, calib: null, welcomed: false },
  mapMeta: null, selected: null, mode: null,
};
window.__leonida = { S, get map() { return map; } };   // handy for debugging

const save = {
  found: () => kvSet('found', S.found), notes: () => kvSet('notes', S.notes), mypins: () => kvSet('mypins', S.mypins),
  overrides: () => kvSet('overrides', S.overrides), hidden: () => kvSet('hidden', [...S.hidden]), settings: () => kvSet('settings', S.settings),
};

function allLocs() { return [...S.locs.values(), ...S.mypins.map(p => ({ ...p, mine: true }))]; }
function getLoc(id) { return S.locs.get(id) || (() => { const p = S.mypins.find(x => x.id === id); return p ? { ...p, mine: true } : null; })(); }
function catOf(loc) { return S.cats.get(loc.cat) || S.cats.get('mine'); }
function groupOf(cat) { return S.groups.get(cat.group) || S.groups.get('mine'); }
const safeColor = c => /^#[0-9a-fA-F]{3,8}$/.test(c || '') ? c : '#888';   // data-file colors go into style attributes: only allow hex
function tint(cat) { const g = groupOf(cat); return `--c:${safeColor(cat.color || g.color)};--g:${safeColor(cat.ink || g.ink)}`; }   // each category has its own color, like a map legend

/* ---------------- map ---------------- */
let map, tileLayer, labelLayer, frameLayer, W = VIRTUAL_W, H = VIRTUAL_H, MAXZ = 4;
const markers = new Map();

let tilesShown = 0;
const IDBTiles = L.GridLayer.extend({
  createTile(coords, done) {
    const tile = document.createElement('div');           // a missing piece stays empty instead of showing a broken image
    tileGet(`${coords.z + (this.options.levelShift || 0)}/${coords.x}/${coords.y}`).then(blob => {
      if (!blob) { done(null, tile); return; }
      const img = new Image(); img.alt = ''; img.decoding = 'async';
      img.style.cssText = 'width:100%;height:100%;display:block';
      const url = URL.createObjectURL(blob);
      img.onload = () => { tilesShown++; tile.appendChild(img); done(null, tile); setTimeout(() => URL.revokeObjectURL(url), 2000); };
      img.onerror = () => { URL.revokeObjectURL(url); done(null, tile); };
      img.src = url;
    }).catch(() => done(null, tile));
    return tile;
  },
  _initTile(tile) {
    L.GridLayer.prototype._initTile.call(this, tile);
    const s = this.getTileSize();                          // overlap neighbours by 1px so no thin lines show between pieces
    tile.style.width = (s.x + 1) + 'px'; tile.style.height = (s.y + 1) + 'px';
  }
});

function uvToLatLng(u, v) {
  const c = S.settings.calib;
  if (c) { u = c.au * u + c.bu; v = c.av * v + c.bv; }
  return map.unproject([u * W, v * H], MAXZ);
}
function latLngToUv(ll, raw = false) {
  const p = map.project(ll, MAXZ);
  let u = p.x / W, v = p.y / H;
  const c = S.settings.calib;
  if (c && !raw) { u = (u - c.bu) / c.au; v = (v - c.bv) / c.av; }
  return [u, v];
}
function locUV(loc) { const o = S.overrides[loc.id]; return o ? [o.u, o.v] : [loc.u, loc.v]; }

function setupMap() {
  const meta = S.mapMeta;
  W = meta ? meta.W : VIRTUAL_W; H = meta ? meta.H : VIRTUAL_H;
  MAXZ = Math.max(0, Math.ceil(Math.log2(Math.max(W, H) / TILE)));
  if (!map) {
    map = L.map('map', { crs: L.CRS.Simple, zoomControl: false, attributionControl: false, zoomSnap: 0, zoomDelta: 1,
      wheelPxPerZoomLevel: 110, bounceAtZoomLimits: false, maxBoundsViscosity: 0.85, inertiaDeceleration: 2600 });
    map.on('zoomend', onZoom);
    map.on('moveend', renderMarkers);
    map.on('contextmenu', e => { if (!S.mode) startAddAt(e.latlng); });
    map.on('click', () => { if (!S.mode) { closeCard(); closeResults(); } });
  }
  [tileLayer, labelLayer, frameLayer].forEach(l => l && map.removeLayer(l));
  tileLayer = labelLayer = frameLayer = null;
  const bounds = L.latLngBounds(map.unproject([0, H], MAXZ), map.unproject([W, 0], MAXZ));
  S.bounds = bounds;
  document.body.classList.toggle('nomap', !meta);
  $('#nomap-banner').hidden = !!meta;
  if (meta) {
    const hi = (window.devicePixelRatio || 1) > 1.25 ? 1 : 0;   // high-density screen: use the next level up, shown at half size
    tileLayer = new IDBTiles({ tileSize: TILE >> hi, levelShift: hi, bounds, minNativeZoom: -hi, maxNativeZoom: MAXZ - hi,
      minZoom: -10, maxZoom: 30, noWrap: true, keepBuffer: 4 });
    tileLayer.addTo(map);
  } else {
    frameLayer = L.rectangle(bounds, { color: '#3B4A63', weight: 1, dashArray: '6 6', fill: false, interactive: false }).addTo(map);
    labelLayer = L.layerGroup(S.places.map(p => L.marker(uvToLatLng(p.u, p.v), { interactive: false, keyboard: false,
      icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="plabel r${p.rank}">${esc(p.name)}</div>` }) }))).addTo(map);
  }
  map.setMaxBounds(bounds.pad(0.25));
  map.setMinZoom(-10); map.setMaxZoom(MAXZ + 1.25);
  const fit = map.getBoundsZoom(bounds, false);
  map.setMinZoom(fit - 0.25);
  map.fitBounds(bounds, { animate: false });
  onZoom();
  rebuildMarkers();
  if (meta) {
    const before = tilesShown;
    setTimeout(() => {
      if (S.mapMeta === meta && tilesShown === before) {
        const b = $('#nomap-banner'); b.lastChild.textContent = "Map didn't load. Tap to add it again"; b.hidden = false;
      }
    }, 6000);
  }
}

function onZoom() {
  if (!map) return;
  const z = map.getZoom(), min = map.getMinZoom();
  const t = Math.min(1, Math.max(0, (z - min) / 3.2));
  map.getContainer().style.setProperty('--pin', Math.round(20 + t * 12) + 'px');
  const c = map.getContainer().classList;
  c.toggle('zlow', z - min < 1); c.toggle('zmid', z - min >= 1 && z - min < 2);
  renderMarkers();
}

function pinHTML(loc) {
  const cat = catOf(loc), g = groupOf(cat);
  const cls = ['pin'];
  if (loc.approx) cls.push('approx');
  if (loc.mine) cls.push('mine');
  if (S.found[loc.id]) cls.push('found');
  if (S.newIds.has(loc.id)) cls.push('new');
  if (S.selected === loc.id) cls.push('sel');
  return `<div class="${cls.join(' ')}" style="${tint(cat)}" data-id="${esc(loc.id)}">${glyph(cat.icon)}${S.found[loc.id] ? `<i class="tick">${glyph('check')}</i>` : ''}</div>`;
}
function makeIcon(loc) { return L.divIcon({ className: 'pinwrap', html: pinHTML(loc), iconSize: [0, 0], iconAnchor: [0, 0] }); }

function markerFor(loc) {
  let m = markers.get(loc.id);
  if (!m) {
    m = L.marker(uvToLatLng(...locUV(loc)), { icon: makeIcon(loc), keyboard: false, riseOnHover: true });
    m.on('click', () => { if (!S.mode) openCard(loc.id); });
    markers.set(loc.id, m);
  }
  return m;
}
function isVisible(loc) {
  if (S.hidden.has(loc.cat)) return false;
  if (S.settings.hideFound && S.found[loc.id]) return false;
  if (S.settings.onlyNew && !S.newIds.has(loc.id)) return false;
  return true;
}
function renderMarkers() {
  if (!map) return;
  const view = map.getBounds().pad(0.4);
  for (const loc of allLocs()) {
    const m = markerFor(loc);
    const show = loc.id === S.selected || (isVisible(loc) && view.contains(m.getLatLng()));
    const on = map.hasLayer(m);
    if (show && !on) m.addTo(map); else if (!show && on) map.removeLayer(m);
  }
}
function refreshMarker(id) {
  const m = markers.get(id), loc = getLoc(id);
  if (!m) return;
  if (!loc) { map.removeLayer(m); markers.delete(id); return; }
  m.setIcon(makeIcon(loc)); m.setLatLng(uvToLatLng(...locUV(loc)));
  m.setZIndexOffset(S.selected === id ? 2000 : 0);
}
function rebuildMarkers() { for (const m of markers.values()) map.removeLayer(m); markers.clear(); renderMarkers(); }

/* ---------------- data ---------------- */
function applyData(d) {
  S.data = d;
  S.groups = new Map(d.groups.map(g => [g.id, g]));
  S.cats = new Map(d.categories.map(c => [c.id, c]));
  S.locs = new Map(d.locations.map(l => [l.id, l]));
  S.places = d.places || [];
  fillCatSelect();
  if (map) { if (!S.mapMeta) setupMap(); else rebuildMarkers(); }
  renderDrawer(); updateStatus(); updateDataLine();
}
// A malformed daily merge must never brick the app: reject bad data before it is cached or applied,
// so the last good copy on the phone keeps working. tools/validate.py runs the same checks pre-commit.
function validData(j) {
  if (!j || j.app !== 'leonida-map') return false;
  if (!Array.isArray(j.locations) || !Array.isArray(j.groups) || !Array.isArray(j.categories)) return false;
  const cats = new Set(j.categories.map(c => c && c.id));
  const seen = new Set();
  for (const l of j.locations) {
    if (!l || typeof l.id !== 'string' || !l.id || seen.has(l.id)) return false;
    seen.add(l.id);
    if (!cats.has(l.cat)) return false;
    if (!Number.isFinite(l.u) || !Number.isFinite(l.v) || l.u < 0 || l.u > 1 || l.v < 0 || l.v > 1) return false;
  }
  return true;
}
async function fetchData() {
  try {
    const r = await fetch('data/locations.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    return validData(j) ? j : null;
  } catch (e) { return null; }
}
async function checkForUpdate(manual) {
  const fresh = await fetchData();
  if (!fresh) { if (manual) toast(navigator.onLine === false ? "You're offline, so it's using the saved spots." : "Couldn't reach the update."); return; }
  if (S.data && fresh.version === S.data.version) { if (manual) toast('Spots are up to date.'); return; }
  const had = S.data ? new Set(S.data.locations.map(l => l.id)) : null;
  const added = had ? fresh.locations.filter(l => !had.has(l.id)).map(l => l.id) : [];
  await kvSet('data', fresh);
  if (had) { S.newIds = new Set(added); await kvSet('newIds', added); }
  applyData(fresh);
  if (had) toast(added.length ? `${added.length} new spot${added.length > 1 ? 's' : ''} added.` : 'Spots updated.',
    added.length ? 'Show' : null, () => { S.settings.onlyNew = true; save.settings(); syncToggles(); renderMarkers(); openDrawer(); });
}

/* ---------------- status + drawer ---------------- */
function counts() {
  const per = new Map();
  for (const loc of allLocs()) {
    const c = per.get(loc.cat) || { mapped: 0, found: 0 };
    c.mapped++; if (S.found[loc.id]) c.found++;
    per.set(loc.cat, c);
  }
  return per;
}
function updateStatus() {
  const locs = allLocs(); const f = locs.filter(l => S.found[l.id]).length;
  $('#status-found').textContent = f; $('#status-total').textContent = locs.length;
  $('#status-ring').parentElement.style.setProperty('--p', (locs.length ? f / locs.length * 100 : 0) + '%');
  $('#d-found').textContent = f; $('#d-mapped').textContent = locs.length;
  $('#d-bar').style.width = (locs.length ? f / locs.length * 100 : 0) + '%';
}
function renderDrawer() {
  if (!S.data) return;
  const per = counts();
  let html = '';
  for (const g of S.data.groups) {
    const cats = S.data.categories.filter(c => c.group === g.id);
    const rows = cats.map(c => {
      const n = per.get(c.id) || { mapped: 0, found: 0 };
      if (!n.mapped && !S.settings.showEmpty && c.id !== 'mine') return '';
      const off = S.hidden.has(c.id);
      const tot = c.total ? ` <span>· ${c.total} in game</span>` : '';   // the space between the parts is where it may wrap
      const ct = `<span>${n.mapped ? `${n.found}/${n.mapped} found` : 'none mapped yet'}</span>${tot}`;   // wraps only between the two parts
      return `<button class="cat${off ? ' off' : ''}${n.mapped ? '' : ' empty'}" data-cat="${esc(c.id)}" title="${esc(c.note || '')}">
        <span class="badge sm" style="${tint(c)}">${glyph(c.icon)}</span>
        <span class="grow"><span class="nm">${esc(c.name)}</span><span class="ct">${ct}</span></span></button>`;
    }).join('');
    if (!rows.trim()) continue;
    const gm = cats.reduce((a, c) => a + ((per.get(c.id) || {}).mapped || 0), 0);
    html += `<div class="grp"><div class="grp-h" style="--c:${safeColor(g.color)}"><span class="dot"></span><b>${esc(g.name)}</b><span class="grp-n">${gm} mapped</span>
      <button class="chip" data-solo-group="${esc(g.id)}">Only</button></div><div class="cats">${rows}</div></div>`;
  }
  $('#cat-list').innerHTML = html;
  syncToggles();
}
function syncToggles() {
  $('#t-hidefound').classList.toggle('on', !!S.settings.hideFound);
  $('#t-new').classList.toggle('on', !!S.settings.onlyNew);
  $('#t-new').hidden = S.newIds.size === 0;
  $('#t-empty').classList.toggle('on', !!S.settings.showEmpty);
}
function updateDataLine() {
  const d = S.data; if (!d) return;
  const n = d.locations.length;
  $('#s-data').textContent = `${n} spots · updated ${d.updated}`;
  const m = S.mapMeta;
  $('#s-map').textContent = m ? `${m.W} × ${m.H} · saved on this phone` : 'Not loaded';
  $('#s-map-btn').textContent = m ? 'Replace' : 'Load';
  $('#s-map-remove').hidden = !m;
  $('#s-align-text').textContent = S.settings.calib ? 'Custom alignment on · tap to redo' : 'Use if pins look shifted on your map';
}
function openDrawer() { closeCard(); closeResults(); renderDrawer(); $('#drawer').hidden = false; }
function closeDrawer() { $('#drawer').hidden = true; }

/* ---------------- card ---------------- */
function openCard(id) {
  const loc = getLoc(id); if (!loc) return;
  const prev = S.selected; S.selected = id;
  if (prev && prev !== id) refreshMarker(prev);
  closeDrawer(); closeResults(); $('#form').hidden = true;
  const cat = catOf(loc), g = groupOf(cat);
  const badge = $('#card-badge'); badge.style.setProperty('--c', cat.color || g.color); badge.style.setProperty('--g', cat.ink || g.ink); badge.innerHTML = glyph(cat.icon);
  $('#card-cat').textContent = `${cat.name} · ${g.name}`;
  $('#card-title').textContent = loc.title || 'Untitled pin';
  $('#card-desc').textContent = loc.desc || '';
  $('#card-desc').hidden = !loc.desc;
  $('#card-area').innerHTML = loc.area ? `<b>${esc(loc.area)}</b>` : '';
  const chips = [];
  if (S.found[id]) chips.push('<span class="tag found">Found</span>');
  if (S.newIds.has(id)) chips.push('<span class="tag new">New</span>');
  if (loc.mine) chips.push('<span class="tag you">Your pin</span>');
  else if (loc.src === 'Your list') chips.push('<span class="tag you">From your list</span>');
  if (loc.approx) chips.push('<span class="tag approx">Best guess spot</span>');
  if (S.overrides[id]) chips.push('<span class="tag moved">Moved by you</span>');
  $('#card-chips').innerHTML = chips.join('');
  const note = S.notes[id] || '';
  $('#card-note').value = note; $('#card-note-wrap').hidden = !note;
  const fb = $('#act-found'); fb.classList.toggle('on', !!S.found[id]); $('.lbl', fb).textContent = S.found[id] ? 'Found' : 'Mark found';
  $('#card-more').hidden = true;
  $('#act-reset').hidden = !S.overrides[id];
  $('#act-edit').hidden = $('#act-delete').hidden = !loc.mine;
  const src = loc.mine ? 'Added by you' : loc.src === 'Your list' ? `From your list${loc.approx ? '. Placed by area; drag it with Move if it is off.' : ''}` :
    `Source: ${loc.src || 'public guides'}${loc.approx ? '. Placed from a written description; drag it with Move if it is off.' : ''}`;
  $('#card-src').textContent = src;
  $('#card').hidden = false;
  refreshMarker(id); renderMarkers();
  requestAnimationFrame(() => {
    const m = markers.get(id); if (!m) return;
    const h = $('#card').getBoundingClientRect().height;
    map.panInside(m.getLatLng(), { paddingTopLeft: [24, 90], paddingBottomRight: [24, h + 24] });
  });
}
function closeCard() {
  if (S.mode === 'move') return;
  const prev = S.selected; S.selected = null;
  $('#card').hidden = true;
  if (prev) refreshMarker(prev);
  renderMarkers();
}
function toggleFound() {
  const id = S.selected; if (!id) return;
  if (S.found[id]) delete S.found[id]; else S.found[id] = Date.now();
  save.found(); refreshMarker(id); updateStatus(); openCard(id);
  if (S.found[id] && navigator.vibrate) navigator.vibrate(12);
}

/* ---------------- moving pins ---------------- */
let moveCtx = null;
function startMove() {
  const id = S.selected; const m = markers.get(id); if (!m) return;
  moveCtx = { id, orig: m.getLatLng() };
  setMode('move', 'Drag the pin to the right spot, then tap Done.');
  $('#card').hidden = true;
  m.dragging.enable();
  const el = m.getElement()?.querySelector('.pin'); el && el.classList.add('dragging');
}
function finishMove(ok) {
  const ctx = moveCtx; moveCtx = null; if (!ctx) return;
  const m = markers.get(ctx.id);
  if (m) { m.dragging.disable(); }
  if (ok && m) {
    const [u, v] = latLngToUv(m.getLatLng());
    const mp = S.mypins.find(p => p.id === ctx.id);
    if (mp) { mp.u = u; mp.v = v; save.mypins(); }
    else { S.overrides[ctx.id] = { u: +u.toFixed(5), v: +v.toFixed(5), at: Date.now() }; save.overrides(); }
    toast('Pin moved. It stays moved on this phone.');
  } else if (m) m.setLatLng(ctx.orig);
  setMode(null);
  openCard(ctx.id);
}

/* ---------------- adding + editing pins ---------------- */
let addAt = null, editId = null;
function fillCatSelect() {
  if (!S.data) return;
  const sel = $('#f-cat'); const cur = sel.value;
  sel.innerHTML = S.data.groups.map(g => `<optgroup label="${esc(g.name)}">${S.data.categories.filter(c => c.group === g.id)
    .map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>`).join('');
  sel.value = cur || 'mine';
}
function startAddFlow() {
  closeCard(); closeDrawer(); closeResults();
  setMode('add', 'Move the map so the crosshair sits on the spot, then tap Add here.', 'Add here');
}
function startAddAt(latlng) { addAt = latlng; editId = null; openForm(); }
function openForm(loc) {
  closeCard(); closeDrawer(); closeResults();
  $('#form-title').textContent = loc ? 'Edit pin' : 'New pin';
  $('#f-cat').value = loc ? loc.cat : ($('#f-cat').value || 'mine');
  $('#f-name').value = loc ? loc.title : '';
  $('#f-desc').value = loc ? (loc.desc || '') : '';
  $('#form').hidden = false;
  setTimeout(() => $('#f-name').focus(), 60);
}
function saveForm() {
  const title = $('#f-name').value.trim() || 'My spot', desc = $('#f-desc').value.trim(), cat = $('#f-cat').value || 'mine';
  if (editId) {
    const p = S.mypins.find(x => x.id === editId);
    if (p) { p.title = title; p.desc = desc; p.cat = cat; }
    save.mypins(); $('#form').hidden = true; refreshMarker(editId); renderDrawer(); updateStatus(); openCard(editId); editId = null; return;
  }
  if (!addAt) return;
  const [u, v] = latLngToUv(addAt);
  const id = 'my-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  S.mypins.push({ id, cat, title, desc, area: '', u: +u.toFixed(5), v: +v.toFixed(5), approx: false, src: 'You', added: new Date().toISOString().slice(0, 10) });
  save.mypins(); addAt = null; $('#form').hidden = true;
  if (S.hidden.has(cat)) { S.hidden.delete(cat); save.hidden(); }
  renderMarkers(); renderDrawer(); updateStatus(); openCard(id);
  toast('Pin saved on this phone.');
}
let deleteArmed = 0;
function deletePin() {
  const id = S.selected; const i = S.mypins.findIndex(p => p.id === id);
  if (i < 0) return;
  const b = $('#act-delete');
  if (Date.now() - deleteArmed > 3000) {                       // two taps instead of a browser dialog
    deleteArmed = Date.now(); b.lastChild.textContent = 'Tap again to delete';
    setTimeout(() => { b.lastChild.textContent = 'Delete pin'; }, 3000); return;
  }
  deleteArmed = 0; b.lastChild.textContent = 'Delete pin';
  S.mypins.splice(i, 1); delete S.found[id]; delete S.notes[id];
  save.mypins(); save.found(); save.notes();
  S.selected = null; $('#card').hidden = true; refreshMarker(id); renderDrawer(); updateStatus();
}

/* ---------------- modes (add / move / align) ---------------- */
function setMode(mode, text, okLabel) {
  S.mode = mode;
  // while placing something, let the map pan far enough that any spot (even at the very edge) can sit under the crosshair
  if (map && S.bounds) map.setMaxBounds(S.bounds.pad(mode ? 3 : 0.25));
  document.body.classList.toggle('mode', !!mode);
  $('#modebar').hidden = !mode;
  $('#crosshair').hidden = !(mode === 'add' || mode === 'align');
  if (mode) { $('#modebar-text').textContent = text; $('#mode-ok').textContent = okLabel || 'Done'; }
}
function modeOK() {
  if (S.mode === 'move') return finishMove(true);
  if (S.mode === 'add') { const c = map.getCenter(); setMode(null); startAddAt(c); return; }
  if (S.mode === 'align') return alignStep();
}
function modeCancel() {
  if (S.mode === 'move') return finishMove(false);
  alignCtx = null; setMode(null);
}

/* alignment: the user puts a crosshair on two landmarks printed on the official map */
let alignCtx = null;
function startAlign() {
  if (!S.mapMeta) { toast('Load your map image first.'); return; }
  const lm = S.data.map && S.data.map.landmarks; if (!lm) return;
  closeDrawer(); closeCard();
  alignCtx = { step: 1, raw: [] };
  setMode('align', 'Step 1 of 2: put the crosshair exactly on the top-left corner of the VISIT LEONIDA legend box, then tap Set.', 'Set');
  map.setView(map.unproject([lm.legendCorner.u * W, lm.legendCorner.v * H], MAXZ), MAXZ - 0.5, { animate: false });
}
function alignStep() {
  const lm = S.data.map.landmarks;
  alignCtx.raw.push(latLngToUv(map.getCenter(), true));
  if (alignCtx.step === 1) {
    alignCtx.step = 2;
    map.setView(map.unproject([lm.seal.u * W, lm.seal.v * H], MAXZ), MAXZ - 0.5, { animate: false });
    $('#modebar-text').textContent = 'Step 2 of 2: put the crosshair on the center of the state seal (bottom right), then tap Set.';
    return;
  }
  const [[U1, V1], [U2, V2]] = alignCtx.raw, a = lm.legendCorner, b = lm.seal;
  const au = (U2 - U1) / (b.u - a.u), av = (V2 - V1) / (b.v - a.v);
  alignCtx = null; setMode(null);
  if (!(au > 0.5 && au < 2 && av > 0.5 && av < 2)) { toast("That didn't line up. Try Align again."); return; }
  S.settings.calib = { au, bu: U1 - au * a.u, av, bv: V1 - av * a.v };
  save.settings(); rebuildMarkers(); updateDataLine(); map.fitBounds(S.bounds);
  toast('Pins lined up with your map.', 'Undo', () => { S.settings.calib = null; save.settings(); rebuildMarkers(); updateDataLine(); });
}

/* ---------------- search ---------------- */
let searchTimer, noteTimer;
function doSearch() {
  const q = $('#q').value.trim().toLowerCase();
  $('#q-clear').hidden = !q;
  if (!q) { closeResults(); return; }
  const words = q.split(/\s+/);
  const hit = s => words.every(w => s.includes(w));
  const cats = S.data.categories.filter(c => hit(c.name.toLowerCase())).slice(0, 4);
  const places = S.places.filter(p => hit(p.name.toLowerCase())).slice(0, 5);
  const locs = allLocs().filter(l => hit(`${l.title} ${l.desc || ''} ${l.area || ''} ${catOf(l).name} ${S.notes[l.id] || ''}`.toLowerCase())).slice(0, 40);
  let html = '';
  if (cats.length) html += '<div class="res-h">Categories</div>' + cats.map(c => { const g = S.groups.get(c.group);
    return `<button class="res" data-cat-solo="${c.id}"><span class="badge sm" style="${tint(c)}">${glyph(c.icon)}</span><span class="grow"><div class="t">${esc(c.name)}</div><div class="s">Show only these${c.total ? ` · ${c.total} in game` : ''}</div></span></button>`; }).join('');
  if (places.length) html += '<div class="res-h">Places</div>' + places.map(p =>
    `<button class="res" data-place="${esc(p.name)}"><span class="badge sm place">${glyph('map')}</span><span class="grow"><div class="t">${esc(p.name)}</div><div class="s">Jump to this area</div></span></button>`).join('');
  if (locs.length) html += '<div class="res-h">Spots</div>' + locs.map(l => { const c = catOf(l), g = groupOf(c);
    return `<button class="res" data-loc="${esc(l.id)}"><span class="badge sm" style="${tint(c)}">${glyph(c.icon)}</span><span class="grow"><div class="t">${esc(l.title)}${S.found[l.id] ? ' ✓' : ''}</div><div class="s">${esc(l.area || c.name)}</div></span></button>`; }).join('');
  $('#results').innerHTML = html || '<div class="res-empty">Nothing matches yet.</div>';
  $('#results').hidden = false;
}
function closeResults() { $('#results').hidden = true; }
function flyToLoc(id) {
  const loc = getLoc(id); if (!loc) return;
  if (S.hidden.has(loc.cat)) { S.hidden.delete(loc.cat); save.hidden(); }
  const ll = uvToLatLng(...locUV(loc)), z = Math.max(map.getZoom(), MAXZ - 0.75);
  let opened = false; const open = () => { if (!opened) { opened = true; openCard(id); } };
  map.once('moveend', open); setTimeout(open, 1400);
  if (map.getCenter().distanceTo(ll) < 1e-9 && Math.abs(map.getZoom() - z) < 0.01) open();
  else map.flyTo(ll, z, { duration: 0.8 });
}

/* ---------------- map image import ---------------- */
// Some copies of the map have a white border with grid labels and a dark frame line around the map.
// Find that frame and keep only the map inside it, so pins line up. Returns pixels from each outer edge to the first map pixel.
function edgeScan(img, side) {
  const IW = img.naturalWidth, IH = img.naturalHeight, horiz = side === 'left' || side === 'right';
  const len = Math.max(8, Math.round((horiz ? IW : IH) * 0.12)), n = 40;
  const c = document.createElement('canvas'); c.width = horiz ? len : n; c.height = horiz ? n : len;
  const cx = c.getContext('2d', { willReadFrequently: true });
  for (let i = 0; i < n; i++) {
    const t = 0.2 + 0.6 * i / (n - 1);
    if (horiz) cx.drawImage(img, side === 'left' ? 0 : IW - len, Math.round(IH * t), len, 1, 0, i, len, 1);
    else cx.drawImage(img, Math.round(IW * t), side === 'top' ? 0 : IH - len, 1, len, i, 0, 1, len);
  }
  const d = cx.getImageData(0, 0, c.width, c.height).data;
  const lum = (p, i) => { const k = (horiz ? i * len + p : p * n + i) * 4; return 0.3 * d[k] + 0.59 * d[k + 1] + 0.11 * d[k + 2]; };
  const at = q => (side === 'left' || side === 'top') ? q : len - 1 - q;   // q counts inward from the outer edge
  const darkCount = q => { let k = 0; for (let i = 0; i < n; i++) if (lum(at(q), i) < 110) k++; return k; };
  let light = 0;
  for (let q = 0; q < len; q++) {
    if (darkCount(q) >= n * 0.9) {
      if (q < 3 || light < q * 0.6) return null;                 // a frame needs a mostly white margin outside it
      let q2 = q; while (q2 + 1 < len && darkCount(q2 + 1) >= n * 0.6) q2++;
      return q2 + 1;
    }
    let lt = 0; for (let i = 0; i < n; i++) if (lum(at(q), i) > 225) lt++;
    if (lt >= n * 0.7) light++;
  }
  return null;
}
// Rockstar's printable map downloads as a .zip holding one big JPEG. Read it straight from the zip so nobody has to unzip it.
async function imageFromZip(file) {
  const size = file.size, tailLen = Math.min(size, 65557);
  const tail = new DataView(await file.slice(size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  const count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  let p = 0, best = null;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), off = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    if (/\.(jpe?g|png|webp)$/i.test(name) && !/(^|\/)(__MACOSX|\.)/.test(name) && (!best || usize > best.usize)) best = { name, method, csize, usize, off };
    p += 46 + nl + el + cl;
  }
  if (!best) throw new Error('no map image in that zip');
  const lh = new DataView(await file.slice(best.off, best.off + 30).arrayBuffer());
  if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('damaged zip');
  const start = best.off + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  const raw = file.slice(start, start + best.csize);
  let blob;
  if (best.method === 0) blob = raw;
  else if (best.method === 8 && typeof DecompressionStream !== 'undefined')
    blob = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  else throw new Error("this phone can't open that zip");
  const type = /\.png$/i.test(best.name) ? 'image/png' : /\.webp$/i.test(best.name) ? 'image/webp' : 'image/jpeg';
  return new File([blob], best.name.split('/').pop(), { type });
}
async function looksLikeZip(file) {
  if (/\.zip$/i.test(file.name || '') || /zip/i.test(file.type || '')) return true;
  try { const b = new Uint8Array(await file.slice(0, 4).arrayBuffer()); return b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4; } catch (e) { return false; }
}
function detectFrame(img) {
  try {
    const l = edgeScan(img, 'left'), r = edgeScan(img, 'right'), t = edgeScan(img, 'top'), b = edgeScan(img, 'bottom');
    if ([l, r, t, b].some(v => v == null)) return null;
    const w = img.naturalWidth - l - r, h = img.naturalHeight - t - b;
    if (w < img.naturalWidth * 0.7 || h < img.naturalHeight * 0.7) return null;
    return { x: l, y: t, w, h };
  } catch (e) { return null; }
}
async function importMap(file) {
  if (!file) return;
  const prog = (t, p, sub) => { $('#progress').hidden = false; $('#p-title').textContent = t; $('#p-bar').style.width = Math.round(p * 100) + '%'; if (sub) $('#p-text').textContent = sub; };
  prog('Opening your map…', 0.02, 'This happens once. Keep the app open.');
  if (await looksLikeZip(file)) {
    prog('Unzipping the map…', 0.03, 'This happens once. Keep the app open.');
    try { file = await imageFromZip(file); }
    catch (e) { $('#progress').hidden = true; toast(`Couldn't open that zip (${e.message}). Unzip it in Files and pick the image instead.`); return; }
  }
  const url = URL.createObjectURL(file);
  const img = new Image(); img.decoding = 'async';
  try { img.src = url; await img.decode(); }
  catch (e) { $('#progress').hidden = true; URL.revokeObjectURL(url); toast("Couldn't open that image. Try the regular screen version of the map."); return; }
  const framed = detectFrame(img);
  let crop = framed || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight }, base = img;
  const CAP = inFrame ? 8192 : 0;                         // previews inside Claude: full detail for Rockstar's printable map, shrink anything bigger
  if (CAP && Math.max(crop.w, crop.h) > CAP) {
    const k = CAP / Math.max(crop.w, crop.h), cv = document.createElement('canvas');
    cv.width = Math.round(crop.w * k); cv.height = Math.round(crop.h * k);
    const c2 = cv.getContext('2d'); c2.imageSmoothingEnabled = true; c2.imageSmoothingQuality = 'high';
    c2.drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, cv.width, cv.height);
    base = cv; crop = { x: 0, y: 0, w: cv.width, h: cv.height };
  }
  const W0 = crop.w, H0 = crop.h;
  if (W0 < 600 || H0 < 600) { $('#progress').hidden = true; URL.revokeObjectURL(url); toast('That image is too small to use as the map.'); return; }
  const maxZ = Math.max(0, Math.ceil(Math.log2(Math.max(W0, H0) / TILE)));
  let total = 0;
  for (let z = maxZ; z >= 0; z--) { const s = 2 ** (z - maxZ); total += Math.ceil(W0 * s / TILE) * Math.ceil(H0 * s / TILE); }
  try {
    await tilesClear();
    const tc = document.createElement('canvas'); tc.width = tc.height = TILE;
    const tx2 = tc.getContext('2d');
    let src = base, sw = W0, sh = H0, done = 0;
    for (let z = maxZ; z >= 0; z--) {
      const s = 2 ** (z - maxZ);
      if (z < maxZ) {                       // halve the previous level for smooth, cheap downscaling
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(W0 * s)); c.height = Math.max(1, Math.round(H0 * s));
        const cx = c.getContext('2d'); cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
        if (src === base) cx.drawImage(base, crop.x, crop.y, crop.w, crop.h, 0, 0, c.width, c.height);
        else cx.drawImage(src, 0, 0, c.width, c.height);
        if (src !== base) { src.width = src.height = 1; }
        src = c; sw = c.width; sh = c.height;
      }
      const nx = Math.ceil(sw / TILE), ny = Math.ceil(sh / TILE), batch = [];
      for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) {
        tx2.fillStyle = '#0B0F17'; tx2.fillRect(0, 0, TILE, TILE);
        const w = Math.min(TILE, sw - tx * TILE), h = Math.min(TILE, sh - ty * TILE);
        const ox = src === base ? crop.x : 0, oy = src === base ? crop.y : 0;
        tx2.drawImage(src, ox + tx * TILE, oy + ty * TILE, w, h, 0, 0, w, h);
        const blob = await new Promise(r => tc.toBlob(r, 'image/jpeg', 0.9));
        batch.push([`${z}/${tx}/${ty}`, blob]);
        done++;
        if (batch.length >= 12) { await tilesPut(batch.splice(0)); prog('Preparing your map…', done / total, `${Math.round(done / total * 100)}% · this happens once`); }
      }
      if (batch.length) await tilesPut(batch.splice(0));
      prog('Preparing your map…', done / total, `${Math.round(done / total * 100)}% · this happens once`);
      if (src !== base && z === 0) { src.width = src.height = 1; }
    }
  } catch (e) {
    console.error(e); $('#progress').hidden = true; URL.revokeObjectURL(url);
    toast("Your phone ran out of room or memory. Try the screen version of the map."); return;
  }
  URL.revokeObjectURL(url);
  S.mapMeta = { W: W0, H: H0, maxZ, tile: TILE, name: file.name || 'map', bytes: file.size || 0, at: Date.now(),
    trimmed: framed ? { ...framed, fromW: img.naturalWidth, fromH: img.naturalHeight } : null };
  const kept = !memOnly && await tileStored('0/0/0') && await tileStored(`${maxZ}/0/0`);
  await kvSet('mapMeta', kept ? S.mapMeta : null);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  S.settings.welcomed = true; save.settings();
  $('#progress').hidden = true; $('#welcome').hidden = true;
  setupMap(); updateDataLine();
  const ref = S.data && S.data.map ? S.data.map.refAspect : W0 / H0;
  if (Math.abs((W0 / H0) / ref - 1) > 0.012) toast("This map is a slightly different shape than expected. If pins look off, use Align in the menu.", 'Align', startAlign);
  else if (!kept) toast("Map loaded for now. This preview inside Claude can't keep it, so it will ask again next time. The installed app keeps it.");
  else toast(framed ? 'Map saved. The white border and grid labels were trimmed off so the pins line up.' : 'Map saved on this phone. It works offline now.');
}

/* ---------------- backup ---------------- */
async function exportBackup() {
  const payload = { app: 'leonida-map', kind: 'backup', exported: new Date().toISOString(), dataVersion: S.data && S.data.version,
    found: S.found, notes: S.notes, mypins: S.mypins, overrides: S.overrides, hidden: [...S.hidden], settings: S.settings };
  const d0 = new Date(), name = `leonida-backup-${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}.json`;
  const text = JSON.stringify(payload, null, 1);
  if (inFrame) {                                               // downloads are blocked in a preview frame: copy instead
    try { await navigator.clipboard.writeText(text); toast('Backup copied. Paste it into a note, or send it to Claude.'); }
    catch (e) { toast("Backups can't be saved in this preview."); }
    return;
  }
  const blob = new Blob([text], { type: 'application/json' });
  try {
    const f = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: 'Leonida Map backup' }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function importBackup(file) {
  if (!file) return;
  let j; try { j = JSON.parse(await file.text()); } catch (e) { toast("That file isn't a Leonida Map backup."); return; }
  if (!j || j.app !== 'leonida-map' || j.kind !== 'backup') { toast("That file isn't a Leonida Map backup."); return; }
  Object.assign(S.found, j.found || {});
  for (const [k, v] of Object.entries(j.notes || {})) if (v) S.notes[k] = v;
  for (const p of j.mypins || []) { if (!S.mypins.some(x => x.id === p.id)) S.mypins.push(p); }
  Object.assign(S.overrides, j.overrides || {});
  await Promise.all([save.found(), save.notes(), save.mypins(), save.overrides()]);
  rebuildMarkers(); renderDrawer(); updateStatus();
  toast('Backup restored.');
}

/* ---------------- toast ---------------- */
let toastTimer;
function toast(text, btn, fn) {
  const t = $('#toast'); $('#toast-text').textContent = text;
  const b = $('#toast-btn'); b.hidden = !btn; if (btn) { b.textContent = btn; b.onclick = () => { t.hidden = true; fn && fn(); }; }
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, btn ? 6500 : 3200);
}

/* ---------------- wiring ---------------- */
function wire() {
  hydrateIcons();
  $('#btn-cats').onclick = openDrawer;
  $('#status').onclick = openDrawer;
  $('#btn-add').onclick = startAddFlow;
  $('#drawer-close').onclick = closeDrawer;
  $('#card-close').onclick = closeCard;
  $('#act-found').onclick = toggleFound;
  $('#act-note').onclick = () => { $('#card-note-wrap').hidden = false; $('#card-note').focus(); };
  $('#card-note').oninput = () => { const id = S.selected; if (!id) return; const v = $('#card-note').value; if (v) S.notes[id] = v; else delete S.notes[id]; clearTimeout(noteTimer); noteTimer = setTimeout(save.notes, 400); };
  $('#act-move').onclick = startMove;
  $('#act-more').onclick = () => { $('#card-more').hidden = !$('#card-more').hidden; };
  $('#act-copy').onclick = async () => { const l = getLoc(S.selected); if (!l) return;
    const t = [l.title, l.desc, l.area].filter(Boolean).join(' | ');
    try { await navigator.clipboard.writeText(t); toast('Copied.'); } catch (e) { toast("Couldn't copy on this device."); } };
  $('#act-reset').onclick = () => { const id = S.selected; delete S.overrides[id]; save.overrides(); refreshMarker(id); openCard(id); toast('Back to the original spot.'); };
  $('#act-edit').onclick = () => { const l = getLoc(S.selected); if (!l) return; editId = l.id; openForm(l); };
  $('#act-delete').onclick = deletePin;
  $('#f-save').onclick = saveForm;
  $('#f-cancel').onclick = $('#f-close').onclick = () => { $('#form').hidden = true; addAt = null; editId = null; };
  $('#mode-ok').onclick = modeOK;
  $('#mode-cancel').onclick = modeCancel;

  $('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 120); });
  $('#q').addEventListener('focus', () => { closeCard(); if ($('#q').value.trim()) doSearch(); });
  $('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { const first = $('#results .res'); first && first.click(); $('#q').blur(); } });
  $('#q-clear').onclick = () => { $('#q').value = ''; doSearch(); $('#q').focus(); };
  $('#results').addEventListener('click', e => {
    const b = e.target.closest('.res'); if (!b) return;
    $('#q').blur(); closeResults();
    if (b.dataset.loc) flyToLoc(b.dataset.loc);
    else if (b.dataset.place) { const p = S.places.find(x => x.name === b.dataset.place); if (p) map.setView(uvToLatLng(p.u, p.v), Math.max(map.getZoom(), MAXZ - 1.5)); }
    else if (b.dataset.catSolo) soloCats([b.dataset.catSolo], true);
  });

  $('#cat-list').addEventListener('click', e => {
    const g = e.target.closest('[data-solo-group]');
    if (g) { soloCats(S.data.categories.filter(c => c.group === g.dataset.soloGroup).map(c => c.id)); return; }
    const c = e.target.closest('.cat'); if (!c) return;
    const id = c.dataset.cat;
    if (S.hidden.has(id)) S.hidden.delete(id); else S.hidden.add(id);
    save.hidden(); c.classList.toggle('off', S.hidden.has(id)); renderMarkers();
  });
  $('#t-all').onclick = () => { S.hidden.clear(); save.hidden(); renderDrawer(); renderMarkers(); };
  $('#t-none').onclick = () => { S.data.categories.forEach(c => S.hidden.add(c.id)); save.hidden(); renderDrawer(); renderMarkers(); };
  $('#t-hidefound').onclick = () => { S.settings.hideFound = !S.settings.hideFound; save.settings(); syncToggles(); renderMarkers(); };
  $('#t-new').onclick = () => { S.settings.onlyNew = !S.settings.onlyNew; save.settings(); syncToggles(); renderMarkers(); };
  $('#t-empty').onclick = () => { S.settings.showEmpty = !S.settings.showEmpty; save.settings(); renderDrawer(); };

  $('#s-map-btn').onclick = () => $('#file-map').click();
  $('#s-map-remove').onclick = async () => { await forgetMap(); closeDrawer(); setupMap(); updateDataLine(); $('#welcome').hidden = false; };
  $('#s-build').textContent = 'App build ' + BUILD;
  $('#nomap-banner').onclick = () => { closeCard(); closeDrawer(); $('#welcome').hidden = false; };
  $('#w-load').onclick = () => $('#file-map').click();
  $('#w-skip').onclick = () => { $('#welcome').hidden = true; S.settings.welcomed = true; save.settings(); };
  $('#file-map').onchange = e => { const f = e.target.files[0]; e.target.value = ''; closeDrawer(); importMap(f); };
  $('#s-align').onclick = startAlign;
  $('#s-export').onclick = exportBackup;
  $('#s-import').onclick = () => $('#file-backup').click();
  $('#file-backup').onchange = e => { const f = e.target.files[0]; e.target.value = ''; importBackup(f); };
  $('#s-update').onclick = () => checkForUpdate(true);

  addEventListener('online', () => checkForUpdate(false));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - (S.lastCheck || 0) > 6 * 3600e3) { S.lastCheck = Date.now(); checkForUpdate(false); }
  });
  addEventListener('keydown', e => { if (e.key === 'Escape') { if (S.mode) modeCancel(); else { closeCard(); closeDrawer(); closeResults(); $('#form').hidden = true; } } });
}
function soloCats(ids, fit) {
  S.hidden = new Set(S.data.categories.map(c => c.id).filter(id => !ids.includes(id)));
  save.hidden(); renderDrawer(); renderMarkers();
  if (fit) {
    const pts = allLocs().filter(l => ids.includes(l.cat)).map(l => uvToLatLng(...locUV(l)));
    if (pts.length) { closeDrawer(); map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: MAXZ - 0.5 }); }
    else toast('None of these are mapped yet. They arrive with weekly updates.');
  }
}

/* ---------------- boot ---------------- */
async function boot() {
  wire();
  const keys = ['data', 'found', 'notes', 'mypins', 'overrides', 'hidden', 'settings', 'newIds', 'mapMeta'];
  const vals = await Promise.all(keys.map(kvGet));
  const v = Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
  S.found = v.found || {}; S.notes = v.notes || {}; S.mypins = v.mypins || []; S.overrides = v.overrides || {};
  S.hidden = new Set(v.hidden || []); S.newIds = new Set(v.newIds || []);
  S.settings = Object.assign(S.settings, v.settings || {}); S.mapMeta = v.mapMeta || null;
  let data = validData(v.data) ? v.data : null;
  if (!data) { data = await fetchData(); if (data) await kvSet('data', data); }
  if (!data) { toast("Couldn't load the spots. Connect once to download them."); return; }
  if (S.mapMeta && !(await tileReadable('0/0/0'))) { await forgetMap(); S.settings.welcomed = false; }
  applyData(data);
  setupMap();
  if (!S.mapMeta && !S.settings.welcomed) {
    $('#welcome').hidden = false;
    $('#w-install').hidden = !(isIOS && !standalone);
  }
  S.lastCheck = Date.now();
  $('#preview-note').hidden = !inFrame;
  if (data === v.data) checkForUpdate(false);
  if (!inFrame && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }   // first install is not an update
      toast('App updated.', 'Reload', () => location.reload());
    });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
boot();
})();
