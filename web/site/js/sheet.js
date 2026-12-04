// SPDX-License-Identifier: GPL-3.0-only
// The settings sheet: FM1VST plugin/Sheet.cpp's Graphite sheet, as DOM. It slides in from the right over a dimmed
// scrim (180 ms, eased); a click on the scrim or Esc closes it. Pages:
//   main      FIRMWARE, SAVES, USE MY FM-1, USE MY OMX-27, USE MY ABLETON MOVE, PLAYING (volume, sound output, MIDI), RECORDING, LOOK, VIEW, ENGINE, ABOUT
//   firmware  the browser (js/fw-browser.js, the iOS app's firmware tiles): a search field, Favourites or All (the
//             hearts kept in this browser), one category or Fantasy CFW, a tile per firmware that runs natively (its
//             thumbnail, name, version; the loaded one outlined); the emulated ones (.fwsc) folded below as cards; Your
//             firmware (the visitor's .rfm1 files, kept in this browser: js/library.js) above them
//   about     the loaded firmware (author, licence, its source at the version that runs), the engine, the credits
// app (main.js) holds the state and the actions; the sheet re-renders its page on app.changed().
import { PRESETS, CUSTOM_NAME, CHOICE_ROLES, accentOf, onAccent, css, hex } from "./theme.js";
import { AUTOSAVE } from "./saves.js";
import { browse, browseSections, cardView, nativeOrigin, nameOf, siteRfm1, localRfm1, fantasyCfw, usesAin } from "./live.js";
import { RELEASES } from "./library.js";
import { MHZ_CHOICES, AUTO_START, DEVICE_RANGE, DUAL_CORE, inDeviceRange } from "./cpu.js";
import { SPEEDS, srcLabel } from "./midi-map.js";
import { MAX_DIM } from "./skin.js";
import { FwBrowser, standIn, FANTASY } from "./fw-browser.js";
import { Roulette, DICE_ICON } from "./roulette-ui.js";

// ---- icons: FM1VST Look::icon, 16 x 16 boxes
const ICON = {
  dots: '<circle cx="3.5" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="12.5" cy="8" r="1.5"/>',
  left: '<path d="M10 3.5 5.5 8 10 12.5"/>', right: '<path d="M6 3.5 10.5 8 6 12.5"/>', down: '<path d="M4 6l4 4 4-4"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>', search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.2 10.2 13.5 13.5"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>', info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v4"/><circle cx="8" cy="4.9" r=".4"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>', file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
};
export const icon = (name, cls = "ic") =>
  `<svg class="${cls}" viewBox="0 0 16 16" aria-hidden="true" fill="${name === "dots" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICON[name]}</svg>`;

// ---- a tiny DOM helper
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const heading = (text, extra) => h("h3", { class: "heading" }, text, extra || null);
const row = (label, sub, control, opts = {}) =>
  h("div", { class: "row" + (opts.disabled ? " disabled" : "") }, h("div", { class: "row-label" }, h("div", {}, label), sub ? h("div", { class: "row-sub" }, sub) : null), control);
function toggle(on, onChange, disabled) {
  return h("button", { class: "switch" + (on ? " on" : ""), role: "switch", "aria-checked": String(!!on), disabled, onclick: () => onChange(!on) }, h("span"));
}
function segmented(labels, sel, onPick, disabledSet = new Set()) {
  return h("div", { class: "seg", role: "radiogroup" }, labels.map((l, i) =>
    h("button", { class: i === sel ? "on" : "", role: "radio", "aria-checked": String(i === sel), disabled: disabledSet.has(i), onclick: () => onPick(i) }, l)));
}
function stepper(value, onStep) {
  return h("div", { class: "stepper" },
    h("button", { "aria-label": "less", onclick: () => onStep(-1), html: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9"/></svg>' }),
    h("span", {}, value),
    h("button", { "aria-label": "more", onclick: () => onStep(1), html: '<svg viewBox="0 0 16 16"><path d="M3.5 8h9M8 3.5v9"/></svg>' }));
}
// a Fantasy CFW (FM1VST docs/VIRTUAL-CARTS.md): an .rfm1 for RemoteFM1 hosts only
const fantasyTag = () => h("span", { class: "fantasy-badge", title: "Fantasy CFW: runs in RemoteFM1 only, not on an FM-1" }, "Fantasy CFW");
// an .rfm1 with live audio input ("ain1": js/ain-ui.js)
const ainTag = (e) => h("span", { class: "ain-badge", title: e.rfm1.ain === "needs" ? "Uses audio input (your microphone or audio interface): it needs it" : "Uses audio input (your microphone or audio interface) when you turn it on" }, "audio in");
const pill = (text, onclick, kind = "", extra = {}) => h("button", { class: "pill " + kind, onclick, ...extra }, text);
const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
// a learned encoder's modes, short (midi-map.js MODES)
const MODE_SHORT = [["abs", "absolute"], ["rel64", "rel. 64 ± n"], ["rel2c", "rel. 2's comp."], ["relsign", "rel. sign bit"]];

export class Sheet {
  constructor(app) {
    this.app = app;
    this.page = "main";
    this.search = "";
    this.cat = 0;
    this.inline = null;          // { kind: "saveas" | "rename" | "delete", rec }
    this.scrim = h("div", { class: "scrim", onclick: () => this.close() });
    this.head = h("header", { class: "sheet-head" });
    this.body = h("div", { class: "sheet-body" });
    this.el = h("aside", { class: "sheet", "aria-label": "Settings", "aria-hidden": "true", tabindex: "-1" }, this.head, this.body);
    document.body.append(this.scrim, this.el);
    this.remoteSlot = h("div", { class: "remote-slot" });
    this.omxSlot = h("div", { class: "remote-slot omx-slot" });   // (js/omx-link.js mountOmx fills it)
    this.moveSlot = h("div", { class: "remote-slot move-slot" }); // (js/move-link.js mountMove fills it)
  }
  get isOpen() { return this.el.classList.contains("open"); }
  open(page = "main") {
    this.show(page);
    this.el.classList.add("open"); this.scrim.classList.add("open");
    this.el.setAttribute("aria-hidden", "false");
    this.el.focus({ preventScroll: true });
    this.app.sheetChanged(true);
  }
  close() {
    this.el.classList.remove("open"); this.scrim.classList.remove("open");
    this.el.setAttribute("aria-hidden", "true");
    this.inline = null;
    this.app.sheetChanged(false);
  }
  show(page) {
    this.page = page;
    this.el.dataset.page = page;
    this.render();
    this.body.scrollTop = 0;
    if (page === "firmware") setTimeout(() => { const s = this.body.querySelector("input[type=search]"); if (s && matchMedia("(pointer: fine)").matches) s.focus(); }, 200);
  }
  render() {
    const a = this.app, st = a.state;
    const accent = accentOf(st.theme);
    this.el.style.setProperty("--accent", css(accent));
    this.el.style.setProperty("--on-accent", css(onAccent(accent)));
    this.el.style.setProperty("--accent-soft", css(accent, 0.12));
    // the header: the mark (main) or the page's title
    this.head.replaceChildren(
      this.page === "main"
        ? h("div", { class: "brand" }, h("span", { class: "mark" }), h("b", {}, "FM-1 Player"), h("span", { class: "ver" }, "RemoteFM1"))
        : h("div", { class: "brand" }, h("button", { class: "icon-btn", "aria-label": "Back", onclick: () => this.show("main"), html: icon("left") }),
            h("b", {}, this.page === "firmware" ? "Firmware" : "About")),
      h("div", { class: "head-btns" },
        // (the Firmware page) the dice brings firmware roulette up, or puts it away (js/roulette-ui.js)
        this.page === "firmware" ? h("button", { class: "icon-btn dice-btn" + (this.rlOpen ? " on" : ""), "aria-label": "Firmware roulette", "aria-pressed": String(!!this.rlOpen),
          title: "Firmware roulette: play one at random", html: DICE_ICON, onclick: () => { this.rlOpen = !this.rlOpen; this.render(); } }) : null,
        h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.close(), html: icon("close") })));
    const keep = this.page === this.lastPage ? this.body.scrollTop : 0;
    this.body.replaceChildren(...(this.page === "firmware" ? this.firmwarePage() : this.page === "about" ? this.aboutPage() : this.mainPage()).filter(Boolean));
    this.body.scrollTop = keep;
    this.lastPage = this.page;
  }

  // ================================================================ main ===
  mainPage() {
    const a = this.app, st = a.state, e = st.entry;
    const out = [];
    // FIRMWARE
    out.push(heading("Firmware"));
    out.push(h("button", { class: "fw-card", onclick: () => this.show("firmware") },
      h("span", { class: "led" }),
      h("span", { class: "fw-text" },
        h("span", { class: "fw-top" }, h("b", {}, e ? nameOf(e, st.wantEngine) : "No firmware"), h("span", { class: "muted" }, e ? a.versionOf(e, st.wantEngine) : ""), fantasyCfw(e) ? fantasyTag() : null, usesAin(e) ? ainTag(e) : null),
        h("span", { class: "fw-meta" + (st.engineState === "mock" ? " warn" : "") }, a.metaLine())),
      h("span", { class: "chev", html: icon("right") })));
    // a Fantasy CFW's RemoteFM1 folder (js/folder-ui.js)
    if (a.folderSection) out.push(...a.folderSection());
    // a cart's live audio input (js/ain-ui.js)
    if (a.ainSection) out.push(...a.ainSection());

    // SAVES
    out.push(heading("Saves"));
    out.push(...this.savesSection());

    // USE MY FM-1 (W4)
    out.push(heading("Use my FM-1"));
    out.push(this.remoteSection());

    // USE MY OMX-27 (js/omx-link.js)
    if (this.omxSlot.childNodes.length) { out.push(heading("Use my OMX-27")); out.push(this.omxSlot); }
    // USE MY ABLETON MOVE (js/move-link.js)
    if (this.moveSlot.childNodes.length) { out.push(heading("Use my Ableton Move")); out.push(this.moveSlot); }

    // PLAYING
    out.push(heading("Playing"));
    {
      const pct = Math.round(st.volume * 100), val = h("span", { class: "vol-val" }, `${pct}%`);
      const range = h("input", { type: "range", class: "vol", min: "0", max: "100", step: "1", value: String(pct), "aria-label": "Page volume",
        oninput: (ev) => { val.textContent = ev.target.value + "%"; a.setVolume(ev.target.value / 100, false); },
        onchange: (ev) => a.setVolume(ev.target.value / 100, true) });
      out.push(row("Volume", "this page's output; recordings keep the firmware's own level", h("div", { class: "vol-wrap" }, range, val)));
    }
    // where the sound goes: the system's output or the FM-1's USB audio (sound-out.js); Safari: a line on how
    if (a.soundOut) {
      const so = a.soundOut.view();
      out.push(row("Sound output", so.sub, so.support
        ? segmented(["System", "FM-1"], so.want === "fm1" ? 1 : 0, (i) => (i ? a.useFm1Out() : a.useSystemOut()), so.busy ? new Set([0, 1]) : undefined)
        : h("span", { class: "muted small" }, "System")));
    }
    out.push(row("Transpose", "octaves, for MIDI notes", stepper(String(st.transpose), (d) => a.set("transpose", Math.max(-3, Math.min(3, st.transpose + d))))));
    const m = a.midi;
    let midiCtl;
    if (!m.supported) midiCtl = h("span", { class: "muted small" }, "no Web MIDI here");
    else if (!m.access) midiCtl = pill("Enable MIDI", () => a.enableMidi());
    else {
      const sel = h("select", { class: "select", "aria-label": "MIDI input", onchange: (ev) => a.selectMidi(ev.target.value) },
        h("option", { value: "" }, "None"), h("option", { value: "*" }, "All inputs"),
        m.inputs().map((i) => h("option", { value: i.id }, i.name + (i.state === "disconnected" ? " (gone)" : ""))));
      sel.value = m.selected;
      midiCtl = sel;
    }
    out.push(row("MIDI input", m.error || (m.access ? `${m.inputs().length} found` : "a MIDI keyboard plays the keys"), midiCtl));
    out.push(row("MIDI notes play keys", null, toggle(st.notesPlayKeys, (v) => a.set("notesPlayKeys", v))));
    out.push(row("...and reach the firmware's MIDI in", null, toggle(st.reachFirmware, (v) => a.set("reachFirmware", v))));
    out.push(...this.midiMapRows());
    out.push(row("Firmware's button names", "the running firmware's own names on the buttons (the printed ones small beside them)", toggle(st.fwNames, (v) => a.set("fwNames", v))));
    out.push(row("Show computer-key hints", "the keyboard letters on the panel's keys and buttons", toggle(st.keyHints, (v) => a.set("keyHints", v))));
    out.push(h("p", { class: "note" }, "Keys: A S D F G H J K L ; ' ] white, W E T Y U O P black, 1 2 3 4 5 and F1-F4 the left block. Buttons: F5-F10 or C V B N M , and 7 8 9 0 - =. Z X octave. Page Up/Down pick a knob, arrows turn it. ` the screen view."));

    // RECORDING (js/rec-ui.js: the header's record button, Shift+R)
    out.push(heading("Recording"));
    out.push(row("WAV format", "PCM, stereo, at the sound card's rate", segmented(["24-bit", "16-bit"], st.recBits === 16 ? 1 : 0, (i) => a.set("recBits", i ? 16 : 24))));
    out.push(row("Count-in", "3 seconds before a take starts", toggle(st.recCountIn, (v) => a.set("recCountIn", v))));
    out.push(h("p", { class: "note" }, "The record button (or Shift+R) records the firmware's sound exactly as it renders, before this page's volume; the FM-1's MASTER knob counts. Takes stay in this page until you close it (up to 30 minutes each): save the ones to keep."));

    // LOOK
    // the app's five presets, then My theme: its five colours (theme.js derives the rest so it stays legible)
    out.push(heading("Look", h("span", { class: "heading-val" }, st.theme.name)));
    const custom = st.theme.name === CUSTOM_NAME;
    const swatch = (t, label, on, pick) => {
      const i = h("i"), d = h("span", { class: "dot" }, i), b = h("button", { class: "swatch" + (on ? " on" : ""), "aria-pressed": String(on), title: label, onclick: pick }, d, label);
      d.style.background = t.body; i.style.background = t.bed; b.style.setProperty("--led-c", t.led);
      return b;
    };
    out.push(h("div", { class: "swatches", role: "group", "aria-label": "Themes" },
      ...PRESETS.map((t) => swatch(t, t.name, t.name === st.theme.name, () => a.set("theme", t.name))),
      swatch(custom ? st.theme : { body: "conic-gradient(#EE7A3C 0 25%, #A8DCC8 0 50%, #C9AEE6 0 75%, #1E2230 0)", bed: "#2A251F", led: "#FFE6A8" }, "Mine", custom,
        () => a.set("customColor", ["body", st.theme.body]))));
    out.push(h("div", { class: "custom", role: "group", "aria-label": "My theme's colours" }, ...CHOICE_ROLES.map(([k, label]) => {
      const inp = h("input", { type: "color", value: st.theme[k].toLowerCase(), "aria-label": label });
      inp.addEventListener("change", () => a.set("customColor", [k, inp.value.toUpperCase()]));
      return h("label", {}, inp, h("span", {}, label), h("code", {}, st.theme[k]));
    })));
    out.push(h("p", { class: "note" }, custom ? "Your theme: the labels, the keys' edges and shadows follow the colours you pick." : "Change any colour to make it your own theme."));

    // BACKGROUND (js/skin.js): the visitor's image behind the faceplate, its dim, and whether a firmware's own skin shows
    out.push(heading("Background"));
    {
      const has = !!st.userSkin, now = a.skinNow();
      const fileIn = h("input", { type: "file", accept: "image/*", hidden: true, class: "skin-file",
        onchange: (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) a.setBackground(f); } });
      out.push(row("Background image", has ? "your image, behind the FM-1 for every firmware" : "a picture of yours behind the FM-1",
        h("div", { class: "skin-ctl" }, fileIn, h("button", { class: "pill", onclick: () => fileIn.click() }, has ? "Change..." : "Choose..."))));
      if (has) {
        out.push(row("Remove background image", null, h("button", { class: "pill ghost skin-remove", onclick: () => a.removeBackground() }, "Remove")));
        const pct = Math.round(st.skinDim * 100), val = h("span", { class: "vol-val" }, `${pct}%`);
        const range = h("input", { type: "range", class: "vol skin-dim", min: "0", max: String(Math.round(MAX_DIM * 100)), step: "1", value: String(pct), "aria-label": "Dim the background image",
          oninput: (ev) => { val.textContent = ev.target.value + "%"; a.setSkinDim(ev.target.value / 100, false); },
          onchange: (ev) => a.setSkinDim(ev.target.value / 100, true) });
        out.push(row("Dim", "the faceplate's colour over the image, so the labels stay readable", h("div", { class: "vol-wrap" }, range, val)));
      }
      out.push(row("Firmware skins", "a firmware's own background and colours", toggle(st.firmwareSkins, (v) => a.set("firmwareSkins", v))));
      if (st.skinFailed) out.push(h("p", { class: "note warn" }, "That image couldn't be read. Try another one."));
      if (now.firmware) out.push(h("p", { class: "note" }, `${st.entry ? st.entry.name : "This firmware"} comes with its own skin, shown while it plays${now.skin.theme ? ", in its own colours" : ""}.`));
      out.push(h("p", { class: "note" }, "A firmware that comes with its own skin shows it while it plays. Turn off Firmware skins to keep your background and theme for every firmware. The image stays in this browser."));
    }

    // VIEW
    out.push(heading("View"));
    out.push(row("Show", null, segmented(["Device", "Screen"], st.view === "screen" ? 1 : 0, (i) => a.set("view", i ? "screen" : "device"))));
    out.push(row("Screen protector", "the FM-1's film over the display: drag its red tab across the screen to peel it off (wide layouts)", toggle(st.screenProtector, (v) => a.set("screenProtector", v))));

    // ENGINE
    out.push(heading("Engine"));
    if (e) {
      const both = e.engines.length > 1;
      const shown = st.engine === "mock" ? st.wantEngine : st.engine;
      if (localRfm1(e)) {
        out.push(row("Runs on", `your .rfm1 file ${e.rfm1.fileName}, the firmware's own code in WebAssembly`, h("span", { class: "muted small" }, "Native (.rfm1)")));
      } else if (siteRfm1(e)) {
        // this site's .rfm1 (FIZZ); on the Hub too: its package, emulated
        const sub = `this site's .rfm1 build of ${e.name} ${e.rfm1.version}, the firmware's own code in WebAssembly`;
        out.push(row("Runs on", both ? `${sub}; the Hub has ${e.version}` : sub, both
          ? segmented(["Native (.rfm1)", "Emulated"], shown === "rfm1" ? 0 : 1, (i) => a.setEngine(i ? "emu" : "rfm1"))
          : h("span", { class: "muted small" }, "Native (.rfm1)")));
      } else if (both && e.nativeBehind) {
        // two versions: the Hub's latest (emulated, the default) and FM1VST's older core (native), one per line
        out.push(row("Runs on", `the Hub has ${e.version}; the native core is ${e.native.version}`, null));
        out.push(h("div", { class: "seg stack", role: "radiogroup" }, [["emu", "Emulated", e.version, "latest"], ["native", "Native", e.native.version, "older, faster"]].map(([k, label, v, why]) =>
          h("button", { class: shown === k ? "on" : "", role: "radio", "aria-checked": String(shown === k), onclick: () => a.setEngine(k) }, `${label} ${v}`, h("small", {}, `(${why})`)))));
      } else {
        out.push(row("Runs on", both ? null : e.nativeGated ? "native build not public: " + e.nativeGated : e.native ? "native only (no longer on the Hub)" : "emulated only",
          segmented(["Native", "Emulated"], shown === "native" ? 0 : 1, (i) => a.setEngine(i ? "emu" : "native"),
            new Set(both ? [] : e.native ? [1] : [0]))));
      }
      // the native build: FM1VST's core or the author's own (and, where both exist, which runs and why)
      if (e.native && (shown === "native" || e.nativeAlt)) out.push(this.nativeRow(e));
      // the emulated CPU clock (emu only), one for every emulated firmware: Auto, slower clocks, the device's range
      if (shown === "emu") {
        const c = st.mhzChoice;
        const sub = c === "auto" && st.mhzPending ? `Auto: ${st.mhz} MHz for now; steps down to ${st.mhzPending.mhz} MHz when the take ends`
          : c === "auto" ? (st.mhz === AUTO_START ? `Auto: ${AUTO_START} MHz, the FM-1's own range; lower if this computer can't keep up` : `Auto: stepped down to ${st.mhz} MHz for this computer`)
          : inDeviceRange(c) ? `${c} MHz, the FM-1's own range` : `${c} MHz, under the FM-1's clock: lighter, may run slow`;
        out.push(row("Emulated CPU", sub, null));
        out.push(h("div", { class: "seg wide", role: "radiogroup", "aria-label": "Emulated CPU clock" }, MHZ_CHOICES.map((m) =>
          h("button", { class: (m === c ? "on" : "") + (inDeviceRange(m) ? " dev" : ""), role: "radio", "aria-checked": String(m === c),
            title: m === "auto" ? `${AUTO_START} MHz, stepping down if this computer can't keep up` : inDeviceRange(m) ? "the FM-1's own range" : "under the FM-1's clock",
            onclick: () => a.setMhz(m) }, m === "auto" ? "Auto" : `${m}`))));
        out.push(h("div", { class: "mhz-scale" }, h("span", { class: "slow" }, "lighter"), h("span", { class: "dev" }, "the FM-1")));
        out.push(h("p", { class: "note" }, `MHz, for every emulated firmware. The FM-1 runs at about ${DEVICE_RANGE[0]}-${DEVICE_RANGE[1]} MHz; a lower clock is lighter for this computer, and a heavy firmware may run slow at it. A change restarts the firmware from its running flash.`));
      }
    }

    // ABOUT
    out.push(heading("About"));
    out.push(h("button", { class: "fw-card slim", onclick: () => this.show("about") },
      h("span", { class: "ic-wrap", html: icon("info") }),
      h("span", { class: "fw-text" }, h("span", { class: "fw-top" }, h("b", {}, e ? `${e.name} and credits` : "Credits")),
        h("span", { class: "fw-meta" }, e ? `${e.author}${e.license ? " · " + e.license : ""}` : "")),
      h("span", { class: "chev", html: icon("right") })));
    if (e) out.push(this.sourceLines(true));
    out.push(h("div", { class: "links" }, h("a", { href: a.installerUrl }, "Install RemoteFM1 on your FM-1"), " · ",
      h("a", { href: "native/" }, "Firmware authors: publish a native build"), " · ",
      link("https://github.com/Quixotic7/RemoteFM1", "RemoteFM1 (this site) on GitHub")));
    return out;
  }
  // MIDI learn: the Learn pill, the mappings (one line each: the mode for an encoder's CC, a remove), the knob speed
  midiMapRows() {
    const a = this.app, maps = a.midiMap.list(), out = [];
    out.push(row("Knobs from MIDI", maps.length ? `${maps.length} learned` : "your controller's knobs, pots and buttons on the panel",
      pill("Learn", () => a.learnStart(), "primary learn-pill", { disabled: !a.midi.supported, title: "Pick a knob or button, then move a control on your MIDI device" })));
    if (!maps.length) return out;
    out.push(h("ul", { class: "map-list", "aria-label": "MIDI mappings" }, maps.map((mp) => {
      let mode = null;
      if (mp.mode) {
        mode = h("select", { class: "select", "aria-label": `${mp.target}: how CC values turn it`, onchange: (ev) => a.setMapMode(mp.src, ev.target.value) },
          MODE_SHORT.map(([k, label]) => h("option", { value: k }, label)));
        mode.value = mp.mode;
      }
      return h("li", { class: "map-row", "data-src": mp.src },
        h("span", { class: "map-what" }, h("b", {}, mp.target), " ← ", h("span", { class: "map-src" }, srcLabel(mp.src))), mode,
        h("button", { class: "map-x", "aria-label": `Remove ${mp.target} ← ${srcLabel(mp.src)}`, title: "Remove", html: icon("close"), onclick: () => a.removeMap(mp.src) }));
    })));
    out.push(h("div", { class: "map-foot" }, pill("Clear all", () => a.clearMap(), "ghost")));
    const sp = a.state.knobSpeed;
    out.push(row("Knob speed", "detents per CC step, for learned knobs", segmented(["½×", "1×", "2×"], SPEEDS.indexOf(sp), (i) => a.set("knobSpeed", SPEEDS[i]))));
    return out;
  }
  // which native build a firmware has: "native · built by the author" with its commit and build log, or FM1VST's core;
  // where both exist, the other one and why this one runs (live.js preferNative)
  nativeRow(e) {
    const n = e.native, o = nativeOrigin(e), short = (c) => String(c || "").slice(0, 7);
    const bits = [];
    if (n.by === "author") {
      bits.push(`${n.version} from ${n.tag || "a release"}, commit `, link(`${String(n.repo).replace(/\/$/, "")}/tree/${n.commit}`, short(n.commit)));
      if (n.buildLog) bits.push(" · ", link(n.buildLog, "build log"));
      bits.push(" · ", h("a", { href: "native/" }, "how"));
    } else bits.push(`FM1VST's core ${n.version}`);
    if (e.nativeAlt) bits.push(h("br"), h("small", { class: "muted" }, e.nativeAlt.by === "author" ? `Also: the author's own build ${e.nativeAlt.version}. ` : `Also: FM1VST's core ${e.nativeAlt.version}. `, `${e.nativeWhy[0].toUpperCase()}${e.nativeWhy.slice(1)}.`));
    return row("Native build", h("span", { class: "native-by" }, h("b", {}, o.short), h("br"), ...bits), null);
  }
  // the running firmware's source at the version that runs (the header's link), and a native core's FM1VST glue
  sourceLines(compact) {
    const a = this.app, e = a.state.entry, s = a.sourceNow();
    const short = (r, kind) => kind === "commit" ? r.slice(0, 7) : r;
    const srcLink = s ? h("a", { class: "src-inline", href: s.url, target: "_blank", rel: "noopener", title: s.title },
      `${s.repo}${s.ref ? " @ " + short(s.ref, s.refKind) : ""} ↗`) : h("span", { class: "muted" }, "no public source (a package from your computer)");
    const glue = s && s.glue ? link(s.glue.url, s.glue.label || `FM1VST ${s.glue.path}`) : null;
    if (!compact) return [srcLink, glue];
    return h("div", { class: "src-lines" },
      h("div", {}, h("span", { class: "muted" }, `${e.name}'s source: `), srcLink),
      glue ? h("div", {}, h("span", { class: "muted" }, "built with FM1VST's glue: "), glue) : null);
  }

  savesSection() {
    const a = this.app, st = a.state, saves = st.saves || [];
    const out = [];
    // a save of an older version, offered once (main.js offerCarry)
    if (st.carryOffer) out.push(h("div", { class: "carry" }, a.carryText(st.carryOffer),
      h("div", { class: "pills two" }, pill("Bring it", () => a.answerCarry(true), "primary"), pill("Start fresh", () => a.answerCarry(false), "ghost"))));
    const mine = saves.filter((r) => r.engine === st.engine && r.version === a.versionOf(st.entry, st.engine));
    const named = mine.filter((r) => r.name !== AUTOSAVE);
    const sel = named.find((r) => r.name === st.selectedSave) || null;
    const auto = mine.find((r) => r.name === AUTOSAVE);
    // the nav: ‹ name ›
    const names = named.map((r) => r.name);
    const i = sel ? names.indexOf(sel.name) : -1;
    const step = (d) => { if (!names.length) return; const j = ((i < 0 ? (d > 0 ? -1 : 0) : i) + d + names.length) % names.length; a.loadSave(named[j]); };
    const picker = h("select", { class: "nav-select", "aria-label": "Saves", onchange: (ev) => { const r = named.find((x) => x.name === ev.target.value); if (r) a.loadSave(r); } },
      h("option", { value: "" }, auto ? "Autosave (running)" : "Clean memory"), names.map((n) => h("option", { value: n }, n)));
    picker.value = sel ? sel.name : "";
    out.push(h("div", { class: "nav" },
      h("button", { class: "nav-arrow", "aria-label": "Previous save", onclick: () => step(-1), html: icon("left") }),
      h("div", { class: "nav-mid" }, picker, h("span", { class: "nav-chev", html: icon("down") })),
      h("button", { class: "nav-arrow", "aria-label": "Next save", onclick: () => step(1), html: icon("right") })));
    // inline: Save as / Rename (a name), Delete (confirm)
    if (this.inline && (this.inline.kind === "saveas" || this.inline.kind === "rename")) {
      const input = h("input", { class: "text", type: "text", maxlength: "40", placeholder: "Name", value: this.inline.kind === "rename" && sel ? sel.name : "" });
      const ok = async () => {
        const n = input.value.trim();
        if (!n || n === AUTOSAVE) return input.focus();
        const kind = this.inline.kind;
        this.inline = null;
        if (kind === "saveas") await a.saveAs(n); else if (sel) await a.renameSave(sel, n);
      };
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") ok(); });
      out.push(h("div", { class: "inline" }, input, pill(this.inline.kind === "saveas" ? "Save" : "Rename", ok, "primary"), pill("Cancel", () => { this.inline = null; this.render(); }, "ghost")));
      setTimeout(() => input.focus(), 0);
    } else if (this.inline && this.inline.kind === "delete" && sel) {
      out.push(h("div", { class: "inline" }, h("span", { class: "grow" }, `Delete "${sel.name}"?`),
        pill("Delete", async () => { this.inline = null; await a.deleteSave(sel); }, "danger-fill"), pill("Cancel", () => { this.inline = null; this.render(); }, "ghost")));
    }
    const fileIn = h("input", { type: "file", accept: ".json,.bin,.fm1save,application/json,application/octet-stream", hidden: true,
      onchange: (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) a.importSaves(f); } });
    out.push(h("div", { class: "pills" },
      pill("Save", () => a.saveOver(sel), "", { disabled: !sel || !st.running, title: sel ? `Write the running flash over "${sel.name}"` : "Pick a save first" }),
      pill("Save as", () => { this.inline = { kind: "saveas" }; this.render(); }, "", { disabled: !st.running }),
      pill("Rename", () => { this.inline = { kind: "rename" }; this.render(); }, "", { disabled: !sel }),
      pill("Delete", () => { this.inline = { kind: "delete" }; this.render(); }, "danger", { disabled: !sel }),
      pill("Export...", () => a.exportSaves(), "", { disabled: !saves.length, title: "A backup file of every save of this firmware" }),
      pill("Import...", () => fileIn.click()), fileIn));
    out.push(h("p", { class: "note" }, auto
      ? `The firmware's flash is kept in this browser as it changes (${new Date(auto.saved).toLocaleString()}). A save is a copy you keep; picking one restarts the firmware from it.`
      : "The firmware's flash is kept in this browser as it changes. A save is a copy you keep; picking one restarts the firmware from it."));
    // Reset firmware...: asked inline (as the iPhone app's Firmware page), a copy offered first
    if (st.engine !== "mock") {
      if (this.inline && this.inline.kind === "reset") {
        const name = a.nameOf(st.entry, st.wantEngine);
        const go = (keep) => async () => { this.inline = null; this.render(); await a.resetFirmware(keep); };
        out.push(h("div", { class: "ask" },
          h("p", {}, `Start ${name} with a clean memory, as if newly installed? Your saves stay as they are.`),
          h("div", { class: "pills two" },
            pill("Save a copy and reset", go(true), "primary", { disabled: !st.running && !auto, title: "Keep the current memory as a save first" }),
            pill("Reset", go(false), "danger-fill"),
            pill("Cancel", () => { this.inline = null; this.render(); }, "ghost"))));
      } else {
        out.push(h("div", { class: "pills" }, pill("Reset firmware...", () => { this.inline = { kind: "reset" }; this.render(); }, "danger",
          { disabled: !st.running && !auto, title: "Start the firmware with a clean memory (your saves stay)" })));
      }
    }
    return out;
  }

  remoteSection() {
    // W4 mounts into remoteSlot (kept across renders); until then, the stub
    const a = this.app;
    if (!a.remoteMounted) {
      this.remoteSlot.replaceChildren(
        h("p", { class: "row-sub", style: { margin: "0 0 10px" } }, "Play this firmware from your own FM-1: its keys, knobs and screen, the sound here. The FM-1 needs RemoteFM1."),
        h("div", { class: "pills two" },
          pill("Connect my FM-1", null, "", { disabled: true, title: "Coming soon" }),
          h("a", { class: "pill", href: a.installerUrl }, "Install RemoteFM1")),
        h("p", { class: "remote-status muted small" }, a.remoteStatus || "Coming soon."));
    }
    return this.remoteSlot;
  }

  // ============================================================ firmware ===
  firmwarePage() {
    const a = this.app, cat = a.catalog;
    const lib = a.library || [];
    // the catalog's native firmwares as tiles (js/fw-browser.js; kept across renders, so its thumbnails stay drawn)
    if (!this.fwb) this.fwb = new FwBrowser({
      key: "fm1player.fwbrowser", favourites: true, fantasy: true,
      categories: cat.categories, items: () => this.fwItems(),
      onPick: (it) => { a.openFirmware(it.id, it.engine); this.close(); },
      onFav: (it) => { this.toggleFav(it.id); this.fwb.refresh(); },
      label: () => "Opens it here (it runs natively)",
      empty: "No firmware matches",
      extra: () => [h("label", { class: "card file fb-file", title: "An .rfm1 firmware (it runs natively and stays in this browser), or a package to emulate (for example M-VAVE's FM-1.fwsc). Or drop the file on the page." },
        h("span", { class: "card-top" }, h("b", {}, "Open a file..."), h("span", { class: "card-ver", html: icon("file") })),
        h("span", { class: "card-meta" }, ".rfm1 native · .fwsc emulated"),
        h("input", { type: "file", accept: ".rfm1,.fwsc", hidden: true, onchange: (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) { a.openLocalFile(f); this.close(); } } }))],
    });
    this.fwb.refresh();
    // firmware roulette (the dice in the header brings it up): the tiles' firmwares, narrowed by the browser's chips
    if (this.rlOpen && !this.rl) {
      this.rl = new Roulette({
        items: () => this.fwItems(),
        downloaded: () => this.downloadedItems(),
        current: () => { const e = a.state.entry; return !e ? null : e.local && e.rfm1 ? "rfm1:" + e.rfm1.sha256 : e.id; },
        filters: () => ({ fav: this.fwb.scopeNow() === "fav", cat: this.fwb.filters.cat, fantasyName: FANTASY }),
        play: (it) => a.rouletteOpen(it),
        image: (it) => this.fwb.images.get(it.id) || it.image || null,
        stand: (it) => standIn(it.id || it.name),
      });
      this.fwb.el.addEventListener("click", (ev) => { if (ev.target.closest(".fb-chip") && this.rl) this.rl.chips(); });
    }
    if (this.rlOpen) this.rl.refresh();
    const fill = () => {
      const q = this.fwb.filters.q.trim(), secs = browseSections(cat.firmwares, { cat: "All", q });
      // the emulated ones (.fwsc) below, folded: open while searching, or with no native match
      emuGrid.replaceChildren(...secs.emulated.map((f) => this.emuCard(f)));
      emuCount.textContent = String(secs.emulated.length);
      emuSec.hidden = !secs.emulated.length;
      if (q || !secs.native.length) emuSec.open = true;
      // Your firmware: the visitor's .rfm1 files (the search applies; the chips don't)
      const ql = q.toLowerCase();
      const libList = lib.filter((f) => !ql || [f.name, f.author, f.id, f.rfm1.fileName].some((x) => x && String(x).toLowerCase().includes(ql)));
      mine.replaceChildren(...libList.map((f) => this.libCard(f)));
      if (lib.length && !libList.length) mine.append(h("p", { class: "empty" }, "None matches"));
    };
    const emuGrid = h("div", { class: "cards emu-only" }), emuCount = h("span", { class: "heading-val" });
    const emuSec = h("details", { class: "emu-section" }, h("summary", { class: "heading", title: "Every firmware's .fwsc package (often the Hub's newer release), started emulated" }, "Emulated (.fwsc) ", emuCount), emuGrid);
    const mineHead = h("h3", { class: "heading mine-head" }, "Your firmware", h("span", { class: "heading-val" }, `${lib.length} in this browser · `, link(RELEASES, "Get more ↗")));
    const mine = h("div", { class: "cards mine" });
    // (the search narrows Your firmware and the emulated ones too)
    if (this.fwbSearch !== this.fwb.search) { this.fwbSearch = this.fwb.search; this.fwb.search.addEventListener("input", () => this.fwbFill && this.fwbFill()); }
    this.fwbFill = fill;
    fill();
    return [this.rlOpen ? this.rl.el : null, lib.length ? mineHead : null, lib.length ? mine : null, lib.length ? h("h3", { class: "heading" }, "Catalog") : null, this.fwb.el, emuSec,
      h("div", { class: "links get-rfm1" }, link(RELEASES, "Get .rfm1 firmwares ↗"), h("span", { class: "muted small" }, " download one, then open it here (or drop it on the page)")),
      h("p", { class: "note" }, "From ", link(cat.hub, "the FM-1 Firmware Hub"), ` (${cat.live ? "live, " : "as of "}${cat.hubUpdated || "snapshot"}), thumbnails from `, link("https://github.com/Quixotic7/RemoteFM1FW/tree/main/catalog", "RemoteFM1FW's catalog"), `. The tiles run natively, compiled from FM1VST's cores, built by their authors or built here as an .rfm1 (`, h("a", { href: "native/" }, "how to publish yours"), `; the Hub's newer release, where there is one, is under Emulated); every firmware also runs emulated on `,
        link(cat.credits.fm1emu.source, "fm1-emu"), ", its package fetched from where the Hub points (RemoteFM1's from this site).")];
  }
  // the browser's items: the catalog's native firmwares (a tap starts native, or the .rfm1)
  fwItems() {
    const a = this.app, favs = this.favs();
    return browseSections(this.app.catalog.firmwares, { cat: "All", q: "" }).native.map((f) => {
      const v = cardView(f, "native"), runsEmu = v.engine ? v.engine === "emu" : f.defaultEngine === "emu";
      const note = [v.note, runsEmu && DUAL_CORE.has(f.id) ? "CPU-heavy" : null, usesAin(f) ? "audio in" : null,
        f.native && f.native.by === "author" ? "by its author" : null].filter(Boolean).join(" · ");
      return { id: f.id, name: f.name, version: v.version, engine: v.engine, author: f.author, tag: f.tag, desc: f.what, ain: (f.rfm1 && f.rfm1.ain) || null,
        categories: f.categories, fantasy: fantasyCfw(f), fav: favs.has(f.id), current: a.isCurrent(f), image: f.image || null, note };
    });
  }
  // roulette's Downloaded: the tiles' firmwares played in this browser (an autosave) and the visitor's .rfm1 files
  async downloadedItems() {
    const a = this.app, played = await a.playedIds(), favs = this.favs();
    const tiles = this.fwItems().filter((f) => played.has(f.id));
    const mine = (a.library || []).map((e) => ({ key: "rfm1:" + e.rfm1.sha256, sha: e.rfm1.sha256, id: e.id, name: e.name, version: e.version,
      categories: e.categories, fantasy: fantasyCfw(e), ain: e.rfm1.ain || null, fav: favs.has(e.id) }));
    return [...tiles, ...mine];
  }
  // the favourites (this browser's: localStorage)
  favs() { try { return new Set(JSON.parse(localStorage.getItem("fm1player.favourites") || "[]")); } catch (_) { return new Set(); } }
  toggleFav(id) {
    const f = this.favs();
    if (f.has(id)) f.delete(id); else f.add(id);
    try { localStorage.setItem("fm1player.favourites", JSON.stringify([...f])); } catch (_) {}
  }
  // an emulated firmware (.fwsc): a card
  emuCard(f) {
    const a = this.app, v = cardView(f, "emu"), meta = f.blurb || `${f.tag} · ${f.author}`;
    const tags = [fantasyCfw(f) ? fantasyTag() : null, usesAin(f) ? ainTag(f) : null].filter(Boolean);
    const heavy = DUAL_CORE.has(f.id);
    return h("button", { class: "card" + (f.badge ? " badged" : "") + (a.isCurrent(f) ? " current" : ""), title: `${f.name} ${v.version}\n${f.what || ""}`,
      "data-id": f.id, onclick: () => { a.openFirmware(f.id, "emu"); this.close(); } },
      h("span", { class: "card-top" }, h("b", {}, f.name), f.badge ? h("span", { class: "card-tag" }, f.badge) : null, h("span", { class: "card-ver" }, v.version)),
      heavy ? h("span", { class: "card-meta split" }, ...tags, h("span", { class: "card-meta-text" }, meta), h("span", { class: "card-note heavy", title: "Runs both of the FM-1's cores: heavy to emulate" }, "CPU-heavy"))
        : tags.length ? h("span", { class: "card-meta split" }, ...tags, h("span", { class: "card-meta-text" }, meta))
        : h("span", { class: "card-meta" }, meta));
  }

  // one of the visitor's .rfm1 files: a card that opens it, and a remove button (confirmed inline)
  libCard(f) {
    const a = this.app, sha = f.rfm1.sha256, asking = this.inline && this.inline.kind === "rmfw" && this.inline.sha === sha;
    if (asking) return h("div", { class: "card mine-ask" },
      h("span", { class: "card-top" }, h("b", {}, `Remove ${f.name}?`)),
      h("span", { class: "card-meta" }, "its saves stay"),
      h("span", { class: "pills two" }, pill("Remove", async () => { this.inline = null; await a.removeRfm1(sha); }, "danger-fill"),
        pill("Keep", () => { this.inline = null; this.render(); }, "ghost")));
    return h("div", { class: "card-wrap" },
      h("button", { class: "card" + (a.isCurrent(f) ? " current" : ""), title: `${f.name} ${f.version}\n${f.rfm1.fileName} (${Math.round(f.rfm1.size / 1024)} KiB), ${f.license || "no licence given"}`,
        "data-sha": sha, onclick: () => { a.openRfm1(sha); this.close(); } },
        h("span", { class: "card-top" }, h("b", {}, f.name), h("span", { class: "card-ver" }, f.version)),
        h("span", { class: "card-meta split" }, fantasyCfw(f) ? fantasyTag() : null, usesAin(f) ? ainTag(f) : null, h("span", { class: "card-meta-text" }, `.rfm1 · ${f.author}`)),
        h("span", { class: "card-badge", title: "Runs natively (WebAssembly), from your .rfm1 file" })),
      h("button", { class: "card-x", "aria-label": `Remove ${f.name} ${f.version} from this browser`, title: "Remove from this browser",
        html: icon("close"), onclick: () => { this.inline = { kind: "rmfw", sha }; this.render(); } }));
  }

  // =============================================================== about ===
  aboutPage() {
    const a = this.app, st = a.state, e = st.entry, cat = a.catalog, info = st.info || {};
    const out = [];
    const kv = (k, v) => h("div", { class: "kv" }, h("span", { class: "k" }, k), h("span", { class: "v" }, v));
    const shown = st.engine === "mock" ? st.wantEngine : st.engine;
    if (e) {
      out.push(heading(e.name, fantasyCfw(e) ? fantasyTag() : null));
      out.push(h("p", { class: "about-what" }, e.what || ""));
      if (fantasyCfw(e)) out.push(kv("Runs", "in RemoteFM1 only, not on an FM-1"));
      const ain = (e.rfm1 && e.rfm1.ain) || (shown === "rfm1" && info.ain) || null;
      if (ain) out.push(kv("Audio input", ain === "needs" ? "uses audio input: it needs it (Settings > Audio input)" : "uses audio input when you turn it on (Settings > Audio input)"));
      out.push(kv("Version", a.versionOf(e, shown) + (shown === "native" && e.native.version !== e.version ? ` (the Hub's: ${e.version})` : "")));
      out.push(kv("Author", e.authorFull || e.author));
      out.push(kv("Licence", e.license || info.license || "see its source"));
      const [srcLink, glue] = this.sourceLines(false);
      out.push(kv("Source", srcLink));
      if (glue) out.push(kv("Glue", h("span", {}, "built with FM1VST's glue: ", glue)));
      if (e.release) out.push(kv("Release", link(e.release, "release page")));
      if (e.play) out.push(kv("Its own page", link(e.play, e.play.replace(/^https?:\/\//, ""))));
      const rf = e.rfm1 && (localRfm1(e) || shown === "rfm1");
      if (rf) out.push(kv("File", `${e.rfm1.fileName}, ${Math.round(e.rfm1.size / 1024)} KiB · SHA-256 ${e.rfm1.sha256.slice(0, 16)}...${siteRfm1(e) ? " (this site's)" : ""}`));
      if (rf && e.rfm1.builtBy) out.push(kv("Built by", e.rfm1.builtBy));
      if (info.credits && st.engine !== "mock") out.push(h("pre", { class: "credits" }, String(info.credits)));
      // an .rfm1's licence texts (its rfm1.license.<n> sections; the first line names each)
      if (e.rfm1 && st.engine === "rfm1" && Array.isArray(info.licenseTexts) && info.licenseTexts.length)
        out.push(h("div", { class: "lic-list" }, info.licenseTexts.map((t) => h("details", { class: "lic" },
          h("summary", {}, String(t).split("\n").find((l) => l.trim()) || "Licence"), h("pre", { class: "credits" }, String(t))))));
      out.push(heading("Engine"));
      out.push(h("p", { class: "note" }, a.engineNote()));
      if (shown === "emu")
        out.push(h("p", { class: "note" }, "Emulated by ", link(cat.credits.fm1emu.source, "fm1-emu"), ` by ${cat.credits.fm1emu.author} (${cat.credits.fm1emu.license}): the FM-1's chip, so the firmware's own package runs unchanged. ${e.emu && e.emu.from === "site" ? "The package is this site's own, the one its installer writes." : "The package comes from where the FM-1 Firmware Hub points; this site hosts no firmware but its own."}`));
      if (shown === "rfm1" && siteRfm1(e))
        out.push(h("p", { class: "note" }, "An .rfm1 file is a firmware's host build compiled to WebAssembly, the format RemoteFM1 for iOS runs. This one is this site's: built from ", e.name, "'s release with ",
          link(cat.credits.fm1vst.source, "FM1VST"), "'s fm1_add_rfm1 (", link("https://github.com/Quixotic7/RemoteFM1/tree/main/tools/rfm1", "RemoteFM1's tools/rfm1"),
          "), so its source is the firmware's at the commit above, with the glue and the one change for WebAssembly named in its credits; the licence texts it carries are above."));
      else if (shown === "rfm1")
        out.push(h("p", { class: "note" }, "An .rfm1 file is a firmware's host build (", link(cat.credits.fm1vst.source, "FM1VST"), "'s core of it) compiled to WebAssembly, the format RemoteFM1 for iOS runs. This site checked the file (its manifest, imports, exports and memory) and runs it as it runs the native cores; the file came from your computer, not from this site. ",
          link(RELEASES, "Get .rfm1 firmwares"), "."));
      else if (shown === "native" && e.native && e.native.by === "author")
        out.push(h("p", { class: "note" }, "Built by the author: their release workflow compiled this firmware to WebAssembly on ", link(cat.credits.fm1vst.source, "FM1VST"),
          `'s glue and signed it (RemoteFM1's fm1-native workflow, a GitHub attestation); this site checked the signature, the module and a test run before publishing it. `,
          e.native.buildLog ? link(e.native.buildLog, "The build log") : "", e.native.buildLog ? ". " : "", h("a", { href: "native/" }, "Native builds by authors"), "."));
      else if (shown === "native")
        out.push(h("p", { class: "note" }, "Built from ", link(cat.credits.fm1vst.source, "FM1VST"), "'s core of this firmware (GPL-3.0), compiled to WebAssembly from the firmware's own source."));
    }
    out.push(heading("Credits and notices"));
    out.push(h("ul", { class: "credit-list" },
      h("li", {}, "The faceplate and the look: ", link("https://github.com/Quixotic7/RemoteFM1IOS", "RemoteFM1 for iOS"), "'s design; the panel's input after ", link(cat.credits.fm1vst.source, "FM1VST"), " (GPL-3.0) and ChoralRoot FM-1's emulator."),
      h("li", {}, "Firmware catalog: ", link(cat.hub, "the FM-1 Firmware Hub"), ". Every firmware belongs to its author; see each one's licence."),
      h("li", {}, link(cat.credits.fm1emu.source, "fm1-emu"), ` by ${cat.credits.fm1emu.author}, MIT: the emulated engine.`),
      h("li", {}, "Chakra Petch, DM Sans, Unbounded and DM Mono, SIL Open Font License 1.1 (", h("a", { href: "fonts/OFL-chakrapetch.txt" }, "Chakra Petch"), ", ",
        h("a", { href: "fonts/OFL-dmsans.txt" }, "DM Sans"), ", ", h("a", { href: "fonts/OFL-unbounded.txt" }, "Unbounded"), ", ", h("a", { href: "fonts/OFL-dmmono.txt" }, "DM Mono"), ")."),
      h("li", {}, "This site: ", link("https://github.com/Quixotic7/RemoteFM1", "RemoteFM1"), ", GPL-3.0-only."),
      h("li", {}, "\"M-VAVE\" and \"FM-1\" belong to their owners. Not made or endorsed by M-VAVE.")));
    return out;
  }
}
export { hex };
