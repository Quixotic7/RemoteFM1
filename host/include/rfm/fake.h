/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* libremotefm1: a fake RemoteFM1 unit, the device side of docs/PROTOCOL.md v2 as far as a host can see it.
 * Portable C99. The tests and fm1remote's loopback mode (no --device) talk to it instead of the FM-1.
 *
 * It has a MIDI side (SysEx in, SysEx replies and the panel's plain MIDI out) and, optionally, a bulk side. The
 * host writes with rx_sx / rx_bk; the replies queue until the host takes them (take_sx / take_bk). poll() runs its
 * timers: keepalive expiry, PANEL_R every 500 ms in a session, FRAME_ACKs when the simulated wire has carried the
 * frame (rate_bps per side, 0: at once). It draws TILES with the reference decoder (tiles_ref.h) into its shadow, and
 * its panel shows the shadow at every END, except an END with HOLD (cfg.hold, RemoteFM1 0.2.2): that one's tiles show
 * with the next END without HOLD, or after RFM_HOLD_MS without TILES. Without cfg.hold the HOLD bit is ignored, as
 * 0.2.1 ignores it.
 * Outside a session it sends no PANEL_R; whether it still draws and acknowledges TILES is cfg.tiles_outside_session
 * (the spec leaves that open).
 * Faults for the tests: reboot (shadow black, session over, the next FRAME_ACK says shadow reset), deafness (host
 * messages lost), dropped FRAME_ACKs, dropped panel events (PANEL_R must repair them), a decode error. */
#ifndef RFM_FAKE_H
#define RFM_FAKE_H
#include <stdint.h>
#include "codec.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    const char *name;                                   /* "RemoteFM1"; another name / proto plays another firmware */
    uint8_t proto;                                      /* 2 */
    int silent;                                         /* never answers anything (a firmware that ignores us) */
    int has_bulk;
    uint32_t sx_rate_bps, bk_rate_bps;                  /* the simulated wire for TILES; 0: instant */
    uint16_t sx_body_max, bk_body_max;                  /* advertised and enforced (1024 / 16384) */
    int ble;                                            /* 1: the MIDI side is Bluetooth MIDI (0.2): its HELLO_R
                                                         * says sxq 128 and the Bluetooth bits; 2: USB while a
                                                         * Bluetooth computer is connected (the bits, sxq 960) */
    int hold;                                           /* 1 (default): HELLO_R caps has RFM_CAP_HOLD, and HOLD
                                                         * holds; 0: a unit before 0.2.2 */
    int midi_in;                                        /* 1 (default): HELLO_R caps has RFM_CAP_MIDI_IN, and
                                                         * rfm_fake_trs sends MIDI_IN in a session */
    int touch;                                          /* 1 (default): HELLO_R caps has RFM_CAP_TOUCH and TOUCH works
                                                         * (rfm_fake_key_vel / rfm_fake_press); 0: a unit before 0.3.1 */
    int audio;                                          /* 1 (default): HELLO_R caps has RFM_CAP_BLE_AUDIO and
                                                         * AUDIO_MODE works (AUDIO_R; TILES drawn, never shown, while
                                                         * on; AUDIO blocks counted and decoded, rfm_fake_audio) */
    int tcp;                                            /* 1: the Wi-Fi build (docs/PROTOCOL.md section 10): the bulk
                                                         * side is TCP (HELLO_R caps RFM_CAP_WIFI | RFM_CAP_PANEL_EV,
                                                         * transports bit6), and in a session on it the panel's events
                                                         * go as PANEL_EV there (batched until the host takes them),
                                                         * not as MIDI; rfm_fake_tcp_reset: a new connection */
    /* the Wi-Fi build's WIFI (docs/PROTOCOL.md section 10) on either side (HELLO_R caps RFM_CAP_WIFI): GET, SCAN
     * (wifi_scan_ms), LIST, SET (USB / SysEx only; joined after wifi_join_ms when the network is around and, if
     * secured, the password is 8..63 bytes, else failed: "not found" / "wrong password?"), FORGET, SAVED. Networks
     * around: wifi_nets, "SSID:RSSI:SECURED[:CHANNEL];..." (NULL: "Home:-48:1:6;Cafe:-71:0:11"); joined, the unit's
     * address is wifi_ip (a.b.c.d as 0xddccbbaa; 0: 192.168.1.42) and its port wifi_port (0: RFM_NET_TCP_PORT) */
    int wifi;
    const char *wifi_nets;
    uint32_t wifi_ip;
    uint16_t wifi_port;
    uint32_t wifi_scan_ms, wifi_join_ms;                /* 0: 1000 / 1500 */
    int tiles_outside_session;                          /* 1 (default): TILES / LEDS outside a session are still
                                                         * drawn and acknowledged (FRAME_ACK says shadow reset after
                                                         * a reboot); 0: ignored, no FRAME_ACK */
    int host_id;                                        /* 1 (default): HELLO_R caps has RFM_CAP_HOST_ID: PANEL_R
                                                         * names the session's host, another host's SESSION 0 is
                                                         * left; 0: a unit before it */
} rfm_fake_cfg_t;
void rfm_fake_cfg_default(rfm_fake_cfg_t *c);

typedef struct {
    uint32_t hellos, sessions_started, sessions_ended, keepalive_expired;
    uint32_t leds, tiles_msgs, frames, acks, acks_dropped, tile_bytes, decode_errs, panel_r, panel_req, msgs;
    uint32_t sx_msgs, bk_msgs;
    uint32_t held_frames, hold_timeouts, panel_updates; /* ENDs with HOLD (held only with cfg.hold, in a session);
                                                         * held tiles shown by the timeout; times the panel took
                                                         * the shadow */
    uint32_t audio_modes, audio_blocks, audio_bad, audio_gaps;   /* AUDIO_MODE taken; AUDIO blocks in the mode,
                                                         * malformed, seq gaps */
    uint32_t panel_ev, tcp_resets;                      /* (cfg.tcp) PANEL_EV messages sent; connections started */
    uint32_t taken, end_refused;                        /* (cfg.host_id) sessions another host took over; SESSION 0s
                                                         * from another host, left */
} rfm_fake_stats_t;

typedef struct rfm_fake rfm_fake_t;
rfm_fake_t *rfm_fake_new(const rfm_fake_cfg_t *cfg);
void rfm_fake_free(rfm_fake_t *f);

void rfm_fake_rx_sx(rfm_fake_t *f, const uint8_t *p, uint32_t n, uint32_t now_ms);
void rfm_fake_rx_bk(rfm_fake_t *f, const uint8_t *p, uint32_t n, uint32_t now_ms);
uint32_t rfm_fake_take_sx(rfm_fake_t *f, uint8_t *out, uint32_t cap);  /* device -> host MIDI bytes */
uint32_t rfm_fake_take_bk(rfm_fake_t *f, uint8_t *out, uint32_t cap);
void rfm_fake_poll(rfm_fake_t *f, uint32_t now_ms);

/* the panel (sent as plain MIDI at once, and kept for PANEL_R) */
void rfm_fake_key(rfm_fake_t *f, uint32_t k, int down);
/* TOUCH (cfg.touch): a key pressed at vel (sent as vel when the session asked for velocity, else 100); a held key's
 * pressure 0..127 (AF, when the session asked for it; every call sends) */
void rfm_fake_key_vel(rfm_fake_t *f, uint32_t k, int down, uint32_t vel);
void rfm_fake_press(rfm_fake_t *f, uint32_t k, uint32_t p);
uint32_t rfm_fake_touch(const rfm_fake_t *f);           /* RFM_TOUCH_F_* in force; TOUCH messages taken (>> 8) */
void rfm_fake_button(rfm_fake_t *f, uint32_t b, int down);
void rfm_fake_enc(rfm_fake_t *f, uint32_t e, int32_t detents);
void rfm_fake_master(rfm_fake_t *f, uint32_t adc);

/* (cfg.tcp) the host's TCP connection closed, or a new one accepted: its parser and sequence numbers start afresh,
 * what was queued for it is gone, and a session on it ends (as the Wi-Fi build has it) */
void rfm_fake_tcp_reset(rfm_fake_t *f);

/* (cfg.wifi) the unit's Wi-Fi: its state (RFM_WIFI_ST_*), the network joined or being joined (ssid: 33 bytes, or
 * NULL); the networks kept (i: 0 the most recent; 0 none); 1 if the network kept as ssid has exactly this password
 * (the tests' check that SET carried it; the fake keeps it, the real unit keeps it in its flash) */
int rfm_fake_wifi_state(const rfm_fake_t *f, char *ssid);
int rfm_fake_wifi_kept(const rfm_fake_t *f, int i, char *ssid);
int rfm_fake_wifi_pass_is(const rfm_fake_t *f, const char *ssid, const char *pass);
/* (cfg.wifi) WIFI requests taken: all of them, SETs, SCANs */
void rfm_fake_wifi_counts(const rfm_fake_t *f, uint32_t *reqs, uint32_t *sets, uint32_t *scans);

/* faults */
void rfm_fake_reboot(rfm_fake_t *f);
void rfm_fake_deaf(rfm_fake_t *f, int on);              /* host -> device messages vanish */
void rfm_fake_drop_acks(rfm_fake_t *f, uint32_t n);     /* the next n FRAME_ACKs are not sent */
void rfm_fake_drop_midi(rfm_fake_t *f, uint32_t n);     /* the next n panel events are not sent */
void rfm_fake_decode_error(rfm_fake_t *f);
/* MIDI into the unit's TRS jack: whole messages with their status; in a session (cfg.midi_in), MIDI_IN to the host
 * on the session's link, at most RFM_MIDI_IN_MAX bytes a message (split at message boundaries); else dropped */
void rfm_fake_trs(rfm_fake_t *f, const uint8_t *msgs, uint32_t n);              /* the next TILES body is rejected */

int rfm_fake_session(const rfm_fake_t *f);              /* 0 none, 1 on SysEx, 2 on bulk */
uint32_t rfm_fake_owner(const rfm_fake_t *f);           /* the session's host id (0: none given, or no session) */
const uint8_t *rfm_fake_shadow(const rfm_fake_t *f);    /* 240 x 240 x 2 bytes, BE: emu_hal_t.lcd's layout */
const uint8_t *rfm_fake_panel(const rfm_fake_t *f);     /* what the unit shows (the same layout) */
int rfm_fake_holding(const rfm_fake_t *f);              /* tiles drawn and not shown (HOLD) */
/* the audio mode (cfg.audio): 1 while on; the last *n samples decoded from AUDIO blocks (up to 8192 kept) */
int rfm_fake_audio(const rfm_fake_t *f, const int16_t **pcm, uint32_t *n);
const rfm_leds_t *rfm_fake_leds(const rfm_fake_t *f);
void rfm_fake_stats(const rfm_fake_t *f, rfm_fake_stats_t *st);

#ifdef __cplusplus
}
#endif
#endif
