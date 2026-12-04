// SPDX-License-Identifier: GPL-3.0-only
// Firmware roulette: one tap plays a firmware picked at random (the owner's design, 2026-12-03, cards d1..d10). Pure
// code, no DOM: web/site/test.mjs runs it in Node; js/roulette-ui.js draws it in the settings sheet's Firmware page.
//   - two pools: "cat" (the Catalog: every firmware the browser lists) and "down" (Downloaded: on the site, the
//     visitor's .rfm1 files and every firmware played in this browser, i.e. with an autosave). The choice is kept;
//     Downloaded with nothing in it spins the Catalog and keeps the choice for later (as Favourites does)
//   - the browser's Favourites and category chips narrow the pool; its search text does not
//   - never the one playing, never one of the last 20 spun (fewer when the pool is small: some is always left)
//   - a firmware that needs audio input is left out (it would be silent)
//
//   narrow(items, { fav, cat, fantasyName })   the items the chips let through
//   runnable(items)                             without the ones that need audio input
//   modeNow(mode, downloadedCount)              the pool that spins: "down" only with something in it
//   pick(items, { current, recent, rand })      an item, or null (nothing but the one playing)
//   remember(recent, id)                        the recent ids with this one, the newest last, at most RECENT
export const RECENT = 20;
export const MODES = ["cat", "down"];

export function narrow(items, { fav = false, cat = "All", fantasyName = "Fantasy CFW" } = {}) {
  return items.filter((f) => {
    if (fav && !f.fav) return false;
    if (cat && cat !== "All") return cat === fantasyName ? !!f.fantasy : (f.categories || []).includes(cat);
    return true;
  });
}
export const runnable = (items) => items.filter((f) => f.ain !== "needs");
export const modeNow = (mode, downloadedCount) => (mode === "down" && downloadedCount > 0 ? "down" : "cat");

export function pick(items, { current = null, recent = [], rand = Math.random } = {}) {
  const keyOf = (f) => f.key || f.id;
  const seen = new Set(), pool = [];
  for (const f of items) { const k = keyOf(f); if (k !== current && !seen.has(k)) { seen.add(k); pool.push(f); } }
  if (!pool.length) return null;
  // the recent ones held back: as many as leaves at least one (the newest held longest)
  const n = Math.min(RECENT, pool.length - 1), hold = new Set(n > 0 ? recent.slice(-n) : []);
  const left = pool.filter((f) => !hold.has(keyOf(f)));
  const from = left.length ? left : pool;
  return from[Math.min(from.length - 1, Math.floor(rand() * from.length))];
}
export function remember(recent, id) {
  const out = (recent || []).filter((x) => x !== id);
  out.push(id);
  return out.slice(-RECENT);
}
