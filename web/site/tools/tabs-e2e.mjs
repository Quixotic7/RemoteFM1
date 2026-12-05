// SPDX-License-Identifier: GPL-3.0-only
// The FM-1 follows the tab in use (js/tab-follow.js), in headless Chromium: real tabs, a real BroadcastChannel and
// visibility, remote.js and use-fm1.js as the site runs them. One fake FM-1 (libremotefm1's fake unit, WASM) lives in
// tools/tabs/unit.html; every tab's Web MIDI reaches it as a shared MIDI port does. Each tab (tools/tabs/tab.html)
// shows its own solid colour and lights its own LED, so the unit's shadow says whose screen it holds.
//   1. tab A alone: it connects; the unit shows A
//   2. tab C opened in the background: it starts nothing, sends nothing
//   3. tab B opened (shown): it takes the FM-1 at once: the unit shows B, B's LED; A is idle ("FM-1 in another tab"),
//      sends nothing; a key on the unit goes to B only
//   4. back to A: A takes it back (screen and LEDs re-sent), B idle
//   5. a VST (libremotefm1 with its own host id, as FM-1Ception) takes the unit: A goes quiet, "FM-1 in use elsewhere"
//   6. A used again: it takes the unit back, the VST goes quiet
// No hardware. Needs web/remote/build.sh (web/build/remote/). Chromium headless with its own fresh profile, ended by
// its PID.
//   node web/site/tools/tabs-e2e.mjs
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, extname } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = normalize(fileURLToPath(new URL("../../", import.meta.url)));
const CHROMIUM = process.env.CHROMIUM || "/Applications/Chromium.app/Contents/MacOS/Chromium";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".wasm": "application/wasm" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0, checks = 0;
const ok = (c, what) => { checks++; if (!c) fails++; console.log(`${what.padEnd(100)} ${c ? "ok" : "FAIL"}`); return c; };
if (!existsSync(join(WEB, "build/remote/fakeunit.mjs"))) { console.log("tabs-e2e: run web/remote/build.sh first"); process.exit(1); }

const server = createServer((req, res) => {
  const p = normalize(join(WEB, decodeURIComponent(new URL(req.url, "http://x").pathname)));
  if (!p.startsWith(WEB) || !existsSync(p)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": TYPES[extname(p)] || "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/site/tools/tabs/`;
const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "tabs-e2e-"));
// (timers run at full speed in hidden tabs, so the shared fake unit keeps time; visibility itself is unchanged)
const chrome = spawn(CHROMIUM, ["--headless=new", "--use-mock-keychain", "--password-store=basic", "--disable-gpu", "--no-first-run",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
  `--user-data-dir=${profile}`, "--window-size=800,600", "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
chrome.stderr.on("data", (d) => { stderr += d; });

try {
  const t0 = Date.now();
  let wsUrl = null;
  while (!wsUrl && Date.now() - t0 < 15000) { const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr); if (m) wsUrl = m[1]; else await sleep(100); }
  if (!wsUrl) throw new Error("Chromium did not start");
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let nid = 0;
  const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}, sessionId) => new Promise((r) => { const i = ++nid; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const open = async (path, background = false) => {
    const { result: { targetId } } = await send("Target.createTarget", { url: base + path, background });
    const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
    const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sessionId); return r.result && r.result.result ? r.result.result.value : undefined; };
    for (let i = 0; i < 100 && (await ev("document.title")) !== "ready"; i++) await sleep(100);
    return { targetId, sessionId, ev, show: () => send("Target.activateTarget", { targetId }) };
  };
  const until = async (f, ms = 3000) => { const s = Date.now(); while (Date.now() - s < ms) { if (await f()) return Date.now() - s; await sleep(25); } return -1; };
  const RED = 0xf800, GREEN = 0x07e0;

  const unit = await open("unit.html");
  const A = await open("tab.html?id=a&c=f800&led=0");
  await A.show();
  let t = await until(async () => (await unit.ev("U.px()")) === RED && (await A.ev("T.state()")) === "connected", 6000);
  ok(t >= 0, `1. tab A alone connects; the unit shows A's screen (${t} ms)`);
  ok((await A.ev("document.visibilityState")) === "visible" && (await unit.ev("U.lit()"))[0] !== 0, "   (A is the visible tab; its LED lit on the unit)");

  const C = await open("tab.html?id=c&c=001f&led=8", true);
  await sleep(800);
  ok((await C.ev("document.visibilityState")) === "hidden" && (await C.ev("T.sent()")) === 0 && (await C.ev("T.state()")) === "idle"
     && (await unit.ev("U.px()")) === RED, "2. tab C opened in the background: starts nothing, sends nothing; the unit still shows A");

  const B = await open("tab.html?id=b&c=07e0&led=4");
  await B.show();
  t = await until(async () => (await unit.ev("U.px()")) === GREEN && (await B.ev("T.state()")) === "connected");
  ok(t >= 0, `3. tab B shown: it takes the FM-1, the unit shows B's screen (${t} ms)`);
  ok((await A.ev("document.visibilityState")) === "hidden" && (await A.ev("T.state()")) === "idle" && (await A.ev("T.view().label")) === "FM-1 in another tab",
     "   A is idle and says so (\"FM-1 in another tab\")");
  // (A's LED: column 0, B's: column 1; the unit's lit plane per column)
  t = await until(async () => { const l = await unit.ev("U.lit()"); return l[1] !== 0 && l[0] === 0; });
  ok(t >= 0, "   B's LEDs on the unit, not A's");
  const aSent = await A.ev("T.sent()");
  await sleep(600);
  ok((await A.ev("T.sent()")) === aSent && (await unit.ev("U.px()")) === GREEN, "   A sends nothing more; the screen stays B's");
  await unit.ev("U.world.key(U.u, 5, true)"); await sleep(150); await unit.ev("U.world.key(U.u, 5, false)"); await sleep(200);
  const bKeys = await B.ev("JSON.stringify(T.keys)"), aKeys = await A.ev("JSON.stringify(T.keys)");
  ok(bKeys.includes("[5,true]") && !aKeys.includes("[5,true]"), `   a key on the unit goes to B only (B ${bKeys}, A ${aKeys})`);
  ok((await C.ev("T.sent()")) === 0, "   C, still in the background, sent nothing all along");

  await A.show();
  t = await until(async () => (await unit.ev("U.px()")) === RED && (await A.ev("T.state()")) === "connected");
  ok(t >= 0, `4. back to A: A takes the FM-1 back, its screen re-sent (${t} ms)`);
  t = await until(async () => { const l = await unit.ev("U.lit()"); return l[0] !== 0 && l[1] === 0; });
  ok(t >= 0, "   A's LEDs re-sent, B's gone");
  ok((await B.ev("T.state()")) === "idle" && (await B.ev("T.view().away")) === true, "   B is idle now");
  // 5. a VST (FM-1Ception through libremotefm1, its own host id) starts its session: A hears the unit is taken and goes
  //    quiet, no fight
  const YELLOW = 0xffe0;
  await unit.ev("U.vst.connect({ gesture: false })");
  t = await until(async () => (await unit.ev("U.px()")) === YELLOW && (await A.ev("T.state()")) === "taken");
  ok(t >= 0, `5. a VST takes the FM-1: the unit shows its screen, A goes quiet (${t} ms)`);
  ok((await A.ev("T.view().label")) === "FM-1 in use elsewhere" && (await unit.ev("U.owner()")) === 0xF0CEF0CE, "   A says so (\"FM-1 in use elsewhere\"); the unit names the VST's host id");
  const aSent2 = await A.ev("T.sent()"), started = await unit.ev("U.started()");
  await sleep(2500);
  ok((await A.ev("T.sent()")) === aSent2 && (await unit.ev("U.started()")) === started && (await unit.ev("U.px()")) === YELLOW
     && (await unit.ev("U.vst.status.state")) === "connected", "   no fight for 2.5 s: A sends nothing, no new session, the VST keeps it");
  // 6. the owner goes back to A: it takes the FM-1 back from the VST, which goes quiet in turn
  await B.show(); await sleep(300); await A.show();
  t = await until(async () => (await unit.ev("U.px()")) === RED && (await A.ev("T.state()")) === "connected" && (await unit.ev("U.vst.status.state")) === "taken");
  ok(t >= 0, `6. back to A: it takes the FM-1 from the VST; the VST is quiet (${t} ms)`);
  const shot = await send("Page.captureScreenshot", { format: "png" }, B.sessionId);
  if (shot.result) { mkdirSync(join(WEB, "build/test"), { recursive: true }); writeFileSync(join(WEB, "build/test/tabs-idle.png"), Buffer.from(shot.result.data, "base64")); }
  ws.close();
} catch (e) {
  ok(false, `error: ${e.stack || e}`);
} finally {
  chrome.kill("SIGTERM");                    // by PID
  server.close();
}
console.log(fails ? `tabs-e2e: ${fails} of ${checks} FAILED` : `tabs-e2e passed (${checks})`);
process.exit(fails ? 1 : 0);
