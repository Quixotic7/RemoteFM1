// SPDX-License-Identifier: GPL-3.0-only
// Wide screens in the .rfm1 engine ("fb1", remotefm1format docs/CAPABILITIES.md "Wide screens"), in Node, through
// fixtures/fb_cart.c (built, committed: fixtures/build_fb.sh): square at 240 x 240 until asked, the manifest's sizes
// offered, setScreen to each, back to 240 x 240, refusals, and a module whose manifest doesn't want fb1.
//   node web/engines/rfm1/fb-test.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEngine, inspect } from "./engine.js";
import { LAYOUTS, wideLayout, displayRect, pickScreen, squareFrame, bezelFor, bezelPad } from "../../site/js/panel.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CART = fs.readFileSync(path.join(HERE, "fixtures/fb_cart.wasm"));
let fails = 0, n = 0;
const ok = (c, what) => { n++; if (!c) fails++; console.log(`  ${c ? "ok  " : "FAIL"}  ${what}`); return c; };
const leb = (v) => { const o = []; do { let c = v & 0x7f; v = Math.floor(v / 128); if (v) c |= 0x80; o.push(c); } while (v); return o; };
const custom = (name, payload) => { const nb = Buffer.from(name), body = [...leb(nb.length), ...nb, ...payload]; return [0, ...leb(body.length), ...body]; };
const withManifest = (m) => Uint8Array.from([...CART, ...custom("rfm1", Buffer.from(JSON.stringify(m)))]);
const MAN = { rfm1: 1, abi: 6, id: "fbtest", name: "Wide Screen Test", version: "1.0", license: "GPL-3.0-only", source_url: "https://example.com/fbtest@0" };
const boot = (m) => createEngine({ sampleRate: 44100, files: { wasm: withManifest(m) }, flash: null, options: {} });
const L = new Float32Array(128), R = new Float32Array(128);
const run = (e, ms) => { const t = e.deviceMs() + ms; while (e.deviceMs() < t) e.render(L, R); };
const RED = 0xF800, GREEN = 0x07E0, BLUE = 0x001F, YELLOW = 0xFFE0;
const corners = (s) => { const W = s.width || 240, H = s.height || 240, p = s.pixels;
    return p[2 * W + 2] === RED && p[2 * W + W - 3] === GREEN && p[(H - 3) * W + 2] === BLUE && p[(H - 3) * W + W - 3] === YELLOW; };

console.log("== a cart that wants fb1, with screens");
{
    const e = await boot({ ...MAN, wants: ["fb1"], screens: [[480, 272], [400, 240], [999, 240], [320, 400], [320, 240]] });
    const info = e.info();
    ok(JSON.stringify(info.screens) === "[[480,272],[400,240],[320,240],[240,240]]", `info().screens: the manifest's, bad ones skipped, 240x240 added (${JSON.stringify(info.screens)})`);
    run(e, 50);
    let s = e.screen();
    ok(s.width === 240 && s.height === 240 && s.pixels.length === 240 * 240 && corners(s), "boots square: the panel's lcd, 240 x 240, corners right");
    const seq0 = s.seq;
    ok(e.screen().seq === seq0, "seq stays while nothing is drawn");
    for (const [w, h] of [[480, 272], [400, 240], [320, 240]]) {
        ok(e.setScreen(w, h) === 1, `setScreen(${w}, ${h}): 1`);
        run(e, 20);
        s = e.screen();
        ok(s.width === w && s.height === h && s.pixels.length === w * h && corners(s) && s.seq !== seq0, `then ${w} x ${h} frames from the cart's buffer, corners right`);
    }
    ok(e.setScreen(480, 320) === 0, "setScreen of a size the manifest doesn't list: 0 (not passed to the cart)");
    ok(e.setScreen(300, 240) === 0, "setScreen(300, 240): 0");
    ok(e.setScreen(240, 240) === 1, "setScreen(240, 240): 1");
    run(e, 20);
    s = e.screen();
    ok(s.width === 240 && s.height === 240 && corners(s), "back to the panel's lcd at 240 x 240");
    e.dispose();
}

console.log("== screens missing: the record's max");
{
    const e = await boot({ ...MAN, wants: ["fb1"] });
    ok(JSON.stringify(e.info().screens) === "[[480,320],[240,240]]", `info().screens: [max_w, max_h] and 240x240 (${JSON.stringify(e.info().screens)})`);
    e.dispose();
}

console.log("== the same module without fb1 in wants: an ordinary cart");
{
    const e = await boot({ ...MAN });
    ok(e.info().screens === null && e.setScreen(480, 272) === 0, "info().screens null, setScreen 0");
    run(e, 50);
    const s = e.screen();
    ok(s.pixels.length === 240 * 240 && corners(s) && s.width === undefined, "screen(): the 240 x 240 lcd as before (no width / height)");
    ok(inspect(withManifest(MAN)).fb === false && inspect(withManifest({ ...MAN, wants: ["fb1"] })).fb === true, "inspect().fb");
    e.dispose();
}

console.log("== the page: wide layouts, the size picked, square frames");
{
    const SIZES = [[480, 272], [400, 240], [320, 240], [480, 320]];
    for (const kind of Object.keys(LAYOUTS)) for (const [fw, fh] of SIZES) {
        const R = wideLayout(kind, fw / fh), d = R.display, a = (d.w - 2 * bezelPad(d.w, d.h)) / (d.h - 2 * bezelPad(d.w, d.h));
        const bottom = d.y + d.h, right = d.x + d.w, [RW] = LAYOUTS[kind].ref;
        const below = [R.main.y, R.kn.y, R.buttons.y, R.oct.y, R.keybed.y].filter((y) => y < bottom);
        const beside = kind === "phoneLandscape" || kind === "padLandscape";
        ok(Math.abs(a - fw / fh) < 0.03 && d.x >= 0 && right <= RW && (beside ? R.kn.x >= right && R.buttons.x >= right && R.keybed.y > bottom : !below.length)
           && R.keybed.h >= 130 && R.buttons.bw >= 38, `${kind} ${fw}x${fh}: display ${Math.round(d.w)}x${Math.round(d.h)} of the right aspect, nothing over it, keybed ${Math.round(R.keybed.h)} high`);
    }
    const list = [[480, 272], [400, 240], [320, 240], [240, 240]];
    const at = (kind, W, H) => (fw, fh) => displayRect(kind, W, H, fw, fh);
    ok(pickScreen(list, at("padLandscape", 1194, 760), 2).join("x") === "480x272", "a tablet on its side at 2x: 480x272");
    ok(pickScreen(list, at("phonePortrait", 390, 744), 1).join("x") === "240x240", "a phone-sized window at 1x: no wide size fits across (342 px for 480 and 400, 275 for 320): 240x240");
    ok(pickScreen(list, at("phonePortrait", 390, 744), 1.3).join("x") === "400x240", "the same at 1.3x: 480 does not fit (445 px), 400x240 does (439)");
    ok(pickScreen(list, at("phonePortrait", 390, 744), 3).join("x") === "480x272", "the same at 3x: 480x272");
    ok(pickScreen([[480, 272], [240, 240]], at("phonePortrait", 200, 400), 1).join("x") === "240x240", "nothing fits: 240x240");
    ok(pickScreen(null, at("padLandscape", 1194, 760), 2).join("x") === "240x240", "no sizes: 240x240");
    const b = bezelFor(480 / 272, 1000, 200);
    ok(b.h === 200 && Math.abs((b.w - 2 * bezelPad(b.w, b.h)) / (b.h - 2 * bezelPad(b.w, b.h)) - 480 / 272) < 0.02, `bezelFor: height-bound ${b.w}x${b.h}`);
    const W = 480, H = 272, px = new Uint16Array(W * H).fill(0x1234);
    for (const [x0, y0c, c] of [[0, 0, RED], [W - 2, 0, GREEN], [0, H - 2, BLUE], [W - 2, H - 2, YELLOW]]) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) px[(y0c + y) * W + x0 + x] = c;   // (2 x 2: a 2:1 scale keeps one of each)
    const sq = squareFrame(px, W, H), sh = Math.round(H * 240 / W), y0 = (240 - sh) >> 1;
    ok(sq.length === 240 * 240 && sq[0] === 0 && sq[y0 * 240] === RED && sq[y0 * 240 + 239] === GREEN && sq[(y0 + sh - 1) * 240] === BLUE
       && sq[(y0 + sh - 1) * 240 + 239] === YELLOW && sq[120 * 240 + 120] === 0x1234, "squareFrame: scaled to 240 wide, centred on black, the corner blocks kept");
    ok(squareFrame(sq, 240, 240) === sq, "squareFrame of a 240x240 frame: the same array");
}

console.log(fails ? `fb-test: ${fails} of ${n} FAILED` : `fb-test: all ${n} passed`);
process.exit(fails ? 1 : 0);
