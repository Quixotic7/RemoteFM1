# RemoteFM1 protocol, version 2 (M1; firmware 0.1 and 0.2)

The contract between the RemoteFM1 firmware (`firmware/`) and every host (`host/`: the C library, `fm1remote`, the
site's player in the browser, FM1VST). The constants are in `proto/rfm1.h`. The framing helpers (7-in-8 packing, the
bulk header) are M0's, in `firmware/src/remote_proto.h`, unchanged. Version 1 was the M0 bench. Version 2 keeps every
M0 command number and adds the session, LED, screen and panel messages.

Firmware 0.2 (on fm1-base and felucca-bsp) still speaks version 2. What it changed is additive: a third transport
(Bluetooth MIDI), two HELLO_R transport bits, its own identity, and fewer LED levels; 0.2.2 adds TILES' HOLD flag
(caps bit7), so that a host can show each screen change at once. Section 7 lists it.

Both files are **owned by the orchestrator**. An agent that finds a problem in the spec reports it and does not
edit them.

## 1. Transports and framing

One message = a command byte + a body (8-bit bytes, multi-byte fields **little endian** unless the field says BE).

| Transport | Framing | Where |
|---|---|---|
| SysEx over USB-MIDI (EP1) | `F0 7D 52 46 <cmd> <body, 7-in-8 packed> F7` | every host (CoreMIDI, Web MIDI, iPad) |
| Vendor bulk (the class 0xFF interface, EP3 OUT / EP3 IN, 64 B packets) | `'R' 'F' <cmd> 00 <len16> <seq32> <body>` (10-byte header) | macOS (libusb), Chrome (WebUSB) |
| SysEx over Bluetooth MIDI (0.2, the Bluetooth build) | as USB-MIDI's: `F0 7D 52 46 <cmd> <body, 7-in-8 packed> F7` | CoreMIDI, Web MIDI, iPad, once the FM-1 is connected as a Bluetooth MIDI device |

- A SysEx body is at most `RFM_SX_BODY_MAX` (1024) bytes before packing, over USB and over Bluetooth. A bulk body is
  at most `RFM_BK_BODY_MAX` (16384) bytes.
- **The vendor interface's number** depends on the build: 2 in 0.1 and 0.2.0 (after audio control and MIDI
  streaming); 4 from 0.2.1 (after USB audio in and out: 0 audio control, 1 MIDI, 2 audio in, 3 audio out; bcdDevice
  4.50). A host finds it by its class (0xFF, vendor specific), never by its number. It has a WebUSB BOS descriptor
  (vendor code 1, no landing page), bcdUSB 2.10.
- **Bluetooth MIDI** carries the same messages, in BLE-MIDI packets of at most 64 bytes (the ATT payload), at a few
  KB/s: enough for HELLO, a session, the panel's events, LEDS and a still or slowly changing screen, not for a moving
  one. The device never waits for the link: a reply that finds no room waits in a short queue (six messages with a
  body of at most 72 bytes; every session reply fits) and goes when there is room; a longer reply that finds no room
  is dropped. M0's diagnostics with long replies (SOURCE, STATS) are for USB. The device advertises "FM-1 XXXX" (four characters of its
  chip ID) and shows that name on its waiting screen; hosts find it as any FM-1 port, by HELLO (section 2). The
  updater (section 6) is USB only.
- **Bluetooth: how a host paces frames.** A host tells a Bluetooth link from the HELLO_R that came over it: `sxq16`
  (byte 29) is the free send packets on the transport asked, 128 over Bluetooth, 960 over USB (3584 in M0 and 0.1),
  so `sxq <= 256` with `transports` bit4 set means Bluetooth (bit4 alone does not: it is set on USB replies too while
  a Bluetooth computer is connected). Measured on a unit (2026-10-27, macOS): about 6 KB/s of TILES body host →
  device, FRAME_ACK after 100–500 ms; its Bluetooth input (256 USB-MIDI packets, drained by the main loop) loses
  packets when more than about 4 KB is sent unacknowledged (3.4 KB was clean). Whole messages are then lost: the
  FRAME_ACK says fewer bytes, or a later frame's comes first. libremotefm1 paces a Bluetooth frame link to a unit before 0.2.2 (no `caps` bit8; 0.2.2 below) so: 5500 B/s
  of TILES body (6.0–6.3 KB/s measured with 1 KB frames, ACKs back in < 100 ms; ~6.3 KB/s framed, the rest left for
  LEDS, keepalives, PANEL_R and BLE MIDI's packet headers), a budget of 550 bytes a frame (100 ms of the rate), at
  most 20 frames a second (a small change goes within 50 ms), the next frame no sooner than its body at the rate
  allows, at most 2048 framed TILES bytes unacknowledged (one frame alone always goes; a frame is at most ~640 bytes
  on the wire; on a link slower than the rate this cap, not the rate, sets the pace), a FRAME_ACK timeout of
  max(2 s, 500 ms + 3 × what is in flight at the rate), and SESSION retried after 1 s. With a USB port of the same
  unit it uses that one. USB-MIDI and bulk keep their pacing (about 280 KB/s and 800 KB/s, at most 2 frames
  unacknowledged; `host/include/rfm`).
- **A slow SysEx link that is not Bluetooth (host side only).** An FM-1 on the Ableton Move's USB-A port (RemoteFM14Move)
  is a USB-MIDI device of the Move's surface controller, which bridges its MIDI into the Move's SPI transfers: about
  8-14 KB/s host → device, and a burst of more than about 200 bytes from the device is lost (2026-11-19). Its HELLO_R
  says USB. A host that knows its link is like that sets libremotefm1's `slow_link` (with `slow_bps`, default 8000,
  and `slow_wire_cap`, default 2048): any SysEx frame link that is not Bluetooth is then paced as Bluetooth is (the
  rate, the budget of 100 ms of it, at most 20 frames a second, the cap on unacknowledged TILES, the timeouts) with
  the lossy tiles, their refinement and HOLD below. In a session the device only sends small messages (panel events,
  ACK, FRAME_ACK, PANEL_R, MIDI_IN), so nothing changes on its side.
- **Bluetooth: lossy tiles (host side only; the wire format is unchanged).** Over Bluetooth libremotefm1 sends a
  16×16 tile with more than 4 colours (`ble_colors`, 0 = lossless, 2..16) as its best 4 (median cut + k-means on the
  tile's own colours, each drawn in a colour the tile has) when that encodes smaller, mostly PAL at 2 bpp instead of
  4 bpp: a ChoralRoot page change of 11 KB becomes 6.4 KB (2.0 s → 1.2 s at 5500 B/s). Anti-aliased text loses
  some of its in-between greys; background and text colours stay exact. The host's model holds what the device
  shows and, per tile, the screen it was sent for; a tile is sent again only when that screen changes, so a still
  screen sends nothing and nothing flickers. Once no tile has changed for 1 s (`ble_refine_ms`), the reduced tiles
  are sent again exactly, one frame in flight at a time, so a change is never queued behind more than one frame;
  a change drops the refinement, which starts again when the screen is still. The device sees ordinary TILES
  either way.
- **Bluetooth: whole screen changes (0.2.2, `RFM_CAP_HOLD`; host option `ble_hold`, on by default).** A page change
  takes 0.5–2 s over Bluetooth, many frames, and a device that shows every frame as it comes shows it appearing in
  pieces (and, while a knob changes big text, half old and half new). To a unit with caps bit7, libremotefm1 sends
  each change as a **snapshot**: the screen is latched when the change's first frame goes; every frame of it that
  leaves tiles for later frames ends with END + HOLD (section 3: drawn into the shadow, not shown); the frame with
  its last tiles ends with END alone and shows the whole change at once. A screen submitted while a snapshot is part
  sent waits; when the snapshot is shown, the newest screen is the next one (those in between are skipped), so a
  turning knob shows whole screens at whatever rate the link allows. A change that has sent nothing yet may still be
  replaced by a newer screen. Refinement frames (exact colours once still) are not held: each shows at once, the
  same screen with its colours exact. A frame lost or late (a FRAME_ACK timeout, a FRAME_ACK out of order or short)
  and a session start end the snapshot: everything is sent again, from the newest screen. The unit shows what it
  holds by itself after `RFM_HOLD_MS` (1500 ms) without TILES, so a host that stalls mid-change never freezes it
  (at the paced rate the gap between frames is ~0.1–0.5 s). USB-MIDI and bulk never hold, and their bytes are as
  before; a unit before 0.2.2 (no bit7) is sent no HOLD.
- The device answers on the transport the request came in on. Panel events go out as plain MIDI (section 4) on the
  session's MIDI port.
- A host may use both on USB: plain MIDI for the panel events and bulk for everything else. That is the recommended
  setup wherever bulk is available.
- Plain MIDI sent to the device during a session is ignored: the host plays the firmware. Outside a session (from
  the standalone build, STANDALONE-PLAN.md) the unit is an instrument of its own: notes, bend, CC 1/64/120/123,
  aftertouch and program change on its MIDI channel, from USB and Bluetooth, play its DX7. 0.2 played nothing.

## 2. Session

- **HELLO** (`0x01`, body: optional host name, ≤ 16 bytes) → **HELLO_R** (`0x41`), on the transport HELLO came in
  on. The 51 bytes of M0 come first (`firmware/src/remote_proto.h`):

  | offset | field |
  |---|---|
  | 0 | `name[16]`: "RemoteFM1" |
  | 16 | `proto8`: 2 |
  | 17 | `ver[8]`: the firmware's version ("0.2.2") |
  | 25 | `transports8` (`RFM_HELLO_TRANSPORTS`, bits `RFM_TR_*`, in rfm1.h from 0.2): bit0 USB configured, bit1 vendor bulk built in, bit2 RemoteFM1 SysEx heard over USB, bit3 bulk heard; 0.2: bit4 a Bluetooth computer connected, bit5 RemoteFM1 SysEx heard over Bluetooth |
  | 26 | `usb_mode8`: 1, the main loop polls USB |
  | 27 | `lcd_baud8` |
  | 28 | `loader_state` (int8): 0 updates work; -2 an unknown flash chip (no updates). 0.1: the state of its staged loader |
  | 29 | `sxq16`: SysEx send packets free for RemoteFM1 on the transport asked (USB's ring less the 64 kept for the updater, or Bluetooth's queue, 128) |
  | 31 | `bk_rx_ring32`, then 35 `bk_tx_ring32`: the vendor rings (32768 each) |
  | 39 | `sx_body_max16` (1024), then 41 `bk_body_max16` (16384): the longest body taken; a host keeps to them |
  | 43 | `identity[8]` (`RFM_HELLO_IDENTITY`): the first 8 characters of the update identity, "FM-1_720" for `FM-1_72XXYYZZ` (0.2 to 0.3.6: "FM-1_520" for `FM-1_52XXYYZZ`; 0.1: "FM-1_015") |

  `name` is "RemoteFM1" and `proto` is 2 (M0 answered "RemoteFM1-M0", 1). Then come these fields:

  | offset | field |
  |---|---|
  | 51 | `screen_w16` (240), `screen_h16` (240) |
  | 55 | `caps16`: bit0 shadow frame buffer, bit1 COPY, bit2 RLE, bit3 PAL, bit4 battery reading, bit5 PLAY green LED, bit6 five LED levels (else: lit / dim / faint, mid shown as dim), bit7 TILES' HOLD flag (0.2.2, section 3), bit8 fast Bluetooth radio (0.2.2: 2M, long link packets, MTU 247; section 1), bit9 MIDI_IN: the TRS jack's MIDI in comes to the host in a session (section 4), bit10 TOUCH: the keys' velocity and pressure on request (0.3.1, TOUCH below), bit11 BLE_AUDIO: the audio mode (0.3.6, section 9), bit12 WIFI and bit13 PANEL_EV (the Wi-Fi build, section 10), bit14 NET_FRAMES (section 10), bit15 HOST_ID: SESSION's host id (SESSION below) |
  | 57 | `max_frames_in_flight8` (2) |
  | 58 | `session8` (1 while a session is active) |
  | 59 | `fw_ver[8]` (the RemoteFM1 version string) |

  Length `RFM_HELLO_LEN` = 67. A host finds the unit **only** by HELLO, never by port name: CoreMIDI keeps the port
  name of whatever firmware it saw first. Over Bluetooth the port is named after what the FM-1 advertises
  ("FM-1 7938"), so a host sends HELLO to every port whose name holds "FM-1".

  `caps` from 0.2: 0x2F (shadow, COPY, RLE, PAL, PLAY green); from 0.2.2: 0xAF (and HOLD). A build without the
  shadow (`RFM_SHADOW 0`, for a build short of RAM) answers 0x2C: no shadow, no COPY, no HOLD. 0.2 has no battery
  reading (bit4 off, `battery_mv` 0) and three LED levels (bit6 off, section 3).

- **SESSION** (`0x10`, body: `start8 keepalive_ms16`, then on a unit with HOST_ID optionally `host_id32`).
  - `start = 1`: the host takes over. The device clears its screen and shadow to black (0x0000), turns all LEDs
    off, resets the frame numbering, sends **PANEL_R**, and from then on shows only what the host sends.
  - A SESSION body shorter than 3 bytes means keepalive 0; an empty body is ignored.
  - `start = 0`: the session ends; the device goes back to its waiting screen (the standalone build: back to the
    instrument, its state kept).
  - A SESSION start during a running session (a host retrying after a lost ACK) restarts the session: black
    shadow, LEDs off, frame numbering reset.
  - `keepalive_ms`: if no RemoteFM1 message of any kind (SINK included) arrives from the host for this long, the device ends the session by
    itself. 0 means never; a host normally uses 3000.
  - A session lives on the transport its SESSION start came in on: its PANEL_Rs go there, and its panel events go
    to that transport's MIDI port (section 4). A SESSION start on another transport moves the session there (a
    restart, as above).
  - A USB reset or unplug ends a USB session (SysEx or bulk); a Bluetooth disconnect ends a Bluetooth session. Neither
    ends the other's.
  - Reply: **ACK** (`0x46`, empty).
  - **The host id** (units with `caps` bit15, `RFM_CAP_HOST_ID`). A host may add `host_id32` (bytes 3..6, any number
    but 0, one per host: a process, a plug-in instance, a browser tab; the same for its start and its end). Several
    hosts often reach one unit (a VST and a browser tab on the same computer share its MIDI port), and before this
    neither could tell the other had started a session: both kept sending, and the screen and keys went back and
    forth. With it:
    - PANEL_R carries `owner32`, the host id of the session's start (0: none given, or no session).
    - A start from another host takes the session over (as any start does), and the unit sends a PANEL_R naming the
      new owner on the transport of the session it replaced too, so the old host hears it even when it listened on
      another transport (bulk, Bluetooth).
    - A host that sees a PANEL_R with the session flag and another owner than its own has lost the unit to that host:
      it stops sending (no frames, LEDs or keepalive) and does not start again by itself, but only when its user
      acts (a click, the window brought up). libremotefm1's state `RFM_S_TAKEN`; web/remote's status `'taken'`.
    - An end (`start = 0`) with a host id that is not the owner's is acknowledged and left: a host letting go late
      doesn't end the session another host has since started. An end without one (a host before this) ends any
      session, as before.
    - Older hosts (no id, a 3-byte body) work as before; so do older units (they ignore the extra bytes, and their
      PANEL_R is 25 bytes: a host never goes quiet for one).

- **TOUCH** (`0x14`, body: `flags8`; units with `caps` bit10, `RFM_CAP_TOUCH`, 0.3.1). The keys' velocity and
  pressure in the panel events (section 4), for a host whose firmware uses them. Bit0 `RFM_TOUCH_F_VEL`: each key's
  Note On carries the velocity it was played at (1..127) instead of 100; bit1 `RFM_TOUCH_F_PRESS`: a held key's
  pressure goes out as poly aftertouch. Other bits are reserved (0) and ignored.
  - Only in a session, on the session's transport; ignored otherwise. Every session starts with 0 (velocity 100, no
    aftertouch: what a host before 0.3.1 gets), so a host that wants them sends TOUCH after each SESSION start's ACK.
  - Reply: **PANEL_R** (section 4), whose `flags` carry the flags in force: bit1 velocity, bit2 pressure (every
    PANEL_R has them). A host that sees them differ from what it asked sends TOUCH again (a lost message), but not
    for a PANEL_R that may have left before its TOUCH arrived (libremotefm1: within 300 ms of sending it; the unit
    sends one right after each SESSION start's ACK). `flags8 = 0` turns both off at once.
  - The firmware: with either bit set, the unit senses its keys as the standalone instrument does (fm1-base's
    lib/touch; the 20 keys F3..C5 have velocity and pressure, the 7 top keys C#5..G5 velocity only), and a key's
    press is reported when the sensing says so (a few ms after the contact). The standalone's VELOCITY setting
    (section 8) does not apply here: it is the host's choice.
  - Bytes, over SysEx: `F0 7D 52 46 14 <flags packed> F7`, e.g. both on: body `03`.

- **Waiting screen** (no session): "REMOTE FM1", the version and the identity, "WAITING FOR HOST", USB's state (no
  host, idle, host connected), in the Bluetooth build the advertised name and Bluetooth's state (connected, ready,
  starting, failed, off), the battery level or "powered over USB", the transports' rates and errors, and "UNKNOWN
  FLASH: NO UPDATES" when the flash chip is not the expected one (0.1: a red line when its loader wasn't staged). The
  key LEDs glow dim so the panel can be found, and a key or button lights while it is held. The device runs no other
  UI. **The standalone build has no waiting screen:** with no session it is the DX7 instrument (its own screens and
  LEDs); a HELLO on any transport shows a hand-over screen ("PANEL MODE", the transport, and the waiting screen's
  status lines) until the SESSION start, or for 3 s if none comes.

## 3. Host → device: LEDs and screen

### LEDS (`0x11`), body 45 bytes

`lit[11] mid[11] dim[11] faint[11] flags8`. Each array is one byte per matrix column 0..10, in the same packed row
bits as the firmware's `fm1_led[col]`, which is the emulator's `emu_hal_t.led / led_mid / led_dim / led_faint`.
An LED in several arrays shows the brightest: lit > mid > dim > faint. `flags` bit0: PLAY's green LED on. A device
with fewer levels maps them down (`caps` bit6 off): TransitFM1's scan (0.1) has lit, glow and backlight, so lit → lit,
mid and dim → glow, faint → backlight; fm1-base's (0.2) has lit, a steady mid (about 12 %) and the glow (about 3 %),
so lit → lit, mid and dim → mid (with the glow under it), faint → the glow. Mid and dim look the same on both. No
reply. A host sends LEDS when they change, and at least once a second while a session is
active.

### TILES (`0x12`): the screen

Body: `frame16 flags8 nrects8`, then `nrects` rectangles, each `x8 y8 w8 h8 enc8 payload`.

- `1 ≤ w`, `1 ≤ h`, `x + w ≤ 240`, `y + h ≤ 240`. A rectangle never spans two messages. A frame may span many TILES
  messages with the same `frame` number.
- `flags` bit0 **END**: this message completes frame `frame`. The device pushes everything drawn since the last END
  to the panel, then sends **FRAME_ACK**. A frame may also be empty: a TILES with `nrects = 0` and END is a pure
  flush/ack.
- `flags` bit1 **HOLD** (0.2.2, `RFM_TILES_F_HOLD`, only where `caps` bit7 says so; meaningful only with END): the
  frame is drawn into the shadow and acknowledged when decoded (FRAME_ACK at once: `draw_us` is the decode alone),
  but nothing is pushed: the panel keeps what it shows. The next END **without** HOLD pushes everything drawn since
  the last push, held frames included, so the panel changes once, to the whole new screen (an empty END shows them
  too). In a session that has used HOLD the device reads no more of that transport's input while a push runs or is
  due (~22 ms for the whole screen), so a push never shows tiles of the frames after it. If no TILES arrives for
  `RFM_HOLD_MS` (1500 ms) while tiles are held, the device shows them by itself. A session start or end drops held
  tiles (never shown); outside a session, and in a build without the shadow, HOLD is ignored (an END as before).
  Units before 0.2.2 ignore bit1 (every flag but END), so a frame with HOLD is shown there as it comes: a host still
  sets it only when `caps` has bit7. Other flag bits are reserved (0) and ignored.
- Rectangles are applied **in order** into the device's shadow frame buffer (the screen as the host believes it
  is). Pixels are RGB565.

| enc | name | payload |
|---|---|---|
| `0x00` | RAW | `w*h` pixels, each **BE** 16-bit (as the panel takes it and as `emu_hal_t.lcd` stores it) |
| `0x01` | FILL | one **BE** 16-bit colour |
| `0x02` | PAL | `n8` (2..16), `n` × BE colour, then indices: `bpp` = 1 for n ≤ 2, 2 for n ≤ 4, 4 for n ≤ 16. Row-major; **each row starts on a byte boundary**; MSB-first within a byte |
| `0x03` | RLE | runs `len8 c16BE` (run length `len + 1`, 1..256) until exactly `w*h` pixels; runs continue across rows, left to right, top to bottom |
| `0x04` | COPY | `sx8 sy8`: the `w×h` block at (sx, sy) of the shadow, as it stands when this rectangle is applied, is copied to (x, y). Overlap behaves as `memmove` |

On a malformed rectangle (bad bounds, an unknown enc, a short payload, PAL `n` out of range, RLE overrun) the device
drops the rest of that message, still honours END if it was set, and reports the error in FRAME_ACK.

**Flow control.** The host keeps at most `max_frames_in_flight` (2) frames sent but not acknowledged. The device must
keep servicing USB while it pushes pixels (the SPI DMA runs in the background; the main loop keeps polling USB).

**Outside a session** the device decodes TILES into its shadow and acknowledges them, but doesn't push them (the
waiting screen stays), and it ignores LEDS.

**After the device resets or a session starts,** the host's model of the screen is all black, and the host sends
what differs.

## 4. Device → host

### Panel events: plain MIDI (0.2: always; the standalone build: only in a session)

They go to the session's MIDI port: USB-MIDI (EP1) for a session over USB SysEx or bulk, Bluetooth MIDI for a session
over Bluetooth. A session over TCP (the Wi-Fi build, section 10) has no MIDI port: the same bytes come as PANEL_EV
(`0x56`) messages on the session's stream. 0.2 also sends them with no session, to USB (when configured) and to a connected Bluetooth computer.
**The standalone build sends them only during a session**: without one, its keys send the instrument's notes (on its
MIDI channel, with velocity, to USB and Bluetooth at once) and its knobs its CCs, not these events. They wait in a
short queue (256 events) when a port has no room, and are dropped when nobody is connected.

| what | message |
|---|---|
| note key `k` (0..26, matrix id `14 + k`, `emu_hal_t.keys` bit `k`; key 0 = F3) | Note On `9F 53+k 100` / Note Off `8F 53+k 0` (channel 16). With TOUCH velocity on (0.3.1, section 2): `9F 53+k v`, v = the key's velocity 1..127 |
| a held key's pressure (TOUCH pressure on, 0.3.1; keys 0..19 only) | Poly aftertouch `AF 53+k p`, p 0..127 (`emu_hal_t` / `fm1panel_t` `key_lean` = p × 100 / 127, rounded). Sent on a change of ≥ 2 (`RFM_MIDI_KEY_AT_DEAD`) or on reaching 0, at most every 10 ms per key (`RFM_MIDI_KEY_AT_MS`), only while the key is held; a press starts from 0 and its Note Off ends it (no `AF … 0` after it). Hosts before 0.3.1 never get it (they never send TOUCH) |
| button `b` (matrix id 0..13, `emu_hal_t.buttons` bit `b`: 0 OCT-, 1 OCT+, 2 FX, 3 SEL, 4 ENV, 5 LFO, 6 EDIT, 7 GLO, 8 HOME, 9 SAVE, 10 ARP, 11 SEQ, 12 PLAY, 13 REC) | Note On `9E b 127` / Note Off `8E b 0` (channel 15) |
| matrix encoder `e` (0..6, `emu_hal_t.enc[e]`, + clockwise) | `BE 16+e 64+d`, with `d` the detents since the last report, never 0; a turn of more than 63 detents is **split** into several messages of at most ±63, so nothing is lost. Deltas are in matrix sense: `emu_hal_t.enc[e]` moves by exactly `d` |
| MASTER pot (ADC 0..1023, `emu_hal_t.master`) | `BE 07 v14>>7` then `BE 27 v14&0x7F`, with `v14 = adc << 4`. Sent on a change of ≥ 2 counts, at most every 5 ms, and always when a session starts |

- Events go out in the order they were detected, with no batching delay.
- A DAW sees the same messages, so RemoteFM1 also works as a plain MIDI controller.

### PANEL_R (`0x53`): the whole panel, for resync

Body:

| offset | field |
|---|---|
| 0 | `keys32` |
| 4 | `buttons16` |
| 6 | `enc[7]` (int16, absolute detent counters since boot, wrapping) |
| 20 | `master16`: the ADC value 0..1023 (not v14), exact. The host takes it even inside the MIDI deadband |
| 22 | `battery_mv16` (0 = unknown) |
| 24 | `flags8` (bit0 session active; 0.3.1: bit1 TOUCH velocity on, bit2 TOUCH pressure on) |
| 25 | `owner32` (units with HOST_ID): the session's host id (section 2); 0 none given, or no session |

Length `RFM_PANEL_LEN` = 25, `RFM_PANEL_LEN_OWNER` = 29 on a unit with HOST_ID. A host reads `owner32` only when the
body has it.

- Sent on PANEL_REQ (`0x13`, empty body), when a session starts, and every 500 ms during a session, on the session's
  transport.
- Every 500 ms is also the host's heartbeat: no PANEL_R for about 1.6 s, or one without the session flag, means
  the session is gone.
- A host that sees a PANEL_R disagree with what the events told it believes PANEL_R. For encoders it uses the
  difference between counters.

### FRAME_ACK (`0x52`)

Body: `frame16 status8 draw_us32 bytes32 pending8`.

- `status` bit0: a decode error in this frame. Malformed input includes bytes after the last rectangle and a PAL
  index ≥ n. A TILES body too short to carry a frame number gets no ACK, and the next FRAME_ACK has bit0 set.
- `status` bit1: the shadow was reset. It is set on the first FRAME_ACK after a session start **and** on the first
  FRAME_ACK after power-on, in a session or not. The host's model is then invalid, and the host sends a full frame.
- `draw_us`: decode plus push time.
- `bytes`: the sum of that frame's TILES body lengths, headers included.
- `pending`: ENDs still queued after this one. One push may cover several ENDs; each still gets its own ACK, in
  order.
- Length `RFM_ACK_LEN` = 12.

Idea for a later version, not in protocol 2: FRAME_ACK status bit2 "no session", so a host notices a lost session
at once instead of through the heartbeat.

### MIDI_IN (`0x54`): the TRS jack's MIDI in (units with `caps` bit9)

What comes into the FM-1's TRS MIDI jack during a session goes to the host, which feeds it to the firmware it runs
as that firmware's own MIDI in (as if it came from the computer's MIDI input). So does the MIDI of a USB keyboard
on the FM-1's port while the standalone's USB HOST is on (a Bluetooth session: no computer is on USB then), merged
with the jack's in the order they came; the body does not say which one sent a message. Body: 1..`RFM_MIDI_IN_MAX` (64) bytes
of **whole MIDI messages, each with its status byte**, in the order they came:

| status | bytes |
|---|---|
| `8n 9n An Bn En` | 3 |
| `Cn Dn` | 2 |
| `F8` clock, `FA` start, `FB` continue, `FC` stop | 1 |

- No running status (the device writes every status), no SysEx, no other system messages (fm1-base's jack parser,
  `device/midi_uart.c`, drops them; it keeps running status across real-time bytes and skips SysEx). A host takes
  the body as raw MIDI bytes; one that wants messages splits it by status (`rfm_midi_msg_len` in libremotefm1).
- Sent on the session's transport (USB SysEx, bulk or Bluetooth), only during a session, never waited for: the
  device batches what came in since its last turn and sends it when the transport has room now, so FRAME_ACKs,
  PANEL_Rs and the panel's events are never held up. What finds the 64-byte batch full (a burst while the link is
  busy), or comes with no session, is dropped and counted (STATS_R's MIDI-in drops). At 31,250 baud the jack carries
  at most ~1,000 three-byte messages a second, well within every transport.
- A host that does not know the command ignores it (an unknown command); one that does checks `caps` bit9 only to
  show the jack is there. USB and Bluetooth MIDI from the computer are not forwarded (the computer has them already).
- Outside a session the standalone build plays the jack's MIDI itself (section 8); panel mode with no session drops
  it.

## 5. Kept from M0 (diagnostics)

ECHO `0x04` / ECHO_R `0x44`, STATS `0x05` / STATS_R `0x45`, STATS_RESET `0x06`, BLIT_BENCH `0x07` / BLIT_R `0x47`,
SINK `0x02`, SOURCE `0x03` / DATA `0x43` / SOURCE_DONE `0x50`, and M0's raw TILE `0x08`. They work as in M0, in and
out of a session.

SA_BENCH `0x09` / SA_BENCH_R `0x49` (the standalone DX7, STANDALONE-PLAN.md S0): body `01` starts the FM6 bench
(again), an empty body asks how far it is; the reply is the state and the render time per audio block at each voice
count measured (layout: `firmware/sa/sa_bench.c`; `firmware/tools/sa_bench.py` asks and prints it).

Bluetooth radio test builds (firmware/patches/fm1-base 0004, the Bluetooth build only): STATS_R carries 40 more bytes
after its `n` counters, what the computer's Bluetooth link negotiated (fm1-base `le_midi.c` `ble_midi_radio`),
little-endian: `'R'` (0x52), 1 (the layout), the build's asks (bit0 data length 251, bit1 2M PHY, bit2 7.5 ms interval
first), the controller's receive buffers; u16 connection interval (1.25 ms units), latency, supervision timeout (10
ms), ATT MTU (0 = no exchange), then the last LE Data Length Change: max tx octets, max tx time (us), max rx octets,
max rx time (all 0 = none: 27 / 328); u8 tx PHY, rx PHY (1 = 1M, 2 = 2M, 3 = coded; 0 = no PHY update, so 1M), the
PHY update's status (0xFF = none), data length changes, PHY updates, connection updates, the connection-parameter
row accepted (0xFF = none yet), requests refused, linked (1 = a computer is connected); u32 the Bluetooth heap's most
ever and its size; u8 the controller's packet length (27 or 251), and which of the build's asks went (bits as above).
The values stay after a disconnect until the next connection. Ask over USB (a reply this long may not find room on
the Bluetooth link).

## 6. Updater

The M-UPGRADE SysEx path (`F0 00 59 …`, the soft key, `fm1_install.py`) is untouched and works at any time over USB,
in a session or not; RemoteFM1's own messages never hold its frame slot, and 64 packets of the USB SysEx send ring are
always left to its replies. It answers it as itself, `FM-1_72XXYYZZ` (release X.Y.Z, two digits each; a development
build `FM-1_7200`), on the USB device "FM-1", and updates through felucca-bsp's loader (`ota-FM-1_900`). 0.1 answered
as `FM-1_015`, as TransitFM1 does; 0.2 to 0.3.6 as `FM-1_52XXYYZZ` (dev `FM-1_5200`), moved to 72 from 0.3.7
because QUADRO numbers its releases `FM-1_52XXYYZZ` too. Installers read both as RemoteFM1. Bluetooth carries no
update. A host must never send it by accident: every RemoteFM1 message starts `F0 7D 52 46`.

## 7. What 0.2 added (all within version 2)

- Bluetooth MIDI SysEx as a third transport (section 1), in the Bluetooth build; HELLO_R `transports` bits 4 and 5.
- Sessions per transport: panel events to the session's port, a Bluetooth disconnect ends a Bluetooth session.
- The vendor interface's number: 4 from 0.2.1, with USB audio in and out beside it (2 before). Found by class.
- The identity `FM-1_52XXYYZZ` (HELLO_R `identity` "FM-1_520"; `FM-1_72XXYYZZ`, "FM-1_720", from 0.3.7); `loader_state` -2 for an unknown flash chip.
- Three LED levels (mid and dim merge), no battery reading: `caps` 0x2F.
- 0.2.2: TILES' HOLD flag (section 3), `caps` bit7, `RFM_HOLD_MS`; libremotefm1 sends a Bluetooth screen
  change whole (section 1). The Bluetooth radio at 2M, long link packets, MTU 247, 16 receive buffers, 7.5 ms asked
  first; `caps` bit8 (`RFM_CAP_BLE_FAST`; 0x1AF in all): libremotefm1 then paces Bluetooth at 30000 B/s with 8 KB
  in flight and budgets up to 3000 B (measured with a Mac: ~35 KB/s of 1 KB frames, nothing lost at 14 KB in flight).
- 0.2.3: no protocol change (the USB audio input fixed; `caps` still 0x1AF).
- 0.3.0: the standalone instrument (section 8) and TRS MIDI: MIDI_IN (`0x54`, section 4), `caps` bit9 (`RFM_CAP_MIDI_IN`; 0x3AF in all, 0x22C without
  the shadow). The standalone instrument plays the jack's MIDI (section 8).
- 0.3.1: TOUCH (`0x14`, section 2), `caps` bit10 (`RFM_CAP_TOUCH`; 0x7AF in all, 0x62C without the shadow): on the
  host's request, the keys' real velocity in their Note Ons and their pressure as poly aftertouch `AF 53+k p`
  (section 4); PANEL_R `flags` bits 1 and 2. docs/VELOCITY-HOSTS.md is the guide for hosts.
- 0.3.6: Bluetooth audio (section 9): AUDIO_MODE (`0x15`), AUDIO (`0x16`), AUDIO_R (`0x55`), `caps` bit11
  (`RFM_CAP_BLE_AUDIO`; 0xFAF in all; not in a build without the shadow, 0x62C).

## 8. The standalone build's own messages (STANDALONE-PLAN.md)

Outside a session the standalone build is an instrument (section 1's last point). These messages do not need a HELLO,
and do not hand the unit to a host: they work while it plays. They go over USB SysEx, vendor bulk or Bluetooth SysEx
like any other; their replies are long, so a host uses USB (a Bluetooth reply that finds no room is dropped, section 1).

**The TRS jack (MIDI in)**: outside a session the instrument plays what comes into it exactly as USB and Bluetooth
MIDI in: notes, pitch bend, CCs, channel aftertouch and program change on its MIDI channel; clock, start, continue
and stop for the tempo, the arp and the loops (outside a session the instrument also sends clock at its tempo, and
start / stop with its looper, on USB and Bluetooth, while no clock comes in). In MIDI REMOTE it is ignored like the
other MIDI in (the DX7 does not
listen there; the jack has no out to pass it to, and a host already hears REMOTE's own messages). In a session it goes
to the host (MIDI_IN, section 4).

### MIDI REMOTE: the whole panel as plain MIDI (firmware `sa/sa_remote.c`)

Not a message: a mode of the standalone instrument. GLO + FX (either pressed first) turns it on, GLO + FX again off;
it is not kept across a power cycle, and a host's session ends it. In it the panel only sends MIDI, over USB and
Bluetooth at once: the DX7 stays silent (the keys do not play it; MIDI in and clock are ignored), the loops and the
arp stop, and no button, knob or encoder does anything of the instrument's. The screen reads REMOTE MIDI with the last
message (what sent it, the note or CC, its value and its bytes), or what the settings page's SCREEN says; the LEDs light
the buttons and keys held. The map (the settings page sets its channels, the knobs' encoding and the keys' mode); every
CC is one General MIDI leaves undefined, free for a DAW's MIDI learn:

| Control | Message (CC CH: the settings' channel for buttons, encoders and MASTER; KEY CH: the keys') |
|---|---|
| Keys (27) | notes on KEY CH, F3..G5 shifted by the octave as it was when the mode came on, with velocity; note off velocity 64 |
| FX SEL ENV LFO EDIT | CC 20, 21, 22, 23, 24 on CC CH: 127 pressed, 0 let go |
| GLO HOME SAVE | CC 25, 26, 27 (127 / 0); GLO none in MIDI KEYS (it is the shift there) |
| ARP SEQ PLAY REC | CC 28, 29, 30, 31 (127 / 0) |
| OCT- OCT+ | CC 85, 86 (127 / 0); in MIDI KEYS with OCT KEYS on: the keys' octave -3..+3 instead, nothing sent |
| SELECT ALGORITHM PRESETS | CC 102, 103, 104: absolute 0..127, each from 64 when the mode comes on (x2 / x4 when turned fast); or relative (below) |
| KN1 KN2 KN3 KN4 | CC 105, 106, 107, 108: the same |
| MASTER | CC 109, 0..127, sent when it moves (always absolute) |
| GLO + a white key (MIDI KEYS) | KEY CH: the white keys left to right are channels 1..16; no note |
| GLO + a black key (MIDI KEYS) | the octave: the 11 black keys left to right -3 -3 -3 -2 -1 0 +1 +2 +3 +3 +3 (the sixth, F#4, is 0); no note |
| GLO + PRESETS / ALGORITHM (MIDI KEYS, SCALES on) | the scale's root / the scale (the instrument's, shared and kept; the Scale screen a moment); no CC. With SCALES off they send their CCs 104 / 103 (GLO itself still sends none) |
| The keys in MIDI KEYS | snapped to the scale (SNAP: a note out of it moves to the nearest in it, a tie down); the keys' LEDs: the root at 75 %, the scale's other notes at 40 % (3/8), held keys lit |
| The keys' LEDs with the screen off | an encoder turned in ABSOLUTE, or MASTER moved: its value on the 16 white keys for 1.5 s (0 the first, 127 all 16); in MIDI KEYS, GLO held: the keys' channel (its white key) and octave (its black key) lit |

**The settings page** ("SETTINGS", "REMOTE MODE SETTINGS" before VELOCITY came: HOME held or GLO + HOME in the instrument, not in the mode; one row
big at a time, its value bigger, the rows before and after peeking; SELECT the row, KN1 its value, KN2..KN4 nothing;
HOME, HOME held or GLO + HOME closes; GLO + FX from it goes into MIDI REMOTE and comes back to it; kept with the
settings):

| Row | Values |
|---|---|
| SCREEN | VOID (black), SOLID (the theme's background), ALL (the REMOTE MIDI screen), KNOBS ONLY (an encoder's or MASTER's value for 1.5 s, else black) |
| KNOBS | ABSOLUTE; REL 1/127 (two's complement: +n sends n, -n sends 128-n, n up to 63); REL 65/63 (offset: 64+n); each detent group sent as it turns (x2 / x4 when fast) |
| CC CH | 1..16: buttons, encoders, MASTER |
| KEY CH | 1..16: the keys (GLO + a white key sets it in MIDI KEYS) |
| KEYS | FIXED (the keys send their notes, every button its CC, as before); MIDI KEYS (a keyboard: GLO is a shift, the shortcuts above) |
| OCT KEYS | OCTAVE (in MIDI KEYS, OCT- / OCT+ shift the keys' octave) or CC 85/86 (they send their CCs) |
| SCALE SHORTCUTS | ON (in MIDI KEYS, GLO + PRESETS / ALGORITHM set the scale) or OFF |
| KNOB LEDS | ON (an absolute knob's or MASTER's value on the 16 white keys' LEDs for 1.5 s) or OFF |
| VELOCITY | ON (the default: the keys' own velocity) or OFF (every key's note at 100): the DX7, the arp's and the loops' notes (recorded as played), MIDI out and MIDI REMOTE's keys. Not panel mode's (TOUCH, section 2: the host's). Kept in the settings record (a spare byte: older records read ON) |

GLO + FX itself sends nothing for the button pressed second; turning the mode off sends 0 for every button still held
that had sent 127, and the note offs of the keys held.

### SA_LOOP (`0x0A`) / SA_LOOP_R (`0x4A`): the 16 loops (firmware `sa/sa_loop.c`; `tools/sa_loops.py`)

The loops live in RAM; SAVE held (0.3.1) also keeps them in the unit's flash (sa/sa_store.c), loaded at power-on. A
computer saves and loads them with these. An event is 8 bytes: `t32` (ms from the loop's start), `type8` (0 note on, 1 note off, 2 CC),
`d1` (note / CC number), `d2` (velocity / value), `0`. `slot` is 0..15. Every reply starts with the request's `op`.
Since 2026-10-30 a loop's notes are the keys as played (an arp running while it was recorded is not in it: the arp
steps the loop's notes on playback when it is on).

| op | request body | reply body |
|---|---|---|
| 0 INFO | `00` | `00 state8 cur8 16` then per loop `n16 ms32 bpm16 bars8` (state: 0 stopped, 1 playing, 2 counting in, 3 recording, 4 overdubbing, 5 armed: waiting for the first note; `ms` 0 = empty; `bars` 0 = free length) |
| 1 GET | `01 slot first16 max8` | `01 slot first16 total16 ms32 bpm16 bars8 count8 events[count]` (at most 126 events a reply) |
| 2 BEGIN | `02 slot ms32 bpm16 bars8` | `02 slot status8`: the loop emptied, its length, tempo and bars set |
| 3 EVENTS | `03 slot first16 n8 events[n]` | `03 slot status8`: appended; `first` must be the loop's count so far |
| 4 END | `04 slot` | `04 slot status8`: sorted by time; an event past the length makes the loop longer |
| 5 CLEAR | `05 slot` | `05 slot status8` |

`status`: 0 done, 1 the pool is full (3,584 events for all 16 loops), 2 a bad request, 3 busy (a recording or a
count-in runs, or a take is armed: nothing is written). Writing the loop that plays stops it. A loop being written is not played until END.

### SA_INFO (`0x0B`) / SA_INFO_R (`0x4B`): the user DX7 banks kept (0.3.1; firmware `sa/sa_ubank.c`; docs/CART-UPLOAD.md)

A DX7 32-voice bulk dump sent to the unit (outside a session, over USB or Bluetooth MIDI: `F0 43 0n 09 20 00`, 4,096
bytes, checksum, `F7`) is kept as a user bank in one of 16 slots, USER1..USER16, after the ROM cartridges: the slot a
TARGET named, else the first free one, else the oldest's (replaced). It is written in steps (about 0.1 s); a dump that
arrives meanwhile is dropped, so a host waits for STORED (or `busy` 0) before the next one. 0.3.0 answers nothing to
SA_INFO (it kept 3 banks): a host that hears no reply says "up to 3" and sends plain dumps only.

| op | request body | reply body |
|---|---|---|
| 0 BANKS | `00` | `00 max8 count8 busy8 next8 loops8`, then `count` times `slot8 arrival32 crc32 name[10]` |
| 1 NAME | `01 slot8 name[1..10]` | `01 slot8 status8`: the bank's name, written a moment after |
| 2 TARGET | `02 slot8` | `02 slot8 status8`: the next dump (ending within 10 s) goes into `slot`, replacing it; one dump |
| 3 DELETE | `03 slot8` | `03 slot8 status8`, sent once the directory without it is written (power-cut safe) |
| 4 STORED | none | `04 slot8 status8`, unsolicited, on the dump's transport after every DX7 32-voice dump, once written or refused |

`status`: 0 done, 1 a bad dump (checksum, header, length), 2 a bad request (slot >= 16, no bank in the slot, no name),
3 busy (one waits already; a dump while one is written), 4 not standalone (a host session: TARGET, DELETE and dumps
refused; BANKS and NAME work anywhere), 5 the flash write failed (the old state kept).
`max`: 16. `count`: the banks kept (each listed once, in slot order; a slot not listed is empty). `busy`: 1 while a
bank, a name, a delete or a SAVE is being written. `next`: the slot a plain dump goes to. `loops`: 16. Per bank: `slot`
0..15, always shown as USER `slot`+1 (deleting one renumbers nothing; GLO + SELECT steps through the banks kept,
skipping empty slots), `arrival` (a count: the smallest is the oldest), `crc` (CRC-32, zlib's, of the 4,096 voice bytes
as sent: a host matches it with the file it has), `name` (ASCII, spaces after: the bank's first voice's name until NAME
gives one). A NAME's characters outside 0x20..0x7E are stored as spaces. Deleting the bank being played switches to the
next stored user bank (or the bank before it if it was the last). Timing and examples: docs/CART-UPLOAD.md.

## 9. Bluetooth audio (0.3.6, `caps` bit11 `RFM_CAP_BLE_AUDIO`)

Over USB the FM-1 is a sound card: a host plays through it as a USB audio output. Bluetooth MIDI has no audio, and
too little room for the screen and a sound stream both. So a host may trade the screen for the sound: in the
**audio mode** it sends its sound as AUDIO messages and no TILES, and the unit shows a screen of its own. The LEDs,
the panel's events, PANEL_R and MIDI_IN go on as in any session. Hosts offer it off by default (libremotefm1
`cfg.ble_audio`, the site's "Sound on the FM-1 over Bluetooth") and use it only on a Bluetooth link; docs/BLE-AUDIO.md
has the numbers and what each host needs.

- **AUDIO_MODE** (`0x15`, body `on8 flags8 div8 buffer_ms16`, 5 bytes). Only in a session, on its transport.
  - `on = 1`: the stream is mono at `44100 / div` Hz, `div` 2..4 (22,050, 14,700 or 11,025 Hz; libremotefm1 uses 2).
    The unit holds `buffer_ms` (clamped to 40..250; 120 by default) before it plays. `flags` bit0
    (`RFM_AUDIO_F_BLACK`): the screen black instead of the RemoteFM1 screen. Sent again while on: the stream starts
    again (an empty buffer), with the new values.
  - `on = 0`, a SESSION start or end, the transport gone: the mode ends. If the session goes on, the unit's shadow is
    black, shown so, and its next FRAME_ACK says "shadow reset": the host's model is black, and it sends what differs
    (all of the screen, as after a SESSION start).
  - Reply: **AUDIO_R**. `on = 0` there after `on = 1`: refused (not in a session, another transport, a bad `div`,
    or a build without it). A host retries an unanswered AUDIO_MODE after 1 s, at most 4 times a session.
- **AUDIO** (`0x16`, body `seq16 pred16 index8 data[1..128]`), only in the mode: mono IMA ADPCM
  (`firmware/src/rfm_adpcm.h`: the IMA's step and index tables, 4 bits a sample), two samples a byte, **low nibble
  first**. `pred` (int16) and `index` (0..88) are the coder's state before the block's first sample, so every block
  decodes alone. libremotefm1 sends 256 samples a block (11.6 ms at 22,050 Hz): 133 body bytes, 158 bytes of SysEx.
  `seq` counts blocks, wrapping. The unit fills a gap of up to 8 blocks with the last sample fading (the timing
  kept), counts a longer one as lost, and takes a jump back as a new stream. Blocks are sent as the sound is made,
  never paced: the host's audio clock is the stream's clock.
- **AUDIO_R** (`0x55`, body `on8 flags8 div8 buffer_ms16 fill_ms16 blocks32 lost16 underruns16 skipped16`, 17
  bytes): sent for each AUDIO_MODE and with every PANEL_R (500 ms) while on. `fill_ms` what the unit holds now;
  `blocks` taken since the mode began; `lost` blocks missing or dropped (the ring full); `underruns` times it ran
  dry while playing (the sound fades out, and starts again once `buffer_ms` is back); `skipped` blocks dropped to
  catch up after a burst (more than twice `buffer_ms` held).
- **The unit's side** (`firmware/src/rfm_audio.h`): the blocks stay coded in a 32-block ring (4.3 KB, ~370 ms at
  22,050 Hz) and are decoded in the render, upsampled to 44.1 kHz (4-point Hermite), and mixed after the
  standalone's own render at MASTER (as its DX7 is). The playback rate follows the buffer's fill by at most ±0.3 %
  (5 cents), so a host clock a little fast or slow keeps the buffer near `buffer_ms`. TILES in the mode are
  acknowledged at once and dropped (not drawn: the ring is the shadow's last rows on the FM-1); HOLD is ignored.
- Bytes, over SysEx: on at 22,050 Hz with a 120 ms buffer: `F0 7D 52 46 15 <01 00 02 78 00 packed> F7`.

## 10. The Wi-Fi build (a test build: `firmware/fm1-wifi.toml`, docs/WIFI.md; `caps` bit12 `RFM_CAP_WIFI`)

A separate package (`./build.sh --wifi`, identity `FM-1_72900`, HELLO_R `identity` "FM-1_729"): Wi-Fi instead of
Bluetooth and USB audio. USB (SysEx, the vendor pair, the updater) works as in the other builds.

**TCP.** The FM-1 listens on port 7740 (`RFM_NET_TCP_PORT`) and carries the bulk framing over the stream, byte for
byte as on the vendor pair: `'R' 'F' <cmd> 00 <len16> <seq32> <body>`. One host at a time: a new connection replaces
the one before (closed), and each connection starts afresh (its `seq` from 0 both ways, the parser empty, a session on
TCP ended). Over TCP:

- HELLO_R: `transports` bit6 (`RFM_TR_NET`) while a host is connected; `bk_rx_ring32` / `bk_tx_ring32` are the TCP
  transport's rings (8192 / 8192); `bk_body_max16` 4096 (the build's RAM: the vendor pair has the same maximum, its
  rings 2048); `caps` 0x362C (no shadow, no COPY, no HOLD, no Bluetooth audio; bit12 WIFI, bit13 PANEL_EV). The
  phase-0 spike (2e2d2ce) said 0x162C: no PANEL_EV.
- M0's diagnostics (section 5) work as on the vendor pair. STATS_R asked over TCP gives the TCP transport's counters
  in the bulk fields (`bk_rx_msgs` .. `bk_frame_gaps`, `bk_rx_ps`, `bk_tx_ps`). SOURCE's DATA: at most 4096 bytes a
  message.
- A session over TCP: SESSION, LEDS, TILES, FRAME_ACK, PANEL_R (PANEL_REQ, TOUCH's flags), TOUCH and MIDI_IN work as
  on the vendor pair (a host need not pace it: 2 frames in flight; libremotefm1 budgets `RFM_BUDGET_TCP_BPS`, 300,000
  B/s, of the 494,000 measured; 200,000 from 2026-11-19, 10 KB a frame against the FM-1's 8.8 KB TCP window). A USB
  reset or unplug does not end a TCP session; the connection's end does (and a new connection, which replaces it).
- **Whole frames** (caps bit14 `RFM_CAP_NET_FRAMES`; caps 0x762C). This build has no shadow: a rectangle goes to the
  panel as it is decoded. Over TCP the unit keeps a frame's TILES messages (up to `RFM_NET_FRAME_MAX`, 16,384 bytes:
  each body and 2) and decodes them together when its END comes, so the frame shows at once even when its messages
  straddle a stall; its FRAME_ACK follows. A longer frame goes on as it comes. libremotefm1 keeps a TCP frame to 14,000
  bytes of tiles and at most 16 KB of TILES unacknowledged (one frame in flight), so the unit's TCP input never fills
  and the newest screen is the one sent after a stall.
- **A TCP session keeps the panel** (1e). While a session runs over TCP and its host is connected, a SESSION (start
  or end) from another transport (a computer's player on the unit's USB) is ignored and not answered (WIFI DIAG
  counts it, `refused`). Before, section 2's rule applied ("a SESSION start on another transport moves the session
  there"): on the owner's FM-1 a player on the Mac's USB took the session again and again, the FM-1 showed that
  player's firmware, and the Move's frames were acknowledged but never shown (outside a session nothing is drawn).
  A session on USB is still taken over by a SESSION start over TCP. A host over TCP takes PANEL_R's heartbeat as 4 s.
- **Why the shadow was reset** (the Wi-Fi build): a FRAME_ACK with `status` bit1 carries the reason in bits 4..7: 1
  power-on, 2 the audio mode ended, 3 a SESSION start, 4 something else drew on the panel (`RFM_ACK_REASON_*`). Other
  builds leave bits 4..7 at 0. libremotefm1 logs it ("the unit's shadow was reset, a SESSION start") and keeps it in
  `stats.reset_reason`.
- **A kept frame** is decoded at most 4 KB of TILES bodies a turn of the unit's loop, TCP's input left waiting
  meanwhile, so the radio's tasks are never held up longer than by any other turn.
- **The connection's end** ends a TCP session; the unit keeps the host's last screen 4 s before its own screens come
  back, so a host that connects again at once (a Wi-Fi hiccup) takes over without them flashing in between.
- **TCP's stalls.** A segment lost on the radio is resent by TCP a second or more later (lwIP's 500 ms timers on the
  FM-1), and nothing behind it arrives meanwhile: FRAME_ACKs, PANEL_R, SESSION's ACK. A host waits that out instead of
  taking it for a lost session: it sends SESSION start once (a second one, sent because the first one's ACK was late,
  restarts the unit's session, whose first FRAME_ACK then says "shadow reset"), asks a keepalive of at least 10 s, and
  gives PANEL_R 6 s, the unit 8 s, a FRAME_ACK 5 s (libremotefm1 `RFM_TCP_*`). The connection's end is still seen at
  once. (Found on the owner's FM-1, 2026-11-19: with USB's timeouts the session restarted every few seconds.)
- **PANEL_EV** (`0x56`, device → host; units with `caps` bit13 `RFM_CAP_PANEL_EV`): the panel's events in a session
  over TCP, which has no MIDI port. Body: 1..`RFM_PANEL_EV_MAX` (96) bytes, the events exactly as section 4's plain
  MIDI (`9F/8F 53+k`, `AF 53+k p`, `9E/8E b`, `BE 16+e 64+d`, `BE 07 / BE 27` MASTER), whole channel messages with
  their status byte (no running status), in the order they happened. Their meaning, TOUCH's velocity and pressure, the
  encoder splitting, MASTER's deadband and its message at a session's start are section 4's.
  - The unit sends what its event queue (256) holds as soon as TCP's ring has room, up to 32 events a message; a
    burst waits in the queue, never dropped while the host reads. Nothing goes to USB or Bluetooth meanwhile (a TCP
    session owns the panel). With no session, the panel's events go where they always went (USB, Bluetooth).
  - They travel in the same stream as PANEL_R, so a PANEL_R never overtakes an event (on USB it can: section 4's
    settle time still applies, harmlessly).
  - A host takes PANEL_EV only on the session's link; it feeds each message to the same decoder as the MIDI link's
    events (libremotefm1: `rfm_panel_midi`). A unit without bit13 (the phase-0 spike) sends none: its panel reaches a
    host only by PANEL_R.
  - Bytes, a key 5 down at velocity 100 then encoder 3 one detent clockwise: `'R' 'F' 56 00 06 00 <seq32> 9F 3A 64 BE
    13 41`.

**Discovery.** A UDP datagram that starts `RFM1?` (5 bytes) sent to port 7741 (`RFM_NET_UDP_PORT`), broadcast or to
the FM-1's address, is answered to its sender with `RFM1!\n` and key=value lines: `name` ("FM-1 XXXX", the unit's
Bluetooth name in its other builds), `id` (the identity), `ver`, `port` (7740), `ip`, `busy` (1: a host is connected),
`session` (1: in a session). No mDNS (lwIP's responder is not in fm1-base's build): a host broadcasts, or asks an
address it remembers. libremotefm1 reads the answer with `rfm_parse_discovery`.

**WIFI** (`0x17`) / **WIFI_R** (`0x57`): the network. Request body: `op8 ...`.

| op | request | what it does |
|---|---|---|
| 0 GET | `00` (or empty) | the state |
| 1 SET | `01 ssid_len8 ssid pass_len8 pass` | join this network (SSID 1..32 bytes, password 0..63; 0: an open network). The FM-1 keeps it (fm1-base's store, six networks, the most recent first) once it has joined, and joins the networks kept at every start and again after a drop. USB only (SysEx or bulk) |
| 2 FORGET | `02 k8` | forget network `k` (0 the most recent), `FF` all of them. USB only |
| 3 SAVED | `03` | the state and the networks kept |
| 4 DIAG | `04` | GET's reply, then the diagnostics (docs/WIFI.md "Diagnostics"): a version byte (1), 26 × u32 of the main loop, the whole frames, PANEL_R, TCP's input and the session, 14 × u32 of lwIP's view of the connection; the maxima start again at every DIAG |
| 5 MODE | `05 m` | 1: whole frames over TCP (the default), 0: decoded as they come (an A/B; until the unit restarts). The reply is DIAG's |
| 6 SCAN | `06` or `06 f` | look for the networks around (2.4 GHz: the FM-1's radio has no 5 GHz): a scan of about 2-4 s. The reply is LIST's first page of the scan's list as it stands, `scanning` 1; ask LIST until `scanning` is 0 (`scans` changes when a scan is done; given up after 12 s). Refused (`status` 3) while the unit joins a network (a scan stops the join) unless `f` is 1, and while it gets an address. Wi-Fi off: turned on (refused until it is up). Over any link |
| 7 LIST | `07 which8 first8` | a page of a list: `which` 0 the scan's networks (the strongest first, each SSID once; hidden ones left out), 1 the networks kept (the most recent first). Entries from `first` while they fit in 96 bytes; the next page from `first + count`. Over any link |

WIFI_R body (little endian): `op8 status8 state8 rssi8(signed) ip[4] tcp_port16 udp_port16 host8 saved8
heap_used32 heap_peak32 heap_size32 app_heap16 rx_frames16`, then `ssid_len8 ssid` (the network joined or being
joined), `why_len8 why` (state 6: "not found", "could not join", "no address"...), then for SAVED `n8` and `n` times
`len8 ssid`, for the others the sockets' counters, 11 × u32: accepts, closes, replaced, rx_bytes, tx_bytes, rx_full,
tx_eagain, udp_in, udp_out, polls, open_fail.

SCAN and LIST's WIFI_R is a page instead, small for the Ableton Move's USB-A (a burst of more than ~200 bytes from the
unit is lost there): `op8 status8 state8 which8 scanning8 scans8 total8 first8 count8`, then `count` times
`rssi8(signed, dBm; 0 not heard) flags8 channel8 ssid_len8 ssid`, at most 9 + 96 bytes (`RFM_WIFI_PAGE_MAX`). `flags`:
bit0 secured (a password needed), bit1 kept, bit2 heard by the last scans (for a kept network: rssi, secured and
channel are the scan's), bit3 the network joined or being joined now. libremotefm1: `rfm_build_wifi_*`,
`rfm_parse_wifi_state`, `rfm_parse_wifi_list`; `rfm_session_send` sends them on any link beside a session (the unit on
USB-A while the session runs over TCP) and `cb.msg` gets the replies. GET's reply is ~90-150 bytes, also under the
limit; SAVED with six long names may not be: a host on a slow link uses LIST 1.

- `status`: 0 done, 1 a bad request, 2 not over this link (SET and FORGET from the network itself), 3 busy.
- `state`: 0 off, 1 starting, 2 on with no network, 3 joining, 4 asking for an address, 5 connected, 6 failed.
- `ip`: a.b.c.d in that order (0 unless connected). `host`: 1 while a host is on TCP. `saved`: networks kept.
- `heap_*`: the Wi-Fi heap (fm1-base's shim): bytes in use, the most ever, its size; `app_heap` (16-byte units):
  RemoteFM1's own share of it, taken at start. `rx_frames`: frames the radio heard in the last second (anyone's).
- The password is never sent back, shown or logged.
- A unit without the Wi-Fi build ignores `0x17` (counted as a bad message, no reply): a host checks `caps` bit12.
- Bytes, over SysEx: GET: `F0 7D 52 46 17 00 00 F7`.
