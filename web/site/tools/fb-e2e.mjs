// SPDX-License-Identifier: GPL-3.0-only
// Wide screens ("fb1", remotefm1format docs/CAPABILITIES.md "Wide screens") in the player, end to end: this tree's site
// (served from the repo root) in headless Chromium (a fresh profile; the browser and the server ended by their PIDs)
// with the test cart web/engines/rfm1/fixtures/fb_cart.wasm given a manifest here ("wants": ["fb1"], "screens"
// 480x272, 400x240, 320x240, 240x240), listed in the catalog through the DevTools protocol. The cart draws a white
// frame, red / green / blue / yellow corners and one bar per 40 pixels, so a shot shows the whole picture and its size.
//   1. each of the four faceplates (a tablet on its side and upright, a phone upright and on its side): the size the
//      view picks, the frames at that size, the display's rect of that aspect, the picture's corners, a shot
//   2. the Screen view (the ` key): the same, a shot
//   3. a mirror (FM1Square, as the user's FM-1 or the Move): 240 x 240 frames, site.screen() 240 x 240; off: wide again
//   4. a phone-sized window at 1x: nothing fits across, 240 x 240
//   node web/site/tools/fb-e2e.mjs [--shots=web/build/test]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rfm1Entry } from "../js/live.js";
import { inspect } from "../../engines/rfm1/engine.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const SHOTS = arg("shots", join(ROOT, "web/build/test"));
mkdirSync(SHOTS, { recursive: true });
const CHROMIUM = process.env.CHROMIUM || "/Applications/Chromium.app/Contents/MacOS/Chromium";
const PORT = 8000 + Math.floor(Math.random() * 900), DEBUG = 9300 + Math.floor(Math.random() * 600);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, checks = 0;
const ok = (c, what) => { checks++; if (!c) fails++; console.log(`${what.padEnd(110)} ${c ? "ok" : "FAIL"}`); return c; };

const leb = (v) => { const o = []; do { let c = v & 0x7f; v = Math.floor(v / 128); if (v) c |= 0x80; o.push(c); } while (v); return o; };
const withManifest = (b, m) => { const nm = Buffer.from("rfm1"), js = Buffer.from(JSON.stringify(m)), body = [...leb(nm.length), ...nm, ...js]; return Buffer.from([...b, 0, ...leb(body.length), ...body]); };
const CART = withManifest(readFileSync(join(ROOT, "web/engines/rfm1/fixtures/fb_cart.wasm")), { rfm1: 1, abi: 6, id: "fbtest", name: "Wide Screen Test",
  version: "1.0", license: "GPL-3.0-only", source_url: "https://github.com/Quixotic7/RemoteFM1@0000000000000000000000000000000000000000",
  authors: ["RemoteFM1 tests"], virtual: true, wants: ["fb1"], screens: [[480, 272], [400, 240], [320, 240], [240, 240]] });
const ENTRY = rfm1Entry({ file: "fw/fbtest-1.0.rfm1", author: "tests", category: "Other", tag: "test cart", what: "A test cart with wide screens." },
  inspect(CART).manifest, { sha256: createHash("sha256").update(CART).digest("hex"), size: CART.length });

const tmp = mkdtempSync(join(tmpdir(), "fb-e2e-")), profile = join(tmp, "profile");
const server = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1", "--directory", ROOT], { stdio: "ignore" });
const chrome = spawn(CHROMIUM, ["--headless=new", "--use-mock-keychain", "--password-store=basic", "--disable-gpu",
  "--no-sandbox", "--no-first-run", `--user-data-dir=${profile}`, "--hide-scrollbars", "--window-size=1280,800",
  "--mute-audio", "--autoplay-policy=no-user-gesture-required", `--remote-debugging-port=${DEBUG}`, "about:blank"], { stdio: "ignore" });
const stop = () => { try { process.kill(chrome.pid); } catch {} try { process.kill(server.pid); } catch {} };
process.on("exit", () => { stop(); try { renameSync(tmp, `${tmp}.done`); } catch {} });
process.on("SIGINT", () => process.exit(130));

let ws, id = 0;
const waiting = new Map();
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
async function js(expression, timeout = 60000) {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout });
  if (r.result?.exceptionDetails) throw new Error(`page: ${JSON.stringify(r.result.exceptionDetails).slice(0, 500)}`);
  return r.result?.result?.value;
}
const STATE = `({ lcd: [FM1Device.lcd.w, FM1Device.lcd.h], kind: FM1Device.kind, d: FM1Device.L && FM1Device.L.display,
  screens: FM1Site.current().info && FM1Site.current().info.screens, sq: FM1Site.screen().pixels.length })`;
async function until(expr, ms, what) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await js(`(async () => !!(await (${expr})))()`)) return true; await sleep(100); }
  console.log("  page:", JSON.stringify(await js(`window.FM1Device && window.FM1Site ? ${STATE} : null`)));
  throw new Error(`timed out: ${what}`);
}
async function shot(name) {
  const r = await cdp("Page.captureScreenshot", { format: "png" });
  const f = join(SHOTS, `${name}.png`);
  writeFileSync(f, Buffer.from(r.result.data, "base64"));
  console.log(`  shot ${f}`);
}
const size = (w, h, dpr, mobile) => cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile });
const lcdIs = (w, h) => `FM1Device.lcd.w === ${w} && FM1Device.lcd.h === ${h}`;
const backquote = async () => {
  for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, code: "Backquote", key: "`", windowsVirtualKeyCode: 192 });
};
// the faceplate's display: the picture's corners sampled from the canvas just inside the bezel's padding
const CORNERS = `(() => { const c = document.getElementById("device"), g = c.getContext("2d"), k = FM1Device.dpr, d = FM1Device.L.display;
  const at = (x, y) => Array.from(g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data.slice(0, 3));
  // (the picture as drawDisplay scales it: pixel-exact when within 8 %, centred; sampled 8 firmware pixels in, past the rounded clip)
  const p = Math.max(6, Math.round(Math.min(d.w, d.h) * 0.045)), lw = FM1Device.lcd.w, lh = FM1Device.lcd.h;
  const f = Math.min((d.w - 2 * p) * k / lw, (d.h - 2 * p) * k / lh), n = Math.floor(f), sc = (n >= 1 && n >= f * 0.92 ? n : f) / k;
  const cx = d.x + d.w / 2, cy = d.y + d.h / 2, hx = lw * sc / 2 - 8 * sc, hy = lh * sc / 2 - 8 * sc;
  return { tl: at(cx - hx, cy - hy), br: at(cx + hx, cy + hy) }; })()`;

try {
  let served = false;
  for (let i = 0; i < 50 && !served; i++) { await sleep(200); try { served = "rfm1" in (await (await fetch(`http://127.0.0.1:${PORT}/web/site/catalog.json`)).json()).paths.engines; } catch {} }
  if (!served) throw new Error(`no catalog.json at http://127.0.0.1:${PORT}/web/site/`);
  let targets;
  for (let i = 0; i < 50 && !targets; i++) { await sleep(200); try { targets = await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json(); } catch {} }
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = async (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); }
    if (d.method === "Runtime.exceptionThrown") console.error("exception:", JSON.stringify(d.params.exceptionDetails).slice(0, 400));
    if (d.method === "Fetch.requestPaused") {
      const { requestId, request } = d.params;
      let body = null;
      const path = new URL(request.url).pathname.replace(/^\/web\/site/, "");
      if (/\/catalog\.json$/.test(path)) { const c = await (await fetch(request.url)).json(); c.firmwares.unshift(ENTRY); body = Buffer.from(JSON.stringify(c)); }
      else if (path === "/fw/fbtest-1.0.rfm1") body = CART;
      if (body) cdp("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: /json/.test(path) ? "application/json" : "application/wasm" }], body: body.toString("base64") });
      else cdp("Fetch.continueRequest", { requestId });
    }
  };
  await cdp("Runtime.enable"); await cdp("Page.enable");
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*catalog.json*" }, { urlPattern: "*/fw/fbtest-1.0.rfm1" }] });
  await size(1194, 834, 2, false);
  await cdp("Page.navigate", { url: `http://127.0.0.1:${PORT}/web/site/?fw=fbtest&view=device` });
  await until(`window.FM1Site && window.FM1Device && FM1Site.current().engine === "rfm1" && FM1Site.current().info && FM1Site.current().info.id === "fbtest"`, 60000, "the cart running");
  ok(JSON.stringify(await js(`FM1Site.current().info.screens`)) === "[[480,272],[400,240],[320,240],[240,240]]", "the cart's info: its four sizes");

  // 1. the four faceplates
  for (const [name, w, h, dpr, mobile, kind] of [["tablet-landscape", 1194, 834, 2, false, "padLandscape"], ["tablet-portrait", 834, 1194, 2, false, "padPortrait"],
      ["phone-portrait", 390, 844, 3, true, "phonePortrait"], ["phone-landscape", 844, 390, 3, true, "phoneLandscape"]]) {
    await size(w, h, dpr, mobile);
    await until(`FM1Device.kind === "${kind}" && ${lcdIs(480, 272)}`, 10000, `${name}: 480 x 272`);
    await sleep(500);
    const st = await js(STATE), d = st.d, pad = Math.max(6, Math.round(Math.min(d.w, d.h) * 0.045));
    const c = await js(`(FM1Device.setFilm(false), FM1Device.draw(), ${CORNERS})`);   // (the protector's gloss off: true colours)
    ok(Math.abs((d.w - 2 * pad) / (d.h - 2 * pad) - 480 / 272) < 0.03 && st.sq === 240 * 240 && c.tl[0] > 200 && c.tl[1] < 60 && c.br[0] > 200 && c.br[1] > 200 && c.br[2] < 60,
       `${name} (${kind}): 480x272 frames, display ${Math.round(d.w)}x${Math.round(d.h)} of that aspect, red top left, yellow bottom right`);
    await shot(`fb-${name}`);
  }

  // 2. the Screen view
  await size(1280, 800, 1, false);
  await until(lcdIs(480, 272), 10000, "a desktop window: 480 x 272");
  await backquote();
  await until(`!document.getElementById("screen-wrap").hidden && ${lcdIs(480, 272)}`, 10000, "the Screen view at 480 x 272");
  await sleep(500);
  await shot("fb-screen-view");
  ok(true, "the Screen view at 1280 x 800, 1x: 480x272");
  await backquote();
  await until(`document.getElementById("screen-wrap").hidden`, 5000, "the device view again");

  // 3. a mirror
  await size(1194, 834, 2, false);
  await until(lcdIs(480, 272), 10000, "wide on the tablet");
  await js(`(FM1Square("fm1", true), true)`);
  await until(lcdIs(240, 240), 5000, "240 x 240 while mirrored");
  await sleep(300);
  const sq = await js(`(() => { const s = FM1Site.screen(), d = FM1Device.L.display; return { n: s.pixels.length, tl: s.pixels[2 * 240 + 2], d: [d.w, d.h] }; })()`);
  ok(sq.n === 240 * 240 && sq.tl === 0xF800 && Math.abs(sq.d[0] - sq.d[1]) < 1, "mirrored: the cart asked for 240x240, its own square picture (red corner), the display square again");
  await shot("fb-mirrored");
  await js(`(FM1Square("fm1", false), true)`);
  await until(lcdIs(480, 272), 5000, "wide again after the mirror");
  ok(true, "mirror off: 480x272 again");

  // 4. a phone-sized window at 1x
  await size(390, 844, 1, false);
  await until(`FM1Device.kind === "phonePortrait" && ${lcdIs(240, 240)}`, 10000, "a phone-sized window at 1x: 240 x 240");
  ok(true, "a phone-sized window at 1x: nothing fits across, 240x240");
} catch (e) {
  fails++;
  console.error(e.message || e);
}
console.log(fails ? `fb-e2e: ${fails} of ${checks} FAILED` : `fb-e2e: all ${checks} passed`);
process.exit(fails ? 1 : 0);
