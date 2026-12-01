/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 RemoteFM1 contributors */
/* The settings' last row in the Bluetooth build, BLUETOOTH (part of sa_main.c, FM1B_BLE only; drawn by sa_screens.c
 * sa_paint_set_bt): its state and the name it advertises, for an FM-1 no computer or phone finds. KN1 does nothing.
 *   OCT-  RESTART: off (fm1-base leaves it off at the boot after a crash of Bluetooth's): started. Ready: every link
 *         let go and, SBT_GAP_MS later, advertised again (a device that holds the link hides the FM-1 from the others).
 *         The wait ends in every mode (sa_bt_ms), so Bluetooth never stays off.
 *   OCT+  twice within SBT_ARM_MS, RECALIBRATE: the radio's kept calibration forgotten (plat_ble_recal; the address
 *         and the pairings stay). The next start measures it: at power-on, or RESTART when Bluetooth is off.
 * Both act as the button is let go, so that OCT- + OCT+ stays the panic. A start draws its current for a moment, while
 * the flash must not be used: nothing plays, and the settings wait to be saved (sa_bt_starting; SBT_STUCK_MS at most:
 * a start that long never ends by itself, and only a power cycle helps). */
#define SBT_GAP_MS 1000u
#define SBT_ARM_MS 3000u
#define SBT_SAY_MS 2500u
#define SBT_STUCK_MS 20000u
enum { SBT_SAY_NONE, SBT_SAY_BUSY, SBT_SAY_NOSAVE };
static struct {
    uint8_t was;                             /* plat_ble_state a millisecond ago */
    uint8_t wait;                            /* restarting: off, on again SBT_GAP_MS after off_ms */
    uint8_t armed;                           /* OCT+ once (arm_ms) */
    uint8_t recal;                           /* the calibration forgotten, Bluetooth not started since */
    uint8_t say;                             /* SBT_SAY_* (say_ms) */
    uint32_t press;                          /* the OCT button down on the row by itself (its bit) */
    uint32_t start_ms, off_ms, arm_ms, say_ms;
} sbt;

static int sa_bt_row(void)                   /* the row is up */
{
    return !sa.panel && !rm.on && sa.menu && sa.base == SA_SCR_SETTINGS && sa.mfocus == SA_SET_BT;
}
static int sa_bt_stuck(void) { return sbt.was == BLE_STARTING && plat_ms() - sbt.start_ms >= SBT_STUCK_MS; }
static int sa_bt_starting(void) { return sbt.was == BLE_STARTING && !sa_bt_stuck(); }

static void sa_bt_say(uint32_t what)
{
    sbt.say = (uint8_t)what;
    sbt.say_ms = plat_ms();
}

static void sa_bt_restart(void)
{
    int st = plat_ble_state();
    if (sbt.wait || st == BLE_STARTING)
        return;
    if (st == BLE_READY) {
        sa_panic();                          /* (a computer's notes end with its link) */
        plat_ble_enable(0);
        sbt.wait = 1;
        sbt.off_ms = plat_ms();
        return;
    }
    if (st != BLE_OFF)
        return;                              /* (failed: only a power cycle) */
    if (sf_busy() || sa_bench_busy()) {      /* (the flash, or the bench, is at work) */
        sa_bt_say(SBT_SAY_BUSY);
        return;
    }
    sl_halt();
    sa_panic();
    plat_ble_start();
    sbt.recal = 0;                           /* (measured again by this start, if it was forgotten) */
}

static void sa_bt_recal(void)
{
    if (sbt.wait || sa_bt_starting())
        return;
    if (!sbt.armed) {
        sbt.armed = 1;
        sbt.arm_ms = plat_ms();
        return;
    }
    sbt.armed = 0;
    if (plat_ble_recal() != 0) {
        sa_bt_say(SBT_SAY_NOSAVE);
        return;
    }
    sbt.recal = 1;
}

/* every millisecond, in every mode */
static void sa_bt_ms(void)
{
    uint32_t now = plat_ms();
    uint8_t st;
    if (sbt.wait && now - sbt.off_ms >= SBT_GAP_MS) {
        sbt.wait = 0;
        plat_ble_enable(1);
    }
    st = (uint8_t)plat_ble_state();
    if (st != sbt.was) {
        if (st == BLE_STARTING)
            sbt.start_ms = now;
        sbt.was = st;
        sa.poke = 1;
    }
    if (!sa_bt_row()) {
        sbt.armed = sbt.say = 0;
        sbt.press = 0;
        return;
    }
    if (sbt.armed && now - sbt.arm_ms >= SBT_ARM_MS)
        sbt.armed = 0, sa.poke = 1;
    if (sbt.say && now - sbt.say_ms >= SBT_SAY_MS)
        sbt.say = 0, sa.poke = 1;
}

/* another control: RECALIBRATE disarmed */
static void sa_bt_other(uint32_t keys_down, const int32_t *steps)
{
    uint32_t e, any = keys_down;
    for (e = 0; e < (uint32_t)NE; e++)
        any |= (uint32_t)(steps[e] != 0);
    if (any && sbt.armed)
        sbt.armed = 0, sa.poke = 1;
}

/* buttons down and up (sa_buttons, before anything else sees them): the ones the row takes */
static uint32_t sa_bt_buttons(uint32_t down, uint32_t up, uint32_t btns)
{
    const uint32_t OD = 1u << B_OCTDN, OU = 1u << B_OCTUP, O = OD | OU;
    uint32_t p = sbt.press;
    if (!sa_bt_row())
        return 0;
    if (down & ~OU)
        sbt.armed = 0;
    if (down & O) {
        sa.poke = 1;
        if ((btns & O) == O) {               /* both: the panic, not the row's (no octave taken by the first) */
            sbt.press = 0;
            sbt.armed = 0;
            if ((down & O) == O)
                sa.oct_before = sa.oct;
            return 0;
        }
        sbt.press = down & O;
        sa.oct_before = sa.oct;              /* (the other one next, on the row or off it: the octave kept) */
        return down & O;
    }
    if (p && (up & p)) {
        sbt.press = 0;
        sa_back();
        if (p == OD)
            sa_bt_restart();
        else
            sa_bt_recal();
    }
    return 0;
}
