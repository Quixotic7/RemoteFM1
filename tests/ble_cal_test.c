/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* plat_ble_recal's part of fm1-base's shim (ble/shim/misc.c shim_cal_forget, patches/fm1-base/0013): the radio's kept
 * trim (syscfg 187) goes from the flash and from the copy in RAM, the address (1), the crystal's values (106) and a
 * bond (200) stay, a later write does not bring it back, and a save that fails leaves the flash as it was.
 * tests/run_tests.sh takes the code out of the patched misc.c (build/host/ble_cal_part.c). */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;

static u8 fl[2048];
static int fl_n = -1, fl_fail, fl_saves, fails;
static int shim_store_load(void *dst, uint32_t max)
{
    int n = fl_n > (int)max ? (int)max : fl_n;
    if (n > 0)
        memcpy(dst, fl, (size_t)n);
    return n;
}
static int shim_store_save(const void *src, uint32_t len)
{
    if (fl_fail)
        return -1;
    memcpy(fl, src, len);
    fl_n = (int)len;
    fl_saves++;
    return 0;
}

#include "../build/host/ble_cal_part.c"

#define CHECK(x) ((x) ? (void)0 : (void)(printf("FAIL line %d: %s\n", __LINE__, #x), fails++))

static void reboot(void) { cfg_len = 0xFFFFFFFFu; memset(cfg, 0xA5, sizeof cfg); }
static int has(u16 id, const void *want, int n)
{
    u8 b[256];
    return syscfg_read(id, b, sizeof b) == n && !memcmp(b, want, (size_t)n);
}

int main(void)
{
    u8 addr[6] = {0xC1, 2, 3, 4, 5, 6}, xosc[2] = {11, 12}, bond[64], trim[100], b[256];
    u32 i;
    for (i = 0; i < sizeof bond; i++)
        bond[i] = (u8)(i + 7u);
    for (i = 0; i < sizeof trim; i++)
        trim[i] = (u8)(200u - i);

    CHECK(shim_cal_forget() == 0 && fl_saves == 0);       /* nothing kept: nothing written */
    syscfg_write(1, addr, 6);
    syscfg_write(187, trim, sizeof trim);                 /* between the others */
    syscfg_write(106, xosc, 2);
    syscfg_write(200, bond, sizeof bond);
    reboot();
    CHECK(has(187, trim, sizeof trim));

    fl_fail = 1;                                          /* not saved: all as it was, in RAM too */
    CHECK(shim_cal_forget() < 0);
    fl_fail = 0;
    CHECK(has(187, trim, sizeof trim) && has(1, addr, 6) && has(200, bond, sizeof bond));

    fl_saves = 0;
    CHECK(shim_cal_forget() == 0 && fl_saves == 1);
    CHECK(syscfg_read(187, b, sizeof b) < 0);
    CHECK(has(1, addr, 6) && has(106, xosc, 2) && has(200, bond, sizeof bond));
    CHECK(shim_cal_forget() == 0 && fl_saves == 1);       /* again: nothing to do */

    bond[0] ^= 0xFF;                                      /* a pairing later does not bring it back */
    syscfg_write(200, bond, sizeof bond);
    reboot();
    CHECK(syscfg_read(187, b, sizeof b) < 0);
    CHECK(has(1, addr, 6) && has(106, xosc, 2) && has(200, bond, sizeof bond));

    syscfg_write(187, trim, sizeof trim);                 /* measured again at the next start, now the last record */
    reboot();
    CHECK(has(187, trim, sizeof trim));
    CHECK(shim_cal_forget() == 0);
    reboot();
    CHECK(syscfg_read(187, b, sizeof b) < 0 && has(200, bond, sizeof bond));

    fl_n = -1;                                            /* the only record */
    reboot();
    syscfg_write(187, trim, sizeof trim);
    CHECK(shim_cal_forget() == 0);
    reboot();
    CHECK(syscfg_read(187, b, sizeof b) < 0);

    cfg[0] = 187, cfg[1] = 0, cfg[2] = 90, cfg[3] = 0;    /* a record cut short: left alone */
    cfg_len = 20;
    CHECK(shim_cal_forget() < 0 && cfg_len == 20);

    printf("ble_cal_test: %s\n", fails ? "FAILED" : "all OK");
    return fails != 0;
}
