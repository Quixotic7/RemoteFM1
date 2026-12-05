/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* libremotefm1: the host session (docs/PROTOCOL.md section 2). Portable C99, single-threaded, no OS calls: the
 * caller gives it links (a write function each), feeds it the bytes each link received, and calls poll() with a
 * millisecond clock. Everything happens inside those calls.
 *
 * Links: RFM_LINK_SX (a MIDI port pair: SysEx out; in: SysEx and the panel's channel messages), RFM_LINK_BK
 * (the vendor bulk pipe) and RFM_LINK_TCP (the Wi-Fi build: the bulk framing over a TCP connection to the unit, port
 * RFM_NET_TCP_PORT; the panel's events come on it as PANEL_EV). The back end adds every candidate; the session finds
 * the unit by HELLO only.
 *
 * TCP (docs/PROTOCOL.md section 10): the back end owns the socket (connect, non-blocking writes that never drop a
 * byte: a write it cannot take whole is a failure, the link is then dead until rfm_session_link_reset); the session
 * frames, never paces (a reliable stream: RFM_BUDGET_TCP_BPS, max_frames_in_flight), and takes the panel from
 * PANEL_EV. A TCP frame link is preferred to a SysEx one (a bulk link of the same unit first). Reconnecting: on a
 * close or an error the back end calls rfm_session_remove_link (or keeps the id and, once connected again,
 * rfm_session_link_reset); the session goes back to DISCOVER (the rescan callback is the moment to reconnect) and
 * starts a new session when HELLO answers on the new connection. Discovery on the LAN (UDP "RFM1?") is the back
 * end's too: rfm_parse_discovery reads the answers.
 *
 *   DISCOVER  HELLO on every link; within hello_ms, every link that answered "RemoteFM1" proto 2 counts. The first
 *             SX link that answered carries the panel events; the frame link (the session transport) is a BK link
 *             that answered (unless transport = MIDI), else that SX link (unless transport = BULK). Nothing found:
 *             the rescan callback, HELLO again after retry_ms.
 *   STARTING  SESSION start=1 keepalive_ms on the frame link, until its ACK (retried; after 4 tries: DISCOVER).
 *   ACTIVE    the model is black, frames count from 0. Every 1000/fps ms, when tiles are dirty and fewer than
 *             max_frames_in_flight frames are unacknowledged: one frame (rfm_screen_encode) on the frame link.
 *             LEDS on a change and at least once a second; something at least every keepalive_ms / 3.
 *             FRAME_ACK: decode error -> every tile resent; an unexpected shadow reset -> SESSION start again
 *             (model black). A frame not acknowledged within ack_timeout_ms: every tile resent. PANEL_R reconciles
 *             the panel; a PANEL_R without the session flag (the unit ended it), or no PANEL_R for heartbeat_ms
 *             (it is the session's heartbeat, every 500 ms) -> SESSION start again. Nothing at all heard from the unit
 *             for lost_ms, or a link write failing: DISCOVER.
 *   STOPPING  stop(): SESSION start=0, until its ACK or stop_ms; then STOPPED.
 *
 * Bluetooth: a SysEx frame link whose HELLO_R says Bluetooth (rfm_hello_is_ble: sxq <= 256 with the Bluetooth bit)
 * is paced for it: frames at most RFM_BLE_FPS a second, a budget of RFM_BUDGET_BLE_BPS / 10 (100 ms of the rate;
 * cfg.budget, if set, at most RFM_BLE_BUDGET_MAX; the rate is then 10 x the budget), the next frame no sooner than its
 * body at the rate allows (small changes go at up to 20 a second, a page change at the rate), at most
 * RFM_BLE_WIRE_CAP framed TILES bytes unacknowledged (the unit's Bluetooth input drops packets beyond a few KB; one
 * frame alone always goes), FRAME_ACK timeout max(ack_timeout_ms, RFM_BLE_ACK_MIN_MS, 500 + 3 x what is in flight at
 * the rate), SESSION retried after max(start_ms, 1000), heartbeat_ms / lost_ms at least 2500 / 3000. A USB SysEx
 * link of the same unit is preferred to a Bluetooth one. USB and bulk links are paced as before.
 *   Bluetooth frames are lossy (cfg.ble_colors, screen.h): a tile with more colours goes reduced to its best
 * ble_colors when that is smaller (a ChoralRoot page change: ~40 % fewer bytes at 4), sent once and then left as it
 * is. When no tile has changed for cfg.ble_refine_ms, the reduced tiles are sent again exactly, one frame in flight at
 * a time; a change stops that (it goes first; the refinement starts again once the screen is still). USB and bulk
 * links are never lossy.
 *   Bluetooth screen changes go whole (cfg.ble_hold, when the unit's caps have RFM_CAP_HOLD: RemoteFM1 0.2.2): each
 * change is a snapshot (screen.h) sent as frames with HOLD and a last one without, so the unit keeps showing the old
 * screen until the new one is all there, then shows it at once; a source that changes meanwhile is latched again
 * only when the snapshot is shown (the screens in between are skipped). Refinements are not held. A lost or late
 * frame resends the screen as before (a new snapshot, from the newest screen); the unit shows what it holds by itself
 * after RFM_HOLD_MS without TILES. USB, bulk and older units: no HOLD, every frame as before.
 *
 * Bluetooth audio (cfg.ble_audio, off by default; units with RFM_CAP_BLE_AUDIO, RemoteFM1 0.3.6; docs/PROTOCOL.md
 * section 9): on a Bluetooth frame link the session asks for the audio mode (AUDIO_MODE, after every SESSION start's
 * ACK; again after 1 s without AUDIO_R on, at most RFM_AUDIO_TRIES times a session). Once the unit's AUDIO_R says on,
 * the sound given to rfm_session_audio goes out as AUDIO blocks (rfm/audio.h: 22,050 Hz IMA ADPCM, ~13.7 KB/s on the
 * wire) and no TILES are sent (the unit shows its own screen); LEDs, the panel and MIDI_IN go on. The option turned
 * off (or the link no longer Bluetooth) sends AUDIO_MODE off: the unit's screen is black again and the host's model
 * with it, so the whole screen is sent again. USB links never use it (the FM-1 is a USB sound card there).
 *
 * A slow SysEx link that is not Bluetooth (cfg.slow_link, off by default): e.g. the Ableton Move's USB-A port, whose
 * MIDI goes through the Move's surface controller (~8-14 KB/s host -> unit, and a burst of more than ~200 bytes from
 * the unit is lost; RemoteFM14Move). With slow_link on, any SysEx frame link that is not Bluetooth is paced as
 * Bluetooth is above: frames at most RFM_BLE_FPS a second, the next no sooner than its body at cfg.slow_bps
 * (RFM_SLOW_BPS_DEFAULT) allows, a budget of slow_bps / 10 (cfg.budget if set; at most half the cap), at most
 * cfg.slow_wire_cap (RFM_SLOW_WIRE_CAP_DEFAULT) framed TILES bytes unacknowledged, lossy tiles (cfg.ble_colors) with
 * their refinement, whole screen changes (cfg.ble_hold, units with RFM_CAP_HOLD), and Bluetooth's timeouts. The unit
 * itself only ever sends small messages in a session (panel events, ACK, FRAME_ACK, PANEL_R, MIDI_IN), so its side
 * needs nothing. Never the audio mode (that is Bluetooth's). Bulk links are never slow. stats.slow says it is in use. */
#ifndef RFM_SESSION_H
#define RFM_SESSION_H
#include <stdint.h>
#include "codec.h"
#include "panel.h"
#include "screen.h"

#ifdef __cplusplus
extern "C" {
#endif

enum { RFM_T_AUTO = 0, RFM_T_MIDI = 1, RFM_T_BULK = 2, RFM_T_TCP = 3 };
/* TAKEN (units with RFM_CAP_HOST_ID): another host started a session with the unit (a PANEL_R names another host
 * id). This session sends nothing more and starts nothing by itself (a host fighting for the unit would take it back
 * every few hundred ms); rfm_session_restart takes the unit again (the user's choice: a click, a tab brought up) */
enum { RFM_S_DISCOVER = 0, RFM_S_STARTING, RFM_S_ACTIVE, RFM_S_STOPPING, RFM_S_STOPPED, RFM_S_TAKEN };
#define RFM_MAX_LINKS 16
#define RFM_BLE_FPS 20u                                 /* Bluetooth pacing (above) */
#define RFM_BLE_WIRE_CAP 2048u                          /* framed TILES bytes unacknowledged (3.4 KB measured clean) */
#define RFM_BLE_BUDGET_MAX 800u                         /* a frame stays well under the cap */
/* a unit with RFM_CAP_BLE_FAST (0.2.2's radio: 2M, long link packets, MTU 247; measured with a Mac 35-38 KB/s of
 * 1 KB frames, nothing lost with 14 KB unacknowledged): this rate, cap and largest budget instead */
#define RFM_BUDGET_BLE_FAST_BPS 30000u
#define RFM_BLE_FAST_WIRE_CAP 8192u
#define RFM_BLE_FAST_BUDGET_MAX 3000u
#define RFM_BLE_ACK_MIN_MS 2000u
#define RFM_BLE_COLORS 4u                               /* cfg.ble_colors' default: 2 bpp PAL tiles */
#define RFM_BLE_REFINE_MS 1000u
#define RFM_TOUCH_SETTLE_MS 300u                        /* a PANEL_R this soon after TOUCH may predate it */
#define RFM_AUDIO_RETRY_MS 1000u                        /* AUDIO_MODE on not confirmed: asked again */
#define RFM_AUDIO_TRIES 4u                              /* ... at most this often a session (refused: given up) */
#define RFM_SLOW_BPS_DEFAULT 8000u                      /* cfg.slow_link: TILES body bytes a second */
#define RFM_SLOW_WIRE_CAP_DEFAULT 2048u                 /* .. framed TILES bytes unacknowledged */
/* TCP (the Wi-Fi build): a reliable stream whose segments lost on the radio come back by retransmission, a second or
 * more later (lwIP's coarse timers on the FM-1): its stalls are waited out, never taken for a lost session. SESSION is
 * sent once (a second start, after the first one's late ACK, restarted the unit's session: "shadow reset"); its ACK,
 * PANEL_R and anything at all may be this late; the unit's keepalive is at least RFM_TCP_KEEPALIVE_MS (the
 * connection's end ends a session anyway) */
#define RFM_TCP_START_MS 5000u
#define RFM_TCP_HEARTBEAT_MS 4000u                       /* PANEL_R's heartbeat over TCP (1d traces: gaps <= 0.6 s) */
#define RFM_TCP_LOST_MS 10000u
#define RFM_TCP_ACK_MIN_MS 5000u
#define RFM_TCP_KEEPALIVE_MS 10000u
#define RFM_TCP_WIRE_CAP 24576u                          /* framed TILES bytes unacknowledged over TCP: 2 frames */

typedef struct {
    uint32_t fps;                                       /* 20 */
    uint32_t budget;                                    /* bytes per frame; 0: from the transport (screen.h) */
    uint32_t keepalive_ms;                              /* 3000 */
    uint32_t hello_ms;                                  /* 300: discovery window */
    uint32_t retry_ms;                                  /* 1000: between discoveries */
    uint32_t start_ms;                                  /* 400: SESSION's ACK */
    uint32_t ack_timeout_ms;                            /* 1000: a FRAME_ACK */
    uint32_t lost_ms;                                   /* 2000: nothing at all from the unit */
    uint32_t heartbeat_ms;                              /* 1600: no PANEL_R (it comes every 500 ms in a session) */
    uint32_t stop_ms;                                   /* 300 */
    uint32_t settle_ms;                                 /* 60: panel.h */
    uint32_t sx_body_max, bk_body_max;                  /* 0: the spec's (1024 / 16384), lowered by HELLO_R's */
    int transport;                                      /* RFM_T_* */
    uint32_t ble_colors;                                /* RFM_BLE_COLORS: lossy tiles over Bluetooth; 0 lossless */
    uint32_t ble_refine_ms;                             /* RFM_BLE_REFINE_MS: still this long -> exact; 0 never */
    int ble_hold;                                       /* 1 (default): whole screen changes (HOLD) over Bluetooth */
    const char *host_name;                              /* HELLO's body ("fm1remote") */
    /* TOUCH (0.3.1, units with RFM_CAP_TOUCH; docs/VELOCITY-HOSTS.md): RFM_TOUCH_F_VEL | RFM_TOUCH_F_PRESS (the
     * default): asked after every SESSION start's ACK (and again when PANEL_R says otherwise), so key events carry
     * the keys' velocity (rfm_event_t.vel) and RFM_EV_PRESS their pressure. 0: velocity 100, no pressure, as before */
    uint32_t key_touch;
    /* Bluetooth audio (above): 1 asks for it on a Bluetooth link (default 0); the stream's rate 44,100 / audio_div
     * (RFM_AUDIO_DIV_DEFAULT: 22,050 Hz); the unit's buffer before it plays (RFM_AUDIO_BUF_MS_DEFAULT, 120 ms);
     * RFM_AUDIO_F_BLACK: its screen black instead of "RemoteFM1" */
    int ble_audio;
    uint32_t audio_div, audio_buffer_ms, audio_flags;
    /* a slow SysEx link that is not Bluetooth (above): 1 paces any SysEx frame link as Bluetooth is (default 0);
     * its rate, body bytes a second (RFM_SLOW_BPS_DEFAULT), and framed TILES bytes unacknowledged
     * (RFM_SLOW_WIRE_CAP_DEFAULT); 0: the default */
    int slow_link;
    uint32_t slow_bps, slow_wire_cap;
    /* the host's id in SESSION (units with RFM_CAP_HOST_ID; docs/PROTOCOL.md section 2): any number but 0, one per
     * host (a process, a browser tab), the same for its start and its end. 0 (the default): one is made up from the
     * session's address and the clock at its first SESSION. Another host's id in PANEL_R: RFM_S_TAKEN */
    uint32_t host_id;
} rfm_session_cfg_t;
void rfm_session_cfg_default(rfm_session_cfg_t *c);

typedef int (*rfm_write_fn)(void *ctx, const uint8_t *p, uint32_t n);     /* 0 ok, else the link failed */

typedef struct {
    void *ctx;
    void (*event)(void *ctx, const rfm_event_t *ev);    /* a panel event */
    void (*state)(void *ctx, int state, const char *why);
    void (*rescan)(void *ctx);                          /* discovery found no unit: refresh the links */
    void (*log)(void *ctx, const char *msg);
    /* the unit's TRS MIDI in (MIDI_IN, units with RFM_CAP_MIDI_IN): 1..64 bytes of whole MIDI messages, each with
     * its status (channel messages and real time F8 FA FB FC), in order, while a session is active. Feed them to
     * the running firmware's MIDI input as if they came from its own MIDI in. NULL: dropped */
    void (*midi_in)(void *ctx, const uint8_t *msgs, uint32_t n);
    /* any other message from a link (one the session does not take itself: WIFI_R, ECHO_R, STATS_R...), with the
     * link it came on; for requests sent with rfm_session_send. NULL: dropped */
    void (*msg)(void *ctx, int link, uint8_t cmd, const uint8_t *body, uint32_t n);
} rfm_session_cb_t;

typedef struct {
    uint32_t frames, msgs, tiles, rects, body_bytes, wire_bytes;
    uint32_t acks, ack_ms_sum, ack_ms_max, ack_timeouts, decode_errs, shadow_resets;
    uint32_t leds_sent, keepalives, panel_r, events, sessions, discoveries, lost;
    uint32_t in_flight, pending;
    uint32_t last_ack_ms;
    uint32_t ble;                                       /* 1: the frame link is Bluetooth, paced for it */
    uint32_t frame_ms;                                  /* the frame period in use */
    uint32_t wire_cap;                                  /* framed TILES bytes allowed unacknowledged; 0: no cap */
    uint32_t wire_in_flight;                            /* framed TILES bytes unacknowledged now */
    uint32_t reduced;                                   /* tiles sent reduced (Bluetooth, ble_colors) */
    uint32_t refined;                                   /* reduced tiles sent again exactly */
    uint32_t inexact;                                   /* tiles the unit shows reduced now */
    uint32_t lossy;                                     /* the colours a tile is reduced to now; 0 lossless */
    uint32_t hold;                                      /* 1: screen changes go whole (HOLD) on this link now */
    uint32_t held;                                      /* frames sent with HOLD */
    uint32_t midi_in, midi_in_bytes, midi_in_bad;       /* MIDI_IN messages delivered, their bytes, malformed */
    uint32_t touch_sent;                                /* TOUCH messages sent */
    uint32_t touch;                                     /* RFM_TOUCH_F_* in force now (0: none, or a unit without) */
    uint32_t audio;                                     /* 1: the unit is in the audio mode (no screen sent) */
    uint32_t audio_rate;                                /* the stream's rate while on */
    uint32_t audio_blocks, audio_wire;                  /* AUDIO blocks sent, their framed bytes */
    uint32_t audio_dropped;                             /* samples given while the mode was not on */
    /* the unit's last AUDIO_R: its buffer's target and fill (ms), blocks taken, lost, underruns, skipped */
    uint32_t audio_buffer_ms, audio_fill_ms, audio_unit_blocks, audio_lost, audio_underruns, audio_skipped;
    uint32_t slow;                                      /* 1: the frame link is paced as a slow link (cfg.slow_link) */
    uint32_t rate;                                      /* a paced link's body bytes a second (0: not paced) */
    uint32_t tcp;                                       /* 1: the frame link is TCP (the Wi-Fi build) */
    uint32_t panel_ev, panel_ev_bad;                    /* PANEL_EV messages taken (TCP), malformed */
    uint32_t draw_us_max;                               /* the longest draw_us a FRAME_ACK gave */
    uint32_t panel_r_gap_max;                           /* the longest ms between PANEL_Rs in an active session */
    uint32_t reset_reason;                              /* the last shadow reset's reason (FRAME_ACK bits 4..7) */
    uint32_t taken;                                     /* times another host took the unit (RFM_S_TAKEN) */
    uint32_t owner;                                     /* the host id the unit last named in PANEL_R (0: none) */
} rfm_session_stats_t;                                  /* (all uint32: web/remote reads it as an array) */

typedef struct rfm_session rfm_session_t;
rfm_session_t *rfm_session_new(const rfm_session_cfg_t *cfg, const rfm_session_cb_t *cb);
void rfm_session_free(rfm_session_t *s);

int rfm_session_add_link(rfm_session_t *s, int kind, rfm_write_fn write, void *ctx, const char *name);  /* id, -1 */
void rfm_session_remove_link(rfm_session_t *s, int id, uint32_t now_ms);
/* the link's byte stream started afresh (a TCP link reconnected: a new connection; a link whose write failed is alive
 * again): its parser and sequence numbers reset; a session on it is gone (the unit ended it), so DISCOVER */
void rfm_session_link_reset(rfm_session_t *s, int id, uint32_t now_ms);
void rfm_session_rx(rfm_session_t *s, int id, const uint8_t *p, uint32_t n, uint32_t now_ms);
void rfm_session_poll(rfm_session_t *s, uint32_t now_ms);

void rfm_session_set_frame(rfm_session_t *s, const uint16_t *lcd);     /* a new screen (copied) */
void rfm_session_set_leds(rfm_session_t *s, const rfm_leds_t *l);
/* cfg.ble_colors now (0: lossless; a Bluetooth link's reduced tiles are then sent exactly at once) */
void rfm_session_set_ble_colors(rfm_session_t *s, uint32_t colors);
/* cfg.ble_hold now (0: every frame shown as it arrives, as before 0.2.2; a change being held goes on unheld) */
void rfm_session_set_ble_hold(rfm_session_t *s, int on);
/* cfg.key_touch now (RFM_TOUCH_F_*; sent at once in a session with a unit that has RFM_CAP_TOUCH) */
void rfm_session_set_key_touch(rfm_session_t *s, uint32_t flags);
/* cfg.ble_audio now (sent at the next poll: on, or off and the screen again) */
void rfm_session_set_ble_audio(rfm_session_t *s, int on);
/* the host's sound: n mono samples (-1..1) at rate Hz, as it plays (blocks go out as they complete); dropped unless
 * the unit is in the audio mode (rfm_session_audio_on) */
void rfm_session_audio(rfm_session_t *s, const float *pcm, uint32_t n, uint32_t rate);
int rfm_session_audio_on(const rfm_session_t *s);
void rfm_session_stop(rfm_session_t *s, uint32_t now_ms);               /* SESSION start=0, then STOPPED */
void rfm_session_restart(rfm_session_t *s, uint32_t now_ms);            /* back to DISCOVER (after stop too) */

int rfm_session_state(const rfm_session_t *s);
const char *rfm_session_state_name(int state);
const rfm_hello_t *rfm_session_hello(const rfm_session_t *s);           /* the unit's, once found */
int rfm_session_frame_link(const rfm_session_t *s);                     /* -1 none */
int rfm_session_midi_link(const rfm_session_t *s);
int rfm_session_link_kind(const rfm_session_t *s, int id);
/* a message of the caller's own on link id, outside the session's (e.g. WIFI to the unit on a USB SysEx link while
 * the session runs over TCP): framed for the link, not paced. 0 sent, -1 no such link or the write failed. The
 * reply comes to cb.msg */
int rfm_session_send(rfm_session_t *s, int id, uint8_t cmd, const uint8_t *body, uint32_t n);   /* (its framed copy wiped) */
/* HELLO on link id now (its HELLO_R updates rfm_session_link_hello); 0 sent */
int rfm_session_hello_link(rfm_session_t *s, int id);
/* the HELLO_R a link last gave, if it was RemoteFM1 v2 (NULL: none yet); *age_ms: since it came (with now_ms) */
const rfm_hello_t *rfm_session_link_hello(const rfm_session_t *s, int id, uint32_t now_ms, uint32_t *age_ms);
uint32_t rfm_session_budget(const rfm_session_t *s);                    /* bytes per frame in use */
uint32_t rfm_session_host_id(const rfm_session_t *s);                   /* the id this session sends (0: none yet) */
void rfm_session_stats(const rfm_session_t *s, rfm_session_stats_t *st);
const rfm_panel_t *rfm_session_panel(const rfm_session_t *s);
const rfm_screen_t *rfm_session_screen(const rfm_session_t *s);

#ifdef __cplusplus
}
#endif
#endif
