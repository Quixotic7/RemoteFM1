/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* RemoteFM1 in fm1-base's host simulator (tools/build.py firmware --host; base/host/plat_host.c, which includes app.c
 * at its end: its screen fb, its MIDI queue and its script are in scope). The port's stand-ins (rp_*: a USB host that
 * reads everything at once, the vendor rings in memory), a host on the other end of each transport (what the device
 * sends, parsed back with remote_proto.h's parsers), a reference screen the TILES commands also draw into, and the
 * script's commands and checks:
 *
 *   rf usb unplug | plug | reset | suspend | resume     the USB host goes, comes back, resets the bus, sleeps, wakes
 *                                (unplug and suspend: plat_usb_lost once, as felucca-bsp's patched usb.c has it)
 *   rf send T CMD [HEX...]       a message from the host on T (usb: SysEx through usb.c's tap, as the FM-1 has it;
 *                                bk: the vendor pair; ble: Bluetooth SysEx as packets through plat_midi_in), CMD hex
 *   rf hello T | rf panelreq T | rf session T 1|0 [KEEPALIVE_MS]
 *   rf led T WHAT LEVEL          one LED in the host's LED picture (WHAT: a key 0..26, bN a button by matrix number,
 *                                green; LEVEL lit, mid, dim, faint, off), and the whole picture sent (LEDS)
 *   rf tiles T FRAME end|hold|more RECT...   one TILES message (hold: END with HOLD), each RECT drawn into the
 *                                reference screen too:
 *                                fill:X,Y,W,H,C (C: RGB565, hex)  raw:X,Y,W,H,SEED  pal:X,Y,W,H,N,SEED
 *                                rle:X,Y,W,H,SEED  copy:X,Y,W,H,SX,SY  badpal:X,Y,W,H (n = 1: malformed)
 *   rf raw T HEX...              bytes as they are on T (usb: SysEx bytes through the tap; bk: into the ring)
 *   rf ota                       an update frame (F0 00 59 ... F7) from USB, between RemoteFM1's
 *   rf snap                      the reference screen kept as it is now (rf_screen_snap: the panel is that one)
 *   rf net connect | close       (the Wi-Fi build) a host on the TCP transport comes, or goes: T "net" is then
 *                                the bulk framing through net/rfm_net.c's rings, as TCP would carry it
 *   rf wifi set SSID PASS | get | saved | forget K | scan [1] | list WHICH FIRST   (the Wi-Fi build) WIFI over USB
 *                                SysEx (PASS "-": none)
 *   rf wfstore                   (the Wi-Fi build) OBJ_WIFI saved and loaded back (expect rf_wfstore 1: whole, and
 *                                kept compact in OBJ_RF)
 *   rf serve SECONDS [PORT [stdin]]   (the Wi-Fi build) the simulator in real time for SECONDS, net/rfm_net.c on
 *                                this computer's sockets: TCP on 127.0.0.1:PORT (7740), discovery on UDP 7741, for
 *                                tools/wifi_probe.py --sim (docs/WIFI.md). With "stdin": lines from standard input are
 *                                taken while it serves (a host's end-to-end test drives the panel): key K down [VEL]|up,
 *                                press BTN, release BTN, spin ENC N, master N (as the script's), stall MS (the sockets
 *                                left alone: a TCP stall, as a segment lost on the radio), drop (the FM-1 closes
 *                                the host's connection), end (the serve ends now); each answered "ok WORD" on stdout
 * expect (an int; "<N" / ">N" bounds): rf_session, rf_session_t (0 usb, 1 bk, 2 ble), rf_n_T_CC (replies of command
 * CC, hex, on T), rf_ack_frame, rf_ack_status, rf_ack_t, rf_ack_pending, rf_hello_caps, rf_hello_session,
 * rf_hello_transports, rf_hello_sxq, rf_hello_ident (1: the identity's first 8 characters), rf_panel_flags,
 * rf_panel_keys, rf_panel_buttons, rf_panel_master, rf_panel_encN, rf_shadow_ok (the shadow is the reference),
 * rf_screen_ok (the panel is), rf_screen_snap (the panel is the screen of rf snap), rf_screen_black, rf_frames,
 * rf_decode_errs, rf_ota_frames, rf_bad_T, rf_drop_T, rf_lit_keys, rf_lit_btns (plat.h's labels), rf_mid_keys,
 * rf_glow_keys, rf_held (tiles drawn, not shown: HOLD), rf_held_frames, rf_hold_timeouts, rf_mi_n (MIDI_IN bytes the
 * host got, all transports), rf_mi_bK (byte K of them), rf_mi_msgs (MIDI_IN messages), rf_mi_bad (one not whole
 * messages, or longer than RFM_MIDI_IN_MAX), rf_midi_drop; the Wi-Fi build: rf_net_up, rf_wifi_op, rf_wifi_status,
 * rf_wifi_state, rf_wifi_saved, rf_wifi_host, rf_wifi_ssid_len, rf_wifi_heap (the app's share, bytes), rf_wifi_ip_last
 * (the address's last byte), rf_wifi_tail (WIFI_R's length past the SSID and the reason), rf_ev_net_n (PANEL_EV bytes
 * the host got on TCP), rf_ev_net_bad (PANEL_EVs not whole channel messages, or longer than RFM_PANEL_EV_MAX),
 * rf_ev_net_bK (byte K of the last PANEL_EV) */
#include <stdlib.h>
#include <string.h>
#if FM1B_WIFI
#include <fcntl.h>
#include <unistd.h>
#include <sys/time.h>
#endif
static void run_ms(uint32_t ms);                    /* (plat_host.c's, below) */

/* ------------------------------------------------------------------ the port --- */
static int hp_cfg = 1, hp_live = 1;
static uint32_t hp_resets;
static void rp_service(void) {}
static int rp_usb_cfg(void) { return hp_cfg && plat_usb_host_state() == USBH_OFF; }   /* (USB HOST: no computer) */
static int rp_usb_live(void) { return rp_usb_cfg() && hp_live; }
static int rp_usb_out(void)
{
    return plat_usb_host_state() == USBH_OFF ? rp_usb_cfg() : plat_midi_out_room(TO_USB) > 0u;   /* (its device) */
}
static uint32_t rp_usb_resets(void) { return hp_resets; }

/* the host on the other end: what the device sends, parsed per transport */
static rf_tstats_t hs_st[RF_NT];
static rf_sx_t hs_sx[2];
static rf_bk_t hs_bk;
#if FM1B_WIFI
static rf_bk_t hs_bk_net;                           /* the host at the other end of TCP */
static uint8_t hs_wifi[512];                        /* the last WIFI_R */
static uint32_t hs_wifi_n;
static uint8_t hs_ev[RFM_PANEL_EV_MAX];             /* the last PANEL_EV */
static uint32_t hs_ev_len, hs_ev_n, hs_ev_bad;
#endif
static uint8_t hs_buf[RF_NT][RFM_BK_BODY_MAX];
static uint32_t hs_n[RF_NT][128];
static struct {
    uint32_t frame, status, pending, t;
} hs_ack;
static uint8_t hs_hello[RFM_HELLO_LEN], hs_panel[RFM_PANEL_LEN];
static uint8_t hs_mi[1024];
static uint32_t hs_mi_n, hs_mi_msgs, hs_mi_bad;
static void hs_msg(void *ctx, uint32_t cmd, const uint8_t *b, uint32_t len)
{
    uint32_t t = (uint32_t)(uintptr_t)ctx, i;
    hs_n[t][cmd & 127u]++;
    if (cmd == RFM_MIDI_IN) {                       /* whole messages, each with its status */
        uint32_t k = 0;
        hs_mi_msgs++;
        if (!len || len > RFM_MIDI_IN_MAX)
            hs_mi_bad++;
        while (k < len) {
            uint32_t st = b[k], n = st >= 0xF8u ? 1u : (st & 0xE0u) == 0xC0u ? 2u : 3u;
            if (st < 0x80u || (st >= 0xF0u && st < 0xF8u) || k + n > len) {
                hs_mi_bad++;
                break;
            }
            k += n;
        }
        for (i = 0; i < len; i++)
            hs_mi[hs_mi_n++ % sizeof hs_mi] = b[i];
    }
    if (cmd == RFM_FRAME_ACK && len >= RFM_ACK_LEN) {
        hs_ack.frame = rf_rd16(b);
        hs_ack.status = b[2];
        hs_ack.pending = b[11];
        hs_ack.t = t;
    } else if (cmd == RFM_HELLO_R && len >= RFM_HELLO_LEN) {
        for (i = 0; i < RFM_HELLO_LEN; i++)
            hs_hello[i] = b[i];
    } else if (cmd == RFM_PANEL_R && len >= RFM_PANEL_LEN) {
        for (i = 0; i < RFM_PANEL_LEN; i++)
            hs_panel[i] = b[i];
    }
#if FM1B_WIFI
    if (cmd == RFM_WIFI_R && len <= sizeof hs_wifi) {
        memcpy(hs_wifi, b, len);
        hs_wifi_n = len;
    }
    if (cmd == RFM_PANEL_EV) {                      /* channel messages, each with its status, 1..96 bytes */
        uint32_t k = 0;
        if (!len || len > RFM_PANEL_EV_MAX)
            hs_ev_bad++;
        while (k < len) {
            uint32_t st = b[k], n = (st & 0xE0u) == 0xC0u ? 2u : 3u;
            if (st < 0x80u || st >= 0xF0u || k + n > len) {
                hs_ev_bad++;
                break;
            }
            k += n;
        }
        hs_ev_n += len;
        hs_ev_len = len <= sizeof hs_ev ? len : 0u;
        memcpy(hs_ev, b, hs_ev_len);
    }
#endif
}
static void hs_pkt(rf_sx_t *s, uint32_t pkt)        /* a USB-MIDI SysEx packet's bytes to a parser */
{
    uint32_t cin = pkt & 15u, nb = cin == 4u || cin == 7u ? 3u : cin == 6u ? 2u : 1u, j;
    if (cin < 4u || cin > 7u)
        return;
    for (j = 0; j < nb; j++)
        rf_sx_byte(s, (pkt >> (8u * (j + 1u))) & 0xFFu);
}

static uint32_t rp_sx_room(void) { return SXQ; }
static void rp_sx_begin(void) {}
static void rp_sx_put(uint32_t pkt) { hs_pkt(&hs_sx[0], pkt); }
static void rp_sx_end(void) {}

#define HB_N 65536u
static uint8_t hb_in[HB_N];                          /* host -> device, the vendor pair */
static uint32_t hb_w, hb_r;
static uint32_t rp_bk_avail(void) { return hb_w - hb_r; }
static uint32_t rp_bk_read(uint8_t *dst, uint32_t n)
{
    uint32_t i;
    if (n > hb_w - hb_r)
        n = hb_w - hb_r;
    for (i = 0; i < n; i++)
        dst[i] = hb_in[hb_r++ % HB_N];
    return n;
}
static uint32_t rp_bk_room(void) { return hp_cfg ? 32768u : 0u; }
static int rp_bk_send(const uint8_t *a, uint32_t na, const uint8_t *b, uint32_t nb)
{
    if (!hp_cfg)
        return -1;
    rf_bk_feed(&hs_bk, a, na);
    rf_bk_feed(&hs_bk, b, nb);
    return 1;
}
static uint32_t rp_bk_rx_n(void) { return 32768u; }
static uint32_t rp_bk_tx_n(void) { return 32768u; }
static void rp_ble_put(uint32_t pkt)
{
    plat_midi_send(pkt, TO_BLE_HOST);                /* (counted and logged by the simulator) */
    hs_pkt(&hs_sx[1], pkt);
}
static void rp_lcd_baud(uint32_t b) { (void)b; }
static void rp_wdt(void) {}
#if !RFM_SHADOW
static void rp_wait_idle(void) {}
#endif
static void rp_counters(uint32_t *c)
{
    uint32_t i;
    for (i = 0; i < RC_N; i++)
        c[i] = 0;
    c[RC_RESETS] = hp_resets;
}

/* ------------------------------------------------------------------ the host's side: in --- */
/* USB SysEx, byte by byte as felucca-bsp's sysex_byte has it: the tap first; what it does not claim is collected for
 * the updater (one frame of 640 bytes at most), as ota.c would get it */
static uint8_t hu_on, hu_collect;
static uint32_t hu_pos, hu_ota_frames;
static void hu_byte(uint32_t b)
{
    if (b >= 0xF8u)
        return;
    if ((b & 0x80u) && b != 0xF0u && b != 0xF7u) {
        (void)rf_sx_tap(b);
        hu_on = hu_collect = 0;
        return;
    }
    if (b == 0xF0u) {
        hu_on = hu_collect = 1;
        hu_pos = 0;
    }
    if (rf_sx_tap(b))
        hu_collect = 0;
    if (!hu_on)
        return;
    if (hu_collect && b != 0xF0u && b != 0xF7u && ++hu_pos > 640u)
        hu_collect = 0;
    if (b == 0xF7u) {
        if (hu_collect && hu_pos)
            hu_ota_frames++;
        hu_on = hu_collect = 0;
    }
}
static int hb_ble_in(const uint8_t *m, uint32_t n)   /* Bluetooth: packets into the simulator's MIDI queue */
{
    uint32_t i;
    if (MQ - (mi_w - mi_r) < (n + 2u) / 3u)
        return -1;
    for (i = 0; i < n; i += 3u) {
        uint32_t k = n - i < 3u ? n - i : 3u, cin = i + k == n ? 4u + k : 4u;
        min_q[mi_w % MQ] = cin | (uint32_t)m[i] << 8 | (k > 1u ? (uint32_t)m[i + 1u] << 16 : 0u) |
                           (k > 2u ? (uint32_t)m[i + 2u] << 24 : 0u);
        min_port[mi_w++ % MQ] = PORT_BLE;
    }
    return 0;
}
static int hb_t(const char *s)                       /* a transport's name */
{
#if FM1B_WIFI
    if (!strcmp(s, "net"))
        return (int)RF_T_NET;
#endif
    return !strcmp(s, "usb") ? (int)RF_T_SX : !strcmp(s, "bk") ? (int)RF_T_BK : !strcmp(s, "ble") ? (int)RF_T_BLE : -1;
}
#if FM1B_WIFI
static int hs_serving;                              /* rf serve: the real sockets, not the script's host */
static int hs_wfstore;                              /* rf wfstore's outcome */
static uint32_t hs_net_w;                           /* the script's host's frames on TCP */
/* rf serve ... stdin: the panel driven from standard input while serving (a host's end-to-end test); 1: "end" */
static char hs_ctl[512];
static uint32_t hs_ctl_n;
static uint64_t hs_stall_until;                     /* (stall MS: the sockets left alone until then, real time, us) */
static uint64_t hs_real_us(void)
{
    struct timeval tv;
    gettimeofday(&tv, 0);
    return (uint64_t)tv.tv_sec * 1000000u + (uint64_t)tv.tv_usec;
}
#define hs_stall (hs_real_us() < hs_stall_until)
static int hs_ctl_name(const char *const *t, int n, const char *w)    /* (plat_host.c's names: defined after app.c) */
{
    int i;
    for (i = 0; i < n; i++)
        if (!strcmp(t[i], w))
            return i;
    return -1;
}
static int hs_serve_ctl(void)
{
    char *nl;
    ssize_t r = read(0, hs_ctl + hs_ctl_n, sizeof hs_ctl - 1u - hs_ctl_n);
    if (r > 0)
        hs_ctl_n += (uint32_t)r;
    hs_ctl[hs_ctl_n] = 0;
    while ((nl = strchr(hs_ctl, '\n')) != NULL) {
        char w[5][32] = {{0}};
        int e, end = 0;
        *nl = 0;
        sscanf(hs_ctl, "%31s %31s %31s %31s %31s", w[0], w[1], w[2], w[3], w[4]);
        static const char *const BTN[NB] = {"FX", "SEL", "ENV", "LFO", "EDIT", "GLO", "HOME", "SAVE", "ARP", "SEQ",
                                            "PLAY", "REC", "OCT-", "OCT+"};
        static const char *const ENC[NE] = {"SELECT", "ALGO", "PRESET", "K1", "K2", "K3", "K4"};
        if (!strcmp(w[0], "key") && (e = atoi(w[1])) >= 0 && e < 27) {   /* (K: 0..26 only; key K down [VEL]) */
            const int down = !strcmp(w[2], "down");
#ifdef APP_KEY_SENSE
            app_host_key((uint32_t)e, down ? (atoi(w[3]) > 0 ? (uint32_t)atoi(w[3]) : 100u) : 0u, 0u);   /* (TOUCH) */
#endif
            if (down)
                held_keys |= 1u << e;
            else
                held_keys &= ~(1u << e);
        } else if ((!strcmp(w[0], "press") || !strcmp(w[0], "release")) && (e = hs_ctl_name(BTN, NB, w[1])) >= 0) {
            if (w[0][0] == 'p')
                held_btn |= 1u << e;
            else
                held_btn &= ~(1u << e);
        } else if (!strcmp(w[0], "spin") && (e = hs_ctl_name(ENC, NE, w[1])) >= 0) {
            enc_acc[e] += atoi(w[2]);
        } else if (!strcmp(w[0], "master")) {
            master = (uint32_t)atoi(w[1]);
        } else if (!strcmp(w[0], "stall")) {         /* stall MS: a TCP stall (a segment lost on the radio, resent
                                                     * late): the sockets untouched, the app running */
            hs_stall_until = hs_real_us() + (uint64_t)atoi(w[1]) * 1000u;
        } else if (!strcmp(w[0], "drop")) {
            rfn_close();
        } else if (!strcmp(w[0], "end")) {
            end = 1;
        } else if (w[0][0]) {
            printf("rf serve: %s?\n", w[0]);
            w[0][0] = 0;
        }
        if (w[0][0])
            printf("ok %s\n", w[0]);
        fflush(stdout);
        hs_ctl_n -= (uint32_t)(nl + 1 - hs_ctl);
        memmove(hs_ctl, nl + 1, hs_ctl_n + 1u);
        if (end)
            return 1;
    }
    if (hs_ctl_n == sizeof hs_ctl - 1u)
        hs_ctl_n = 0;                               /* (a line too long: dropped) */
    return 0;
}
static int hs_net_pump(void)                        /* what the device queued for TCP, to the script's host */
{
    uint8_t b[1024];
    uint32_t n, got = 0;
    if (hs_serving)
        return !hs_stall && rfn_poll() > 0;         /* (stall: the sockets left alone) */
    while ((n = rfn_test_take(b, sizeof b)) > 0) {
        rf_bk_feed(&hs_bk_net, b, n);
        got += n;
    }
    return got > 0;
}
#endif
static uint8_t hb_m[3 * RFM_BK_BODY_MAX];
static int hb_send(int t, uint32_t cmd, const uint8_t *body, uint32_t n)   /* a message from the host on t */
{
    uint32_t i, m;
    if (t == (int)RF_T_BK) {
        rf_bk_header(hb_m, cmd, n, hb_w);
        for (i = 0; i < n; i++)
            hb_m[RF_BK_HDR + i] = body[i];
        for (i = 0; i < RF_BK_HDR + n; i++)
            hb_in[hb_w++ % HB_N] = hb_m[i];
        return 0;
    }
#if FM1B_WIFI
    if (t == (int)RF_T_NET) {                       /* as TCP carries it: into the device's rx ring */
        rf_bk_header(hb_m, cmd, n, hs_net_w++);
        for (i = 0; i < n; i++)
            hb_m[RF_BK_HDR + i] = body[i];
        return rfn_test_inject(hb_m, RF_BK_HDR + n) == RF_BK_HDR + n ? 0 : -1;
    }
#endif
    if (n > RFM_SX_BODY_MAX + 64u)
        return -1;
    m = rf_sx_encode(cmd, body, n, hb_m);
    if (t == (int)RF_T_BLE)
        return hb_ble_in(hb_m, m);
    for (i = 0; i < m; i++)
        hu_byte(hb_m[i]);
    return 0;
}

/* ------------------------------------------------------------------ the reference screen --- */
static uint16_t ref[RFM_W * RFM_H];                  /* RGB565 values (the shadow keeps them byte-swapped) */
static uint16_t snap[RFM_W * RFM_H];                 /* ref as rf snap found it */
static uint16_t hb_px(uint32_t x, uint32_t y, uint32_t seed) { return (uint16_t)(x * 2654435761u ^ y * 40503u ^ seed * 977u); }
static uint16_t hb_pal(uint32_t k, uint32_t seed) { return (uint16_t)(seed * 9973u + k * 4099u + 0x1111u); }
static uint8_t hb_body[RFM_BK_BODY_MAX];
static uint32_t hb_len;
static void hb_put(uint32_t b) { if (hb_len < sizeof hb_body) hb_body[hb_len++] = (uint8_t)b; }
static void hb_put16be(uint32_t v) { hb_put(v >> 8); hb_put(v & 0xFFu); }
static int hb_rect(const char *s)                    /* one RECT token into the body and the reference */
{
    char kind[8] = {0};
    unsigned v[6] = {0};
    int n = sscanf(s, "%7[a-z]:%u,%u,%u,%u,%x,%x", kind, &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]);
    uint32_t x = v[0], y = v[1], w = v[2], h = v[3], i, j;
    if (n < 5)
        return -1;
    if (!strcmp(kind, "pal") || !strcmp(kind, "copy"))   /* (decimal) */
        n = sscanf(s, "%7[a-z]:%u,%u,%u,%u,%u,%u", kind, &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]);
    hb_put(x);
    hb_put(y);
    hb_put(w);
    hb_put(h);
    if (!strcmp(kind, "fill")) {
        hb_put(RFM_ENC_FILL);
        hb_put16be(v[4]);
        for (j = 0; j < h; j++)
            for (i = 0; i < w; i++)
                ref[(y + j) * RFM_W + x + i] = (uint16_t)v[4];
    } else if (!strcmp(kind, "raw")) {
        hb_put(RFM_ENC_RAW);
        for (j = 0; j < h; j++)
            for (i = 0; i < w; i++) {
                uint16_t c = hb_px(x + i, y + j, v[4]);
                hb_put16be(c);
                ref[(y + j) * RFM_W + x + i] = c;
            }
    } else if (!strcmp(kind, "pal")) {
        uint32_t np = v[4], bpp = rfm_pal_bpp(np);
        hb_put(RFM_ENC_PAL);
        hb_put(np);
        for (i = 0; i < np; i++)
            hb_put16be(hb_pal(i, v[5]));
        for (j = 0; j < h; j++) {
            uint32_t acc = 0, nbits = 0;
            for (i = 0; i < w; i++) {
                uint32_t k = (i + 3u * j + v[5]) % np;
                ref[(y + j) * RFM_W + x + i] = hb_pal(k, v[5]);
                acc = acc << bpp | k;
                nbits += bpp;
                if (nbits == 8u) {
                    hb_put(acc);
                    acc = nbits = 0;
                }
            }
            if (nbits)
                hb_put(acc << (8u - nbits));         /* each row on a byte boundary, MSB first */
        }
    } else if (!strcmp(kind, "rle")) {
        uint32_t k, run = 0, total = w * h;
        uint16_t c = 0;
        hb_put(RFM_ENC_RLE);
        for (k = 0; k <= total; k++) {
            uint16_t p = k < total ? (uint16_t)(((k / 7u + v[4]) % 3u) * 0x2945u + 0x0821u) : 0;
            if (k < total)
                ref[(y + k / w) * RFM_W + x + k % w] = p;
            if (run && (k == total || p != c || run == 256u)) {
                hb_put(run - 1u);
                hb_put16be(c);
                run = 0;
            }
            c = p;
            run++;
        }
    } else if (!strcmp(kind, "copy")) {
        static uint16_t t[RFM_W * RFM_H];
        uint32_t sx = v[4], sy = v[5];
        hb_put(RFM_ENC_COPY);
        hb_put(sx);
        hb_put(sy);
        for (j = 0; j < h; j++)
            for (i = 0; i < w; i++)
                t[j * w + i] = ref[(sy + j) * RFM_W + sx + i];
        for (j = 0; j < h; j++)
            for (i = 0; i < w; i++)
                ref[(y + j) * RFM_W + x + i] = t[j * w + i];
    } else if (!strcmp(kind, "badpal")) {
        hb_put(RFM_ENC_PAL);
        hb_put(1);                                   /* n = 1: out of range */
        hb_put16be(0xFFFFu);
    } else {
        return -1;
    }
    return 0;
}

/* ------------------------------------------------------------------ the script --- */
static uint8_t hl[4][RFM_NCOL];                      /* the host's LED picture: lit, mid, dim, faint */
static uint8_t hl_green;
static int hb_hex(const char *q, uint8_t *out, uint32_t max)   /* hex bytes from q */
{
    uint32_t n = 0;
    char *e;
    for (;;) {
        unsigned long v = strtoul(q, &e, 16);
        if (e == q || n == max)
            break;
        out[n++] = (uint8_t)v;
        q = e;
    }
    return (int)n;
}
static const char *hb_word(const char *line, int k)  /* the k-th word of the line */
{
    const char *p = line;
    while (k--) {
        p += strspn(p, " \t");
        p += strcspn(p, " \t\r\n");
    }
    return p + strspn(p, " \t");
}
static void hb_run(void) { run_ms(2); }

/* the standalone's checks by text: sa chord NAME (the Notes view's chord of the notes held now, "-" none), sa name
 * TEXT (the voice's name); a mismatch is a failure (app_host_fails); sa clkmark: clock out counted from now
 * (expect sa_clk_since) */
static int sa_host_fails;
static uint32_t sa_clk_mark;
static void sa_host_check(const char *what, const char *got, const char *want)
{
    if (strcmp(got, want)) {
        printf("FAIL sa %s: \"%s\", wanted \"%s\"\n", what, got, want);
        sa_host_fails++;
    } else {
        printf("  ok sa %s \"%s\"\n", what, got);
    }
}
int app_host_fails(void) { return sa_host_fails; }

int app_host_cmd(const char *cmd, const char *a, const char *b, const char *c, const char *d)
{
    int t = hb_t(b);
    uint8_t body[64];
    if (!strcmp(cmd, "sa")) {
        char got[40];
        if (!strcmp(a, "clkmark")) {
            sa_clk_mark = sar.clk_out;
            return 1;
        }
        if (!strcmp(a, "chord")) {
            uint8_t held[128];
            uint32_t n = 0, i;
            sa_chord_t ch;
            for (i = 0; i < 128u; i++)
                if (sa.held[i])
                    held[n++] = (uint8_t)i;
            sa_chord_name(held, n, &ch);
            snprintf(got, sizeof got, "%s%s%s", ch.main, ch.ext, ch.bass);
            sa_host_check("chord", n ? got : "-", b);
#if FM1B_WIFI
        } else if (!strcmp(a, "wfpw")) {         /* sa wfpw TEXT: the Wi-Fi page's password is TEXT (never shown) */
            const char *want = hb_word(plat_host_line, 2);
            char w[80];
            snprintf(w, sizeof w, "%s", want);
            w[strcspn(w, "\r\n")] = 0;
            if (strcmp(wp_pw, w) || wp.len != strlen(w)) {
                printf("FAIL sa wfpw: the password typed is not the one expected (%u characters, wanted %u)\n",
                       (unsigned)wp.len, (unsigned)strlen(w));
                sa_host_fails++;
            } else {
                printf("  ok sa wfpw (%u characters)\n", (unsigned)wp.len);
            }
#endif
        } else if (!strcmp(a, "name")) {
            const char *want = hb_word(plat_host_line, 2);
            char w[40];
            snprintf(w, sizeof w, "%s", want);
            w[strcspn(w, "\r\n")] = 0;
            sa_host_check("name", sa.name, w);
        } else if (!strcmp(a, "dx7bank")) {     /* sa dx7bank N [usb|ble] [bad]: a DX7 32-voice dump, its voices
                                                 * the INIT VOICE named "USRn Vvv", over USB or Bluetooth MIDI */
            static uint8_t dx[4104];
            uint32_t v, i, sum = 0, ble = !strcmp(c, "ble");
            dx[0] = 0xF0, dx[1] = 0x43, dx[2] = 0x00, dx[3] = 0x09, dx[4] = 0x20, dx[5] = 0x00;
            for (v = 0; v < 32u; v++) {
                char nm[16];
                memcpy(dx + 6 + 128u * v, sa_synth_init_vmem(), 128);
                snprintf(nm, sizeof nm, "USR%d V%02u  ", atoi(b), v + 1u);
                memcpy(dx + 6 + 128u * v + 118u, nm, 10);
                dx[6 + 128u * v + 110u] = (uint8_t)(v & 31u);    /* (each its own algorithm) */
            }
            for (i = 6; i < 4102u; i++)
                sum += dx[i];
            dx[4102] = (uint8_t)((0u - sum) & 0x7Fu) ^ (!strcmp(d, "bad") ? 1u : 0u);
            dx[4103] = 0xF7;
            if (ble)
                for (i = 0; i < 4104u; i += 300u) {
                    while (hb_ble_in(dx + i, 4104u - i < 300u ? 4104u - i : 300u) < 0)
                        run_ms(1);
                    run_ms(1);
                }
            else
                for (i = 0; i < 4104u; i++)
                    hu_byte(dx[i]);
            run_ms(150);                          /* (written in steps: sa/sa_store.c) */
        } else if (!strcmp(a, "clock")) {       /* sa clock BPM MS: a computer's MIDI clock for MS ms (USB MIDI in) */
            double iv = 60000.0 / (atof(b) * 24.0), next = 0.0;
            int ms = atoi(c), i;
            for (i = 0; i < ms; i++) {
                if (i >= (int)next) {
                    sa_midi_in(0x0Fu | 0xF8u << 8, PORT_USB);
                    next += iv;
                }
                run_ms(1);
            }
        } else if (!strcmp(a, "loopget")) {     /* sa loopget K: SA_LOOP GET's replies give loop K's events back */
            static uint8_t out[SA_LOOP_REPLY];
            uint32_t k = (uint32_t)atoi(b) % SA_LOOPS, first = 0, bad = 0, n;
            do {
                uint8_t q[5] = {1, (uint8_t)k, (uint8_t)first, (uint8_t)(first >> 8), 100};
                n = sa_loop_cmd(q, 5, out);
                if (n < 14u || out[13] * 8u + 14u != n || (out[4] | out[5] << 8) != sl.n[k])
                    bad++;
                else if (memcmp(out + 14, &sa_lpool[sl.at[k] + first], 8u * out[13]))
                    bad++;
                first += n >= 14u ? out[13] : 0u;
            } while (!bad && n > 14u);
            if (bad || first != sl.n[k])
                printf("FAIL sa loopget %u: %u of %u events\n", k, first, sl.n[k]), sa_host_fails++;
            else
                printf("  ok sa loopget %u: %u events\n", k, first);
        } else if (!strcmp(a, "oldbank")) {     /* sa oldbank K SEQ: 0.3.0's bank in XDATA0's slot K (its layout:
                                                 * voices | 0x80, the header "RFUB" seq crc at 0x96000 + 32 K), named
                                                 * "OLDk Vvv"; written as the flash would hold it (the test's own) */
            uint32_t k = (uint32_t)atoi(b) % 3u, v, i;
            uint8_t *d = (uint8_t *)(uintptr_t)plat_data(0x93000u + 0x1000u * k);
            uint8_t *h = (uint8_t *)(uintptr_t)plat_data(0x96000u + 32u * k);
            uint32_t crc;
            for (v = 0; v < 32u; v++) {
                char nm[16];
                memcpy(d + 128u * v, sa_synth_init_vmem(), 128);
                snprintf(nm, sizeof nm, "OLD%u V%02u  ", k + 1u, v + 1u);
                memcpy(d + 128u * v + 118u, nm, 10);
                d[128u * v + 110u] = (uint8_t)(v & 31u);
            }
            for (i = 0; i < 4096u; i++)
                d[i] |= 0x80u;
            crc = sf_crc(d, 4096u, 0, 0xFFu);
            memset(h, 0xFF, 32);
            h[0] = 'R', h[1] = 'F', h[2] = 'U', h[3] = 'B', h[4] = (uint8_t)atoi(c);
            h[8] = (uint8_t)crc, h[9] = (uint8_t)(crc >> 8), h[10] = (uint8_t)(crc >> 16), h[11] = (uint8_t)(crc >> 24);
        } else if (!strcmp(a, "loopfill") || !strcmp(a, "loopcheck")) {   /* sa loopfill K N: loop K made of N
                                                 * events (made from K and N) over SA_LOOP; sa loopcheck K N: it is so */
            static uint8_t out[SA_LOOP_REPLY], q[5 + 8 * 100];
            uint32_t k = (uint32_t)atoi(b) % SA_LOOPS, n = (uint32_t)atoi(c), i, j, bad = 0, len = 2u * n + 10u;
            sa_lev_t e[100];
            if (!strcmp(a, "loopfill")) {
                uint8_t q0[9] = {2, (uint8_t)k, (uint8_t)len, (uint8_t)(len >> 8), (uint8_t)(len >> 16), 0, 120, 0, 0};
                sa_loop_cmd(q0, 9, out);
                bad |= out[2];
            }
            for (i = 0; i < n && !bad; i += j) {
                for (j = 0; j < 100u && i + j < n; j++) {
                    uint32_t x = i + j;
                    e[j].t = 2u * x;
                    e[j].type = (uint8_t)(x & 1u);
                    e[j].d1 = (uint8_t)((k * 7u + x) & 127u);
                    e[j].d2 = (uint8_t)((x * 13u) & 127u);
                    e[j].rsv = 0;
                }
                if (!strcmp(a, "loopfill")) {
                    q[0] = 3, q[1] = (uint8_t)k, q[2] = (uint8_t)i, q[3] = (uint8_t)(i >> 8), q[4] = (uint8_t)j;
                    memcpy(q + 5, e, 8u * j);
                    sa_loop_cmd(q, 5u + 8u * j, out);
                    bad |= out[2];
                } else if (sl.n[k] != n || memcmp(&sa_lpool[sl.at[k] + i], e, 8u * j)) {
                    bad = 9;
                }
            }
            if (!strcmp(a, "loopfill")) {
                uint8_t q1[2] = {4, (uint8_t)k};
                sa_loop_cmd(q1, 2, out);
                bad |= out[2];
            } else if (sl.len[k] != len) {
                bad = 8;
            }
            if (bad)
                printf("FAIL sa %s %u %u: %u (the loop: %u events, %u ms)\n", a, k, n, bad, sl.n[k], sl.len[k]),
                    sa_host_fails++;
            else
                printf("  ok sa %s %u: %u events\n", a, k, n);
        } else if (!strcmp(a, "cut")) {         /* sa cut N: the power gone at the data area's N-th flash operation
                                                 * from now (that one and every later one not done: a reboot next) */
            sf.cut = (uint32_t)atoi(b);
        } else if (!strcmp(a, "info")) {        /* sa info N [I NAME]: SA_INFO BANKS says 16 most, N kept, the I-th's
                                                 * name NAME */
            static uint8_t out[SA_INFO_REPLY];
            uint8_t q[1] = {0};
            uint32_t n = sa_info_cmd(q, 1, out, 0, sa_standalone()), want = (uint32_t)atoi(b), bad = 0;
            char nm[12] = {0};
            if (n != 6u + 19u * out[2] || out[1] != 16u || out[2] != want || out[5] != 16u)
                bad = 1;
            if (!bad && *c) {
                const char *w = hb_word(plat_host_line, 4);
                uint32_t i = (uint32_t)atoi(c), l = (uint32_t)strcspn(w, "\r\n");
                memcpy(nm, out + 6u + 19u * i + 9u, 10);
                if (i >= out[2] || l > 10u || memcmp(nm, w, l))
                    bad = 2;
            }
            if (bad)
                printf("FAIL sa info: %u bytes, max %u, %u kept (wanted %u), name \"%s\"\n", n, out[1], out[2], want, nm),
                    sa_host_fails++;
            else
                printf("  ok sa info: %u of %u banks, next to slot %u%s%s\n", out[2], out[1], out[4], *c ? ", " : "", nm);
        } else if (!strcmp(a, "target") || !strcmp(a, "delete")) {   /* sa target|delete SLOT [ST]: SA_INFO TARGET /
                                                 * DELETE over USB, its reply's status ST (0 if not given); DELETE's
                                                 * comes when written (a moment after) */
            static uint8_t out[8];
            uint8_t q[2] = {(uint8_t)(!strcmp(a, "target") ? 2 : 3), (uint8_t)atoi(b)};
            uint32_t n = sa_info_cmd(q, 2, out, 0, sa_standalone()), st = (uint32_t)atoi(c), a0 = ub.acks;
            if (!n) {
                run_ms(200);
                memcpy(out, ub.last_ack, 3);
                if (ub.acks == a0)
                    out[0] = 0xEE;
            }
            if (out[0] != q[0] || out[1] != q[1] || out[2] != st)
                printf("FAIL sa %s %u: reply %02X %u %u (%s), wanted status %u\n", a, q[1], out[0], out[1], out[2],
                       n ? "at once" : "later", st), sa_host_fails++;
            else
                printf("  ok sa %s %u: status %u\n", a, q[1], st);
        } else if (!strcmp(a, "ack")) {         /* sa ack OP SLOT ST: the last reply sent later (STORED, DELETE) */
            if (ub.last_ack[0] != (uint8_t)atoi(b) || ub.last_ack[1] != (uint8_t)atoi(c) || ub.last_ack[2] != (uint8_t)atoi(d))
                printf("FAIL sa ack: %u %u %u, wanted %s %s %s\n", ub.last_ack[0], ub.last_ack[1], ub.last_ack[2], b, c, d),
                    sa_host_fails++;
            else
                printf("  ok sa ack %s %s %s\n", b, c, d);
            memset(ub.last_ack, 0xEE, 3);
        } else if (!strcmp(a, "slots")) {       /* sa slots A,B,..: SA_INFO BANKS lists exactly these slots (- none) */
            static uint8_t out[SA_INFO_REPLY];
            uint8_t q[1] = {0};
            char got[64] = "", *w = got;
            uint32_t i;
            sa_info_cmd(q, 1, out, 0, sa_standalone());
            for (i = 0; i < out[2]; i++)
                w += sprintf(w, "%s%u", i ? "," : "", out[6u + 19u * i]);
            if (strcmp(got, *b == '-' ? "" : b))
                printf("FAIL sa slots: %s, wanted %s\n", got, b), sa_host_fails++;
            else
                printf("  ok sa slots %s\n", b);
        } else if (!strcmp(a, "bankname")) {    /* sa bankname SLOT NAME: SA_INFO NAME */
            static uint8_t out[8];
            uint8_t q[12] = {1, (uint8_t)atoi(b)};
            uint32_t l = (uint32_t)strlen(c) < 10u ? (uint32_t)strlen(c) : 10u;
            memcpy(q + 2, c, l);
            sa_info_cmd(q, 2u + l, out, 0, sa_standalone());
            if (out[2] != 0)
                printf("FAIL sa bankname: status %u\n", out[2]), sa_host_fails++;
            run_ms(100);
        } else if (!strcmp(a, "storecheck")) {   /* the store's records (src/rfm_store.c) and its window */
            static uint8_t ble[1536], back[1536];
            uint32_t i, w0 = store_writes, o0 = store_outside;
            int n;
            for (i = 0; i < sizeof ble; i++)
                ble[i] = (uint8_t)(i * 7u + 3u);
            if (plat_store_save(OBJ_BLE, ble, sizeof ble) != 0 || store_writes != w0 + 1u)
                printf("FAIL sa storecheck: Bluetooth's object not saved\n"), sa_host_fails++;
            n = plat_store_load(OBJ_BLE, back, sizeof back);
            if (n != (int)sizeof ble || memcmp(ble, back, sizeof ble))
                printf("FAIL sa storecheck: Bluetooth's object back %d\n", n), sa_host_fails++;
            if (plat_store_save(OBJ_BLE, ble, sizeof ble) != 0 || store_writes != w0 + 1u)
                printf("FAIL sa storecheck: the same object written again\n"), sa_host_fails++;
            if (plat_store_size(OBJ_BLE) != (int)sizeof ble || plat_store_head(OBJ_BLE, back, 4) != 4 || back[1] != ble[1])
                printf("FAIL sa storecheck: size / head\n"), sa_host_fails++;
            ble[100] ^= 0xFFu;
            if (plat_store_save(OBJ_BLE, ble, sizeof ble) != 0 || store_writes != w0 + 2u)
                printf("FAIL sa storecheck: a change not saved\n"), sa_host_fails++;
            if (plat_store_raw_save(OBJ_SA, ble, 16) != -8 || store_outside != o0 + 1u)   /* (no sectors of its own:
                                                                                        * refused, counted) */
                printf("FAIL sa storecheck: a save outside the window not refused\n"), sa_host_fails++;
            else
                printf("  ok sa storecheck\n");
        } else {
            printf("sa %s: no such check\n", a);
            exit(2);
        }
        return 1;
    }
    if (strcmp(cmd, "rf"))
        return 0;
    if (!strcmp(a, "usb")) {
        if ((!strcmp(b, "unplug") || !strcmp(b, "suspend")) && rp_usb_live())
            uhs.lost = 1;                           /* (felucca-bsp patched, 0008: a configured device's suspend) */
        if (!strcmp(b, "unplug"))
            hp_cfg = 0;
        else if (!strcmp(b, "plug"))
            hp_cfg = hp_live = 1;
        else if (!strcmp(b, "reset"))
            hp_resets++;
        else if (!strcmp(b, "suspend"))
            hp_live = 0;
        else if (!strcmp(b, "resume"))
            hp_live = 1;
        hb_run();
        return 1;
    }
#if FM1B_WIFI
    if (!strcmp(a, "net")) {                        /* rf net connect | close */
        rfn_test_connect(!strcmp(b, "connect"));
        hs_net_w = 0;
        hb_run();
        return 1;
    }
    if (!strcmp(a, "wifi")) {                       /* rf wifi set SSID PASS | get | saved | forget K */
        uint8_t m[3u + RFM_WIFI_SSID_MAX + RFM_WIFI_PASS_MAX];
        uint32_t n = 1, sl = (uint32_t)strlen(c), pl = !strcmp(d, "-") ? 0u : (uint32_t)strlen(d);
        m[0] = !strcmp(b, "set") ? RFM_WIFI_SET : !strcmp(b, "saved") ? RFM_WIFI_SAVED :
               !strcmp(b, "forget") ? RFM_WIFI_FORGET : !strcmp(b, "scan") ? RFM_WIFI_SCAN :
               !strcmp(b, "list") ? RFM_WIFI_LIST : RFM_WIFI_GET;
        if (m[0] == RFM_WIFI_SET && sl <= RFM_WIFI_SSID_MAX && pl <= RFM_WIFI_PASS_MAX) {
            m[1] = (uint8_t)sl;
            memcpy(m + 2, c, sl);
            m[2u + sl] = (uint8_t)pl;
            memcpy(m + 3u + sl, d, pl);
            n = 3u + sl + pl;
        } else if (m[0] == RFM_WIFI_SCAN && c[0]) { /* rf wifi scan [1]: 1 even while joining */
            m[1] = (uint8_t)atoi(c);
            n = 2;
        } else if (m[0] == RFM_WIFI_LIST) {         /* rf wifi list WHICH FIRST (0 the scan's, 1 the kept) */
            m[1] = (uint8_t)atoi(c);
            m[2] = (uint8_t)atoi(d);
            n = 3;
        } else if (m[0] == RFM_WIFI_FORGET) {
            m[1] = !strcmp(c, "all") ? 0xFFu : (uint8_t)atoi(c);
            n = 2;
        }
        hb_send((int)RF_T_SX, RFM_WIFI, m, n);
        hb_run();
        return 1;
    }
    if (!strcmp(a, "wfstore")) {                    /* rf wfstore: OBJ_WIFI kept compact, read back whole */
        static uint8_t w[588], r[588];
        int n;
        memset(w, 0, sizeof w);
        memcpy(w, "2FIW", 4);                       /* (device/wifi.c's magic, "WIF2" little endian) */
        memcpy(w + 4, "Home", 4);
        memcpy(w + 4 + 33, "pa55word", 8);
        memcpy(w + 4 + 97, "Cafe", 4);              /* (an open one) */
        hs_wfstore = plat_store_save(OBJ_WIFI, w, sizeof w) == 0 &&
                     (n = plat_store_load(OBJ_WIFI, r, sizeof r)) == (int)sizeof r && !memcmp(w, r, sizeof w) &&
                     plat_store_size(OBJ_WIFI) == 4 + 1 + 4 + 1 + 8 + 1 + 4 + 1 + 0;   /* (19 bytes, not 588) */
        return 1;
    }
    if (!strcmp(a, "serve")) {                      /* rf serve SECONDS [PORT [stdin]]: real time, real sockets */
        uint32_t ms = (uint32_t)atoi(b) * 1000u, k;
        const int ctl = !strcmp(d, "stdin");
        if (c[0])
            rfn_init(rf_net_rx, RF_NET_RX_N, rf_net_tx, RF_NET_TX_N, (uint16_t)atoi(c), RFM_NET_UDP_PORT);
        rfn_test_connect(0);
        hs_serving = 1;
        if (ctl)
            fcntl(0, F_SETFL, fcntl(0, F_GETFL, 0) | O_NONBLOCK);
        printf("rf serve: %u s, TCP 127.0.0.1:%s, UDP %u\n", ms / 1000u, c[0] ? c : "7740", RFM_NET_UDP_PORT);
        fflush(stdout);
        for (k = 0; k < ms; k++) {
            int i;
            if (!hs_stall)
                for (i = 0; i < 8 && rfn_poll() > 0; i++)
                    ;
            if (ctl && hs_serve_ctl())
                break;
            run_ms(1);
            usleep(1000);
        }
        hs_serving = 0;
        return 1;
    }
#endif
    if (!strcmp(a, "snap")) {
        memcpy(snap, ref, sizeof snap);
        return 1;
    }
    if (!strcmp(a, "ota")) {                         /* an update frame: F0 00 59 + its packed body + F7 */
        static const uint8_t F[] = {0xF0, 0x00, 0x59, 0x11, 0x00, 0x00, 0x00, 0x40, 0x7F, 0xF7};
        uint32_t i;
        for (i = 0; i < sizeof F; i++)
            hu_byte(F[i]);
        hb_run();
        return 1;
    }
    if (t < 0) {
        printf("rf %s: a transport (usb, bk, ble)\n", a);
        exit(2);
    }
    if (!strcmp(a, "send")) {
        static uint8_t m[RFM_SX_BODY_MAX];
        int n = hb_hex(hb_word(plat_host_line, 4), m, sizeof m);
        if (hb_send(t, (uint32_t)strtoul(c, 0, 16), m, (uint32_t)n) < 0)
            printf("rf send: did not fit\n");
    } else if (!strcmp(a, "hello")) {
        hb_send(t, RFM_HELLO, body, 0);
    } else if (!strcmp(a, "panelreq")) {
        hb_send(t, RFM_PANEL_REQ, body, 0);
    } else if (!strcmp(a, "session")) {
        uint32_t ka = d[0] ? (uint32_t)atoi(d) : 0u;
        body[0] = (uint8_t)atoi(c);
        body[1] = (uint8_t)ka;
        body[2] = (uint8_t)(ka >> 8);
        hb_send(t, RFM_SESSION, body, 3);
        if (body[0])
            memset(ref, 0, sizeof ref);              /* the host's model: all black */
    } else if (!strcmp(a, "led")) {
        static const char *const LV[5] = {"lit", "mid", "dim", "faint", "off"};
        const char *what = c, *lv = d;
        uint32_t k, col = 0, bit = 0, r, cc;
        int level = -1, id = -1;
        for (k = 0; k < 5u; k++)
            if (!strcmp(lv, LV[k]))
                level = (int)k;
        if (!strcmp(what, "green"))
            col = RF_GREEN_COL, bit = RF_GREEN_BIT;
        else
            id = what[0] == 'b' ? atoi(what + 1) : 14 + atoi(what);
        for (r = 1; id >= 0 && r < 5u; r++)
            for (cc = 0; cc < RFM_NCOL; cc++)
                if (RF_KEYMAP[r][cc] == id)
                    col = cc, bit = 1u << r;
        if (level < 0 || !bit) {
            printf("rf led %s %s: no such LED or level\n", what, lv);
            exit(2);
        }
        for (k = 0; k < 4u; k++)
            hl[k][col] &= (uint8_t)~bit;
        if (col == RF_GREEN_COL && bit == RF_GREEN_BIT) {
            hl_green = level == 0;
        } else if (level < 4) {
            hl[level][col] |= (uint8_t)bit;
        }
        {
            uint8_t L[RFM_LEDS_LEN];
            for (k = 0; k < 4u; k++)
                memcpy(L + 11u * k, hl[k], RFM_NCOL);
            L[RFM_LEDS_FLAGS] = hl_green ? RFM_LEDS_F_PLAY_GREEN : 0u;
            hb_send(t, RFM_LEDS, L, RFM_LEDS_LEN);
        }
    } else if (!strcmp(a, "tiles")) {
        uint32_t frame = (uint32_t)atoi(c), k;
        hb_len = 0;
        hb_put(frame & 0xFFu);
        hb_put(frame >> 8);
        hb_put(!strcmp(d, "end") ? RFM_TILES_F_END : !strcmp(d, "hold") ? RFM_TILES_F_END | RFM_TILES_F_HOLD : 0u);
        hb_put(0);
        for (k = 0;; k++) {
            const char *w = hb_word(plat_host_line, 5 + (int)k);
            char tok[64] = {0};
            sscanf(w, "%63s", tok);
            if (!tok[0])
                break;
            if (hb_rect(tok) < 0) {
                printf("rf tiles: bad rectangle %s\n", tok);
                exit(2);
            }
        }
        if (hb_len == sizeof hb_body) {
            printf("rf tiles: more than a bulk body (%u bytes)\n", RFM_BK_BODY_MAX);
            exit(2);
        }
        hb_body[3] = (uint8_t)k;
        if (hb_send(t, RFM_TILES, hb_body, hb_len) < 0)
            printf("rf tiles: %u bytes do not fit a message\n", hb_len);
    } else if (!strcmp(a, "raw")) {
        static uint8_t m[4096];
        int n = hb_hex(hb_word(plat_host_line, 3), m, sizeof m), i;
        if (t == (int)RF_T_BK)
            for (i = 0; i < n; i++)
                hb_in[hb_w++ % HB_N] = m[i];
        else if (t == (int)RF_T_BLE)
            hb_ble_in(m, (uint32_t)n);
        else
            for (i = 0; i < n; i++)
                hu_byte(m[i]);
    } else {
        printf("rf %s: no such command\n", a);
        exit(2);
    }
    hb_run();
    return 1;
}

static int hb_screen_eq(const uint16_t *s, const uint16_t *r)   /* a screen (byte-swapped, as the panel takes it)
                                                                 * is r */
{
    uint32_t i;
    for (i = 0; i < RFM_W * RFM_H; i++)
        if (s[i] != swap16(r[i]))
            return 0;
    return 1;
}
static int hb_screen_is(const uint16_t *s) { return hb_screen_eq(s, ref); }

int app_expect(const char *what, int *got)
{
    int t;
    if (!strncmp(what, "rf_n_", 5)) {                /* rf_n_T_CC */
        char tn[4] = {0};
        unsigned cc = 0;
        if (sscanf(what + 5, "%3[a-z]_%x", tn, &cc) != 2 || (t = hb_t(tn)) < 0)
            return 0;
        *got = (int)hs_n[t][cc & 127u];
        return 1;
    }
    if (!strncmp(what, "rf_bad_", 7) && (t = hb_t(what + 7)) >= 0) {
        *got = (int)rf_st[t].bad;
        return 1;
    }
    if (!strncmp(what, "rf_drop_", 8) && (t = hb_t(what + 8)) >= 0) {
        *got = (int)rf_tx_drop[t];
        return 1;
    }
    if (!strncmp(what, "rf_panel_enc", 12)) {
        *got = (int16_t)rf_rd16(hs_panel + RFM_PANEL_ENC + 2u * ((uint32_t)atoi(what + 12) % RFM_NENC));
        return 1;
    }
    if (!strncmp(what, "rf_mi_b", 7) && what[7] >= '0' && what[7] <= '9') {
        *got = hs_mi[(uint32_t)atoi(what + 7) % sizeof hs_mi];
        return 1;
    }
    if (!strcmp(what, "rf_mi_n"))
        *got = (int)hs_mi_n;
    else if (!strcmp(what, "rf_mi_msgs"))
        *got = (int)hs_mi_msgs;
    else if (!strcmp(what, "rf_mi_bad"))
        *got = (int)hs_mi_bad;
    else if (!strcmp(what, "rf_midi_drop"))
        *got = (int)rf_midi_drop;
    else if (!strcmp(what, "rf_key_vel"))          /* TOUCH: the last panel key's Note On velocity */
        *got = (int)rf_ev_on_vel;
    else if (!strcmp(what, "rf_at_n"))             /* TOUCH: poly aftertouch events sent, the last one's value */
        *got = (int)rf_ev_at_n;
    else if (!strcmp(what, "rf_at_last"))
        *got = (int)rf_ev_at_last;
    else if (!strcmp(what, "rf_touch"))           /* TOUCH's flags in this session */
        *got = rfa.touch;
    else if (!strcmp(what, "rf_session"))
        *got = rfa.session;
    else if (!strcmp(what, "rf_session_t"))
        *got = rfa.st;
    else if (!strcmp(what, "rf_ack_frame"))
        *got = (int)hs_ack.frame;
    else if (!strcmp(what, "rf_ack_status"))
        *got = (int)hs_ack.status;
    else if (!strcmp(what, "rf_ack_pending"))
        *got = (int)hs_ack.pending;
    else if (!strcmp(what, "rf_ack_t"))
        *got = (int)hs_ack.t;
    else if (!strcmp(what, "rf_hello_caps"))
        *got = (int)rf_rd16(hs_hello + RFM_HELLO_CAPS);
    else if (!strcmp(what, "rf_hello_session"))
        *got = hs_hello[RFM_HELLO_SESSION];
    else if (!strcmp(what, "rf_hello_transports"))
        *got = hs_hello[25];
    else if (!strcmp(what, "rf_hello_sxq"))
        *got = (int)rf_rd16(hs_hello + 29);
    else if (!strcmp(what, "rf_hello_ident"))
        *got = !memcmp(hs_hello + 43, FELUCCA_ID, 8) && !memcmp(hs_hello, RFM_NAME, sizeof RFM_NAME - 1u) &&
               hs_hello[16] == RFM_PROTO;
    else if (!strcmp(what, "rf_panel_flags"))
        *got = hs_panel[RFM_PANEL_FLAGS];
    else if (!strcmp(what, "rf_panel_keys"))
        *got = (int)rf_rd32(hs_panel + RFM_PANEL_KEYS);
    else if (!strcmp(what, "rf_panel_buttons"))
        *got = (int)rf_rd16(hs_panel + RFM_PANEL_BUTTONS);
    else if (!strcmp(what, "rf_panel_master"))
        *got = (int)rf_rd16(hs_panel + RFM_PANEL_MASTER);
#if RFM_SHADOW
    else if (!strcmp(what, "rf_shadow_ok"))
        *got = hb_screen_is(rf_shadow);
#endif
    else if (!strcmp(what, "rf_screen_ok"))
        *got = hb_screen_is(fb);
    else if (!strcmp(what, "rf_screen_snap"))
        *got = hb_screen_eq(fb, snap);
    else if (!strcmp(what, "rf_held"))
        *got = rfa.held;
    else if (!strcmp(what, "rf_held_frames"))
        *got = (int)rfa.held_frames;
    else if (!strcmp(what, "rf_hold_timeouts"))
        *got = (int)rfa.hold_timeouts;
    else if (!strcmp(what, "rf_screen_diff")) {     /* the first pixel that differs, -1 none (debugging) */
        uint32_t i;
        *got = -1;
        for (i = 0; i < RFM_W * RFM_H && *got < 0; i++)
            if (fb[i] != swap16(ref[i]))
                *got = (int)i;
    }
    else if (!strcmp(what, "rf_screen_black")) {
        uint32_t i;
        *got = 1;
        for (i = 0; i < RFM_W * RFM_H; i++)
            if (fb[i])
                *got = 0;
    } else if (!strcmp(what, "rf_frames"))
        *got = (int)rfa.frames;
    else if (!strcmp(what, "rf_audio"))             /* Bluetooth audio (rfm_app.c): the mode on; blocks, lost */
        *got = rfa.audio;
    else if (!strcmp(what, "rf_audio_blocks"))
        *got = rfa.au ? (int)rfa.au->blocks : 0;
    else if (!strcmp(what, "rf_audio_lost"))
        *got = rfa.au ? (int)rfa.au->lost : 0;
    else if (!strcmp(what, "rf_audio_peak"))        /* the render's output reached the screen's bars (Q15) */
        *got = (int)rf_au_peak_seen;
    else if (!strcmp(what, "rf_decode_errs"))
        *got = (int)rfa.decode_errs;
    else if (!strcmp(what, "rf_ota_frames"))
        *got = (int)hu_ota_frames;
    else if (!strcmp(what, "rf_lit_keys"))
        *got = (int)rf_led_lit_k;
    else if (!strcmp(what, "rf_lit_btns"))
        *got = (int)rf_led_lit_b;
    else if (!strcmp(what, "rf_mid_keys"))
        *got = (int)rf_led_mid_k;
    else if (!strcmp(what, "rf_root_keys"))       /* the standalone's keys at the scale's root level (75 %) */
        *got = (int)rf_led_root_k;
    else if (!strcmp(what, "rf_glow_keys"))
        *got = (int)rf_led_glow_k;
    else if (!strcmp(what, "sa_bench_state"))      /* the standalone DX7's bench (sa/sa_bench.c) */
        *got = sab.state;
    else if (!strcmp(what, "sa_bench_n"))
        *got = sab.n;
    else if (!strncmp(what, "sa_bench_sounding", 17))
        *got = sab.r[(uint32_t)atoi(what + 17) % SA_BENCH_ROWS].sounding;
    else if (!strncmp(what, "sa_bench_blocks", 15))
        *got = (int)sab.r[(uint32_t)atoi(what + 15) % SA_BENCH_ROWS].blocks;
    else if (!strncmp(what, "sa_bench_cores", 14))
        *got = sab.r[(uint32_t)atoi(what + 14) % SA_BENCH_ROWS].cores;
    else if (!strcmp(what, "sa_hash_state"))
        *got = sab.hstate;
    else if (!strcmp(what, "sa_hash_one"))         /* (as a signed int: the script's expect) */
        *got = (int)sab.hash[0];
    else if (!strcmp(what, "sa_hash_two"))
        *got = (int)sab.hash[1];
    else if (!strcmp(what, "sa_panel"))            /* the standalone instrument (sa/sa_main.c): panel mode */
        *got = sa.panel;
    else if (!strcmp(what, "sa_ch"))
        *got = sa.ch;
    else if (!strcmp(what, "sa_oct"))
        *got = sa.oct;
    else if (!strcmp(what, "sa_bank"))
        *got = sa.bank;
    else if (!strcmp(what, "sa_voice"))            /* (0..31: the screen's 1..32) */
        *got = sa.voice;
    else if (!strcmp(what, "sa_screen"))           /* sa_main.c SA_SCR_*: 0 HOME, 1 preset, 2 channel, 3 octave, 4 the
                                                    * hand-over, 5 CC bank, 6 CC turn, 7 CC assign, 8 saved, 9 rec,
                                                    * 10 loop, 11 loops, 12 rec options, 13 arp, 14 arp settings,
                                                    * 15 tempo, 16 theme, 17 MIDI REMOTE, 18 latch,
                                                    * 19 settings, 20 scale, 21 USB HOST's news */
        *got = sa.panel ? SA_SCR_HOST : rm.on ? SA_SCR_REMOTE : sa.ov;
    else if (!strcmp(what, "sa_sounding"))         /* FM6's voices sounding */
        *got = (int)sa_synth_voices();
    else if (!strcmp(what, "sa_held")) {           /* notes held (keys and MIDI in) */
        uint32_t i;
        *got = 0;
        for (i = 0; i < 128u; i++)
            *got += sa.held[i] != 0;
    } else if (!strcmp(what, "sa_notes_out"))
        *got = (int)sa.notes_out;
    else if (!strcmp(what, "sa_notes_in"))
        *got = (int)sa.notes_in;
    else if (!strcmp(what, "sa_panics"))
        *got = (int)sa.panics;
    else if (!strcmp(what, "sa_saves"))
        *got = (int)sa.saves;
    else if (!strcmp(what, "sa_loads"))
        *got = (int)sa.loads;
    else if (!strcmp(what, "sa_clips"))            /* samples the limiter's soft knee bent */
        *got = (int)sa_clips;
    else if (!strcmp(what, "sa_ev_drop"))
        *got = (int)sa.ev_drop;
    else if (!strcmp(what, "sa_frames"))
        *got = (int)sg.frames;
    else if (!strcmp(what, "sa_bands"))            /* bands sent to the panel */
        *got = (int)sg.bands_sent;
    else if (!strcmp(what, "sa_lit_keys"))
        *got = (int)sa.led_k;
    else if (!strcmp(what, "sa_lit_btns"))
        *got = (int)sa.led_b;
    else if (!strcmp(what, "sa_touch"))            /* the keys' velocity sensing on */
        *got = touch_is_on();
    else if (!strcmp(what, "sa_ccbank"))           /* S2: the CC bank (0..4: A..E), the CCs sent, a knob's CC / value */
        *got = sa.ccbank;
    else if (!strcmp(what, "sa_cc_out"))
        *got = (int)sa.cc_out;
    else if (!strncmp(what, "sa_cc_k", 7))         /* sa_cc_kN: knob N's CC in the bank shown */
        *got = sa.cc[sa.ccbank][(uint32_t)atoi(what + 7) & 3u];
    else if (!strncmp(what, "sa_ccv_k", 8))
        *got = sa.ccv[sa.ccbank][(uint32_t)atoi(what + 8) & 3u];
    else if (!strcmp(what, "sa_save_holds"))
        *got = (int)sa.save_holds;
    else if (!strcmp(what, "sa_theme"))
        *got = sa.theme;
    else if (!strcmp(what, "sa_remote"))           /* MIDI REMOTE (sa/sa_remote.c): on; messages sent; the last
                                                    * (status << 16 | data 1 << 8 | data 2) */
        *got = rm.on;
    else if (!strcmp(what, "sa_rm_n"))
        *got = (int)rm.n;
    else if (!strcmp(what, "sa_rm_last"))
        *got = rm.last[0] << 16 | rm.last[1] << 8 | rm.last[2];
    else if (!strcmp(what, "sa_bg"))               /* the theme's background (sa_theme.h SA_BGS, 6 CLASSIC) */
        *got = sa.bg;
    else if (!strcmp(what, "sa_nset"))             /* the settings' rows (USB HOST's: fm1.toml usb_host) */
        *got = (int)SA_NSET;
    else if (!strcmp(what, "sa_mfocus"))
        *got = sa.mfocus;
#if FM1B_BLE
    else if (!strcmp(what, "sa_bt_st"))            /* the BLUETOOTH row as drawn: its state (SBT_V_*), its second
                                                    * line (SBT_L_*), RECALIBRATE armed; its row */
        *got = ui.bt_st;
    else if (!strcmp(what, "sa_bt_line"))
        *got = ui.bt_line;
    else if (!strcmp(what, "sa_bt_armed"))
        *got = sbt.armed;
    else if (!strcmp(what, "sa_store_dirty"))      /* settings changed, not saved yet */
        *got = sa.store_dirty;
    else if (!strcmp(what, "sa_bt_row"))
        *got = (int)SA_SET_BT;
#endif
    else if (!strcmp(what, "sa_usb_lost"))         /* plat_usb_lost taken: USB's notes let go (sa_usb_lost) */
        *got = (int)sa.usb_lost;
    else if (!strcmp(what, "sa_usbh_said"))        /* USB HOST's row: NOT MIDI (4), LOW-SPEED (5), else 0 */
        *got = sa.usbh_said;
    else if (!strcmp(what, "sa_usbh_msg"))         /* its passing screen's: USBH_MSG_* */
        *got = sa.usbh_msg;
    else if (!strcmp(what, "sa_usbh_line")) {      /* the hand-over screen's USB line (rf_lines): 1 HOST + the
                                                    * device's name, 2 HOST LOOKING, 0 a computer's */
        char n[32];
        rf_lines();
        sa_usbh_name(n, 21);
        *got = !strncmp(rf_want[3], "USB HOST LOOKING", 16) ? 2 :
               (!strncmp(rf_want[3], "USB HOST ", 9) && n[0] && !strcmp(rf_want[3] + 9, n)) ? 1 : 0;
    } else if (!strcmp(what, "sa_clk_out"))          /* clock out (sa_arp.c): F8s, FA / FCs queued */
        *got = (int)sar.clk_out;
    else if (!strcmp(what, "sa_clk_since"))        /* ... since "sa clkmark" */
        *got = (int)(sar.clk_out - sa_clk_mark);
    else if (!strcmp(what, "sa_rt_out"))
        *got = (int)sar.rt_out;
    else if (!strcmp(what, "sa_latch"))            /* LATCH (LFO held); the notes it holds */
        *got = sa.latch;
    else if (!strcmp(what, "sa_lat_n"))
        *got = sa.lat_n;
    else if (!strncmp(what, "sa_set", 6) && what[6] >= '0' && what[6] <= '9') {   /* the settings' rows: screen,
                    * knobs, CC channel, key channel, keys, OCT keys, scale shortcuts, knob LEDs, velocity, USB host */
        const uint8_t v[10] = {sa.rm_disp, sa.rm_rel, sa.rm_cc_ch, sa.rm_key_ch, sa.rm_keys, sa.rm_octk, sa.rm_scl,
                               sa.rm_kled, sa.vel_on, sa.usbh};
        *got = v[what[6] - '0'];
    }
#if FM1B_WIFI
    else if (!strcmp(what, "sa_wifi_off"))       /* the settings' WI-FI row: off (kept) */
        *got = sa.wifi_off;
    else if (!strncmp(what, "sa_wp_", 6)) {      /* the Wi-Fi page (sa_wifi.c): open, page (WP_*), tab, pick, tile,
                                                  * armed, layer, shown, len, cur, why, count, scans (asked), joins,
                                                  * forgets, pwzero (its password and WIFI SET's copy all zeros) */
        const char *f = what + 6;
        uint32_t i, z = 1;
        for (i = 0; i < sizeof wp_pw; i++)
            z &= wp_pw[i] == 0;
        for (i = 0; i < sizeof rf_wf.pass; i++)
            z &= rf_wf.pass[i] == 0;
        *got = !strcmp(f, "open") ? wp.open : !strcmp(f, "page") ? wp.page : !strcmp(f, "tab") ? wp.tab
             : !strcmp(f, "pick") ? wp.pick : !strcmp(f, "tile") ? wp.tile : !strcmp(f, "armed") ? wp.armed
             : !strcmp(f, "layer") ? wp.layer : !strcmp(f, "shown") ? wp.shown : !strcmp(f, "len") ? wp.len
             : !strcmp(f, "cur") ? wp.cur : !strcmp(f, "why") ? wp.why : !strcmp(f, "count") ? (int)wp_count()
             : !strcmp(f, "scans") ? (int)wp_scans_asked : !strcmp(f, "joins") ? (int)wp_joins
             : !strcmp(f, "forgets") ? (int)wp_forgets : !strcmp(f, "pwzero") ? (int)z : -1;
    }
#endif
    else if (!strcmp(what, "sa_scale"))          /* the scale: root * 100 + scale */
        *got = sa.scale_root * 100 + sa.scale;
    else if (!strcmp(what, "sa_rm_oct"))         /* MIDI REMOTE's keys' octave; its screen blank */
        *got = rm.oct;
    else if (!strcmp(what, "sa_blank"))
        *got = ui.blank;
    else if (!strcmp(what, "sa_menu"))
        *got = sa.menu;
    else if (!strcmp(what, "sa_lstate"))           /* S3: the looper (sa/sa_loop.c SL_*: 0 stop, 1 play, 2 count, 3 rec,
                                                    * 4 overdub); the current loop, the one queued (-1 none) */
        *got = sl.state;
    else if (!strcmp(what, "sa_lcur"))
        *got = sl.cur;
    else if (!strcmp(what, "sa_lnext"))
        *got = sl.next == 0xFFu ? -1 : sl.next;
    else if (!strcmp(what, "sa_llen"))             /* the current loop's length (ms), events, the pool's events */
        *got = (int)sl.len[sl.cur];
    else if (!strcmp(what, "sa_ln"))
        *got = sl.n[sl.cur];
    else if (!strcmp(what, "sa_lused"))
        *got = (int)sl.used;
    else if (!strcmp(what, "sa_lpos"))
        *got = (int)sl_pos();
    else if (!strcmp(what, "sa_lwraps"))
        *got = (int)sl.wraps;
    else if (!strcmp(what, "sa_ldrops"))
        *got = (int)sl.drops;
    else if (!strcmp(what, "sa_ltake"))
        *got = (int)sl.take_n;
    else if (!strncmp(what, "sa_llen_", 8))        /* sa_llen_K: loop K's length */
        *got = (int)sl.len[(uint32_t)atoi(what + 8) % SA_LOOPS];
    else if (!strncmp(what, "sa_lev_ty", 9))   /* sa_lev_tyN, sa_lev_tN: the current loop's event N: type, time */
        *got = sa_lpool[sl.at[sl.cur] + (uint32_t)atoi(what + 9) % SA_LPOOL].type;
    else if (!strncmp(what, "sa_lev_t", 8))
        *got = (int)sa_lpool[sl.at[sl.cur] + (uint32_t)atoi(what + 8) % SA_LPOOL].t;
    else if (!strcmp(what, "sa_larp")) {           /* the loop's notes the arp has (sa_loop.c sl_note) */
        uint32_t i;
        *got = 0;
        for (i = 0; i < 128u; i++)
            *got += (int)(sl.larp[i >> 5] >> (i & 31u) & 1u);
    } else if (!strcmp(what, "sa_clicks"))         /* the metronome's clicks; the recording options' second page */
        *got = (int)sl.clicks;
    else if (!strcmp(what, "sa_rec_opts2"))        /* count-in metronome click, a digit each (click 10: 0) */
        *got = sa.rec_count * 100 + sa.rec_metro * 10 + sa.rec_click % 10;
    else if (!strcmp(what, "sa_launch"))           /* the 16 loops' LAUNCH: 0 at once, 1 at the bar, 2 at the end */
        *got = sa.loop_launch;
    else if (!strcmp(what, "sa_rpage"))
        *got = sa.rpage;
    else if (!strcmp(what, "sa_rec_opts"))         /* len quant count layer, a decimal digit each */
        *got = sa.rec_len * 1000 + sa.rec_quant * 100 + sa.rec_count * 10 + sa.rec_layer;
    else if (!strcmp(what, "sa_arp"))              /* S4: the arp on, its notes, the tempo (a clock's if one runs) */
        *got = sar.on;
    else if (!strcmp(what, "sa_arp_notes"))
        *got = (int)sar.notes;
    else if (!strcmp(what, "sa_arp_opts"))         /* mode rate oct gate, a digit each (gate 10: 0) */
        *got = sa.arp_mode * 1000 + sa.arp_rate * 100 + sa.arp_oct * 10 + sa.arp_gate % 10;
    else if (!strcmp(what, "sa_bpm"))
        *got = (int)sl_bpm_now();
    else if (!strcmp(what, "sa_clock"))
        *got = sl_clock_on();
    else if (!strcmp(what, "sa_view"))             /* S5: HOME's view; the user banks there, arrived, refused, bad */
        *got = sa.view;
    else if (!strcmp(what, "sa_scope_amp")) {      /* the Scope's tallest point (pixels from the zero line), 0 flat */
        uint32_t i;
        *got = 0;
        for (i = 0; ui.wave_on && i < SA_WAVE_N; i++)
            *got = ui.wave[i] > *got ? ui.wave[i] : -ui.wave[i] > *got ? -ui.wave[i] : *got;
    } else if (!strcmp(what, "sa_ubanks"))
        *got = (int)sa_ub_count();
    else if (!strcmp(what, "sa_ub_got"))
        *got = (int)ub.got;
    else if (!strcmp(what, "sa_ub_bad"))
        *got = (int)ub.bad;
    else if (!strcmp(what, "sa_ub_refused"))       /* the data area's writes refused outside APP_STORE_OK */
        *got = (int)sf.refused;
    else if (!strcmp(what, "sa_ub_migrated"))      /* 0.3.0's banks taken over */
        *got = (int)ub.migrated;
    else if (!strcmp(what, "sa_ub_writes"))
        *got = (int)ub.writes;
    else if (!strcmp(what, "sa_sf_commits"))       /* the data area (sa/sa_store.c): directories written */
        *got = (int)sf.commits;
    else if (!strcmp(what, "sa_sf_erases"))
        *got = (int)sf.erases;
    else if (!strcmp(what, "sa_sf_progs"))
        *got = (int)sf.progs;
    else if (!strcmp(what, "sa_sf_same"))          /* saves with nothing changed: nothing written */
        *got = (int)sf.same;
    else if (!strcmp(what, "sa_sf_busy"))
        *got = (int)(sf_busy() || sf.loops_req || ub.ready);
    else if (!strcmp(what, "sa_sf_loads"))         /* loops read back at boot; ones whose CRC failed */
        *got = (int)sf.loads;
    else if (!strcmp(what, "sa_sf_lbad"))
        *got = (int)sf.lbad;
    else if (!strcmp(what, "sa_sf_aborted"))
        *got = (int)sf.aborted;
    else if (!strcmp(what, "sa_sf_full"))
        *got = (int)sf.full;
    else if (!strcmp(what, "sa_sf_pass_max")) {    /* the most flash operations in one main-loop pass */
        *got = (int)sf.pass_max;
        printf("  (the data area: at most %u flash operation(s) and %u bytes written a pass; the longest pass %u us on "
               "this host; %u erases, %u writes)\n", sf.pass_max, sf.pass_bytes_max, sf.pass_us_max, sf.erases,
               sf.progs);
    } else if (!strcmp(what, "sa_sf_pass_bytes"))
        *got = (int)sf.pass_bytes_max;
    else if (!strcmp(what, "sa_ub_slot"))          /* the user slot of the bank shown, -1 a ROM one */
        *got = sa.bank >= SA_NBANKS ? sa_ub_slot(sa.bank - SA_NBANKS) : -1;
    else if (!strcmp(what, "sa_nbanks"))
        *got = (int)sa_nbanks();
    else if (!strcmp(what, "sa_rom_banks"))
        *got = (int)SA_NBANKS;
    else if (!strcmp(what, "rf_store_saves"))      /* records saved into OBJ_RF (src/rfm_store.c); unchanged ones */
        *got = (int)rs_saves;
    else if (!strcmp(what, "rf_store_same"))
        *got = (int)rs_same;
#if FM1B_WIFI
    else if (!strcmp(what, "rf_wfstore"))
        *got = hs_wfstore;
    else if (!strcmp(what, "rf_net_up"))
        *got = rfn_up();
    else if (!strcmp(what, "rf_wifi_op"))
        *got = hs_wifi_n ? hs_wifi[0] : -1;
    else if (!strcmp(what, "rf_wifi_status"))
        *got = hs_wifi_n ? hs_wifi[1] : -1;
    else if (!strcmp(what, "rf_wifi_state"))
        *got = hs_wifi_n ? hs_wifi[2] : -1;
    else if (!strcmp(what, "rf_wifi_host"))
        *got = hs_wifi_n ? hs_wifi[12] : -1;
    else if (!strcmp(what, "rf_wifi_saved"))
        *got = hs_wifi_n ? hs_wifi[13] : -1;
    else if (!strcmp(what, "rf_wifi_heap"))
        *got = hs_wifi_n ? (int)rf_rd16(hs_wifi + 26) * 16 : -1;
    else if (!strcmp(what, "rf_wifi_ip_last"))
        *got = hs_wifi_n ? hs_wifi[7] : -1;
    else if (!strcmp(what, "rf_wifi_ssid_len"))
        *got = hs_wifi_n ? hs_wifi[RFM_WIFI_R_SSID] : -1;
    else if (!strcmp(what, "rf_wifi_len"))          /* WIFI_R's whole body */
        *got = (int)hs_wifi_n;
    else if (!strcmp(what, "rf_wifi_scanning"))     /* SCAN / LIST's page: scanning, total, first, count */
        *got = hs_wifi_n >= RFM_WIFI_LIST_HDR ? hs_wifi[4] : -1;
    else if (!strcmp(what, "rf_wifi_scans"))
        *got = hs_wifi_n >= RFM_WIFI_LIST_HDR ? hs_wifi[5] : -1;
    else if (!strcmp(what, "rf_wifi_total"))
        *got = hs_wifi_n >= RFM_WIFI_LIST_HDR ? hs_wifi[6] : -1;
    else if (!strcmp(what, "rf_wifi_first"))
        *got = hs_wifi_n >= RFM_WIFI_LIST_HDR ? hs_wifi[7] : -1;
    else if (!strcmp(what, "rf_wifi_count"))
        *got = hs_wifi_n >= RFM_WIFI_LIST_HDR ? hs_wifi[8] : -1;
    else if (!strncmp(what, "rf_wifi_e", 9) && hs_wifi_n >= RFM_WIFI_LIST_HDR) {
        /* rf_wifi_eK_rssi | _flags | _ch | _len: entry K of the page */
        uint32_t k = (uint32_t)atoi(what + 9), i = 0, o = RFM_WIFI_LIST_HDR;
        const char *f = strchr(what + 9, '_');
        while (i < k && i < hs_wifi[8] && o + 4u <= hs_wifi_n)
            o += 4u + hs_wifi[o + 3u], i++;
        if (!f || i != k || k >= hs_wifi[8] || o + 4u > hs_wifi_n)
            *got = -1;
        else
            *got = !strcmp(f, "_rssi") ? (int)(int8_t)hs_wifi[o] : !strcmp(f, "_flags") ? hs_wifi[o + 1u]
                 : !strcmp(f, "_ch") ? hs_wifi[o + 2u] : hs_wifi[o + 3u];
    }
    else if (!strcmp(what, "rf_ev_net_n"))
        *got = (int)hs_ev_n;
    else if (!strcmp(what, "rf_ev_net_bad"))
        *got = (int)hs_ev_bad;
    else if (!strncmp(what, "rf_ev_net_b", 11))
        *got = (uint32_t)atoi(what + 11) < hs_ev_len ? hs_ev[atoi(what + 11)] : -1;
    else if (!strcmp(what, "rf_wifi_tail"))
        *got = hs_wifi_n ? (int)(hs_wifi_n - RFM_WIFI_R_SSID - 1u - hs_wifi[RFM_WIFI_R_SSID] - 1u -
                                 hs_wifi[RFM_WIFI_R_SSID + 1u + hs_wifi[RFM_WIFI_R_SSID]]) : -1;
#endif
    else
        return 0;
    return 1;
}

/* the host's parsers (from app_init) */
static void hs_init(void)
{
    rf_body_init(&hs_sx[0].b, &hs_st[RF_T_SX], hs_buf[RF_T_SX], RFM_BK_BODY_MAX, hs_msg, (void *)(uintptr_t)RF_T_SX);
    rf_body_init(&hs_bk.b, &hs_st[RF_T_BK], hs_buf[RF_T_BK], RFM_BK_BODY_MAX, hs_msg, (void *)(uintptr_t)RF_T_BK);
    rf_body_init(&hs_sx[1].b, &hs_st[RF_T_BLE], hs_buf[RF_T_BLE], RFM_BK_BODY_MAX, hs_msg, (void *)(uintptr_t)RF_T_BLE);
#if FM1B_WIFI
    rf_body_init(&hs_bk_net.b, &hs_st[RF_T_NET], hs_buf[RF_T_NET], RFM_BK_BODY_MAX, hs_msg, (void *)(uintptr_t)RF_T_NET);
#endif
}
