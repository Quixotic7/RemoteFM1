// SPDX-License-Identifier: GPL-3.0-only
// The FM-1 follows the remotefm1.com tab in use. Several tabs of the site (and their RemoteFM1 sessions) share one
// unit; without this they all send it screens and LEDs and all read its keys. Here the tabs agree over a
// BroadcastChannel, with no server:
//
//   - a tab that becomes visible or gets the focus claims the unit: the tab that has it ends its session
//     (SESSION 0, its ports and the USB interface let go) and says so; the claimer then starts its own session,
//     which sends its whole screen and LEDs, and the unit's keys are its own;
//   - the other tabs are away: no session, nothing sent, nothing read; their FM-1 button says so; they take the unit
//     back when they are used again (or on a click on Connect);
//   - a tab in the background never starts a session (it would take the unit from another host, a VST such as
//     FM-1Ception): a tab opened in the background waits until it is shown, and the tab that has the unit, once
//     hidden, keeps its session but starts no new one (after an unplug, say) until it is shown again;
//   - a tab closing with the unit hands it to the focused tab, if one is;
//   - two claims at once: the newer one wins (then the tab id).
//
// No DOM of its own: the page gives it the channel, the document and window, and the unit's three moves (use-fm1.js
// over remote.js: hold, yieldUnit, its status). web/site/test.mjs drives two of them over a fake channel.

export const TAB_CHANNEL = "remotefm1-unit";

export class TabFollow {
  // bus: a BroadcastChannel (postMessage, onmessage); doc: document (hidden, hasFocus(), addEventListener); win:
  // window (focus, pagehide); unit: { hold(on) (no session starts by itself while on), yieldUnit() -> Promise (end the
  // session and let go), busy() (a session runs or is looking) }; onChange(away, leader) for the page's view;
  // opts: id, now(), setTimer, clearTimer, busyWaitMs (150: how long a claim waits for the tab that has the unit to
  // say so), releaseWaitMs (2000: the most it waits for that tab to let go)
  constructor({ bus, doc, win, unit, onChange = () => {}, id, now, setTimer, clearTimer, busyWaitMs = 150, releaseWaitMs = 2000 }) {
    this.bus = bus; this.doc = doc; this.win = win; this.unit = unit; this.onChange = onChange;
    this.id = id || Math.random().toString(36).slice(2, 10);
    this.now = now || (() => Date.now());
    this._set = setTimer || ((f, ms) => setTimeout(f, ms));
    this._clear = clearTimer || ((t) => clearTimeout(t));
    this.busyWaitMs = busyWaitMs; this.releaseWaitMs = releaseWaitMs;
    this.leader = null;         // the tab that has the unit, as far as this one knows (this.id: this tab)
    this.away = false;          // another tab has it: this one sends and reads nothing
    this.off = false;           // the user disconnected in this tab: it claims nothing until a click on Connect
    this.mine = null;           // this tab's latest claim { id, at }
    this._gen = 0;              // a claim in progress (a newer claim or a yield ends it)
    this._wait = null;          // its waiter: { busy: Set, released: Set, poke() }
  }

  start() {
    this.unit.hold(true);       // nothing starts before this tab knows it may have the unit
    this.bus.onmessage = (e) => this._msg(e && e.data);
    this.doc.addEventListener("visibilitychange", () => this._seen());
    this.win.addEventListener("focus", () => this._seen());
    this.win.addEventListener("pagehide", () => this.bye());
    if (!this.doc.hidden) this.claim();
    return this;
  }

  // the user's Connect (a click): this tab wants the unit again, now
  take() { this.off = false; return this.claim(); }
  // the user's Disconnect: this tab claims nothing by itself until take()
  setOff(on) { this.off = !!on; }

  // this tab is shown or focused: it takes the unit unless it has it
  _seen() {
    if (this.doc.hidden) { if (this.leader === this.id) this.unit.hold(true); return; }   // (kept, none started)
    if (this._wait) return;                       // a claim of this tab's in progress (visibilitychange, then focus)
    if (this.leader !== this.id || this.away) { if (!this.off) this.claim(); }
    else this.unit.hold(false);
  }

  async claim() {
    const gen = ++this._gen;
    const me = this.mine = { id: this.id, at: this.now() };
    this.leader = this.id;
    const w = this._wait = { busy: new Set(), released: new Set(), poke: null };
    this.bus.postMessage({ t: "claim", ...me });
    // the tab that has the unit says "busy" at once, then "released" once it has let go
    await this._sleep(this.busyWaitMs, w);
    const t0 = this.now();
    while (gen === this._gen && [...w.busy].some((id) => !w.released.has(id)) && this.now() - t0 < this.releaseWaitMs)
      await this._sleep(this.releaseWaitMs - (this.now() - t0), w);
    if (gen !== this._gen) return false;          // another tab claimed it meanwhile
    this._wait = null;
    this._setAway(false);
    this.unit.hold(!!this.doc.hidden);            // (a claim that finishes in the background starts nothing)
    return true;
  }

  // the page goes: the tab that has the unit hands it on (to a focused tab)
  bye() {
    if (this.leader === this.id && !this.away) this.bus.postMessage({ t: "bye", id: this.id });
  }

  async _msg(m) {
    if (!m || m.id === this.id) return;
    if (m.t === "claim") {
      // two claims at once: the newer wins; ours newer: say so again (the other tab yields to it)
      const mine = this.leader === this.id && this.mine;
      if (mine && (m.at < mine.at || (m.at === mine.at && m.id < mine.id))) { this.bus.postMessage({ t: "claim", ...mine }); return; }
      this._gen++;
      if (this._wait && this._wait.poke) this._wait.poke();
      this._wait = null;
      this.leader = m.id; this.mine = null;
      const had = this.unit.busy();
      if (had) this.bus.postMessage({ t: "busy", id: this.id, to: m.id });
      this._setAway(true);
      await this.unit.yieldUnit();
      if (had) this.bus.postMessage({ t: "released", id: this.id, to: m.id });
    } else if ((m.t === "busy" || m.t === "released") && m.to === this.id && this._wait) {
      this._wait[m.t === "busy" ? "busy" : "released"].add(m.id);
      if (this._wait.poke) this._wait.poke();
    } else if (m.t === "bye" && m.id === this.leader) {
      this.leader = null;
      if (!this.off && !this.doc.hidden && this.doc.hasFocus()) this.claim();
    }
  }

  _setAway(on) {
    if (this.away === on) return;
    this.away = on;
    try { this.onChange(on, this.leader); } catch (e) { console.error(e); }
  }
  // ms, or sooner when a message comes for the claim in progress
  _sleep(ms, w) {
    return new Promise((res) => {
      const t = this._set(() => { if (w) w.poke = null; res(); }, Math.max(0, ms));
      if (w) w.poke = () => { this._clear(t); w.poke = null; res(); };
    });
  }
}
