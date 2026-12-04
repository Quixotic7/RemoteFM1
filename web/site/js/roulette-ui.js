// SPDX-License-Identifier: GPL-3.0-only
// Firmware roulette in the settings sheet's Firmware page (the logic: js/roulette.js). The dice button in the page's
// header brings it up (the owner's note on d1): a big dice, a reel of thumbnails and the two pools, Catalog and
// Downloaded, with their counts. A tap on the dice spins the reel for about a second; it slows to a stop on the pick,
// which then loads. A load that fails shakes the reel red, the firmware before keeps playing, and Spin again is offered.
//   new Roulette({ items(), downloaded() -> Promise<items>, current() -> key, filters() -> { fav, cat }, play(item) ->
//                  Promise<{ ok, error? }>, image(item) -> url|null, stand(item) -> css background }) -> .el, .refresh()
import { narrow, runnable, modeNow, pick, remember, MODES } from "./roulette.js";

const KEY = "fm1player.roulette";
const DIE = '<svg viewBox="0 0 40 40" aria-hidden="true"><rect x="6" y="6" width="28" height="28" rx="7" fill="none" stroke="currentColor" stroke-width="3"/><g fill="currentColor"><circle cx="13.5" cy="13.5" r="2.6"/><circle cx="26.5" cy="13.5" r="2.6"/><circle cx="20" cy="20" r="2.6"/><circle cx="13.5" cy="26.5" r="2.6"/><circle cx="26.5" cy="26.5" r="2.6"/></g></svg>';
export const DICE_ICON = DIE;

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

export class Roulette {
  constructor(o) {
    this.o = o;
    const kept = (() => { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (_) { return {}; } })();
    this.mode = MODES.includes(kept.mode) ? kept.mode : "cat";
    this.recent = Array.isArray(kept.recent) ? kept.recent.map(String) : [];
    this.down = [];
    this.busy = false;
    this.die = el("button", { class: "rl-die", "aria-label": "Spin: play a random firmware", html: DIE, onclick: () => this.spin() });
    this.strip = el("div", { class: "rl-strip" });
    this.reel = el("div", { class: "rl-reel", "aria-hidden": "true" }, this.strip);
    this.modes = el("div", { class: "rl-modes", role: "radiogroup", "aria-label": "Roulette pool" });
    this.msg = el("div", { class: "rl-msg", role: "status", "aria-live": "polite" });
    this.el = el("section", { class: "rl", "aria-label": "Firmware roulette" }, el("div", { class: "rl-row" }, this.die, this.reel, this.modes), this.msg);
    this.idle();
    this.refresh();
  }
  keep() { try { localStorage.setItem(KEY, JSON.stringify({ mode: this.mode, recent: this.recent })); } catch (_) {} }

  // the pools as the browser's chips narrow them
  pools() {
    const f = this.o.filters();
    const cat = runnable(narrow(this.o.items(), f)), down = runnable(narrow(this.down, f));
    return { cat, down };
  }
  async refresh() {
    this.chips();
    try { this.down = (await this.o.downloaded()) || []; } catch (_) { this.down = []; }
    this.chips();
  }
  chips() {
    const p = this.pools(), now = modeNow(this.mode, p.down.length);
    this.modes.replaceChildren(...[["cat", "Catalog", p.cat.length], ["down", "Downloaded", p.down.length]].map(([v, t, n]) =>
      el("button", { class: `rl-mode${v === now ? " on" : ""}${n ? "" : " off"}`, role: "radio", "aria-checked": String(v === now), "data-m": v,
        disabled: !n, title: v === "down" && !n ? "Nothing downloaded yet" : null,
        onclick: () => { this.mode = v; this.keep(); this.chips(); } }, t, el("b", {}, n))));
    return { p, now };
  }

  // a reel cell: the thumbnail, else the name on its own colour
  cell(f) {
    const c = el("span", { class: "rl-c", style: `background:${this.o.stand(f)}` }, el("span", { class: "rl-n" }, f.name));
    const url = this.o.image && this.o.image(f);
    if (url) { const i = el("img", { alt: "", decoding: "async", draggable: "false" }); i.onload = () => c.classList.add("drawn"); i.onerror = () => i.remove(); i.src = url; c.append(i); }
    return c;
  }
  idle() {
    // (7 cells, the list repeated when it is shorter: the frame never sits on an empty slot)
    const all = this.o.items(), items = all.length ? Array.from({ length: 7 }, (_, i) => all[i % all.length]) : [];
    this.strip.replaceChildren(...items.map((f) => this.cell(f)));
    this.strip.style.transform = "translateX(calc(var(--rl-step) * -3))";
  }
  say(text, kind = "", action = null) {
    this.msg.className = `rl-msg${kind ? " " + kind : ""}${text ? " show" : ""}`;
    this.msg.replaceChildren(...(kind === "go" ? [el("span", { class: "rl-spin" })] : []), el("span", {}, text), ...(action ? [action] : []));
  }

  async spin() {
    if (this.busy) return;
    const { p, now } = this.chips(), list = now === "down" ? p.down : p.cat;
    const f = pick(list, { current: this.o.current(), recent: this.recent });
    this.reel.classList.remove("bad");
    if (!f) { this.say(list.length ? "Only the one playing is here." : "No firmware matches the chips.", "info"); return; }
    this.busy = true;
    this.recent = remember(this.recent, f.key || f.id);
    this.keep();
    this.say("");
    // the reel: 26 from the pool, the pick, two after it; the pick lands under the frame
    const any = list.length ? list : [f], run = [];
    for (let i = 0; i < 26; i++) run.push(any[Math.floor(Math.random() * any.length)]);
    run.push(f, any[Math.floor(Math.random() * any.length)], any[Math.floor(Math.random() * any.length)]);
    this.strip.replaceChildren(...run.map((x) => this.cell(x)));
    this.die.classList.add("rolling");
    const step = this.reel.querySelector(".rl-c").offsetWidth + 6;
    const fast = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const to = `translateX(${-26 * step}px)`;
    if (this.strip.animate && !fast) {
      await new Promise((r) => { const a = this.strip.animate([{ transform: `translateX(${-3 * step}px)` }, { transform: to }], { duration: 1100, easing: "cubic-bezier(.12,.72,.2,1)" }); a.onfinish = r; a.oncancel = r; });
    }
    this.strip.style.transform = to;
    this.die.classList.remove("rolling");
    this.say(`Loading ${f.name}…`, "go");
    let r;
    try { r = await this.o.play(f); } catch (err) { r = { ok: false, error: String((err && err.message) || err) }; }
    this.busy = false;
    if (r && r.ok) { this.say(`▶ ${f.name}`, "ok"); this.refresh(); return; }
    this.reel.classList.add("bad");
    this.say((r && r.error) || `Couldn't get ${f.name}.`, "bad", el("button", { class: "rl-again", onclick: () => this.spin() }, "Spin again"));
  }
}
