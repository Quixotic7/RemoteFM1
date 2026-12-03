// SPDX-License-Identifier: GPL-3.0-only
// What may be deployed (.github/workflows/pages.yml, the build job): the site's catalog may name only what the site
// has, and a site that lost most of its native cores is not deployed at all (the deployed one stays).
//
//   node web/site/tools/site_guard.mjs check SITE [--cores FILE]
//       the deploy guard on an assembled site (_site). Fails (exit 1) when:
//         - a catalog entry's native engine has no .wasm in SITE, or the native engine.js is missing;
//         - more than a third of FM1VST's un-gated cores (data/cores.json, or --cores) have no .wasm in SITE;
//         - the .rfm1 engine is missing, or engines/common/shared.js (the native and .rfm1 engines import it);
//         - an .rfm1 file the site hosts (a catalog entry's rfm1.file: FIZZ's, fw/) is missing or not its SHA-256;
//         - a RemoteFM1FW .rfm1 fetched at deploy (fw/rfm1/SHA256SUMS, or --fw-catalog DIR) is missing, not its SHA-256,
//           or not in the catalog;
//         - the catalog has emulated entries and the emulated engine (engine.js, fm1_web.wasm, catalog.mjs) is missing,
//           or a package the site itself hosts (RemoteFM1's) is missing;
//         - the hosted managers' index.json names a manager whose page is missing, or the Web MIDI shim is missing;
//         - remote/remote.js is published without the module it loads (build/remote/remotefm1.mjs);
//         - the installer's page is missing;
//         - remotefm1.com/move (move/index.html) or its Wi-Fi flasher (move/flash/index.html) is missing, a local link
//           or file either page names is not in the site, move/data/move.json is not JSON, or what the pages load at
//           run time is missing (the installer's releases.json and modules, the Jersey 10 font).
//       A native core missing below the threshold, no managers at all, or a tile picture of the site's own (a catalog
//       entry's relative "image": img/tiles/) that is not there, is a warning.
//   node web/site/tools/site_guard.mjs native-result FILE
//       web/engines/native/build.sh's result.json as annotations: one warning per core that failed, with its log's
//       tail (an error when there is no result: the build stopped before any core).
// In GitHub Actions the messages are ::warning / ::error annotations (readable through the public check-runs API).
import { readFileSync, existsSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MAX_MISSING = 1 / 3;              // more native cores missing than this share: do not deploy

// FM1VST's cores the site builds natively: the un-gated ones of data/cores.json
export const ungatedCores = (cores) => cores.filter((c) => !c.gated).map((c) => c.core);

// the native cores whose .wasm is there (has(core) -> bool): { present, missing }
export function nativeAvailability(coreIds, has) {
  const present = coreIds.filter((id) => has(id));
  return { present, missing: coreIds.filter((id) => !present.includes(id)) };
}

// the guard. catalog: the site's catalog.json; has(path) -> bool, path relative to the site; expected: the un-gated
// core ids; managers: the site's managers/index.json (null: none); sha(path) -> its SHA-256 (hex), where the caller can
// read the files. -> { errors: [], warnings: [], missing: [] }
export function guardSite({ catalog, has, expected, managers = null, sha = null, fwSums = null }) {
  const errors = [], warnings = [], P = catalog.paths || {}, E = P.engines || {};
  const fws = catalog.firmwares || [];
  // native: every entry's .wasm, and the engine
  const natives = fws.filter((f) => f.native);
  for (const f of natives) if (!has(f.native.wasm)) errors.push(`${f.id}: the catalog's native engine ${f.native.wasm} is not in the site`);
  if (natives.length && !(E.native && has(E.native.module))) errors.push(`the native engine ${E.native ? E.native.module : "(no path)"} is not in the site, ${natives.length} entries use it`);
  // FM1VST's cores: a few may be missing (their firmwares run emulated), not most of them
  const tmpl = E.native ? E.native.wasm : "engines/native/{core}.wasm";
  const { missing } = nativeAvailability(expected, (id) => has(tmpl.replace("{core}", id)));
  if (missing.length > expected.length * MAX_MISSING)
    errors.push(`${missing.length} of ${expected.length} native cores are missing (more than a third: ${missing.join(", ")}); the deployed site stays`);
  else if (missing.length) warnings.push(`${missing.length} of ${expected.length} native cores are missing (${missing.join(", ")}): their firmwares run emulated, or are left out`);
  // the .rfm1 engine (the visitor's own files: JavaScript only, always published), and the module the native and the
  // .rfm1 engines import (engines/common/shared.js, next to their folders)
  if (E.rfm1 && !has(E.rfm1.module)) errors.push(`the .rfm1 engine ${E.rfm1.module} is not in the site`);
  // the .rfm1 files the site hosts itself (FIZZ: fw/), each the one the catalog names
  for (const f of fws) if (f.rfm1 && f.rfm1.from === "site") {
    if (!has(f.rfm1.file)) errors.push(`${f.id}: its .rfm1 ${f.rfm1.file} (hosted here) is not in the site`);
    else if (sha && sha(f.rfm1.file) !== f.rfm1.sha256) errors.push(`${f.id}: its .rfm1 ${f.rfm1.file} is not the catalog's (its SHA-256 differs)`);
  }
  // RemoteFM1FW's .rfm1 files fetched at deploy (fwSums: Map(path in the site -> SHA-256), fw/rfm1/SHA256SUMS): each in
  // the site at that SHA-256, and listed: an entry's .rfm1, or the site's own .rfm1 of that firmware kept over it
  if (fwSums) for (const [p, want] of fwSums) {
    if (!has(p)) { errors.push(`${p} (RemoteFM1FW) is in SHA256SUMS, not in the site`); continue; }
    if (sha && sha(p) !== want) errors.push(`${p} (RemoteFM1FW) is not its SHA256SUMS line (its SHA-256 differs)`);
    const id = (/([^/]+?)-\d[^/]*\.rfm1$/.exec(p) || [])[1];
    if (!fws.some((f) => f.rfm1 && (f.rfm1.file === p || (f.id === id && f.rfm1.from === "site"))))
      errors.push(`${p} (RemoteFM1FW) has no catalog entry`);
  }
  if (fws.some((f) => f.rfm1 && f.rfm1.from === "site") && !E.rfm1) errors.push("the catalog lists .rfm1 files of this site, but no .rfm1 engine");
  for (const k of ["native", "rfm1"]) {
    const mod = E[k] && E[k].module, shared = mod ? mod.replace(/[^/]+\/[^/]+$/, "common/shared.js") : null;
    if (mod && has(mod) && !has(shared)) errors.push(`the ${k} engine ${mod} is in the site without ${shared}, which it imports`);
  }
  // emulated: the engine every Hub firmware runs on, and the packages the site hosts itself
  const emus = fws.filter((f) => f.engines && f.engines.includes("emu"));
  if (emus.length) for (const k of ["module", "wasm", "hook"]) {
    if (!(E.emu && E.emu[k] && has(E.emu[k]))) errors.push(`the emulated engine's ${k} ${E.emu ? E.emu[k] : "(no path)"} is not in the site, ${emus.length} entries use it`);
  }
  for (const f of emus) if (f.emu && f.emu.from === "site" && !has(f.emu.pkg)) errors.push(`${f.id}: its package ${f.emu.pkg} (hosted here) is not in the site`);
  // the hosted managers: what index.json lists must be there
  const mbase = P.managers || "managers/";
  if (!managers) warnings.push(`no ${mbase}index.json: the Editor button shows only links`);
  else {
    if (!has(`${mbase}fm1-shim.js`)) errors.push(`${mbase}fm1-shim.js (the managers' Web MIDI shim) is not in the site`);
    for (const m of managers.managers || []) {
      const page = `${mbase}${String(m.path || `${m.id}/`).split("#")[0].replace(/\/?$/, "/")}index.html`;   // (path: "md/#device-editor")
      if (!has(page)) errors.push(`manager ${m.id}: ${page} is not in the site`);
    }
  }
  // Use my FM-1: optional (the page keeps its stub), but never remote.js without its module
  if (P.remote && has(P.remote) && !has("build/remote/remotefm1.mjs")) errors.push(`${P.remote} is in the site without build/remote/remotefm1.mjs`);
  if (P.installer && !has(`${P.installer}index.html`)) errors.push(`the installer ${P.installer}index.html is not in the site`);
  // the site's own tile pictures (a full URL is the Hub's card): a missing one leaves the tile its stand-in
  for (const f of fws) if (typeof f.image === "string" && f.image && !/^https:/.test(f.image) && !has(f.image)) warnings.push(`${f.id}: its tile picture ${f.image} is not in the site`);
  return { errors, warnings, missing };
}

// remotefm1.com/move and its flasher: the pages, every local href / src they name (relative to each page), and what
// their scripts load at run time. has(path) -> bool, read(path) -> text. -> errors
export const MOVE_PAGES = ["move/index.html", "move/flash/index.html", "move/guide/index.html"];
export const MOVE_RUNTIME = ["move/css/move.css", "move/js/move.js", "move/data/move.json", "move/flash/flash.js", "move/flash/flash.css",
  "move/img/fm1-pixel.png", "move/guide/guide.css", "move/guide/guide.js", "fonts/Jersey10-Regular.woff", "fonts/OFL-jersey10.txt", "fonts/DMSans-VF-latin.woff", "fonts/DMMono-Medium-latin.woff",
  "installer/index.html", "installer/releases.json", "installer/installer.js", "installer/fm1ota.js", "installer/fm1pkg.js"];
export function guardMovePage({ has, read }) {
  const errors = [];
  for (const page of MOVE_PAGES) {
    if (!has(page)) { errors.push(`${page} (remotefm1.com/move) is not in the site`); continue; }
    const dir = page.replace(/[^/]+$/, "");
    for (const m of read(page).matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const u = m[1];
      if (/^(?:[a-z]+:|#|\/\/)/i.test(u)) continue;                      // (other sites, anchors)
      const parts = [];
      for (const seg of (dir + u.split(/[?#]/)[0]).split("/")) { if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg); }
      let p = parts.join("/");
      if (u.endsWith("/") || p === "") p = (p ? p + "/" : "") + "index.html";
      if (p.startsWith("..") || !has(p)) errors.push(`${page}: its link ${u} (${p}) is not in the site`);
    }
  }
  for (const f of MOVE_RUNTIME) if (!has(f)) errors.push(`${f} (remotefm1.com/move loads it) is not in the site`);
  if (has("move/data/move.json")) { try { JSON.parse(read("move/data/move.json")); } catch (e) { errors.push(`move/data/move.json is not JSON (${e.message})`); } }
  return errors;
}

// build.sh's result.json -> [{ level, title, message }]
export function nativeAnnotations(result) {
  if (!result) return [{ level: "error", title: "native cores not built", message: "web/engines/native/build.sh stopped before building any core (no result.json): no native engine is published" }];
  return (result.failed || []).map((f) => ({ level: "warning", title: `native core ${f.id} not built (${f.stage})`,
    message: `${f.id} failed at ${f.stage}; it is left out and its firmware runs emulated (or is left out).\n${f.log || ""}` }));
}

// one message: an annotation in GitHub Actions, a line otherwise
export function annotate({ level, title, message }) {
  if (process.env.GITHUB_ACTIONS) {
    const esc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
    const t = String(title).replace(/%/g, "%25").replace(/[,:\n\r]/g, " ");
    console.log(`::${level} title=${t}::${esc(message)}`);
  } else console.log(`${level}: ${title}: ${message}`);
}

// the fetched RemoteFM1FW folder's SHA256SUMS (dir relative to the site) -> Map(path, sha); null when there is none
export function fwSumsOf(site, dir) {
  const f = join(site, dir, "SHA256SUMS");
  if (!existsSync(f)) return null;
  const m = new Map();
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const r = /^([0-9a-f]{64})\s+\*?(\S+\.rfm1)\s*$/i.exec(line.trim());
    if (r) m.set(`${dir.replace(/\/$/, "")}/${r[2]}`, r[1].toLowerCase());
  }
  return m;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary = (line) => { console.log(line); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n"); };
  const [cmd, target] = process.argv.slice(2);
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  if (cmd === "native-result") {
    const r = target && existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : null;
    const notes = nativeAnnotations(r);
    notes.forEach(annotate);
    if (r) summary(`native cores: ${r.built.length} built, ${r.failed.length} failed${r.failed.length ? ": " + r.failed.map((f) => `${f.id} (${f.stage})`).join(", ") : ""}`);
  } else if (cmd === "check" && target) {
    const site = resolve(target);
    const read = (p) => JSON.parse(readFileSync(join(site, p), "utf8"));
    if (!existsSync(join(site, "catalog.json"))) { annotate({ level: "error", title: "site guard", message: `no ${site}/catalog.json` }); process.exit(1); }
    const catalog = read("catalog.json");
    const cores = JSON.parse(readFileSync(arg("--cores", join(HERE, "..", "data", "cores.json")), "utf8")).cores;
    const mbase = (catalog.paths && catalog.paths.managers) || "managers/";
    const managers = existsSync(join(site, mbase, "index.json")) ? read(join(mbase, "index.json")) : null;
    const g = guardSite({ catalog, has: (p) => existsSync(join(site, p)), expected: ungatedCores(cores), managers,
      sha: (p) => createHash("sha256").update(readFileSync(join(site, p))).digest("hex"), fwSums: fwSumsOf(site, arg("--fw-catalog", "fw/rfm1")) });
    g.errors.push(...guardMovePage({ has: (p) => existsSync(join(site, p)), read: (p) => readFileSync(join(site, p), "utf8") }));
    g.warnings.forEach((m) => annotate({ level: "warning", title: "site guard", message: m }));
    g.errors.forEach((m) => annotate({ level: "error", title: "not deployed (site guard)", message: m }));
    const nat = catalog.firmwares.filter((f) => f.native).length;
    summary(`site guard: ${g.errors.length ? "**not deployed**: " : ""}${catalog.firmwares.length} firmwares, ${nat} native; ${g.missing.length} native cores missing; ${g.errors.length} errors, ${g.warnings.length} warnings`);
    process.exit(g.errors.length ? 1 : 0);
  } else { console.error("site_guard: check SITE [--cores FILE] | native-result FILE"); process.exit(2); }
}
