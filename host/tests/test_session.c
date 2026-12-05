/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* The session against scripted fake units (fake.c), on a simulated millisecond clock: discovery among other
 * firmwares, frames and flow control, LEDs and keepalive, panel events and PANEL_R repair, shadow reset (a reboot),
 * keepalive loss (a deaf unit), a lost FRAME_ACK, a decode error, stop, transports; Bluetooth MIDI's pacing on a
 * slow link that loses what overflows the unit's input; Bluetooth's whole screen changes (HOLD): a moving source
 * shows only screens that were submitted, an older unit gets no HOLD, a stall, the option turned off mid-change; a
 * slow link that is not Bluetooth (cfg.slow_link: the Ableton Move's USB-A) paced the same way; the Wi-Fi build over
 * TCP (RFM_LINK_TCP): a session, the screen unpaced, the panel's events as PANEL_EV, reconnects. */
#include <stdlib.h>
#include <string.h>

#include "check.h"
#include "frames.h"
#include "rfm/fake.h"
#include "rfm/session.h"

#define MAXF 4

typedef struct h h_t;
typedef struct {
    h_t *h;
    int fake, kind, id;
} hl_t;

struct h {
    rfm_session_t *s;
    rfm_fake_t *f[MAXF];
    int nf;
    hl_t links[2 * MAXF];
    int nl;
    uint32_t now, max_in_flight, rescans, states[8];
    rfm_event_t ev[256];
    uint32_t nev;
    uint8_t mi[1024];                                   /* MIDI_IN bytes delivered (the TRS jack) */
    uint32_t nmi, mi_calls;
    int verbose;
    uint32_t stall_until;                               /* TCP: the unit's bytes held back until then (a stall) */
};

static int w(void *ctx, const uint8_t *p, uint32_t n)
{
    hl_t *l = (hl_t *)ctx;
    if (l->kind == RFM_LINK_SX)
        rfm_fake_rx_sx(l->h->f[l->fake], p, n, l->h->now);
    else if (l->kind == RFM_LINK_TCP && l->id < 0)
        return 0;                                       /* (a TCP link not connected: nothing arrives) */
    else
        rfm_fake_rx_bk(l->h->f[l->fake], p, n, l->h->now);
    return 0;
}
static void cb_event(void *ctx, const rfm_event_t *e)
{
    h_t *h = (h_t *)ctx;
    if (h->nev < 256)
        h->ev[h->nev++] = *e;
}
static void cb_state(void *ctx, int st, const char *why)
{
    h_t *h = (h_t *)ctx;
    h->states[st]++;
    if (h->verbose)
        printf("  %6u ms  %s (%s)\n", h->now, rfm_session_state_name(st), why);
}
static void cb_midi_in(void *ctx, const uint8_t *m, uint32_t n)
{
    h_t *h = (h_t *)ctx;
    h->mi_calls++;
    while (n-- && h->nmi < sizeof h->mi)
        h->mi[h->nmi++] = *m++;
}
static void cb_rescan(void *ctx) { ((h_t *)ctx)->rescans++; }
static void cb_log(void *ctx, const char *m)
{
    h_t *h = (h_t *)ctx;
    if (h->verbose)
        printf("  %6u ms  %s\n", h->now, m);
}

static void add_fake(h_t *h, const rfm_fake_cfg_t *fc)
{
    int k = h->nf++;
    h->f[k] = rfm_fake_new(fc);
    h->links[h->nl].h = h;
    h->links[h->nl].fake = k;
    h->links[h->nl].kind = RFM_LINK_SX;
    h->links[h->nl].id = rfm_session_add_link(h->s, RFM_LINK_SX, w, &h->links[h->nl], "midi");
    h->nl++;
    if (fc->has_bulk) {
        h->links[h->nl].h = h;
        h->links[h->nl].fake = k;
        h->links[h->nl].kind = RFM_LINK_BK;
        h->links[h->nl].id = rfm_session_add_link(h->s, RFM_LINK_BK, w, &h->links[h->nl], "bulk");
        h->nl++;
    }
}

static void setup(h_t *h, const rfm_session_cfg_t *sc)
{
    rfm_session_cb_t cb;
    memset(h, 0, sizeof *h);
    memset(&cb, 0, sizeof cb);
    h->verbose = getenv("RFM_VERBOSE") != NULL;
    cb.ctx = h;
    cb.event = cb_event;
    cb.state = cb_state;
    cb.rescan = cb_rescan;
    cb.log = cb_log;
    cb.midi_in = cb_midi_in;
    h->s = rfm_session_new(sc, &cb);
    h->now = 1000;
}

static void teardown(h_t *h)
{
    int i;
    for (i = 0; i < h->nf; i++)
        rfm_fake_free(h->f[i]);
    rfm_session_free(h->s);
}

static void step(h_t *h, uint32_t ms)
{
    static uint8_t buf[300000];
    while (ms--) {
        int i;
        rfm_session_stats_t st;
        h->now++;
        for (i = 0; i < h->nl; i++) {
            hl_t *l = &h->links[i];
            uint32_t n;
            rfm_fake_poll(h->f[l->fake], h->now);
            if (l->id < 0 || (l->kind == RFM_LINK_TCP && (int32_t)(h->now - h->stall_until) < 0))
                continue;                               /* (a TCP link not connected, or stalled) */
            n = l->kind == RFM_LINK_SX ? rfm_fake_take_sx(h->f[l->fake], buf, sizeof buf)
                                       : rfm_fake_take_bk(h->f[l->fake], buf, sizeof buf);
            if (n)
                rfm_session_rx(h->s, l->id, buf, n, h->now);
        }
        rfm_session_poll(h->s, h->now);
        rfm_session_stats(h->s, &st);
        if (st.in_flight > h->max_in_flight)
            h->max_in_flight = st.in_flight;
    }
}

static int shadow_is(const rfm_fake_t *f, const uint16_t *img) { return !memcmp(rfm_fake_shadow(f), img, FR_N * 2); }

static int run_until_converged(h_t *h, rfm_fake_t *f, const uint16_t *img, uint32_t max_ms)
{
    uint32_t t;
    for (t = 0; t < max_ms; t += 10) {
        rfm_session_stats_t st;
        step(h, 10);
        rfm_session_stats(h->s, &st);
        if (rfm_session_state(h->s) == RFM_S_ACTIVE && rfm_fake_session(f) && !st.pending && !st.in_flight &&
            shadow_is(f, img))
            return 1;
    }
    return 0;
}

static void default_fake(rfm_fake_cfg_t *c) { rfm_fake_cfg_default(c); }

/* discovery among a silent firmware, the M0 bench (proto 1) and the unit; bulk chosen for frames */
static void test_discovery_and_frames(void)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_fake_stats_t fs;
    rfm_session_stats_t st;
    rfm_leds_t leds;
    rfm_fake_t *unit;
    uint32_t t;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    fc.silent = 1;
    fc.has_bulk = 0;
    add_fake(&h, &fc);                                  /* stock / ChoralRoot: ignores HELLO */
    default_fake(&fc);
    fc.name = "RemoteFM1-M0";
    fc.proto = 1;
    add_fake(&h, &fc);                                  /* the M0 bench: answers, but it is not v2 */
    default_fake(&fc);
    fc.bk_rate_bps = 830000;
    fc.sx_rate_bps = 300000;
    add_fake(&h, &fc);                                  /* the unit */
    unit = h.f[2];
    step(&h, 50);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    CHECK(rfm_session_link_kind(h.s, rfm_session_frame_link(h.s)) == RFM_LINK_BK);
    CHECK(rfm_session_frame_link(h.s) == h.links[4].id && rfm_session_midi_link(h.s) == h.links[3].id);
    CHECK(rfm_session_budget(h.s) == 40000u);
    CHECK(rfm_fake_session(unit) == 2 && rfm_fake_session(h.f[1]) == 0);
    /* a UI, animated for 3 s at 20 Hz, then still */
    memset(&leds, 0, sizeof leds);
    for (t = 0; t < 60; t++) {
        fr_ui(img, t);
        rfm_session_set_frame(h.s, img);
        leds.lit[t % 11] = (uint8_t)t;
        rfm_session_set_leds(h.s, &leds);
        step(&h, 50);
    }
    CHECK(run_until_converged(&h, unit, img, 1000));
    CHECK(rfm_leds_equal(rfm_fake_leds(unit), &leds));
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(unit, &fs);
    CHECKF(st.frames >= 55 && st.acks == st.frames, "frames %u acks %u", st.frames, st.acks);
    CHECK(fs.decode_errs == 0 && fs.frames == st.frames && h.max_in_flight <= 2);
    CHECK(fs.bk_msgs > 0 && fs.tiles_msgs > 0);
    CHECK(st.decode_errs == 0 && st.ack_timeouts == 0 && st.shadow_resets == 0);
    /* idle for 10 s: LEDs at 1 Hz keep the session alive */
    {
        uint32_t leds_before = st.leds_sent;
        step(&h, 10000);
        rfm_session_stats(h.s, &st);
        rfm_fake_stats(unit, &fs);
        CHECKF(st.leds_sent - leds_before >= 9 && st.leds_sent - leds_before <= 12, "%u LEDS in 10 s",
               st.leds_sent - leds_before);
        CHECK(fs.keepalive_expired == 0 && rfm_fake_session(unit) == 2 && rfm_session_state(h.s) == RFM_S_ACTIVE);
        CHECK(st.panel_r >= 19);                        /* every 500 ms */
    }
    /* stop: SESSION 0, ACK */
    rfm_session_stop(h.s, h.now);
    step(&h, 20);
    CHECK(rfm_session_state(h.s) == RFM_S_STOPPED && rfm_fake_session(unit) == 0);
    teardown(&h);
}

/* SysEx only (transport MIDI) at the measured rate: flow control holds 2 frames, the screen catches up */
static void test_sysex_flow(void)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    uint32_t t, seed = 3;
    rfm_session_cfg_default(&sc);
    sc.transport = RFM_T_MIDI;
    setup(&h, &sc);
    default_fake(&fc);
    fc.sx_rate_bps = 300000;
    add_fake(&h, &fc);
    step(&h, 30);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_session_link_kind(h.s, rfm_session_frame_link(h.s)) ==
                                                       RFM_LINK_SX);
    CHECK(rfm_session_budget(h.s) == 14000u);
    rfm_session_stats(h.s, &st);
    CHECK(st.ble == 0 && st.wire_cap == 0 && st.frame_ms == 50u);    /* USB MIDI (sxq 960): as before */
    for (t = 0; t < 40; t++) {                          /* full-screen noise: over budget every frame */
        fr_noise(img, &seed);
        rfm_session_set_frame(h.s, img);
        step(&h, 50);
    }
    rfm_session_stats(h.s, &st);
    CHECK(st.pending > 0);
    CHECK(run_until_converged(&h, h.f[0], img, 3000));
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(h.f[0], &fs);
    CHECKF(h.max_in_flight == 2 && fs.bk_msgs <= 1 /* HELLO */ && fs.decode_errs == 0 && st.ack_timeouts == 0,
           "in flight %u, bulk msgs %u, decode errors %u, ack timeouts %u", h.max_in_flight, fs.bk_msgs,
           fs.decode_errs, st.ack_timeouts);
    CHECKF(st.ack_ms_max >= 40, "ACK latency max %u ms: the simulated wire should show", st.ack_ms_max);
    CHECKF(st.hold == 0 && st.held == 0 && fs.held_frames == 0, "USB: hold %u, held %u / %u", st.hold, st.held,
           fs.held_frames);                             /* (the fake has RFM_CAP_HOLD: USB never holds) */
    CHECK(!memcmp(rfm_fake_panel(h.f[0]), rfm_fake_shadow(h.f[0]), FR_N * 2));
    teardown(&h);
}

/* panel events, a dropped Note On repaired by PANEL_R */
static void test_panel_events(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_fake_t *u;
    uint32_t i;
    int got_key = 0, got_btn = 0, got_enc = 0, got_master = 0, repaired = 0;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    add_fake(&h, &fc);
    u = h.f[0];
    step(&h, 30);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    step(&h, 600);
    h.nev = 0;
    rfm_fake_key(u, 5, 1);
    rfm_fake_button(u, 9, 1);
    rfm_fake_enc(u, 3, -2);
    rfm_fake_master(u, 777);
    step(&h, 2);
    for (i = 0; i < h.nev; i++) {
        const rfm_event_t *e = &h.ev[i];
        got_key |= e->type == RFM_EV_KEY && e->index == 5 && e->value == 1 && e->source == RFM_EVS_MIDI;
        got_btn |= e->type == RFM_EV_BUTTON && e->index == 9 && e->value == 1;
        got_enc |= e->type == RFM_EV_ENC && e->index == 3 && e->value == -2;
        got_master |= e->type == RFM_EV_MASTER && e->value == 777;
    }
    CHECK(got_key && got_btn && got_enc && got_master);
    h.nev = 0;
    rfm_fake_drop_midi(u, 1);
    rfm_fake_key(u, 5, 0);                              /* the Note Off is lost on the way */
    step(&h, 600);
    for (i = 0; i < h.nev; i++)
        repaired |= h.ev[i].type == RFM_EV_KEY && h.ev[i].index == 5 && h.ev[i].value == 0 &&
                    h.ev[i].source == RFM_EVS_RESYNC;
    CHECK(repaired && !(rfm_session_panel(h.s)->keys & (1u << 5)));
    h.nev = 0;
    rfm_fake_drop_midi(u, 1);
    rfm_fake_enc(u, 0, 3);                              /* lost detents */
    step(&h, 600);
    CHECK(h.nev == 1 && h.ev[0].type == RFM_EV_ENC && h.ev[0].index == 0 && h.ev[0].value == 3 &&
          h.ev[0].source == RFM_EVS_RESYNC);
    teardown(&h);
}

/* TOUCH (0.3.1, RFM_CAP_TOUCH): asked after the SESSION ACK; key downs carry their velocity, RFM_EV_PRESS the
 * pressure (back to 0 at the release); turned off at once; asked again after a reboot and after a lost TOUCH
 * (PANEL_R's flags); a unit without the cap is never sent it and its 100 is "none given" */
static void touch_evs(h_t *h, int *key_vel, int *press, int *press0)
{
    uint32_t i;
    *key_vel = *press = *press0 = -1;
    for (i = 0; i < h->nev; i++) {
        const rfm_event_t *e = &h->ev[i];
        if (e->type == RFM_EV_KEY && e->index == 5 && e->value == 1)
            *key_vel = e->vel;
        if (e->type == RFM_EV_PRESS && e->index == 5 && e->value)
            *press = e->value;
        if (e->type == RFM_EV_PRESS && e->index == 5 && !e->value)
            *press0 = 1;
    }
}
static void test_touch(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_fake_t *u;
    int kv, pr, p0;
    rfm_session_cfg_default(&sc);
    CHECK(sc.key_touch == (RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS));
    setup(&h, &sc);
    default_fake(&fc);
    add_fake(&h, &fc);
    u = h.f[0];
    step(&h, 30);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && (rfm_session_hello(h.s)->caps & RFM_CAP_TOUCH));
    step(&h, 600);
    CHECK((rfm_fake_touch(u) & 0xFFu) == 3u && (rfm_fake_touch(u) >> 8) == 1u);
    rfm_session_stats(h.s, &st);
    CHECK(st.touch == 3u && st.touch_sent == 1u && rfm_session_panel(h.s)->touch == 3u);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 1, 77);
    rfm_fake_press(u, 5, 40);
    step(&h, 2);
    touch_evs(&h, &kv, &pr, &p0);
    CHECK(kv == 77 && pr == 40 && p0 < 0);
    CHECK(rfm_session_panel(h.s)->key_vel[5] == 77 && rfm_session_panel(h.s)->key_press[5] == 40);
    CHECK(rfm_panel_lean(rfm_session_panel(h.s), 5) == 31u);
    rfm_fake_press(u, 5, 127);
    step(&h, 2);
    CHECK(rfm_panel_lean(rfm_session_panel(h.s), 5) == 100u);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 0, 0);
    step(&h, 2);
    touch_evs(&h, &kv, &pr, &p0);
    CHECK(p0 == 1 && rfm_session_panel(h.s)->key_press[5] == 0);
    /* off: the unit back to 100 and no AF, the host's events "none given" */
    rfm_session_set_key_touch(h.s, 0);
    step(&h, 5);
    CHECK((rfm_fake_touch(u) & 0xFFu) == 0u && rfm_session_panel(h.s)->touch == 0u);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 1, 77);
    rfm_fake_press(u, 5, 40);
    step(&h, 2);
    touch_evs(&h, &kv, &pr, &p0);
    CHECK(kv == 0 && pr < 0);
    rfm_fake_key_vel(u, 5, 0, 0);
    /* velocity only, through a reboot: asked again in the new session */
    rfm_session_set_key_touch(h.s, RFM_TOUCH_F_VEL);
    step(&h, 5);
    CHECK((rfm_fake_touch(u) & 0xFFu) == 1u);
    rfm_fake_reboot(u);
    step(&h, 3000);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && (rfm_fake_touch(u) & 0xFFu) == 1u);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 1, 12);
    rfm_fake_press(u, 5, 40);
    step(&h, 2);
    touch_evs(&h, &kv, &pr, &p0);
    CHECK(kv == 12 && pr < 0);
    rfm_fake_key_vel(u, 5, 0, 0);
    /* a TOUCH lost on the way: PANEL_R says otherwise, asked again */
    rfm_fake_deaf(u, 1);
    rfm_session_set_key_touch(h.s, RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS);
    step(&h, 5);
    rfm_fake_deaf(u, 0);
    CHECK((rfm_fake_touch(u) & 0xFFu) == 1u);
    step(&h, 1200);
    CHECK((rfm_fake_touch(u) & 0xFFu) == 3u && rfm_session_panel(h.s)->touch == 3u);
    teardown(&h);

    /* a unit before 0.3.1: never sent TOUCH, its velocity 100 reported as none given */
    setup(&h, &sc);
    default_fake(&fc);
    fc.touch = 0;
    add_fake(&h, &fc);
    u = h.f[0];
    step(&h, 630);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && !(rfm_session_hello(h.s)->caps & RFM_CAP_TOUCH));
    rfm_session_stats(h.s, &st);
    CHECK(st.touch_sent == 0u && st.touch == 0u && (rfm_fake_touch(u) >> 8) == 0u);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 1, 77);
    step(&h, 2);
    touch_evs(&h, &kv, &pr, &p0);
    CHECK(kv == 0);
    teardown(&h);
}

/* the TRS jack's MIDI (MIDI_IN, RFM_CAP_MIDI_IN): delivered in order, only in a session, over SysEx and bulk;
 * a long burst split into messages of whole MIDI messages; malformed bodies counted, never delivered */
static void test_midi_in(int bulk)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    static const uint8_t m[] = {0x90, 60, 100, 0xC0, 5, 0xF8, 0xB0, 7, 127, 0xE0, 0, 64, 0xD0, 33, 0xFA};
    uint8_t burst[150];
    uint32_t i;
    rfm_session_cfg_default(&sc);
    sc.transport = bulk ? RFM_T_BULK : RFM_T_MIDI;
    setup(&h, &sc);
    default_fake(&fc);
    fc.has_bulk = bulk;
    add_fake(&h, &fc);
    rfm_fake_trs(h.f[0], m, sizeof m);                  /* no session yet: nothing */
    step(&h, 30);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    CHECK(rfm_session_hello(h.s)->caps & RFM_CAP_MIDI_IN);
    CHECK(h.nmi == 0);
    rfm_fake_trs(h.f[0], m, sizeof m);
    step(&h, 5);
    CHECK(h.nmi == sizeof m && !memcmp(h.mi, m, sizeof m) && h.mi_calls == 1);
    for (i = 0; i < 50; i++) {
        burst[3 * i] = 0x91;
        burst[3 * i + 1] = (uint8_t)i;
        burst[3 * i + 2] = 64;
    }
    h.nmi = h.mi_calls = 0;
    rfm_fake_trs(h.f[0], burst, sizeof burst);
    step(&h, 5);
    CHECK(h.nmi == sizeof burst && !memcmp(h.mi, burst, sizeof burst) && h.mi_calls == 3);
    rfm_session_stats(h.s, &st);
    CHECK(st.midi_in == 4 && st.midi_in_bytes == sizeof m + sizeof burst && st.midi_in_bad == 0);
    CHECK(rfm_parse_midi_in(m, sizeof m) == 0 && rfm_parse_midi_in(m, 2) == -1 && rfm_parse_midi_in(m + 1, 2) == -1);
    CHECK(rfm_parse_midi_in(burst, 66) == -1);          /* longer than RFM_MIDI_IN_MAX */
    {
        static const uint8_t sx[] = {0xF0, 1, 0xF7}, bad[] = {0x90, 0x80, 1};
        CHECK(rfm_parse_midi_in(sx, 3) == -1 && rfm_parse_midi_in(bad, 3) == -1 && rfm_midi_msg_len(0xF2) == 0);
    }
    teardown(&h);
}

/* faults: a reboot mid-animation, a reboot while idle, a deaf unit (keepalive loss), a lost ACK, a decode error;
 * once with a unit that draws and acknowledges TILES outside a session (the FRAME_ACK after a reboot says shadow
 * reset), once with one that ignores them (only the PANEL_R heartbeat and the ACK timeout tell) */
static void test_faults(int tiles_outside)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_fake_t *u;
    rfm_session_stats_t st, st0;
    rfm_fake_stats_t fs;
    rfm_leds_t leds;
    uint32_t t;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    fc.bk_rate_bps = 830000;
    fc.tiles_outside_session = tiles_outside;
    add_fake(&h, &fc);
    u = h.f[0];
    memset(&leds, 0, sizeof leds);
    leds.lit[2] = 0x1E;
    leds.flags = RFM_LEDS_F_PLAY_GREEN;
    rfm_session_set_leds(h.s, &leds);
    fr_ui(img, 0);
    rfm_session_set_frame(h.s, img);
    CHECK(run_until_converged(&h, u, img, 1000));

    /* 1. reboot during an animation */
    rfm_session_stats(h.s, &st0);
    for (t = 1; t < 20; t++) {
        fr_ui(img, t);
        rfm_session_set_frame(h.s, img);
        if (t == 8)
            rfm_fake_reboot(u);
        step(&h, 50);
    }
    CHECK(run_until_converged(&h, u, img, 4000));
    rfm_session_stats(h.s, &st);
    CHECKF(st.sessions == st0.sessions + 1, "sessions %u -> %u", st0.sessions, st.sessions);
    if (tiles_outside)
        CHECKF(st.shadow_resets == st0.shadow_resets + 1, "shadow resets %u", st.shadow_resets);
    CHECK(rfm_leds_equal(rfm_fake_leds(u), &leds));

    /* 2. reboot while idle (no frame to acknowledge): the heartbeat stops -> a new session */
    step(&h, 500);
    rfm_session_stats(h.s, &st0);
    rfm_fake_reboot(u);
    step(&h, 2500);
    CHECK(run_until_converged(&h, u, img, 2000));
    rfm_session_stats(h.s, &st);
    CHECKF(st.sessions == st0.sessions + 1 && st.lost == st0.lost + 1, "sessions %u lost %u", st.sessions,
           st.lost);
    CHECK(rfm_leds_equal(rfm_fake_leds(u), &leds));

    /* 3. keepalive loss: the unit hears nothing for 4 s (it ends the session after 3 s), then hears again */
    rfm_session_stats(h.s, &st0);
    rfm_fake_deaf(u, 1);
    for (t = 0; t < 80; t++) {
        fr_ui(img, 100 + t);
        rfm_session_set_frame(h.s, img);
        step(&h, 50);
    }
    rfm_fake_deaf(u, 0);
    rfm_fake_stats(u, &fs);
    CHECK(fs.keepalive_expired == 1);
    CHECK(run_until_converged(&h, u, img, 6000));
    rfm_session_stats(h.s, &st);
    CHECKF(st.sessions == st0.sessions + 1, "sessions %u -> %u", st0.sessions, st.sessions);
    CHECK(rfm_leds_equal(rfm_fake_leds(u), &leds));

    /* 4. a lost FRAME_ACK: timed out, the whole screen resent */
    rfm_session_stats(h.s, &st0);
    rfm_fake_drop_acks(u, 1);
    fr_ui(img, 300);
    rfm_session_set_frame(h.s, img);
    CHECK(run_until_converged(&h, u, img, 3000));
    rfm_session_stats(h.s, &st);
    CHECK(st.ack_timeouts == st0.ack_timeouts + 1);

    /* 5. a decode error: the screen resent */
    rfm_session_stats(h.s, &st0);
    rfm_fake_decode_error(u);
    fr_ui(img, 301);
    rfm_session_set_frame(h.s, img);
    CHECK(run_until_converged(&h, u, img, 2000));
    rfm_session_stats(h.s, &st);
    CHECK(st.decode_errs == st0.decode_errs + 1);
    CHECK(rfm_leds_equal(rfm_fake_leds(u), &leds));
    CHECK(h.max_in_flight <= 2);
    teardown(&h);
}

/* transport BULK with a unit without bulk: nothing found, rescans; and a unit that never answers */
static void test_not_found(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_cfg_default(&sc);
    sc.transport = RFM_T_BULK;
    setup(&h, &sc);
    default_fake(&fc);
    fc.has_bulk = 0;
    add_fake(&h, &fc);
    step(&h, 3500);
    CHECK(rfm_session_state(h.s) == RFM_S_DISCOVER && h.rescans >= 3 && rfm_session_frame_link(h.s) < 0);
    teardown(&h);
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    fc.silent = 1;
    add_fake(&h, &fc);
    step(&h, 2500);
    CHECK(rfm_session_state(h.s) == RFM_S_DISCOVER && h.rescans >= 2);
    rfm_session_stop(h.s, h.now);
    CHECK(rfm_session_state(h.s) == RFM_S_STOPPED);
    teardown(&h);
}

/* a link failing under the session: back to discovery, which finds the unit's other link */
static int fail_writes;
static int w_fail(void *ctx, const uint8_t *p, uint32_t n)
{
    if (fail_writes)
        return -1;
    return w(ctx, p, n);
}
static void test_link_failure(void)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    add_fake(&h, &fc);
    /* replace the bulk link's writer by one that can fail */
    rfm_session_remove_link(h.s, h.links[1].id, h.now);
    h.links[1].id = rfm_session_add_link(h.s, RFM_LINK_BK, w_fail, &h.links[1], "bulk");
    step(&h, 50);
    CHECK(rfm_session_link_kind(h.s, rfm_session_frame_link(h.s)) == RFM_LINK_BK);
    fail_writes = 1;
    fr_ui(img, 9);
    rfm_session_set_frame(h.s, img);
    step(&h, 600);
    CHECK(rfm_session_link_kind(h.s, rfm_session_frame_link(h.s)) == RFM_LINK_SX);   /* SysEx carries on */
    CHECK(run_until_converged(&h, h.f[0], img, 2000));
    fail_writes = 0;
    teardown(&h);
}

/* ---------------------------------------------------------------- Bluetooth MIDI ---- */
/* The link as measured on a unit over Bluetooth MIDI (2026-10-27): ~6 KB/s host -> unit, and what is queued beyond
 * a few KB is lost (the unit's Bluetooth input, 256 packets, overflows: ble_rx_lost). Modelled: BT_RATE wire bytes a
 * second delivered in order, at most BT_QUEUE bytes undelivered (a message that would go beyond is lost whole), the
 * replies BT_BACK_MS late. */
#define BT_RATE 6000u
#define BT_QUEUE 3072u
#define BT_BACK_MS 40u
#define BT_Q 65536u
#define BT_NBACK 4096u

typedef struct {
    rfm_session_t *s;
    rfm_fake_t *f;
    int id, verbose;
    uint32_t now, credit;
    uint8_t q[BT_Q];
    uint32_t qr, qw;                                    /* host -> unit bytes in [qr, qw) */
    struct {
        uint32_t due, n;
        uint8_t b[512];
    } back[BT_NBACK];
    uint32_t br, bw;                                    /* unit -> host chunks, in order */
    uint32_t lost_msgs, max_queued, max_wire, max_in_flight, states[8];
    rfm_event_t ev[64];
    uint32_t nev;
} bt_t;
static bt_t BT;

static int bt_w(void *ctx, const uint8_t *p, uint32_t n)
{
    bt_t *b = (bt_t *)ctx;
    if (b->qw - b->qr + n > BT_QUEUE) {
        b->lost_msgs++;                                 /* the OS took it; the unit never sees it */
        return 0;
    }
    if (b->qw + n > BT_Q) {
        memmove(b->q, b->q + b->qr, b->qw - b->qr);
        b->qw -= b->qr;
        b->qr = 0;
    }
    memcpy(b->q + b->qw, p, n);
    b->qw += n;
    if (b->qw - b->qr > b->max_queued)
        b->max_queued = b->qw - b->qr;
    return 0;
}
static void bt_state(void *ctx, int st, const char *why)
{
    bt_t *b = (bt_t *)ctx;
    b->states[st]++;
    if (b->verbose)
        printf("  %6u ms  %s (%s)\n", b->now, rfm_session_state_name(st), why);
}
static void bt_log(void *ctx, const char *m)
{
    bt_t *b = (bt_t *)ctx;
    if (b->verbose)
        printf("  %6u ms  %s\n", b->now, m);
}
static void bt_event(void *ctx, const rfm_event_t *e)
{
    bt_t *b = (bt_t *)ctx;
    if (b->nev < 64)
        b->ev[b->nev++] = *e;
}

static void bt_step(bt_t *b, uint32_t ms)
{
    while (ms--) {
        rfm_session_stats_t st;
        uint32_t n;
        b->now++;
        b->credit += BT_RATE;                           /* milli-bytes */
        n = b->credit / 1000u;
        b->credit %= 1000u;
        if (n > b->qw - b->qr)
            n = b->qw - b->qr;
        if (n) {
            rfm_fake_rx_sx(b->f, b->q + b->qr, n, b->now);
            b->qr += n;
        }
        if (b->qr == b->qw) {
            b->qr = b->qw = 0;
            b->credit = 0;
        }
        rfm_fake_poll(b->f, b->now);
        while (b->bw - b->br < BT_NBACK &&
               (n = rfm_fake_take_sx(b->f, b->back[b->bw % BT_NBACK].b, sizeof b->back[0].b)) != 0) {
            b->back[b->bw % BT_NBACK].n = n;
            b->back[b->bw % BT_NBACK].due = b->now + BT_BACK_MS;
            b->bw++;
        }
        while (b->br != b->bw && (int32_t)(b->now - b->back[b->br % BT_NBACK].due) >= 0) {
            rfm_session_rx(b->s, b->id, b->back[b->br % BT_NBACK].b, b->back[b->br % BT_NBACK].n, b->now);
            b->br++;
        }
        rfm_session_poll(b->s, b->now);
        rfm_session_stats(b->s, &st);
        if (st.wire_in_flight > b->max_wire)
            b->max_wire = st.wire_in_flight;
        if (st.in_flight > b->max_in_flight)
            b->max_in_flight = st.in_flight;
    }
}

static int bt_converged(bt_t *b, const uint16_t *img, uint32_t max_ms)
{
    uint32_t t;
    for (t = 0; t < max_ms; t += 10) {
        rfm_session_stats_t st;
        bt_step(b, 10);
        rfm_session_stats(b->s, &st);
        if (rfm_session_state(b->s) == RFM_S_ACTIVE && rfm_fake_session(b->f) && !st.pending && !st.in_flight &&
            shadow_is(b->f, img))
            return 1;
    }
    return 0;
}

/* a busy, changing screen over Bluetooth for 20 s: an animated UI, page changes, LEDs; then still. ble = 1: the unit
 * answers as 0.2 does over Bluetooth (sxq 128): paced, nothing lost, nothing timed out, the screen converges. ble = 0:
 * the same link, but the HELLO_R says USB: the old pacing overruns it (the bug the owner saw). */
static void test_bluetooth(int ble)
{
    static uint16_t img[FR_N];
    bt_t *b = &BT;
    rfm_session_cfg_t sc;
    rfm_session_cb_t cb;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    rfm_leds_t leds;
    uint32_t t;
    int key = 0;
    memset(b, 0, sizeof *b);
    b->verbose = getenv("RFM_VERBOSE") != NULL;
    b->now = 1000;
    rfm_session_cfg_default(&sc);                       /* as the web player: auto, 20 fps, budget from the link */
    memset(&cb, 0, sizeof cb);
    cb.ctx = b;
    cb.state = bt_state;
    cb.log = bt_log;
    cb.midi_in = NULL;
    cb.event = bt_event;
    b->s = rfm_session_new(&sc, &cb);
    rfm_fake_cfg_default(&fc);
    fc.has_bulk = 0;
    fc.ble = ble;
    b->f = rfm_fake_new(&fc);
    b->id = rfm_session_add_link(b->s, RFM_LINK_SX, bt_w, b, "FM-1 7938");
    bt_step(b, 600);
    CHECK(rfm_session_state(b->s) == RFM_S_ACTIVE);
    rfm_session_stats(b->s, &st);
    if (ble)
        CHECKF(st.ble == 1 && rfm_session_budget(b->s) == RFM_BUDGET_BLE_BPS / 10u && st.frame_ms == 50u &&
                   st.wire_cap == 2048u && st.lossy == RFM_BLE_COLORS,
               "ble %u budget %u frame %u ms cap %u lossy %u", st.ble, rfm_session_budget(b->s), st.frame_ms,
               st.wire_cap, st.lossy);
    else
        CHECK(st.ble == 0 && rfm_session_budget(b->s) == 14000u && st.frame_ms == 50u && st.wire_cap == 0 &&
              st.lossy == 0);
    memset(&leds, 0, sizeof leds);
    for (t = 0; t < 400; t++) {                         /* 20 s at 20 Hz */
        if (t / 100u % 2u == 1u && t % 100u < 10u) {     /* a page change now and then */
            fr_fill(img, fr_rgb(60 + t % 7u, 20, 80));
            fr_rect(img, 10, 40 + (int)(t % 10u) * 16, 220, 12, fr_rgb(240, 200, 40));
            fr_text(img, 20, 20, "PAGE 2", fr_rgb(255, 255, 255), fr_rgb(60 + t % 7u, 20, 80));
        } else {
            fr_ui(img, t);
        }
        rfm_session_set_frame(b->s, img);
        if (t % 5u == 0) {
            leds.lit[t / 5u % 11u] = (uint8_t)(t * 3u);
            rfm_session_set_leds(b->s, &leds);
        }
        if (t == 200)
            rfm_fake_key(b->f, 7, 1);
        bt_step(b, 50);
        if (t == 202) {
            uint32_t i;
            for (i = 0; i < b->nev; i++)
                key |= b->ev[i].type == RFM_EV_KEY && b->ev[i].index == 7 && b->ev[i].value == 1;
        }
    }
    rfm_session_stats(b->s, &st);
    rfm_fake_stats(b->f, &fs);
    if (b->verbose)
        printf("  bluetooth %s: %u frames, %u acks, ack max %u ms, %u timeouts, %u msgs lost, queue max %u B, "
               "%u B in flight max, body %u B (%u B/s), %u tiles reduced\n", ble ? "paced" : "as USB", st.frames,
               st.acks, st.ack_ms_max, st.ack_timeouts, b->lost_msgs, b->max_queued, b->max_wire, st.body_bytes,
               st.body_bytes / 20u, st.reduced);
    if (!ble) {
        CHECKF(b->lost_msgs > 0 && st.ack_timeouts > 0, "USB pacing on the Bluetooth link: %u lost, %u timeouts",
               b->lost_msgs, st.ack_timeouts);
    } else {
        CHECK(key);                                     /* the panel still comes through */
        CHECK(bt_converged(b, img, 30000));
        rfm_session_stats(b->s, &st);
        rfm_fake_stats(b->f, &fs);
        CHECKF(b->lost_msgs == 0 && b->max_queued <= BT_QUEUE, "%u messages lost, queue max %u", b->lost_msgs,
               b->max_queued);
        CHECKF(st.ack_timeouts == 0 && st.decode_errs == 0 && st.shadow_resets == 0 && fs.decode_errs == 0,
               "ack timeouts %u, decode errors %u / %u, shadow resets %u", st.ack_timeouts, st.decode_errs,
               fs.decode_errs, st.shadow_resets);
        CHECKF(st.sessions == 1 && st.lost == 0 && b->states[RFM_S_STARTING] == 1 && b->states[RFM_S_DISCOVER] == 1,
               "sessions %u, lost %u, starting %u, discover %u", st.sessions, st.lost, b->states[RFM_S_STARTING],
               b->states[RFM_S_DISCOVER]);
        CHECKF(b->max_wire <= RFM_BLE_WIRE_CAP && b->max_in_flight <= 2, "%u B / %u frames in flight", b->max_wire,
               b->max_in_flight);
        CHECKF(st.frames >= 100 && st.acks == st.frames, "frames %u acks %u", st.frames, st.acks);
        CHECKF(st.body_bytes / 20u <= RFM_BUDGET_BLE_BPS + RFM_BUDGET_BLE_BPS / 4u, "%u B/s of body",
               st.body_bytes / 20u);
        CHECK(rfm_leds_equal(rfm_fake_leds(b->f), &leds));
        CHECK(fs.keepalive_expired == 0);
        /* idle for 10 s: LEDs and the heartbeat keep it */
        bt_step(b, 10000);
        rfm_session_stats(b->s, &st);
        CHECK(rfm_session_state(b->s) == RFM_S_ACTIVE && st.sessions == 1 && st.lost == 0);
    }
    rfm_session_free(b->s);
    rfm_fake_free(b->f);
}

/* a Bluetooth session on the modelled link (BT_*); colors: cfg.ble_colors; unit_hold: the fake has RFM_CAP_HOLD;
 * hold: cfg.ble_hold */
static void bt_open2(bt_t *b, uint32_t colors, int unit_hold, int hold)
{
    rfm_session_cfg_t sc;
    rfm_session_cb_t cb;
    rfm_fake_cfg_t fc;
    memset(b, 0, sizeof *b);
    b->verbose = getenv("RFM_VERBOSE") != NULL;
    b->now = 1000;
    rfm_session_cfg_default(&sc);
    sc.ble_colors = colors;
    sc.ble_hold = hold;
    memset(&cb, 0, sizeof cb);
    cb.ctx = b;
    cb.state = bt_state;
    cb.log = bt_log;
    cb.midi_in = NULL;
    cb.event = bt_event;
    b->s = rfm_session_new(&sc, &cb);
    rfm_fake_cfg_default(&fc);
    fc.has_bulk = 0;
    fc.ble = 1;
    fc.hold = unit_hold;
    b->f = rfm_fake_new(&fc);
    b->id = rfm_session_add_link(b->s, RFM_LINK_SX, bt_w, b, "FM-1 7938");
    bt_step(b, 600);
    CHECK(rfm_session_state(b->s) == RFM_S_ACTIVE);
}
static void bt_open(bt_t *b, uint32_t colors) { bt_open2(b, colors, 1, 1); }

static void bt_close(bt_t *b)
{
    rfm_session_free(b->s);
    rfm_fake_free(b->f);
}

/* steps until nothing is pending or in flight (a refinement not yet queued); the ms it took */
static uint32_t bt_settle(bt_t *b, uint32_t max_ms)
{
    uint32_t t;
    for (t = 0; t < max_ms; t += 5) {
        rfm_session_stats_t st;
        rfm_session_stats(b->s, &st);
        if (!st.pending && !st.in_flight)
            return t;
        bt_step(b, 5);
    }
    return max_ms;
}

/* a page with anti-aliased text and a gradient band: tiles of many colours */
static void lossy_page(uint16_t *img, uint32_t t)
{
    static uint16_t g[FR_N];
    fr_ui(img, t);
    fr_gradient(g, t);
    memcpy(img + 168 * FR_W, g + 168 * FR_W, (FR_H - 168) * FR_W * 2u);
}

static int shadow_is_model(bt_t *b)
{
    return !memcmp(rfm_fake_shadow(b->f), rfm_screen_model(rfm_session_screen(b->s)), FR_N * 2);
}

/* Bluetooth's lossy tiles: a page change costs fewer bytes than lossless; the unit shows the reduction, which is not
 * sent again while the screen is still (no resends, no flicker); after ble_refine_ms still, the reduced tiles go
 * again exactly and the unit converges to the exact image; a change during the refinement goes first (the
 * refinement is dropped, then done again); turning lossy off sends the reduced tiles exactly at once */
static void test_bluetooth_lossy(void)
{
    static uint16_t img[FR_N], img2[FR_N], shown[FR_N];
    bt_t *b = &BT;
    rfm_session_stats_t st, st0;
    uint32_t exact_bytes, lossy_bytes, ms, t;

    /* lossless over Bluetooth (ble_colors 0): the page's bytes */
    bt_open(b, 0);
    lossy_page(img, 5);
    rfm_session_set_frame(b->s, img);
    bt_settle(b, 30000);
    rfm_session_stats(b->s, &st);
    exact_bytes = st.body_bytes;
    CHECKF(shadow_is(b->f, img) && st.reduced == 0 && st.inexact == 0 && st.lossy == 0, "reduced %u inexact %u",
           st.reduced, st.inexact);
    bt_close(b);

    /* lossy (the default) */
    bt_open(b, RFM_BLE_COLORS);
    rfm_session_set_frame(b->s, img);
    ms = bt_settle(b, 30000);
    rfm_session_stats(b->s, &st);
    lossy_bytes = st.body_bytes;
    if (b->verbose)
        printf("  lossy page: %u B (lossless %u B), %u tiles reduced, %u ms\n", lossy_bytes, exact_bytes, st.reduced,
               ms);
    CHECKF(st.reduced > 20u && st.inexact == st.reduced && lossy_bytes * 10u < exact_bytes * 8u,
           "reduced %u inexact %u, %u B lossy vs %u B exact", st.reduced, st.inexact, lossy_bytes, exact_bytes);
    CHECK(shadow_is_model(b) && !shadow_is(b->f, img));
    /* still, under ble_refine_ms: nothing is sent, the unit's image stays as it is */
    memcpy(shown, rfm_fake_shadow(b->f), sizeof shown);
    st0 = st;
    for (t = 0; t < 16; t++) {
        rfm_session_set_frame(b->s, img);
        bt_step(b, 50);
        rfm_session_stats(b->s, &st);
        CHECKF(st.frames == st0.frames && !memcmp(rfm_fake_shadow(b->f), shown, sizeof shown), "%u frames, %u",
               st.frames, st0.frames);
    }
    /* then the refinement: exact */
    CHECK(bt_converged(b, img, 10000));
    rfm_session_stats(b->s, &st);
    CHECKF(st.inexact == 0 && st.refined == st0.reduced, "inexact %u, refined %u of %u", st.inexact, st.refined,
           st0.reduced);
    st0 = st;
    for (t = 0; t < 40; t++) {                          /* exact and still: nothing more */
        rfm_session_set_frame(b->s, img);
        bt_step(b, 50);
    }
    rfm_session_stats(b->s, &st);
    CHECK(st.frames == st0.frames && shadow_is(b->f, img));

    /* a new page, still until its refinement starts, then a change: the change goes first */
    lossy_page(img2, 9);
    rfm_session_set_frame(b->s, img2);
    bt_settle(b, 30000);
    for (t = 0; t < 2000u && !rfm_screen_refining(rfm_session_screen(b->s)); t += 5) {
        rfm_session_set_frame(b->s, img2);
        bt_step(b, 5);
    }
    CHECK(rfm_screen_refining(rfm_session_screen(b->s)) > 2u);
    bt_step(b, 5);
    fr_rect(img2, 0, 0, 64, 32, fr_rgb(255, 0, 0));    /* the change */
    rfm_session_set_frame(b->s, img2);
    bt_step(b, 1);
    CHECK(rfm_screen_refining(rfm_session_screen(b->s)) == 0);   /* dropped while it goes */
    CHECK(bt_converged(b, img2, 10000));                /* and done again once still */
    rfm_session_stats(b->s, &st);
    CHECK(st.inexact == 0 && st.ack_timeouts == 0 && b->lost_msgs == 0 && st.sessions == 1);

    /* lossy off at once: the reduced tiles are sent exactly without waiting */
    rfm_session_set_frame(b->s, img);
    bt_settle(b, 30000);
    rfm_session_stats(b->s, &st);
    CHECK(st.inexact > 0);
    rfm_session_set_ble_colors(b->s, 0);
    bt_settle(b, 30000);
    rfm_session_stats(b->s, &st);
    CHECKF(st.inexact == 0 && st.lossy == 0 && shadow_is(b->f, img), "inexact %u lossy %u", st.inexact, st.lossy);
    bt_close(b);
}

/* ---------------------------------------------------------------- Bluetooth: whole screen changes ---- */
/* a knob turned: blocks and a number, each change a few frames' worth over Bluetooth (~2 KB lossless) */
static void knob(uint16_t *f, uint32_t t)
{
    char b[16];
    uint32_t k;
    fr_ui(f, 0);
    for (k = 0; k < 3u; k++)
        fr_rect(f, 8 + (int)((t * 37u + k * 53u) % 170u), 56 + (int)((t * 19u + k * 29u) % 120u), 40, 24,
                fr_rgb(t * 40u + k * 30u, 200u - k * 20u, 100u + t * 10u));
    snprintf(b, sizeof b, "%3u", t % 1000u);
    fr_text(f, 20, 30, b, fr_rgb(240, 240, 240), fr_rgb(36, 40, 52));
}
static uint64_t fnv(const void *p, uint32_t n)
{
    const uint8_t *q = (const uint8_t *)p;
    uint64_t h = 1469598103934665603ull;
    uint32_t i;
    for (i = 0; i < n; i++)
        h = (h ^ q[i]) * 1099511628211ull;
    return h;
}
static int panel_is(bt_t *b, const uint16_t *img) { return !memcmp(rfm_fake_panel(b->f), img, FR_N * 2); }
static int panel_is_shadow(bt_t *b) { return !memcmp(rfm_fake_panel(b->f), rfm_fake_shadow(b->f), FR_N * 2); }

/* steps until the unit holds tiles (a change part sent); 0: it never did */
static int bt_until_holding(bt_t *b, uint32_t max_ms)
{
    uint32_t t;
    for (t = 0; t < max_ms; t++) {
        if (rfm_fake_holding(b->f))
            return 1;
        bt_step(b, 1);
    }
    return 0;
}

/* a moving source over Bluetooth, lossless (the unit's panel can then be compared with the screens submitted):
 * with HOLD every screen the panel shows was submitted, the old one stays until the new one is all there; without
 * it (ble_hold 0) the panel shows screens that never were. An older unit (no RFM_CAP_HOLD) gets no HOLD. A stall
 * mid-change: the unit shows what it holds after RFM_HOLD_MS, then everything converges. ble_hold off mid-change:
 * the change goes on unheld, nothing stays held. */
static void test_bluetooth_hold(void)
{
    static uint16_t img[FR_N], prev[FR_N];
    static uint64_t src[256];
    bt_t *b = &BT;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    uint32_t t, k, i, nsrc, shown, bad, last, pass;

    for (pass = 0; pass < 2; pass++) {
        const int hold = pass == 0;
        bt_open2(b, 0, 1, hold);
        rfm_session_stats(b->s, &st);
        CHECKF(st.ble == 1 && st.hold == (uint32_t)hold && st.lossy == 0, "ble %u hold %u lossy %u", st.ble,
               st.hold, st.lossy);
        memset(img, 0, sizeof img);
        nsrc = 0;
        src[nsrc++] = fnv(img, sizeof img);             /* black: the session's start */
        shown = bad = 0;
        rfm_fake_stats(b->f, &fs);
        last = fs.panel_updates;
        for (t = 0; t < 100; t++) {                     /* 20 changes a second for 5 s */
            knob(img, t);
            src[nsrc++] = fnv(img, sizeof img);
            rfm_session_set_frame(b->s, img);
            for (k = 0; k < 50; k++) {
                bt_step(b, 1);
                rfm_fake_stats(b->f, &fs);
                if (fs.panel_updates != last) {
                    const uint64_t h = fnv(rfm_fake_panel(b->f), FR_N * 2);
                    last = fs.panel_updates;
                    shown++;
                    for (i = 0; i < nsrc && src[i] != h; i++)
                        ;
                    bad += i == nsrc;
                }
            }
        }
        CHECK(bt_converged(b, img, 30000));
        CHECK(panel_is(b, img));
        rfm_session_stats(b->s, &st);
        rfm_fake_stats(b->f, &fs);
        if (b->verbose)
            printf("  knob over Bluetooth, %s: 100 changes in 5 s, the panel changed %u times, %u of them to a screen "
                   "never submitted; %u frames, %u held\n", hold ? "HOLD" : "no HOLD", shown, bad, st.frames, st.held);
        if (hold)
            CHECKF(bad == 0 && shown >= 5 && st.held > 0 && fs.held_frames == st.held && fs.hold_timeouts == 0 &&
                       st.ack_timeouts == 0 && b->lost_msgs == 0,
                   "HOLD: %u of %u shown never submitted, held %u / %u, hold timeouts %u, ack timeouts %u, lost %u",
                   bad, shown, st.held, fs.held_frames, fs.hold_timeouts, st.ack_timeouts, b->lost_msgs);
        else
            CHECKF(bad > 0 && st.held == 0 && fs.held_frames == 0, "no HOLD: %u of %u shown never submitted, held %u",
                   bad, shown, st.held);
        bt_close(b);
    }

    /* an older unit (0.2.1: no RFM_CAP_HOLD): no HOLD goes out, every frame shows */
    bt_open2(b, RFM_BLE_COLORS, 0, 1);
    for (t = 0; t < 20; t++) {
        knob(img, t);
        rfm_session_set_frame(b->s, img);
        bt_step(b, 50);
    }
    bt_settle(b, 30000);
    rfm_session_stats(b->s, &st);
    rfm_fake_stats(b->f, &fs);
    CHECKF(st.hold == 0 && st.held == 0 && fs.held_frames == 0 && shadow_is_model(b) && panel_is_shadow(b),
           "older unit: hold %u, held %u / %u", st.hold, st.held, fs.held_frames);
    bt_close(b);

    /* a stall in the middle of a change: the unit hears nothing; it keeps the old screen for RFM_HOLD_MS, then shows
     * what it holds; when it hears again, the screen is sent again and all agree */
    bt_open2(b, 0, 1, 1);
    knob(prev, 1);
    rfm_session_set_frame(b->s, prev);
    CHECK(bt_converged(b, prev, 30000) && panel_is(b, prev));
    knob(img, 2);
    rfm_session_set_frame(b->s, img);
    CHECK(bt_until_holding(b, 2000));
    rfm_fake_deaf(b->f, 1);
    bt_step(b, RFM_HOLD_MS - 100u);
    rfm_fake_stats(b->f, &fs);
    CHECKF(rfm_fake_holding(b->f) && panel_is(b, prev) && fs.hold_timeouts == 0, "stall: holding %d, old screen %d",
           rfm_fake_holding(b->f), panel_is(b, prev));
    bt_step(b, 200);
    rfm_fake_stats(b->f, &fs);
    CHECKF(!rfm_fake_holding(b->f) && fs.hold_timeouts == 1 && panel_is_shadow(b), "stall: holding %d, timeouts %u",
           rfm_fake_holding(b->f), fs.hold_timeouts);
    rfm_fake_deaf(b->f, 0);
    CHECK(bt_converged(b, img, 30000));
    rfm_session_stats(b->s, &st);
    CHECKF(panel_is(b, img) && st.sessions == 1 && st.ack_timeouts >= 1, "after the stall: sessions %u, timeouts %u",
           st.sessions, st.ack_timeouts);

    /* ble_hold off in the middle of a change: the rest goes unheld and shows; on again */
    knob(img, 3);
    rfm_session_set_frame(b->s, img);
    CHECK(bt_until_holding(b, 2000));
    rfm_session_set_ble_hold(b->s, 0);
    CHECK(bt_converged(b, img, 30000));
    rfm_session_stats(b->s, &st);
    CHECK(st.hold == 0 && !rfm_fake_holding(b->f) && panel_is(b, img));
    rfm_session_set_ble_hold(b->s, 1);
    rfm_session_stats(b->s, &st);
    CHECK(st.hold == 1);
    bt_close(b);
}

/* a unit on Bluetooth MIDI and USB MIDI at once (two SysEx ports, no bulk; the Bluetooth bit set on both): frames
 * and the panel go over USB, paced as before */
static void test_usb_before_bluetooth(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    fc.has_bulk = 0;
    fc.ble = 1;
    add_fake(&h, &fc);                                  /* the Bluetooth port, added first */
    default_fake(&fc);
    fc.has_bulk = 0;
    fc.ble = 2;
    add_fake(&h, &fc);                                  /* USB */
    step(&h, 30);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    CHECK(rfm_session_frame_link(h.s) == h.links[1].id && rfm_session_midi_link(h.s) == h.links[1].id);
    rfm_session_stats(h.s, &st);
    CHECK(st.ble == 0 && st.wire_cap == 0 && st.frame_ms == 50u && rfm_session_budget(h.s) == 14000u);
    CHECK(rfm_fake_session(h.f[1]) == 1 && rfm_fake_session(h.f[0]) == 0);
    teardown(&h);
}

/* ---------------------------------------------------------------- a slow link (cfg.slow_link) ---- */
/* The Ableton Move's USB-A port (RemoteFM14Move, measured 2026-11-19): the unit is a USB device of the Move's surface
 * controller, which bridges its MIDI into the Move's SPI transfers. Modelled: host -> unit SL_RATE wire bytes a
 * second (Move Remote's packets per transfer), at most SL_QUEUE bytes queued (a message that would go beyond is lost
 * whole); unit -> host through the bridge's buffer, SL_BURST bytes, drained SL_DRAIN bytes a millisecond: what does
 * not fit is lost (an ECHO of 256 bytes came back as 214). */
#define SL_RATE 8200u
#define SL_QUEUE 12288u
#define SL_BURST 210u
#define SL_DRAIN 32u

typedef struct {
    rfm_session_t *s;
    rfm_fake_t *f;
    int id, verbose;
    uint32_t now, credit;
    uint8_t q[65536];
    uint32_t qr, qw;                                    /* host -> unit bytes in [qr, qw) */
    uint8_t br[SL_BURST];
    uint32_t bn;                                        /* unit -> host bytes in the bridge */
    uint32_t lost_msgs, lost_back, max_queued, max_wire, states[8];
    rfm_event_t ev[64];
    uint32_t nev;
    uint8_t mi[256];
    uint32_t nmi;
    int unplugged;                                      /* nothing goes either way */
} sl_t;
static sl_t SLK;

static int sl_w(void *ctx, const uint8_t *p, uint32_t n)
{
    sl_t *b = (sl_t *)ctx;
    if (b->unplugged)
        return 0;
    if (b->qw - b->qr + n > SL_QUEUE) {
        b->lost_msgs++;
        return 0;
    }
    if (b->qw + n > sizeof b->q) {
        memmove(b->q, b->q + b->qr, b->qw - b->qr);
        b->qw -= b->qr;
        b->qr = 0;
    }
    memcpy(b->q + b->qw, p, n);
    b->qw += n;
    if (b->qw - b->qr > b->max_queued)
        b->max_queued = b->qw - b->qr;
    return 0;
}
static void sl_state(void *ctx, int st, const char *why)
{
    sl_t *b = (sl_t *)ctx;
    b->states[st]++;
    if (b->verbose)
        printf("  %6u ms  %s (%s)\n", b->now, rfm_session_state_name(st), why);
}
static void sl_log(void *ctx, const char *m)
{
    sl_t *b = (sl_t *)ctx;
    if (b->verbose)
        printf("  %6u ms  %s\n", b->now, m);
}
static void sl_event(void *ctx, const rfm_event_t *e)
{
    sl_t *b = (sl_t *)ctx;
    if (b->nev < 64)
        b->ev[b->nev++] = *e;
}
static void sl_midi_in(void *ctx, const uint8_t *m, uint32_t n)
{
    sl_t *b = (sl_t *)ctx;
    while (n-- && b->nmi < sizeof b->mi)
        b->mi[b->nmi++] = *m++;
}

static void sl_step(sl_t *b, uint32_t ms)
{
    static uint8_t tmp[65536];
    while (ms--) {
        rfm_session_stats_t st;
        uint32_t n, k;
        b->now++;
        if (b->unplugged) {
            b->qr = b->qw = b->bn = 0;
            rfm_session_poll(b->s, b->now);
            continue;
        }
        b->credit += SL_RATE;                           /* milli-bytes */
        n = b->credit / 1000u;
        b->credit %= 1000u;
        if (n > b->qw - b->qr)
            n = b->qw - b->qr;
        if (n) {
            rfm_fake_rx_sx(b->f, b->q + b->qr, n, b->now);
            b->qr += n;
        }
        if (b->qr == b->qw) {
            b->qr = b->qw = 0;
            b->credit = 0;
        }
        rfm_fake_poll(b->f, b->now);
        while ((n = rfm_fake_take_sx(b->f, tmp, sizeof tmp)) != 0) {   /* into the bridge; the rest is lost */
            k = n < SL_BURST - b->bn ? n : SL_BURST - b->bn;
            memcpy(b->br + b->bn, tmp, k);
            b->bn += k;
            b->lost_back += n - k;
        }
        n = b->bn < SL_DRAIN ? b->bn : SL_DRAIN;
        if (n) {
            rfm_session_rx(b->s, b->id, b->br, n, b->now);
            memmove(b->br, b->br + n, b->bn - n);
            b->bn -= n;
        }
        rfm_session_poll(b->s, b->now);
        rfm_session_stats(b->s, &st);
        if (st.wire_in_flight > b->max_wire)
            b->max_wire = st.wire_in_flight;
    }
}

static void sl_open(sl_t *b, int slow, int ble)
{
    rfm_session_cfg_t sc;
    rfm_session_cb_t cb;
    rfm_fake_cfg_t fc;
    memset(b, 0, sizeof *b);
    b->verbose = getenv("RFM_VERBOSE") != NULL;
    b->now = 1000;
    rfm_session_cfg_default(&sc);
    sc.host_name = "RemoteFM14Move";
    sc.retry_ms = 2000;
    sc.slow_link = slow;
    memset(&cb, 0, sizeof cb);
    cb.ctx = b;
    cb.state = sl_state;
    cb.log = sl_log;
    cb.event = sl_event;
    cb.midi_in = sl_midi_in;
    b->s = rfm_session_new(&sc, &cb);
    rfm_fake_cfg_default(&fc);
    fc.has_bulk = 0;
    fc.ble = ble;
    b->f = rfm_fake_new(&fc);
    b->id = rfm_session_add_link(b->s, RFM_LINK_SX, sl_w, b, "Move USB-A");
    sl_step(b, 1500);
}

static int sl_converged(sl_t *b, const uint16_t *img, uint32_t max_ms)
{
    uint32_t t;
    for (t = 0; t < max_ms; t += 10) {
        rfm_session_stats_t st;
        sl_step(b, 10);
        rfm_session_stats(b->s, &st);
        if (rfm_session_state(b->s) == RFM_S_ACTIVE && rfm_fake_session(b->f) && !st.pending && !st.in_flight &&
            shadow_is(b->f, img))
            return 1;
    }
    return 0;
}

/* A busy screen for 20 s over the Move's USB-A, as test_bluetooth: slow = 0, USB's pacing overruns the link (messages
 * lost, FRAME_ACKs late); slow = 1, Bluetooth's pacing at cfg.slow_bps: nothing lost either way, the screen
 * converges, page changes shown whole, keys, MIDI_IN and LEDs through, nothing the unit sent lost in the bridge. A
 * Bluetooth unit stays paced as Bluetooth with the option on. */
static void test_slow_link(int slow)
{
    static uint16_t img[FR_N];
    sl_t *b = &SLK;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    rfm_leds_t leds;
    uint32_t t, i, ms_change = 0;
    int key = 0;
    static const uint8_t trs[] = { 0x90, 60, 100, 0x80, 60, 0 };
    sl_open(b, slow, 0);
    CHECK(rfm_session_state(b->s) == RFM_S_ACTIVE);
    rfm_session_stats(b->s, &st);
    if (slow)
        CHECKF(st.slow == 1 && st.ble == 0 && st.rate == RFM_SLOW_BPS_DEFAULT &&
                   rfm_session_budget(b->s) == RFM_SLOW_BPS_DEFAULT / 10u && st.frame_ms == 50u &&
                   st.wire_cap == RFM_SLOW_WIRE_CAP_DEFAULT && st.lossy == RFM_BLE_COLORS && st.hold == 1,
               "slow %u ble %u rate %u budget %u frame %u ms cap %u lossy %u hold %u", st.slow, st.ble, st.rate,
               rfm_session_budget(b->s), st.frame_ms, st.wire_cap, st.lossy, st.hold);
    else
        CHECK(st.slow == 0 && st.rate == 0 && st.wire_cap == 0 && st.lossy == 0 && st.hold == 0);
    memset(&leds, 0, sizeof leds);
    for (t = 0; t < 400; t++) {                         /* 20 s at 20 Hz */
        if (t / 100u % 2u == 1u && t % 100u < 10u) {
            fr_fill(img, fr_rgb(60 + t % 7u, 20, 80));
            fr_rect(img, 10, 40 + (int)(t % 10u) * 16, 220, 12, fr_rgb(240, 200, 40));
            fr_text(img, 20, 20, "PAGE 2", fr_rgb(255, 255, 255), fr_rgb(60 + t % 7u, 20, 80));
        } else {
            fr_ui(img, t);
        }
        rfm_session_set_frame(b->s, img);
        if (t % 5u == 0) {
            leds.lit[t / 5u % 11u] = (uint8_t)(t * 3u);
            rfm_session_set_leds(b->s, &leds);
        }
        if (t == 200)
            rfm_fake_key(b->f, 7, 1);
        if (t == 210)
            rfm_fake_trs(b->f, trs, 6);
        sl_step(b, 50);
        if (t == 202)
            for (i = 0; i < b->nev; i++)
                key |= b->ev[i].type == RFM_EV_KEY && b->ev[i].index == 7 && b->ev[i].value == 1;
    }
    rfm_session_stats(b->s, &st);
    rfm_fake_stats(b->f, &fs);
    if (b->verbose)
        printf("  Move USB-A %s: %u frames, %u acks, ack avg %u max %u ms, %u timeouts, %u msgs lost, %u B lost "
               "back, queue max %u B, %u B in flight max, body %u B/s, %u held\n", slow ? "slow_link" : "as USB",
               st.frames, st.acks, st.acks ? st.ack_ms_sum / st.acks : 0, st.ack_ms_max, st.ack_timeouts,
               b->lost_msgs, b->lost_back, b->max_queued, b->max_wire, st.body_bytes / 20u, st.held);
    if (!slow) {
        CHECKF(b->lost_msgs > 0 && st.ack_timeouts > 0, "USB pacing on the slow link: %u lost, %u timeouts",
               b->lost_msgs, st.ack_timeouts);
    } else {
        CHECK(key);
        CHECKF(b->nmi == 6 && !memcmp(b->mi, trs, 6), "MIDI_IN %u bytes", b->nmi);
        CHECK(sl_converged(b, img, 30000));
        rfm_session_stats(b->s, &st);
        rfm_fake_stats(b->f, &fs);
        CHECKF(b->lost_msgs == 0 && b->lost_back == 0, "%u messages lost, %u bytes lost in the bridge",
               b->lost_msgs, b->lost_back);
        CHECKF(st.ack_timeouts == 0 && st.decode_errs == 0 && st.shadow_resets == 0 && fs.decode_errs == 0,
               "ack timeouts %u, decode errors %u / %u, shadow resets %u", st.ack_timeouts, st.decode_errs,
               fs.decode_errs, st.shadow_resets);
        CHECKF(st.sessions == 1 && st.lost == 0, "sessions %u lost %u", st.sessions, st.lost);
        CHECKF(b->max_wire <= RFM_SLOW_WIRE_CAP_DEFAULT && b->max_queued <= RFM_SLOW_WIRE_CAP_DEFAULT + 1024u,
               "%u B in flight, %u B queued", b->max_wire, b->max_queued);
        CHECKF(st.frames >= 100 && st.acks == st.frames, "frames %u acks %u", st.frames, st.acks);
        CHECKF(st.body_bytes / 20u <= RFM_SLOW_BPS_DEFAULT + RFM_SLOW_BPS_DEFAULT / 4u, "%u B/s of body",
               st.body_bytes / 20u);
        CHECKF(st.held > 0 && fs.held_frames == st.held && fs.hold_timeouts == 0, "held %u / %u, hold timeouts %u",
               st.held, fs.held_frames, fs.hold_timeouts);
        CHECK(rfm_leds_equal(rfm_fake_leds(b->f), &leds));
        CHECK(fs.keepalive_expired == 0);
        /* a small change (one value) shows within a frame or two */
        fr_rect(img, 100, 100, 24, 12, fr_rgb(255, 0, 0));
        rfm_session_set_frame(b->s, img);
        for (ms_change = 0; ms_change < 2000 && !(shadow_is(b->f, img) && !rfm_fake_holding(b->f)); ms_change++)
            sl_step(b, 1);
        if (b->verbose)
            printf("  a small change shown after %u ms\n", ms_change);
        CHECKF(ms_change < 200, "a small change took %u ms", ms_change);
        sl_step(b, 10000);
        rfm_session_stats(b->s, &st);
        CHECK(rfm_session_state(b->s) == RFM_S_ACTIVE && st.sessions == 1 && st.lost == 0);
        /* unplugged: discovery again every retry_ms; plugged in again (a fresh unit): a new session */
        b->unplugged = 1;                               /* (no PANEL_R: SESSION tried again, then discovery) */
        sl_step(b, 8000);
        CHECK(rfm_session_state(b->s) == RFM_S_DISCOVER);
        b->unplugged = 0;
        rfm_fake_free(b->f);
        {
            rfm_fake_cfg_t fc;
            rfm_fake_cfg_default(&fc);
            fc.has_bulk = 0;
            b->f = rfm_fake_new(&fc);
        }
        CHECK(sl_converged(b, img, 10000));
        rfm_session_stats(b->s, &st);
        CHECKF(st.sessions == 2 && st.slow == 1, "sessions %u slow %u", st.sessions, st.slow);
    }
    rfm_session_free(b->s);
    rfm_fake_free(b->f);

    /* a Bluetooth unit with the option on: Bluetooth's pacing, not the slow link's */
    if (slow) {
        sl_open(b, 1, 1);
        rfm_session_stats(b->s, &st);
        CHECKF(st.ble == 1 && st.slow == 0 && rfm_session_budget(b->s) == RFM_BUDGET_BLE_BPS / 10u,
               "ble %u slow %u budget %u", st.ble, st.slow, rfm_session_budget(b->s));
        rfm_session_free(b->s);
        rfm_fake_free(b->f);
    }
}

/* the Wi-Fi build over TCP: one TCP link (the Ableton Move's), no MIDI port. The session runs on it unpaced (TCP's
 * budget, 2 frames in flight), the panel's events arrive as PANEL_EV (batched), PANEL_R repairs as on the other
 * links; the connection reset by the unit (a new connection, rfm_session_link_reset) and closed and connected again
 * (remove, add) each come back to a new session whose screen converges */
static void test_tcp(void)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    rfm_fake_t *u;
    hl_t *tl;
    uint32_t i, t, seed = 11, wmax = 0;
    int got_key = 0, got_btn = 0, got_enc = 0, got_master = 0, got_up = 0, repaired = 0;
    rfm_session_cfg_default(&sc);
    sc.keepalive_ms = 3000;
    setup(&h, &sc);
    default_fake(&fc);
    fc.tcp = 1;
    fc.bk_body_max = 4096;                              /* (the Wi-Fi build's) */
    fc.bk_rate_bps = 494000;                            /* (measured on the owner's FM-1) */
    h.f[0] = rfm_fake_new(&fc);
    h.nf = 1;
    u = h.f[0];
    tl = &h.links[0];
    tl->h = &h;
    tl->fake = 0;
    tl->kind = RFM_LINK_TCP;
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp 10.0.0.165:7740");
    h.nl = 1;
    step(&h, 50);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_fake_session(u) == 2);
    CHECK(rfm_session_link_kind(h.s, rfm_session_frame_link(h.s)) == RFM_LINK_TCP);
    CHECK(rfm_session_midi_link(h.s) == tl->id);
    CHECKF(rfm_session_budget(h.s) == RFM_BUDGET_TCP_BPS / 20u, "budget %u", rfm_session_budget(h.s));
    rfm_session_stats(h.s, &st);
    CHECK(st.tcp == 1 && st.ble == 0 && st.slow == 0 && st.rate == 0 && st.wire_cap == RFM_TCP_WIRE_CAP &&
          st.frame_ms == 50u);
    CHECK((rfm_session_hello(h.s)->caps & (RFM_CAP_WIFI | RFM_CAP_PANEL_EV)) == (RFM_CAP_WIFI | RFM_CAP_PANEL_EV));
    /* the screen: full-screen noise for 2 s, then still; converges with 2 in flight, never paced */
    for (t = 0; t < 40; t++) {
        uint32_t k;
        fr_noise(img, &seed);
        rfm_session_set_frame(h.s, img);
        for (k = 0; k < 50; k++) {                      /* (unacknowledged within what the unit keeps whole) */
            step(&h, 1);
            rfm_session_stats(h.s, &st);
            if (st.wire_in_flight > wmax)
                wmax = st.wire_in_flight;
        }
    }
    CHECKF(wmax <= RFM_TCP_WIRE_CAP, "%u bytes unacknowledged at most", wmax);
    CHECK(run_until_converged(&h, u, img, 6000));
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(u, &fs);
    CHECKF(h.max_in_flight <= 2 && fs.decode_errs == 0 && st.ack_timeouts == 0 && st.hold == 0 && st.reduced == 0,
           "in flight %u, decode errors %u, timeouts %u, hold %u, reduced %u", h.max_in_flight, fs.decode_errs,
           st.ack_timeouts, st.hold, st.reduced);
    CHECKF(st.frames >= 20, "%u frames in 2 s of noise", st.frames);
    /* the panel: PANEL_EV, as the MIDI link's events */
    step(&h, 600);
    h.nev = 0;
    rfm_fake_key_vel(u, 5, 1, 90);
    rfm_fake_button(u, 9, 1);
    rfm_fake_enc(u, 3, -2);
    rfm_fake_master(u, 777);
    step(&h, 2);
    for (i = 0; i < h.nev; i++) {
        const rfm_event_t *e = &h.ev[i];
        got_key |= e->type == RFM_EV_KEY && e->index == 5 && e->value == 1 && e->source == RFM_EVS_MIDI && e->vel == 90;
        got_btn |= e->type == RFM_EV_BUTTON && e->index == 9 && e->value == 1;
        got_enc |= e->type == RFM_EV_ENC && e->index == 3 && e->value == -2;
        got_master |= e->type == RFM_EV_MASTER && e->value == 777;
    }
    CHECKF(got_key && got_btn && got_enc && got_master, "key %d button %d enc %d master %d (%u events)", got_key,
           got_btn, got_enc, got_master, h.nev);
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(u, &fs);
    CHECKF(st.panel_ev >= 1 && st.panel_ev == fs.panel_ev && st.panel_ev_bad == 0, "PANEL_EV %u (unit %u), bad %u",
           st.panel_ev, fs.panel_ev, st.panel_ev_bad);
    h.nev = 0;
    for (i = 0; i < 27; i++)                            /* a burst: more than one PANEL_EV's worth, in order */
        rfm_fake_key(u, i, 1);
    for (i = 0; i < 27; i++)
        rfm_fake_key(u, i, 0);
    step(&h, 2);
    for (i = 0; i < h.nev; i++)
        got_up += h.ev[i].type == RFM_EV_KEY && h.ev[i].value == 0 && h.ev[i].source == RFM_EVS_MIDI;
    CHECKF(got_up == 27 && rfm_session_panel(h.s)->keys == 0, "%d key ups, keys 0x%x", got_up,
           rfm_session_panel(h.s)->keys);
    h.nev = 0;
    rfm_fake_drop_midi(u, 1);
    rfm_fake_key(u, 7, 1);                              /* lost: PANEL_R repairs it, as on the other links */
    step(&h, 600);
    for (i = 0; i < h.nev; i++)
        repaired |= h.ev[i].type == RFM_EV_KEY && h.ev[i].index == 7 && h.ev[i].value == 1 &&
                    h.ev[i].source == RFM_EVS_RESYNC;
    CHECK(repaired);
    rfm_fake_key(u, 7, 0);
    /* the unit drops the connection and the back end connects again (the same link id, its stream afresh) */
    rfm_fake_tcp_reset(u);
    rfm_session_link_reset(h.s, tl->id, h.now);
    step(&h, 10);
    rfm_session_stats(h.s, &st);
    CHECK(st.lost >= 1);
    step(&h, 300);
    rfm_session_stats(h.s, &st);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_fake_session(u) == 2 && st.sessions == 2,
           "state %s, unit session %d, sessions %u", rfm_session_state_name(rfm_session_state(h.s)),
           rfm_fake_session(u), st.sessions);
    CHECK(run_until_converged(&h, u, img, 2000));
    /* closed (the FM-1 switched off), nothing for 3 s, then connected again as a new link */
    rfm_fake_tcp_reset(u);
    rfm_session_remove_link(h.s, tl->id, h.now);
    tl->id = -1;
    step(&h, 3000);
    CHECK(rfm_session_state(h.s) == RFM_S_DISCOVER);
    CHECK(h.rescans >= 1);                              /* (the moment a back end reconnects) */
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp again");
    step(&h, 1200);
    rfm_session_stats(h.s, &st);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && st.sessions == 3, "state %s, sessions %u",
           rfm_session_state_name(rfm_session_state(h.s)), st.sessions);
    CHECK(run_until_converged(&h, u, img, 2000));
    h.nev = 0;
    rfm_fake_button(u, 2, 1);
    step(&h, 2);
    CHECK(h.nev >= 1 && h.ev[h.nev - 1].type == RFM_EV_BUTTON && h.ev[h.nev - 1].index == 2);
    /* stop: SESSION 0 over TCP */
    rfm_session_stop(h.s, h.now);
    step(&h, 20);
    CHECK(rfm_session_state(h.s) == RFM_S_STOPPED && rfm_fake_session(u) == 0);
    teardown(&h);
}

/* the Ableton Move's case: an FM-1 on its USB-A (a SysEx link, slow_link) and another on Wi-Fi (TCP). With both, the
 * TCP one is chosen, even when its HELLO_R comes after the USB one's; TCP gone: the USB-A unit; TCP back (the back
 * end restarts discovery): the TCP one again */
static void test_tcp_over_usb(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    hl_t *tl;
    rfm_session_cfg_default(&sc);
    sc.slow_link = 1;
    setup(&h, &sc);
    default_fake(&fc);
    fc.has_bulk = 0;
    fc.sx_rate_bps = 8000;                              /* (the USB-A bridge: its answers come late) */
    add_fake(&h, &fc);                                  /* f[0]: USB-A */
    default_fake(&fc);
    fc.tcp = 1;
    fc.bk_rate_bps = 494000;
    h.f[1] = rfm_fake_new(&fc);
    h.nf = 2;
    tl = &h.links[h.nl++];
    tl->h = &h;
    tl->fake = 1;
    tl->kind = RFM_LINK_TCP;
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp");
    step(&h, 400);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_session_frame_link(h.s) == tl->id, "state %s, frame link %d",
           rfm_session_state_name(rfm_session_state(h.s)), rfm_session_frame_link(h.s));
    CHECK(rfm_fake_session(h.f[1]) == 2 && rfm_fake_session(h.f[0]) == 0);
    /* the Wi-Fi unit gone: the USB-A one, paced as the slow link */
    rfm_fake_tcp_reset(h.f[1]);
    rfm_session_remove_link(h.s, tl->id, h.now);
    tl->id = -1;
    step(&h, 3000);
    {
        rfm_session_stats_t st;
        rfm_session_stats(h.s, &st);
        CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_fake_session(h.f[0]) == 1 && st.slow == 1 && st.tcp == 0,
               "state %s, USB-A unit session %d, slow %u", rfm_session_state_name(rfm_session_state(h.s)),
               rfm_fake_session(h.f[0]), st.slow);
    }
    /* back on Wi-Fi: the back end adds the link and restarts discovery; the Wi-Fi unit wins again */
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp");
    rfm_session_restart(h.s, h.now);
    step(&h, 3000);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_session_frame_link(h.s) == tl->id &&
           rfm_fake_session(h.f[1]) == 2, "state %s, frame link %d", rfm_session_state_name(rfm_session_state(h.s)),
           rfm_session_frame_link(h.s));
    teardown(&h);
}

/* TCP's stalls (the owner's FM-1 over Wi-Fi, 2026-11-19): a segment lost on the radio comes back by retransmission a
 * second or two later, so nothing from the unit arrives meanwhile (FRAME_ACKs, PANEL_Rs, SESSION's ACK), the
 * connection up. Before: "no PANEL_R for 1600 ms" restarted the session, and a SESSION resent after 400 ms restarted
 * the unit's session behind the first one's late ACK ("shadow reset"), every few seconds. Now: stalls of up to 3 s,
 * every 4 s, with the screen busy, and one right at a session's start: one session all along, the screen converges */
static void test_tcp_stalls(void)
{
    static uint16_t img[FR_N];
    h_t h;
    rfm_session_cfg_t sc;
    rfm_fake_cfg_t fc;
    rfm_session_stats_t st;
    rfm_fake_stats_t fs;
    hl_t *tl;
    uint32_t t, k;
    rfm_session_cfg_default(&sc);
    setup(&h, &sc);
    default_fake(&fc);
    fc.tcp = 1;
    fc.bk_body_max = 4096;
    fc.bk_rate_bps = 200000;
    h.f[0] = rfm_fake_new(&fc);
    h.nf = 1;
    tl = &h.links[h.nl++];
    tl->h = &h;
    tl->fake = 0;
    tl->kind = RFM_LINK_TCP;
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp");
    step(&h, 5);                                        /* HELLO answered, SESSION sent: */
    h.stall_until = h.now + 1500;                       /* its ACK held back 1.5 s */
    step(&h, 1600);
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(h.f[0], &fs);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && st.sessions == 1 && fs.sessions_started == 1,
           "state %s, sessions %u, the unit's %u", rfm_session_state_name(rfm_session_state(h.s)), st.sessions,
           fs.sessions_started);
    for (t = 0; t < 400; t++) {                         /* 20 s of a busy screen, a stall every 4 s */
        if (t % 80 == 20)
            h.stall_until = h.now + 1000 + 500 * (t / 80);   /* 1, 1.5, 2, 2.5, 3 s */
        fr_ui(img, t);
        rfm_session_set_frame(h.s, img);
        step(&h, 50);
    }
    CHECK(run_until_converged(&h, h.f[0], img, 6000));
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(h.f[0], &fs);
    CHECKF(st.sessions == 1 && st.lost == 0 && st.shadow_resets == 0 && fs.sessions_started == 1 &&
           fs.keepalive_expired == 0 && rfm_fake_session(h.f[0]) == 2,
           "sessions %u (unit %u), lost %u, shadow resets %u, keepalive expired %u", st.sessions,
           fs.sessions_started, st.lost, st.shadow_resets, fs.keepalive_expired);
    CHECKF(st.frames > 200 && st.acks + 2u >= st.frames, "frames %u acks %u", st.frames, st.acks);
    /* SESSION's ACK later than start_ms (a 6 s stall right after it): the host looks again (HELLO) and sends SESSION a
     * second time; the unit restarts twice, the host counts the ACKs (TCP keeps them in order): no "shadow reset" */
    rfm_session_restart(h.s, h.now);
    for (k = 0; k < 400 && rfm_session_state(h.s) != RFM_S_STARTING; k++)
        step(&h, 1);
    h.stall_until = h.now + 6000;
    step(&h, 9000);
    for (t = 0; t < 40; t++) {
        fr_ui(img, 1000 + t);
        rfm_session_set_frame(h.s, img);
        step(&h, 50);
    }
    CHECK(run_until_converged(&h, h.f[0], img, 6000));
    rfm_session_stats(h.s, &st);
    rfm_fake_stats(h.f[0], &fs);
    CHECKF(rfm_session_state(h.s) == RFM_S_ACTIVE && st.shadow_resets == 0 && fs.sessions_started >= 3,
           "state %s, shadow resets %u, the unit's sessions %u", rfm_session_state_name(rfm_session_state(h.s)),
           st.shadow_resets, fs.sessions_started);
    /* a unit that really went quiet (the connection up): given up after RFM_TCP_LOST_MS, not before */
    h.stall_until = h.now + 100000;
    for (k = 0; k < RFM_TCP_HEARTBEAT_MS - 200; k += 100)
        step(&h, 100);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    step(&h, RFM_TCP_LOST_MS);
    rfm_session_stats(h.s, &st);
    CHECK(st.lost >= 1 && rfm_session_state(h.s) != RFM_S_ACTIVE);
    teardown(&h);
}

/* Wi-Fi setup over a unit's USB SysEx link (RemoteFM14Move's "Set up the FM-1's Wi-Fi", the FM-1 on the Move's
 * USB-A): WIFI requests sent with rfm_session_send beside the session, their WIFI_R to cb.msg, parsed. A scan and its
 * pages (long SSIDs: several pages, each small), a network set and joined (the password arrives whole), a wrong
 * password, the networks kept and forgotten; the same while the session runs over TCP on another unit, where SET over
 * TCP is refused */
typedef struct {
    uint8_t b[600];
    uint32_t n, got, link;
} wr_t;
static wr_t g_wr;
static void cb_wifi_msg(void *ctx, int link, uint8_t cmd, const uint8_t *b, uint32_t n)
{
    (void)ctx;
    if (cmd != RFM_WIFI_R || n > sizeof g_wr.b)
        return;
    memcpy(g_wr.b, b, n);
    g_wr.n = n;
    g_wr.got++;
    g_wr.link = (uint32_t)link;
}
static int wifi_ask(h_t *h, int link, const uint8_t *body, uint32_t n, uint32_t ms)
{
    const uint32_t got = g_wr.got;
    if (rfm_session_send(h->s, link, RFM_WIFI, body, n))
        return -1;
    step(h, ms);
    return g_wr.got > got ? 0 : -1;
}
static void test_wifi_setup(void)
{
    h_t h;
    rfm_session_cfg_t sc;
    rfm_session_cb_t cb;
    rfm_fake_cfg_t fc;
    rfm_wifi_list_t wl;
    rfm_wifi_state_t ws;
    uint8_t q[RFM_WIFI_BODY_MAX];
    uint32_t n, first, seen, pages, max_len;
    int usb, i;
    hl_t *tl;
    char names[16][33];
    rfm_session_cfg_default(&sc);
    sc.slow_link = 1;
    setup(&h, &sc);
    rfm_session_free(h.s);                              /* (again, with cb.msg) */
    memset(&cb, 0, sizeof cb);
    cb.ctx = &h;
    cb.state = cb_state;
    cb.log = cb_log;
    cb.msg = cb_wifi_msg;
    h.s = rfm_session_new(&sc, &cb);
    default_fake(&fc);
    fc.has_bulk = 0;
    fc.wifi = 1;
    fc.wifi_ip = 0x0100007Fu;                           /* 127.0.0.1 */
    fc.wifi_port = 7745;
    fc.wifi_nets = "Dogsontheroof:-52:1:6;Phone hotspot with a long name:-60:1:1;Cafe:-71:0:11;"
                   "Neighbour network number one:-80:1:3;Neighbour network number two:-82:1:9;"
                   "Neighbour network number three:-85:1:13";
    add_fake(&h, &fc);
    usb = h.links[0].id;
    step(&h, 600);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE);
    CHECK(rfm_session_link_hello(h.s, usb, h.now, NULL) && (rfm_session_link_hello(h.s, usb, h.now, NULL)->caps &
                                                             RFM_CAP_WIFI));
    /* the state: on, no network */
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_get(q), 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0);
    CHECKF(ws.op == RFM_WIFI_GET && ws.status == RFM_WIFI_OK && ws.state == RFM_WIFI_ST_ON && !ws.ssid[0],
           "op %u status %u state %u", ws.op, ws.status, ws.state);
    /* a scan: asked, then its pages once done (each page small: the Move's USB-A loses longer bursts) */
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_scan(q, 0), 100) == 0 && rfm_parse_wifi_list(g_wr.b, g_wr.n, &wl) == 0);
    CHECK(wl.op == RFM_WIFI_SCAN && wl.status == RFM_WIFI_OK && wl.scanning == 1);
    step(&h, 1000);
    first = 0, seen = 0, pages = 0, max_len = 0;
    do {
        CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_list(q, RFM_WIFI_LIST_SCAN, first), 100) == 0);
        CHECK(rfm_parse_wifi_list(g_wr.b, g_wr.n, &wl) == 0 && wl.first == first && !wl.scanning);
        if (g_wr.n > max_len)
            max_len = g_wr.n;
        for (i = 0; i < wl.count && seen < 16u; i++)
            memcpy(names[seen++], wl.net[i].ssid, 33);
        first += wl.count;
        pages++;
    } while (wl.count && first < wl.total && pages < 10);
    CHECKF(seen == 6 && wl.total == 6 && pages >= 2 && max_len <= RFM_WIFI_LIST_HDR + RFM_WIFI_PAGE_MAX,
           "%u networks in %u pages, the longest %u bytes", seen, pages, max_len);
    CHECK(!strcmp(names[0], "Dogsontheroof") && !strcmp(names[5], "Neighbour network number three"));
    /* a network set: joined, kept, with its password whole */
    n = rfm_build_wifi_set(q, "Phone hotspot with a long name", "fake-pass-0123");
    CHECK(n == 3u + 30u + 14u);
    CHECK(wifi_ask(&h, usb, q, n, 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0);
    memset(q, 0, sizeof q);
    CHECKF(ws.op == RFM_WIFI_SET && ws.status == RFM_WIFI_OK && ws.state == RFM_WIFI_ST_JOINING,
           "SET: status %u state %u", ws.status, ws.state);
    step(&h, 1600);
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_get(q), 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0);
    CHECKF(ws.state == RFM_WIFI_ST_CONNECTED && !strcmp(ws.ssid, "Phone hotspot with a long name") && ws.ip[0] == 127 &&
           ws.ip[3] == 1 && ws.tcp_port == 7745 && ws.saved == 1, "state %u ssid %s ip %u.%u.%u.%u:%u saved %u",
           ws.state, ws.ssid, ws.ip[0], ws.ip[1], ws.ip[2], ws.ip[3], ws.tcp_port, ws.saved);
    CHECK(rfm_fake_wifi_pass_is(h.f[0], "Phone hotspot with a long name", "fake-pass-0123"));
    /* a wrong password (too short for a secured network): failed, and why */
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_set(q, "Dogsontheroof", "short"), 100) == 0);
    step(&h, 1600);
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_get(q), 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0);
    CHECKF(ws.state == RFM_WIFI_ST_FAILED && !strcmp(ws.why, "wrong password?"), "state %u why %s", ws.state, ws.why);
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_set(q, "Dogsontheroof", "fake-home-pass"), 1700) == 0);
    /* the networks kept: the most recent first, as a page and as SAVED; one forgotten */
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_list(q, RFM_WIFI_LIST_KEPT, 0), 100) == 0 &&
          rfm_parse_wifi_list(g_wr.b, g_wr.n, &wl) == 0);
    CHECKF(wl.total == 2 && wl.count == 2 && !strcmp(wl.net[0].ssid, "Dogsontheroof") &&
           (wl.net[0].flags & (RFM_WIFI_F_KEPT | RFM_WIFI_F_JOINED | RFM_WIFI_F_SECURED)) ==
               (RFM_WIFI_F_KEPT | RFM_WIFI_F_JOINED | RFM_WIFI_F_SECURED), "kept %u, first %s flags %u", wl.total,
           wl.net[0].ssid, wl.net[0].flags);
    q[0] = RFM_WIFI_SAVED;
    CHECK(wifi_ask(&h, usb, q, 1, 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0 && ws.nkept == 2 &&
          !strcmp(ws.kept[1], "Phone hotspot with a long name"));
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_forget(q, 1), 100) == 0 && rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0 &&
          ws.status == RFM_WIFI_OK && ws.saved == 1);
    CHECK(rfm_build_wifi_set(q, "", "x") == 0 && rfm_build_wifi_set(q, "a", "0123456789012345678901234567890123456789"
                                                                         "012345678901234567890123") == 0);
    /* the session over TCP on a Wi-Fi unit: WIFI still goes to the USB unit beside it; SET over TCP refused */
    default_fake(&fc);
    fc.tcp = 1;
    fc.wifi = 1;
    h.f[1] = rfm_fake_new(&fc);
    h.nf = 2;
    tl = &h.links[h.nl++];
    tl->h = &h;
    tl->fake = 1;
    tl->kind = RFM_LINK_TCP;
    tl->id = rfm_session_add_link(h.s, RFM_LINK_TCP, w, tl, "tcp");
    rfm_session_restart(h.s, h.now);
    step(&h, 1500);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_session_frame_link(h.s) == tl->id);
    CHECK(rfm_session_hello_link(h.s, usb) == 0);
    step(&h, 50);
    CHECK(rfm_session_link_hello(h.s, usb, h.now, NULL) != NULL);
    CHECK(wifi_ask(&h, usb, q, rfm_build_wifi_get(q), 100) == 0 && g_wr.link == (uint32_t)usb &&
          rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0 && ws.state == RFM_WIFI_ST_CONNECTED);
    CHECK(wifi_ask(&h, tl->id, q, rfm_build_wifi_set(q, "Cafe", ""), 100) == 0 &&
          rfm_parse_wifi_state(g_wr.b, g_wr.n, &ws) == 0 && ws.status == RFM_WIFI_NOT_HERE);
    CHECK(rfm_session_state(h.s) == RFM_S_ACTIVE && rfm_session_frame_link(h.s) == tl->id);
    teardown(&h);
}

/* RFM_CAP_HOST_ID: two hosts share one unit, as two apps share a MIDI port (the unit's SysEx goes to both; the bulk
 * pipe is the first host's alone). The second host's session takes the unit; the first hears so (a PANEL_R naming
 * the other host, on its bulk link) and goes quiet (TAKEN) instead of starting again: no fight. restart() takes it
 * back. A unit without the id: as before (no TAKEN) */
typedef struct { rfm_fake_t *f; int bk; } two_l_t;
static uint32_t g_two_now;
static int two_w(void *ctx, const uint8_t *p, uint32_t n)
{
    two_l_t *l = (two_l_t *)ctx;
    if (l->bk)
        rfm_fake_rx_bk(l->f, p, n, g_two_now);
    else
        rfm_fake_rx_sx(l->f, p, n, g_two_now);
    return 0;
}
static uint32_t g_two_taken[2];
static void two_state(void *ctx, int st, const char *why)
{
    (void)why;
    if (st == RFM_S_TAKEN)
        g_two_taken[(intptr_t)ctx]++;
}
static void test_two_hosts(int unit_has_id)
{
    static uint8_t buf[300000];
    rfm_fake_cfg_t fc;
    rfm_session_cfg_t sc;
    rfm_session_cb_t cb;
    rfm_session_t *s[2];
    rfm_fake_stats_t fs;
    two_l_t sx, bk;
    int sx1, bk1, sx2, i;
    uint32_t t, started;
    static uint16_t img[FR_N];
    default_fake(&fc);
    fc.host_id = unit_has_id;
    sx.f = bk.f = rfm_fake_new(&fc);
    sx.bk = 0, bk.bk = 1;
    memset(&cb, 0, sizeof cb);
    cb.state = two_state;
    g_two_taken[0] = g_two_taken[1] = 0;
    g_two_now = 1000;
    rfm_session_cfg_default(&sc);
    sc.host_id = 0x11111111u;
    cb.ctx = (void *)(intptr_t)0;
    s[0] = rfm_session_new(&sc, &cb);
    sc.host_id = 0x22222222u;
    sc.transport = RFM_T_MIDI;
    cb.ctx = (void *)(intptr_t)1;
    s[1] = rfm_session_new(&sc, &cb);
    sx1 = rfm_session_add_link(s[0], RFM_LINK_SX, two_w, &sx, "midi");
    bk1 = rfm_session_add_link(s[0], RFM_LINK_BK, two_w, &bk, "bulk");
    sx2 = rfm_session_add_link(s[1], RFM_LINK_SX, two_w, &sx, "midi");
    for (i = 0; i < FR_N; i++)
        img[i] = (uint16_t)(i * 7u);
    rfm_session_set_frame(s[0], img);
    rfm_session_set_frame(s[1], img);
#define TWO_STEP(ms, on1, on2)                                                                     \
    for (t = 0; t < (ms); t++) {                                                                  \
        uint32_t n;                                                                               \
        g_two_now++;                                                                              \
        rfm_fake_poll(sx.f, g_two_now);                                                           \
        if ((n = rfm_fake_take_sx(sx.f, buf, sizeof buf))) {                                      \
            rfm_session_rx(s[0], sx1, buf, n, g_two_now);                                         \
            rfm_session_rx(s[1], sx2, buf, n, g_two_now);                                         \
        }                                                                                         \
        if ((n = rfm_fake_take_bk(sx.f, buf, sizeof buf)))                                        \
            rfm_session_rx(s[0], bk1, buf, n, g_two_now);                                         \
        if (on1) rfm_session_poll(s[0], g_two_now);                                               \
        if (on2) rfm_session_poll(s[1], g_two_now);                                               \
    }
    TWO_STEP(300, 1, 0);
    CHECK(rfm_session_state(s[0]) == RFM_S_ACTIVE && rfm_fake_session(sx.f) == 2);
    CHECK(!unit_has_id || rfm_fake_owner(sx.f) == 0x11111111u);
    TWO_STEP(300, 1, 1);                                /* the second host starts */
    TWO_STEP(5000, 1, 1);
    rfm_fake_stats(sx.f, &fs);
    started = fs.sessions_started;
    if (unit_has_id) {
        CHECK(rfm_session_state(s[1]) == RFM_S_ACTIVE && rfm_session_state(s[0]) == RFM_S_TAKEN && g_two_taken[0] == 1);
        CHECK(rfm_fake_session(sx.f) == 1 && rfm_fake_owner(sx.f) == 0x22222222u && started == 2 && fs.taken == 1);
        CHECK(shadow_is(sx.f, img));                    /* (the second host's screen, whole) */
        /* the first host's user takes it back */
        rfm_session_restart(s[0], g_two_now);
        TWO_STEP(2000, 1, 1);
        rfm_fake_stats(sx.f, &fs);
        CHECK(rfm_session_state(s[0]) == RFM_S_ACTIVE && rfm_session_state(s[1]) == RFM_S_TAKEN);
        CHECK(rfm_fake_owner(sx.f) == 0x11111111u && fs.sessions_started == 3 && g_two_taken[1] == 1);
        /* the quiet host stops: nothing goes to the unit, the session stays the first host's */
        rfm_session_stop(s[1], g_two_now);
        TWO_STEP(500, 1, 1);
        CHECK(rfm_fake_session(sx.f) == 2 && rfm_session_state(s[1]) == RFM_S_STOPPED);
    } else {
        /* as before: both believe they have it (the first hears the second's PANEL_Rs on the shared port) and both
         * keep sending: the fight the host id ends */
        CHECK(g_two_taken[0] == 0 && g_two_taken[1] == 0 && rfm_session_state(s[0]) == RFM_S_ACTIVE &&
              rfm_session_state(s[1]) == RFM_S_ACTIVE);
    }
#undef TWO_STEP
    rfm_session_free(s[0]);
    rfm_session_free(s[1]);
    rfm_fake_free(sx.f);
}

int main(void)
{
    test_discovery_and_frames();
    test_sysex_flow();
    test_panel_events();
    test_touch();
    test_midi_in(0);
    test_midi_in(1);
    test_faults(1);
    test_faults(0);
    test_not_found();
    test_link_failure();
    test_bluetooth(1);
    test_bluetooth(0);
    test_bluetooth_lossy();
    test_bluetooth_hold();
    test_usb_before_bluetooth();
    test_slow_link(1);
    test_slow_link(0);
    test_tcp();
    test_tcp_over_usb();
    test_tcp_stalls();
    test_wifi_setup();
    test_two_hosts(1);
    test_two_hosts(0);
    return check_done("test_session");
}
