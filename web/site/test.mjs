// SPDX-License-Identifier: GPL-3.0-only
// The site's logic in Node: the catalog, following the Hub's releases (live merge, versions, newest wins, saves
// carried to a new version), the emulated CPU clock, the browser's engine filter, the panel's orders (label / role -> matrix), the worklet host's panel merge
// (taps), the computer-key map, the mock engine against web/engine/API.md, the OMX-27's REMOTE mode and the Ableton Move.
//   node web/site/test.mjs
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controls, labelToMatrix, roleToMatrix, B, E, SRC, KEYMAP, KM, hintText, ledIndexOf, DEFAULT_KEYMAP } from "./js/panel.js";
import { PanelMerge } from "./worklet/host.js";
import { createEngine, ENGINE } from "./mock/engine.js";
import { PRESETS, contrast, hex, derived, presetNamed, CUSTOM_NAME, accentOf } from "./js/theme.js";
import { Fm1Link, viewOf, errorText, MIDI_PROMPT_TEXT, MIDI_LATE_TEXT, MIDI_DENIED_TEXT } from "./js/fm1-link.js";

let fails = 0, checks = 0;
const ok = (c, what) => { checks++; if (!c) fails++; console.log(`${what.padEnd(76)} ${c ? "ok" : "FAIL"}`); };

// ---- the catalog
const cat = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
const natives = cat.firmwares.filter((f) => f.native).map((f) => f.id).sort();
ok(natives.join() === "amb,choralroot,coralflower,duell,felucca,fimba,fmini,fomni,frodhes,ghoulbox,grimm,jiant,loom,melodee,minitone,obervave,pigeon,purplemonkey,skiff,speak37,tonitor",
   "catalog: the 21 un-gated cores are native, no other");
ok(cat.firmwares.filter((f) => !f.offHub && !f.rfm1).every((f) => f.engines.includes("emu") && /^[0-9a-f]{64}$/.test(f.emu.sha256)
   && (f.id === "remotefm1" ? f.emu.from === "site" : /^https:\/\/thefirmwarehub\.com\/fw\//.test(f.emu.pkg) && !f.emu.from)),
   "catalog: every Hub firmware runs emulated, its package from the Hub (RemoteFM1's from the site) with a SHA-256");
{
  const lm = cat.firmwares.find((f) => f.id === "loom"), hubIds = new Set(JSON.parse(readFileSync(new URL("./data/hub-catalog.snapshot.json", import.meta.url), "utf8")).firmwares.map((f) => f.id));
  // (the snapshot is the Hub's of 2026-10-18: Mini-Tone and FMini-1 came later; the live merge gives them the emulated engine)
  const off = cat.firmwares.filter((f) => f.offHub).map((f) => f.id).sort();
  ok(off.join() === "fmini,loom,minitone,speak37" && off.every((id) => !hubIds.has(id)), "catalog: LOOM-8, Speak37, Mini-Tone, FMini-1, not in the Hub snapshot, the off-Hub entries");
  const sp = cat.firmwares.find((f) => f.id === "speak37");
  ok(sp && sp.name === "Speak37" && sp.engines.join() === "native" && sp.defaultEngine === "native" && sp.emu === null && sp.native.version === "1.0"
     && sp.native.glue === "speak37" && sp.category === "Other" && sp.what && !sp.beta && sp.repo === "genkigenki/Speak37",
     "catalog: Speak37's FM-1 build native only (the Hub has its SMK-37 build only)");
  ok(lm && lm.name === "LOOM-8" && lm.engines.join() === "native" && lm.defaultEngine === "native" && !lm.nativeBehind && lm.emu === null && !lm.nativeGated
     && lm.native.version === "0.6.1" && lm.native.wasm.endsWith("loom.wasm") && lm.native.glue === "fm1base" && lm.authorFull === "Charles Vestal"
     && lm.category === "Groovebox" && lm.what && !lm.beta && lm.repo === "charlesvestal/fm1-loom",
     "catalog: LOOM-8 native only (no package to emulate in the snapshot), 0.6.1 (no longer a beta), by Charles Vestal");
}
ok(new Set(cat.firmwares.map((f) => f.id)).size === cat.firmwares.length, "catalog: ids unique");
ok(cat.firmwares.filter((f) => f.native).every((f) => f.defaultEngine === (f.nativeBehind && !f.native.preferred ? "emu" : "native") && f.native.wasm.endsWith(`${f.native.core}.wasm`)),
   "catalog: native is the default where it exists, unless the Hub's version is newer (newest wins)");
{
  const L = await import("./js/live.js"), by = (id) => cat.firmwares.find((f) => f.id === id);
  const du = by("duell"), pg = by("pigeon"), tn = by("tonitor");
  ok(du.native && !du.nativeGated && du.defaultEngine === "native" && du.name === "DUELL" && L.nameOf(du, "native") === "DUELL (unofficial build)" && L.nameOf(du, "emu") === "DUELL"
     && /DUELL \(unofficial build\) core/.test(L.nativeOrigin(du).long),
     "catalog: DUELL public; its native core goes by \"DUELL (unofficial build)\", the Hub's package by DUELL");
  // the Hub's newer PIGEON (a beta) and Tonitor's own version names, as the live merge meets them
  const hub = JSON.parse(readFileSync(new URL("./data/hub-catalog.snapshot.json", import.meta.url), "utf8"));
  Object.assign(hub.firmwares.find((f) => f.id === "pigeon"), { version: "0.5.0-beta.1", pkg: "fw/pigeon-0.5.0-beta.1.fwsc", sha256: "d".repeat(64) });
  Object.assign(hub.firmwares.find((f) => f.id === "tonitor"), { version: "2026.10.22", pkg: "fw/tonitor-2026.10.22.fwsc", sha256: "e".repeat(64) });
  const m = L.mergeLive(cat, hub, {}), mp = m.firmwares.find((f) => f.id === "pigeon"), mt = m.firmwares.find((f) => f.id === "tonitor");
  ok(pg.native.version === "0.4.1" && pg.native.preferred && mp.nativeBehind && mp.defaultEngine === "native" && L.chooseEngine(mp, null, {}) === "native" && L.chooseEngine(mp, "emu", {}) === "emu",
     "catalog: PIGEON native 0.4.1 stays the default under the Hub's 0.5.0-beta.1 (nativeDefault), the beta one switch away");
  ok(tn.native.version === "0.55" && tn.native.hubVersion === "2026.10.22" && mt.version === "2026.10.22" && !mt.nativeBehind && mt.defaultEngine === "native",
     "catalog: Tonitor 0.55 is the Hub's 2026.10.22 (hubVersion): native, not behind");
  ok(["minitone", "fmini"].every((id) => { const f = m.firmwares.find((x) => x.id === id); return f && f.offHub && f.engines.join() === "native"; }),
     "catalog: Mini-Tone and FMini-1 stay native only until the Hub lists them");
}
ok(["x0x", "orbit"].every((id) => cat.firmwares.find((f) => f.id === id).nativeGated), "catalog: gated cores say why they are not native");
ok(["choralroot", "melodee"].every((id) => { const f = cat.firmwares.find((x) => x.id === id); return f.native && !f.nativeGated && f.engines.join() === "native,emu" && f.defaultEngine === "native"; }),
   "catalog: ChoralRoot and Melodee play native by default, emulated (the Hub's package) one switch away");
ok(cat.firmwares.every((f) => cat.categories.includes(f.category)), "catalog: every category is a chip");

// ---- RemoteFM1 itself, a firmware to play: its released package, from this site (not the Hub), checked
{
  const rel = JSON.parse(readFileSync(new URL("../installer/releases.json", import.meta.url), "utf8")), r0 = rel.releases[0];
  const rf = cat.firmwares.find((f) => f.id === "remotefm1");
  ok(rf && rf.name === "RemoteFM1" && rf.version === r0.version && rf.author === "Quixotic7" && rf.license === (r0.license || "GPL-3.0-only")
     && rf.source === "https://github.com/Quixotic7/RemoteFM1" && rf.category === "Other", "remotefm1: in the catalog, the first release's version, author, licence, source, Other");
  ok(rf.engines.join() === "emu" && rf.defaultEngine === "emu" && !rf.native && rf.badge === "meta" && rf.blurb, "remotefm1: emulated only, a meta badge and a blurb");
  const pageUrl = "https://quixotic7.github.io/RemoteFM1/site/", pkgUrl = new URL(rf.emu.pkg, pageUrl);
  ok(!/^[a-z][\w+.-]*:|^\/\//i.test(rf.emu.pkg) && pkgUrl.origin === new URL(pageUrl).origin && rf.emu.pkg === cat.paths.installer + `firmware/remote-${r0.version}.fwsc`,
     `remotefm1: its package is same-origin, the installer's (${rf.emu.pkg})`);
  const file = new URL(`../installer/firmware/remote-${r0.version}.fwsc`, import.meta.url), bytes = readFileSync(file);
  const sha = createHash("sha256").update(bytes).digest("hex");
  ok(rf.emu.sha256 === r0.sha256 && sha === r0.sha256 && rf.emu.size === bytes.length, "remotefm1: SHA-256 and size are releases.json's and the package file's");
  // the published layout: the page at the root, the installer next to it
  const tmp = join(tmpdir(), `catalog-pages-${process.pid}.json`);
  execFileSync(process.execPath, [fileURLToPath(new URL("./tools/build_catalog.mjs", import.meta.url)), "--layout", "pages", "--out", tmp], { stdio: "ignore" });
  const pc = JSON.parse(readFileSync(tmp, "utf8")), prf = pc.firmwares.find((f) => f.id === "remotefm1");
  unlinkSync(tmp);
  ok(new URL(prf.emu.pkg, "https://quixotic7.github.io/RemoteFM1/").href === `https://quixotic7.github.io/RemoteFM1/installer/firmware/remote-${r0.version}.fwsc`
     && pc.firmwares.filter((f) => f.id !== "remotefm1" && !f.offHub && !f.rfm1).every((f) => f.emu.pkg.startsWith("https://thefirmwarehub.com/fw/"))
     && pc.firmwares.find((f) => f.id === "fizz").rfm1.file === cat.firmwares.find((f) => f.id === "fizz").rfm1.file,
     "remotefm1: Pages layout -> <site>/installer/firmware/remote-X.fwsc; every other package still the Hub's; FIZZ's .rfm1 at the same fw/ path");
  // the emu hook fetches a relative URL against the page and checks its SHA-256
  const { fetchPackage } = await import("../engines/emu/catalog.mjs");
  const asked = [];
  const fakeFetch = async (u) => { asked.push(u); return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }; };
  const got = await fetchPackage({ id: rf.id, name: rf.name, package: { url: rf.emu.pkg, sha256: rf.emu.sha256 } }, fakeFetch, "http://127.0.0.1:8731/site/");
  let bad = null;
  try { await fetchPackage({ id: rf.id, name: rf.name, package: { url: rf.emu.pkg, sha256: "0".repeat(64) } }, fakeFetch, "http://127.0.0.1:8731/site/"); } catch (e) { bad = e.message; }
  ok(asked[0] === `http://127.0.0.1:8731/installer/firmware/remote-${r0.version}.fwsc` && got.bytes.length === bytes.length && /SHA-256/.test(bad || ""),
     "remotefm1: the emu hook fetches it same-origin and refuses a wrong SHA-256");
}

// ---- FIZZ, this site's own .rfm1 (web/site/fw/, data/site-rfm1.json, tools/rfm1/build_fizz.sh): the entry, the file
{
  const L = await import("./js/live.js");
  const { inspect } = await import("../engines/rfm1/engine.js");
  const fz = cat.firmwares.find((f) => f.id === "fizz"), d = JSON.parse(readFileSync(new URL("./data/site-rfm1.json", import.meta.url), "utf8")).firmwares.find((x) => /\/fizz-/.test(x.file));
  ok(fz && fz.name === "FIZZ" && fz.author === "Quixotic7" && fz.authorFull === "Michael P Jones (Quixotic7)" && fz.version === "0.12.0-beta.19" && fz.beta
     && fz.category === "Groovebox" && fz.tag && fz.what && fz.source === "https://github.com/Quixotic7/FIZZ/tree/v0.12.0-beta.19" && fz.repo === "Quixotic7/FIZZ"
     && fz.release === "https://github.com/Quixotic7/FIZZ/releases/tag/v0.12.0-beta.19", "fizz: in the catalog: FIZZ 0.12.0-beta.19 by Quixotic7, beta, Groovebox, its source and release at the tag");
  ok(fz.engines.join() === "rfm1" && fz.defaultEngine === "rfm1" && !fz.native && !fz.emu && !fz.local && L.siteRfm1(fz) && !L.localRfm1(fz)
     && fz.rfm1.file === "fw/fizz-0.12.0-beta.19.rfm1" && /^[0-9a-f]{64}$/.test(fz.rfm1.sha256) && fz.rfm1.size > 0,
     "fizz: the rfm1 engine only, its file this site's (rfm1: file, sha256, size; not a visitor's)");
  const bytes = readFileSync(new URL(fz.rfm1.file, import.meta.url)), sha = createHash("sha256").update(bytes).digest("hex");
  const sums = readFileSync(new URL("./fw/SHA256SUMS", import.meta.url), "utf8");
  ok(sha === fz.rfm1.sha256 && sha === d.sha256 && bytes.length === fz.rfm1.size && sums.includes(`${sha}  fizz-0.12.0-beta.19.rfm1`),
     `fizz: the file is there; its SHA-256 is the catalog's, data/site-rfm1.json's and fw/SHA256SUMS's (${sha.slice(0, 12)}...)`);
  const m = inspect(new Uint8Array(bytes)).manifest;
  ok(m.id === "fizz" && m.version === fz.version && m.license === "MPL-2.0 AND GPL-3.0-only AND MIT AND FTL AND OFL-1.1" && fz.license === m.license
     && /^https:\/\/github\.com\/Quixotic7\/FIZZ@[0-9a-f]{40}$/.test(m.source_url) && fz.rfm1.sourceUrl === m.source_url
     && /^https:\/\/github\.com\/Quixotic7\/FM1VST\/tree\/[0-9a-f]{40}$/.test(m.glue_url) && fz.rfm1.glueUrl === m.glue_url && m.memory_mib <= 32,
     `fizz: the manifest (inspected): ${m.license}, FIZZ at its commit, FM1VST's glue at its commit, ${m.memory_mib} MiB`);
  // the browser, the source link, the merge with the Hub (which lists FIZZ's device package: it needs its data blob, so not emulated)
  ok(L.browse(cat.firmwares, { engine: "native" }).some((f) => f.id === "fizz") && !L.browse(cat.firmwares, { engine: "emu" }).some((f) => f.id === "fizz")
     && L.cardView(fz, "native").engine === "rfm1" && L.cardView(fz, "all").engine === null, "fizz: the Native filter lists it (started on rfm1), the Emulated one does not");
  const s = L.sourceOf(fz, "rfm1", cat.credits);
  ok(s.url === `https://github.com/Quixotic7/FIZZ/tree/${m.source_url.split("@")[1]}` && s.refKind === "commit" && s.glue && /^Quixotic7\/FM1VST @ [0-9a-f]{7}$/.test(s.glue.label)
     && s.title.includes(` · ${m.license} · source at commit`), "fizz: the header's source link: FIZZ at its commit, FM1VST's glue at its commit");
  const hubFizz = { id: "fizz", name: "FIZZ", kind: "groove", author: "Quixotic7", version: "0.12.0-beta.19", pkg: "fw/fizz-0.12.0-beta.19.fwsc", sha256: "d".repeat(64), size: 611496, what: "The Hub's text." };
  const hub0 = JSON.parse(readFileSync(new URL("./data/hub-catalog.snapshot.json", import.meta.url), "utf8"));
  const without = L.mergeLive(cat, hub0, {}), skip = L.mergeLive(cat, { ...hub0, firmwares: [...hub0.firmwares, hubFizz] }, { emuSkip: { fizz: "needs its data" } });
  const withEmu = L.mergeLive(cat, { ...hub0, firmwares: [...hub0.firmwares, hubFizz] }, {});
  const one = (c) => c.firmwares.filter((f) => f.id === "fizz");
  const we = one(withEmu)[0];
  ok(one(without).length === 1 && one(without)[0].engines.join() === "rfm1" && one(skip).length === 1 && one(skip)[0].engines.join() === "rfm1" && !one(skip)[0].emu
     && one(withEmu).length === 1 && we.engines.join() === "rfm1,emu" && we.defaultEngine === "rfm1" && we.emu.pkg === "https://thefirmwarehub.com/fw/fizz-0.12.0-beta.19.fwsc" && L.siteRfm1(we),
     "fizz: the live merge keeps it off the Hub; on the Hub, one entry: the .rfm1 alone where the package can't be emulated, else rfm1 + the Hub's package");
}

// ---- following the Hub's releases (js/live.js): the version comparator, newest wins, the live merge, gone packages
{
  const L = await import("./js/live.js");
  const C = L.compareVersions;
  const cases = [
    ["1.6.2", "1.6.1", 1], ["1.6.1", "1.6.1", 0], ["1.6", "1.6.0", 0], ["1.10", "1.9", 1], ["v1.2", "1.2", 0],
    ["0.2.20-beta", "0.2.20", -1], ["0.2.21-beta", "0.2.20", 1], ["0.2.20-beta", "0.2.20-beta2", -1], ["1.0.5RC", "1.0.5", -1], ["1.0.5RC", "1.0.5-beta", 1],
    ["Beta4", "Beta3", 1], ["Beta4", "Beta4", 0], ["1.1.5-rb", "1.1.5-rb", 0], ["1.1.6-rb", "1.1.5-rb", 1],
    ["0.8.5-c524e3c", "0.8.5-c524e3c", 0], ["0.9.10-53173f3", "0.8.5", 1], ["2026.10.17", "2026.10.9", 1], ["2026.10.17", "2026.10.17", 0],
    ["2.4.2+804c7785", "2.4.2", 0], ["1.5.1", "1.5", 1], ["0.9-salt14", "0.9-salt13", 1], ["2.5-b28-test", "2.5", -1],
  ];
  const bad = cases.filter(([a, b, w]) => C(a, b) !== w || C(b, a) !== -w || (w === 0 && C(b, a) !== 0));
  ok(!bad.length, `versions: ${cases.length} ordered pairs (dotted, -beta, RC, Beta4, -rb, a hash, dates, +build)${bad.length ? " " + JSON.stringify(bad) : ""}`);
  const unsure = [["0.8.5-c524e3c", "0.8.5"], ["1.1.5-rb", "1.1.5"], ["Beta4", "1.0"], ["1.0-fbc56d3", "1.0-b77b159"], ["1.5.1_and_sequences", "1.5.1"]];
  ok(unsure.every(([a, b]) => Number.isNaN(C(a, b))) && unsure.every(([a, b]) => L.hubNewer(a, b)) && !L.hubNewer("1.6.1", "1.6.1") && !L.hubNewer("1.6.0", "1.6.1"),
     "versions: unsure ones (a hash, a tag, Beta4 vs 1.0) are NaN and count as the Hub's newer; equal or older do not");

  // newest wins
  const nat = (v, hv) => L.newestWins({ id: "felucca", version: hv, engines: ["native", "emu"], native: { core: "felucca", version: v }, defaultEngine: "native" });
  ok(nat("1.6.1", "1.6.2").defaultEngine === "emu" && nat("1.6.1", "1.6.2").nativeBehind && nat("1.6.1", "1.6.1").defaultEngine === "native" && !nat("1.6.1", "1.6.1").nativeBehind,
     "default engine: the Hub's 1.6.2 over native 1.6.1 -> emu; equal -> native");
  const fe = nat("1.6.1", "1.6.2");
  ok(L.chooseEngine(fe, "native", {}) === "native" && L.chooseEngine(fe, null, {}) === "emu"
     && L.chooseEngine(fe, null, { engine: { felucca: "native" } }) === "emu"
     && L.chooseEngine(fe, null, { engine: { felucca: "native" }, engineAt: { felucca: "1.6.2" } }) === "native"
     && L.chooseEngine(fe, null, { engine: { felucca: "native" }, engineAt: { felucca: "1.6.1" } }) === "emu"
     && L.chooseEngine(nat("1.6.1", "1.6.1"), null, { engine: { felucca: "emu" } }) === "emu",
     "default engine: ?engine=native forces native; a choice made at an older release yields to the newest");

  // the merge
  const snap = cat, hubSnap = JSON.parse(readFileSync(new URL("./data/hub-catalog.snapshot.json", import.meta.url), "utf8"));
  const hub = JSON.parse(JSON.stringify(hubSnap));
  const hf = hub.firmwares.find((f) => f.id === "felucca");
  Object.assign(hf, { version: "1.6.2", pkg: "fw/felucca-1.6.2.fwsc", sha256: "a".repeat(64), size: 123 });
  hub.firmwares = hub.firmwares.filter((f) => f.id !== "sloop" && f.id !== "amb");     // left the Hub: an emulated one, a native one
  hub.firmwares.push({ id: "newfw", name: "Newfw", kind: ["synth"], author: "Someone (Somewhere)", what: "A new synth: very new.", version: "0.1", pkg: "fw/newfw-0.1.fwsc", sha256: "b".repeat(64), size: 9 });
  hub.firmwares.push({ id: "remotefm1", name: "Impostor", version: "9.9", pkg: "fw/remotefm1-9.9.fwsc", sha256: "c".repeat(64) });
  const m = L.mergeLive(snap, hub, {});
  const mf = m.firmwares.find((f) => f.id === "felucca"), old = snap.firmwares.find((f) => f.id === "felucca");
  ok(m.live && mf.version === "1.6.2" && mf.emu.pkg === "https://thefirmwarehub.com/fw/felucca-1.6.2.fwsc" && mf.emu.sha256 === "a".repeat(64)
     && mf.native.wasm === old.native.wasm && mf.native.version === old.native.version && mf.defaultEngine === "emu" && mf.nativeBehind
     && mf.snapshot.version === old.version && mf.snapshot.emu.pkg === old.emu.pkg && mf.category === old.category && mf.tag === old.tag,
     "merge: a newer Hub version -> its version, package and SHA-256; native data kept; default emu; the snapshot's kept for a 404");
  const n = m.firmwares.find((f) => f.id === "newfw");
  ok(n && n.engines.join() === "emu" && n.author === "Someone" && n.category === "Synth" && n.tag === "New synth" && n.emu.pkg.endsWith("fw/newfw-0.1.fwsc"), "merge: a firmware new on the Hub appears, emulated");
  const amb = m.firmwares.find((f) => f.id === "amb");
  ok(!m.firmwares.some((f) => f.id === "sloop") && amb && amb.engines.join() === "native" && amb.defaultEngine === "native" && amb.offHub,
     "merge: a firmware that left the Hub disappears, unless native (then native only)");
  const lm = m.firmwares.find((f) => f.id === "loom");
  ok(lm && lm.offHub && lm.engines.join() === "native" && lm.defaultEngine === "native" && !lm.emu, "merge: LOOM-8, never on the Hub, stays native only");
  const rf = m.firmwares.find((f) => f.id === "remotefm1");
  ok(rf === snap.firmwares.find((f) => f.id === "remotefm1") && m.firmwares.filter((f) => f.id === "remotefm1").length === 1, "merge: RemoteFM1's own entry stays as deployed (same-origin package)");
  const same = L.mergeLive(snap, hubSnap, {});
  ok(same.firmwares.length === snap.firmwares.length && same.firmwares.every((f) => { const o = snap.firmwares.find((x) => x.id === f.id); return o && o.version === f.version && (o.emu && o.emu.pkg) === (f.emu && f.emu.pkg) && o.defaultEngine === f.defaultEngine && !f.snapshot; }),
     "merge: the snapshot's own Hub catalog changes nothing");

  // the Hub down / slow -> the snapshot
  const down = await L.liveCatalog(snap, { fetchHub: async () => { throw new TypeError("Failed to fetch"); } });
  const slow = await L.liveCatalog(snap, { timeoutMs: 30, fetchHub: (signal) => new Promise((res, rej) => { signal.addEventListener("abort", () => rej(new Error("aborted"))); }) });
  const up = await L.liveCatalog(snap, { fetchHub: async () => hub });
  ok(!down.live && down.firmwares === snap.firmwares && !slow.live && /no answer/.test(slow.liveError) && up.live && up.firmwares.find((f) => f.id === "felucca").version === "1.6.2",
     "live catalog: the Hub down or past the timeout -> the deployed snapshot; up -> merged");

  // a gone package: the live catalog once more, then the snapshot's
  const pkgs = { "https://thefirmwarehub.com/fw/felucca-1.6.3.fwsc": "163", [old.emu.pkg]: "161" };
  const asked = [];
  const fetchPackage = async (p) => { asked.push(p.package.url); if (!pkgs[p.package.url]) throw new Error(`${p.package.url}: 404`); return { bytes: new TextEncoder().encode(pkgs[p.package.url]) }; };
  let rechecks = 0;
  const fresh163 = { ...mf, version: "1.6.3", emu: { ...mf.emu, pkg: "https://thefirmwarehub.com/fw/felucca-1.6.3.fwsc" } };
  const g1 = await L.packageFor(mf, { fetchPackage, recheck: async () => { rechecks++; return fresh163; } });
  ok(g1.entry.version === "1.6.3" && new TextDecoder().decode(g1.bytes) === "163" && rechecks === 1 && asked.join() === [mf.emu.pkg, fresh163.emu.pkg].join(),
     "404: the Hub's catalog once more -> its newer package");
  asked.length = 0; rechecks = 0;
  const g2 = await L.packageFor(mf, { fetchPackage, recheck: async () => { rechecks++; return mf; } });
  ok(g2.entry.version === old.version && g2.entry.fromSnapshot && new TextDecoder().decode(g2.bytes) === "161" && rechecks === 1 && asked.join() === [mf.emu.pkg, old.emu.pkg].join()
     && g2.entry.defaultEngine === "native",
     "404: nothing newer on the Hub -> the snapshot's package and version (native the default again)");
  let shaErr = null;
  try { await L.packageFor(mf, { fetchPackage: async () => { throw new Error("x: SHA-256 1, the catalog says 2"); }, recheck: async () => { rechecks = 99; return null; } }); } catch (e) { shaErr = e.message; }
  ok(/SHA-256/.test(shaErr) && rechecks !== 99 && L.isGone(new TypeError("Failed to fetch")) && L.isGone(new Error("u: 404")) && !L.isGone(new Error("u: 500")),
     "404: a wrong SHA-256 is reported, not fallen back from");

  // the browser's engine filter
  const all = L.browse(m.firmwares, {}), nativeOnly = L.browse(m.firmwares, { engine: "native" }), emuOnly = L.browse(m.firmwares, { engine: "emu" });
  ok(all.length === m.firmwares.length && nativeOnly.every((f) => f.native || f.engines.includes("rfm1")) && nativeOnly.length === m.firmwares.filter((f) => f.native || f.engines.includes("rfm1")).length
     && nativeOnly.some((f) => f.id === "fizz")
     && emuOnly.every((f) => f.engines.includes("emu") && !f.emuNote) && !emuOnly.some((f) => f.id === "bubba" || f.id === "amb") && emuOnly.some((f) => f.id === "felucca"),
     "filter: All everything; Native the cores and the site's .rfm1 (FIZZ); Emulated what fm1-emu runs (not bubba, not a native-only one)");
  // blocked (live.js BLOCKED): Bubba Machine bricks FM-1s; never listed, from the snapshot or the live Hub
  ok(L.BLOCKED.has("bubba") && !m.firmwares.some((f) => f.id === "bubba") && !cat.firmwares.some((f) => f.id === "bubba")
     && L.unblocked([{ id: "bubba" }, { id: "felucca" }]).map((f) => f.id).join() === "felucca",
     "blocked: Bubba Machine is in neither the site's catalog nor the live Hub's list");
  ok(L.browse(m.firmwares, { engine: "native", cat: "Groovebox", q: "fel" }).map((f) => f.id).join() === "felucca,melodee,pigeon,skiff" && L.browse(m.firmwares, { engine: "emu", q: "zzzz" }).length === 0,
     "filter: combines with a category chip and the search (Melodee's, PIGEON's, Skiff's blurbs name Felucca)");
  const cvN = L.cardView(mf, "native"), cvE = L.cardView(mf, "emu"), cvA = L.cardView(mf, "all");
  ok(cvN.version === mf.native.version && cvN.note === "Hub: 1.6.2" && cvN.engine === "native" && cvE.version === "1.6.2" && cvE.engine === "emu" && !cvE.note
     && cvA.version === "1.6.2" && cvA.note === `native: ${mf.native.version}` && cvA.engine === null && L.cardView(snap.firmwares.find((f) => f.id === "fimba"), "native").note === null,
     "filter: Native cards show the native version (a note when behind) and start native; Emulated the Hub's and start emu; All the default");
}

// ---- a save carried to a new version (js/saves.js Carry)
{
  const S = await import("./js/saves.js"), { compareVersions } = await import("./js/live.js");
  const store = [], decided = new Map();
  const io = { list: async (fw) => store.filter((r) => r.fw === fw),
    put: async (fw, engine, version, name, bytes) => { const i = store.findIndex((r) => r.fw === fw && r.engine === engine && r.version === version && r.name === name); const r = { fw, engine, version, name, bytes: new Uint8Array(bytes), saved: new Date(Date.now() + store.length).toISOString() }; if (i >= 0) store[i] = r; else store.push(r); return r; },
    decisions: { get: (k) => decided.get(k), set: (k, v) => decided.set(k, v) }, compare: compareVersions };
  await io.put("felucca", "emu", "1.6.1", S.AUTOSAVE, [1, 2, 3]);
  await io.put("felucca", "native", "1.6.1", S.AUTOSAVE, [9, 9]);
  await io.put("felucca", "emu", "1.5.0", "old", [5]);
  const c1 = new S.Carry(io);
  const o = await c1.check("felucca", "emu", "1.6.2");
  ok(o && o.from === "1.6.1" && o.to === "1.6.2" && o.engine === "emu" && o.rec.name === S.AUTOSAVE && (await c1.check("felucca", "emu", "1.6.2")) === null,
     "carry: 1.6.2 has no save, 1.6.1 has one (emu) -> offered once in a page");
  const n = await c1.answer(o, true);
  const at162 = store.filter((r) => r.version === "1.6.2"), at161 = store.find((r) => r.engine === "emu" && r.version === "1.6.1");
  ok(n && at162.length === 1 && at162[0].engine === "emu" && at162[0].name === S.AUTOSAVE && at162[0].bytes.join() === "1,2,3" && at161 && at161.bytes.join() === "1,2,3"
     && (await new S.Carry(io).check("felucca", "emu", "1.6.2")) === null,
     "carry: yes copies the flash to 1.6.2's Autosave, keeps 1.6.1's as the backup, and is not asked again");
  const c2 = new S.Carry(io);
  const on = await c2.check("felucca", "native", "1.6.3");
  ok(on && on.engine === "native" && on.rec.bytes.join() === "9,9", "carry: native offers the native save only (engine kinds not mixed)");
  await c2.answer(on, false);
  ok((await new S.Carry(io).check("felucca", "native", "1.6.3")) === null && !store.some((r) => r.version === "1.6.3"), "carry: no starts fresh and stops asking for that version");
  ok((await new S.Carry(io).check("felucca", "emu", "1.4.0")) === null && (await new S.Carry(io).check("felucca", "mock", "1.6.9")) === null
     && (await new S.Carry(io).check("fomni", "emu", "0.5")) === null, "carry: never from a newer version, never on the test engine, nothing to carry -> no offer");
  // shown, not answered (a reload): again; a version that had saves before any offer: never
  const c3 = new S.Carry(io);
  const o3 = await c3.check("felucca", "emu", "1.7");
  await io.put("felucca", "emu", "1.7", S.AUTOSAVE, [7]);                     // (the fresh boot's own autosave)
  ok(o3 && (await new S.Carry(io).check("felucca", "emu", "1.7")) && (await new S.Carry(io).check("felucca", "emu", "1.6.2")) === null,
     "carry: an unanswered offer comes back at the next load; a version with saves already is not asked about");
  const b = S.parseBackup(S.backupJson(store));
  ok(b.length === store.length && b.some((r) => r.version === "1.6.1" && r.engine === "emu"), "carry: the export holds the backup with the rest");
}

// ---- the emulated CPU clock (js/cpu.js)
{
  const P = await import("./js/cpu.js");
  ok(P.mhzFor("choralroot", {}).mhz === 320 && P.mhzFor("choralroot", {}).choice === "auto"
     && P.MHZ_CHOICES.join() === "auto,80,120,160,240,320,360" && P.inDeviceRange(320) && P.inDeviceRange(360) && !P.inDeviceRange(240),
     "cpu: the default is Auto at 320 MHz; choices Auto 80 120 160 240 320 360 (no overclock)");
  let prefs = {};
  Object.assign(prefs, P.pickMhz(120));
  const saved = JSON.parse(JSON.stringify(prefs));                           // (through localStorage)
  ok(P.mhzFor("choralroot", saved).mhz === 120 && P.mhzFor("choralroot", saved).choice === 120 && P.mhzFor("felucca", saved).mhz === 120
     && P.mhzFor("x", { cpuMhz: 100 }).mhz === 320 && P.mhzFor("x", { cpuMhz: 640 }).mhz === 320,
     "cpu: a pick is one for every firmware (switching firmware keeps it); 100 and 640 are no choice");
  // Auto, too slow: load above 80 % for 2 s (after the 4 s grace) -> 320
  const run = (g, samples) => { for (const [t, load, late] of samples) { const r = g.feed({ load, lateMs: late || 0 }, t); if (r) return [t, r]; } return null; };
  const busy = (from, to, load, late = 0) => { const s = []; for (let t = from; t <= to; t += 500) s.push([t, load, late]); return s; };
  const g = new P.Governor({ choice: "auto", mhz: 320, now: 0 });
  const r = run(g, [...busy(500, 3500, 0.99), ...busy(4000, 5000, 0.5), ...busy(5500, 9000, 0.9)]);
  ok(r && r[1].step === 240 && r[0] === 7500, `cpu: Auto, load 90 % for 2 s after the boot's grace -> steps to 240 MHz (at ${r && r[0]} ms)`);
  prefs = { ...P.pickMhz("auto"), ...P.stepDown(120) };
  ok(P.mhzFor("x", prefs).mhz === 120 && P.mhzFor("felucca", prefs).mhz === 120 && P.mhzFor("melodee", prefs, { cores: 2 }).mhz === 120
     && [320, 240, 160, 120].map(P.nextStep).join() === "240,160,120,80" && P.nextStep(80) === null,
     "cpu: 320 -> 240 -> 160 -> 120 -> 80 (the floor); Auto's step is kept for the next firmwares too (never up by itself)");
  const gl = new P.Governor({ choice: "auto", mhz: 240, now: 0 });
  const rl = run(gl, busy(4000, 9000, 0.3, 70));
  ok(rl && rl[1].step === 160, "cpu: Auto, dropouts adding up (70 ms late a report) -> the next step down");
  ok(run(new P.Governor({ choice: "auto", mhz: 320, now: 0 }), [...busy(4000, 20000, 0.7), ...busy(20500, 21500, 0.95), ...busy(22000, 40000, 0.6, 10)]) === null,
     "cpu: Auto, 70 % load and short spikes -> stays");
  const gm = new P.Governor({ choice: 360, mhz: 360, now: 0 }), rm = run(gm, busy(4000, 9000, 0.95));
  ok(rm && rm[1].warn && !rm[1].step && gm.feed({ load: 0.99 }, 10000) === null, "cpu: a manual 360 never changes; it warns once");
  ok(run(new P.Governor({ choice: "auto", mhz: 80, now: 0 }), busy(4000, 9000, 0.95))[1].warn, "cpu: Auto at the 80 MHz floor, still too slow -> a warning, no lower step");
  // headroom before the audio breaks: the busiest stretch (peak) or the browser's glitch count
  const feed = (g, samples) => { for (const [t, m] of samples) { const r = g.feed(m, t); if (r) return [t, r]; } return null; };
  const peaky = []; for (let t = 4000; t <= 9000; t += 500) peaky.push([t, { load: 0.6, peak: 0.97 }]);
  const rp = feed(new P.Governor({ choice: "auto", mhz: 320, now: 0 }), peaky);
  ok(rp && rp[1].step === 240 && rp[0] === 5000, `cpu: Auto, mean 60 % but its busiest 21 ms above 95 % in 3 of 4 reports -> 240 (at ${rp && rp[0]} ms)`);
  const oneSpike = []; for (let t = 4000; t <= 20000; t += 500) oneSpike.push([t, { load: 0.7, peak: t % 2500 ? 0.8 : 1.2 }]);
  ok(feed(new P.Governor({ choice: "auto", mhz: 320, now: 0 }), oneSpike) === null, "cpu: Auto, a peak now and then (1 report in 5) -> stays");
  const gl3 = []; let n = 40; for (let t = 1000; t <= 9000; t += 500) { if (t >= 6000) n += 1; gl3.push([t, { load: 0.5, peak: 0.6, glitches: t < 4000 ? (n += 10) : n }]); }
  const rg = feed(new P.Governor({ choice: "auto", mhz: 320, now: 0 }), gl3);
  ok(rg && rg[1].step === 240 && rg[0] === 7000, `cpu: Auto, 3 glitches within 3 s (the browser's count; boot glitches don't count) -> 240 (at ${rg && rg[0]} ms)`);
  ok(feed(new P.Governor({ choice: "auto", mhz: 320, now: 0 }), busy(4000, 9000, 0.78).map(([t, l]) => [t, { load: l, peak: 0.9, glitches: 5 }])) === null,
     "cpu: Auto, 78 % with a 90 % peak and no new glitches -> stays");
  ok(P.mhzFor("melodee", {}, { cores: 4 }).mhz === 240 && P.mhzFor("felucca", {}, { cores: 4 }).mhz === 320 && P.mhzFor("melodee", {}, { cores: 8 }).mhz === 320
     && P.mhzFor("melodee", {}, {}).mhz === 320 && P.mhzFor("melodee", { cpuMhz: 360 }, { cores: 2 }).mhz === 360,
     "cpu: a weak host (4 cores or fewer) starts Auto one step lower for a dual-core firmware; a pick or an unknown host does not");
  Object.assign(prefs, P.pickMhz("auto"));
  ok(P.mhzFor("x", prefs).mhz === 320, "cpu: picking Auto again starts at 320");
  ok(["choralroot", "melodee", "sloopdx", "fm106", "coralflower"].every((id) => P.DUAL_CORE.has(id) && cat.firmwares.some((f) => f.id === id)), "cpu: the dual-core firmwares (CPU-heavy) are in the catalog");
}

// ---- orders
ok([...Array(14).keys()].map(labelToMatrix).join() === "2,3,4,5,6,7,8,9,10,11,12,13,0,1", "buttons: label -> matrix (OCT- 0, OCT+ 1, FX 2 .. REC 13)");
ok([0, 1, 2, 3, 4, 5, 6].map(roleToMatrix).join() === "0,1,6,2,3,4,5", "encoders: role -> matrix (SELECT ALGO K1..K4 PRESETS)");
const led = ledIndexOf(DEFAULT_KEYMAP);
ok(led[14] === 3 * 4 + 3 && led[13] === 7 * 4 + 1 && led[0] === 3, "LEDs: key 0 at (column 3, line 3), REC at (7, 1), OCT- at (0, 3)");

// ---- controls -> the engine's panel
let msgs = [];
const c = new Controls((m) => msgs.push(m));
c.holdKey(0, SRC.KEY, true); c.holdKey(26, SRC.POINTER, true, 90);
c.holdBtn(B.FX, SRC.KEY, true); c.holdBtn(B.OCTDN, SRC.KEY, true);
c.turn(E.PRESETS, 3); c.turn(E.K1, -2);
const last = msgs.at(-1);
ok(last.keys === ((1 | (1 << 26)) >>> 0) && msgs[1].keyVel[26] === 90, "controls: keys as bits, a velocity kept");
ok(last.buttons === ((1 << 2) | 1), "controls: FX -> matrix 2, OCT- -> matrix 0");
ok(msgs.at(-2).enc[6] === 3 && last.enc[2] === -2 && last.enc[6] === 0, "controls: encoder deltas once each, matrix order");
c.holdKey(0, SRC.REMOTE, true); c.holdKey(0, SRC.KEY, false);
ok(msgs.at(-1).keys & 1, "controls: a key held by two sources stays down until both let go");
c.releaseSrc(SRC.REMOTE);
ok(!(msgs.at(-1).keys & 1), "controls: releasing a source lets its keys go");
c.holdKey(3, SRC.REMOTE, true, 70); c.leanKey(3, 40);
ok(msgs.at(-1).keyVel[3] === 70 && msgs.at(-1).keyLean[3] === 40, "controls: the FM-1's velocity and pressure (keyLean 0..100) to the engine");
const nLean = msgs.length; c.leanKey(3, 40); c.leanKey(5, 30);
ok(msgs.length === nLean, "controls: an unchanged lean, or one for a key not held, sends nothing");
c.holdKey(3, SRC.REMOTE, false);
ok(msgs.at(-1).keyLean[3] === 0 && msgs.at(-1).keyVel[3] === 0, "controls: a released key's lean back to 0");

// ---- host: down and up between two quanta is a tap
const pm = new PanelMerge();
pm.add({ keys: 4, buttons: 0, master: 700 }); pm.add({ keys: 0, buttons: 0 });
let p = pm.take();
ok(p.keys === 0 && p.taps && p.taps.keys === 4 && p.master === 700, "host: a key pressed and released within a quantum arrives as a tap");
pm.add({ keys: 4, buttons: 0 }); p = pm.take(); pm.add({ keys: 0, buttons: 0 }); p = pm.take();
ok(!p.taps, "host: a key the engine saw down is a plain release, not a tap");
pm.add({ keys: 8, buttons: 0, keyVel: Uint8Array.from({ length: 27 }, (_, k) => (k === 3 ? 70 : 0)), keyLean: Uint8Array.from({ length: 27 }, (_, k) => (k === 3 ? 55 : 0)) });
p = pm.take();
ok(p.keyVel[3] === 70 && p.keyLean[3] === 55, "host: keyVel and keyLean reach the engine's setPanel");

// ---- keymap (FM1VST's)
ok(hintText(KM.KEY, 8) === "F4/W" && hintText(KM.BTN, B.FX) === "F5/C" && hintText(KM.KEY, 7) === "5", "keymap: the panel's hints as FM1VST prints them");
ok(new Set(KEYMAP.map((e) => e.code)).size === KEYMAP.length, "keymap: one action per physical key");

// ---- themes stay legible
ok(PRESETS.every((t) => contrast(hex(t.keyText), hex(t.key)) >= 4.5 && contrast(hex(t.label), hex(t.body)) >= 4.5), "themes: legends and labels readable (4.5:1) on every preset");
{ // My theme: the app's derivation keeps it legible whatever the five colours
  const picks = [{ body: "#FFFFFF", key: "#FFFF00", knob: "#FFFFFF", led: "#00FF00", bezel: "#000000" }, { body: "#000000", key: "#101010", knob: "#000000", led: "#FF0000", bezel: "#333333" },
    { body: "#7F7F7F", key: "#808080", knob: "#777777", led: "#FFFFFF", bezel: "#111111" }];
  ok(picks.every((c) => { const t = derived(c); return contrast(hex(t.keyText), hex(t.key)) >= 4.5 && contrast(hex(t.label), hex(t.body)) >= 4.4 && t.name === CUSTOM_NAME; }),
     "themes: My theme's legends and labels stay readable, from any five colours");
  ok(presetNamed("Emulator") === null && presetNamed("tangerine").name === "Tangerine" && presetNamed(CUSTOM_NAME, picks[0]).body === "#FFFFFF",
     "themes: presets by name (an old FM1VST name is unknown: the default applies); My theme from the stored colours");
  ok(PRESETS.every((t) => contrast(accentOf(t), hex("#211E19")) >= 3), "themes: the sheet's accent reads on the sheet for every preset");
}

// ---- the mock engine, as API.md says
const eng = await createEngine({ sampleRate: 48000, files: {}, flash: null, options: { name: "Test" } });
const info = eng.info();
ok(ENGINE.name === "mock" && info.id && "latencyFrames" in info && "keymap" in info && "buttonNames" in info, "mock: info() has the API's fields");
const L = new Float32Array(128), R = new Float32Array(128);
let s0 = eng.screen().seq, peak = 0;
eng.setPanel({ keys: 1 << 7, buttons: 0, enc: new Int32Array(7), master: 900, keyVel: new Uint8Array(27) });
for (let i = 0; i < 400; i++) { eng.render(L, R); for (const v of L) peak = Math.max(peak, Math.abs(v)); }
ok(peak > 0.01, "mock: a held key sounds");
ok(eng.screen().pixels.length === 240 * 240 && eng.screen().seq !== s0 && eng.screen().pixels.some((v) => v !== 0), "mock: a 240x240 screen that is not blank and moves");
ok(eng.leds().levels.length === 44 && eng.leds().levels[led[14 + 7]] === 255, "mock: the held key's LED lit");
const f0 = eng.flash().seq;
eng.setPanel({ keys: 0, buttons: 1 << 9, enc: new Int32Array(7), master: 900 });
ok(eng.flash().seq !== f0 && eng.flash().bytes[4] === 1, "mock: SAVE changes the flash");
eng.midiIn(Uint8Array.from([0x90, 60, 100]));
ok(eng.midiOut().length === 3 && eng.midiOut().length === 0, "mock: MIDI in echoes notes out once");
ok(eng.halted() === 0, "mock: not halted");
eng.dispose();

// ---- the start overlay's key hint: the panel's own letters (FM1VST's map), every one of them a note key
const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const hint = [...(/<div id="start"[\s\S]*?<\/div>\s*<div id="toast"/.exec(html) || [""])[0].matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((m) => m[1]);
const notes = hint.slice(0, -2), octave = hint.slice(-2);
ok(notes.join("") === "SDFGHJKL" && notes.every((k) => KEYMAP.some((e) => e.code === "Key" + k && e.kind === KM.KEY && hintText(KM.KEY, e.idx) === k))
   && octave.join() === "Z,X", "start overlay: the key hint shows the panel's own letters (S D F G H J K L, Z X)");

// ---- my FM-1: what the header, the overlay and the sheet show (fm1-link.js)
const V = (st) => viewOf({ state: "idle", ...st });
ok(V({}).tone === "off" && V({}).label === "Connect FM-1", "fm1: idle -> grey, Connect FM-1");
ok(V({ state: "searching", quiet: true }).tone === "off", "fm1: a quiet search (auto-connect) stays grey");
ok(V({ state: "searching" }).tone === "busy" && V({ state: "starting" }).tone === "busy" && V({ state: "searching" }).live, "fm1: a click's search, starting -> amber, pulsing");
const vOn = V({ state: "connected", transport: "bulk", unit: { fwVer: "0.3" } });
ok(vOn.tone === "on" && vOn.label === "FM-1 connected" && vOn.via === "USB" && V({ state: "connected", transport: "midi" }).via === "MIDI", "fm1: connected -> green, FM-1 connected, USB / MIDI");
ok(V({ state: "connected", transport: "midi", ports: { name: 'midi "FM-1 1F2D"' } }).via === "Bluetooth" &&
   V({ state: "connected", transport: "midi", ports: { name: 'midi "FM-1"' } }).via === "MIDI" &&
   V({ state: "connected", transport: "midi", ports: { name: 'midi "ChoralRoot FM-1"' } }).via === "MIDI" &&
   / over Bluetooth, RemoteFM1 0\.2\.0/.test(V({ state: "connected", transport: "midi", ports: { name: 'midi "FM-1 00AF"' }, unit: { fwVer: "0.2.0" } }).detail),
   "fm1: RemoteFM1 0.2 over Bluetooth MIDI (its port \"FM-1 1F2D\") says Bluetooth");
const vErr = V({ state: "error", why: "MIDI access (with SysEx) was refused" });
ok(vErr.tone === "bad" && /allow MIDI/.test(vErr.title) && /try again/.test(vErr.title), "fm1: an error -> red, the reason (and the retry) in the tooltip");
ok(viewOf({ state: "searching" }, true).tone === "bad", "fm1: nothing answered a click -> red");

{ // the link over a stand-in remote: a click's search that finds nothing turns red and goes on quietly
  const ls = new Set(), calls = [];
  let st = { state: "idle" }, timer = null;
  const fake = { get status() { return st; }, onStatus: (cb) => ls.add(cb), connect: async (o) => { calls.push(["connect", o]); push({ state: "searching" }); },
    disconnect: async () => { calls.push(["disconnect"]); push({ state: "idle" }); }, setQuiet: (q) => { calls.push(["quiet", q]); push({ ...st, quiet: q }); },
    autoConnect: async () => { calls.push(["auto"]); return { midi: "granted" }; } };
  const push = (s) => { st = s; for (const cb of ls) cb(s); };
  const link = new Fm1Link(fake, { searchMs: 10000, setTimer: (f) => (timer = f), clearTimer: () => { timer = null; } });
  const seen = [];
  link.on((v) => seen.push(v.tone));
  await link.auto();
  link.connect();
  ok(calls[0][0] === "auto" && calls[1][0] === "connect" && calls[1][1] === undefined && link.view().tone === "busy", "fm1 link: auto() at load; a click connects (with its gesture) -> amber");
  timer();
  ok(link.view().tone === "bad" && calls.some((c) => c[0] === "quiet" && c[1] === true), "fm1 link: no answer in 10 s -> red, the search goes on quietly");
  push({ state: "starting", quiet: true }); push({ state: "connected", transport: "midi", quiet: true });
  ok(link.view().tone === "on" && !link.notFound, "fm1 link: the unit answers later -> green");
  link.disconnect();
  ok(link.view().tone === "off" && seen.includes("busy") && seen.includes("bad") && seen.includes("on"), "fm1 link: disconnect -> grey; every state reached the subscribers");
}
{ // the browser's MIDI prompt pending (remote.js status.midiPrompt): said, not mistaken for "no FM-1 answered"
  const vp = V({ state: "searching", midiPrompt: true });
  ok(vp.tone === "busy" && vp.prompt && vp.detail === MIDI_PROMPT_TEXT && /Allow MIDI: your browser is asking/.test(vp.title), "fm1: MIDI prompt pending -> amber, \"Allow MIDI: your browser is asking\"");
  ok(viewOf({ state: "searching", midiPrompt: true }, true).detail === MIDI_PROMPT_TEXT, "fm1: the prompt wins over \"nothing answered\"");
  ok(errorText("MIDI is blocked for this site (its permission is denied)") === MIDI_DENIED_TEXT && /site-settings icon/.test(MIDI_DENIED_TEXT),
     "fm1: a site with MIDI denied -> how to allow it again (site settings)");
  ok(/allow MIDI/.test(errorText("MIDI access (with SysEx) was refused")), "fm1: a refusal at the prompt keeps its text");
  const ls = new Set(), timers = [];
  let st = { state: "idle" }, connects = 0;
  const fake = { get status() { return st; }, onStatus: (cb) => ls.add(cb), connect: async () => { connects++; }, disconnect: async () => { push({ state: "idle" }); }, setQuiet: (q) => push({ ...st, quiet: q }) };
  const push = (x) => { st = x; for (const cb of ls) cb(x); };
  const link = new Fm1Link(fake, { setTimer: (f, ms) => { const t = { f, ms, live: true }; timers.push(t); return t; }, clearTimer: (t) => { t.live = false; } });
  const fire = (ms) => { for (const t of timers.filter((t) => t.live && t.ms === ms)) { t.live = false; t.f(); } };
  link.connect(); push({ state: "searching" }); push({ state: "searching", midiPrompt: true });
  fire(10000);
  ok(link.view().tone === "busy" && link.view().prompt && !link.notFound, "fm1 link: 10 s on the prompt -> still \"Allow MIDI\", not red");
  fire(30000);
  const late = link.view();
  ok(late.tone === "bad" && late.label === "Try again" && late.detail === MIDI_LATE_TEXT && /try again/.test(late.detail), "fm1 link: 30 s on the prompt -> the hint stays, red, Try again");
  link.connect();
  ok(connects === 2 && link.view().tone === "busy" && link.view().prompt, "fm1 link: Try again -> asks again, amber");
  push({ state: "searching" });
  ok(link.view().tone === "busy" && !link.view().prompt, "fm1 link: allowed -> searching for the FM-1");
  fire(10000);
  ok(link.view().tone === "bad" && link.notFound, "fm1 link: then 10 s with no FM-1 -> red, as before");
}

// ---- my FM-1 with the real remote.js and libremotefm1 (WASM) against fake units: auto-connect at load
const BUILT = new URL("../build/remote/", import.meta.url);
if (!existsSync(new URL("remotefm1.mjs", BUILT)) || !existsSync(new URL("fakeunit.mjs", BUILT))) {
  console.log("fm1 auto-connect with remote.js: skipped (web/remote/build.sh not run)");
} else {
  const { default: createRemoteFM1 } = await import(new URL("remotefm1.mjs", BUILT).href);
  const { default: createFakeUnit } = await import(new URL("fakeunit.mjs", BUILT).href);
  const { RemoteFM1 } = await import("../remote/remote.js");
  const { createWorld } = await import("../remote/test/fakeworld.mjs");
  const settle = () => new Promise((r) => setImmediate(r));
  async function page(perm, build) {
    const w = await createWorld(createFakeUnit, { start: 3 });
    w.midiPerm = perm;
    w.keystep = w.addOther("Arturia KeyStep 37");
    w.iac = w.addOther("IAC Driver Bus 1");
    if (build) build(w);
    const remote = new RemoteFM1({ navigator: w.navigator, now: () => w.t, timers: false, module: createRemoteFM1 });
    const link = new Fm1Link(remote, { setTimer: () => 0, clearTimer: () => {} });
    const run = async (ms) => { for (let i = 0; i < ms; i++) { w.step(1); remote.tick(); if ((i & 3) === 3) await settle(); } await settle(); };
    await link.auto();
    return { w, remote, link, run };
  }
  const quietOthers = (w) => w.keystep.bytes === 0 && w.iac.bytes === 0;
  {
    const { w, link, run } = await page("granted", (w) => { w.unit = w.addUnit({ midiName: "FM-1", bulk: true }); });
    await run(2000);
    ok(link.view().tone === "on" && link.view().via === "MIDI" && w.requestDeviceFilters.length === 0 && quietOthers(w),
       "fm1 auto: MIDI granted -> connected at load (MIDI), no requestDevice, nothing to other ports");
    await Promise.all([link.disconnect(), run(400)]);
  }
  {
    const { w, link, run } = await page("granted", (w) => { w.unit = w.addUnit({ midiName: "FM-1", bulk: true }); w.permitted.add(w.unit.usb); });
    await run(2000);
    ok(link.view().tone === "on" && link.view().via === "USB" && w.requestDeviceFilters.length === 0, "fm1 auto: MIDI granted, USB paired before -> connected over USB at load");
    await Promise.all([link.disconnect(), run(400)]);
  }
  for (const perm of ["prompt", "denied"]) {
    const { w, link, run } = await page(perm, (w) => { w.unit = w.addUnit({ midiName: "FM-1", bulk: true }); });
    await run(3000);
    ok(link.view().tone === "off" && w.midiRequests.length === 0 && w.requestDeviceFilters.length === 0 && w.unit.sent.length === 0 && quietOthers(w),
       `fm1 auto: MIDI ${perm} -> grey Connect FM-1; nothing asked, nothing sent`);
    if (perm === "prompt") {
      link.connect();                                         // the header's click
      await run(1500);
      ok(w.midiRequests.length === 1 && w.requestDeviceFilters.length === 1 && link.view().tone === "on", "fm1 click: asks for MIDI and opens the WebUSB chooser, then connected");
      await Promise.all([link.disconnect(), run(400)]);
    }
  }
  { // the unit's TRS MIDI in (MIDI_IN) through use-fm1.js into the site's MIDI in, as the computer's MIDI input goes
    if (typeof globalThis.addEventListener !== "function") globalThis.addEventListener = () => {};
    const { createFm1 } = await import("./js/use-fm1.js");
    const w = await createWorld(createFakeUnit, { start: 3 });
    w.midiPerm = "granted";
    w.unit = w.addUnit({ midiName: "FM-1", bulk: true });
    w.permitted.add(w.unit.usb);
    let remote = null;
    const mod = { RemoteFM1: class extends RemoteFM1 { constructor() { super({ navigator: w.navigator, now: () => w.t, timers: false, module: createRemoteFM1 }); remote = this; } } };
    const got = [], noop = () => {};
    const site = { panel: { key: noop, button: noop, turn: noop, master: noop, releaseAll: noop }, screen: () => ({ seq: 1, pixels: null }),
      on: noop, midiIn: (b) => got.push(...b) };
    const link = createFm1(site, mod);
    const run = async (ms) => { for (let i = 0; i < ms; i++) { w.step(1); remote.tick(); if ((i & 3) === 3) await settle(); } await settle(); };
    await link.auto();
    await run(2000);
    const m = [0x90, 60, 100, 0xC1, 7, 0xF8, 0xE0, 0, 64];
    w.trs(w.unit, Uint8Array.from(m));
    await run(10);
    ok(link.view().tone === "on" && link.view().via === "USB" && got.join() === m.join(),
       "fm1 TRS MIDI in: the unit's MIDI_IN (over USB bulk) -> site.midiIn, whole messages, in order");
    await Promise.all([link.disconnect(), run(400)]);
  }
  { // TOUCH (RemoteFM1 0.3.1): the unit's key velocity and pressure through use-fm1.js into the page's panel; the
    // sheet's "Velocity & pressure from my FM-1" off: none given
    const { createFm1 } = await import("./js/use-fm1.js");
    const w = await createWorld(createFakeUnit, { start: 3 });
    w.midiPerm = "granted";
    w.unit = w.addUnit({ midiName: "FM-1", bulk: true });
    w.permitted.add(w.unit.usb);
    let remote = null;
    const mod = { RemoteFM1: class extends RemoteFM1 { constructor(o) { super({ ...o, navigator: w.navigator, now: () => w.t, timers: false, module: createRemoteFM1 }); remote = this; } } };
    const keys = [], leans = [], noop = () => {};
    const site = { panel: { key: (k, d, v) => keys.push([k, d, v | 0].join()), lean: (k, v) => leans.push([k, v].join()), button: noop, turn: noop, master: noop, releaseAll: noop },
      screen: () => ({ seq: 1, pixels: null }), on: noop, midiIn: noop };
    const link = createFm1(site, mod, { keyTouch: true });
    const run = async (ms) => { for (let i = 0; i < ms; i++) { w.step(1); remote.tick(); if ((i & 3) === 3) await settle(); } await settle(); };
    await link.auto();
    await run(2000);
    ok(link.status.unit && link.status.unit.touch === true && w.touch(w.unit) === 3, "fm1 TOUCH: the unit asked for velocity + pressure");
    w.keyVel(w.unit, 9, 1, 87); await run(10);
    w.press(w.unit, 9, 64); await run(10);
    ok(keys.includes("9,true,87") && leans.includes("9,50"), `fm1 TOUCH: key 9 at 87, pressure 64 -> lean 50 (${keys.join(" ")} | ${leans.join(" ")})`);
    w.keyVel(w.unit, 9, 0, 0); await run(10);
    link.setKeyTouch(false); await run(10);
    keys.length = 0;
    w.keyVel(w.unit, 9, 1, 87); await run(10);
    ok(w.touch(w.unit) === 0 && keys.includes("9,true,0"), "fm1 TOUCH off: the unit asked for neither; the key's velocity none given");
    await Promise.all([link.disconnect(), run(400)]);
  }
  { // a click with the browser's prompt left unanswered, then allowed
    const { w, link, run } = await page("prompt", (w) => { w.unit = w.addUnit({ midiName: "FM-1" }); });
    const ask = w.navigator.requestMIDIAccess;
    let allow = null;
    w.navigator.requestMIDIAccess = (o) => new Promise((r) => { allow = () => r(ask(o)); });
    link.connect();
    await run(1500);
    ok(link.view().tone === "busy" && link.view().prompt && link.view().detail === MIDI_PROMPT_TEXT, "fm1 click, MIDI prompt pending: \"Allow MIDI: your browser is asking\"");
    allow();
    await run(2000);
    ok(link.view().tone === "on" && !link.status.midiPrompt, "fm1 click: allowed -> the hint goes, connected");
    await Promise.all([link.disconnect(), run(400)]);
  }
  { // a click on a site whose MIDI is denied, no USB unit: how to allow it again, nothing asked
    const { w, link, run } = await page("denied", (w) => { w.unit = w.addUnit({ midiName: "FM-1" }); });
    link.connect();
    await run(1500);
    ok(link.view().tone === "bad" && link.view().detail === MIDI_DENIED_TEXT && w.midiRequests.length === 1, "fm1 click, MIDI denied for the site: how to re-allow it (site settings)");
    await Promise.all([link.disconnect(), run(400)]);
  }
  {
    const { w, link, run } = await page("granted");
    await run(3000);
    ok(link.view().tone === "off" && quietOthers(w), "fm1 auto: no FM-1 plugged in -> grey, nothing sent to the KeyStep or IAC");
    const stock = w.addUnit({ midiName: "FM-1", name: "FM-1_015", proto: 1 });
    w.plugIn(stock);
    await run(8000);
    const n = stock.cmds.filter((c) => c === 1).length;
    ok(link.view().tone === "off" && n >= 3 && n <= 5 && stock.cmds.every((c) => c === 1), `fm1 auto: a stock FM-1 plugged in -> stays grey; ${n} HELLOs in 8 s, nothing else`);
    w.unplug(stock); await run(2500);
    const unit = w.addUnit({ midiName: "ChoralRoot FM-1" });
    w.plugIn(unit);
    await run(2500);
    ok(link.view().tone === "on" && quietOthers(w) && w.requestDeviceFilters.length === 0, "fm1 auto: a RemoteFM1 unit plugged in later -> connected, no requestDevice");
    await Promise.all([link.disconnect(), run(400)]);
  }
}


// ---- the tiles' pictures (js/fw-browser.js catalogImages): a card found by the .rfm1's id and by the Hub's, without its _
{
  const { catalogImages } = await import("./js/fw-browser.js");
  const cards = { chord_run: { image: "images/chord_run.webp" }, a_b: { image: "images/a_b.png" }, ab: { image: "images/ab.png" }, none: {} };
  const m = await catalogImages(async () => ({ ok: true, json: async () => ({ firmwares: cards }) }));
  const end = (id) => (m.get(id) || "").split("/").pop();
  ok(end("chord_run") === "chord_run.webp" && end("chordrun") === "chord_run.webp" && end("ab") === "ab.png" && end("a_b") === "a_b.png" && !m.has("none"),
     "tiles: a card's picture found under its id and without its _; a card with that very id first");
}
// ---- the tiles' own pictures (live.js hubCard, build_catalog.mjs data/tile-pictures.json): the Hub's card, else the
// site's emulator screenshot; the live merge takes a card the Hub has now and keeps the snapshot's picture otherwise
{
  const L = await import("./js/live.js"), G = await import("./tools/site_guard.mjs");
  const h = { id: "x", name: "X", version: "1", pkg: "fw/x-1.fwsc", sha256: "a".repeat(64), what: "A synth." };
  const withCard = L.siteEntry({ ...h, card: "fw/cards/x-1234abcd.w640.webp" }), bare = L.siteEntry(h);
  ok(withCard.image === "https://thefirmwarehub.com/fw/cards/x-1234abcd.w640.webp" && !("image" in bare)
     && L.hubCard({ card: "http://elsewhere.example/x.png" }) === null && L.hubCard({ card: 3 }) === null,
     "tile pictures: the Hub's card as a full https URL; none without one");
  const snap = { firmwares: [{ ...bare, image: "img/tiles/x.png" }, { ...bare, id: "y", name: "Y", image: "https://thefirmwarehub.com/fw/cards/y-old.webp" }] };
  const m = L.mergeLive(snap, { firmwares: [h, { ...h, id: "y", card: "fw/cards/y-new.webp" }, { ...h, id: "z", card: "fw/cards/z.webp" }] });
  const img = (id) => m.firmwares.find((f) => f.id === id).image;
  ok(img("x") === "img/tiles/x.png" && img("y") === "https://thefirmwarehub.com/fw/cards/y-new.webp" && img("z") === "https://thefirmwarehub.com/fw/cards/z.webp",
     "tile pictures: live merge keeps the site's screenshot, takes the Hub's newer card, a new firmware's card");
  const tp = JSON.parse(readFileSync(new URL("./data/tile-pictures.json", import.meta.url), "utf8")).firmwares;
  const bad = Object.entries(tp).filter(([id, t]) => {
    if (t.file !== `img/tiles/${id}.png`) return true;
    const b = readFileSync(new URL(t.file, import.meta.url));
    return b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(16) !== 240 || b.readUInt32BE(20) !== 240 || b.length > 1 << 20 || !/^[0-9a-f]{64}$/.test(t.sha256);
  });
  ok(Object.keys(tp).length >= 66 && !bad.length, `tile pictures: data/tile-pictures.json's files are there, 240 x 240 PNGs under 1 MiB${bad.length ? ` (not: ${bad.map(([id]) => id).join(", ")})` : ""}`);
  const tmp = join(tmpdir(), `catalog-tiles-${process.pid}.json`), hubFile = join(tmpdir(), `hub-tiles-${process.pid}.json`);
  const hs = JSON.parse(readFileSync(new URL("./data/hub-catalog.snapshot.json", import.meta.url), "utf8"));
  const [a, b] = Object.keys(tp);
  hs.firmwares.push({ ...h, id: a, name: a }, { ...h, id: b, name: b, card: "fw/cards/b.webp" });
  writeFileSync(hubFile, JSON.stringify(hs));
  execFileSync(process.execPath, [fileURLToPath(new URL("./tools/build_catalog.mjs", import.meta.url)), "--layout", "pages", "--hub", hubFile, "--out", tmp], { stdio: "ignore" });
  const bc = JSON.parse(readFileSync(tmp, "utf8")).firmwares;
  unlinkSync(tmp); unlinkSync(hubFile);
  ok(bc.find((f) => f.id === a).image === tp[a].file && bc.find((f) => f.id === b).image === "https://thefirmwarehub.com/fw/cards/b.webp",
     "tile pictures: build_catalog gives the site's screenshot where the Hub has no card, the card where it has one");
  const gw = (has) => G.guardSite({ catalog: { firmwares: bc }, has, expected: [], managers: { managers: [] } }).warnings.filter((w) => /tile picture/.test(w));
  ok(!gw(() => true).length && gw((p) => !p.startsWith("img/tiles/")).length === bc.filter((f) => /^img\/tiles\//.test(f.image || "")).length,
     "tile pictures: the deploy guard warns about a screenshot the site lacks (a Hub card is not checked)");
}

// ---- the running firmware's source link (live.js sourceOf): the version that runs, for every kind of firmware
{
  const { sourceOf } = await import("./js/live.js");
  const credits = cat.credits, F = (id) => cat.firmwares.find((f) => f.id === id);
  const fe = sourceOf(F("felucca"), "emu", credits), fn = sourceOf(F("felucca"), "native", credits);
  ok(fe.url === "https://github.com/hugelton/Felucca/tree/v1.6.1" && fe.ref === "v1.6.1" && !fe.glue
     && fe.title === "Felucca 1.6.1 by Leo Kuroshita (Hügelton Instruments) · GPL-3.0 (engines MIT) · source at v1.6.1", "source: emulated, the Hub's tree/<tag> URL as it is; the tooltip says author, licence, version");
  const bare = sourceOf({ id: "x", name: "X", version: "1.2", author: "a", source: "https://github.com/o/r", release: "https://github.com/o/r/releases/tag/v1.2" }, "emu");
  const noTag = sourceOf({ id: "x", name: "X", version: "1.2", author: "a", source: "https://github.com/o/r.git", release: "https://o.example/" }, "emu");
  ok(bare.url === "https://github.com/o/r/tree/v1.2" && bare.ref === "v1.2" && noTag.url === "https://github.com/o/r" && noTag.ref === null && /no release tag/.test(noTag.title),
     "source: a bare repo with a release tag -> /tree/<tag>; without one, the repo as it is");
  const jn = F("jiant").native;
  ok(fn.url === `${F("felucca").native.repo}/tree/${F("felucca").native.commit}` && /^[0-9a-f]{40}$/.test(F("felucca").native.commit) && fn.refKind === "commit"
     && fn.glue.url === `https://github.com/Quixotic7/FM1VST/tree/${credits.fm1vst.commit}/core-glue/felucca_web` && /source at commit [0-9a-f]{7}, the commit FM1VST builds/.test(fn.title)
     && sourceOf(F("jiant"), "native", credits).url === `https://github.com/juanjiant-bit/JIANT/tree/${jn.commit}`,
     "source: native, the core's pinned commit (FM1VST's submodule) and FM1VST's core-glue/<family>");
  const rf = sourceOf(F("remotefm1"), "emu", credits);
  ok(rf.url === "https://github.com/Quixotic7/RemoteFM1/tree/v" + F("remotefm1").version && rf.title.includes(` · ${F("remotefm1").license} · source at v`), "source: RemoteFM1, this repo at its release's tag");
  ok(sourceOf({ id: "local-FM-1.fwsc", name: "FM-1", local: true, source: null }, "emu") === null && sourceOf({ id: "y", name: "Y", source: null, repo: null }, "emu") === null && sourceOf(null, "emu") === null,
     "source: stock M-VAVE / a local .fwsc -> none");
  // the visitor's .rfm1 file (js/library.js): its manifest's source_url <repo>@<commit>, and its glue_url
  const { entryOf } = await import("./js/library.js");
  const re = entryOf({ sha256: "ab".repeat(32), fileName: "felucca-1.6.1.rfm1", size: 1072881, manifest: { rfm1: 1, abi: 6, id: "felucca", name: "Felucca", version: "1.6.1",
    license: "GPL-3.0-only", source_url: "https://github.com/hugelton/Felucca@a53ecf428c29c780108fd70a31b71a32a6b5c313", authors: ["Leo Kuroshita (Hügelton Instruments)"],
    glue_url: "https://github.com/Quixotic7/FM1VST/tree/0da04482a3af", built_by: "FM1VST 0.6.2" } });
  const rs = sourceOf(re, "rfm1", credits);
  ok(re.local && re.engines.join() === "rfm1" && re.defaultEngine === "rfm1" && re.license === "GPL-3.0-only" && re.author === "Leo Kuroshita (Hügelton Instruments)"
     && rs.url === "https://github.com/hugelton/Felucca/tree/a53ecf428c29c780108fd70a31b71a32a6b5c313" && rs.refKind === "commit" && rs.repo === "hugelton/Felucca"
     && rs.glue.url === "https://github.com/Quixotic7/FM1VST/tree/0da04482a3af" && rs.glue.label === "Quixotic7/FM1VST @ 0da0448"
     && /Felucca 1\.6\.1 by Leo Kuroshita .* · GPL-3\.0-only · source at commit a53ecf4, the commit this \.rfm1 was built from/.test(rs.title),
     "source: an .rfm1 file, its manifest's <repo>@<commit> as the tree at that commit, its glue_url as the glue");
  const L2 = await import("./js/live.js");
  ok(L2.chooseEngine(re, null, { engine: { felucca: "native" } }) === "rfm1" && L2.nameOf(re, "rfm1") === "Felucca",
     "source: an .rfm1 entry runs on the rfm1 engine, whatever engine the catalog's Felucca was picked on");
  const shtml = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  ok(/<a id="fw-src"[^>]*target="_blank" rel="noopener"/.test(shtml) && /<a id="site-src"[^>]*>Site source<\/a>/.test(shtml) && !/>Source<\/a>/.test(shtml),
     "source: the header's firmware link opens a new tab (noopener); the site's own is \"Site source\"");
}
// ---- no raw preset source in what the site publishes (tools/no_raw_presets.mjs; pages.yml runs it on _site): the
// page's own files and the native cores built here. The content checks need web/vendor/FM1VST's core trees
{
  const tool = fileURLToPath(new URL("./tools/no_raw_presets.mjs", import.meta.url));
  const trees = existsSync(fileURLToPath(new URL("../vendor/FM1VST/cores/melodee/assets", import.meta.url)));
  for (const d of ["./", "../build/native/"]) {
    const dir = fileURLToPath(new URL(d, import.meta.url));
    if (!existsSync(dir)) continue;
    let out = "", st = 0;
    try { out = execFileSync("node", [tool, dir, ...(trees ? [] : ["--names-only"]), ...(d === "./" ? [] : ["--top"])], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
    catch (e) { st = e.status || 1; out = String(e.stderr || e.stdout); }
    ok(st === 0, `no raw presets: web/${d === "./" ? "site" : "build/native"}${trees ? "" : " (names only: no FM1VST core trees)"}${st ? ": " + out.trim().split("\n")[0] : ""}`);
  }
}
// ---- build_catalog: the native cores' commits from web/vendor/FM1VST (git ls-tree), data/cores.json's fallback in step
{
  const VST = fileURLToPath(new URL("../vendor/FM1VST/", import.meta.url));
  if (!existsSync(join(VST, ".gitmodules"))) console.log("build_catalog: no web/vendor/FM1VST checkout, native commits not checked");
  else {
    const pins = new Map(execFileSync("git", ["-C", VST, "ls-tree", "HEAD", "cores/"], { encoding: "utf8" }).trim().split("\n")
      .map((l) => /^160000 commit ([0-9a-f]{40})\t(\S+)$/.exec(l)).filter(Boolean).map((m) => [m[2], m[1]]));
    const gm = readFileSync(join(VST, ".gitmodules"), "utf8"), urls = new Map([...gm.matchAll(/path = (\S+)\s+url = (\S+)/g)].map((m) => [m[1], m[2].replace(/\.git$/, "")]));
    const nat = cat.firmwares.filter((f) => f.native);
    ok(nat.length === 21 && nat.every((f) => [...pins].some(([path, c]) => c === f.native.commit && urls.get(path) === f.native.repo)) && nat.every((f) => existsSync(join(VST, "core-glue", f.native.glue))),
       "build_catalog: each native core's commit is FM1VST's pin (ls-tree), its repo the submodule's, its glue folder there");
    const cj = JSON.parse(readFileSync(new URL("./data/cores.json", import.meta.url), "utf8"));
    const head = execFileSync("git", ["-C", VST, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    ok(cat.credits.fm1vst.commit === head && cj.fm1vst === head && nat.every((f) => { const c = cj.cores.find((x) => x.core === f.native.core); return c.commit === f.native.commit && c.repo === f.native.repo && c.glue === f.native.glue && c.version === f.native.version; }),
       "build_catalog: data/cores.json's fallback commits agree with web/vendor/FM1VST (the Pages check job builds without it)");
  }
}

// ---- what may be deployed (tools/site_guard.mjs, pages.yml): the catalog lists only the native cores the site has
// (build_catalog.mjs --native-dir), and the deploy guard refuses a site that lacks what its catalog names
{
  const G = await import("./tools/site_guard.mjs");
  const fs = await import("node:fs");
  const exp = G.ungatedCores(JSON.parse(readFileSync(new URL("./data/cores.json", import.meta.url), "utf8")).cores);
  ok(exp.length === 21 && exp.includes("speak37") && !exp.includes("x0x"), "guard: the expected native cores are the 21 un-gated ones");
  // the catalog filter: a published folder without felucca's (a Hub firmware) and speak37's (native only off the Hub)
  const dir = fs.mkdtempSync(join(tmpdir(), "native-dir-")), outF = join(dir, "catalog.json"), outA = join(dir, "catalog-all.json");
  for (const id of exp) if (id !== "felucca" && id !== "speak37") fs.writeFileSync(join(dir, `${id}.wasm`), "");
  const BC = fileURLToPath(new URL("./tools/build_catalog.mjs", import.meta.url));
  const log = execFileSync(process.execPath, [BC, "--layout", "pages", "--out", outF, "--native-dir", dir], { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "" } });
  execFileSync(process.execPath, [BC, "--layout", "pages", "--out", outA], { stdio: "ignore" });
  const cf = JSON.parse(readFileSync(outF, "utf8")), ca = JSON.parse(readFileSync(outA, "utf8"));
  const byF = new Map(cf.firmwares.map((f) => [f.id, f])), fe = byF.get("felucca");
  ok(cf.firmwares.filter((f) => f.native).map((f) => f.id).sort().join() === ca.firmwares.filter((f) => f.native && !["felucca", "speak37"].includes(f.id)).map((f) => f.id).sort().join()
     && cf.firmwares.filter((f) => f.native).length === 19,
     "catalog filter: --native-dir lists as native only the 19 cores whose .wasm is there");
  ok(fe && fe.native === null && fe.engines.join() === "emu" && fe.defaultEngine === "emu" && fe.emu.pkg.startsWith("https://thefirmwarehub.com/fw/"),
     "catalog filter: Felucca, its core missing, falls back to the emulated engine alone");
  ok(!byF.has("speak37") && cf.firmwares.length === ca.firmwares.length - 1 && ca.firmwares.every((f) => f.id === "speak37" || byF.has(f.id)),
     "catalog filter: Speak37 (native only, off the Hub) is left out; every other entry stays");
  ok(/warning: native cores not published: felucca speak37:/.test(log) && /2 native cores left out/.test(log),
     "catalog filter: a warning names the missing cores");
  // the guard on a fake site: what the filtered catalog names, and the engines, managers, installer
  const mgr = { managers: [{ id: "choralroot", path: "choralroot/" }, { id: "pigeon", path: "pigeon/webapp/pigeon/" }] };
  const siteOf = (c) => new Set([...c.firmwares.filter((f) => f.native).map((f) => f.native.wasm), "engines/native/engine.js", "engines/rfm1/engine.js", "engines/common/shared.js",
    "engines/emu/engine.js", "engines/emu/fm1_web.wasm", "engines/emu/catalog.mjs", ...c.firmwares.filter((f) => f.emu && f.emu.from === "site").map((f) => f.emu.pkg),
    ...c.firmwares.filter((f) => f.rfm1 && f.rfm1.from === "site").map((f) => f.rfm1.file),
    "installer/index.html", "managers/fm1-shim.js", "managers/choralroot/index.html", "managers/pigeon/webapp/pigeon/index.html", "remote/remote.js", "build/remote/remotefm1.mjs"]);
  const guard = (c, files, managers = mgr) => G.guardSite({ catalog: c, has: (p) => files.has(p), expected: exp, managers });
  const g0 = guard(cf, siteOf(cf));
  ok(!g0.errors.length && g0.missing.join() === "felucca,speak37" && g0.warnings.some((w) => /2 of 21 native cores are missing/.test(w)),
     "guard: two cores missing, the catalog without them: deployed, with a warning");
  const g1 = guard(ca, siteOf(cf));
  ok(g1.errors.length === 2 && g1.errors.every((e) => /^(felucca|speak37): the catalog's native engine/.test(e)),
     "guard: a catalog naming a native .wasm the site lacks is not deployed");
  const drop = (n) => { const s = siteOf(ca); exp.slice(0, n).forEach((id) => s.delete(`engines/native/${id}.wasm`)); return s; };
  const c7 = { ...ca, firmwares: ca.firmwares.map((f) => (f.native && exp.slice(0, 7).includes(f.native.core) ? { ...f, native: null, engines: ["emu"] } : f)) };
  const c8 = { ...ca, firmwares: ca.firmwares.map((f) => (f.native && exp.slice(0, 8).includes(f.native.core) ? { ...f, native: null, engines: ["emu"] } : f)) };
  const g7 = guard(c7, drop(7)), g8 = guard(c8, drop(8)), gAll = guard({ ...ca, firmwares: ca.firmwares.filter((f) => !f.offHub).map((f) => ({ ...f, native: null, engines: ["emu"] })) }, drop(21));
  ok(!g7.errors.length && g8.errors.length === 1 && /8 of 21 native cores are missing \(more than a third/.test(g8.errors[0]) && gAll.errors.length === 1,
     "guard: 7 of 21 cores missing deploys; 8 (more than a third), or all (no emcc), fail the job");
  const noEmu = siteOf(cf); noEmu.delete("engines/emu/fm1_web.wasm");
  const noPkg = siteOf(cf); [...noPkg].filter((p) => p.startsWith("installer/firmware/")).forEach((p) => noPkg.delete(p));
  ok(guard(cf, noEmu).errors.some((e) => /emulated engine's wasm engines\/emu\/fm1_web\.wasm/.test(e)) && guard(cf, noPkg).errors.some((e) => /^remotefm1: its package/.test(e)),
     "guard: the emulated engine's fm1_web.wasm, or RemoteFM1's own package, missing: not deployed");
  const noMgr = siteOf(cf); noMgr.delete("managers/pigeon/webapp/pigeon/index.html");
  const noShim = siteOf(cf); noShim.delete("managers/fm1-shim.js");
  const noMod = siteOf(cf); noMod.delete("build/remote/remotefm1.mjs");
  const noRemote = siteOf(cf); noRemote.delete("build/remote/remotefm1.mjs"); noRemote.delete("remote/remote.js");
  ok(guard(cf, noMgr).errors.some((e) => /manager pigeon: managers\/pigeon\/webapp\/pigeon\/index\.html/.test(e)) && guard(cf, noShim).errors.length === 1
     && guard(cf, noMod).errors.length === 1 && !guard(cf, noRemote).errors.length && !guard(cf, siteOf(cf), null).errors.length,
     "guard: a listed manager's page, the shim, remote.js's module missing: not deployed (no managers, no remote: deployed)");
  const noShared = siteOf(cf); noShared.delete("engines/common/shared.js");
  const noRfm1 = siteOf(cf); noRfm1.delete("engines/rfm1/engine.js");
  ok(guard(cf, noShared).errors.length === 2 && guard(cf, noShared).errors.every((e) => /without engines\/common\/shared\.js/.test(e))
     && guard(cf, noRfm1).errors.length === 1 && /the \.rfm1 engine engines\/rfm1\/engine\.js/.test(guard(cf, noRfm1).errors[0]),
     "guard: the .rfm1 engine, or the module it and the native engine import, missing: not deployed");
  const noFizz = siteOf(cf); noFizz.delete(byF.get("fizz").rfm1.file);
  // (every .rfm1 the site hosts at its own SHA-256; bad: FIZZ's differs)
  const hosted = new Map(cf.firmwares.filter((f) => f.rfm1 && f.rfm1.from === "site").map((f) => [f.rfm1.file, f.rfm1.sha256]));
  const shaOf = (bad) => (p) => (bad && p === byF.get("fizz").rfm1.file ? "0".repeat(64) : hosted.get(p) || "0".repeat(64));
  ok(guard(cf, noFizz).errors.length === 1 && /^fizz: its \.rfm1 fw\/fizz-[\w.-]+\.rfm1 \(hosted here\) is not in the site/.test(guard(cf, noFizz).errors[0])
     && !G.guardSite({ catalog: cf, has: (p) => siteOf(cf).has(p), expected: exp, managers: mgr, sha: shaOf(false) }).errors.length
     && /^fizz: .* SHA-256 differs/.test(G.guardSite({ catalog: cf, has: (p) => siteOf(cf).has(p), expected: exp, managers: mgr, sha: shaOf(true) }).errors.join()),
     "guard: the site's own .rfm1 (FIZZ) missing, or not the catalog's SHA-256: not deployed");
  const ann = G.nativeAnnotations({ built: ["felucca"], failed: [{ id: "speak37", stage: "configure", log: "ModuleNotFoundError: No module named 'numpy'" }] });
  const none = G.nativeAnnotations(null);
  ok(ann.length === 1 && ann[0].level === "warning" && /speak37/.test(ann[0].title) && /numpy/.test(ann[0].message) && none.length === 1 && none[0].level === "error",
     "guard: build.sh's result.json -> a warning per failed core with its log; none -> an error");
  for (const f of fs.readdirSync(dir)) fs.unlinkSync(join(dir, f));
  fs.rmdirSync(dir);
}

// ---- authors' own native builds (docs/NATIVE-AUTHORS.md): the engine's import whitelist, the .fm1web checks, the
// site's sync with a recorded gh (tools/fixtures/gh-mock.mjs), the catalog's choice between two native builds
{
  const { preferNative, authorNative, nativeOrigin } = await import("./js/live.js");
  const { PROVIDED_IMPORTS, moduleProblems } = await import("../engines/native/engine.js");
  const F = await import("../engines/native/fm1web.mjs");
  const S = await import("./tools/native_sync.mjs");
  const { mkdtempSync, writeFileSync, rmSync, readdirSync } = await import("node:fs");
  // a wasm module by hand: function imports [module, name], memory imports, exported functions (all () -> ())
  const leb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; };
  const str = (s) => [...leb(Buffer.byteLength(s)), ...Buffer.from(s)];
  const sec = (id, body) => [id, ...leb(body.length), ...body];
  const vec = (items) => [...leb(items.length), ...items.flat()];
  function wasmOf({ imports = [], memImports = [], exports = [] }) {
    const nImp = imports.length;
    const b = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, vec([[0x60, 0, 0]])),
      ...sec(2, vec([...imports.map(([m, n]) => [...str(m), ...str(n), 0, 0]), ...memImports.map(([m, n]) => [...str(m), ...str(n), 2, 0, 1])])),
      ...sec(3, vec(exports.map(() => [0]))),
      ...(memImports.length ? [] : sec(5, vec([[0, 1]]))),
      ...sec(7, vec([...exports.map((n, i) => [...str(n), 0, ...leb(nImp + i)]), ...(memImports.length ? [] : [[...str("memory"), 2, 0]])])),
      ...sec(10, vec(exports.map(() => [2, 0, 0x0b])))];
    return Buffer.from(b);
  }
  const { REQUIRED_EXPORTS } = await import("../engines/native/engine.js");
  const fns = REQUIRED_EXPORTS.filter((e) => e !== "memory");
  const good = wasmOf({ imports: [["wasi_snapshot_preview1", "fd_write"], ["env", "emscripten_notify_memory_growth"]], exports: fns });
  ok(moduleProblems(new WebAssembly.Module(good)).length === 0 && PROVIDED_IMPORTS.env.includes("fm1w_co_yield") && PROVIDED_IMPORTS.wasi_snapshot_preview1.includes("fd_write")
     && Object.keys(PROVIDED_IMPORTS).sort().join() === "env,wasi_snapshot_preview1",
     "native authors: the import whitelist is engine.js's own import object (env + wasi), a module within it passes");
  const evil = moduleProblems(new WebAssembly.Module(wasmOf({ imports: [["env", "system"], ["wasi_snapshot_preview1", "path_open"], ["js", "eval"]], exports: fns })));
  const mem = moduleProblems(new WebAssembly.Module(wasmOf({ memImports: [["env", "memory"]], exports: fns })));
  const coro = moduleProblems(new WebAssembly.Module(wasmOf({ imports: [["env", "fm1w_co_yield"]], exports: fns })), { asyncify: false });
  ok(evil.length === 3 && evil.every((p) => /which engine\.js does not provide/.test(p)) && mem.some((p) => /imports a memory/.test(p)) && mem.some((p) => /export memory/.test(p))
     && coro.some((p) => /does not export asyncify_start_unwind/.test(p)) && coro.some((p) => /manifest says asyncify false/.test(p)),
     "native authors: any other import (env.system, path_open, js.eval, a memory) is rejected; the Asyncify flag must be true");

  // a .fm1web of that module, then tampered with
  const manifest = (over = {}) => ({ format: F.FORMAT, id: "testfw", core: "testfw", name: "Test FW", version: "1.0", family: "felucca_web", glue: "core-glue/felucca_web",
    abi: 6, fm1vst: { repo: "https://github.com/Quixotic7/FM1VST", commit: "7".repeat(40) }, source: { repo: "someone/testfw", url: "https://github.com/someone/testfw", tag: "v1.0", commit: "c".repeat(40) },
    wasm: { file: "testfw.wasm", sha256: createHash("sha256").update(good).digest("hex"), bytes: good.length }, asyncify: false, usbProduct: null, editor: null,
    license: "GPL-3.0-only", credits: null, gated: null, checks: { passed: true, lines: [] }, built: { by: "fm1-native" }, ...over });
  const pack = (m, files = [["testfw.wasm", good]]) => F.writeArchive([["manifest.json", Buffer.from(JSON.stringify(m))], ...files]);
  const v0 = F.verifyArchive(pack(manifest()), { repo: "someone/testfw", id: "testfw" });
  const vSha = F.verifyArchive(pack(manifest({ wasm: { file: "testfw.wasm", sha256: "0".repeat(64), bytes: good.length } })));
  const vRepo = F.verifyArchive(pack(manifest()), { repo: "other/repo" });
  const vId = F.verifyArchive(pack(manifest()), { id: "felucca" });
  const vBig = F.verifyArchive(pack(manifest()), { maxBytes: 100 });
  const vExtra = F.verifyArchive(pack(manifest(), [["testfw.wasm", good], ["payload.js", Buffer.from("alert(1)")]]));
  const vFail = F.verifyArchive(pack(manifest({ checks: { passed: false } })));
  let trav = null; try { F.readArchive(F.writeArchive([["../x", Buffer.from("x")]])); } catch (e) { trav = e.message; }
  ok(v0.ok && v0.manifest.id === "testfw" && !vSha.ok && vSha.problems.some((p) => /SHA-256/.test(p)) && !vRepo.ok && !vId.ok && !vBig.ok && vBig.problems.some((p) => /cap/.test(p))
     && !vExtra.ok && !vFail.ok && /flat names/.test(trav || ""),
     "native authors: a .fm1web: its manifest, SHA-256, repository, id, size cap, no other file, passed checks, no path in a name");

  // the attestation's fields (gh's JSON) and the licensing gate
  const tpl = readFileSync(new URL("./tools/fixtures/gh-attestation-verify.json", import.meta.url), "utf8");
  const ghJson = (o) => JSON.parse(tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => ({ NAME: "x.fm1web", SHA256: "a".repeat(64), TAG: "v1.0", REPO: "someone/testfw", COMMIT: "c".repeat(40),
    SIGNER_WORKFLOW: F.WORKFLOW, SIGNER_REF: "refs/tags/native-v1", SOURCE_REPO: "someone/testfw", OWNER: "someone", ...o })[k]));
  const rules = { repo: "someone/testfw", trustedRefs: ["refs/tags/native-v1"] };
  const a0 = S.attestationOf(ghJson({}), rules), aRef = S.attestationOf(ghJson({ SIGNER_REF: "refs/heads/main" }), rules);
  const aWf = S.attestationOf(ghJson({ SIGNER_WORKFLOW: "zvenson/fm1-build/.github/workflows/build.yml" }), rules), aSrc = S.attestationOf(ghJson({ SOURCE_REPO: "evil/fork" }), rules);
  ok(a0.ok && a0.commit === "c".repeat(40) && a0.tag === "v1.0" && /actions\/runs\//.test(a0.run) && !aRef.ok && /native-v1/.test(aRef.why) && !aWf.ok && !aSrc.ok && !S.attestationOf([], rules).ok,
     "native authors: the attestation: only fm1-native.yml at native-v1, built from the listed repository at a tag");
  const coresJ = JSON.parse(readFileSync(new URL("./data/cores.json", import.meta.url), "utf8")).cores, cfgJ = JSON.parse(readFileSync(new URL("./data/native-authors.json", import.meta.url), "utf8"));
  ok(!S.gateOf({ id: "x0x", core: "x0x" }, coresJ, cfgJ).ok && !S.gateOf({ id: "nmsfm", core: "nmsfm" }, coresJ, cfgJ).ok && S.gateOf({ id: "duell", core: "duell" }, coresJ, cfgJ).ok
     && !S.gateOf({ id: "orbit", core: "orbit" }, coresJ, { ...cfgJ, ungated: { orbit: "no" } }).ok && S.gateOf({ id: "felucca", core: "felucca" }, coresJ, cfgJ).ok
     && cfgJ.authors.length === 0 && cfgJ.hubDiscovery === false && cfgJ.trustedRefs.join() === "refs/tags/native-v1",
     "native authors: gated firmwares stay out (x0x, NMS by its Hub id), DUELL un-gated, ORBIT never; the list starts empty, Hub discovery off");

  // the sync, end to end on a folder of files with the recorded gh
  const dir = mkdtempSync(join(tmpdir(), "native-sync-")), from = join(dir, "from"), mirror = join(dir, "ext");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(from);
  writeFileSync(join(from, "testfw-1.0.fm1web"), pack(manifest()));
  writeFileSync(join(dir, "cfg.json"), JSON.stringify({ ...cfgJ, authors: [{ repo: "someone/testfw", id: "testfw" }] }));
  const ghMock = fileURLToPath(new URL("./tools/fixtures/gh-mock.mjs", import.meta.url));
  const runSync = async (mode, extra = {}) => { process.env.FM1_GH_MOCK = mode; return S.sync({ config: join(dir, "cfg.json"), from, gh: ghMock, work: join(dir, "work"), log: () => {}, noSmoke: true, ...extra }); };
  const sOk = await runSync("ok", { mirror });
  const sRef = await runSync("branch-ref"), sRepo = await runSync("other-repo"), sFile = await runSync("other-file"), sNone = await runSync("no-attest");
  const sSmoke = await runSync("ok", { noSmoke: false });
  delete process.env.FM1_GH_MOCK;
  ok(sOk.accepted.length === 1 && sOk.accepted[0].wasm === "testfw/1.0/testfw.wasm" && /native-v1$/.test(sOk.accepted[0].signer) && /actions\/runs\//.test(sOk.accepted[0].buildLog)
     && readdirSync(join(mirror, "testfw", "1.0")).sort().join() === "manifest.json,testfw.wasm" && sOk.candidates.length === 1,
     "native authors: sync: attested, checked, mirrored to ext/<id>/<version>/ with its manifest");
  ok([sRef, sRepo, sFile, sNone].every((s) => s.accepted.length === 0 && s.rejected.length === 1) && /native-v1/.test(sRef.rejected[0].why) && /someone\/else/.test(sRepo.rejected[0].why)
     && /not for this file/.test(sFile.rejected[0].why) && /gh attestation verify/.test(sNone.rejected[0].why) && sSmoke.accepted.length === 0 && /smoke test/.test(sSmoke.rejected[0].why),
     "native authors: sync rejects an untrusted signer ref, another repository, another file's attestation, none, a failed smoke test");
  rmSync(dir, { recursive: true, force: true });

  // the catalog's choice: newer wins, the author's at the same version; the other build named
  const fv = { core: "x", version: "1.6.1", wasm: "x.wasm" }, au = (v) => authorNative({ core: "x", version: v, wasm: `x/${v}/x.wasm`, glue: "core-glue/felucca_web", repo: "https://github.com/a/b", commit: "c".repeat(40), tag: `v${v}`, buildLog: "https://github.com/a/b/actions/runs/1" }, "engines/native/ext/");
  const pEq = preferNative(fv, au("1.6.1")), pNew = preferNative(fv, au("1.7")), pOld = preferNative(fv, au("1.6.0")), pOnly = preferNative(null, au("1.0"));
  ok(pEq.native.by === "author" && pEq.alt.by === "fm1vst" && /both 1\.6\.1/.test(pEq.why) && pNew.native.version === "1.7" && pOld.native === fv && pOld.alt.by === "author"
     && pOnly.native.by === "author" && !pOnly.alt && preferNative(fv, null).native === fv && pEq.native.wasm === "engines/native/ext/x/1.6.1/x.wasm" && pEq.native.glue === "felucca_web",
     "native authors: newer version wins, the author's build at the same version; the other is named");
  const idx = join(tmpdir(), `native-ext-${process.pid}.json`), outC = join(tmpdir(), `catalog-ext-${process.pid}.json`);
  const acc = (id, version, extra = {}) => ({ id, core: id, name: id, version, family: "felucca_web", glue: "core-glue/felucca_web", wasm: `${id}/${version}/${id}.wasm`, sha256: "a".repeat(64), bytes: 1,
    asyncify: false, abi: 6, license: "GPL-3.0-only", credits: null, usbProduct: null, editor: null, fm1vst: "7".repeat(40), repo: `https://github.com/a/${id}`, tag: `v${version}`, commit: "c".repeat(40), buildLog: "https://github.com/a/b/actions/runs/2", ...extra });
  writeFileSync(idx, JSON.stringify({ workflow: F.WORKFLOW, trustedRefs: ["refs/tags/native-v1"], candidates: [], rejected: [{ repo: "x/y", tag: "v1", why: "test" }],
    accepted: [acc("felucca", "1.6.1"), acc("amb", "1.2"), acc("duell", "1.0")] }));
  execFileSync(process.execPath, [fileURLToPath(new URL("./tools/build_catalog.mjs", import.meta.url)), "--layout", "pages", "--out", outC, "--native-ext", idx], { stdio: "ignore" });
  const ec = JSON.parse(readFileSync(outC, "utf8")), by = (id) => ec.firmwares.find((f) => f.id === id);
  unlinkSync(idx); unlinkSync(outC);
  const fe = by("felucca"), am = by("amb"), du = by("duell");
  ok(fe.native.by === "author" && fe.native.wasm === "engines/native/ext/felucca/1.6.1/felucca.wasm" && fe.nativeAlt.by === "fm1vst" && fe.defaultEngine === "native"
     && am.native.by !== "author" && am.nativeAlt.by === "author" && am.nativeAlt.version === "1.2" && /newer/.test(am.nativeWhy)
     && du.native && du.native.by === "author" && !du.nativeGated && du.engines.join() === "native,emu" && !du.nativeBehind
     && ec.nativeAuthors.accepted.length === 3 && ec.nativeAuthors.rejected[0].why === "test" && nativeOrigin(fe).short === "native · built by the author"
     && du.nativeAlt && du.nativeAlt.by === "fm1vst"
     && ec.firmwares.filter((f) => f.native && f.native.by !== "author" || f.nativeAlt && f.nativeAlt.by === "fm1vst").length === 21,
     "native authors: the catalog: Felucca and DUELL the author's (same version), AMB-1 FM1VST's (newer); FM1VST's 21 still counted");
}

// ---- the computer-key hints on the panel: off by default, remembered (prefs.js), drawn only when on
{
  const P = await import("./js/prefs.js");
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
  const st = mem();
  ok(P.keyHintsOn(P.loadPrefs(st)) === false && P.keyHintsOn(P.loadPrefs(null)) === false, "hints: off by default (no record, or no storage at all)");
  const pr = P.loadPrefs(st); pr.keyHints = true; P.savePrefs(st, pr);
  const back = P.loadPrefs(st);
  const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  ok(P.keyHintsOn(back) === true && P.savePrefs(throwing, back) === false && P.keyHintsOn(P.loadPrefs(throwing)) === false, "hints: turned on, remembered; a blocked storage gives the default and throws nothing");
  back.keyHints = false; P.savePrefs(st, back);
  ok(P.keyHintsOn(P.loadPrefs(st)) === false, "hints: turned off again, remembered");
  // the drawing: the hint letters are drawn only when on (fillText calls on a stand-in canvas)
  const { DeviceView, pickLayout, keybedGeometry } = await import("./js/panel.js");
  let texts = [];
  const g = new Proxy({}, { get: (_, k) => (k === "fillText" ? (t) => texts.push(t) : k === "measureText" ? () => ({ width: 10 }) : () => {}), set: () => true });
  const dv = new DeviceView({ getContext: () => g, width: 0, height: 0 }, new Controls(() => {}), null);
  dv.layout(1194, 768, 1);
  const draw = (on) => { dv.setHints(on); texts = []; dv.drawKeybed(g, dv.pal); for (const b of dv.L.btns) dv.drawButton(g, dv.pal, b, false, 0, 0); return texts.slice(); };
  const off = draw(false), on = draw(true);
  ok(dv.hints === true && off.length === 14 && on.includes("S") && on.includes("Z") && on.length > off.length, "hints: the computer-key letters drawn only when on");
  ok(pickLayout(390, 760) === "phonePortrait" && pickLayout(844, 390) === "phoneLandscape" && pickLayout(1440, 848) === "padLandscape" && pickLayout(834, 1100) === "padPortrait",
     "faceplate: the layout follows the stage's shape (phone upright / on its side, tablet or desktop)");
  const kg = keybedGeometry(358, 272, 40), row = keybedGeometry(1098, 362);
  ok(kg.scroll && kg.keys.length === 27 && kg.maxOffset > 0 && row.keys.filter((k) => k.natural).length === 16 && row.maxOffset === 0,
     "faceplate: 27 keys, 16 naturals; a phone's keybed scrolls, a wide one shows them all");
  dv.layout(390, 760, 1);
  const kb = dv.L.keybed, hitKey = (k) => { const c = dv.L.kg, key = c.keys.find((x) => x.k === k); return dv.hit(kb.x + c.stage.x + c.shift(dv.keyOff()) + key.x + key.w / 2, kb.y + c.stage.y + key.y + key.h / 2); };
  ok(hitKey(9) && hitKey(9).kind === KM.KEY && hitKey(9).idx === 9 && dv.hit(kb.x + 30, kb.y + 20).kind === "strip", "faceplate: a phone's keybed: a key hits its note; the range strip above is the strip");
  dv.stripTo(kb.x + kb.w - 20, false);
  ok(dv.keyOff() === dv.L.kg.maxOffset, "faceplate: a tap at the strip's right end scrolls the keys to the end");
}

// ---- Shift-click latches on the drawn panel (input.js attachPointer, Keyboard): the engine sees held keys and buttons
{
  const { attachPointer, Keyboard } = await import("./js/input.js");
  const P = await import("./js/prefs.js");
  const on = () => { const L = {}; return { L, addEventListener: (t, f) => { (L[t] = L[t] || []).push(f); }, fire: (t, e = {}) => (L[t] || []).forEach((f) => f(e)) }; };
  const canvas = Object.assign(on(), { getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} });
  const doc = Object.assign(on(), { focused: false, hidden: false, hasFocus() { return this.focused; } });
  const win = Object.assign(on(), { document: doc });
  // the stand-in view: x picks the control (y is the pointer's height, for the knob's drag)
  const AT = { 1: { kind: KM.BTN, idx: B.HOME }, 2: { kind: KM.BTN, idx: B.SEL }, 3: { kind: KM.KEY, idx: 5 }, 4: { kind: KM.SELECT, idx: E.K1 }, 5: null };
  const view = { toUnits: (x, y) => ({ x, y }), hit: (x) => AT[x] };
  let last = null, hints = 0, turned = 0;
  const c = new Controls((s) => { last = s; turned += s.enc[roleToMatrix(E.K1)]; });
  attachPointer(canvas, view, c, { win, onShiftHint: () => hints++ });
  let pid = 0;
  const click = (x, { shift = false, button = 0, y = 100, hold = null } = {}) => {
    const id = ++pid, base = { pointerId: id, clientX: x, clientY: y, shiftKey: shift, ctrlKey: false, button, pointerType: "mouse", preventDefault() {} };
    canvas.fire("pointerdown", base);
    if (hold) hold(id);
    canvas.fire("pointerup", base);
  };
  const btnBit = (b) => (last.buttons >>> labelToMatrix(b)) & 1;
  click(1, { shift: true });
  ok(c.btnLatched(B.HOME) && btnBit(B.HOME) === 1, "latch: Shift-click HOME holds it after the mouse lets go (the engine sees HOME held)");
  click(2, { shift: true });
  ok(c.btnLatched(B.SEL) && btnBit(B.HOME) === 1 && btnBit(B.SEL) === 1, "latch: Shift-click SEL as well: both held");
  let during = 0;
  click(3, { hold: () => { during = (last.keys >>> 5) & 1; } });
  ok(during === 1 && ((last.keys >>> 5) & 1) === 0 && !c.keyLatched(5) && btnBit(B.HOME) && btnBit(B.SEL), "latch: a plain click on a key while latched is momentary; the latches stay");
  click(3, { shift: true });
  ok(c.keyLatched(5) && ((last.keys >>> 5) & 1) === 1, "latch: Shift-click a key latches it (a held note)");
  click(3, { shift: true });
  ok(!c.keyLatched(5) && ((last.keys >>> 5) & 1) === 0, "latch: Shift-click it again lets it go");
  click(1);
  ok(!c.btnLatched(B.HOME) && btnBit(B.HOME) === 0 && c.btnLatched(B.SEL), "latch: a plain click on latched HOME lets it go (no momentary press left)");
  click(1, { button: 2 });
  ok(c.btnLatched(B.HOME), "latch: a right-click still latches");
  click(5, { shift: true });
  ok(!c.anyLatched() && last.buttons === 0, "latch: Shift-click on an empty spot of the panel lets every latch go");
  // Escape: lets the latches go (not OCT-); with none held it is OCT- as before; taken by a popover, it does nothing
  const kl = {}, saved = { a: globalThis.addEventListener, d: globalThis.document };
  globalThis.addEventListener = (t, f) => { kl[t] = f; };
  globalThis.document = { addEventListener() {} };
  try { new Keyboard({ controls: c, enabled: () => true }); } finally { globalThis.addEventListener = saved.a; globalThis.document = saved.d; }
  const key = (type, code, extra = {}) => kl[type]({ code, key: code, repeat: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: {}, preventDefault() {}, ...extra });
  click(1, { shift: true }); click(3, { shift: true });
  key("keydown", "Escape");
  ok(!c.anyLatched() && !c.btnHeld(B.OCTDN) && last.keys === 0 && last.buttons === 0, "latch: Escape lets them all go, and does not press OCT-");
  key("keyup", "Escape");
  key("keydown", "Escape"); const octHeld = c.btnHeld(B.OCTDN); key("keyup", "Escape");
  ok(octHeld && !c.btnHeld(B.OCTDN), "latch: Escape with nothing latched is OCT- as before");
  click(1, { shift: true });
  key("keydown", "Escape", { cancelBubble: true });
  ok(c.btnLatched(B.HOME) && !c.btnHeld(B.OCTDN), "latch: an Escape a popover took (stopPropagation) leaves the latches and OCT- alone");
  // computer keys with Shift held play as before; latches stay
  key("keydown", "KeyA", { shiftKey: true });
  ok(c.keyHeld(7) && c.btnLatched(B.HOME), "latch: computer keys with Shift held still play (Shift+A holds its key)");
  key("keyup", "KeyA");
  // focus: to a frame in the page (the Editor panel) keeps them; the page losing focus or hidden lets them go
  const tick = () => new Promise((r) => setTimeout(r, 5));
  doc.focused = true; win.fire("blur"); await tick();
  ok(c.btnLatched(B.HOME), "latch: focus moving into a frame of the page keeps the latches");
  doc.focused = false; win.fire("blur"); await tick();
  ok(!c.anyLatched() && last.buttons === 0, "latch: the page losing focus lets them go");
  click(2, { shift: true }); doc.hidden = true; doc.fire("visibilitychange"); doc.hidden = false;
  ok(!c.anyLatched(), "latch: the tab hidden lets them go");
  click(2, { shift: true }); c.releaseLatches();
  ok(!c.anyLatched() && last.buttons === 0, "latch: releaseLatches (main.js on a firmware switch or reboot) lets them go");
  // a knob: Shift-click and drag turns it exactly as a plain one, and latches nothing
  const drag = (shift) => {
    turned = 0;
    click(4, { shift, y: 100, hold: (id) => canvas.fire("pointermove", { pointerId: id, clientY: 60, shiftKey: shift, pointerType: "mouse" }) });
    return turned;
  };
  const plain = drag(false), shifted = drag(true);
  ok(plain === 5 && shifted === 5 && c.selKnob === E.K1 && !c.anyLatched(), "latch: Shift-click and drag on a knob turns it as a plain drag (5 detents), no latch");
  // the hint: Shift with the mouse over the panel, once per page; shown once ever (prefs)
  const hintsBefore = hints;
  canvas.fire("pointermove", { pointerId: 99, clientY: 0, shiftKey: false, pointerType: "mouse" });
  win.fire("keydown", { key: "Shift" }); win.fire("keydown", { key: "Shift" });
  ok(hints - hintsBefore <= 1 && hints === 1, "latch: the Shift hint fires once (Shift over the panel)");
  const mem = new Map(), st = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  const pr = P.loadPrefs(st), due0 = P.shiftHintDue(pr); pr.shiftHintShown = true; P.savePrefs(st, pr);
  ok(due0 && !P.shiftHintDue(P.loadPrefs(st)) && P.shiftHintDue(P.loadPrefs(null)), "latch: \"Shift-click to hold\" is due once, then remembered");
}

// ---- MIDI learn (js/midi-map.js): sources, modes, speed, pickup, buttons, consumption, rebinding
{
  const MM = await import("./js/midi-map.js");
  const cc = (n, v, ch = 1) => [0xB0 | (ch - 1), n, v], on = (n, v = 100, ch = 1) => [0x90 | (ch - 1), n, v], off = (n, ch = 1) => [0x80 | (ch - 1), n, 0];
  const steps = (acts) => (acts || []).filter((a) => a.kind === "turn").reduce((s, a) => s + a.steps, 0);
  ok(MM.TARGETS.length === 22 && MM.TARGETS.filter((t) => t.kind === "enc").map((t) => t.id).join() === "SELECT,ALGORITHM,PRESETS,KN1,KN2,KN3,KN4"
     && MM.targetOf("KN1").role === E.K1 && MM.targetOf("HOME").b === B.HOME && MM.targetOf("OCT+").b === B.OCTUP && MM.knobTarget(E.MASTER) === "MASTER",
     "midi map: 7 encoders, MASTER and the 14 buttons");
  const p = MM.parseMsg(on(60, 0, 3));
  ok(MM.srcKey(MM.parseMsg(cc(21, 5))) === "cc:1:21" && p.type === "note" && !p.on && p.ch === 3 && MM.srcKey(p) === "note:3:60" && MM.parseMsg([0xE0, 0, 64]) === null,
     "midi map: a CC and a note keyed by channel and number; note-on at 0 is a note-off; pitch bend is none");
  // absolute, at each speed
  for (const [sp, want] of [[1, [0, 1, 3, 2]], [2, [0, 2, 6, 4]], [0.5, [0, 0, 1, 1]]]) {
    const m = new MM.MidiMap([{ src: "cc:1:21", target: "KN1", mode: "abs" }], { speed: sp });
    const got = [cc(21, 40), cc(21, 41), cc(21, 43), cc(21, 42)].map((d) => steps(m.feed(d)));
    const acc = got.reduce((a, x, i) => (a.push((a[i - 1] || 0) + x), a), []);
    ok(acc.join() === want.join(), `midi map: absolute at ${sp}x: 40 41 43 42 -> ${acc.join(" ")} detents (the first value only sets the start)`);
  }
  {
    const m = new MM.MidiMap([{ src: "cc:1:21", target: "KN1", mode: "abs" }], { speed: 0.5 });
    m.seed("cc:1:21", 10);
    const s1 = steps(m.feed(cc(21, 11))), s2 = steps(m.feed(cc(21, 12))), s3 = steps(m.feed(cc(21, 13))), s4 = steps(m.feed(cc(21, 10)));
    ok(s1 === 0 && s2 === 1 && s3 === 0 && s4 === -1, "midi map: absolute at 1/2x carries the half step over (11 12 13: 0 1 0; back to 10: -1)");
  }
  // relative
  const rel = (mode, vals) => { const m = new MM.MidiMap([{ src: "cc:1:30", target: "SELECT", mode }]); return vals.map((v) => steps(m.feed(cc(30, v)))); };
  ok(rel("rel64", [65, 66, 63, 60, 64]).join() === "1,2,-1,-4,0", "midi map: relative binary offset: 65 +1, 66 +2, 63 -1, 60 -4");
  ok(rel("rel2c", [1, 3, 127, 125, 64]).join() === "1,3,-1,-3,-64", "midi map: relative two's complement: 1 +1, 3 +3, 127 -1, 125 -3");
  ok(rel("relsign", [1, 3, 65, 67]).join() === "1,3,-1,-3", "midi map: relative sign bit: 1 +1, 3 +3, 65 -1, 67 -3");
  { const m = new MM.MidiMap([{ src: "cc:1:30", target: "SELECT", mode: "rel64" }], { speed: 2 }); ok(steps(m.feed(cc(30, 65))) === 2, "midi map: the speed scales a relative encoder too (2x: 65 -> +2)"); }
  // the guess
  const G = MM.guessMode;
  ok(G([65, 65, 66]) === "rel64" && G([63, 62, 63]) === "rel64" && G([65]) === "rel64", "midi map guess: values hugging 64 -> binary offset");
  ok(G([1, 1, 2]) === "rel2c" && G([127, 126, 127]) === "rel2c" && G([1, 127, 1]) === "rel2c", "midi map guess: values in 1..15 / 113..127 -> two's complement");
  ok(G([40, 42, 45]) === "abs" && G([10, 11, 12, 13]) === "abs" && G([60, 61, 62, 63, 64, 65]) === "abs" && G([0, 127]) === "abs" && G([]) === "abs",
     "midi map guess: a pot sweeping (even at the bottom, or through 64) -> absolute");
  // buttons: notes and CCs, several sources on one button (SRC.MAP holds)
  {
    const m = new MM.MidiMap([{ src: "note:1:60", target: "HOME" }, { src: "cc:1:64", target: "HOME" }]);
    const a1 = m.feed(on(60)), a2 = m.feed(cc(64, 127)), a3 = m.feed(off(60)), a4 = m.feed(cc(64, 0)), a5 = m.feed(cc(64, 63));
    ok(a1.length === 1 && a1[0].kind === "btn" && a1[0].b === B.HOME && a1[0].down && !a2.length && !a3.length && a4.length === 1 && !a4[0].down && !a5.length,
       "midi map: a note presses and releases a button, a CC >= 64 / < 64 too; two sources hold it until both let go");
    const c = new Controls(() => {});
    c.holdBtn(B.HOME, SRC.POINTER, true); c.holdBtn(B.HOME, SRC.MAP, true); c.holdBtn(B.HOME, SRC.MAP, false);
    ok(SRC.MAP === 64 && c.btnHeld(B.HOME) && Object.values(SRC).filter((v) => v === 64).length === 1, "midi map: SRC.MAP is its own bit, composing with the pointer's hold");
  }
  // consumption: learned messages give actions (maybe none), unlearned ones null; notes can't go on knobs
  {
    const m = new MM.MidiMap([{ src: "note:1:60", target: "HOME" }, { src: "cc:1:21", target: "KN1" }, { src: "note:1:61", target: "KN1" }]);
    ok(Array.isArray(m.feed(on(60))) && Array.isArray(m.feed(cc(21, 3))) && m.feed(on(62)) === null && m.feed(cc(21, 3, 2)) === null && m.feed(on(61)) === null,
       "midi map: a learned CC or note is consumed, another number or channel flows on; a stored note on a knob is dropped");
    ok(m.list()[1].mode === "abs" && MM.describe(m.list()[1]) === "KN1 ← CC 21 ch 1 · absolute" && MM.describe(m.list()[0]) === "HOME ← note 60 ch 1", "midi map: the list's lines");
  }
  // MASTER and its pickup
  {
    const m = new MM.MidiMap([{ src: "cc:1:22", target: "MASTER" }]);
    let master = 768;   // (96.0 in CC steps)
    const feed = (v) => { const a = m.feed(cc(22, v), { master }); for (const x of a) if (x.kind === "master") master = x.value; return a; };
    const a1 = feed(20), a2 = feed(40), a3 = feed(60);
    ok(a1.length === 1 && a1[0].kind === "pickup" && a1[0].first && a2[0].kind === "pickup" && !a2[0].first && a3[0].kind === "pickup" && master === 768,
       "midi map pickup: a pot below MASTER is ignored (MASTER stays 768; the first ignore says so once)");
    const a4 = feed(100);
    ok(a4.length === 1 && a4[0].kind === "master" && master === Math.round(100 * 1023 / 127), `midi map pickup: crossing MASTER's position (60 -> 100) picks it up: MASTER ${master}`);
    feed(127); feed(0);
    ok(master === 0, "midi map pickup: then it follows directly, 0..127 -> 0..1023 (127 -> 1023, 0 -> 0)");
    master = 512;   // the mouse moved MASTER
    const a5 = feed(10);
    ok(a5[0].kind === "pickup" && a5[0].first && master === 512, "midi map pickup: after MASTER moves by the mouse, the pot waits again");
    const a6 = feed(63);
    ok(a6[0].kind === "master" && master === Math.round(63 * 1023 / 127), "midi map pickup: within 2 steps of MASTER (63 ~ 512) picks it up");
    const n = new MM.MidiMap([{ src: "cc:1:22", target: "MASTER" }]);
    ok(n.feed(cc(22, 95), { master: 768 })[0].kind === "master", "midi map pickup: a fresh map (a reload) picks up at once when the pot is within 2 steps");
  }
  // rebinding and forgetting; learn
  {
    const m = new MM.MidiMap([]), L = new MM.Learn(m);
    ok(L.take(cc(21, 5)) === null, "learn: off, nothing taken");
    L.start(); L.select("KN1");
    const r1 = L.take(cc(21, 40));
    ok(r1.fresh && r1.bound.target === "KN1" && r1.bound.mode === "abs" && m.list().length === 1, "learn: KN1 picked, CC 21 binds to it (absolute)");
    L.take(cc(21, 41)); L.take(cc(21, 42)); L.take(cc(21, 43));
    ok(m.get("cc:1:21").mode === "abs", "learn: a pot sweeping stays absolute");
    L.stop(); const t44 = steps(m.feed(cc(21, 44))); L.start(); L.select("KN1"); L.take(cc(21, 44));
    ok(t44 === 1, "learn: after learn, the pot turns from its last learned value (43 -> 44: 1 detent)");
    L.select("KN2");
    const r2 = L.take(cc(30, 65)); L.take(cc(30, 65)); L.take(cc(30, 66));
    ok(r2.fresh && m.get("cc:1:30").mode === "rel64", "learn: an encoder sending 65s is binary offset");
    L.select("KN3");
    L.take(cc(21, 44));
    ok(m.get("cc:1:21").target === "KN3" && m.list().length === 2, "learn: binding a source already bound moves it (CC 21: KN1 -> KN3)");
    L.take(cc(22, 50));
    ok(m.sourcesOf("KN3").length === 2, "learn: one target takes several sources");
    L.select("KN4");
    const rj = L.take(on(60));
    ok(rj.reject && /CC/.test(rj.reject) && !m.has("note:1:60"), "learn: a note on a knob is refused");
    L.select("HOME");
    const rb = L.take(on(60)), ro = L.take(off(60)), rx = L.take(off(61));
    ok(rb.fresh && rb.bound.target === "HOME" && !rb.bound.mode && ro && !ro.bound && rx === null, "learn: a note binds to a button; its note-off is consumed, another note-off flows on");
    L.select("KN3");
    ok(L.forgetSelected() === 2 && !m.has("cc:1:21") && !m.has("cc:1:22") && m.has("cc:1:30"), "learn: Forget removes the picked control's bindings");
    const back = new MM.MidiMap(JSON.parse(JSON.stringify(m.list())));
    ok(back.list().length === 2 && back.get("cc:1:30").mode === "rel64" && new MM.MidiMap([{ src: "cc:0:1", target: "KN1" }, { src: "cc:1:1", target: "NOPE" }, null]).list().length === 0,
       "learn: the list round-trips through JSON (prefs); bad records are left out");
  }
}

// ---- the OMX-27 in REMOTE mode: the wire (js/omx27.js), its views (js/omx27-views.js), K5's pickup (midi-map.js)
{
  const X = await import("./js/omx27.js"), V = await import("./js/omx27-views.js"), MM = await import("./js/midi-map.js");
  const hexOf = (b) => Buffer.from(b).toString("hex");
  ok(X.MODE_REMOTE === 9 && hexOf(X.enterRemote()) === "f07d00005105" + "09f7" && hexOf(X.sysex(0x5B)) === "f07d00005bf7",
     "omx: MODE_REMOTE is 9 (config.h OMXMode); the MODE command F0 7D 00 00 51 05 09 F7; the LED latch 5B");
  const pk = X.parse(X.keyMsg(13, 3)), pe = X.parse(Uint8Array.of(0xF0, 0x7D, 0, 0, 0x51, 1, 0, 4, 0xF7)), pp = X.parse(X.potMsg(4, 100, 12345));
  ok(pk.type === "key" && pk.key === 13 && pk.ev === 3 && pe.type === "enc" && pe.delta === -4 && X.parse(X.encMsg(3)).delta === 3
     && pp.type === "pot" && pp.pot === 4 && pp.v === 100 && pp.hires === 12345 && X.parse(Uint8Array.of(0xF0, 0x7D, 0, 0, 0x51, 2, 1, 0xF7)).z === 1
     && X.parse(X.statusMsg(4)).s === 4 && X.parse([0xF0, 0x7E, 0, 0, 0x51, 0, 1, 1, 0xF7]) === null && X.parse([0x90, 60, 100]) === null,
     "omx: key, encoder (dir 0 CCW, 2 CW, amt), button, pot (v7 + 14-bit) and status decode; others are none");
  ok(hexOf(X.enc7([0x80, 0x7F, 0xFF, 0, 0, 0, 0, 0x81])) === "05007f7f00000000" + "0101" && X.enc7(new Uint8Array(32)).length === 37,
     "omx: enc7 (a high-bits byte, then 7 low parts): 32 bytes are 37");
  // remote_test.py's _pack and _enc7 (PIL, rotate 180) on this image gave these bytes
  const bits = new Uint8Array(128 * 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) if ((x * 7 + y * 13) % 11 < 3 || x === y || (x < 9 && y < 4)) bits[y * 128 + x] = 1;
  const fb = X.pack(bits);
  ok(createHash("sha256").update(fb).digest("hex") === "dab809b51637adc3ea0bdc5dfe376069213bb6c3a8f3349e3141860eb666a25f"
     && hexOf(fb.subarray(0, 16)) === "8410430c30c208218618618410430c30" && hexOf(fb.subarray(496)) === "10430c30c20821f6f9f3f4f8f3fcf0f2"
     && hexOf(X.enc7(fb.subarray(160, 192))) === "240821061861041048430c30420821060418610410430c3049420821061861040010430c30",
     "omx: the screen packs as remote_test.py does (SSD1306 pages, 180 deg; chunk 5 enc7'd the same)");
  ok(X.unpack(fb).every((b, i) => b === bits[i]) && X.dec7(X.enc7(fb.subarray(0, 32)), 32).every((b, i) => b === fb[i]), "omx: unpack and dec7 undo them");
  ok(X.isOmxPortName("OMX-27") && X.isOmxPortName("omx-27-v3 MIDI 1") && !X.isOmxPortName("FM-1"), "omx: its port is any name with OMX in it");
  // the session: changed LEDs only, a batch past 8, one frame in flight (ACK or 250 ms), 15 fps, only changed chunks
  {
    let t = 0;
    const sent = [], S = new X.OmxSession({ send: (b) => sent.push(b), now: () => t });
    S.enter();
    ok(sent.length === 1 && hexOf(sent[0]) === hexOf(X.enterRemote()) && !S.tick(), "session: Connect sends the MODE command; nothing more before 52 02");
    S.feed(X.statusMsg(2)); sent.length = 0;
    S.tick();
    const cmds = () => sent.map((b) => b[4]);
    ok(S.active && cmds().filter((c) => c === 0x5A).length === 1 && cmds().filter((c) => c === 0x5C).length === 16 && cmds().filter((c) => c === 0x5D).length === 1,
       "session: in REMOTE mode, every LED (one batch) and the whole screen (16 chunks, latched) go out");
    sent.length = 0;
    const leds = Array.from({ length: 27 }, () => [0, 0, 0]); leds[5] = [127, 0, 0]; S.setLeds(leds);
    const f2 = new Uint8Array(512); f2[100] = 1; S.setFrame(f2);
    t = 10; S.tick();
    ok(sent.length === 0, "session: within 30 ms nothing more goes; the frame waits for its ACK");
    t = 40; S.tick();
    ok(cmds().join() === "89,91", "session: one changed LED: 59 5 r g b, then 5B");
    S.feed(X.statusMsg(4)); t = 80; sent.length = 0; S.tick();
    ok(cmds().join() === "92,93" && sent[0][5] === 3, "session: after the ACK, only the changed chunk (3) and 5D");
    sent.length = 0; f2[0] = 9; t = 100; S.tick();
    ok(sent.length === 0, "session: no ACK yet: no frame");
    t = 340; S.tick();
    ok(cmds().join() === "92,93", "session: a lost ACK: the next frame after 250 ms");
    S.feed(X.statusMsg(4)); sent.length = 0; t = 360; S.tick();
    ok(sent.length === 0, "session: the same frame and LEDs: nothing");
    S.clear();
    ok(cmds().filter((c) => c === 0x5A).length === 1 && cmds().filter((c) => c === 0x5C).length === 16 && sent.filter((b) => b[4] === 0x5A)[0].slice(7, -1).every((v) => v === 0),
       "session: clear() turns every LED off and blanks the screen");
    S.feed(X.statusMsg(3)); sent.length = 0; t = 1000; S.setFrame(f2); S.tick();
    ok(!S.active && sent.length === 0, "session: after 52 03 (REMOTE left) nothing goes");
    S.feed(X.statusMsg(2)); t = 1100; S.tick();
    ok(S.active && sent.filter((b) => b[4] === 0x5C).length === 16, "session: 52 02 again (MODE while in REMOTE mode answers 52 03, 52 02): everything sent again");
  }
  // ---- the views
  const acts = (a, kind) => a.filter((x) => x.kind === kind);
  const D = 1, U = 0, Q = 3;
  const down = (v, k, t = 0) => v.key(k, D, t), up = (v, k, t = 0) => v.key(k, U, t);
  const click = (v, k, t) => [...v.key(k, D, t), ...v.key(k, U, t + 40), ...v.key(k, Q, t + 40)];
  {
    const v = new V.OmxViews();
    ok(V.FM1_WHITES.length === 16 && V.FM1_SHARPS.length === 11 && V.FM1_SHARPS.map((k) => 53 + k).join() === "54,56,58,61,63,66,68,70,73,75,78",
       "views: the FM-1's 27 keys are 16 whites (F3..G5) and 11 sharps (F#3 .. F#5)");
    ok(v.view === V.VIEW.BASE && v.knob === E.SELECT && v.range === 0, "views: Base, SELECT selected, Range 1 at first");
    let a = down(v, 15);
    ok(a.length === 1 && a[0].kind === "key" && a[0].k === 0 && a[0].down, "Base R1: key 15 (F4) plays the FM-1's first F (key 0, F3)");
    a = up(v, 15);
    ok(a.length === 1 && a[0].k === 0 && !a[0].down, "Base: its release lets it go");
    ok(down(v, 3)[0].k === 1 && up(v, 3)[0].k === 1 && down(v, 26)[0].k === 19, "Base R1: black key 3 (F#4) plays F#3; key 26 (C6) plays C5");
    up(v, 26);
    down(v, 12); up(v, 12);
    ok(v.range === 1 && down(v, 15)[0].k === 12 && down(v, 23)[0].k === 26, "Base R2: key 15 plays the second F (key 12), key 23 (G5) the FM-1's top G5");
    up(v, 15); up(v, 23);
    ok(down(v, 24).length === 0 && down(v, 9).length === 0 && v.roleOf(26) === null, "Base R2: keys past the FM-1's (24, 9, 26) do nothing");
    up(v, 24); up(v, 9);
    a = down(v, 1);
    ok(a.length === 1 && a[0].kind === "btn" && a[0].b === B.OCTDN && a[0].down && up(v, 1)[0].down === false && down(v, 2)[0].b === B.OCTUP,
       "Base: keys 1 and 2 hold OCT- and OCT+");
    up(v, 2);
    ok(v.button === B.PLAY, "Base: OCT- and OCT+ pressed are not selected (AUX's button stays PLAY)");
    // the knob quick keys: held, KN2 with key 7, the whites still play
    down(v, 13);
    ok(v.overlay() === "knob" && v.screen().title === "KNOBS", "knob quick keys: key 13 held shows them (KNOBS)");
    a = down(v, 7);
    ok(a.length === 1 && a[0].kind === "select" && a[0].role === E.K2 && v.knob === E.K2, "knob quick keys: key 7 selects KN2");
    up(v, 7);
    ok(acts(v.enc(3), "turn")[0].role === E.K2 && v.enc(-2)[0].steps === -2, "the encoder turns the selected knob (KN2), its amt as detents");
    ok(down(v, 20)[0].kind === "key" && down(v, 10).length === 0, "knob quick keys: the whites still play; key 10 does nothing");
    up(v, 20); up(v, 10); up(v, 13);
    ok(v.overlay() === null, "knob quick keys: let go, they close");
    // double click latches, a click closes
    click(v, 13, 1000);
    ok(v.overlay() === null, "a single click on 13 does not latch");
    click(v, 13, 3000); click(v, 13, 3200);
    ok(v.overlay() === "knob" && v.qk.knob.latched, "a double click on 13 latches the knob quick keys");
    ok(down(v, 3)[0].role === E.SELECT, "latched: key 3 selects SEL");
    up(v, 3);
    click(v, 13, 5000);
    ok(v.overlay() === null, "latched: a single click closes them");
    // the button quick keys: PLAY pressed and selected, the whites mute, OCT selectable, AUX presses the selected
    down(v, 14);
    ok(v.overlay() === "btn" && v.screen().title === "BUTTONS", "button quick keys: key 14 held shows them (BUTTONS)");
    a = down(v, 25);
    ok(a.length === 1 && a[0].kind === "btn" && a[0].b === B.PLAY && a[0].down, "button quick keys: key 25 presses PLAY");
    a = up(v, 25);
    ok(a[0].b === B.PLAY && !a[0].down, "button quick keys: and lets it go");
    ok(down(v, 21)[0].b === B.HOME && v.button === B.HOME && down(v, 5)[0].b === B.FX && v.button === B.FX, "button quick keys: HOME (21), FX (5): pressed and selected");
    up(v, 21); up(v, 5);
    ok(down(v, 16).length === 0 && down(v, 3).length === 0, "button quick keys: the white keys (16) and keys 3, 4 do not play");
    up(v, 16); up(v, 3);
    down(v, 1); up(v, 1);
    ok(v.button === B.OCTDN, "button quick keys: OCT- is selectable here");
    up(v, 14);
    ok(down(v, 0)[0].b === B.OCTDN && up(v, 0)[0].down === false, "AUX presses the selected button (OCT-) while held");
    // ranges and knob selects in Seq: the 1:1 map, AUX toggled by K4
    v.pot(0, 40);
    ok(v.view === V.VIEW.SEQ && v.screen().title === "SEQ", "K1 at 40 (second zone): the Seq view");
    const seqKeys = [];
    for (let k = 1; k <= 26; k++) { const r = down(v, k); seqKeys.push(r[0].k); up(v, k); }
    ok(seqKeys.slice(0, 10).join() === V.FM1_SHARPS.slice(0, 10).join() && seqKeys.slice(10).join() === V.FM1_WHITES.join(),
       "Seq: blacks 1..10 are the first 10 FM-1 sharps, whites 11..26 its 16 whites, in order");
    ok(down(v, 0)[0].kind === "btn" && (up(v, 0), true), "Seq: AUX is the button quick key at first");
    v.pot(3, 100);
    ok(v.auxBlack && down(v, 0)[0].k === V.FM1_SHARPS[10] && /AUX F#5/.test(v.screen().line), "Seq: K4 up, AUX is the 11th sharp (F#5)");
    up(v, 0); v.pot(3, 10);
    ok(!v.auxBlack, "Seq: K4 down, the button quick key again");
    // Keyboard: notes, channel K3, octave K4
    v.pot(0, 70);
    ok(v.view === V.VIEW.KEYS, "K1 at 70: the Keyboard view");
    v.pot(2, 20); v.pot(3, 95);
    a = down(v, 12);
    ok(a[0].kind === "midi" && a[0].bytes.join() === [0x92, 60 + 24, 100].join() && v.screen().line.startsWith("CH 3  OCT +2"),
       "Keyboard: K3 at 20 is channel 3, K4 at 95 octave +2: key 12 (C4) sends note-on C6 at 100 on channel 3");
    v.pot(3, 64);
    ok(up(v, 12)[0].bytes.join() === [0x82, 84, 0].join(), "Keyboard: the note-off is the note that went down, after an octave change");
    ok(down(v, 0)[0].kind === "btn", "Keyboard: AUX is the button quick key"); up(v, 0);
    // Quick Keys: knob shortcuts select, button shortcuts select and press
    v.pot(0, 120);
    ok(v.view === V.VIEW.QUICK && v.screen().title === "QUICK KEYS", "K1 at 120: the Quick Keys view");
    ok(down(v, 9)[0].role === E.K4 && v.knob === E.K4 && (up(v, 9), true), "Quick Keys: key 9 selects KN4");
    a = down(v, 23);
    ok(a[0].kind === "btn" && a[0].b === B.PLAY && a[0].down && v.button === B.PLAY && !up(v, 23)[0].down, "Quick Keys: key 23 selects PLAY and presses it");
    ok(down(v, 11)[0].b === B.FX && down(v, 19)[0].b === B.HOME && down(v, 17).length === 0, "Quick Keys: 11 FX, 19 HOME, 17 nothing");
    const rel = v.releaseAll();
    ok(rel.length === 2 && rel.every((x) => !x.down) && v.held.size === 0, "views: releaseAll lets every held key and button go");
  }
  // K1 / K2 zones, with hysteresis
  {
    ok(V.zoneOf(0, 4, null) === 0 && V.zoneOf(31, 4, null) === 0 && V.zoneOf(32, 4, null) === 1 && V.zoneOf(127, 4, null) === 3, "zones: K1's four (0..31, 32..63, 64..95, 96..127)");
    ok(V.zoneOf(33, 4, 0) === 0 && V.zoneOf(35, 4, 0) === 1 && V.zoneOf(30, 4, 1) === 1 && V.zoneOf(28, 4, 1) === 0, "zones: a zone changes only 3 past its edge (hysteresis)");
    const v = new V.OmxViews();
    ok(v.pot(0, 33).length === 0 && v.pot(0, 36)[0].view === 1 && v.pot(0, 30).length === 0, "K1: no view flicker around an edge");
    const t = v.pot(1, 127, 0, 1000);
    ok(t[0].kind === "theme" && t[0].theme === 5 && v.screen(1500).line === "THEME NIGHT" && v.screen(3000).line !== "THEME NIGHT" && V.THEMES.length === 6,
       "K2: six themes; the top one (Night), its name on the screen a moment");
    ok(new V.OmxViews(v.saved()).theme === 5 && new V.OmxViews({ theme: 99, knob: 42 }).theme === 0, "views: the theme (and selections) kept in prefs; bad values ignored");
  }
  // Range 2: the playing keys past the FM-1's G5 (G#5 A#5 A5 B5 C6) lit dark red; Range 1 has none
  {
    const v = new V.OmxViews(), red = (l, k) => l[k][0] > 0 && l[k][1] === 0 && l[k][2] === 0;
    const dead = (l) => [...Array(27).keys()].filter((k) => red(l, k) && k !== 0);
    ok(dead(v.leds()).length === 0, "Range 1: no dead keys");
    v.range = 1;
    const l = v.leds();
    ok(dead(l).join() === "9,10,24,25,26" && l[24][0] < 64, "Range 2: G#5 A#5 A5 B5 C6 dark red, dimmer than a shortcut");
    v.key(14, 1, 0);
    ok(!red(v.leds(), 24), "Range 2: the button quick keys cover the dead keys (no red under HOME..REC)");
  }
  // the LEDs: shortcuts at 50% and full when pressed or selected; mirrored keys dark unless the FM-1 lights them
  {
    const v = new V.OmxViews(), lv = new Uint8Array(27);
    const L = () => v.leds((k) => lv[k]);
    let l = L();
    ok(l[0].join() === "64,0,0" && l[1].join() === "0,64,64" && l[11].join() === "64,127,0" && l[12].join() === "64,32,0",
       "LEDs: AUX, OCT- at 50%; Range 1 selected (full lime), Range 2 at 50%");
    ok(l[15].join() === "0,0,0" && l[3].join() === "0,0,0", "LEDs: keys mirroring the FM-1's are dark while its LEDs are");
    lv[0] = 255; lv[1] = 40;
    l = L();
    ok(l[15].join() === "127,127,127" && l[3].every((c) => c > 0 && c < 60) && l[3][0] === l[3][2], "LEDs: lit on the FM-1, the mirror lights in the theme's hue (White), its level setting the brightness");
    v.theme = 1; l = L();
    ok(l[15].join() === V.THEMES[1].key.map((c) => Math.min(127, Math.round(c / 2))).join(), "LEDs: another theme, another hue (Ember)");
    v.theme = 0;
    v.key(0, 1); l = L();
    ok(l[0].join() === "127,0,0", "LEDs: AUX full while pressed"); v.key(0, 0);
    v.key(13, 1); l = L();
    ok(l[13].join() === "127,0,64" && l[3].join() === "0,0,127" && l[4].join() === "0,0,64" && l[6].join() === "64,0,0" && l[15].join() === "127,127,127",
       "LEDs: knob quick keys: the toggle full, the selected knob (SEL) full, the others at 50%; F still mirrors");
    v.key(13, 0); v.key(14, 1); l = L();
    ok(l[25].join() === "0,127,64" && l[21].join() === "64,32,0" && l[15].join() === "0,0,0" && l[3].join() === "0,0,0",
       "LEDs: button quick keys: PLAY (selected) full, HOME at 50%; the muted whites dark");
    v.key(14, 0);
    v.pot(0, 70); v.key(12, 1); l = L();
    ok(l[12].join() === "127,127,127" && l[13].join() === "0,0,0", "LEDs: Keyboard: a held key lights in the theme's hue, the rest dark");
    v.key(12, 0);
    v.pot(0, 40); lv.fill(0); lv[V.FM1_WHITES[3]] = 255; lv[V.FM1_SHARPS[0]] = 96; l = L();
    ok(l[14].join() === "127,127,127" && l[1].join() === "79,79,79" && l.filter((c) => c.some((x) => x)).length === 3,
       "LEDs: Seq mirrors each FM-1 key's LED (and AUX the button quick key)");
  }
  // K5: MASTER with pickup (midi-map.js MasterPot, as a learned MASTER pot)
  {
    const v = new V.OmxViews();
    let a = v.pot(4, 10, 10 << 7, 0, 768);
    ok(a.length === 1 && a[0].kind === "pickup" && a[0].first && a[0].at === 768 && /^K5 \d+% TO 75%$/.test(v.screen(10).line), "K5 far from MASTER: a pickup, not a change (the screen says where)");
    a = v.pot(4, 50, 50 << 7, 0, 768);
    ok(a[0].kind === "pickup" && !a[0].first, "K5: still away, still waiting");
    a = v.pot(4, 100, 100 << 7, 0, 768);
    ok(a[0].kind === "master" && a[0].value === Math.round(12800 * 1023 / 16383), "K5 crossing MASTER picks it up");
    a = v.pot(4, 64, 64 << 7, 0, a[0].value);
    ok(a[0].kind === "master" && Math.abs(a[0].value - 512) <= 1 && v.screen(10).line === "MASTER 50%", "K5 then follows (MASTER 50%)");
    a = v.pot(4, 66, 66 << 7, 0, 300);
    ok(a[0].kind === "pickup", "K5: MASTER moved by something else: pickup again");
    const mp = new MM.MasterPot();
    ok(mp.feed(767, 1023, 768)[0].kind === "master", "MasterPot: a pot already at MASTER takes it at once");
  }
}

// ---- the Editor panel on an .rfm1 firmware (js/managers.js, web/managers/managers.json): SLOOP's and KARMA's editors are
// hosted, take the "Felucca" port and talk SysEx through the bridge to a fake .rfm1 engine (midiIn / midiOut, API.md)
{
  const { ManagerBridge, editorOf, portOf } = await import("./js/managers.js");
  const spec = JSON.parse(readFileSync(new URL("../managers/managers.json", import.meta.url), "utf8"));
  const index = { managers: spec.managers, ports: spec.ports };
  const sloop = { id: "sloop", name: "SLOOP", engines: ["rfm1", "emu"], editor: "https://isod89.github.io/sloop-fm1/webapp/editor/" };
  const karma = { id: "karma", name: "KARMA", engines: ["rfm1"], editor: null };
  ok(editorOf(sloop, index)?.kind === "hosted" && editorOf(sloop, index).manager.id === "sloop" && portOf(sloop, index) === "Felucca", "editor: SLOOP's editor is hosted, port Felucca");
  ok(editorOf(karma, index)?.kind === "hosted" && portOf(karma, index) === "Felucca", "editor: KARMA's editor is hosted, port Felucca");
  ok(editorOf({ id: "skiff", engines: ["rfm1"], editor: "https://x/" }, index)?.kind === "real", "editor: a firmware whose editor is only on its site stays a link");
  // the fake .rfm1 engine: an INFO request (F0 7D .. 01 F7) answered by a SysEx reply on its MIDI out, in two chunks
  const fake = { inq: [], outq: [], midiIn(b) { this.inq.push(Uint8Array.from(b)); if (b[0] === 0xf0 && b[b.length - 2] === 0x01) this.outq.push(Uint8Array.of(0xf0, 0x7d, 0x02, 0x53, 0x4c), Uint8Array.of(0xf8, 0x4f, 0x50, 0xf7)); },
                midiOut() { const o = this.outq.flatMap((x) => [...x]); this.outq = []; return Uint8Array.from(o); } };
  const bridge = new ManagerBridge({ toEngine: (b) => fake.midiIn(b), win: null, BC: null });
  const got = [];
  bridge.receive({ __fm1mgr: 1, sid: "s1", type: "hello", manager: "sloop" }, "frame", (m) => got.push(m));
  ok(got[0]?.type === "state" && got[0].connected === false, "editor: no port before the .rfm1 firmware runs");
  bridge.setTarget({ port: portOf(sloop, index), firmware: "SLOOP 2.8.4", engine: "rfm1" });
  ok(got.at(-1).type === "state" && got.at(-1).connected && got.at(-1).port === "Felucca" && got.at(-1).engine === "rfm1", "editor: the .rfm1 engine gives the editor its port");
  bridge.receive({ __fm1mgr: 1, sid: "s1", type: "midi", bytes: Uint8Array.of(0xf0, 0x7d, 0x01, 0xf7) }, "frame", (m) => got.push(m));
  ok(fake.inq.length === 1 && fake.inq[0].length === 4, "editor: the editor's SysEx reaches the .rfm1 engine's MIDI in");
  const out = fake.midiOut();
  bridge.fromEngine(out.subarray(0, 3)); bridge.fromEngine(out.subarray(3));
  const reply = got.filter((m) => m.type === "midi");
  ok(reply.length === 1 && Array.from(reply[0].bytes).join() === [0xf0, 0x7d, 0x02, 0x53, 0x4c, 0x4f, 0x50, 0xf7].join(), "editor: the firmware's SysEx reply comes back whole (clock dropped)");
  bridge.setTarget({ port: null });
  bridge.receive({ __fm1mgr: 1, sid: "s1", type: "midi", bytes: Uint8Array.of(0xf0, 0x7d, 0x01, 0xf7) }, "frame", () => {});
  ok(fake.inq.length === 1, "editor: nothing reaches the engine once the port is gone");
}

// ---- a DX7 cartridge to the FM-1 (js/cart.js; docs/CART-UPLOAD.md): parsed, checked, sent to a fake MIDI port
{
  const C = await import("./js/cart.js");
  const bank = (ch = 0, bad = false) => {
    const m = new Uint8Array(4104); m.set([0xF0, 0x43, ch, 0x09, 0x20, 0x00]);
    for (let k = 0; k < 32; k++) for (let i = 0; i < 128; i++) m[6 + 128 * k + i] = i < 118 ? (k + i) & 0x7F : `VOICE ${String(k + 1).padStart(2, "0")}  `.charCodeAt(i - 118);
    let s = 0; for (let i = 6; i < 4102; i++) s += m[i];
    m[4102] = ((128 - (s & 0x7F)) & 0x7F) ^ (bad ? 1 : 0); m[4103] = 0xF7; return m;
  };
  const one = C.parseCarts(bank());
  ok(one.length === 1 && one[0].ok && !one[0].fixed && one[0].names[0] === "VOICE 01" && one[0].names[31] === "VOICE 32" && one[0].bytes.length === 4104,
     "cart: a 32-voice bank parsed, its 32 names, the checksum right");
  const two = C.parseCarts(Uint8Array.from([...bank(3), 0xF0, 0x7E, 0x00, 0xF7, ...bank(0, true)]));
  ok(two.length === 3 && two[0].ok && two[0].bytes[2] === 0 && !two[1].ok && two[2].ok && two[2].fixed && two[2].bytes[4102] === one[0].bytes[4102],
     "cart: several dumps in a file: each listed, the channel set to 0, a wrong checksum corrected, other SysEx not a bank");
  const short = bank().subarray(0, 200), c = C.parseCarts(Uint8Array.from([...short, 0xF7]));
  ok(!c[0].ok && /not a 32-voice bank/.test(c[0].why) && !C.parseCarts(new Uint8Array(10))[0].ok, "cart: a short dump, no SysEx: refused with why");
  const sent = [], out = (name) => ({ name, send: (b) => sent.push([name, b]) });
  const access = { outputs: new Map([["a", out("FM-1 1F2D")], ["b", out("IAC Bus 1")], ["c", out("FM-1 update")], ["d", out("FM-1")]]) };
  const outs = C.fm1Outputs(access);
  ok(outs.map((o) => o.name).join() === "FM-1,FM-1 1F2D", "cart: FM-1 outputs, USB first, never the updater's or another device");
  C.sendCart(outs[0], one[0].bytes);
  let threw = false; try { C.sendCart(outs[0], short); } catch (_) { threw = true; }
  ok(sent.length === 1 && sent[0][0] === "FM-1" && sent[0][1].length === 4104 && sent[0][1][0] === 0xF0 && sent[0][1][4103] === 0xF7 && threw,
     "cart: the whole 4104-byte dump in one send to the USB port; anything else refused");
  ok((await C.queryUserBanks()) === null && /up to 3 on RemoteFM1 0.3.0, 16 from 0.3.1/.test(C.banksText(null)) && /2 of 16 USER/.test(C.banksText({ max: 16, names: ["A", "B"] })),
     "cart: no bank query yet (0.3.0): the limits as text; a query's answer shown when there is one");

  // a fake 0.3.1 FM-1 (firmware/sa/sa_ubank.c as docs/CART-UPLOAD.md says): BANKS, TARGET, DELETE, STORED
  const fake = ({ answers = true, session = false } = {}) => {
    const slots = new Map([[0, "BANK A"], [4, "BANK E"]]), ls = new Set(), log = [];
    let tgt = null;
    const reply = (body) => { const d = Uint8Array.from([0xF0, 0x7D, 0x52, 0x46, 0x4B, ...C.pack7(body), 0xF7]); setTimeout(() => ls.forEach((f) => f({ data: d })), 5); };
    const free = () => { for (let k = 0; k < 16; k++) if (!slots.has(k)) return k; return 0; };
    const inp = { name: "FM-1", addEventListener: (_, f) => ls.add(f), removeEventListener: (_, f) => ls.delete(f) };
    const o = { name: "FM-1", send: (m) => {
      m = [...m]; log.push(m);
      if (!answers) return;
      if (m[1] === 0x43) {                         // a DX7 dump: STORED
        const k = tgt ?? free(); tgt = null;
        if (!session) slots.set(k, String.fromCharCode(...m.slice(6 + 118, 6 + 128)).trimEnd());
        return reply([4, k, session ? 4 : 0]);
      }
      const b = C.unpack7(m.slice(5, -1));
      if (b[0] === 0) {
        const ks = [...slots.keys()].sort((x, y) => x - y), r = [0, 16, ks.length, 0, free(), 16];
        ks.forEach((k) => r.push(k, k, 0, 0, 0, 1, 2, 3, 4, ...[...slots.get(k).padEnd(10)].map((c) => c.charCodeAt(0))));
        reply(r);
      } else if (b[0] === 2) { if (!session) tgt = b[1]; reply([2, b[1], session ? 4 : b[1] < 16 ? 0 : 2]); }
      else if (b[0] === 3) reply([3, b[1], session ? 4 : slots.delete(b[1]) ? 0 : 2]);
    } };
    return { access: { inputs: new Map([["i", inp]]), outputs: new Map([["o", o]]) }, out: o, slots, log };
  };
  {
    const f = fake();
    const info = await C.queryUserBanks(C.webMidiPort(f.access, f.out), { wait: 50 });
    ok(info && info.max === 16 && info.banks.map((b) => `${b.slot}:${b.name}`).join() === "0:BANK A,4:BANK E" && info.next === 1 && info.banks[1].crc === 0x04030201,
       "cart: BANKS lists the stored banks by slot (gaps kept), their names and CRCs, the next free slot");
    const r1 = await C.sendCartTo(C.webMidiPort(f.access, f.out), one[0].bytes);
    ok(r1 && r1.slot === 1 && r1.status === 0 && f.slots.get(1) === "VOICE 01" && f.log.at(-1).length === 4104,
       "cart: a plain send (no TARGET) goes where the unit puts it; STORED confirms it");
    const r2 = await C.sendCartTo(C.webMidiPort(f.access, f.out), one[0].bytes, 4);
    const t = C.unpack7(f.log.at(-2).slice(5, -1));
    ok(r2 && r2.slot === 4 && r2.status === 0 && f.slots.get(4) === "VOICE 01" && t[0] === 2 && t[1] === 4 && f.log.at(-2)[4] === 0x0B,
       "cart: Replace: TARGET 4, then the dump; STORED says slot 4");
    const d = await C.deleteBank(C.webMidiPort(f.access, f.out), 0), d2 = await C.deleteBank(C.webMidiPort(f.access, f.out), 9);
    ok(d && d.status === 0 && !f.slots.has(0) && d2 && d2.status === 2 && /bad request/.test(C.STATUS[2]),
       "cart: Delete: DELETE's reply 0 (gone); an empty slot: 2");
    const s = fake({ session: true }), r3 = await C.sendCartTo(C.webMidiPort(s.access, s.out), one[0].bytes, 3);
    ok(r3 && r3.status === 4 && !s.slots.has(3) && s.log.length === 1, "cart: in a session TARGET is refused (4) and the dump not sent");
    const old = fake({ answers: false });
    const q = await C.queryUserBanks(C.webMidiPort(old.access, old.out), { wait: 20 }), r4 = await C.sendCartTo(C.webMidiPort(old.access, old.out), one[0].bytes, null, { ms: 30 });
    let thr = false; try { await C.sendCartTo(C.webMidiPort(old.access, old.out), one[0].bytes, 2); } catch (_) { thr = true; }
    ok(q === null && r4 === null && old.log.at(-2).length === 4104 && thr && (await C.deleteBank(C.webMidiPort(old.access, old.out), 0, { ms: 20 })) === null,
       "cart: 0.3.0 (no replies): no list, a plain send still goes out (null: the screen confirms), Replace refused before the dump, Delete null");
  }

  // RemoteFM1 running in this page (the Editor button: editor-panel.js): the same sender through the in-page port, the
  // core's MIDI in and out in USB-packet-sized pieces (engines/rfm1: rfm1_midi_in / rfm1_midi_out_take)
  {
    const { MidiAssembler, editorOf } = await import("./js/managers.js");
    const f = fake(), asm = new MidiAssembler(), chunks = [];
    const port = C.corePort({ name: "RemoteFM1 in this page", send: (b) => { chunks.push(b.length); for (let i = 0; i < b.length; i += 3) asm.push(b.subarray(i, i + 3), (m) => f.out.send(m)); } });
    f.access.inputs.get("i").addEventListener("midimessage", (e) => { for (let i = 0; i < e.data.length; i += 3) port.feed(e.data.subarray(i, i + 3)); });
    port.feed(Uint8Array.of(0xF0, 0x7D, 0x52));    // (half a message before a listener: dropped with reset)
    port.reset();
    const info = await C.queryUserBanks(port, { wait: 50 });
    const r1 = await C.sendCartTo(port, one[0].bytes), r2 = await C.sendCartTo(port, one[0].bytes, 4), d = await C.deleteBank(port, 0);
    ok(info && info.banks.map((b) => `${b.slot}:${b.name}`).join() === "0:BANK A,4:BANK E" && r1 && r1.slot === 1 && r1.status === 0 && f.slots.get(1) === "VOICE 01"
       && r2 && r2.slot === 4 && f.slots.get(4) === "VOICE 01" && d && d.status === 0 && !f.slots.has(0) && chunks.includes(4104),
       "cart, in this page: BANKS, a plain send (STORED), Replace and Delete through the core's MIDI in and out");
    ok(editorOf({ id: "remotefm1", engines: ["rfm1", "emu"] }, { managers: [] })?.kind === "cart" && editorOf({ id: "remotefm1" }, null)?.kind === "cart",
       "cart, in this page: RemoteFM1's Editor is the cartridge sender");
  }
}

// ---- the firmware's own button names (panel.js buttonLabels; the OMX-27 views): a fake rfm1/native info, fallbacks
{
  const { buttonLabels, PANEL_LABELS } = await import("./js/panel.js");
  const { OmxViews } = await import("./js/omx27-views.js");
  const fw = ["FX", "KEY", "ENV", "LFO", "EDIT", "GLO", "HOME", "SAVE", "PERF", "SEQ", "PLAY", "REC", "OCT-", "OCT+"];
  const fake = await createEngine({ sampleRate: 48000, files: {}, flash: null, options: {} });
  const info = { ...fake.info(), buttonNames: fw };   // what rfm1/native engines give: the descriptor's button_names
  ok(buttonLabels(info.buttonNames).join() === fw.join() && buttonLabels(info.buttonNames, false).join() === PANEL_LABELS.join(),
     "button names: the firmware's own; the setting off gives the printed ones");
  const holes = fw.slice(); holes[1] = null; holes[8] = "  "; holes[3] = "";
  const got = buttonLabels(holes);
  ok(got[1] === "SEL" && got[8] === "ARP" && got[3] === "LFO" && got[0] === "FX" && got.length === 14,
     "button names: null / blank / empty entries fall back to the printed name");
  ok([null, undefined, [], ["A"]].every((n) => buttonLabels(n).join() === PANEL_LABELS.join()) && buttonLabels(fake.info().buttonNames).join() === PANEL_LABELS.join(),
     "button names: none (emu, mock, short array): the printed labels");
  const v = new OmxViews({ button: 8 });
  v.setButtonNames(buttonLabels(fw));
  ok(v.screen(0).line.includes("AUX PERF"), "button names: the OMX-27 views name AUX by the firmware's name");
  v.setButtonNames(null);
  ok(v.screen(0).line.includes("AUX ARP"), "button names: the OMX-27 views fall back to the printed name");
}

// ---- live labels (FM1VST docs/DYNAMIC-LABELS.md; panel.js panelLabels, worklet/host.js LabelWatch): the 49-slot merge
// over the static names, and a fake engine whose labels change reaching the names drawn
{
  const { panelLabels, PANEL_LABELS } = await import("./js/panel.js");
  const { LabelWatch } = await import("./worklet/host.js");
  const { OmxViews } = await import("./js/omx27-views.js");
  const { labelSet, cleanLabel } = await import("../engines/common/shared.js");
  const fw = ["KICK", "TRK", "", null, "EDIT", "GLO", "HOME", "SAVE", "PERF", "SEQ", "PLAY", "REC", "OCT-", "OCT+"];
  const list = new Array(49).fill(null);
  list[8 + 0] = "undo"; list[8 + 1] = ""; list[8 + 8] = " MIDI FX "; list[3] = "CUTOFF"; list[1] = ""; list[22] = "STEP 1"; list[38] = "MUTE"; list[37] = "G5";
  const l = panelLabels(fw, list);
  ok(l.buttons[0] === "UNDO" && l.buttons[8] === "MIDI FX" && l.buttons[2] === "ENV" && l.buttons[3] === "LFO" && l.buttons[4] === "EDIT" && l.buttons.length === 14,
     "live labels: a live string wins (trimmed, upper case); not given (null): button_names, then the printed name");
  ok(l.btnOff[1] && l.buttons[1] === "TRK" && !l.btnOff[0] && l.btnOff.filter(Boolean).length === 1, "live labels: \"\" = no job: the static name, drawn dim");
  ok(l.knobs[3] === "CUTOFF" && l.knobs[0] === null && l.knobOff[1] && l.knobs[1] === null, "live labels: knobs by role (null: the printed name; \"\": dim)");
  ok(l.keys[0] === "STEP 1" && l.keys[1] === "MUTE" && l.keys[26] === "G5" && l.keys[2] === null && l.keys.length === 27,
     "live labels: keys F3 = W1, F#3 = B1, G5 = W16");
  const off = panelLabels(fw, list, false);
  ok(off.buttons.join() === PANEL_LABELS.join() && off.keys.every((k) => k === null) && off.knobs.every((k) => k === null) && !off.btnOff.some(Boolean),
     "live labels: the setting off: all printed, nothing live");
  ok(panelLabels(fw, null).buttons.join() === panelLabels(fw, [1, 2]).buttons.join() && panelLabels(fw, null).buttons[0] === "KICK",
     "live labels: none (null, a wrong length): the static names as before");
  ok(cleanLabel("  ab\u00e9cdefghijklmn ") === "abcdefghij" && cleanLabel(null) === null && cleanLabel("   ") === "",
     "live labels: an engine's label is at most 10 printable ASCII characters, trimmed");

  // a fake engine: epoch 0 (none), then two sets; the worklet's watch posts only on a move; the page's merge follows
  let epoch = 0, shift = false;
  const eng = { labels() { if (!epoch) return null; const li = new Array(49).fill(null); li[8] = shift ? "UNDO" : "DRUMS"; li[8 + 5] = shift ? "SHIFT" : null; return labelSet(epoch, li); } };
  const w = new LabelWatch(), v = new OmxViews({ button: 0 });
  let names = null;
  const pump = () => { const m = w.take(eng); if (m) { names = panelLabels(fw, m.list); v.setButtonNames(names.buttons); } return m; };
  ok(pump() === null && w.take({}) === null && w.take({ info() {} }) === null, "live labels: epoch 0 or no labels(): no message (old engines unchanged)");
  epoch = 1;
  const m1 = pump();
  ok(m1 && m1.type === "labels" && m1.seq === 1 && m1.list.length === 49 && names.buttons[0] === "DRUMS" && names.buttons[5] === "GLO" && pump() === null,
     "live labels: the first set posts once; the same epoch again posts nothing");
  ok(v.screen(0).line.includes("AUX DRUMS"), "live labels: the OMX-27 views name AUX by the live label");
  shift = true; epoch = 2;
  pump();
  ok(names.buttons[0] === "UNDO" && names.buttons[5] === "SHIFT" && v.screen(0).line.includes("AUX UNDO"), "live labels: the epoch moves: the names follow (FX UNDO, GLO SHIFT)");
  epoch = 0;
  const m0 = pump();
  ok(m0 && m0.seq === 0 && m0.list === null && names.buttons[0] === "KICK", "live labels: back to epoch 0: list null, the static names again");
  const mock = await createEngine({ sampleRate: 48000, files: {}, flash: null, options: {} });
  ok(mock.labels() === null && new LabelWatch().take(mock) === null, "live labels: the mock engine has none");
}

// ---- RemoteFM1FW's .rfm1 files (tools/fetch_fw_catalog.mjs, build_catalog.mjs --fw-catalog): a fixture made from
// S1Vave's committed file with other manifests (no network); the merge, the guard, the browser's two sections
{
  const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const L = await import("./js/live.js"), G = await import("./tools/site_guard.mjs");
  const src = readFileSync(new URL("./fw/s1vave-1.0.rfm1", import.meta.url));
  const leb = (n) => { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
  const withManifest = (patch) => {           // the file with its "rfm1" custom section's JSON patched
    const parts = [src.subarray(0, 8)];
    let at = 8;
    while (at < src.length) {
      const id = src[at]; let p = at + 1, size = 0, sh = 0, b;
      do { b = src[p++]; size |= (b & 0x7f) << sh; sh += 7; } while (b & 0x80);
      const body = src.subarray(p, p + size);
      let nl = 0, q = 0; sh = 0;
      do { b = body[q++]; nl |= (b & 0x7f) << sh; sh += 7; } while (b & 0x80);
      if (id === 0 && body.subarray(q, q + nl).toString() === "rfm1") {
        const j = Buffer.from(JSON.stringify({ ...JSON.parse(body.subarray(q + nl).toString()), ...patch }));
        const nb = Buffer.concat([leb(4), Buffer.from("rfm1"), j]);
        parts.push(Buffer.from([0]), leb(nb.length), nb);
      } else parts.push(src.subarray(at, p + size));
      at = p + size;
    }
    return Buffer.concat(parts);
  };
  const dir = new URL(`./.test-fw-${process.pid}/`, import.meta.url), dirPath = fileURLToPath(dir);
  mkdirSync(dir, { recursive: true });
  const files = { "sloop-9.9.rfm1": withManifest({ id: "sloop", name: "SLOOP", version: "9.9", source_url: "https://github.com/isod89/sloop-fm1@0123456" }),
    "fm106-0.1.rfm1": withManifest({ id: "fm106", name: "Another FM-106", version: "0.1", source_url: "https://github.com/someone/other@0123456" }), "jiant-0.0.1.rfm1": withManifest({ id: "jiant", name: "JIANT FM", version: "0.0.1" }),
    "clipper-1.3.rfm1": withManifest({ id: "clipper", name: "Clipper", version: "1.3" }), "zzz-0.1.rfm1": withManifest({ id: "zzz", name: "Zzz", version: "0.1" }), "s1vave-1.0.rfm1": src,
    "remotefm1-0.4.1.rfm1": withManifest({ id: "remotefm1", name: "RemoteFM1", version: "0.4.1", license: "MPL-2.0" }),
    "hortator-0.26.0.rfm1": withManifest({ id: "hortator", name: "Hortator", version: "0.26.0" }),
    "pig_eon-0.1.rfm1": withManifest({ id: "pig_eon", name: "Pigeon", version: "0.1" }) };
  let sums = "";
  for (const [n, b] of Object.entries(files)) { writeFileSync(new URL(n, dir), b); sums += `${createHash("sha256").update(b).digest("hex")}  ${n}\n`; }
  writeFileSync(new URL("SHA256SUMS", dir), sums);
  writeFileSync(new URL("release.json", dir), JSON.stringify({ repo: "Quixotic7/RemoteFM1FW", tag: "fixture", url: "https://github.com/Quixotic7/RemoteFM1FW/releases/tag/fixture" }));
  // its catalog/catalog.json (fetch_fw_catalog.mjs puts it beside the files): editors and USB port names by id
  writeFileSync(new URL("catalog.json", dir), JSON.stringify({ schema: 1, firmwares: {
    zzz: { editor: "https://z.example/webapp/editor/", port: "Zzz FM-1" }, clipper: { editor: "https://c.example/editor/", port: "Clipper" },
    skiff: { editor: "https://illuminus5.github.io/skiff/webapp/editor/", port: "Felucca" }, sloop: { port: "bad\u0001port", editor: "javascript:alert(1)", site: "https://sloop.example/" },
    hortator: { editor: "https://deadactive.github.io/hortator/webapp/editor/", port: "Hortator", site: "https://other.example/", what: "Not an override.", tag: "Just the tag", overrides: ["image", "tag"] },
    jiant: { what: "Not an override either.", tag: "No" }, fm106: { site: "https://another.example/" },
    pig_eon: { what: "Our own words.", tag: "Our tag", overrides: ["what"] } } }));
  const out = join(tmpdir(), `fwcat-${process.pid}.json`), bc = fileURLToPath(new URL("./tools/build_catalog.mjs", import.meta.url));
  const log = execFileSync(process.execPath, [bc, "--fw-catalog", dirPath, "--out", out], { encoding: "utf8" });
  const c = JSON.parse(readFileSync(out, "utf8")), by = new Map(c.firmwares.map((f) => [f.id, f])), rel = `.test-fw-${process.pid}`;
  const sl = by.get("sloop"), ji = by.get("jiant"), cl = by.get("clipper"), zz = by.get("zzz"), s1 = by.get("s1vave");
  ok(c.firmwares.length === cat.firmwares.length + 2 && c.fwCatalog.tag === "fixture" && /9 \.rfm1 files, 2 new entries, 6 merged, 1 kept/.test(log),
     "fw catalog: nine files -> two new entries, six merged, S1Vave's own kept");
  {
    // the owner's own description (a card's "overrides" lists "what"), over the Hub's and through the live merge
    const pi = by.get("pigeon"), was = (id) => cat.firmwares.find((f) => f.id === id);
    const live = (id) => L.mergeLive(c, { firmwares: [{ id, name: id, version: "99", pkg: "fw/x.fwsc", sha256: "ab".repeat(32), what: "The Hub's live words." }] }).firmwares.find((f) => f.id === id);
    ok(pi.what === "Our own words." && pi.tag === "Our tag" && pi.ownText === true && live("pigeon").what === "Our own words."
       && live("pigeon").tag === "Our tag" && live("pigeon").version === "99"
       && ji.what === was("jiant").what && ji.tag === was("jiant").tag && !("ownText" in ji) && live("jiant").what === "The Hub's live words.",
       "fw catalog: an overridden description (and its tag) wins over the Hub's, live too (the version still the Hub's), its id spelled otherwise; a card without the override changes nothing");
    const ho = by.get("hortator");
    ok(ho.tag === "Just the tag" && ho.what === was("hortator").what && ho.what !== "Not an override." && !("ownText" in ho)
       && live("hortator").tag === "Just the tag" && live("hortator").what === "The Hub's live words.",
       "fw catalog: an overridden tag alone wins over the Hub's, live too; the description stays the Hub's");
    ok(was("sloop").site === "https://github.com/isod89/sloop-fm1" && sl.site === "https://sloop.example/" && live("sloop").site === "https://sloop.example/"
       && sl.source === was("sloop").source && ho.site === was("hortator").site && ho.site !== "https://other.example/" && ji.site === was("jiant").site
       && was("fm106").site === "https://github.com/PatttF/fm-106" && by.get("fm106").site === was("fm106").site && by.get("fm106").rfm1,
       "fw catalog: a card's site replaces the Hub's where that is only the GitHub repository, live too; a site of its own stays, and so does one whose .rfm1 is another repository's");
  }
  ok(zz.editor === "https://z.example/webapp/editor/" && zz.port === "Zzz FM-1" && cl.port === "Clipper" && cl.editor === "https://c.example/editor/"
     && by.get("skiff").editor === "https://illuminus5.github.io/skiff/" && by.get("skiff").liveEditor === "https://illuminus5.github.io/skiff/webapp/editor/"
     && sl.port === undefined && sl.editor === "https://isod89.github.io/sloop-fm1/webapp/editor/" && /RemoteFM1FW's catalog: 2 editors filled in, 4 ports/.test(log),
     "fw catalog: RemoteFM1FW's catalog.json: an editor where none, liveEditor where the Hub's differs, the port; junk left out");
  const rf = by.get("remotefm1");
  ok(c.firmwares.filter((f) => f.id === "remotefm1").length === 1 && rf.engines.join() === "rfm1,emu" && rf.defaultEngine === "rfm1" && rf.badge === "meta"
     && rf.emu.from === "site" && rf.rfm1.file === `${rel}/remotefm1-0.4.1.rfm1` && L.siteRfm1(rf)
     && L.mergeLive(c, { firmwares: [{ id: "remotefm1", name: "Impostor", version: "9.9", pkg: "fw/x.fwsc", sha256: "c".repeat(64) }] }).firmwares.find((f) => f.id === "remotefm1") === rf,
     "fw catalog: RemoteFM1's own .rfm1 joins its meta entry (rfm1 the default, its package emulated), one entry; the live merge keeps it");
  ok(sl.defaultEngine === "rfm1" && sl.engines.join() === "rfm1,emu" && sl.rfm1.file === `${rel}/sloop-9.9.rfm1` && sl.rfm1.version === "9.9" && L.siteRfm1(sl) && sl.emu.pkg,
     "fw catalog: a newer .rfm1 of a Hub firmware is its default; the Hub's package stays emulated");
  ok(ji.defaultEngine === by.get("jiant").defaultEngine && ji.defaultEngine !== "rfm1" && ji.engines.at(-1) === "rfm1" && ji.native,
     "fw catalog: an older .rfm1 is an alternative engine; the default stays");
  ok(cl.engines.join() === "rfm1" && cl.category === "Groovebox" && cl.author === "isod89" && cl.release === c.fwCatalog.url
     && zz.category === "Other" && /Zzz by /.test(zz.what), "fw catalog: a new firmware: data/fw-catalog.json's card text, else Other");
  ok(s1.rfm1.file === "fw/s1vave-1.0.rfm1", "fw catalog: the same version as the site's own .rfm1: the committed one, no duplicate");
  // data/fw-catalog.json: "editors" null is no editor at all (Hortator: its firmware has no editor service), over
  // RemoteFM1FW's and the same-repo one, its port kept; "ports" for the site's own FIZZ, with its editor
  {
    const { editorOf, portOf } = await import("./js/managers.js");
    const ho = by.get("hortator"), fz = by.get("fizz"), mi = { managers: [{ id: "sloop", firmwares: ["sloop"] }], ports: {} };
    ok(ho && ho.editor === null && !("liveEditor" in ho) && ho.port === "Hortator" && editorOf(ho, mi) === null && editorOf(ho, null) === null
       && fz.editor === "https://quixotic7.github.io/FIZZ/manager/" && fz.port === "FIZZ FM-1" && editorOf(fz, mi)?.kind === "real" && portOf(fz, mi) === "FIZZ FM-1",
       "fw catalog: editors null: Hortator gets no editor (no Editor button), its port stays; FIZZ's editor and port from data/fw-catalog.json");
    const gm = (has) => G.guardSite({ catalog: c, has, expected: [], managers: { managers: [{ id: "md", path: "md/#device-editor" }] } }).errors.filter((e) => /manager md/.test(e));
    ok(gm(() => true).length === 0 && gm((p) => p !== `${c.paths.managers || "managers/"}md/index.html`).length === 1,
       "guard: a manager opened at a fragment (managers.json open): its page is md/index.html");
  }
  // live merge: the Hub's catalog over it keeps the .rfm1 the default while it is the Hub's version or newer
  const hubOf = (v) => ({ firmwares: [{ id: "sloop", name: "SLOOP", version: v, pkg: "fw/sloop.fwsc", sha256: "ab".repeat(32), kind: "groove" }] });
  ok(L.mergeLive(c, hubOf("2.7.1")).firmwares.find((f) => f.id === "sloop").defaultEngine === "rfm1"
     && L.mergeLive(c, hubOf("10.0")).firmwares.find((f) => f.id === "sloop").defaultEngine === "emu",
     "fw catalog: the live merge keeps the .rfm1 the default up to the Hub's version; a newer Hub release runs emulated");
  const ch = { ...by.get("choralroot") };
  ok(L.mergeLive(c, { firmwares: [] }).firmwares.length > 0 && L.newestWins({ ...ch, engines: ["rfm1", "native", "emu"], version: "0.1", rfm1: { from: "site", version: "0.26.1" }, native: { version: "0.26.1" } }).defaultEngine === "rfm1"
     && L.newestWins({ ...ch, engines: ["rfm1", "native", "emu"], version: "9.0", rfm1: { from: "site", version: "0.26.1" }, native: { version: "0.26.1" } }).defaultEngine === "emu",
     "newestWins: a site .rfm1 at the Hub's version or newer is the default, else newest wins as before");
  {
    // the page's rule (live.js rfm1First, the owner 2026-11-21): the .rfm1 alone, at its version; no native cores
    const both = { ...ch, engines: ["rfm1", "native", "emu"], version: "0.42", defaultEngine: "emu", rfm1: { from: "site", version: "0.43" }, native: { version: "0.26.1" }, emu: { pkg: "x.fwsc" } };
    const r = L.rfm1First(both), older = L.rfm1First({ ...both, version: "9.0" });
    const emuNat = L.rfm1First({ id: "x", engines: ["emu", "native"], version: "1.0", defaultEngine: "native", native: { version: "0.9" }, emu: { pkg: "x.fwsc" } });
    const cc = L.rfm1Catalog({ firmwares: [both, { id: "n", engines: ["native"], defaultEngine: "native", native: { version: "1" } }, emuNat] });
    const own = { id: "mine", local: true, engines: ["rfm1"], defaultEngine: "rfm1", rfm1: { version: "1" } };
    ok(r.engines.join() === "rfm1" && r.defaultEngine === "rfm1" && r.version === "0.43" && r.hubVersion === "0.42" && r.native === null
       && older.defaultEngine === "rfm1" && older.version === "0.43" && older.hubVersion === "9.0"
       && emuNat.engines.join() === "emu" && emuNat.defaultEngine === "emu" && emuNat.native === null
       && cc.firmwares.map((f) => f.id).join() === "choralroot,x" && L.rfm1First(own) === own
       && L.chooseEngine(r, "native", { engine: { choralroot: "native" }, engineAt: { choralroot: "0.42" } }) === "rfm1"
       && L.chooseEngine(r, "emu", {}) === "rfm1",
       "rfm1First: an .rfm1 plays alone at its own version (a newer Hub release too), native cores are gone, a remembered or linked native/emu choice yields");
  }
  // the guard: every fetched file in the site at its SHA-256, and in the catalog
  const fwSums = new Map(Object.entries(files).map(([n, b]) => [`${rel}/${n}`, createHash("sha256").update(b).digest("hex")]));
  const g = (cc, have = () => true, sha = (p) => fwSums.get(p)) => G.guardSite({ catalog: cc, has: have, expected: [], managers: { managers: [] }, sha, fwSums }).errors.filter((e) => /RemoteFM1FW/.test(e));
  ok(g(c).length === 0 && g({ ...c, firmwares: c.firmwares.filter((f) => f.id !== "zzz") }).some((e) => /zzz-0\.1\.rfm1 \(RemoteFM1FW\) has no catalog entry/.test(e))
     && g(c, (p) => !/clipper/.test(p)).some((e) => /clipper-1\.3\.rfm1 .* not in the site/.test(e)) && g(c, () => true, () => "0".repeat(64)).length === Object.keys(files).length
     && G.fwSumsOf(dirPath + "/..", rel).size === Object.keys(files).length,
     "guard: RemoteFM1FW's files: each there, at its SHA256SUMS hash, and listed");
  // fetch_fw_catalog --from: checked against SHA256SUMS; a bad hash writes nothing
  const ff = fileURLToPath(new URL("./tools/fetch_fw_catalog.mjs", import.meta.url)), fout = join(tmpdir(), `fwfetch-${process.pid}`);
  const r1 = execFileSync(process.execPath, [ff, "--from", dirPath, "--out", fout], { encoding: "utf8" });
  writeFileSync(new URL("zzz-0.1.rfm1", dir), Buffer.from("bad"));
  let bad = "";
  try { execFileSync(process.execPath, [ff, "--from", dirPath, "--out", fout + "-bad"], { encoding: "utf8", stdio: "pipe" }); } catch (e) { bad = String(e.stderr); }
  ok(r1.includes(`${Object.keys(files).length} .rfm1 files`) && existsSync(join(fout, "release.json")) && JSON.parse(readFileSync(join(fout, "catalog.json"), "utf8")).firmwares.zzz.port === "Zzz FM-1" && /zzz-0\.1\.rfm1: SHA-256 .* SHA256SUMS says/.test(bad) && !existsSync(fout + "-bad"),
     "fetch_fw_catalog: --from copies and checks; a file not its SHA256SUMS line fails, writing nothing");
  // the browser: native (.rfm1 / native core) first, the emulated-only (.fwsc) below
  const sec = L.browseSections(c.firmwares);
  const both = c.firmwares.filter((f) => L.runsNative(f) && f.engines.includes("emu"));
  ok(sec.native.every(L.runsNative) && sec.emulated.every((f) => f.engines.includes("emu"))
     && c.firmwares.every((f) => sec.native.includes(f) || sec.emulated.includes(f))
     && both.every((f) => sec.native.includes(f) && sec.emulated.includes(f))
     && sec.native.some((f) => f.id === "sloop") && sec.emulated.some((f) => f.id === "beetle") && !sec.native.some((f) => f.id === "beetle")
     && L.browseSections(c.firmwares, { q: "sloop" }).native.some((f) => f.id === "sloop") && L.browseSections(c.firmwares, { q: "beetle" }).emulated.some((f) => f.id === "beetle") && !L.browseSections(c.firmwares, { q: "beetle" }).native.length
     && L.browseSections(c.firmwares, { engine: "native" }).emulated.length === sec.emulated.length,
     "browser: native and .rfm1 firmwares on top; every .fwsc package below (a native one's too); no engine filter; search spans both");
  // a card starts its section's engine: native (or the .rfm1) on top, emulated below, whatever the default
  const nb = c.firmwares.find((f) => f.native && f.engines.includes("native") && f.engines.includes("emu"));
  ok(!nb || (L.cardView(nb, "native").engine === "native" && L.cardView(nb, "emu").engine === "emu"),
     "browser: a native card starts native, the same firmware's emulated card starts emulated");
  rmSync(dir, { recursive: true, force: true }); rmSync(fout, { recursive: true, force: true }); unlinkSync(out);
}

// live audio input ("ain1", API.md section 6): the entries say it (the badge, About), the page's checks
{
  const { rfm1Entry, ainOf, usesAin } = await import("./js/live.js");
  const { entryOf } = await import("./js/library.js");
  const m = { rfm1: 1, abi: 6, id: "aintest", name: "Audio In Test", version: "1.0", license: "MIT", source_url: "https://example.com/x@0" };
  ok(ainOf({ ...m, wants: ["ain1"] }) === "wants" && ainOf({ ...m, virtual: true, needs: ["ain1"], wants: ["ain1"] }) === "needs" && ainOf(m) === null && ainOf({ ...m, wants: "ain1" }) === null,
    "ain: ainOf a manifest (wants, needs wins, none, not a list)");
  const site = rfm1Entry({ file: "fw/a.rfm1" }, { ...m, wants: ["zz", "ain1"] }, { sha256: "0", size: 1 });
  const mine = entryOf({ sha256: "1", fileName: "a.rfm1", size: 1, manifest: { ...m, virtual: true, needs: ["ain1"] } });
  ok(site.rfm1.ain === "wants" && usesAin(site) && mine.rfm1.ain === "needs" && usesAin(mine) && !usesAin(rfm1Entry({ file: "fw/b.rfm1" }, m, { sha256: "2", size: 1 })),
    "ain: this site's and the visitor's .rfm1 entries carry it");
  const src = readFileSync(new URL("./worklet/host.js", import.meta.url), "utf8");
  ok(/eng\.audioInput/.test(src) && /typeof eng\.audioIn === "function"/.test(src), "ain: the worklet feeds only an engine with audioIn (native, emu, mock: none)");
}

// ---- the screen protector (js/protector.js, RemoteFM1IOS ScreenProtector.swift): its tab, fold and peel; on the wide layouts
{
  const { FilmGeometry, tabRect, peels, filmOn } = await import("./js/protector.js");
  const { DeviceView, pickLayout } = await import("./js/panel.js");
  const d = { x: 100, y: 50, w: 200, h: 200 }, tab = tabRect(d);
  ok(tab.w === 26 && tab.x === 296 && tab.y === 54, "protector: the tab right of the screen, level with its top, overlapping the bezel (26 px for 200)");
  const geo = new FilmGeometry(d, 18);
  ok(geo.direction[0] === -1 && geo.direction[1] === 0 && geo.length > 2 * d.w, "protector: the peel runs straight across, leftward; its travel twice the film's reach");
  const rest = geo.folded(0);
  ok(rest.flap.length === 0 && rest.left.length === 2 && rest.tab[0] === tab.x + tab.w / 2, "protector: at rest nothing is folded (the fold starts at the film's back edge)");
  const half = geo.folded(geo.length / 2);
  ok(half.flap.length > 0 && half.tab[0] < rest.tab[0], "protector: dragged halfway, a flap folds back and the tab moves with the pointer");
  const areaOf = (q) => Math.abs(q.reduce((n, a, i) => { const c = q[(i + 1) % q.length]; return n + a[0] * c[1] - c[0] * a[1]; }, 0) / 2);
  ok(geo.folded(geo.length).left.reduce((n, q) => n + areaOf(q), 0) < 1, "protector: dragged all the way, nothing is left on the screen");
  ok(geo.fold(-geo.length / 4, 0) === 0.25 && geo.fold(40, 0) === 0 && geo.fold(-9999, 0) === 1, "protector: the fold follows the drag along the peel only, 0..1");
  ok(!peels(0.2) && peels(0.5) && !peels(0.33), "protector: let go under a third it springs back, past it it peels");
  ok(geo.onTab(rest.tab[0] + 20, rest.tab[1]) && !geo.onTab(d.x + 20, d.y + 100), "protector: the tab takes a 44 px hit area, the screen does not");
  ok(["phoneLandscape", "padLandscape"].every(filmOn) && !filmOn("phonePortrait") && !filmOn("padPortrait") && pickLayout(1280, 748) === "padLandscape",
     "protector: the wide layouts only (a 1280 x 800 window is one)");
  const fake = { getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }), width: 0, height: 0 };
  const dv = new DeviceView(fake, new Controls(), null);
  dv.layout(1280, 748, 1);
  ok(!("indicator" in dv.L) && dv.L.film && dv.hit(dv.anchor("film").x, dv.anchor("film").y).kind === "film", "protector: no indicator LED any more; the film's tab is hit on a wide layout");
  dv.layout(390, 770, 1);
  ok(dv.L.film === null && dv.anchor("film") === null, "protector: a phone upright has no film");
  dv.setFilm(false); dv.layout(1280, 748, 1);
  ok(dv.anchor("film") === null && (dv.hit(dv.L.film.tab.x + 5, dv.L.film.tab.y + 5) || {}).kind !== "film", "protector: peeled, the tab takes nothing");
}

// ---- the Ableton Move (js/move-link.js, js/move-core.js): Move Remote's framing, rfm_move in WebAssembly (web/move/
// build.sh; the same answers as rfm1cs-abletonmove's tests/test_move.c on a few spot checks), MoveLink against a fake transport
{
  const L = await import("./js/move-link.js"), MC = await import("./js/move-core.js");
  // framing: u16 len | u8 type | payload, any chunking
  const big = L.frame(L.MR.H_DISPLAY, new Uint8Array(1024).fill(7));
  ok(big.length === 1027 && big[0] === 0x01 && big[1] === 0x04 && big[2] === 0x84, "move: a DISPLAY is 1027 bytes, len 1025 little-endian, type 0x84");
  {
    const d = new L.Deframer(), two = new Uint8Array([...L.frame(4, new Uint8Array(32)), ...L.frame(5, new Uint8Array([1, 2]))]);
    const a = d.push(two.subarray(0, 1)), b = d.push(two.subarray(1, 20)), c = d.push(two.subarray(20));
    ok(a.length === 0 && b.length === 0 && c.length === 2 && c[0].type === 4 && c[0].payload.length === 32 && c[1].type === 5 && c[1].payload.join() === "1,2",
       "move: the deframer takes messages split anywhere and two in one chunk");
    ok(new L.Deframer().push(new Uint8Array([0, 0, 1])) === null, "move: a zero length is a protocol error");
  }
  const hello = L.helloMsg("RemoteFM1 web");
  ok(hello.length === 37 && hello[0] === 35 && hello[2] === 0x81 && hello[3] === 1 && hello[4] === 0 && new TextDecoder().decode(hello.subarray(5, 18)) === "RemoteFM1 web",
     "move: HELLO is proto 1 and a 32-byte name");
  const devHello = (name = "Move sim", proto = 1, via = 2) => {
    const p = new Uint8Array(46); p.set([77, 79, 86, 82], 0);
    const dv = new DataView(p.buffer); dv.setUint16(4, proto, true); dv.setUint16(6, 0x8004, true); dv.setUint32(8, 44100, true); dv.setUint16(12, 128, true);
    p[14] = 128; p[15] = 64; p[16] = via; p.set(new TextEncoder().encode(name), 22);
    return L.frame(L.MR.D_HELLO, p);
  };
  {
    const hl = L.parseHello(devHello().subarray(3));
    ok(hl && hl.proto === 1 && hl.caps === 0x8004 && hl.rate === 44100 && hl.w === 128 && hl.h === 64 && hl.via === 2 && hl.name === "Move sim" && L.parseHello(new Uint8Array(46)) === null,
       "move: the Move's HELLO parses (MOVR, proto, caps, rate, screen, via, name)");
    const lm = L.ledMsgs([{ rgb: 1, cc: 0, number: 68, r: 1, g: 2, b: 3 }, { rgb: 0, cc: 1, number: 49, r: 200 }]);
    ok(lm.length === 2 && lm[0][2] === 0x83 && Array.from(lm[0].subarray(3)).join() === "0,68,1,2,3" && lm[1][2] === 0x82 && Array.from(lm[1].subarray(3)).join() === "176,49,72",
       "move: LED writes: RGB ones in one LED_RGB, palette ones in one LED (0xB0 for a CC)");
    ok(L.normalizeUrl("") === L.DEFAULT_URL && L.normalizeUrl("move.local") === L.DEFAULT_URL && L.normalizeUrl("172.16.254.1") === "ws://172.16.254.1:7720/ws"
       && L.normalizeUrl("127.0.0.1:9000") === "ws://127.0.0.1:9000/ws" && L.normalizeUrl("http://move.local/") === L.DEFAULT_URL,
       "move: addresses: a host, host:port or http URL becomes ws://host:7720/ws");
    ok(L.mixedContentBlocked("ws://move.local:7720/ws", "https:") && L.mixedContentBlocked("ws://172.16.254.1:7720/ws", "https:")
       && !L.mixedContentBlocked("ws://127.0.0.1:7720/ws", "https:") && !L.mixedContentBlocked("ws://localhost:7720/ws", "https:")
       && !L.mixedContentBlocked("ws://move.local:7720/ws", "http:") && !L.mixedContentBlocked("wss://move.local/ws", "https:"),
       "move: ws:// from https may be blocked (tried, then the bridge), except to this computer");
  }

  const wasm = fileURLToPath(new URL("../build/move/rfm_move.mjs", import.meta.url));
  if (!existsSync(wasm)) console.log("move: web/build/move/rfm_move.mjs not built (web/move/build.sh): the core and MoveLink checks skipped");
  else {
    const load = (s) => MC.MoveCore.load(s, new URL("../build/move/rfm_move.mjs", import.meta.url).href);
    const P = MC.packet, pad = (p, v) => P(v ? 0x90 : 0x80, 68 + p, v), cc = (n, v) => P(0xB0, n, v);
    const core = await load();
    // host/tests/test_move.c's answers
    ok(core.padKey(16) === 0 && core.padKey(7) === 26 && core.padKey(8) === 13 && core.padKey(15) === 25 && core.padKey(24) === -1 && core.padKey(25) === 1,
       "move core: pads -> keys as test_move.c (row 2 col 1 F3 = 0, bottom-right G5 = 26, row 3 F# 13 / 25, row 1 col 1 off)");
    ok(core.stepKey(0) === 0 && core.stepKey(15) === 26 && core.buttonOf(85) === 12 && core.buttonOf(55) === 11 && core.buttonOf(51) < 0 && core.buttonOf(43) < 0,
       "move core: steps 1/16 = keys 0/26; Play = PLAY (12), Up = SEQ (11, core 0.4.4); Back (the flip) and Track 1 none");
    ok([0, 1, 2, 3, 4, 5, 6, 7].map((k) => core.knobEnc(k)).join() === "6,1,-1,-1,2,3,4,5", "move core: knobs 1..8 = PRESETS ALGO - - K1..K4 (matrix)");
    ok([0, 1, 2, 3, 7, 8, 16, 24, 31].map((p) => core.padNote(p)).join() === "48,50,52,53,60,53,59,64,76", "move core: the in-scale layout's notes (C major from C3), as test_move.c");
    const dec = core.decode(pad(0, 100));
    ok(dec.type === 1 && dec.index === 0 && dec.value === 100, "move core: mr_decode: note 68 on = pad 0 at 100");
    let a = core.input(pad(16, 90));
    ok(a.length === 1 && a[0].kind === "key" && a[0].k === 0 && a[0].down && a[0].vel === 90, "move core: pad 16 down = key 0 at 90");
    a = core.input(P(0xA0, 84, 64));
    ok(a.length === 1 && a[0].kind === "press" && a[0].k === 0 && a[0].value === 64 && MC.lean(127) === 100 && MC.lean(64) === 50, "move core: its aftertouch = pressure (lean 0..100)");
    core.input(pad(16, 0));
    core.setMaster(500);
    a = core.input(cc(79, 2));
    ok(a.length === 1 && a[0].kind === "master" && a[0].value === 532, "move core: the volume knob +2 detents = MASTER 500 -> 532");
    a = core.input(cc(75, 6)).concat(core.input(cc(75, 124)));
    ok(a.length === 2 && a[0].kind === "turn" && a[0].enc === 2 && a[0].steps === 3 && a[1].steps === -2, "move core: knob 5 = K1 (matrix 2), +3 and -2 (6 and -4 ticks: a detent every 2)");
    a = core.input(cc(42, 127)).concat(core.input(cc(42, 0)));
    ok(core.state().mode === 1 && a.some((x) => x.kind === "settings"), "move core: a Track 2 tap = MIDI mode (a settings action)");
    core.input(cc(42, 127)); core.input(pad(25, 100)); core.input(pad(25, 0)); core.input(cc(42, 0));
    ok(core.state().layout === 1 && core.padNote(0) === 48 && core.padNote(8) === 53, "move core: Track 2 held + top pad 2 = the chromatic layout (+5 a row)");
    a = core.input(pad(0, 100));
    ok(a.length === 1 && a[0].kind === "midi" && Array.from(a[0].bytes).join() === "144,48,100", "move core: MIDI mode: pad 0 sends C3 note on, channel 1");
    ok(core.releaseAll().some((x) => x.kind === "midi" && x.bytes[0] === 0x80 && x.bytes[1] === 48), "move core: releaseAll lets the note go");
    const saved = core.save(), back = await load(saved);
    ok(saved.length === 87 && saved.length === MC.SETTINGS_BYTES && saved[3] === 5 && String.fromCharCode(...saved.subarray(0, 3)) === "RMV" && back.state().mode === 1 && back.state().layout === 1,
       "move core: save() is 87 bytes (RMV v5, core 0.5.9); a core loaded from it has the same mode and layout");
    {   // an RMV v2 image (78 bytes: no velocity setting) still loads
      const v2 = saved.slice(0, 78); v2[3] = 2; v2[4] = 78;
      const old = await load(v2);
      ok(old.state().mode === 1 && old.state().layout === 1, "move core: an RMV v2 (78-byte) image still loads");
      old.free();
    }
    {   // an RMV v1 image (77 bytes: no MIDI screen) a visitor's browser kept still loads
      const v1 = saved.slice(0, 77); v1[3] = 1; v1[4] = 77;
      const old = await load(v1);
      ok(old.state().mode === 1 && old.state().layout === 1, "move core: an RMV v1 (77-byte) image still loads");
      old.free();
    }
    ok(core.screen(null).length === 1024 && core.screen(new Uint16Array(240 * 240).fill(0xFFFF)).some((b) => b), "move core: the screen packs to 1024 bytes and shows something");
    core.free(); back.free();

    // ---- the sequencer (js/move-seq.js, the core's kinds 8..10 and frames) and the projects (js/move-projects.js)
    const S = await import("./js/move-seq.js"), MP = await import("./js/move-projects.js");
    const { TimedMidi } = await import("./worklet/host.js");
    {
      const c = await load(), inp = (...pk) => pk.flatMap((p) => c.input(p)), kinds = (a) => a.map((x) => x.kind + (x.slot !== undefined ? ":" + x.slot : "")).join(" ");
      inp(cc(40, 127), cc(40, 0));
      for (let s = 0; s < 16; s++) inp(P(0x90, 16 + s, 127), P(0x80, 16 + s, 0));
      ok(c.state().mode === 3 && c.bpm10() === 1200 && !c.following() && c.projectSlot() === 0, "move seq: Track 4 = Sequencer, 120.0 BPM on its own clock, project 1");
      // the scheduler on a fake audio clock: pumps at uneven times, 10 000 blocks at 48 kHz; every note at exactly n x 6000
      const ons = [], saves = [];
      let late = 0, nowF = 0;
      const clk = new S.SeqClock({ advance: (n, r) => c.seqAdvance(n, r), midiIn: (b) => c.seqMidiIn(b), emit: (acts, at) => {
        for (const a of acts) {
          if (a.kind === "midi" && (a.bytes[0] & 0xf0) === 0x90) { ons.push(at + a.frame); if (at + a.frame < nowF) late++; }
          if (a.kind === "projectSave") saves.push(a);
          if (a.frame >= 128 || a.frame < 0) late += 1000;
        } } });
      c.seqPlay(1);
      let rnd = 7;
      for (let i = 1; i <= 10000; i++) { nowF = i * 128; rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; if (rnd % 4 === 0) clk.pump({ frame: nowF, rate: 48000 }); }
      ok(ons.length === 214 && ons.slice(1).every((x, i) => x - ons[i] === 6000) && late === 0 && clk.pos - nowF <= Math.round(S.LEAD_S * 48000) && clk.pos > nowF,
         `move seq: 10 000 blocks on a fake audio clock: ${ons.length} 16ths each exactly 6000 frames apart (no drift), none late, the core ${clk.pos - nowF} frames ahead`);
      ok(saves.length === 1 && saves[0].bytes.length > 608 && c.projectCheck(saves[0].bytes) === 0 && saves[0].slot === 0,
         `move seq: the autosave: a PROJECT_SAVE (kind 8) of slot 1 with a valid blob (${saves[0] && saves[0].bytes.length} bytes)`);
      // actions land at block start + frame: a fake core with a note at frame 37 of every call
      const got = [];
      const fake = new S.SeqClock({ advance: () => [{ kind: "midi", bytes: Uint8Array.of(0x90, 60, 1), frame: 37 }], midiIn: () => [], emit: (a, at) => got.push(at + a[0].frame) });
      fake.pump({ frame: 1000, rate: 44100 }); fake.pump({ frame: 1700, rate: 44100 });
      ok(got.length > 4 && got.every((x, i) => x === 1000 + 37 + 128 * i), `move seq: the scheduler: each block's actions at its start + frame (${got.slice(0, 3).join(", ")} ...)`);
      // a gap (a frozen tab): not caught up, the core goes on from the audio clock
      const before = fake.stats.blocks;
      fake.pump({ frame: 1700 + 44100, rate: 44100 });
      ok(fake.stats.gaps === 1 && fake.stats.blocks - before === Math.floor(Math.round(S.LEAD_S * 44100) / 128), "move seq: a second's gap is skipped, not caught up in a burst");
      // the firmware's MIDI clock: F8 at 24 PPQN from frame 0 (100 BPM: 1200 frames a clock at 48 kHz), FA first;
      // the clock bytes inside SysEx and around other messages; the sequencer follows its tempo and its start
      const f = await load(), finp = (...pk) => pk.flatMap((p) => f.input(p));
      f.setClock(MC.CLOCK.EXT);                         // (core 0.5.5: INT is the default; EXT follows every F8)
      finp(cc(40, 127), cc(40, 0));
      for (let s = 0; s < 16; s += 4) finp(P(0x90, 16 + s, 127), P(0x80, 16 + s, 0));
      f.seqPlay(0);                                     // (the first step started the transport, as on the Move)
      const fon = [];
      const fc = new S.SeqClock({ advance: (n, r) => f.seqAdvance(n, r), midiIn: (b) => f.seqMidiIn(b), emit: (acts, at) => { for (const a of acts) if (a.kind === "midi" && (a.bytes[0] & 0xf0) === 0x90) fon.push(at + a.frame); } });
      let next = 0, clocks = 0;
      fc.pump({ frame: 0, rate: 48000 });
      for (let q = 0; q < 2500; q++) {
        const qf = q * 128;
        const out = [];
        while (next < qf + 128) { if (clocks === 0) out.push(0xF0, 0x7D, 0xF8, 0x01, 0xF7, 0xFA, 0xB0, 1); out.push(0xF8); clocks++; next = Math.round(clocks * 1200); if (clocks === 1) out.push(64); }
        if (out.length) fc.clock(Uint8Array.from(out), qf);
        if (q % 3 === 0) fc.pump({ frame: qf, rate: 48000 });
      }
      const lead = Math.round(S.LEAD_S * 48000), d = fon.slice(1).map((x, i) => x - fon[i]);
      ok(f.following() && f.bpm10() === 1000 && fon.length >= 8 && d.every((x) => Math.abs(x - 4 * 6 * 1200) <= 128),
         `move seq: following a fed F8 stream (with FA, inside SysEx and around a CC): 100.0 BPM (${f.bpm10() / 10}), beats ${d[0]} frames apart (28 800 at 100 BPM)`);
      ok(fon[0] >= lead && fon[0] - lead <= 2 * 1200 + 128, `move seq: ...the first note on the clock's start, the lead (${lead} frames) after it (at ${fon[0]})`);
      fc.clock(Uint8Array.of(0xFC), 2500 * 128);
      fc.pump({ frame: 2502 * 128, rate: 48000 });
      ok(!f.playing(), "move seq: the firmware's STOP stops it");
      ok(new S.RealtimeParser() && (() => { const m = []; const r = new S.RealtimeParser(); r.push(Uint8Array.of(0xF2, 5), (x) => m.push(Array.from(x).join())); r.push(Uint8Array.of(1, 0xFE, 0xFB), (x) => m.push(Array.from(x).join())); return m.join("|") === "242,5,1|251"; })(),
         "move seq: song position split across chunks, active sensing ignored, CONTINUE");
      // kinds 8..10: Shift + step 1 opens the grid; an empty pad: the current saved, the new one made (two PROJECT_SAVEs)
      c.seqPlay(0);
      inp(cc(49, 127), P(0x90, 16, 127), P(0x80, 16, 0), cc(49, 0));
      let a = inp(P(0x90, 93, 100), P(0x80, 93, 0));
      ok(kinds(a) === "projectSave:0 projectSave:1" && c.projectSlot() === 1 && a.every((x) => x.frame === 0 && c.projectCheck(x.bytes) === 0),
         `move seq: the grid, project 2's pad: ${kinds(a)} (both valid blobs, frame 0)`);
      const p1 = saves[0].bytes;
      inp(cc(49, 127), P(0x90, 16, 127), P(0x80, 16, 0), cc(49, 0));
      a = inp(P(0x90, 92, 100), P(0x80, 92, 0));
      ok(kinds(a) === "projectSave:1 projectLoad:0" && c.projectSlot() === 1, `move seq: project 1's pad: ${kinds(a)} (PROJECT_LOAD, kind 9)`);
      ok(c.projectLoad(0, p1.slice(0, 100)) === null && c.projectLoad(0, p1) !== null && c.projectSlot() === 0, "move seq: a bad answer refused, the good one loads project 1");
      inp(cc(49, 127), P(0x90, 16, 127), P(0x80, 16, 0), cc(49, 0));
      a = inp(cc(119, 127), P(0x90, 93, 100), P(0x80, 93, 0), cc(119, 0));
      ok(kinds(a) === "projectCut:1", `move seq: projects mode, Delete + project 2's pad: ${kinds(a)} (a cut, kind 13)`);
      a = inp(cc(60, 127), P(0x90, 95, 100), P(0x80, 95, 0), cc(60, 0));
      ok(kinds(a) === "projectPaste:3", `move seq: ...Copy + an empty pad: ${kinds(a)} (the cut pasted, kind 15)`);
      c.free(); f.free();
      // Sample's audio loop (kind 12): from a bar line to a bar line of the sequencer's audio clock: frames = bars x 4 x
      // 60 / bpm x rate (to the frame: the tick grid rounds); the metronome's clicks (kind 11) on the beats
      for (const [rate, bpm10, bars] of [[48000, 1200, 2], [44100, 1000, 1], [44100, 1330, 3], [48000, 873, 4]]) {
        const g = await load(), ginp = (...pk) => pk.flatMap((p) => g.input(p));
        ginp(cc(40, 127), cc(40, 0));
        g.setBpm(bpm10);
        ginp(cc(49, 127), P(0x90, 21, 127), P(0x80, 21, 0), cc(49, 0));   // (Shift + step 6: the metronome)
        const recs = [], clicks = [];
        const gc = new S.SeqClock({ advance: (n, r) => g.seqAdvance(n, r), midiIn: (b) => g.seqMidiIn(b), emit: (acts, at) => {
          for (const x of acts) { if (x.kind === "audioRec") recs.push({ ...x, at: at + x.frame }); if (x.kind === "click") clicks.push(at + x.frame); } } });
        let fr = 0;
        const run = (n) => { for (let i = 0; i < n; i++) { fr += 128; gc.pump({ frame: fr, rate }); } };
        run(10);
        gc.emit(ginp(cc(118, 127), cc(118, 0)), null);               // armed
        run(37);
        gc.emit(ginp(cc(85, 127), cc(85, 0)), null);                // stopped: Play starts the transport (only Play, the owner's)
        const barF = (4 * 60 * rate * 10) / bpm10;
        run(Math.ceil((barF * bars - barF / 3) / 128));                // into the take's last bar ..
        gc.emit(ginp(cc(118, 127), cc(118, 0)), null);               // .. its end: the next bar line
        run(Math.ceil(barF / 128) + 20);
        const on = recs.find((x) => x.on), off = recs.find((x) => !x.on);
        const want = (bars * 4 * 60 * rate * 10) / bpm10;
        ok(on && off && off.bars === bars && Math.abs(off.at - on.at - want) <= 1,
           `move seq: Sample's loop at ${bpm10 / 10} BPM, ${rate} Hz: ${off ? off.at - on.at : "?"} frames = ${bars} bars (${want.toFixed(1)})`);
        ok(clicks.length >= 4 * bars && Math.abs(clicks[4] - clicks[0] - barF) <= 1, `move seq: ...the metronome: a click a beat (${clicks.length})`);
        g.free();
      }

      // the Sampling waveform: the worklet's window peaks of a loop take, into the core while it records
      {
        const { winPeaks } = await import("./worklet/host.js");
        const r = { win: 4, wp: 0, wf: 0, wins: new Uint8Array(4), wn: 0 };
        const L = Float32Array.of(0.1, -0.5, 0.2, 0, 0, 0.25, 0, 0, 1.5, 0), R = Float32Array.of(0, 0, 0, 0.3, 0, 0, -0.75, 0, 0, 0);
        winPeaks(r, L, R, 0, 6), winPeaks(r, L, R, 6, 10);
        ok(r.wn === 2 && r.wins[0] === 128 && r.wins[1] === 191 && r.wf === 2 && r.wp === 1.5,
           `worklet: a loop take's ~16 ms window peaks, the louder channel, 0..255 (${Array.from(r.wins.subarray(0, r.wn))})`);
        const g = await load(), ginp = (...pk) => pk.flatMap((p) => g.input(p));
        ginp(cc(40, 127), cc(40, 0));
        ginp(cc(118, 127), cc(118, 0));                // Sample: armed
        const armed = g.sampleLevels([200, 200]);
        ginp(cc(85, 127), cc(85, 0));                  // Play: it records from the first bar line
        for (let i = 0; i < 20; i++) g.seqAdvance(128, 48000);
        const took = g.sampleLevels([0, 128, 255]);
        ok(armed === 0 && took === 3, `move core: Sample's levels taken only while the loop records (armed ${armed}, recording ${took})`);
        g.free();
      }

      // the worklet's timed MIDI queue
      const tm = new TimedMidi(), dl = [];
      tm.add(Uint8Array.of(0x90, 60, 100), 1000, 0); tm.add(Uint8Array.of(0x80, 60, 0), 1200, 0); tm.add(Uint8Array.of(0x90, 62, 100), 1100, 0);
      tm.due(896, 128, (b, at) => dl.push(at)); dl.push("|"); tm.due(1024, 128, (b, at) => dl.push(at));
      ok(dl.join() === "|,1000", "worklet: timed MIDI goes in the quantum nearest to its frame (1000: at 1024, not 896), in order");
      tm.add(Uint8Array.of(0x90, 64, 100), 5000, 1024); tm.cancel(Uint8Array.of(0x80, 64, 0));
      ok(tm.q.length === 2 && tm.q.map((e) => e.at).join() === "1100,1200", "worklet: an untimed note off drops the queued note on of that note, the rest stay");
      tm.add(Uint8Array.of(0x90, 65, 100), 6000, 1024);
      const cut = []; tm.cut((b) => cut.push(b[0]));
      ok(cut.join() === "128" && tm.q.length === 0, "worklet: a cut: the queued note offs at once, the note ons dropped");
    }

    // ---- the project store on a fake IndexedDB, the file format
    {
      const fakeIDB = () => {
        const stores = new Map();
        const later = (f) => setTimeout(f, 0);
        return { stores, open() {
          const r = {};
          later(() => {
            const db = { createObjectStore(name, o) { stores.set(name, { key: o.keyPath, m: new Map() }); },
              transaction(name) {
                const st = stores.get(name), t = {}, reqs = [];
                const rq = (fn) => { const q = {}; reqs.push(() => { q.result = fn(); if (q.onsuccess) q.onsuccess(); }); return q; };
                t.objectStore = () => ({ put: (v) => rq(() => { st.m.set(v[st.key], structuredClone(v)); return v[st.key]; }),
                  get: (k) => rq(() => st.m.get(k)), delete: (k) => rq(() => { st.m.delete(k); }), getAll: () => rq(() => [...st.m.values()]) });
                later(() => { reqs.forEach((f) => f()); if (t.oncomplete) t.oncomplete(); });
                return t;
              } };
            r.result = db;
            if (!stores.size && r.onupgradeneeded) r.onupgradeneeded();
            r.onsuccess();
          });
          return r;
        } };
      };
      const idb = fakeIDB(), st = new MP.MoveProjects(idb), core = await load();
      const blob = core.projectSave();
      await st.put(3, blob, "2026-11-17T10:00:00.000Z");
      await st.put(0, blob);
      const order = [st.put(5, blob), st.remove(5), st.put(7, blob)];
      await Promise.all(order);
      const ls = await st.list();
      ok(ls.map((r) => r.slot).join() === "0,3,7" && (await st.dir()) === (1 | 8 | 128) && (await st.get(3)).saved === "2026-11-17T10:00:00.000Z" && (await st.get(5)) === null,
         "move projects: the store on a fake IndexedDB: put, get, remove in order, list by slot, the slot bits");
      ok((await new MP.MoveProjects(null).list()).length === 0 && (await new MP.MoveProjects(null).get(1)) === null, "move projects: no IndexedDB: an empty list, nothing thrown");
      // (the file: rfm1cs-abletonmove store.h, in the core's module)
      const one = MP.packFile(core, [ls[1]]), set = MP.packFile(core, ls, 2);
      const u1 = MP.unpackFile(core, one), us = MP.unpackFile(core, set);
      ok(String.fromCharCode(...one.subarray(0, 4)) === "RMVP" && one[4] === 1 && one[5] === 1 && one.length === 8 + 10 + blob.length && u1.entries[0].slot === 3
         && u1.entries[0].saved === "2026-11-17T10:00:00.000Z" && u1.entries[0].bytes.every((b, i) => b === blob[i]),
         `move projects: a .rfmmove round trip (RMVP v1, one project, ${one.length} bytes, slot and date kept)`);
      ok(us.kind === 2 && us.entries.map((e) => e.slot).join() === "0,3,7", "move projects: a .rfmmoveset round trip (three projects)");
      {   // projects mode's colour: byte 18 set in the stored blob, its check made again (the core still reads it)
        const c = MP.withColor(blob, 7);
        ok(c[18] === 7 && core.projectCheck(c) === 0 && core.projectCheck(blob) === 0 && c.length === blob.length,
           "move projects: withColor sets a stored project's colour (byte 18) and its FNV-1a check");
        const bad = Uint8Array.from(c); bad[18] = 17;
        ok(core.projectCheck(MP.withColor(bad, 17)) !== 0, "move projects: ...a colour past 16 is refused");
      }
      const refuse = (b) => { try { MP.unpackFile(core, b); return ""; } catch (e) { return e.message; } };
      const bad = { truncated: one.slice(0, one.length - 1), "a byte after": Uint8Array.from([...one, 0]), magic: Uint8Array.from([0x58, ...one.subarray(1)]),
        "huge": new Uint8Array(MP.MAX_FILE + 1), "damaged blob": (() => { const x = one.slice(); x[40] ^= 0x55; return x; })(),
        "slot twice": MP.packFile(core, [ls[0], ls[0]], 2), "header only": one.slice(0, 8), empty: new Uint8Array(0), "kind 1 with two": MP.packFile(core, ls.slice(0, 2), 1),
        "random": Uint8Array.from({ length: 3000 }, (_, i) => (i * 7919) & 255) };
      const why = Object.entries(bad).map(([k, b]) => [k, refuse(b)]);
      ok(why.every(([, m]) => /^Not a Move project file: /.test(m)), `move projects: refused with a reason: ${why.map(([k, m]) => `${k} (${m.replace("Not a Move project file: ", "").slice(0, 28)})`).join("; ")}`);
      let crashed = 0;
      for (let i = 0; i <= one.length; i++) { try { MP.unpackFile(core, one.slice(0, i)); if (i !== one.length) crashed++; } catch (e) { if (!/^Not a Move/.test(e.message)) crashed++; } }
      ok(crashed === 0, `move projects: every truncation of a file refused cleanly (${one.length + 1} lengths)`);
      core.free();
      globalThis.__fakeIDB = fakeIDB;
    }

    // ---- the words: the session's C (rfm1cs_status_text & co) says what this page said itself up to 0.2.0
    {
      const c = await load(), WHY = MC.WHY, BYE = L.BYE;
      const cap = (x) => String(x).charAt(0).toUpperCase() + String(x).slice(1);
      // (move-link.js 1b8a351's own formulas, kept here as the reference)
      const oldWhy = (why, host, closeWhy) => why === WHY.CLOSED ? closeWhy || "the link closed" : why === WHY.NO_ANSWER ? `no answer from ${host}`
        : why === WHY.SILENT ? "the Move went quiet" : why === WHY.GARBLED ? "a message the page doesn't understand" : why === WHY.NOT_MOVE ? "not a Move Remote answer"
        : why === WHY.SHUTDOWN ? "the Move is powering off"
        : why === WHY.PROTO ? "the Move speaks another Move Remote protocol" : "the link closed";   // 0.3.1: PROTO has its own words
      const oldBye = (reason, name) => reason === BYE.EXIT ? `${name} left Move Remote (its exit gesture).` : reason === BYE.REPLACED ? `Another host took ${name} over.`
        : reason === BYE.PROTOCOL ? `${name} closed the link: a protocol error.` : `${name} closed the link.`;
      const hosts = ["move.local", "172.16.254.1:7720", "[fe80::1]:7720"], closes = ["", "no answer", "the bridge window was closed"];
      let n = 0, bad = [];
      const same = (got, want, what) => { n++; if (got !== want) bad.push(`${what}: "${got}" != "${want}"`); };
      for (const host of hosts) for (const closed of closes) for (let why = 0; why <= 8; why++) {
        const w = { host, closed };
        same(c.whyText(why, w), oldWhy(why, host, closed), `why ${why}`);
        same(c.lostText(why, true, w), `The Move: link lost (${oldWhy(why, host, closed)}).`, `lost ${why}`);   // (no HELLO yet: no name)
      }
      for (let r = 0; r <= 6; r++) for (const live of [false, true]) {
        const b = c.byeText(r, live);
        same(b.text, oldBye(r, "The Move"), `bye ${r}`); same(b.tone, r === BYE.PROTOCOL ? "bad" : "off", `bye tone ${r}`);
      }
      // the status line through the states, against the page's 0.2.0 sentences
      const now = 1000, words = { host: "move.local", link: "WebSocket" }, line = () => c.sessText(words);
      c.sessGiveUp(-1);
      const o1 = c.sessStart(now).evs.find((e) => e.type === "open");
      same(line().text, "Connecting to move.local...", "connecting"); same(line().tone, "busy", "connecting tone");
      c.sessWait(now, 100, 1); c.sessTick(now + 100);
      same(`${line().text} Allow local network devices if the browser asks, or open the bridge window.`, `No answer from move.local yet. Allow local network devices if the browser asks, or open the bridge window.`, "waiting");
      c.sessOpened(now + 100, o1.attempt);
      for (const [via, mode] of [[0, 0], [1, 1], [2, 3], [7, 2]]) {
        c.setMode(mode);
        c.sessRx(now + 100, c.sessAttempt(), devHello("Move sim", 1, via));
        const st = c.sessStatus();
        same(line().text, `${"Move sim" || "Move"} connected${st.via in L.MR.VIA ? " over " + L.MR.VIA[st.via] : ""} (WebSocket): ${MC.MODE_NAMES[c.state().mode]} mode. Track 1..4 pick the mode.`, `connected via ${via} mode ${mode}`);
        same(line().tone, "on", "connected tone");
        c.sessStop(now); c.sessStart(now); c.sessOpened(now + 100, c.sessAttempt());
      }
      c.sessRx(now + 100, c.sessAttempt(), devHello());
      const lostEv = c.sessTick(now + 5000).evs.find((e) => e.type === "lost");
      same(c.lostText(lostEv.why, lostEv.wasLive, words), `Move sim: link lost (the Move went quiet).`, "lost toast, live");
      same(line().text, `${cap(oldWhy(WHY.SILENT, "move.local", ""))}: trying again in ${Math.round(c.sessStatus().retryMs / 1000)} s...`, "retrying");
      let t = now + 5000;
      for (const closed of closes) {
        t += c.sessStatus().retryMs;
        c.sessTick(t);
        same(c.sessStatus().state, MC.STATE.CONNECTING, "the retry's try");
        c.sessClosed(t, c.sessAttempt(), 0);
        same(c.sessText({ ...words, closed }).text, `${cap(oldWhy(WHY.CLOSED, "move.local", closed))}: trying again in ${Math.round(c.sessStatus().retryMs / 1000)} s...`, `retrying "${closed}"`);
      }
      c.sessStop(now); c.sessGiveUp(0); c.sessStart(now); c.sessTick(now + 4000);
      same(line().text, `${cap(oldWhy(WHY.NO_ANSWER, "move.local", ""))}. Is Move Remote running on the Move, and is move.local its address? Over USB-C it is ${L.MR.USB_ADDR}.`, "failed");
      same(line().tone, "bad", "failed tone");
      c.sessStop(now); c.sessGiveUp(-1); c.sessStart(now); c.sessOpened(now, c.sessAttempt()); c.sessRx(now, c.sessAttempt(), devHello("Future", 2));
      same(line().text, `The Move speaks Move Remote protocol 2; this page speaks ${L.MR.PROTO}. Update one of them.`, "protocol");
      c.sessStop(now); c.sessStart(now); c.sessOpened(now, c.sessAttempt()); c.sessRx(now, c.sessAttempt(), devHello());
      const byeEv = c.sessRx(now, c.sessAttempt(), L.frame(L.MR.D_BYE, Uint8Array.of(BYE.REPLACED))).evs.find((e) => e.type === "bye");
      c.sessStop(now);
      same(line().text, oldBye(BYE.REPLACED, byeEv.wasLive ? "Move sim" : "The Move"), "bye, live: the status line"); same(line().tone, "off", "bye tone");
      c.sessStart(now); c.sessStop(now);
      same(line().text, "Not connected.", "off");
      ok(bad.length === 0, `move: the session's words (C) = the page's own 0.2.0 sentences, ${n} cases${bad.length ? ": " + bad.slice(0, 3).join("; ") : ""}`);
      c.free();
    }

    // ---- MoveLink against a fake transport and a fake clock
    class Clock {
      constructor() { this.t = 1000; this.q = []; this.n = 0; }
      setTimeout(f, ms) { const id = ++this.n; this.q.push({ id, at: this.t + ms, f }); return id; }
      setInterval(f, ms) { const id = ++this.n; this.q.push({ id, at: this.t + ms, f, every: ms }); return id; }
      clearTimeout(id) { this.q = this.q.filter((x) => x.id !== id); }
      clearInterval(id) { this.clearTimeout(id); }
      advance(ms) {
        const end = this.t + ms;
        for (;;) {
          this.q.sort((x, y) => x.at - y.at);
          const e = this.q[0];
          if (!e || e.at > end) break;
          this.t = e.at;
          if (e.every) e.at += e.every; else this.q.shift();
          e.f();
        }
        this.t = end;
      }
    }
    const tick = () => new Promise((r) => setImmediate(r));
    const world = (prefs = {}, location = { protocol: "http:" }, extra = {}) => {
      const clock = new Clock(), subs = {}, midi = [], masters = [], toasts = [], transports = [], encs = [0, 0, 0, 0, 0, 0, 0], timed = [], cuts = [];
      let levels = new Uint8Array(44), px = new Uint16Array(240 * 240);
      const controls = new Controls((p) => p.enc.forEach((v, i) => { encs[i] += v; }));
      const site = {
        on: (ev, cb) => { (subs[ev] = subs[ev] || []).push(cb); return () => {}; },
        emit: (ev, ...x) => (subs[ev] || []).forEach((cb) => cb(...x)),
        leds: () => ({ levels: levels.slice(), playGreen: 0 }),
        screen: () => ({ seq: 1, pixels: px }),
        current: () => ({ info: null }),
        midiIn: (b, at) => { if (typeof at === "number") timed.push({ at, b: Array.from(b) }); else midi.push(Array.from(b)); },
        midiCut: () => cuts.push(clock.t),
        audioNow: extra.audioNow || (() => null),
      };
      let saves = 0;
      const link = new L.MoveLink({ controls, site, prefs, save: () => { saves++; }, toast: (t) => toasts.push(t),
        mapAct: (x) => { masters.push(x); if (x.kind === "master") controls.setMaster(x.value); },
        core: (s) => load(s), now: () => clock.t, timers: clock, location, projects: extra.projects, window: extra.window || null, WebSocket: extra.WS, firmwares: extra.firmwares,
        transport: extra.WS ? undefined : (url) => {
          // extra.start(t): what start() does (https: throw a SecurityError), extra.connect(t): connect()'s promise
          const t = { name: "fake", url, out: [], closed: false, starts: 0, onmessage: null, onclose: null,
            start() { t.starts++; if (extra.start) extra.start(t); },
            connect: async () => { if (extra.connect) await extra.connect(t); },
            send(b) { if (t.closed) return false; t.out.push(...(new L.Deframer().push(b) || [])); return true; }, close() { t.closed = true; } };
          transports.push(t);
          return t;
        } });
      const T = () => transports[transports.length - 1];
      const dev = (bytes) => T().onmessage(bytes);
      const input = (...pkts) => { const p = new Uint8Array(pkts.length * 8), dv = new DataView(p.buffer); pkts.forEach((k, i) => { dv.setUint32(i * 8, 1000 + i, true); dv.setUint32(i * 8 + 4, k, true); }); dev(L.frame(L.MR.D_INPUT, p)); };
      const types = () => T().out.map((m) => m.type);
      return { timed, cuts, clock, controls, site, link, midi, masters, toasts, transports, T, dev, input, types, encs, prefs, win: extra.window, get saves() { return saves; },
        setLevels: (l) => { levels = l; site.emit("leds", l, 0); }, setPx: (p) => { px = p; site.emit("frame", p, 2); } };
    };

    // the handshake
    const w = world();
    await w.link.connect("127.0.0.1:7999"); await tick();
    ok(w.transports.length === 1 && w.T().url === "ws://127.0.0.1:7999/ws" && w.types().join() === "129" && w.link.view().tone === "busy" && w.prefs.moveUrl === "ws://127.0.0.1:7999/ws",
       "MoveLink: Connect opens the transport at the address and says HELLO (0x81); the address kept");
    w.T().out.length = 0;
    w.dev(devHello());
    const t0 = w.types();
    ok(w.link.view().active && w.link.view().tone === "on" && t0[0] === 0x87 && t0.includes(0x83) && t0.filter((x) => x === 0x84).length === 1 && w.link.stats.ledWrites === MC.NLEDS,
       `MoveLink: the Move's HELLO: active, audio clock off (CONFIG), every LED painted (${w.link.stats.ledWrites}), one DISPLAY`);
    ok(/Move sim connected over this computer \(fake\): FM-1 mode/.test(w.link.view().detail) && w.toasts.length === 1, `MoveLink: the status says so: "${w.link.view().detail}"`);

    // INPUT: a pad holds a key as SRC.MOVE, aftertouch leans it, a button, a knob, the volume knob
    w.T().out.length = 0;
    w.input(pad(16, 90));
    ok(w.controls.keyHeld(0) && (w.controls.keySrc[0] & SRC.MOVE) && w.controls.keyVel[0] === 90 && SRC.MOVE === 256 && w.controls.keySrc instanceof Uint16Array,
       "MoveLink: INPUT pad 16 holds key 0 (velocity 90) as SRC.MOVE (bit 256, 16-bit holds)");
    const padLeds = w.link.stats.ledWrites;
    ok(w.types().includes(0x83) && padLeds > MC.NLEDS && padLeds <= MC.NLEDS + 4, `MoveLink: the pressed pad repainted alone (${padLeds - MC.NLEDS} LED writes)`);
    w.input(P(0xA0, 84, 127));
    ok(w.controls.keyLean[0] === 100, "MoveLink: its aftertouch leans the key (100)");
    w.controls.holdKey(0, SRC.KEY, true);
    w.input(cc(85, 127));
    ok(w.controls.btnHeld(B.PLAY), "MoveLink: Play holds PLAY");
    w.input(cc(85, 0), cc(75, 4));
    ok(!w.controls.btnHeld(B.PLAY) && w.encs[roleToMatrix(E.K1)] === 2, "MoveLink: ...lets it go; knob 5 turns K1 two detents");
    const m0 = w.controls.master;
    w.input(cc(79, 1));
    ok(w.masters.length === 1 && w.masters[0].kind === "master" && w.controls.master === m0 + 16, `MoveLink: the volume knob moves MASTER through mapAct (${m0} -> ${w.controls.master})`);

    // LED diffing: the same FM-1 LEDs nothing, a changed one a write
    let n = w.link.stats.ledWrites;
    w.setLevels(new Uint8Array(44));
    ok(w.link.stats.ledWrites === n, "MoveLink: the FM-1's LEDs unchanged: no LED write");
    const lv = new Uint8Array(44); lv[ledIndexOf(null)[14 + 26]] = 255;
    w.setLevels(lv);
    ok(w.link.stats.ledWrites - n === 2, `MoveLink: key 26's LED lit: its pad and its step written, nothing else (${w.link.stats.ledWrites - n})`);

    // the screen: at most one DISPLAY per 33 ms, only when it changed (after the volume knob's popup has dropped)
    w.clock.advance(100 + MC.POPUP_MS);
    w.T().out.length = 0;
    const white = new Uint16Array(240 * 240).fill(0xFFFF), grey = new Uint16Array(240 * 240).fill(0x2104);
    w.setPx(white);
    ok(w.types().filter((x) => x === 0x84).length === 1, "MoveLink: a new FM-1 frame: a DISPLAY at once (none for 33 ms before)");
    w.clock.advance(5); w.setPx(grey); w.clock.advance(5); w.setPx(white);
    ok(w.types().filter((x) => x === 0x84).length === 1, "MoveLink: two more frames within 10 ms: nothing yet (throttled)");
    w.clock.advance(30);
    ok(w.types().filter((x) => x === 0x84).length === 1, "MoveLink: after 33 ms the latest frame, which is the one shown: nothing sent");
    w.setPx(grey); w.clock.advance(40);
    ok(w.types().filter((x) => x === 0x84).length === 2, "MoveLink: a different frame later: one more DISPLAY");

    // the heartbeat
    w.T().out.length = 0;
    w.clock.advance(1000);
    ok(w.types().includes(0x88), "MoveLink: PING every second");
    ok(w.link.core.battery === -1, "MoveLink: the Move's battery unknown before its first STATUS");
    { const st = new Uint8Array(32); st[4] = 57; st[5] = 0; w.dev(L.frame(L.MR.D_STATUS, st)); }
    ok(w.link.core.battery === 57 && w.link.status.battery === 57, "MoveLink: STATUS byte 4 (battery 57) into the core (the Global Settings menu)");

    // settings: Track 2 (MIDI mode), its layout and a note to the firmware's MIDI in; kept in prefs
    w.input(cc(42, 127), cc(42, 0));
    ok(!w.controls.keyHeld(0) || (w.controls.keySrc[0] & SRC.MOVE) === 0, "MoveLink: a mode change lets the Move's key go");
    ok(w.controls.keyHeld(0) && (w.controls.keySrc[0] & SRC.KEY), "MoveLink: ...the computer key's hold of the same key stays");
    w.controls.holdKey(0, SRC.KEY, false);
    w.input(cc(42, 127), pad(25, 100), pad(25, 0), cc(42, 0), pad(0, 80));
    ok(w.midi.length === 1 && w.midi[0].join() === "144,48,80" && typeof w.prefs.move === "string" && w.saves > 1, `MoveLink: MIDI mode: pad 0 = C3 into site.midiIn; the settings saved (${w.prefs.move.length} base64 chars)`);
    ok(/MIDI mode/.test(w.link.view().detail), `MoveLink: the status names the mode: "${w.link.view().detail}"`);

    // the link lost: every note let go, and it connects again
    w.T().onclose("gone");
    ok(w.midi.length === 2 && w.midi[1].join() === "128,48,0" && !w.link.view().active && w.link.view().tone === "busy" && /trying again in 1 s/.test(w.link.view().detail),
       `MoveLink: the link lost: the held note let go, "${w.link.view().detail}"`);
    w.clock.advance(1000); await tick();
    ok(w.transports.length === 2 && w.T().out[0].type === 0x81, "MoveLink: 1 s later it connects again (HELLO)");
    w.dev(devHello());
    ok(w.link.view().active && w.link.stats.ledWrites > 0 && w.T().out.filter((m) => m.type === 0x83).length >= 1, "MoveLink: ...and paints every LED again");
    // silent for 3 s: lost
    w.clock.advance(4100);
    ok(!w.link.view().active && /went quiet/.test(w.link.view().detail), `MoveLink: nothing heard for 3 s: lost ("${w.link.view().detail}")`);
    w.link.disconnect();
    ok(w.link.view().tone === "off" && w.prefs.moveAuto === false && w.clock.q.length === 0, "MoveLink: Disconnect: off, not automatic next time, no timer left");

    // a new page with the same prefs: the settings back
    const w2 = world(w.prefs);
    await w2.link.connect(); await tick();
    w2.dev(devHello());
    ok(w2.link.core.state().mode === 1 && w2.link.core.state().layout === 1 && w2.T().url === "ws://127.0.0.1:7999/ws", "MoveLink: the next visit: MIDI mode, chromatic layout and the address, from prefs");
    // BYE: another host took the Move
    w2.dev(L.frame(L.MR.D_BYE, new Uint8Array([L.BYE.REPLACED])));
    ok(!w2.link.view().want && w2.link.view().tone === "off" && /Another host/.test(w2.link.view().detail) && w2.T().closed, "MoveLink: BYE(2): another host took over, no reconnect");
    // no answer at all: tries three times, then says what to check
    const w3 = world();
    await w3.link.connect("192.0.2.1"); await tick();
    for (let i = 0; i < 3; i++) { w3.clock.advance(L.HELLO_MS); w3.clock.advance(4000); await tick(); }
    ok(w3.transports.length === 3 && w3.link.view().tone === "bad" && /Move Remote running/.test(w3.link.view().detail), `MoveLink: no answer three times: "${w3.link.view().detail.slice(0, 60)}..."`);
    // https (remotefm1.com): ws:// tried first, in the click (Chrome lets it through to the local network); a browser
    // that throws SecurityError gets Move Remote's bridge window (a popup, bridge protocol v1 over postMessage)
    const SEC = () => { const e = new Error("insecure"); e.name = "SecurityError"; return e; };
    const HTTPS = { protocol: "https:", origin: "https://remotefm1.com" }, ORIGIN = "http://move.local:7720";
    const fakeWin = (blocked = false) => {
      const subs = new Set(), opened = [];
      return { opened, subs,
        open(url, name, feat) {
          if (blocked) return null;
          const w = { url, name, feat, closed: false, posted: [], postMessage(m, o, tr) { w.posted.push({ m, o, tr }); }, close() { w.closed = true; } };
          opened.push(w); return w;
        },
        addEventListener: (ev, f) => { if (ev === "message") subs.add(f); }, removeEventListener: (ev, f) => { if (ev === "message") subs.delete(f); },
        from: (w, data, origin = ORIGIN) => { for (const f of [...subs]) f({ source: w, origin, data }); } };
    };
    const sent = (bw) => bw.posted.filter((p) => p.m.mr === "send").flatMap((p) => new L.Deframer().push(new Uint8Array(p.m.data)) || []).map((m) => m.type);
    // the bridge says hello, opens, and relays the Move's HELLO: the link live through it
    const bridgeUp = async (wb, bw) => {
      wb.win.from(bw, { mr: "hello", v: 1 }); await tick();
      wb.win.from(bw, { mr: "open" }); await tick(); await tick();
      wb.win.from(bw, { mr: "data", data: devHello().slice().buffer });
    };
    {
      ok(L.bridgeOrigin("ws://move.local:7720/ws") === ORIGIN && L.bridgeUrl("ws://172.16.254.1:7720/ws", "https://remotefm1.com") === "http://172.16.254.1:7720/bridge?origin=https%3A%2F%2Fremotefm1.com"
         && L.isSecurityError(SEC()) && L.isSecurityError({ code: 18 }) && !L.isSecurityError(new Error("x")) && L.normalizeUrl("wss://move.local/ws") === "wss://move.local:7720/ws",
         "move: the bridge's address and origin from the Move's; a SecurityError told apart; a wss:// address kept");
      ok(w.transports[0].starts === 0, "MoveLink: on an http page ws:// is opened as before (no probe)");
      // SecurityError in the click: the bridge window opens synchronously, exactly once
      const w4 = world({}, HTTPS, { window: fakeWin(), start: () => { throw SEC(); } });
      const p4 = w4.link.connect("move.local", { click: true });
      const bw = w4.win.opened[0];
      ok(w4.win.opened.length === 1 && bw.url === `${ORIGIN}/bridge?origin=https%3A%2F%2Fremotefm1.com` && bw.name === "moveremote-bridge" && bw.feat === "popup,width=360,height=240"
         && w4.transports.length === 1 && w4.transports[0].starts === 1 && /bridge window/.test(w4.link.view().detail),
         "MoveLink https: ws:// throws SecurityError in the click: the bridge window opened at once, synchronously");
      await p4; await tick();
      ok(w4.win.subs.size === 1 && bw.posted.length === 0, "MoveLink bridge: listening, nothing posted before the bridge's hello");
      w4.win.from(bw, { mr: "hello", v: 1 }); await tick();
      ok(bw.posted.length === 1 && bw.posted[0].m.mr === "open" && bw.posted[0].o === ORIGIN, "MoveLink bridge: its hello -> {mr:\"open\"} to its exact origin");
      w4.win.from(bw, { mr: "open" }); await tick(); await tick();
      const hs = bw.posted.find((p) => p.m.mr === "send");
      ok(hs && hs.o === ORIGIN && hs.m.data instanceof ArrayBuffer && hs.tr.length === 1 && hs.tr[0] === hs.m.data && sent(bw).join() === "129",
         "MoveLink bridge: open -> HELLO as {mr:\"send\", data: ArrayBuffer}, the buffer transferred");
      w4.win.from(bw, { mr: "data", data: devHello().slice().buffer });
      const v4 = w4.link.view();
      ok(v4.active && v4.tone === "on" && v4.link === "bridge window" && /\(bridge window\)/.test(v4.detail) && sent(bw).includes(0x84),
         `MoveLink bridge: the Move's HELLO through it: live ("${v4.detail.slice(0, 50)}..."), the screen sent`);
      const bye = L.frame(L.MR.D_BYE, new Uint8Array([L.BYE.REPLACED])).slice().buffer;
      w4.win.from(bw, { mr: "data", data: bye }, "http://evil.example");
      w4.win.from({}, { mr: "data", data: L.frame(L.MR.D_BYE, new Uint8Array([L.BYE.REPLACED])).slice().buffer });
      w4.win.from(bw, { mr: "close" }, "https://remotefm1.com");
      ok(w4.link.view().active, "MoveLink bridge: messages from another origin or another window are ignored");
      // the user closes the bridge window: a link close, said plainly, the button offered again
      bw.closed = true;
      w4.clock.advance(L.BRIDGE_POLL_MS);
      const c4 = w4.link.view();
      ok(!c4.active && !c4.want && c4.tone === "bad" && c4.bridge && /bridge window was closed/.test(c4.detail) && w4.toasts.some((t) => /link lost \(the bridge window was closed\)/.test(t)) && w4.win.subs.size === 0,
         `MoveLink bridge: its window closed by the user: "${c4.detail}"`);
      w4.link.openBridge();
      ok(w4.win.opened.length === 2 && w4.link.view().tone === "busy", "MoveLink bridge: Open the bridge window (a click) opens a new one");
      w4.link.disconnect();

      // a reconnect reuses the open bridge window; Disconnect closes it
      const w6 = world({}, HTTPS, { window: fakeWin(), start: () => { throw SEC(); } });
      await w6.link.connect("move.local", { click: true }); await tick();
      const b6 = w6.win.opened[0];
      await bridgeUp(w6, b6);
      ok(w6.link.view().active, "MoveLink bridge: up again in a new page");
      b6.posted.length = 0;
      w6.win.from(b6, { mr: "close", code: 1006, reason: "" });
      ok(!w6.link.view().active && w6.link.view().tone === "busy" && w6.win.subs.size === 0, "MoveLink bridge: its socket closed: link lost, trying again");
      w6.clock.advance(1000); await tick();
      ok(w6.win.opened.length === 1 && b6.posted.length === 1 && b6.posted[0].m.mr === "open", "MoveLink bridge: the retry reuses the open window ({mr:\"open\"} at once, no new popup)");
      w6.win.from(b6, { mr: "open" }); await tick(); await tick();
      w6.win.from(b6, { mr: "data", data: devHello().slice().buffer });
      ok(w6.link.view().active, "MoveLink bridge: ...and is live again");
      w6.link.disconnect();
      ok(b6.posted.at(-1).m.mr === "close" && b6.posted.at(-1).o === ORIGIN && w6.win.subs.size === 0, "MoveLink bridge: Disconnect posts {mr:\"close\"} (its socket and its window)");

      // no hello from the bridge (Move Remote before 0.1.1: no /bridge)
      const w7 = world({}, HTTPS, { window: fakeWin(), start: () => { throw SEC(); } });
      await w7.link.connect("move.local", { click: true }); await tick();
      w7.clock.advance(L.BRIDGE_HELLO_MS); await tick();
      ok(w7.link.view().tone === "bad" && /older than 0\.1\.1/.test(w7.link.view().detail) && !w7.link.view().want && w7.win.opened[0].posted.at(-1).m.mr === "close",
         `MoveLink bridge: no hello in ${L.BRIDGE_HELLO_MS / 1000} s: "${w7.link.view().detail.slice(0, 70)}..."`);
      // a popup blocker; and no click (the automatic connect at load): no window, the button offered
      const w8 = world({}, HTTPS, { window: fakeWin(true), start: () => { throw SEC(); } });
      await w8.link.connect("move.local", { click: true });
      ok(w8.link.view().tone === "bad" && w8.link.view().detail === L.BLOCKED_TEXT && w8.link.view().bridge, "MoveLink bridge: window.open returned null: the popup was blocked, said so");
      const w9 = world({ moveAuto: true, moveUrl: L.DEFAULT_URL }, HTTPS, { window: fakeWin(), start: () => { throw SEC(); } });
      await w9.link.auto();
      ok(w9.win.opened.length === 0 && w9.link.view().bridge && w9.link.view().tone === "bad", "MoveLink bridge: never a popup without a click (auto at load offers the button)");

      // Chrome: the ws:// opens from https; while it waits (the local network devices prompt) the bridge is offered
      let letOpen = null;
      const w10 = world({}, HTTPS, { window: fakeWin(), connect: () => new Promise((r) => { letOpen = r; }) });
      await w10.link.connect("move.local", { click: true }); await tick();
      ok(w10.win.opened.length === 0 && w10.transports.length === 1 && w10.T().starts === 1 && w10.link.view().detail.includes(L.LNA_TEXT),
         "MoveLink https: Chrome: ws:// made in the click, the local-network hint shown");
      w10.clock.advance(L.HELLO_MS);
      ok(w10.link.view().tone === "busy" && w10.link.view().bridge && w10.link.view().want && !w10.T().closed && w10.transports.length === 1,
         "MoveLink https: no answer in 4 s: the socket left waiting, the bridge offered");
      letOpen(); await tick(); await tick();
      ok(w10.types().join() === "129" && !w10.link.view().bridge, "MoveLink https: the prompt answered: the socket opens, HELLO");
      w10.dev(devHello());
      ok(w10.link.view().active, "MoveLink https: live directly");
      w10.link.disconnect();
      const w11 = world({}, HTTPS, { window: fakeWin(), connect: () => Promise.reject(new Error("no answer at move.local:7720")) });
      await w11.link.connect("move.local", { click: true }); await tick(); await tick();
      w11.clock.advance(5000);
      ok(w11.transports.length === 1 && w11.link.view().tone === "bad" && w11.link.view().bridge && /bridge window/.test(w11.link.view().detail),
         `MoveLink https: the direct socket failed: the bridge offered ("${w11.link.view().detail}")`);
      await w11.link.connect("127.0.0.1:7720", { click: true }); await tick();
      ok(w11.transports.length === 2 && w11.T().starts === 0, "MoveLink https: ws://127.0.0.1 is opened as before");
      w11.link.disconnect();

      // the WebSocket transport itself: start() throws SecurityError synchronously; connect() reuses the socket
      class FWS { constructor(u) { FWS.n++; if (FWS.deny) throw SEC(); this.url = u; this.readyState = 0; FWS.last = this; } send() {} close() { this.closed = true; } }
      FWS.n = 0; FWS.deny = true;
      let threw = null;
      try { new L.MoveWebSocket("ws://move.local:7720/ws", FWS).start(); } catch (e) { threw = e; }
      FWS.deny = false;
      const mws = new L.MoveWebSocket("ws://move.local:7720/ws", FWS);
      mws.start(); const pc = mws.connect(); FWS.last.readyState = 1; FWS.last.onopen();
      await pc;
      ok(L.isSecurityError(threw) && FWS.n === 2 && mws.send(new Uint8Array([1])), "MoveWebSocket: start() throws SecurityError in the call; connect() after start() opens the same socket");
      FWS.n = 0; FWS.deny = true;
      const w12 = world({}, HTTPS, { window: fakeWin(), WS: FWS });
      w12.link.connect("move.local", { click: true });
      ok(FWS.n === 1 && w12.win.opened.length === 1, "MoveLink https: with the browser's WebSocket refusing, Connect opens the bridge window");
      w12.link.disconnect();
    }
    // labels: the firmware's knob names reach the core (the screen changes)
    const w5 = world();
    await w5.link.connect(); await tick(); w5.dev(devHello());
    w5.input(P(0x90, 4, 127), cc(75, 1));   // knob 5 (K1) touched and turned: its popup, with the label
    w5.clock.advance(50);
    const before = w5.link.shown.slice();
    w5.link.setLabels([null, null, null, "CUTOFF", null, null, null, null]);
    w5.clock.advance(50);
    ok(before.some((b, i) => b !== w5.link.shown[i]), "MoveLink: a live label (K1 CUTOFF) redraws the Move's screen");
    w5.link.disconnect();

    // the sequencer and the projects through MoveLink: the audio clock (48 kHz, 1 ms of the fake clock = 48 frames),
    // a fake IndexedDB with project 4 stored and last used
    {
      const MP = await import("./js/move-projects.js");
      const idb = globalThis.__fakeIDB(), store = new MP.MoveProjects(idb), c0 = await load();
      const blank = c0.projectSave(); c0.free();
      await store.put(3, blank, "2026-11-01T12:00:00.000Z");
      let w6;
      const audio = () => ({ frame: Math.round((w6.clock.t - 1000) * 48), rate: 48000 });
      w6 = world({ moveProject: 3 }, { protocol: "http:" }, { audioNow: () => audio(), projects: store });
      await w6.link.connect(); await tick(); w6.dev(devHello()); await tick();
      ok(w6.link.core.projectSlot() === 3 && w6.link.view().project === 3 && w6.link.view().clock === "INT" && w6.link.view().bpm10 === 1200,
         "MoveLink: at start the store's last project (4) is the core's, the clock INT 120 BPM");
      ok(w6.link.projects().length === 1 && w6.link.projects()[0].name === "Project 4" && w6.link.projects()[0].current, "MoveLink: the project list: Project 4, open");
      w6.input(cc(40, 127), cc(40, 0));
      for (let st = 0; st < 16; st++) w6.input(P(0x90, 16 + st, 127), P(0x80, 16 + st, 0));
      w6.timed.length = 0; w6.midi.length = 0; w6.cuts.length = 0;
      w6.input(cc(85, 127), cc(85, 0));
      w6.clock.advance(1000);
      const ons = w6.timed.filter((x) => x.b[0] === 0x90).map((x) => x.at);
      ok(ons.length >= 8 && ons.slice(1).every((x, i) => x - ons[i] === 6000) && w6.link.view().playing,
         `MoveLink: Play: the sequencer's notes timed into the worklet by the audio clock, 6000 frames apart (${ons.length} in 1 s)`);
      ok(ons.every((x) => x >= 0) && Math.max(...w6.timed.map((x) => x.at)) <= audio().frame + Math.round(0.03 * 48000) + 128, "MoveLink: ...never more than the lead ahead of the audio clock");
      w6.input(cc(85, 127), cc(85, 0));
      w6.clock.advance(20);
      ok(!w6.link.view().playing && w6.cuts.length === 1 && w6.midi.some((b) => b[0] === 0x80), "MoveLink: Play again stops it: the timed queue cut, its note let go at once");
      // the firmware's clock: F8 every 1250 frames (96 BPM), as the worklet posts it with the quantum's frame (EXT: core
      // 0.5.5's default is INT, and AUTO follows only a master's FA / FB)
      w6.link.core.setClock(MC.CLOCK.EXT);
      for (let k = 0; k < 120; k++) { w6.clock.advance(1250 / 48); w6.site.emit("midiOut", Uint8Array.of(0xF8), audio().frame); }
      ok(w6.link.view().clock === "firmware" && Math.abs(w6.link.view().bpm10 - 960) <= 2, `MoveLink: the firmware's F8 stream: the clock from the firmware, ${w6.link.view().bpm10 / 10} BPM`);
      w6.clock.advance(800);
      ok(w6.link.view().clock === "firmware" && !w6.link.view().playing, "MoveLink: ...EXT 500 ms after the last clock: still the firmware's, the position held (core 0.5.5)");
      w6.link.core.setClock(MC.CLOCK.INT);
      ok(w6.link.view().clock === "INT", "MoveLink: ...and INT again when the clock setting says so");
      // the autosave on disconnect, then Backup and Import
      w6.link.disconnect();
      await tick(); await store.chain; await tick();
      const rec = await store.get(3);
      ok(rec && rec.bytes.length > blank.length && w6.cuts.length >= 2, `MoveLink: Disconnect saves the edited project 4 (${rec && rec.bytes.length} bytes) and cuts the queue`);
      const one = await w6.link.backup(3), all = await w6.link.backup();
      ok(one.name === "move-project-04.rfmmove" && all.name === "move-projects.rfmmoveset" && one.bytes[5] === 1 && all.bytes[5] === 2, `MoveLink: Backup: ${one.name} and ${all.name}`);
      const into = await w6.link.importFile(one.bytes, 9);
      const again = await w6.link.importFile(one.bytes, -1);
      ok(into.join() === "9" && again.join() === "0" && (await store.dir()) === ((1 << 3) | (1 << 9) | 1) && w6.link.projects().map((p) => p.slot).join() === "0,3,9",
         "MoveLink: Import of the backup into project 10, then into the first free slot (1)");
      const corrupt = one.bytes.slice(); corrupt[60] ^= 0xFF;
      let msg = "";
      try { await w6.link.importFile(corrupt, 12); } catch (e) { msg = e.message; }
      let msg2 = "";
      try { await w6.link.importFile(new Uint8Array(MP.MAX_FILE + 10), 12); } catch (e) { msg2 = e.message; }
      ok(/damaged/.test(msg) && /more than a full set/.test(msg2) && !(await store.get(12)), `MoveLink: a damaged file and a huge one refused ("${msg}"), nothing stored`);
      const s5 = await w6.link.importFile(all.bytes);
      ok(s5.join() === "3", "MoveLink: Import of the set: its project back in slot 4");
      await w6.link.deleteProject(9);
      ok(w6.link.projects().map((p) => p.slot).join() === "0,3", "MoveLink: Delete takes project 10 out");
    }
    {   // the firmware browser (core 0.5.10, one firmware, no FX): the page's list, a pad + the jog loads, the library kept
      const lib = { moveAuto: false };
      const fwWorld = (prefs) => {
        const F = { cur: "felucca", loads: [], level: null,
          list: () => [{ id: "felucca", name: "Felucca", version: "2.1", desc: "Two oscillators \u2014 \u201cwarm\u201d", categories: ["Synth", "Groovebox"], category: "Synth" },
            { id: "amb", name: "AMB-1", version: "1.3", desc: "Ambient", categories: ["Other", "Synth"], category: "Other" },
            { id: "ripple", name: "Ripple", version: "0.4", categories: ["Synth"], category: "Synth", fantasy: true }].sort((a, b) => a.name.localeCompare(b.name)),
          current: () => F.cur, load: async (id) => { F.loads.push(id); F.cur = id; return id !== "ripple"; }, level: (v) => { F.level = v; },
          thumbs: async () => new Map([["amb", L.atkinson64(new Uint8Array(64 * 64 * 4).fill(255))]]) };
        return { F, w: world(prefs, { protocol: "http:" }, { firmwares: F }) };
      };
      let { F, w: wf } = fwWorld(lib);
      await wf.link.connect(); await tick(); wf.dev(devHello()); await tick(); await tick();
      const ls = wf.link.fw.list, slot0 = () => { const b = wf.link.core.fwLibrarySave(); return String.fromCharCode(...b.subarray(16, 48)).replace(/\0.*$/s, ""); };
      ok(wf.link.core.fwCapsGet() === 0 && ls.map((e) => e.id).join() === "amb,felucca,ripple" && ls[1].cats === 3 && ls[1].cat === 0 && ls[0].cat === 4 && ls[0].cats === 17 &&
         ls[1].desc === 'Two oscillators - "warm"' && ls.every((e) => e.installed === e.version) && ls[2].virt === 1 && slot0() === "felucca",
         "MoveLink firmwares: fwCaps(0), the page's list (category bits, ASCII text, all installed), slot 0 the page's firmware");
      ok(ls[0].thumb && ls[0].thumb.length === 512 && ls[0].thumb.every((b) => b === 255) && !ls[1].thumb, "MoveLink firmwares: the thumbnails sent again when they came (white: every bit lit)");
      wf.input(cc(43, 127), P(0x90, 16, 127), P(0x80, 16, 0), cc(43, 0));   // Track 1 held + step 1 (FM-1 mode): the view, Track 1
      wf.input(P(0x90, 92, 100), P(0x80, 92, 0), cc(3, 127), cc(3, 0));      // the first pad (AMB-1), the jog's press
      await tick(); await tick();
      ok(F.loads.join() === "amb" && slot0() === "amb", `MoveLink firmwares: a pad + the jog's press loads it as the page does, slot 0 then AMB-1 (${F.loads})`);
      wf.input(cc(118, 127), cc(118, 0));                                     // Sampling: a favourite
      wf.link.flush(); await tick();
      const kept = wf.prefs.moveLibrary, kb = Uint8Array.from(atob(kept || ""), (c) => c.charCodeAt(0));
      ok(typeof kept === "string" && String.fromCharCode(...kb.subarray(0, 4)) === "RMVL" && (kb[11] | kb[12] << 8) === 1, "MoveLink firmwares: Sampling's favourite: the library kept in prefs.moveLibrary");
      wf.input(cc(119, 127), cc(119, 0));                                     // Delete: unload
      await tick(); await tick();
      ok(slot0() === "amb" && wf.toasts.some((t) => /always plays a firmware: AMB-1/.test(t)), "MoveLink firmwares: Delete: the page keeps playing it (the slot shown again, said so)");
      wf.input(cc(43, 127), cc(79, 3), cc(43, 0));                            // Track 1 held + volume: the level
      ok(F.level > 100, `MoveLink firmwares: Track 1 held + volume: the page's level (${F.level})`);
      F.cur = "felucca"; wf.site.emit("firmware");
      ok(slot0() === "felucca", "MoveLink firmwares: a firmware picked on the page: slot 0 follows");
      wf.input(P(0x90, 17, 100), P(0x80, 17, 0));                            // (the Track press showed Favorites: step 2, All)
      wf.input(P(0x90, 94, 100), P(0x80, 94, 0), cc(3, 127), cc(3, 0));      // Ripple: the load fails
      await tick(); await tick();
      ok(F.loads.join() === "amb,ripple" && wf.toasts.some((t) => /Ripple could not be loaded/.test(t)), "MoveLink firmwares: a load that fails: FAILED, said so");
      // (0.5.11) virt: step 16 (Fantasy) shows Ripple alone, so the first pad + the jog loads it
      wf.input(P(0x90, 31, 100), P(0x80, 31, 0), P(0x90, 92, 100), P(0x80, 92, 0), cc(3, 127), cc(3, 0));
      await tick(); await tick();
      ok(F.loads.join() === "amb,ripple,ripple", `MoveLink firmwares: virt reaches the core: step 16 (Fantasy) lists Ripple alone, its first pad loads it (${F.loads})`);
      // (0.5.11) the page's volume slider sets slot 0's level (100 = full), not played back to the page
      F.level = null;
      wf.link.pageLevel(0.5);
      wf.link.flush(); await tick();
      const lv = Uint8Array.from(atob(wf.prefs.moveLibrary), (c) => c.charCodeAt(0));
      ok(wf.link.core.fwLevel(0) === 50 && F.level === null && lv[6] === 50, "MoveLink firmwares: the page's volume 50 % = slot 0's level 50, in the library, no level sent back to the page");
      // (0.5.11) labels: the firmware's 49 live labels and 14 button names go to the core whole; none: the per-knob names
      const calls = [], c0 = wf.link.core, sl = c0.setLabels.bind(c0), sb = c0.setButtonNames.bind(c0), sk = c0.setLabel.bind(c0), rc = c0.readoutsClear.bind(c0);
      c0.setLabels = (x) => { calls.push(["labels", x]); return sl(x); }; c0.setButtonNames = (x) => { calls.push(["names", x]); return sb(x); };
      c0.setLabel = (e, t) => { calls.push(["knob", e, t]); return sk(e, t); }; c0.readoutsClear = () => { calls.push(["clear"]); return rc(); };
      const live = Array.from({ length: 49 }, (_, i) => (i === 3 ? "Cutoff" : i === 17 ? "Looper" : null)), names = Array.from({ length: 14 }, (_, i) => (i === 9 ? "SEQ\u00e9" : null));
      wf.link.setLabels(["X", null, null, "CUTOFF", null, null, null, null], live, names);
      const lc = calls.find((c) => c[0] === "labels"), nc = calls.find((c) => c[0] === "names");
      ok(lc && lc[1].length === 49 && lc[1][3] === "Cutoff" && lc[1][17] === "Looper" && nc && nc[1][9] === "SEQe" && !calls.some((c) => c[0] === "knob"),
         "MoveLink firmwares: the live labels (49) and button names (14, ASCII) to the core; no per-knob calls over them");
      calls.length = 0;
      wf.link.setLabels(["X", null, null, "CUTOFF", null, null, null, null], null, null);
      ok(calls.find((c) => c[0] === "labels")[1] === null && calls.filter((c) => c[0] === "knob").length === 8 && calls.some((c) => c[0] === "knob" && c[2] === "CUTOFF"),
         "MoveLink firmwares: without live labels: cleared, the 8 per-knob names as before");
      calls.length = 0;
      wf.site.emit("firmware");
      ok(calls.some((c) => c[0] === "clear"), "MoveLink firmwares: a firmware loaded: its readouts cleared");
      wf.link.disconnect();
      ({ F, w: wf } = fwWorld({ ...wf.prefs }));
      await wf.link.connect(); await tick(); wf.dev(devHello()); await tick();
      const again = wf.link.core.fwLibrarySave();
      ok((again[11] | again[12] << 8) === 1, "MoveLink firmwares: the next visit: the favourite back from prefs.moveLibrary");
      wf.link.disconnect();
    }
  }
}

// ---- the engines a served web/ needs (tools/engines-check.mjs, web/serve.sh): a checkout without its engine builds
// plays the mock engine's TEST SCREEN on every firmware (2026-11-08: a worktree served on :8787)
{
  const { enginePaths, missingEngines } = await import("./tools/engines-check.mjs");
  const cat = JSON.parse(readFileSync(new URL("./catalog.json", import.meta.url), "utf8"));
  const paths = enginePaths(cat).map((e) => e.path);
  const felucca = cat.firmwares.find((f) => f.id === "felucca");
  ok(felucca && paths.includes(felucca.native.wasm.replace(/^\.\.\//, "")) && paths.includes("build/emu/fm1_web.wasm")
     && paths.every((p) => p.startsWith("build/")),
     `engines-check: the catalog's ${paths.length} engine files, Felucca's core and the emulator among them`);
  const without = await missingEngines(cat, (p) => p.startsWith("build/remote/"));   // (only remote.js built: a fresh worktree)
  ok(without.length === paths.length - 1 && without.some((m) => /felucca's native core/.test(m.why)),
     "engines-check: a web/ without its engine builds is reported, every engine named");
  ok((await missingEngines(cat, () => true)).length === 0, "engines-check: all built, nothing reported");
}

// ---- firmware roulette (js/roulette.js): the pools, the chips, no repeats, Downloaded with nothing in it
{
  const { narrow, runnable, modeNow, pick, remember, RECENT } = await import("./js/roulette.js");
  const items = Array.from({ length: 30 }, (_, i) => ({ id: "f" + i, name: "F" + i, categories: [i % 2 ? "Synth" : "Drums"], fav: i < 3, fantasy: i === 4 }));
  ok(narrow(items, { cat: "Drums" }).every((f) => f.categories.includes("Drums")) && narrow(items, { cat: "Drums" }).length === 15, "roulette: the category chip narrows the pool");
  ok(narrow(items, { fav: true }).map((f) => f.id).join() === "f0,f1,f2" && narrow(items, { cat: "Fantasy CFW" }).map((f) => f.id).join() === "f4",
     "roulette: Favourites and Fantasy CFW narrow it too");
  ok(runnable([{ id: "a", ain: "needs" }, { id: "b", ain: "wants" }, { id: "c" }]).map((f) => f.id).join() === "b,c", "roulette: a firmware that needs audio input is left out");
  ok(modeNow("down", 0) === "cat" && modeNow("down", 2) === "down" && modeNow("cat", 5) === "cat", "roulette: Downloaded with nothing in it spins the Catalog");
  let recent = [], repeats = 0, playing = 0;
  for (let n = 0; n < 200; n++) {
    let seed = (n * 7919 + 13) % 1000;
    const f = pick(items, { current: "f" + playing, recent, rand: () => (seed = (seed * 9301 + 49297) % 233280) / 233280 });
    if (f.id === "f" + playing || recent.slice(-RECENT).includes(f.id)) repeats++;
    recent = remember(recent, f.id); playing = +f.id.slice(1);
  }
  ok(repeats === 0 && recent.length === RECENT, "roulette: never the one playing, never one of the last 20 (200 spins)");
  const two = items.slice(0, 2);
  ok(pick(two, { current: "f0", recent: ["f1"] }).id === "f1" && pick(two.slice(0, 1), { current: "f0" }) === null && pick([], {}) === null,
     "roulette: a small pool still gives one; only the playing one or none gives nothing");
  ok(pick(items, { recent: items.slice(0, 29).map((f) => f.id), rand: () => 0 }).id === "f0" && pick(items, { recent: items.slice(0, 29).map((f) => f.id), rand: () => 0.99 }).id === "f29",
     "roulette: the 20 held back are the newest ones (f9..f28 of 29 spun)");
}

// ---- the FM-1 follows the tab in use (js/tab-follow.js): two tabs over a fake BroadcastChannel
{
  const { TabFollow } = await import("./js/tab-follow.js");
  const { viewOf: vOf, AWAY_TEXT } = await import("./js/fm1-link.js");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 1500) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await sleep(5); return f(); };
  const tabs = [];
  const mkTab = (id, hidden, focused = !hidden) => {
    const ev = (o) => { o.ls = {}; o.addEventListener = (t, f) => { (o.ls[t] ||= []).push(f); }; o.fire = (t) => (o.ls[t] || []).forEach((f) => f()); return o; };
    const doc = ev({ hidden, focused, hasFocus() { return this.focused; } }), win = ev({});
    // the unit as this tab sees it: a session (busy) or not; held: no session starts by itself
    const unit = { held: null, session: false, yields: 0, log: [],
      hold(on) { this.held = on; this.log.push(on ? "hold" : "go"); if (!on) this.session = true; },
      async yieldUnit() { this.held = true; this.yields++; await sleep(30); this.session = false; this.log.push("yield"); },
      busy() { return this.session; } };
    const bus = { postMessage: (m) => { for (const t of tabs) if (t.bus !== bus && t.bus.onmessage) setTimeout(() => t.bus.onmessage({ data: structuredClone(m) }), 1); } };
    const t = { id, doc, win, unit, bus, away: null };
    t.tf = new TabFollow({ bus, doc, win, unit, id, busyWaitMs: 20, onChange: (a) => { t.away = a; } });
    tabs.push(t);
    t.show = () => { doc.hidden = false; doc.focused = true; for (const o of tabs) if (o !== t) o.doc.focused = false; doc.fire("visibilitychange"); win.fire("focus"); };
    t.hide = () => { doc.hidden = true; doc.focused = false; doc.fire("visibilitychange"); };
    return t;
  };
  const A = mkTab("a", false); A.tf.start();
  ok(A.unit.held === true && A.tf.leader === "a", "tabs: a tab that opens holds off until its claim settles");
  await until(() => A.unit.held === false);
  ok(A.unit.held === false && A.unit.session && !A.tf.away, "tabs: alone and shown, it takes the FM-1");
  const B = mkTab("b", true); B.tf.start();
  await sleep(60);
  ok(B.unit.held === true && !B.unit.session && A.unit.session && A.unit.yields === 0, "tabs: a tab opened in the background starts nothing, takes nothing");
  A.hide(); B.show();
  await until(() => A.away === true);
  ok(A.unit.yields === 1 && A.away === true && B.unit.held === true, "tabs: shown, B claims: A lets go first (B waits)");
  await until(() => B.unit.session);
  ok(!A.unit.session && B.unit.session && B.unit.held === false && !B.away && B.tf.leader === "b" && A.tf.leader === "b",
     "tabs: then B has the FM-1, A is away");
  ok(A.unit.log.join() === "hold,go,hold,yield", "tabs: A held its session while hidden (none started), then yielded");
  B.hide(); A.show();
  await until(() => A.unit.session && !B.unit.session && !A.away);
  ok(A.unit.session && !B.unit.session && !A.away && B.away && B.unit.yields === 1, "tabs: back to A, it takes the FM-1 back; B away");
  // a hidden leader keeps its session; nobody else is shown: it stays
  A.hide();
  await sleep(60);
  ok(A.unit.session && A.unit.held === true && B.unit.yields === 1 && !B.unit.session, "tabs: the tab with it, hidden, keeps it (but starts no new session)");
  A.show();
  await until(() => A.unit.held === false);
  ok(A.unit.held === false && A.unit.yields === 1, "tabs: shown again, it goes on (no claim needed)");
  // two claims at once: the newer one wins, the other is away
  B.doc.hidden = false; A.tf.claim(); await sleep(2); B.tf.claim();
  await until(() => B.unit.session && !A.unit.session, 2000); await sleep(100);
  ok(B.unit.session && !A.unit.session && A.away && !B.away && A.tf.leader === "b" && B.tf.leader === "b", "tabs: two claims at once: the newer wins, one tab has it");
  // the user's Disconnect in A: focusing A takes nothing; Connect takes it
  A.tf.setOff(true); A.show();
  await sleep(80);
  ok(B.unit.session && A.away, "tabs: a tab the user disconnected doesn't take it when used");
  A.tf.take();
  await until(() => A.unit.session && !B.unit.session && !A.away);
  ok(A.unit.session && !B.unit.session && !A.away && B.away, "tabs: its Connect takes it");
  // the tab with it closes: the focused tab takes it
  A.doc.focused = false; B.doc.hidden = false; B.doc.focused = true;
  A.tf.bye();
  await until(() => B.unit.session && !B.away);
  ok(B.unit.session && !B.away && B.tf.leader === "b", "tabs: the tab with it closes: the focused tab takes it");
  const v = vOf({ state: "idle" }, false, false, true), vc = vOf({ state: "connected", transport: "midi" }, false, false, true);
  ok(v.tone === "off" && v.away && v.label === "FM-1 in another tab" && v.detail === AWAY_TEXT && vc.tone === "on",
     "tabs: an away tab's FM-1 button says so (\"FM-1 in another tab\")");
}

console.log(fails ? `site: ${fails} of ${checks} FAILED` : `site tests passed (${checks})`);
process.exit(fails ? 1 : 0);
