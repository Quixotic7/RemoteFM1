// SPDX-License-Identifier: GPL-3.0-only
// A tiny cart with wide screens ("fb1", remotefm1format docs/CAPABILITIES.md "Wide screens") for engines/rfm1/fb-test.mjs
// and web/site/tools/fb-e2e.mjs: the .rfm1 exports (no flash, no sound) plus rfm1_fb / rfm1_fb_resize. At 240 x 240 it
// draws into the panel's lcd (flag clear), at any other size into its own buffer (flag set). The picture: a white
// frame one pixel in from the edge, a red, green, blue and yellow 16 x 16 square in the corners (top left, top right,
// bottom left, bottom right), the width in bars along the middle (one 8-pixel bar per 40 pixels) on dark blue, so a
// screenshot shows the whole picture and its size. t_* exports for the tests. The tests add the manifest.
// Rebuild: web/engines/rfm1/fixtures/build_fb.sh (emsdk)
#include <stdint.h>
#define EXPORT(n) __attribute__((export_name(n)))

static uint8_t panel[115384] __attribute__((aligned(8)));
static uint32_t desc[48];
static uint8_t arena[1 << 16] __attribute__((aligned(16)));
static uint32_t arena_at;
static const int32_t LAYOUT[] = { 115384, 0, 4, 8, 12, 16, 44, 48, 75, 102, 146, 148, 115348, 115352, 115366, 115373, 115380,
    192, 0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 92, 96, 100, 104, 108, 188 };

#define MAX_W 480
#define MAX_H 320
static uint16_t wide[MAX_W * MAX_H];
typedef struct { uint32_t magic, version, max_w, max_h, width, height, stride, px_addr, writes, flags; } rfb1_t;
// the cart's own state (live) is copied into the record only when rfm1_fb() is called, as Felucca Unleashed 0.39
// does: the host has to call rfm1_fb() again to see a size change or new writes
static rfb1_t live = { 0x31424652u, 1, MAX_W, MAX_H, 240, 240, 240, 0, 0, 0 }, fb;
static int32_t resizes, refused, dirty = 1;

EXPORT("rfm1_version") int32_t rfm1_version(void) { return 1; }
EXPORT("rfm1_get") int32_t rfm1_get(int32_t abi) {
    if (abi != 6) return 0;
    desc[0] = 6; desc[1] = (uint32_t)"fbtest"; desc[2] = (uint32_t)"Wide Screen Test"; desc[3] = (uint32_t)"1.0";
    desc[5] = (uint32_t)"Other"; desc[6] = (uint32_t)"GPL-3.0-only";
    for (int i = 0; i < 14; i++) desc[9 + i] = (uint32_t)"";
    desc[25] = (uint32_t)panel;
    return (int32_t)desc;
}
EXPORT("rfm1_layout") int32_t rfm1_layout(int32_t i) { return i >= 0 && i < (int32_t)(sizeof LAYOUT / 4) ? LAYOUT[i] : -1; }
EXPORT("rfm1_alloc") int32_t rfm1_alloc(int32_t n) { uint32_t p = (arena_at + 15) & ~15u; if (p + n > sizeof arena) return 0; arena_at = p + n; return (int32_t)(arena + p); }
EXPORT("rfm1_free") void rfm1_free(int32_t p) { (void)p; }
EXPORT("rfm1_options") void rfm1_options(int32_t a, int32_t b, int32_t c, int32_t d) { (void)a; (void)b; (void)c; (void)d; }
EXPORT("rfm1_boot_options") int32_t rfm1_boot_options(int32_t a, int32_t b, int32_t c) { (void)a; (void)b; (void)c; return 1; }
EXPORT("rfm1_init") void rfm1_init(int32_t demo) { (void)demo; live.px_addr = (uint32_t)wide; }
EXPORT("rfm1_tick") void rfm1_tick(int32_t ms) { (void)ms; }
EXPORT("rfm1_idle") void rfm1_idle(void) {}

EXPORT("rfm1_fb") int32_t rfm1_fb(void) { fb = live; return (int32_t)&fb; }
// the sizes of the tests' manifest ("screens"): 480x272, 400x240, 320x240, 480x320, 240x240
EXPORT("rfm1_fb_resize") int32_t rfm1_fb_resize(int32_t w, int32_t h) {
    int ok = (w == 480 && h == 272) || (w == 400 && h == 240) || (w == 320 && h == 240) || (w == 480 && h == 320) || (w == 240 && h == 240);
    if (!ok) { refused++; return 0; }
    live.width = (uint32_t)w; live.height = (uint32_t)h; live.stride = (uint32_t)w;
    live.flags = (w == 240 && h == 240) ? 0 : 1;
    resizes++; dirty = 1;
    return 1;
}

static void draw(uint16_t *px, int W, int H, int stride) {
    const uint16_t bg = 0x0010, white = 0xFFFF, corner[4] = { 0xF800, 0x07E0, 0x001F, 0xFFE0 };
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
        uint16_t c = bg;
        if (x == 1 || y == 1 || x == W - 2 || y == H - 2) c = white;
        int cx = x < 16 ? 0 : x >= W - 16 ? 1 : -1, cy = y < 16 ? 0 : y >= H - 16 ? 1 : -1;
        if (cx >= 0 && cy >= 0) c = corner[cy * 2 + cx];
        if (y >= H / 2 - 12 && y < H / 2 + 12) { int b = (x - 20) / 40, in = x >= 20 && (x - 20) % 40 < 8; if (in && b < W / 40) c = 0xFD20; }
        px[y * stride + x] = (uint16_t)((c >> 8) | (c << 8));          // big-endian, as the panel's lcd
    }
}
EXPORT("rfm1_frame") void rfm1_frame(void) {
    if (!dirty) return;
    dirty = 0;
    if (live.flags & 1) { draw(wide, (int)live.width, (int)live.height, (int)live.stride); live.writes++; }
    else { draw((uint16_t *)(panel + 148), 240, 240, 240); (*(volatile uint32_t *)(panel + 115348))++; }
}
EXPORT("rfm1_audio") void rfm1_audio(int32_t out, int32_t frames) { int16_t *o = (int16_t *)out; for (int i = 0; i < 2 * frames; i++) o[i] = 0; }
EXPORT("rfm1_midi_in") int32_t rfm1_midi_in(int32_t p) { (void)p; return 1; }
EXPORT("rfm1_midi_out_take") int32_t rfm1_midi_out_take(int32_t p) { (void)p; return 0; }
EXPORT("rfm1_halted") int32_t rfm1_halted(void) { return 0; }
EXPORT("rfm1_shutdown") void rfm1_shutdown(void) {}
EXPORT("rfm1_flash_stage") int32_t rfm1_flash_stage(int32_t p, int32_t n) { (void)p; (void)n; return 0; }
EXPORT("rfm1_flash") int32_t rfm1_flash(void) { return 0; }
EXPORT("rfm1_flash_dirty") int32_t rfm1_flash_dirty(void) { return 0; }
EXPORT("rfm1_flash_sync") int32_t rfm1_flash_sync(void) { return 0; }
EXPORT("rfm1_stats") void rfm1_stats(int32_t a, int32_t b) { (void)a; (void)b; }
EXPORT("rfm1_ui_info") void rfm1_ui_info(int32_t a, int32_t b) { (void)a; (void)b; }

EXPORT("t_resizes") int32_t t_resizes(void) { return resizes; }
EXPORT("t_refused") int32_t t_refused(void) { return refused; }
