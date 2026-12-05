/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* The host session state machine. See rfm/session.h. */
#include "rfm/session.h"
#include "rfm/audio.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_FLIGHT 8u

typedef struct link {
    int used, alive, kind, id;
    rfm_write_fn write;
    void *ctx;
    char name[64];
    rfm_rx_t *rx;
    uint32_t tx_seq;
    uint32_t acks_due;                                  /* (TCP) SESSIONs sent on this stream not yet acknowledged */
    int hello_got, hello_ok;
    rfm_hello_t hello;
    uint32_t t_hello;                                   /* when its HELLO_R came */
    struct rfm_session *s;
} link_t;

typedef struct {
    uint16_t frame;
    uint32_t t, body, msgs, wire;
} flight_t;

struct rfm_session {
    rfm_session_cfg_t cfg;
    rfm_session_cb_t cb;
    link_t links[RFM_MAX_LINKS];
    int state, frame_link, midi_link, link_lost;
    rfm_hello_t hello;
    uint32_t now, t_state, t_sent, t_touch;            /* (t_touch: the last TOUCH sent) */
    int tries, first_round;
    uint32_t last_tx, last_rx, last_led_tx, last_panel_r, next_frame, period;
    uint16_t frame_no;
    flight_t fl[MAX_FLIGHT];
    uint32_t nfl, max_in_flight;
    uint32_t cur_body, cur_msgs, cur_wire;              /* the frame being emitted */
    int ble;                                            /* the frame link is Bluetooth: paced for it */
    int tcp;                                            /* the frame link is TCP (the Wi-Fi build): its events PANEL_EV */
    int slow;                                           /* cfg.slow_link on a SysEx frame link that is not Bluetooth */
    int paced;                                          /* ble || slow: Bluetooth's pacing */
    uint32_t rate;                                      /* body bytes a second while paced */
    uint32_t fperiod, wire_cap, wire_frame_max;         /* the frame period; the cap on unacknowledged TILES bytes
                                                         * (0: none) and the largest frame sent under it */
    uint32_t start_ms, heartbeat_ms, lost_ms;           /* cfg's, raised for Bluetooth */
    uint32_t t_busy;                                    /* the last poll with a changed tile to send */
    int expect_reset;
    rfm_leds_t leds, leds_sent;
    int leds_valid;
    rfm_screen_t *screen;
    rfm_panel_t panel;
    uint32_t body_max, budget;
    rfm_session_stats_t st;
    /* Bluetooth audio: AUDIO_MODE on sent (and not off since); the unit confirmed it; when sent; tries this session */
    int audio_asked, audio_on;
    uint32_t t_audio, audio_tries;
    rfm_audio_enc_t *enc;
    uint8_t tx[RFM_BK_HDR_LEN + RFM_BK_BODY_MAX + 64];
};

static const char *state_names[] = {"discover", "starting", "active", "stopping", "stopped", "taken"};
const char *rfm_session_state_name(int st) { return st >= 0 && st <= RFM_S_TAKEN ? state_names[st] : "?"; }

void rfm_session_cfg_default(rfm_session_cfg_t *c)
{
    memset(c, 0, sizeof *c);
    c->fps = 20;
    c->keepalive_ms = RFM_KEEPALIVE_MS_DEFAULT;
    c->hello_ms = 300;
    c->retry_ms = 1000;
    c->start_ms = 400;
    c->ack_timeout_ms = 1000;
    c->lost_ms = 2000;
    c->heartbeat_ms = 1600;
    c->stop_ms = 300;
    c->settle_ms = 60;
    c->transport = RFM_T_AUTO;
    c->host_name = "fm1remote";
    c->ble_colors = RFM_BLE_COLORS;
    c->ble_refine_ms = RFM_BLE_REFINE_MS;
    c->ble_hold = 1;
    c->key_touch = RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS;
    c->audio_div = RFM_AUDIO_DIV_DEFAULT;
    c->audio_buffer_ms = RFM_AUDIO_BUF_MS_DEFAULT;
    c->slow_bps = RFM_SLOW_BPS_DEFAULT;
    c->slow_wire_cap = RFM_SLOW_WIRE_CAP_DEFAULT;
}

static void logf_(rfm_session_t *s, const char *fmt, ...)
{
    char b[200];
    va_list ap;
    if (!s->cb.log)
        return;
    va_start(ap, fmt);
    vsnprintf(b, sizeof b, fmt, ap);
    va_end(ap);
    s->cb.log(s->cb.ctx, b);
}

static int after(uint32_t now, uint32_t t, uint32_t ms) { return (int32_t)(now - t) >= (int32_t)ms; }
static uint32_t min_nz(uint32_t a, uint32_t b) { return !b ? a : !a ? b : a < b ? a : b; }
static uint32_t max_u(uint32_t a, uint32_t b) { return a > b ? a : b; }

static void set_state(rfm_session_t *s, int st, const char *why)
{
    s->state = st;
    s->t_state = s->now;
    if (s->cb.state)
        s->cb.state(s->cb.ctx, st, why);
}

/* ---------------------------------------------------------------- sending ---- */
static int send_msg(rfm_session_t *s, int id, uint8_t cmd, const uint8_t *body, uint32_t n)
{
    link_t *l;
    uint32_t len;
    if (id < 0 || id >= RFM_MAX_LINKS)
        return -1;
    l = &s->links[id];
    if (!l->used || !l->alive)
        return -1;
    if (l->kind != RFM_LINK_SX)                         /* bulk, or the bulk framing over TCP */
        len = rfm_bk_frame(cmd, body, n, l->tx_seq++, s->tx);
    else
        len = rfm_sx_frame(cmd, body, n, s->tx);
    if (l->write(l->ctx, s->tx, len)) {
        l->alive = 0;
        if (id == s->frame_link || id == s->midi_link)
            s->link_lost = 1;
        logf_(s, "link %s: write failed", l->name);
        return -1;
    }
    s->st.wire_bytes += len;
    if (cmd == RFM_TILES)
        s->cur_wire += len;
    if (id == s->frame_link)
        s->last_tx = s->now;
    return 0;
}

static void send_hellos(rfm_session_t *s)
{
    uint8_t b[16];
    uint32_t n = rfm_build_hello(b, s->cfg.host_name);
    int i;
    for (i = 0; i < RFM_MAX_LINKS; i++) {
        link_t *l = &s->links[i];
        if (!l->used || !l->alive)
            continue;
        l->hello_got = l->hello_ok = 0;
        rfm_rx_reset(l->rx);
        send_msg(s, i, RFM_HELLO, b, n);
    }
}

/* the host id (cfg.host_id, else made up once: the session's address and the clock, never 0) */
static uint32_t host_id(rfm_session_t *s)
{
    if (!s->cfg.host_id) {
        uint32_t h = 2166136261u ^ (uint32_t)(uintptr_t)s, i;
        uint32_t v[2] = {(uint32_t)((uint64_t)(uintptr_t)s >> 32), s->now};
        for (i = 0; i < 8u; i++)
            h = (h ^ (v[i >> 2] >> (8u * (i & 3u)) & 0xFFu)) * 16777619u;
        s->cfg.host_id = h ? h : 1u;
    }
    return s->cfg.host_id;
}

static void send_session(rfm_session_t *s, int start)
{
    uint8_t b[RFM_SESSION_LEN_HOST];
    const uint32_t n = rfm_build_session_host(b, start, !start ? 0u : s->tcp && s->cfg.keepalive_ms
                                                   ? max_u(s->cfg.keepalive_ms, RFM_TCP_KEEPALIVE_MS) : s->cfg.keepalive_ms,
                                              (s->hello.caps & RFM_CAP_HOST_ID) ? host_id(s) : 0u);
    if (!send_msg(s, s->frame_link, RFM_SESSION, b, n) && s->tcp)
        s->links[s->frame_link].acks_due++;             /* (TCP is in order: the last ACK answers the last SESSION) */
    s->t_sent = s->now;
}

static void send_leds(rfm_session_t *s)
{
    uint8_t b[RFM_LEDS_LEN];
    rfm_build_leds(b, &s->leds);
    if (!send_msg(s, s->frame_link, RFM_LEDS, b, RFM_LEDS_LEN)) {
        s->leds_sent = s->leds;
        s->last_led_tx = s->now;
        s->st.leds_sent++;
    }
}

static void emit_tiles(void *ctx, const uint8_t *body, uint32_t n, int last)
{
    rfm_session_t *s = (rfm_session_t *)ctx;
    (void)last;
    send_msg(s, s->frame_link, RFM_TILES, body, n);
    s->cur_body += n;
    s->cur_msgs++;
    s->st.msgs++;
}

/* whole screen changes (HOLD): a paced frame link (Bluetooth or cfg.slow_link), the option on, a unit that has it */
static int hold_on(const rfm_session_t *s)
{
    return s->frame_link >= 0 && s->paced && s->cfg.ble_hold && (s->hello.caps & RFM_CAP_HOLD);
}

/* ---------------------------------------------------------------- states ---- */
static void enter_discover(rfm_session_t *s, const char *why)
{
    s->audio_asked = s->audio_on = 0;                   /* (the unit leaves the mode with its session) */
    s->st.audio = 0;
    s->frame_link = s->midi_link = -1;
    s->nfl = 0;
    s->link_lost = 0;
    if (!s->first_round && s->cb.rescan)
        s->cb.rescan(s->cb.ctx);
    s->first_round = 0;
    s->st.discoveries++;
    set_state(s, RFM_S_DISCOVER, why);
    send_hellos(s);
    s->t_sent = s->now;
}

static void enter_starting(rfm_session_t *s, const char *why)
{
    s->audio_asked = s->audio_on = 0;
    s->st.audio = 0;
    s->tries = 1;
    s->nfl = 0;
    set_state(s, RFM_S_STARTING, why);
    send_session(s, 1);
}

/* TOUCH: what cfg.key_touch asks; the panel reports it at once (PANEL_R corrects it if the unit did not take it) */
static void send_touch(rfm_session_t *s)
{
    uint8_t b[RFM_TOUCH_LEN];
    rfm_build_touch(b, s->cfg.key_touch);
    if (!send_msg(s, s->frame_link, RFM_TOUCH, b, RFM_TOUCH_LEN))
        s->st.touch_sent++;
    s->panel.touch = b[0];
    s->st.touch = b[0];
    s->t_touch = s->now;
}

/* Bluetooth audio wanted now: the option, an active session on a Bluetooth link, a unit that has it, not refused */
static int audio_wanted(const rfm_session_t *s)
{
    return s->cfg.ble_audio && s->state == RFM_S_ACTIVE && s->frame_link >= 0 && s->ble &&
           (s->hello.caps & RFM_CAP_BLE_AUDIO) && s->audio_tries <= RFM_AUDIO_TRIES;
}

static void send_audio_mode(rfm_session_t *s, int on)
{
    uint8_t b[RFM_AUDIO_MODE_LEN];
    rfm_build_audio_mode(b, on, s->cfg.audio_flags, s->cfg.audio_div, s->cfg.audio_buffer_ms);
    send_msg(s, s->frame_link, RFM_AUDIO_MODE, b, RFM_AUDIO_MODE_LEN);
    s->t_audio = s->now;
    if (on) {
        s->audio_asked = 1;
        s->audio_tries++;
        return;
    }
    /* off: the unit's shadow is black now, its next FRAME_ACK says so; the whole screen again */
    s->audio_asked = s->audio_on = 0;
    s->st.audio = 0;
    s->nfl = 0;
    s->expect_reset = 1;
    rfm_screen_reset_black(s->screen);
    s->next_frame = s->now;
    logf_(s, "audio mode off: the screen again");
}

static void enter_active(rfm_session_t *s)
{
    s->frame_no = 0;
    s->nfl = 0;
    s->expect_reset = 1;
    rfm_screen_reset_black(s->screen);                 /* the unit cleared its screen and shadow */
    rfm_panel_reset(&s->panel);
    memset(&s->leds_sent, 0, sizeof s->leds_sent);     /* .. and turned every LED off */
    s->last_led_tx = s->now - 1000u;
    s->next_frame = s->now;
    s->last_rx = s->now;
    s->last_tx = s->now;
    s->last_panel_r = s->now;
    s->t_busy = s->now;
    s->st.sessions++;
    s->audio_asked = s->audio_on = 0;                   /* (a session starts without it) */
    s->audio_tries = 0;
    s->st.audio = 0;
    set_state(s, RFM_S_ACTIVE, "session started");
    if (s->cfg.key_touch && (s->hello.caps & RFM_CAP_TOUCH))
        send_touch(s);                                  /* (every session starts without it) */
}


static uint32_t wire_in_flight(const rfm_session_t *s)
{
    uint32_t i, n = 0;
    for (i = 0; i < s->nfl; i++)
        n += s->fl[i].wire;
    return n;
}

/* a paced link's rate, body bytes a second: Bluetooth's budget is 100 ms of it (RFM_BUDGET_BLE_BPS by default);
 * a slow link's is cfg.slow_bps */
static uint32_t ble_rate(const rfm_session_t *s) { return s->rate ? s->rate : 1u; }

/* the oldest frame's FRAME_ACK is late: over a paced link it scales with what is queued ahead of it at the rate */
static uint32_t ack_timeout(const rfm_session_t *s)
{
    if (s->tcp)                                         /* (a reliable stream: a late ACK is a stall, not a loss) */
        return max_u(s->cfg.ack_timeout_ms, RFM_TCP_ACK_MIN_MS);
    if (!s->paced)
        return s->cfg.ack_timeout_ms;
    return max_u(max_u(s->cfg.ack_timeout_ms, RFM_BLE_ACK_MIN_MS), 500u + 3000u * wire_in_flight(s) / ble_rate(s));
}

/* the refinement of reduced tiles (rfm/session.h): queued once nothing changed for ble_refine_ms (at once when the
 * link went lossless), dropped while tiles change; the frame check sends a refinement alone in flight */
static void refine_poll(rfm_session_t *s, uint32_t now)
{
    const uint32_t refining = rfm_screen_refining(s->screen), lossy = rfm_screen_lossy(s->screen);
    if (rfm_screen_pending(s->screen) > refining) {
        s->t_busy = now;
        if (refining)
            rfm_screen_refine(s->screen, 0);
        return;
    }
    if (!refining && (!lossy || s->cfg.ble_refine_ms) && rfm_screen_inexact(s->screen) &&
        after(now, s->t_busy, lossy ? s->cfg.ble_refine_ms : 0u))
        rfm_screen_refine(s->screen, 1);
}

static int decide(rfm_session_t *s)
{
    int i, sx = -1, bk = -1, tcp = -1, frame;
    for (i = 0; i < RFM_MAX_LINKS; i++) {
        const link_t *l = &s->links[i];
        if (!l->used || !l->alive || !l->hello_ok)
            continue;
        if (l->kind == RFM_LINK_SX && (sx < 0 || (rfm_hello_is_ble(&s->links[sx].hello) &&
                                                  !rfm_hello_is_ble(&l->hello))))
            sx = i;                                     /* a USB port of the unit before its Bluetooth one */
        if (l->kind == RFM_LINK_BK && bk < 0)
            bk = i;
        if (l->kind == RFM_LINK_TCP && tcp < 0)
            tcp = i;
    }
    frame = s->cfg.transport == RFM_T_MIDI ? sx : s->cfg.transport == RFM_T_BULK ? bk
          : s->cfg.transport == RFM_T_TCP ? tcp : bk >= 0 ? bk : tcp >= 0 ? tcp : sx;
    if (frame < 0)
        return 0;
    s->frame_link = frame;
    s->tcp = s->links[frame].kind == RFM_LINK_TCP;
    s->midi_link = s->tcp ? frame : sx;                 /* (TCP: the panel's events come as PANEL_EV on it) */
    s->hello = s->links[frame].hello;
    if (s->links[frame].kind != RFM_LINK_SX) {
        s->body_max = min_nz(s->cfg.bk_body_max ? s->cfg.bk_body_max : RFM_BK_BODY_MAX, s->hello.bk_body_max);
        if (s->body_max > RFM_BK_BODY_MAX)
            s->body_max = RFM_BK_BODY_MAX;
    } else {
        s->body_max = min_nz(s->cfg.sx_body_max ? s->cfg.sx_body_max : RFM_SX_BODY_MAX, s->hello.sx_body_max);
        if (s->body_max > RFM_SX_BODY_MAX)
            s->body_max = RFM_SX_BODY_MAX;
    }
    s->ble = s->links[frame].kind == RFM_LINK_SX && rfm_hello_is_ble(&s->hello);
    s->slow = s->links[frame].kind == RFM_LINK_SX && !s->ble && s->cfg.slow_link;
    s->paced = s->ble || s->slow;
    s->fperiod = s->period;
    s->wire_cap = 0;
    s->rate = 0;
    s->start_ms = s->cfg.start_ms;
    s->heartbeat_ms = s->cfg.heartbeat_ms;
    s->lost_ms = s->cfg.lost_ms;
    if (s->paced) {
        s->fperiod = max_u(s->period, 1000u / RFM_BLE_FPS);
        if (s->ble) {
            const int fast = (s->hello.caps & RFM_CAP_BLE_FAST) != 0;
            s->budget = s->cfg.budget ? s->cfg.budget : (fast ? RFM_BUDGET_BLE_FAST_BPS : RFM_BUDGET_BLE_BPS) / 10u;
            if (s->budget > (fast ? RFM_BLE_FAST_BUDGET_MAX : RFM_BLE_BUDGET_MAX))
                s->budget = fast ? RFM_BLE_FAST_BUDGET_MAX : RFM_BLE_BUDGET_MAX;
            s->wire_cap = fast ? RFM_BLE_FAST_WIRE_CAP : RFM_BLE_WIRE_CAP;
            s->rate = s->budget * 10u;
        } else {                                        /* the slow link: its own rate and cap */
            s->rate = s->cfg.slow_bps ? s->cfg.slow_bps : RFM_SLOW_BPS_DEFAULT;
            s->wire_cap = s->cfg.slow_wire_cap ? s->cfg.slow_wire_cap : RFM_SLOW_WIRE_CAP_DEFAULT;
            s->budget = s->cfg.budget ? s->cfg.budget : s->rate / 10u;
            if (s->budget > s->wire_cap / 2u)          /* a frame stays well under the cap */
                s->budget = s->wire_cap / 2u;
        }
        if (!s->budget)
            s->budget = 1;
        /* a frame is one body of at most 4 + max(budget, a RAW tile) bytes while body_max allows it */
        s->wire_frame_max = rfm_sx_size(RFM_TILES_HDR + max_u(s->budget, RFM_RECT_HDR + 2u * RFM_TILE * RFM_TILE));
        s->start_ms = max_u(s->start_ms, 1000u);
        if (s->heartbeat_ms)
            s->heartbeat_ms = max_u(s->heartbeat_ms, 2500u);
        s->lost_ms = max_u(s->lost_ms, 3000u);
    } else if (s->tcp) {                                /* TCP over Wi-Fi: not paced, but its stalls waited out */
        s->budget = s->cfg.budget ? s->cfg.budget : RFM_BUDGET_TCP_BPS / (s->cfg.fps ? s->cfg.fps : 20u);
        if ((s->hello.caps & RFM_CAP_NET_FRAMES) && s->budget > RFM_NET_FRAME_MAX - 2048u)
            s->budget = RFM_NET_FRAME_MAX - 2048u;      /* (a frame the unit keeps whole: shown at once) */
        /* at most RFM_TCP_WIRE_CAP unacknowledged: two frames (the newest screen is encoded when a frame goes: never a
         * stale one queued behind a stall) */
        s->wire_cap = RFM_TCP_WIRE_CAP;
        s->wire_frame_max = RFM_BK_HDR_LEN * (s->budget / s->body_max + 2u) + RFM_TILES_HDR * (s->budget / s->body_max + 2u) +
                            s->budget + RFM_RECT_HDR + 2u * RFM_TILE * RFM_TILE;
        s->start_ms = max_u(s->start_ms, RFM_TCP_START_MS);
        if (s->heartbeat_ms)                            /* (PANEL_R every 500 ms: none for 4 s on a live connection
                                                         * means the session went elsewhere, e.g. a player on the
                                                         * unit's USB took it on a unit before 1e: take it back) */
            s->heartbeat_ms = max_u(s->heartbeat_ms, RFM_TCP_HEARTBEAT_MS);
        s->lost_ms = max_u(s->lost_ms, RFM_TCP_LOST_MS);
    } else {
        const uint32_t bps = s->tcp ? RFM_BUDGET_TCP_BPS
                           : s->links[frame].kind == RFM_LINK_BK ? RFM_BUDGET_BK_BPS : RFM_BUDGET_SX_BPS;
        s->budget = s->cfg.budget ? s->cfg.budget : bps / (s->cfg.fps ? s->cfg.fps : 20u);
    }
    if (!s->budget)
        s->budget = 1;
    rfm_screen_set_lossy(s->screen, s->paced ? s->cfg.ble_colors : 0u);
    rfm_screen_set_snapshot(s->screen, hold_on(s));
    s->max_in_flight = s->hello.max_in_flight ? s->hello.max_in_flight : RFM_FRAMES_IN_FLIGHT;
    if (s->max_in_flight > MAX_FLIGHT)
        s->max_in_flight = MAX_FLIGHT;
    logf_(s, "found %s (fw %s, caps 0x%x): frames on %s, panel on %s, body max %u, budget %u B/frame, %u in flight",
          s->hello.name, s->hello.fw_ver, s->hello.caps, s->links[frame].name,
          s->midi_link >= 0 ? s->links[s->midi_link].name : "none",
          s->body_max, s->budget, s->max_in_flight);
    if (s->paced) {
        char tiles[40] = "tiles exact";
        if (rfm_screen_lossy(s->screen))
            snprintf(tiles, sizeof tiles, "tiles reduced to %u colours", rfm_screen_lossy(s->screen));
        logf_(s, "%s link: %u B/s, budget %u B/frame, %u fps, cap %u B in flight, %s, %s",
              s->ble ? "Bluetooth" : "slow", ble_rate(s), s->budget, 1000u / s->fperiod, s->wire_cap, tiles,
              hold_on(s) ? "screen changes shown whole (HOLD)"
                         : s->hello.caps & RFM_CAP_HOLD ? "HOLD off" : "the unit has no HOLD (before 0.2.2)");
    }
    if (s->tcp && !(s->hello.caps & RFM_CAP_PANEL_EV))
        logf_(s, "TCP: the unit sends no PANEL_EV (a Wi-Fi build before phase 1): panel input from PANEL_R only");
    else if (sx < 0 && !s->tcp)
        logf_(s, "no MIDI link answered: panel input comes from PANEL_R only (every 500 ms)");
    return 1;
}

/* ---------------------------------------------------------------- receiving ---- */
static void on_event(void *ctx, const rfm_event_t *ev)
{
    rfm_session_t *s = (rfm_session_t *)ctx;
    s->st.events++;
    if (s->cb.event)
        s->cb.event(s->cb.ctx, ev);
}

static void on_midi(void *ctx, const uint8_t *m, uint32_t n)
{
    link_t *l = (link_t *)ctx;
    rfm_session_t *s = l->s;
    if (l->id != s->midi_link)
        return;
    if (rfm_panel_midi(&s->panel, m, n, s->now))
        s->last_rx = s->now;
}

static void on_frame_ack(rfm_session_t *s, const rfm_frame_ack_t *a)
{
    uint32_t i, k;
    for (i = 0; i < s->nfl && s->fl[i].frame != a->frame; i++)
        ;
    if (i == s->nfl) {
        logf_(s, "FRAME_ACK %u: not in flight", a->frame);
        return;
    }
    {
        const uint32_t lat = s->now - s->fl[i].t;
        s->st.acks++;
        s->st.ack_ms_sum += lat;
        if (lat > s->st.ack_ms_max)
            s->st.ack_ms_max = lat;
        s->st.last_ack_ms = lat;
    }
    if (i > 0) {                                        /* an older frame never acknowledged: lost somewhere */
        logf_(s, "FRAME_ACK %u before %u: resending the screen", a->frame, s->fl[0].frame);
        rfm_screen_invalidate(s->screen);
    } else if (a->bytes && a->bytes + 4u * s->fl[i].msgs < s->fl[i].body) {
        logf_(s, "FRAME_ACK %u: %u of %u body bytes arrived: resending the screen", a->frame, a->bytes,
              s->fl[i].body);
        rfm_screen_invalidate(s->screen);
    }
    for (k = i + 1u; k < s->nfl; k++)
        s->fl[k - i - 1u] = s->fl[k];
    s->nfl -= i + 1u;
    if (a->status & RFM_ACK_DECODE_ERR) {
        s->st.decode_errs++;
        logf_(s, "FRAME_ACK %u: decode error: resending the screen", a->frame);
        rfm_screen_invalidate(s->screen);
    }
    if (a->draw_us > s->st.draw_us_max)
        s->st.draw_us_max = a->draw_us;
    if (a->status & RFM_ACK_SHADOW_RESET)
        s->st.reset_reason = a->status >> 4;            /* (the Wi-Fi build: RFM_ACK_REASON_*; 0 unknown) */
    if ((a->status & RFM_ACK_SHADOW_RESET) && !s->expect_reset) {
        static const char *const WHY[5] = {"(no reason given)", "the unit started (power-on)", "its audio mode ended",
                                           "a SESSION start", "something else drew on its panel"};
        s->st.shadow_resets++;
        logf_(s, "FRAME_ACK %u: the unit's shadow was reset, %s: new session", a->frame,
              WHY[(a->status >> 4) < 5u ? (a->status >> 4) : 0u]);
        enter_starting(s, "shadow reset");
        return;
    }
    s->expect_reset = 0;
}

static void on_msg(void *ctx, uint8_t cmd, const uint8_t *b, uint32_t n)
{
    link_t *l = (link_t *)ctx;
    rfm_session_t *s = l->s;
    const int ours = l->id == s->frame_link || l->id == s->midi_link;
    if (ours)
        s->last_rx = s->now;
    switch (cmd) {
    case RFM_HELLO_R:
        if (rfm_parse_hello(b, n, &l->hello))
            return;
        l->hello_got = 1;
        l->t_hello = s->now;
        l->hello_ok = rfm_hello_is_remotefm1(&l->hello);
        if (!l->hello_ok && s->state == RFM_S_DISCOVER)
            logf_(s, "link %s: \"%s\" proto %u answered: not RemoteFM1 v2", l->name, l->hello.name, l->hello.proto);
        break;
    case RFM_ACK:
        if (l->kind == RFM_LINK_TCP && l->acks_due && --l->acks_due)
            return;                                     /* (an earlier SESSION's ACK: the unit restarted for it, and
                                                         * restarts again for the one still unanswered) */
        if (l->id != s->frame_link)
            return;
        if (s->state == RFM_S_STARTING)
            enter_active(s);
        else if (s->state == RFM_S_STOPPING)
            set_state(s, RFM_S_STOPPED, "session ended");
        break;
    case RFM_FRAME_ACK: {
        rfm_frame_ack_t a;
        if (l->id == s->frame_link && s->state == RFM_S_ACTIVE && !rfm_parse_frame_ack(b, n, &a))
            on_frame_ack(s, &a);
        break;
    }
    case RFM_PANEL_EV: {                                /* (TCP) the panel's events, as the MIDI link's */
        uint32_t k = 0;
        if (l->id != s->midi_link)
            return;
        if (rfm_parse_panel_ev(b, n)) {
            s->st.panel_ev_bad++;
            return;
        }
        s->st.panel_ev++;
        while (k < n) {
            const uint32_t m = rfm_midi_msg_len(b[k]);
            rfm_panel_midi(&s->panel, b + k, m, s->now);
            k += m;
        }
        break;
    }
    case RFM_MIDI_IN:                                   /* the TRS jack's MIDI: to the firmware's MIDI in */
        if (!ours || s->state != RFM_S_ACTIVE)
            return;
        if (rfm_parse_midi_in(b, n)) {
            s->st.midi_in_bad++;
            return;
        }
        s->st.midi_in++;
        s->st.midi_in_bytes += n;
        if (s->cb.midi_in)
            s->cb.midi_in(s->cb.ctx, b, n);
        break;
    case RFM_AUDIO_R: {
        rfm_audio_r_t r;
        if (l->id != s->frame_link || s->state != RFM_S_ACTIVE || rfm_parse_audio_r(b, n, &r))
            return;
        s->st.audio_buffer_ms = r.buffer_ms;
        s->st.audio_fill_ms = r.fill_ms;
        s->st.audio_unit_blocks = r.blocks;
        s->st.audio_lost = r.lost;
        s->st.audio_underruns = r.underruns;
        s->st.audio_skipped = r.skipped;
        if (r.on && s->audio_asked && !s->audio_on) {
            s->audio_on = 1;
            s->st.audio = 1;
            s->nfl = 0;                                 /* (frames in flight: acknowledged unshown, or not at all) */
            rfm_audio_enc_reset(s->enc, r.div);
            s->st.audio_rate = rfm_audio_enc_rate(s->enc);
            logf_(s, "audio mode on: %u Hz IMA ADPCM, the unit buffers %u ms; no screen sent", s->st.audio_rate,
                  r.buffer_ms);
        } else if (!r.on && s->audio_on) {
            s->audio_on = 0;                            /* (the unit left it: asked again after RFM_AUDIO_RETRY_MS) */
            s->st.audio = 0;
            logf_(s, "AUDIO_R: the unit is not in the audio mode");
        }
        break;
    }
    case RFM_PANEL_R: {
        rfm_panel_r_t p;
        if (!ours || rfm_parse_panel_r(b, n, &p))
            return;
        s->st.panel_r++;
        if ((p.flags & RFM_PANEL_F_SESSION) && s->state == RFM_S_ACTIVE && s->now - s->last_panel_r > s->st.panel_r_gap_max)
            s->st.panel_r_gap_max = s->now - s->last_panel_r;
        if (p.flags & RFM_PANEL_F_SESSION)
            s->last_panel_r = s->now;
        if (p.has_owner)
            s->st.owner = p.owner;
        /* another host's session (RFM_CAP_HOST_ID): the unit is theirs now; quiet until restart. (Only once ACTIVE:
         * while STARTING, a PANEL_R the unit sent before our SESSION arrived names the old owner) */
        if (s->state == RFM_S_ACTIVE && (s->hello.caps & RFM_CAP_HOST_ID) && p.has_owner && (p.flags & RFM_PANEL_F_SESSION) &&
            p.owner != host_id(s)) {
            s->st.taken++;
            s->nfl = 0;
            s->audio_asked = s->audio_on = 0;
            s->st.audio = 0;
            logf_(s, "PANEL_R: host %08x has the unit now (we are %08x): quiet until restart", p.owner, host_id(s));
            set_state(s, RFM_S_TAKEN, "another host took the unit");
            return;
        }
        if (!(p.flags & RFM_PANEL_F_SESSION)) {
            if (s->state == RFM_S_ACTIVE) {
                logf_(s, "PANEL_R: the unit has no session: starting again");
                enter_starting(s, "the unit ended the session");
            }
            return;
        }
        if (s->state == RFM_S_ACTIVE || s->state == RFM_S_STARTING)
            rfm_panel_reconcile(&s->panel, &p, s->now);
        if (s->state == RFM_S_ACTIVE && (s->hello.caps & RFM_CAP_TOUCH)) {
            uint32_t got = (uint32_t)(p.flags >> 1) & (RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS),
                     want = s->cfg.key_touch & (RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS);
            if (got != want && s->now - s->t_touch < RFM_TOUCH_SETTLE_MS)
                break;                                  /* (sent before our TOUCH arrived: its own PANEL_R follows) */
            s->panel.touch = (uint8_t)got;              /* (what the unit does: PANEL_R wins) */
            s->st.touch = got;
            if (got != want) {
                logf_(s, "PANEL_R: TOUCH %u in force, %u asked: asking again", got, want);
                send_touch(s);
            }
        }
        break;
    }
    default:
        if (s->cb.msg)
            s->cb.msg(s->cb.ctx, l->id, cmd, b, n);
        break;
    }
}

/* ---------------------------------------------------------------- API ---- */
int rfm_session_send(rfm_session_t *s, int id, uint8_t cmd, const uint8_t *body, uint32_t n)
{
    int r;
    if (id < 0 || id >= RFM_MAX_LINKS || n > RFM_SX_BODY_MAX)
        return -1;
    r = send_msg(s, id, cmd, body, n);
    memset(s->tx, 0, sizeof s->tx);                    /* (no copy left here: a WIFI SET carries a password) */
    return r;
}

int rfm_session_hello_link(rfm_session_t *s, int id)
{
    uint8_t b[16];
    return rfm_session_send(s, id, RFM_HELLO, b, rfm_build_hello(b, s->cfg.host_name));
}

const rfm_hello_t *rfm_session_link_hello(const rfm_session_t *s, int id, uint32_t now_ms, uint32_t *age_ms)
{
    const link_t *l;
    if (id < 0 || id >= RFM_MAX_LINKS)
        return NULL;
    l = &s->links[id];
    if (!l->used || !l->hello_got || !l->hello_ok)
        return NULL;
    if (age_ms)
        *age_ms = now_ms - l->t_hello;
    return &l->hello;
}
rfm_session_t *rfm_session_new(const rfm_session_cfg_t *cfg, const rfm_session_cb_t *cb)
{
    rfm_session_t *s = (rfm_session_t *)calloc(1, sizeof *s);
    if (!s)
        return NULL;
    if (cfg)
        s->cfg = *cfg;
    else
        rfm_session_cfg_default(&s->cfg);
    if (!s->cfg.fps)
        s->cfg.fps = 20;
    if (cb)
        s->cb = *cb;
    s->screen = rfm_screen_new();
    s->enc = rfm_audio_enc_new();
    if (!s->screen || !s->enc) {
        rfm_screen_free(s->screen);
        rfm_audio_enc_free(s->enc);
        free(s);
        return NULL;
    }
    if (!s->cfg.audio_div)
        s->cfg.audio_div = RFM_AUDIO_DIV_DEFAULT;
    if (!s->cfg.audio_buffer_ms)
        s->cfg.audio_buffer_ms = RFM_AUDIO_BUF_MS_DEFAULT;
    rfm_panel_init(&s->panel, s->cfg.settle_ms, on_event, s);
    s->period = 1000u / s->cfg.fps;
    if (!s->period)
        s->period = 1;
    s->fperiod = s->period;
    s->start_ms = s->cfg.start_ms;
    s->heartbeat_ms = s->cfg.heartbeat_ms;
    s->lost_ms = s->cfg.lost_ms;
    s->frame_link = s->midi_link = -1;
    s->first_round = 1;
    s->state = RFM_S_STOPPED;
    s->t_sent = 0;
    s->state = -1;                                      /* the first poll enters DISCOVER */
    return s;
}

void rfm_session_free(rfm_session_t *s)
{
    int i;
    if (!s)
        return;
    for (i = 0; i < RFM_MAX_LINKS; i++)
        rfm_rx_free(s->links[i].rx);
    rfm_screen_free(s->screen);
    rfm_audio_enc_free(s->enc);
    free(s);
}

int rfm_session_add_link(rfm_session_t *s, int kind, rfm_write_fn write, void *ctx, const char *name)
{
    int i;
    for (i = 0; i < RFM_MAX_LINKS; i++) {
        link_t *l = &s->links[i];
        if (l->used)
            continue;
        memset(l, 0, sizeof *l);
        l->rx = rfm_rx_new(kind, kind != RFM_LINK_SX ? RFM_BK_BODY_MAX + 64u : RFM_SX_BODY_MAX + 64u, on_msg,
                           kind == RFM_LINK_SX ? on_midi : NULL, l);
        if (!l->rx)
            return -1;
        l->used = l->alive = 1;
        l->kind = kind;
        l->id = i;
        l->write = write;
        l->ctx = ctx;
        l->s = s;
        snprintf(l->name, sizeof l->name, "%s",
                 name ? name : kind == RFM_LINK_TCP ? "tcp" : kind == RFM_LINK_BK ? "bulk" : "midi");
        return i;
    }
    return -1;
}

void rfm_session_remove_link(rfm_session_t *s, int id, uint32_t now)
{
    link_t *l;
    if (id < 0 || id >= RFM_MAX_LINKS || !s->links[id].used)
        return;
    s->now = now;
    l = &s->links[id];
    rfm_rx_free(l->rx);
    l->rx = NULL;
    l->used = l->alive = 0;
    if (id == s->frame_link || id == s->midi_link) {
        s->link_lost = 1;
        if (id == s->midi_link)
            s->midi_link = -1;
    }
}

void rfm_session_link_reset(rfm_session_t *s, int id, uint32_t now)
{
    link_t *l;
    if (id < 0 || id >= RFM_MAX_LINKS || !s->links[id].used)
        return;
    s->now = now;
    l = &s->links[id];
    rfm_rx_reset(l->rx);
    l->tx_seq = 0;
    l->acks_due = 0;
    l->alive = 1;
    l->hello_got = l->hello_ok = 0;
    if (id == s->frame_link || id == s->midi_link)
        s->link_lost = 1;                               /* (the unit ended a session on the old connection) */
    else if (s->state == RFM_S_DISCOVER) {              /* (a reconnect while looking: HELLO on it now) */
        uint8_t b[16];
        send_msg(s, id, RFM_HELLO, b, rfm_build_hello(b, s->cfg.host_name));
    }
}

void rfm_session_rx(rfm_session_t *s, int id, const uint8_t *p, uint32_t n, uint32_t now)
{
    if (id < 0 || id >= RFM_MAX_LINKS || !s->links[id].used)
        return;
    s->now = now;
    rfm_rx_feed(s->links[id].rx, p, n);
}

void rfm_session_poll(rfm_session_t *s, uint32_t now)
{
    s->now = now;
    if (s->state < 0) {
        enter_discover(s, "start");
        return;
    }
    if (s->link_lost && (s->state == RFM_S_STARTING || s->state == RFM_S_ACTIVE)) {
        s->st.lost++;
        enter_discover(s, "link lost");
        return;
    }
    if (s->link_lost && s->state == RFM_S_STOPPING) {
        set_state(s, RFM_S_STOPPED, "link lost");
        return;
    }
    switch (s->state) {
    case RFM_S_DISCOVER: {
        int i, sx = 0, bk = 0, tcp = 0, bk_links = 0, tcp_links = 0, early;
        for (i = 0; i < RFM_MAX_LINKS; i++) {
            const link_t *l = &s->links[i];
            if (!l->used || !l->alive)
                continue;
            bk_links += l->kind == RFM_LINK_BK;
            tcp_links += l->kind == RFM_LINK_TCP;
            if (l->hello_ok) {
                sx += l->kind == RFM_LINK_SX;
                bk += l->kind == RFM_LINK_BK;
                tcp += l->kind == RFM_LINK_TCP;
            }
        }
        /* (a TCP link that has not answered yet is waited for, up to hello_ms: it is preferred to SysEx) */
        early = s->cfg.transport == RFM_T_MIDI ? sx
              : (tcp && !bk_links) || (sx && (bk || !bk_links) && (!tcp_links || s->cfg.transport == RFM_T_BULK));
        if ((early || after(now, s->t_sent, s->cfg.hello_ms)) && decide(s)) {
            enter_starting(s, "unit found");
            return;
        }
        if (after(now, s->t_sent, s->cfg.retry_ms))
            enter_discover(s, "no unit answered");
        break;
    }
    case RFM_S_STARTING:
        if (after(now, s->t_sent, s->start_ms)) {
            if (s->tcp) {                               /* (never again over TCP: a second SESSION start would
                                                         * restart the unit's session after this one's ACK) */
                enter_discover(s, "SESSION not acknowledged");
                return;
            }
            if (++s->tries > 4) {
                enter_discover(s, "SESSION not acknowledged");
                return;
            }
            send_session(s, 1);
        }
        break;
    case RFM_S_ACTIVE: {
        if (after(now, s->last_rx, s->lost_ms)) {
            s->st.lost++;
            logf_(s, "nothing from the unit for %u ms", now - s->last_rx);
            enter_discover(s, "unit silent");
            return;
        }
        if (s->heartbeat_ms && after(now, s->last_panel_r, s->heartbeat_ms)) {   /* PANEL_R is the session's heartbeat (500 ms) */
            s->st.lost++;
            logf_(s, "no PANEL_R for %u ms: the unit's session is gone", now - s->last_panel_r);
            enter_starting(s, "no PANEL_R");
            return;
        }
        if (s->nfl && after(now, s->fl[0].t, ack_timeout(s))) {
            s->st.ack_timeouts++;
            logf_(s, "FRAME_ACK %u timed out: resending the screen", s->fl[0].frame);
            s->nfl = 0;
            rfm_screen_invalidate(s->screen);
        }
        if (s->leds_valid && (!rfm_leds_equal(&s->leds, &s->leds_sent) || after(now, s->last_led_tx, 1000u)))
            send_leds(s);
        {
            const int want = audio_wanted(s);
            if (want && (!s->audio_asked || (!s->audio_on && after(now, s->t_audio, RFM_AUDIO_RETRY_MS)))) {
                if (s->audio_tries == RFM_AUDIO_TRIES) {
                    s->audio_tries++;                   /* (audio_wanted: 0 from now on, this session) */
                    logf_(s, "audio mode: no AUDIO_R on after %u tries: the screen as before", RFM_AUDIO_TRIES);
                    send_audio_mode(s, 0);
                } else {
                    send_audio_mode(s, 1);
                }
            } else if (!want && s->audio_asked) {
                send_audio_mode(s, 0);
            }
        }
        refine_poll(s, now);
        if (!s->audio_asked && after(now, s->next_frame, 0) && s->nfl < s->max_in_flight &&
            rfm_screen_pending(s->screen) &&
            (!s->wire_cap || !s->nfl || wire_in_flight(s) + s->wire_frame_max <= s->wire_cap) &&
            (!s->nfl || rfm_screen_pending(s->screen) > rfm_screen_refining(s->screen))) {
            rfm_enc_stats_t es;
            const uint16_t f = s->frame_no++;
            s->cur_body = s->cur_msgs = s->cur_wire = 0;
            rfm_screen_encode(s->screen, f, s->budget, s->body_max, emit_tiles, s, &es);
            if (s->state != RFM_S_ACTIVE)
                return;
            s->fl[s->nfl].frame = f;
            s->fl[s->nfl].t = now;
            s->fl[s->nfl].body = s->cur_body;
            s->fl[s->nfl].msgs = s->cur_msgs;
            s->fl[s->nfl].wire = s->cur_wire;
            s->nfl++;
            if (s->cur_wire > s->wire_frame_max)
                s->wire_frame_max = s->cur_wire;        /* (a small body_max: more bodies than the estimate) */
            s->st.frames++;
            s->st.tiles += es.tiles;
            s->st.rects += es.rects;
            s->st.body_bytes += es.body_bytes;
            s->st.reduced += es.reduced;
            s->st.refined += es.refined;
            s->st.held += es.held;
            s->next_frame += s->fperiod;
            if (after(now, s->next_frame, 0))
                s->next_frame = now + s->fperiod;
            if (s->paced) {                             /* and no sooner than this body at the rate */
                const uint32_t gap = s->cur_body * 1000u / ble_rate(s);
                if ((int32_t)(s->next_frame - now) < (int32_t)gap)
                    s->next_frame = now + gap;
            }
        }
        if (s->cfg.keepalive_ms && after(now, s->last_tx, s->cfg.keepalive_ms / 3u)) {
            s->st.keepalives++;
            send_leds(s);
        }
        break;
    }
    case RFM_S_STOPPING:
        if (after(now, s->t_state, s->cfg.stop_ms))
            set_state(s, RFM_S_STOPPED, "no ACK to SESSION 0");
        break;
    default:
        break;
    }
}

void rfm_session_set_frame(rfm_session_t *s, const uint16_t *lcd) { rfm_screen_submit(s->screen, lcd); }

void rfm_session_set_ble_colors(rfm_session_t *s, uint32_t colors)
{
    s->cfg.ble_colors = colors;
    if (s->frame_link < 0 || !s->paced)
        return;
    rfm_screen_set_lossy(s->screen, colors);
    if (!colors && rfm_screen_refine(s->screen, 1))
        logf_(s, "lossless now: %u reduced tiles sent again exactly", rfm_screen_refining(s->screen));
}

void rfm_session_set_ble_hold(rfm_session_t *s, int on)
{
    s->cfg.ble_hold = on ? 1 : 0;
    if (s->frame_link >= 0)
        rfm_screen_set_snapshot(s->screen, hold_on(s));
}

void rfm_session_set_key_touch(rfm_session_t *s, uint32_t flags)
{
    s->cfg.key_touch = flags & (RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS);
    if (s->state == RFM_S_ACTIVE && (s->hello.caps & RFM_CAP_TOUCH))
        send_touch(s);
}

void rfm_session_set_ble_audio(rfm_session_t *s, int on)
{
    s->cfg.ble_audio = on ? 1 : 0;
    if (on)
        s->audio_tries = 0;                             /* (turned on again: a refused unit is asked anew) */
}

static void emit_audio(void *ctx, const uint8_t *body, uint32_t n)
{
    rfm_session_t *s = (rfm_session_t *)ctx;
    const uint32_t before = s->st.wire_bytes;
    if (!send_msg(s, s->frame_link, RFM_AUDIO, body, n)) {
        s->st.audio_blocks++;
        s->st.audio_wire += s->st.wire_bytes - before;
    }
}

void rfm_session_audio(rfm_session_t *s, const float *pcm, uint32_t n, uint32_t rate)
{
    if (!s->audio_on || s->state != RFM_S_ACTIVE) {
        s->st.audio_dropped += n;
        return;
    }
    rfm_audio_enc_push(s->enc, pcm, n, rate, emit_audio, s);
}

int rfm_session_audio_on(const rfm_session_t *s) { return s->audio_on && s->state == RFM_S_ACTIVE; }

void rfm_session_set_leds(rfm_session_t *s, const rfm_leds_t *l)
{
    s->leds = *l;
    s->leds_valid = 1;
}

void rfm_session_stop(rfm_session_t *s, uint32_t now)
{
    s->now = now;
    if ((s->state == RFM_S_ACTIVE || s->state == RFM_S_STARTING) && s->frame_link >= 0) {
        set_state(s, RFM_S_STOPPING, "stop");
        send_session(s, 0);
        return;
    }
    if (s->state != RFM_S_STOPPING)
        set_state(s, RFM_S_STOPPED, "stop");
}

void rfm_session_restart(rfm_session_t *s, uint32_t now)
{
    s->now = now;
    enter_discover(s, "restart");
}

int rfm_session_state(const rfm_session_t *s) { return s->state < 0 ? RFM_S_DISCOVER : s->state; }
const rfm_hello_t *rfm_session_hello(const rfm_session_t *s) { return &s->hello; }
int rfm_session_frame_link(const rfm_session_t *s) { return s->frame_link; }
int rfm_session_midi_link(const rfm_session_t *s) { return s->midi_link; }
int rfm_session_link_kind(const rfm_session_t *s, int id)
{
    return id >= 0 && id < RFM_MAX_LINKS && s->links[id].used ? s->links[id].kind : -1;
}
uint32_t rfm_session_host_id(const rfm_session_t *s) { return s->cfg.host_id; }

uint32_t rfm_session_budget(const rfm_session_t *s) { return s->budget; }
const rfm_panel_t *rfm_session_panel(const rfm_session_t *s) { return &s->panel; }
const rfm_screen_t *rfm_session_screen(const rfm_session_t *s) { return s->screen; }

void rfm_session_stats(const rfm_session_t *s, rfm_session_stats_t *st)
{
    *st = s->st;
    st->in_flight = s->nfl;
    st->pending = rfm_screen_pending(s->screen);
    st->ble = s->frame_link >= 0 && s->ble;
    st->slow = s->frame_link >= 0 && s->slow;
    st->tcp = s->frame_link >= 0 && s->tcp;
    st->rate = s->frame_link >= 0 && s->paced ? s->rate : 0u;
    st->frame_ms = s->frame_link >= 0 ? s->fperiod : s->period;
    st->wire_cap = s->frame_link >= 0 ? s->wire_cap : 0;
    st->wire_in_flight = wire_in_flight(s);
    st->inexact = rfm_screen_inexact(s->screen);
    st->lossy = rfm_screen_lossy(s->screen);
    st->hold = s->frame_link >= 0 && rfm_screen_snapshot(s->screen);
}
