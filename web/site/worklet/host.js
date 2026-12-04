// SPDX-License-Identifier: GPL-3.0-only
// The AudioWorklet host, "fm1-host" (web/engine/API.md section 3): it runs one engine in the audio thread, feeds it
// the panel and MIDI, renders one quantum per process(), and posts the screen, LEDs, MIDI out and the flash's
// changes to the page (at most 30 Hz, only on change).
//
// Engines: a worklet can't import() at run time, so the page adds each engine with a tiny module of its own
// (js/audio.js engineShim) that imports the engine's file statically and registers it here:
//     import * as E from "<engine.js>"; globalThis.FM1_ENGINES["native"] = E;
// The registry is the worklet's one global scope (an AudioContext has a single AudioWorkletGlobalScope).
//
// Live audio input (an .rfm1 cart with "ain1", API.md section 6): the page connects the visitor's input to this node's
// one input and sends {type: "ain", on, latency}; while on, each quantum of input goes to the engine's audioInput()
// before render() (a mono source as both channels; none connected: the engine renders silence for it), and publish()
// posts {type: "ainLevel", peak, latency} (the input's peak since the last one; the latency the cart was told). The
// state outlives a load (a reboot keeps input on); engines without audioIn() (native, emu, mock) never see it.
//
// The tap (Bluetooth audio, web/remote README "Bluetooth audio"): {type: "tap", on, n}: while on, the engine's sound
// as rendered (before the page's volume), mono ((L + R) / 2), goes to the page in chunks of n frames (1024: ~21 ms)
// as {type: "tap", pcm}, the buffer transferred; the page sends it back ({type: "tapBuf", pcm}) for a later chunk.
//
// Timed MIDI (the Ableton Move's sequencer, js/move-seq.js): {type: "midi", bytes, at} with `at` an absolute context
// frame (currentFrame's count) waits in a queue (TimedMidi) and goes to the engine's midiIn before the render of the
// quantum nearest to it (|error| <= half a quantum; a late one at once); no `at`: at once, as before. {cancel: true}
// on an untimed message: each note off in it drops the queued note ons of the same channel and note (a sequencer note
// ended early must not start again). {type: "midiCut"}: the queue's note offs at once, everything else in it dropped
// (the sequencer stopped). {type: "midiLog", on}: the delivered timed note ons logged ([at, frame] pairs), and
// {type: "midiLogTake"} posts {type: "midiLog", log, late, cut} (tests: web/site/tools/move-e2e.mjs measures with it).
// "midiOut" carries `frame`: the currentFrame of the quantum whose render made the bytes (the Move's sequencer
// follows the firmware's MIDI clock by it).

const ENGINES = (globalThis.FM1_ENGINES = globalThis.FM1_ENGINES || {});
export const registerEngine = (name, mod) => { ENGINES[name] = mod; };

const FRAME_EVERY_S = 1 / 30;

export class PanelMerge {   // the page's panel messages -> one setPanel per quantum (taps: down and up between two)
  constructor() {
    this.keys = 0; this.buttons = 0; this.master = 768; this.keyVel = new Uint8Array(27); this.keyLean = new Uint8Array(27); this.enc = new Int32Array(7);
    this.everKeys = 0; this.everButtons = 0; this.sentKeys = 0; this.sentButtons = 0; this.dirty = false;
  }
  add(p) {
    this.keys = p.keys >>> 0; this.buttons = p.buttons >>> 0;
    this.everKeys = (this.everKeys | this.keys) >>> 0; this.everButtons = (this.everButtons | this.buttons) >>> 0;
    if (typeof p.master === "number") this.master = p.master;
    if (p.keyVel) this.keyVel.set(p.keyVel.subarray ? p.keyVel.subarray(0, 27) : p.keyVel.slice(0, 27));
    if (p.keyLean) this.keyLean.set(p.keyLean.subarray ? p.keyLean.subarray(0, 27) : p.keyLean.slice(0, 27));
    if (p.enc) for (let i = 0; i < 7; i++) this.enc[i] += p.enc[i] | 0;
    this.dirty = true;
  }
  take() {
    const taps = { keys: (this.everKeys & ~this.keys & ~this.sentKeys) >>> 0, buttons: (this.everButtons & ~this.buttons & ~this.sentButtons) >>> 0 };
    const p = { keys: this.keys, buttons: this.buttons, enc: this.enc.slice(), master: this.master, keyVel: this.keyVel.slice(), keyLean: this.keyLean.slice() };
    if (taps.keys || taps.buttons) p.taps = taps;
    this.enc.fill(0);
    this.sentKeys = this.keys; this.sentButtons = this.buttons;
    this.everKeys = this.keys; this.everButtons = this.buttons;
    this.dirty = false;
    return p;
  }
}

// the live labels' message (API.md section 3): only when the engine's labels() epoch moves; none for an engine
// without labels() or at epoch 0, and {list: null} when it goes back to 0
export class LabelWatch {
  constructor() { this.seq = 0; }
  take(eng) {
    const lb = eng && typeof eng.labels === "function" ? eng.labels() : null, seq = lb ? lb.seq >>> 0 : 0;
    if (seq === this.seq) return null;
    this.seq = seq;
    return { type: "labels", seq, list: lb ? lb.list.slice() : null };
  }
}

// the timed MIDI queue (above): entries kept in order of `at` (equal ones in arrival order)
// a loop take's window peaks (the Move's Sampling waveform): over frames off..n of a quantum, the louder channel's peak
// in each window of r.win frames, 0..255 (full scale 255), into r.wins (up to its length until the next publish)
export function winPeaks(r, L, R, off, n) {
  let wp = r.wp, wf = r.wf;
  for (let i = off; i < n; i++) {
    const a = L[i] < 0 ? -L[i] : L[i], b = R[i] < 0 ? -R[i] : R[i], v = a > b ? a : b;
    if (v > wp) wp = v;
    if (++wf === r.win) {
      if (r.wn < r.wins.length) r.wins[r.wn++] = Math.round((wp > 1 ? 1 : wp) * 255);
      wp = 0; wf = 0;
    }
  }
  r.wp = wp; r.wf = wf;
}
export const TIMED_MAX = 8192;
const isOff = (b, i) => (b[i] & 0xf0) === 0x80 || ((b[i] & 0xf0) === 0x90 && b[i + 2] === 0);
export class TimedMidi {
  constructor() { this.q = []; this.log = null; this.late = 0; this.cuts = 0; }
  add(bytes, at, now) {
    if (this.q.length >= TIMED_MAX) this.q.shift();
    const q = this.q;
    let i = q.length;
    while (i > 0 && q[i - 1].at > at) i--;
    q.splice(i, 0, { at, bytes });
    if (at < now) this.late++;
  }
  // the entries due in the quantum [frame, frame + n): those nearer to it than to the next -> deliver(bytes, at)
  due(frame, n, deliver) {
    const q = this.q, edge = frame + n / 2;
    let k = 0;
    while (k < q.length && q[k].at < edge) {
      const e = q[k++];
      if (this.log && (e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0 && this.log.length < 20000) this.log.push(e.at, frame);
      deliver(e.bytes, e.at);
    }
    if (k) q.splice(0, k);
  }
  // an untimed note off: the queued note ons of that channel and note go
  cancel(bytes) {
    for (let i = 0; i + 2 < bytes.length; i++) {
      if (!isOff(bytes, i)) continue;
      const ch = bytes[i] & 15, note = bytes[i + 1];
      this.q = this.q.filter((e) => !((e.bytes[0] & 0xf0) === 0x90 && e.bytes[2] > 0 && (e.bytes[0] & 15) === ch && e.bytes[1] === note));
    }
  }
  // the sequencer stopped: its queued note offs now, the rest dropped
  cut(deliver) {
    const offs = this.q.filter((e) => isOff(e.bytes, 0));
    this.q = [];
    this.cuts++;
    for (const e of offs) deliver(e.bytes, e.at);
  }
  clear() { this.q = []; }
}

// the wall clock in ms (an AudioWorkletGlobalScope may have no performance object)
const clock = () => (globalThis.performance && typeof globalThis.performance.now === "function" ? globalThis.performance.now() : Date.now());
if (typeof AudioWorkletProcessor !== "undefined") {
  class Host extends AudioWorkletProcessor {
    constructor() {
      super();
      this.engine = null; this.loading = 0; this.panel = new PanelMerge();
      this.since = 0; this.seen = { screen: -1, leds: -1, flash: -1 }; this.labels = new LabelWatch(); this.haltSent = false;
      this.mon = null;   // the render load: { busy, frames, wall0 } (a report every half second: page js/cpu.js)
      this.rec = null; this.recFree = [];   // the recorder's take, and its spare chunk buffers (see recStart)
      this.ain = { on: false, latency: 0, peak: 0 };   // live audio input (above)
      this.tap = null; this.tapFree = [];   // the tap (above): { n, at, pcm }
      this.timed = new TimedMidi();          // timed MIDI (above)
      this.port.onmessage = (e) => this.onMessage(e.data);
    }
    post(m, transfer) { try { this.port.postMessage(m, transfer || []); } catch (_) { /* (the page went away) */ } }
    fail(where, e) { this.post({ type: "error", message: `${where}: ${(e && e.message) || e}` }); }
    async load(m) {
      const ticket = ++this.loading;
      this.recStop("engine");   // (the page ends a take before it loads: this is the backstop)
      this.drop();
      const mod = ENGINES[m.engine];
      if (!mod || typeof mod.createEngine !== "function") return this.fail("load", `no engine "${m.engine}" registered`);
      try {
        // (a Fantasy CFW's file requests go to the page, js/folder.js: engines/rfm1/engine.js FileApi)
        const options = { ...(m.options || {}), fsSend: (msg, transfer) => this.post(msg, transfer) };
        const eng = await mod.createEngine({ sampleRate, files: m.files || {}, flash: m.flash || null, options });
        if (ticket !== this.loading) { try { eng.dispose(); } catch (_) {} return; }
        this.engine = eng;
        this.seen = { screen: -1, leds: -1, flash: -1 };
        this.labels = new LabelWatch();
        this.haltSent = false;
        this.panel.dirty = true;
        this.mon = null;
        if (this.ain.on && typeof eng.audioIn === "function") eng.audioIn(true, this.ain.latency);
        this.post({ type: "info", engine: m.engine, engineVersion: mod.ENGINE && mod.ENGINE.version, ...eng.info() });
      } catch (e) { this.fail("load", e); }
    }
    drop() { if (this.engine) { try { this.engine.dispose(); } catch (_) {} this.engine = null; } }
    onMessage(m) {
      if (!m || !m.type) return;
      if (m.type === "load") return this.load(m);
      if (m.type === "unload") { this.loading++; this.recStop("engine"); this.drop(); this.timed.clear(); return; }
      if (m.type === "panel") return this.panel.add(m);
      // a wide-screen firmware's size (engine setScreen, "fb1"): one of its info().screens; the answer as "screenSize"
      if (m.type === "screenSize") {
        const e = this.engine, done = e && typeof e.setScreen === "function" ? e.setScreen(m.w | 0, m.h | 0) : 0;
        return this.post({ type: "screenSize", w: m.w | 0, h: m.h | 0, done });
      }
      if (m.type === "rec") return m.on ? this.recStart(m) : this.recStop("stop");
      if (m.type === "recStopAt") { if (this.rec) this.rec.stopAt = Math.max(0, +m.frame || 0); return; }
      if (m.type === "ain") {
        this.ain.on = !!m.on; this.ain.latency = +m.latency || 0; this.ain.peak = 0;
        if (this.engine && typeof this.engine.audioIn === "function") { try { this.engine.audioIn(this.ain.on, this.ain.latency); } catch (e) { this.fail("ain", e); } }
        return;
      }
      if (m.type === "tap") {
        const n = Math.max(128, Math.min(8192, m.n | 0 || 1024));
        this.tap = m.on ? { n, at: 0, pcm: this.tapFree.pop() || new Float32Array(n) } : null;
        if (this.tap && this.tap.pcm.length !== n) this.tap.pcm = new Float32Array(n);
        return;
      }
      if (m.type === "tapBuf") { if (m.pcm && this.tapFree.length < 4) this.tapFree.push(m.pcm); return; }
      if (m.type === "midi" && typeof m.at === "number" && m.at > currentFrame) {
        this.timed.add(m.bytes instanceof Uint8Array ? m.bytes : Uint8Array.from(m.bytes), m.at, currentFrame);
        return;
      }
      if (m.type === "midi" && m.cancel) this.timed.cancel(m.bytes);
      if (m.type === "midiCut") { this.timed.cut((b) => this.midiTo(b)); return; }
      if (m.type === "midiLog") { this.timed.log = m.on ? [] : null; this.timed.late = 0; return; }
      if (m.type === "midiLogTake") { const t = this.timed; this.post({ type: "midiLog", log: t.log ? t.log.slice() : [], late: t.late, cut: t.cuts }); return; }
      if (m.type === "recBuf") { if (this.rec && m.l && m.l.length === this.rec.n) this.recFree.push([m.l, m.r]); return; }
      if (!this.engine) return;
      try {
        if (m.type === "fsDone") { if (this.engine.fsDone) this.engine.fsDone(m); }
        else if (m.type === "fsChanged") { if (this.engine.fsChanged) this.engine.fsChanged(); }
        else if (m.type === "midi") this.engine.midiIn(m.bytes instanceof Uint8Array ? m.bytes : Uint8Array.from(m.bytes));
        else if (m.type === "flashReq") {
          const f = this.engine.flash(true);
          this.post({ type: "flash", seq: f.seq, bytes: f.bytes ? f.bytes.slice() : null, requested: true });
        }
      } catch (e) { this.fail(m.type, e); }
    }
    midiTo(bytes) { if (this.engine) { try { this.engine.midiIn(bytes); } catch (e) { this.fail("midi", e); } } }
    process(inputs, outputs) {
      const out = outputs[0], L = out[0], R = out[1] || out[0];
      const eng = this.engine;
      if (!eng) { if (L) L.fill(0); if (R) R.fill(0); return true; }
      try {
        if (this.panel.dirty) eng.setPanel(this.panel.take());
        if (this.timed.q.length) this.timed.due(currentFrame, L.length, (b) => eng.midiIn(b));
        if (this.ain.on && eng.audioInput) this.input(eng, inputs[0]);
        const t0 = clock();
        eng.render(L, R);
        if (this.rec) this.capture(L, R);   // (inside the measured time: the load reports include it)
        if (this.tap) this.tapTake(L, R);
        this.measure(clock(), t0, L.length);
        // the firmware's MIDI out every quantum, posted at once: a manager's reply (SysEx) waits ~3 ms, not a screen
        // frame, and the core's own out queue never has to hold more than a quantum's worth
        const mo = eng.midiOut();
        if (mo && mo.length) this.post({ type: "midiOut", bytes: Uint8Array.from(mo), frame: currentFrame });
        this.since += L.length / sampleRate;
        if (this.since >= FRAME_EVERY_S) { this.since = 0; this.publish(eng); }
      } catch (e) {
        this.fail("render", e);
        this.recStop("error");
        this.drop();
      }
      return true;
    }
    // a quantum of live input to the engine (before its render), and its peak for the page's meter
    input(eng, inp) {
      const l = inp && inp[0];
      if (!l || !l.length) return;
      const r = inp[1] || l;
      let pk = this.ain.peak;
      for (let i = 0; i < l.length; i++) { const a = l[i] < 0 ? -l[i] : l[i], b = r[i] < 0 ? -r[i] : r[i]; if (a > pk) pk = a; if (b > pk) pk = b; }
      this.ain.peak = pk;
      eng.audioInput(l, r);
    }
    // The recorder (page js/rec-ui.js, js/recorder.js): the exact PCM the engine rendered, before the page's volume,
    // copied into chunk buffers of m.n frames (about 0.25 s); a full chunk is posted with its buffers transferred, and
    // the page sends them back (recBuf) for the next one, so nothing is allocated while rendering (two spare pairs up
    // front; a missing one is made). The take starts at the next quantum and stops at m.max frames (the cap) or at a
    // stop, when the part-filled chunk goes as the final one. The meter: each channel's peak, with publish() (30 Hz).
    recStart(m) {
      if (this.rec) this.recStop("restart");
      const n = m.chunkFrames | 0;
      this.recFree = this.recFree.filter((p) => p[0].length === n);
      while (this.recFree.length < 2) this.recFree.push([new Float32Array(n), new Float32Array(n)]);
      const [l, r] = this.recFree.pop();
      this.rec = { id: m.id, n, max: m.maxFrames > 0 ? m.maxFrames : Infinity, frames: 0, at: 0, l, r, start: -1, pl: 0, pr: 0,
                   startAt: typeof m.startAt === "number" ? m.startAt : -1, stopAt: -1,
                   // a loop take (the Move's Sample): its peak over each ~16 ms window, 0..255, posted with recLevel
                   win: typeof m.startAt === "number" ? Math.max(1, Math.round(sampleRate * 0.016)) : 0, wp: 0, wf: 0,
                   wins: new Uint8Array(64), wn: 0 };
    }
    recChunk(final, reason) {
      const r = this.rec;
      this.post({ type: "recChunk", id: r.id, l: r.l, r: r.r, frames: r.at, total: r.frames, final, reason: reason || null,
                  startFrame: r.start, endFrame: r.start < 0 ? -1 : r.start + r.frames }, [r.l.buffer, r.r.buffer]);
      if (final) { this.rec = null; return; }
      const p = this.recFree.pop() || [new Float32Array(r.n), new Float32Array(r.n)];
      r.l = p[0]; r.r = p[1]; r.at = 0;
    }
    recStop(reason) { if (this.rec) this.recChunk(true, reason); }
    tapTake(L, R) {
      const t = this.tap;
      for (let i = 0; i < L.length; i++) {
        t.pcm[t.at++] = 0.5 * (L[i] + R[i]);
        if (t.at === t.n) {
          this.post({ type: "tap", pcm: t.pcm }, [t.pcm.buffer]);
          const b = this.tapFree.pop();
          t.pcm = b && b.length === t.n ? b : new Float32Array(t.n);
          t.at = 0;
        }
      }
    }
    // startAt / stopAt (the Move's loops): the take from / to those frames exactly, wherever they fall in a quantum
    capture(L, R) {
      const r = this.rec, f0 = currentFrame;
      let off = 0, n = L.length;
      if (r.startAt > f0) { if (r.startAt >= f0 + n) return; off = r.startAt - f0; }
      if (r.stopAt >= 0) { n = Math.min(n, r.stopAt - f0); if (n <= off) return this.recStop("loop"); }
      if (r.start < 0) r.start = f0 + off;
      let pl = r.pl, pr = r.pr;
      for (let i = off; i < n; i++) { const a = L[i] < 0 ? -L[i] : L[i], b = R[i] < 0 ? -R[i] : R[i]; if (a > pl) pl = a; if (b > pr) pr = b; }
      r.pl = pl; r.pr = pr;
      if (r.win) winPeaks(r, L, R, off, n);
      while (off < n) {
        const k = Math.min(n - off, r.n - r.at, r.max - r.frames);
        if (k === n) { r.l.set(L, r.at); r.r.set(R, r.at); }
        else { r.l.set(L.subarray(off, off + k), r.at); r.r.set(R.subarray(off, off + k), r.at); }
        r.at += k; r.frames += k; off += k;
        if (r.frames >= r.max) return this.recStop("cap");
        if (r.at === r.n) this.recChunk(false);
      }
      if (r.stopAt >= 0 && f0 + L.length >= r.stopAt) this.recStop("loop");
    }
    // the share of the audio time spent rendering, and how far the wall clock ran ahead of the audio clock (late
    // quanta: dropouts). A window whose wall time is over twice its audio time is a pause (a sleeping machine), not load.
    // peak: the busiest stretch of eight quanta (21 ms), its render time over its audio time (above 1: those quanta
    // were late unless the device's buffer hid it; eight, as the worklet's clock may tick in whole milliseconds);
    // p99Ms / maxMs the 99th-percentile and the slowest quantum; short the engine's own underruns (when it counts them).
    measure(t1, t0, n) {
      const m = this.mon || (this.mon = { busy: 0, frames: 0, wall0: t0, q: 0, g: 0, gn: 0, peak: 0 });
      const dt = t1 - t0;
      m.busy += dt; m.frames += n;
      if (!this.qt) this.qt = new Float32Array(512);
      if (m.q < this.qt.length) this.qt[m.q++] = dt;
      m.g += dt;
      if (++m.gn === 8) { m.peak = Math.max(m.peak, m.g / ((8000 * n) / sampleRate)); m.g = 0; m.gn = 0; }
      if (m.frames < sampleRate / 2) return;
      const audioMs = (m.frames / sampleRate) * 1000, wallMs = t1 - m.wall0;
      const q = this.qt.subarray(0, m.q).sort(), p99 = q[Math.min(q.length - 1, Math.floor(q.length * 0.99))];
      const st = typeof this.engine?._stats === "function" ? this.engine._stats() : null;
      const short = st && typeof st.short === "number" ? st.short : null;
      if (wallMs < 2 * audioMs) this.post({ type: "load", load: m.busy / audioMs, lateMs: Math.max(0, wallMs - audioMs - 20),
        peak: m.peak, p99Ms: p99, maxMs: q[q.length - 1], short });
      this.mon = { busy: 0, frames: 0, wall0: t1, q: 0, g: 0, gn: 0, peak: 0 };
    }
    publish(eng) {
      const rc = this.rec;
      if (rc && rc.start >= 0) {
        this.post({ type: "recLevel", id: rc.id, peak: [rc.pl, rc.pr], frames: rc.frames, ...(rc.win ? { wins: Array.from(rc.wins.subarray(0, rc.wn)) } : {}) });
        rc.pl = 0; rc.pr = 0; rc.wn = 0;
      }
      if (this.ain.on && typeof eng.audioInStats === "function") {
        const st = eng.audioInStats();
        this.post({ type: "ainLevel", peak: this.ain.peak, latency: st.latency, missing: st.missing });
        this.ain.peak = 0;
      }
      const s = eng.screen();
      if (s && s.seq !== this.seen.screen) {
        this.seen.screen = s.seq;
        const px = new Uint16Array(s.pixels);
        this.post({ type: "frame", seq: s.seq, pixels: px, width: s.width || 240, height: s.height || 240 }, [px.buffer]);
      }
      const l = eng.leds();
      if (l && l.seq !== this.seen.leds) {
        this.seen.leds = l.seq;
        this.post({ type: "leds", levels: Uint8Array.from(l.levels), playGreen: l.playGreen | 0 });
      }
      const lm = this.labels.take(eng);
      if (lm) this.post(lm);
      const f = eng.flash();
      if (f && f.seq !== this.seen.flash) {
        const first = this.seen.flash === -1;
        this.seen.flash = f.seq;
        if (!first) this.post({ type: "flash", seq: f.seq, bytes: null });
      }
      const h = eng.halted();
      if (h && !this.haltSent) { this.haltSent = true; this.post({ type: "halted", code: h }); }
    }
  }
  registerProcessor("fm1-host", Host);
}
