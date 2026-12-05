# RemoteFM1 0.4.1

Released 2026-12-05, built and signed on GitHub with `tools/hub_build.sh 0.4.1` (docs/RELEASING.md). It replaces 0.4.0.
The two packages install as `FM-1_72000401`, the Wi-Fi one as `FM-1_729000401`.

| Package | sha256 |
| --- | --- |
| `remote-0.4.1.fwsc`, USB + Bluetooth MIDI (the default) | `0e1d4929f31117d38fa9648f0156476ce09a8db867ea97797ba35a81ae13bae2` |
| `remote-usb-0.4.1.fwsc`, USB only | `b19f5c2c7cbe3898a1fdd4842c4145938a1c878842a588002fbf39ccfeab8587` |
| `remote-wifi-0.4.1.fwsc`, Wi-Fi, for an Ableton Move | `3720ac557369268a3f6d73fae2b0bf249c64e85c86b3705a54d4dadf206657c0` |

## What changed from 0.4.0

- **A BLUETOOTH row in the settings** (HOME held; the USB + Bluetooth package), for an FM-1 that no phone or
  computer finds over Bluetooth:
  - **Its state, big:** READY, LINKED (a device holds the link without listening, which hides the FM-1 from
    everything else), CONNECTED, OFF, STARTING, RESTARTING or STUCK, and the name it advertises ("FM-1 3B9C").
  - **OCT- RESTART** lets every Bluetooth link go and advertises again a second later. When Bluetooth was left off
    (it stays off at the start after a Bluetooth crash), it starts it.
  - **OCT+ twice, RECALIBRATE:** forgets the radio's saved calibration; the address and the pairings stay. Power
    off and on (or RESTART, when Bluetooth is off) and it is measured again.
  - OCT- + OCT+ together is still the panic.
- The README has a "The FM-1 is not found over Bluetooth" table: what each state means and what to try.
- **Two hosts no longer fight over one FM-1.** When a second app, browser tab or plugin takes the FM-1, the first
  one now goes quiet and the site shows "FM-1 in use elsewhere"; using that tab again takes the FM-1 back. Hosts
  older than this release behave as before (docs/PROTOCOL.md, host id).
- Otherwise the packages work as 0.4.0 did. Your cartridges, loops and settings stay.

# RemoteFM1 0.4.0

Released 2026-11-19, built and signed on GitHub with `tools/hub_build.sh 0.4.0` (docs/RELEASING.md). It replaces 0.3.6.
Three packages now: the two as before, which install as `FM-1_72000400`, and the new Wi-Fi one, `FM-1_729000400`.

| Package | sha256 |
| --- | --- |
| `remote-0.4.0.fwsc`, USB + Bluetooth MIDI (the default) | `27e4e4e523098c2480391636572e047f9076b96a91c77f4998a83b94bee67cbe` |
| `remote-usb-0.4.0.fwsc`, USB only | `79fa9265c7fea7ed14cdb34366fad6b8d499f854dc0062fcddf0ade683698ce3` |
| `remote-wifi-0.4.0.fwsc`, Wi-Fi, for an Ableton Move | `57fd3df28390a2ff6c284e35d9863c1f59418bfac60c63be18814a64aa86864d` |

## What changed from 0.3.6

- **RemoteFM1 Wi-Fi, for an Ableton Move.** The new package puts the FM-1 on your Wi-Fi, and a Move running
  RemoteFM1 finds it there and uses it as its panel: the keys, knobs and screen of the firmware the Move plays, with
  no cable. Install it from [remotefm1.com/move/flash/](https://remotefm1.com/move/flash/);
  [remotefm1.com/move](https://remotefm1.com/move/) explains the ways to connect. It has Wi-Fi instead of Bluetooth
  and USB audio (both don't fit beside Wi-Fi in the FM-1's memory); USB MIDI, updates and the standalone DX7 with
  its cartridges and loops are as in the other packages.
- **Wi-Fi settings on the FM-1 itself** (Wi-Fi package): the settings' new **WI-FI** row turns Wi-Fi on or off and
  opens the Wi-Fi page, which lists the networks around; pick one, type its password on the keys, join. Up to six
  networks are kept and joined again at start; forget one there too. A Move with the FM-1 on its USB-A port can
  also scan and set up the network from its page.
- **The Move without Wi-Fi.** Any package works with a Move over its USB-A port too (a slower link, paced like
  Bluetooth); when the FM-1 is on Wi-Fi as well, Wi-Fi wins.
- **A new identity.** The packages install as `FM-1_72XXYYZZ` (0.4.0: `FM-1_72000400`; development builds
  `FM-1_7200`), the Wi-Fi one as `FM-1_729XXYYZZ`. 0.2 to 0.3.6 answered `FM-1_52XXYYZZ`, the same scheme as QUADRO
  (by Matt Allison), whose 1.x releases would collide with RemoteFM1 1.0. 72 is "r", as 52 was "R"; the SysEx ID
  `7D 52 46` is unchanged. The installer here and `fm1_install.py` read both, so a unit on 0.2 to 0.3.6 installs
  and upgrades as before. The SMK-37 builds move the same way (`SMK-37 Pro_72XXYYZZ`).
- **On remotefm1.com:** the firmware browser (thumbnail tiles, favourites, an UPDATE badge on the firmware that has
  one) and the new /move page with its Wi-Fi flasher.
- In use, the USB + Bluetooth and USB-only packages work as 0.3.6 did. Your cartridges, loops and settings stay,
  also when you switch between the packages.

# RemoteFM1 0.3.6

Released 2026-11-08, built and signed on GitHub with `tools/hub_build.sh 0.3.6` (docs/RELEASING.md). It replaces 0.3.5.
Both packages install as `FM-1_52000306`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.6.fwsc`, USB + Bluetooth MIDI (the default) | `5c712b1402a31a33b2c3227f771a5603a0facf8162933e699c5d29f1c762017e` |
| `remote-usb-0.3.6.fwsc`, USB only | `9a3ace505de2cfcc67cec3f300040315e63b0cfd16eab5cb79fc1c8e07606cf2` |

## What changed from 0.3.5

- **Sound over Bluetooth, off by default.** Bluetooth has room for the screen or the sound, not both. With the
  player's Settings > Use my FM-1 > **Sound on the FM-1 over Bluetooth** on, a session over Bluetooth plays the
  firmware's sound through the FM-1's own speaker and headphones (MASTER is its volume) and stops sending the screen;
  the FM-1 shows "RemoteFM1" in its own pixel font meanwhile. The keys, knobs, LEDs and the TRS MIDI in work as
  always. Turn it off and the screen comes back.
  - What it sounds like: mono, with the treble cut off around 10 kHz and a little hiss on quiet passages and
    pure tones (about early-'90s sampler quality). Good for playing and listening, not for judging a mix.
  - Delay: about a fifth of a second (150-200 ms) from pressing a key to hearing it, mostly a safety buffer
    against Bluetooth hiccups. A hiccup longer than that fades the sound out for a moment.
  - It uses about 14 KB/s, well inside what the FM-1's Bluetooth carries with a Mac. It was tried with a Mac;
    Windows and Android Bluetooth MIDI may be too slow for it.
  - Over USB nothing changes: the FM-1 is a sound output there, as before. The iOS and Android apps and FM1VST
    don't offer it yet.
- Your cartridges, loops and settings stay.

# RemoteFM1 0.3.5

Released 2026-11-08, built and signed on GitHub with `tools/hub_build.sh 0.3.5` (docs/RELEASING.md). It replaces 0.3.4.
Both packages install as `FM-1_52000305`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.5.fwsc`, USB + Bluetooth MIDI (the default) | `0d687f546a6712b6da7d54b9a0f259a1c2042c6fe935adefb3267e3e0a8e2021` |
| `remote-usb-0.3.5.fwsc`, USB only | `793b2f506b43a78c266a80e18764cc8dc8f160641d3ba64ed19dbca511bf798a` |

## What changed from 0.3.4

- **USB Host.** The settings page's last row (hold HOME), **USB HOST**, turns the FM-1's USB-C port into the host of
  a USB MIDI keyboard or synth: the keyboard plays the DX7 with no computer, and the FM-1's keys play the synth. The
  row shows the device's name once it is connected. A second FM-1 on a plain USB-C cable works too, MIDI both ways
  (tested with ChoralRoot 0.31 on the other unit). The FM-1 gives the port no power: a keyboard needs a powered hub
  or a powered OTG adapter. Full-speed USB MIDI devices only, directly or behind one hub; no SysEx. While it is on
  there is no computer on USB (no USB audio or updates); a Bluetooth app session still works, and the keyboard's
  MIDI goes to the app. It is never kept: OFF, or a restart, gives the port back to the computer.
- **MIDI clock and transport out.** The standalone sends MIDI clock at its tempo all the time, and song position 0
  + start when the looper starts (PLAY, or the first note of a REC take) and stop when it stops, over USB,
  Bluetooth and USB Host. Nothing goes out while a clock comes in, and a start or stop that came in is not sent
  back. The arp alone sends the clock but no start / stop.
- **Held notes let go.** A computer that sleeps, or a USB cable pulled, now releases the notes it was holding; the
  FM-1's own keys keep theirs.
- Your cartridges, loops and settings stay.

# RemoteFM1 0.3.4

Released 2026-11-07, built and signed on GitHub with `tools/hub_build.sh 0.3.4` (docs/RELEASING.md). It replaces 0.3.3.
Both packages install as `FM-1_52000304`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.4.fwsc`, USB + Bluetooth MIDI (the default) | `d63db3e9caffd128e464e6382a7402d93035b3210a4674cf9483f50a286d20b2` |
| `remote-usb-0.3.4.fwsc`, USB only | `b885ec8f98af163ca58053b377f31708b972806fb8cdd642def7a171f15c3ce9` |

## What changed from 0.3.3

- **Safer on the newer FM-1s' flash chip.** RemoteFM1 now builds on the latest fm1-base (317cb86) and felucca-bsp
  (5b0879b). Their flash driver never goes back to running code from the flash while the chip is still erasing or
  writing (felucca-bsp #12, Julius Vitkauskas): it waits up to 2 s for an erase and 50 ms for a page, then resets the
  chip if it is still busy. The older driver gave up after 500 ms, which a slower part could overrun. The newer
  units' chip (JEDEC 0xB36014) is now accepted by fm1-base itself, so RemoteFM1's own patch for it is gone.
- **A faster update loader.** Updates from now on write only the parts of the flash that changed.
- Nothing else changes in use: your cartridges, loops and settings stay.

# RemoteFM1 0.3.3

Released 2026-11-04, built and signed on GitHub with `tools/hub_build.sh 0.3.3` (docs/RELEASING.md). It replaces 0.3.2.
Both packages install as `FM-1_52000303`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.3.fwsc`, USB + Bluetooth MIDI (the default) | `f123329b1b0b98ed0dc1085e39d2ab8368d50da4ffe410426ab3ad7688d60242` |
| `remote-usb-0.3.3.fwsc`, USB only | `c57b0141d0d9a7fd354fb8bd0f027b4cfa5d28fcbf8ad72d4179e4f1c47c1d06` |

## What changed from 0.3.2

- **The newer FM-1s' flash chip.** FM-1s sold from late 2026 (the M-VAVE logo printed on the front) carry another
  maker's 1 MiB flash (JEDEC id 0xB36014; the older units' Puya part is 0x856014). Earlier RemoteFM1 versions did not
  accept it, so on those units they ran from RAM only: no cartridges or loops saved, and no update possible from
  RemoteFM1 itself. 0.3.3 accepts both parts (fm1-base patch 0009, as ChoralRoot 0.29.1 does; the SMK-37 builds too).
- Nothing else: your cartridges, loops and settings stay.

A unit stuck on an earlier version that cannot update: start it in the ROM bootloader and restore V15 with
MvaveFM1Unbricker (github.com/Quixotic7/MvaveFM1Unbricker), then install 0.3.3.

# RemoteFM1 0.3.2

The first release that GitHub builds and signs from this repository's source, with The Firmware Hub's shared build
workflow (`zvenson/fm1-build@v1`, docs/RELEASING.md). The firmware is 0.3.1's: the same sources, built with
`tools/hub_build.sh 0.3.2` (`./build.sh --release 0.3.2`, and `--no-ble` for the USB-only package). It replaces 0.3.1.
Both packages install as `FM-1_52000302`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.2.fwsc`, USB + Bluetooth MIDI (the default) | `f814257effa8c972d407db271bd8c40392a980a2c0d73cd206132a776e99548a` |
| `remote-usb-0.3.2.fwsc`, USB only | `46f0e9ea218bc3a64125439a95f83b06ff31c42f3b335e56f4a4c9bfe7717ef2` |

## What you get

- **On its own, a DX7:** Yamaha's 256 ROM voices and up to 16 of your own cartridges, with velocity, scales, latch, an
  arp and a 16-loop looper.
- **A MIDI controller** over USB, Bluetooth and the TRS jack.
- **The panel for the RemoteFM1 apps** (remotefm1.com, iOS, Android, the Mac plugin): the FM-1's keys, knobs, screen
  and lights for a firmware running on the host.

## What changed from 0.3.1

- Nothing in the firmware. The version (and so the identity) is new, and the release is built and signed on GitHub.
  Your cartridges, loops and settings stay.

# RemoteFM1 0.3.1

Released 2026-10-31, built with `./build.sh --release 0.3.1` (and `--no-ble` for the USB-only package). It replaces
0.3.0. Both packages install as `FM-1_52000301`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.1.fwsc`, USB + Bluetooth MIDI (the default) | `11680a48829ee5f4687da1148a60df192eb97e39d333ae18fd63931e3cd7e724` |
| `remote-usb-0.3.1.fwsc`, USB only | `3d7d88535fe003dd57ba465ba552b798a23ed420e50e7c29525247d92248da12` |

## What changed from 0.3.0

- **16 user cartridges** (was 3), USER1..USER16. New SysEx (docs/CART-UPLOAD.md, PROTOCOL.md section 8): list the
  banks with their names, send into a chosen slot (replace), delete, rename, and a STORED reply after every upload.
  The website's player (settings, under Use my FM-1) and the iOS app use them. 0.3.0's banks are carried over.
- **Loops saved on the unit**: SAVE held also writes the 16 loops; they load at power-on. Power-cut safe.
- **Where it saves:** 0.3.1 uses 0x97000..0xD8FFF, where ChoralRoot and FIZZ keep their saves (the owner's choice:
  both can back up and restore). Going back to ChoralRoot or FIZZ on the same unit: restore their backup.
- **VELOCITY** on / off in the settings page (hold HOME, now titled SETTINGS); off plays every note at 100.
- **For hosts:** TOUCH (`0x14`, caps bit 10): the keys' real velocity and pressure (poly aftertouch) during a
  session, opted in by the host (docs/VELOCITY-HOSTS.md). The website has a switch for it.

## Testing

On an FM-1 on 2026-10-31: both packages installed as `FM-1_52000301`, macOS shows the FM-1's USB audio devices with
each, the DX7's render hash equals the computer's on one and two cores, the three user banks from earlier stayed.
The owner tested the velocity build. Simulator, host, site, installer and remote-link suites pass.

# RemoteFM1 0.3.0

Released 2026-10-30, built with `./build.sh --release 0.3.0` (and `--no-ble` for the USB-only package). It replaces
0.2.3. Both packages install as `FM-1_52000300`.

| Package | sha256 |
| --- | --- |
| `remote-0.3.0.fwsc`, USB + Bluetooth MIDI (the default) | `0403415f68afd8c087004ab65683378b3d52dd7669cd46fed11bdb7c923b9a9f` |
| `remote-usb-0.3.0.fwsc`, USB only | `acde3717ef90e5f60c43c2e14636537e34feb3c95020ff0b7872e666a108c584` |

## What changed from 0.2.3: the FM-1 on its own

Without a host, RemoteFM1 is now an instrument of its own (the full control map: README.md "Standalone",
STANDALONE-PLAN.md section 3). A host's SESSION still takes it over as its panel, exactly as in 0.2.

- **A DX7.** saadet's FM6 engine (Kerem Kilic; MSFA's DX7 maths, sample for sample as saadet renders it), 8 voices
  over the FM-1's two cores. Yamaha's 8 ROM cartridges (256 voices) built in; send your own 32-voice cartridges over
  SysEx (up to 3 user banks). PRESETS the voice (rolling into the next cartridge), GLO + SELECT the cartridge.
- **Playing.** Velocity keys, OCT-/OCT+ (both: panic), scales that snap the keys (GLO + PRESETS the root,
  GLO + ALGORITHM the scale), LATCH (hold LFO), an arp (tap / hold ARP), SELECT the tempo, MIDI clock in.
- **A looper.** REC records exactly what you play, from the first note; 16 loops on SEQ (white keys pick, launch
  instantly, at the bar or at the end); count-in and a metronome; save / load over SysEx.
- **A MIDI controller.** Notes and 5 banks of 4 CCs out over USB and Bluetooth at once; MIDI in from USB, Bluetooth
  and the **TRS jack** plays the DX7. **REMOTE MIDI** (GLO + FX): every key, button and knob just sends MIDI, with its
  own settings page (hold HOME): screen, absolute / relative knobs, channels, keys, octave keys, scale shortcuts,
  knob LEDs.
- **Looks.** A pixel-art UI with 9 themes and background colours (SAVE), Notes / Scope / Keys views (HOME).
- **For hosts.** The TRS jack's MIDI goes to the host's firmware during a session (MIDI_IN, `0x54`; `caps` bit 9). A
  bare HELLO no longer hands the unit over: only a SESSION start does.
- Settings live only in 0xF2000..0xF3FFF (and user banks in 0x93000..0x96FFF), where no other FM-1 firmware keeps
  data; Bluetooth pairing is now saved too.

## Testing

On an FM-1 on 2026-10-30: the release package installed as `FM-1_52000300`; the DX7's render hash on the unit equals
the computer's on one and two cores; macOS shows the FM-1's USB audio devices; the owner played it, MIDI over USB,
Bluetooth and TRS (an OMX-27), and the website with FIZZ getting the TRS jack's MIDI. The simulator suite (every
standalone feature), the site, installer and remote-link tests pass.

# RemoteFM1 0.2.3

Released 2026-10-28, built with `./build.sh --release 0.2.3` (and `--no-ble` for the USB-only package). It replaces
0.2.2. Both packages install as `FM-1_52000203`.

| Package | sha256 |
| --- | --- |
| `remote-0.2.3.fwsc`, USB + Bluetooth MIDI (the default) | `211f06f63e8ca09de2812c017db9bb229713ce8e5a102eba887031551b2b403c` |
| `remote-usb-0.2.3.fwsc`, USB only | `e94574ee081dac596479a3de4ec0fd2aa0cea109a2692551b07037ad8eb17e4e` |

## What changed from 0.2.2

- **Recording from the FM-1 over USB works.** In 0.2.1 and 0.2.2 a computer recording the FM-1's USB audio input got
  mostly silence (82-85 % zeros, 2-15 ms of sound every ~29 ms). felucca-bsp's stall check (the host stopped
  reading for over 20 ms) counted USB polls as if only its 2 kHz timer polled; RemoteFM1 also polls from its main
  loop, 100,000-225,000 times a second, so the stream was dropped every millisecond. It now counts milliseconds
  (felucca-bsp patch 0003, hook `FELUCCA_USB_MS`).
- Playing to the FM-1 over USB, Bluetooth, the screen and the protocol are unchanged.

## Testing

On an FM-1 on 2026-10-28, with a Mac: a 1503 Hz tone played to the FM-1's USB audio output and recorded back from its
input. 0.2.2: 15 % of the samples sound, 234 gaps over 1 ms in 7 s. 0.2.3: continuous, no gap over 1 ms, every 20 ms
window a clean sine. A RemoteFM1 session (HELLO) over USB-MIDI answered as before.

# RemoteFM1 0.2.2

Released 2026-10-27, built with `./build.sh --release 0.2.2` (and `--no-ble` for the USB-only package). It replaces
0.2.1. Both packages install as `FM-1_52000202`.

| Package | sha256 |
| --- | --- |
| `remote-0.2.2.fwsc`, USB + Bluetooth MIDI (the default) | `489857fcc91104cd4edf19c7c975c0e6258d311931830838e9d9e6913bb3cb89` |
| `remote-usb-0.2.2.fwsc`, USB only | `4414f8f0b0936cb22c3fac91889e0df2cfa274d6322844edf13af5408841fc4d` |

## What changed from 0.2.1

- **Bluetooth about 6x faster.** The radio now uses the 2M PHY, 251-byte link-layer packets (Data Length
  Extension), an ATT MTU of 247 (244-byte writes), 16 receive buffers and a 1024-packet input queue, and asks for a
  7.5 ms connection interval first. JieLi's SDK left all of these off. Measured on an FM-1 with a Mac, 1 KB SysEx
  frames: about 6 KB/s in 0.2.1, about 35 KB/s now (38 KB/s with more in flight), nothing lost with 14 KB
  unacknowledged. macOS took 2M, 130-byte link packets and 7.5 ms. HELLO_R `caps` bit 8 says so.
- **Each screen change appears whole over Bluetooth.** A new TILES flag, HOLD (`caps` bit 7): the FM-1 draws held
  frames into its off-screen copy and shows them with the frame that completes the change. Turning a knob that
  changes big text shows whole screens, never half old and half new. A change that stalls is shown by itself after
  1.5 s.
- **Hosts** (this site's player and libremotefm1): over Bluetooth they pace frames for the link (30 KB/s with 0.2.2,
  5.5 KB/s with older units), send busy tiles with 4 colours first and the exact colours once the screen is still
  for a second, and send each change as one snapshot. USB and the vendor bulk interface are unchanged.
- STATS_R carries what the Bluetooth link negotiated (interval, MTU, data length, PHY), for diagnosing a slow link.

## Testing

On an FM-1 on 2026-10-27: installed over 0.2.1 and development builds; over USB-MIDI SysEx a session, every TILES
encoding, FRAME_ACK and LEDS (about 300 small frames a second round trip); over Bluetooth MIDI with a Mac, this
site's player running ChoralRoot: page changes and a turning PRESETS knob shown whole, no timeouts or lost frames.

# RemoteFM1 0.2.1

Released 2026-10-27, built with `./build.sh --release 0.2.1` (and `--no-ble` for the USB-only package). It replaces
0.1.1. Both packages install as `FM-1_52000201`.

| Package | sha256 |
| --- | --- |
| `remote-0.2.1.fwsc`, USB + Bluetooth MIDI (the default) | `c4771c6cb6f38ac74b30d86a0f07b5f1ee90a3bcc270cfe7cd54fc3e74e5344f` |
| `remote-usb-0.2.1.fwsc`, USB only | `073b9e4f05f0aa783d92904a8d474ae817359a613295ee88f73b8d61dbd52f1e` |

## What changed from 0.1.1

- **Built on fm1-base and felucca-bsp** (MPL-2.0). TransitFM1's platform is gone. The firmware is MPL-2.0 from
  0.2; 0.1.1 stays GPL-3.0-only.
- **Bluetooth MIDI.** The panel and the screen work without a cable, with the same messages as over USB. The screen
  is slower that way (a few KB/s): fine for a still screen, not for a moving one. Updates still go over USB only.
- **USB audio.** The computer plays through the FM-1's speaker or headphones, with MASTER as the volume. The FM-1 is
  an audio input too. Turning MASTER no longer crackles (felucca-bsp patch 0002).
- **It answers installers as itself:** `FM-1_52XXYYZZ` (`FM-1_52000201` for 0.2.1), on the USB device "FM-1".
  0.1 answered as the official V15 (`FM-1_015`). An installer that does not know it yet may refuse it.
- **REC held at power-on** enters the chip's own USB update mode (0.1's key was OCT-, into its update loader).
- **fm1-base's safeguards:** the boot guard (two failed starts give a safe mode with USB on), the crash screen,
  the watchdog. Updates use felucca-bsp's loader (`ota-FM-1_900`), which writes the app area only.
- **The vendor bulk interface moved** from interface 2 to 4 (after USB audio in and out); bcdDevice 4.50. Hosts
  find it by its class.

## What it writes in flash

- 0xF2000..0xF3FFF: Bluetooth's address and any pairing, at the first Bluetooth start (the Bluetooth package only).
- 0xFC000..0xFDFFF: the panel calibration, only when OCT- and OCT+ are held at power-on.
- Every update stages its loader at 0xE0000..0xE4FFF, as 0.1's did.

Nothing else. These places are free in ChoralRoot's map and in the stock firmware's, so their data stays.

## The USB-only package

`remote-usb-0.2.1.fwsc` has no radio and none of JieLi's Bluetooth library. Like every FM-1 package, it still
carries the three JieLi SDK files the chip boots with (Apache-2.0).

## Testing

On an FM-1 on 2026-10-27, the USB + Bluetooth package:
- installed over RemoteFM1 0.2.0 and over FIZZ;
- over USB-MIDI SysEx: HELLO, a session, every TILES encoding, FRAME_ACK, LEDS (about 265 small frames a second
  round trip; a full frame drawn in 22 ms);
- over the vendor bulk interface (interface 4): about 845 KB/s in, 815 KB/s out, 0.16 ms echo; about 610 KB/s while
  USB audio plays, with no errors;
- over Bluetooth MIDI as "FM-1 7938": HELLO, a session, about 22 frames a second round trip, keys, buttons, encoders
  and MASTER, 155 frames of an interactive demo all acknowledged;
- USB audio on the speaker and on headphones (headphones mute the speaker), MASTER as the volume without crackle.

Tested on an FM-1 on 2026-10-27: both packages; installs from RemoteFM1 0.2.0, FIZZ and ChoralRoot 0.27, and from 0.2.1 to ChoralRoot 0.27. Not tested on an FM-1: the way back to M-VAVE's V15 from 0.2.

# RemoteFM1 0.1.1

`remote-0.1.1.fwsc`, sha256 `a7408d6c0526e01ef80e81c7350082ff203beaca3eabee52899748fc730a96a7`, built with
`./build.sh --release 0.1.1`. It replaces 0.1.

## What changed from 0.1

0.1.1 is a safety release. The panel, the protocol and USB are the same as in 0.1.

- **A firmware too large for the app area is refused.** A package whose image reaches past 0x93000 (Baud Girl's
  can) is now refused twice. Step 1 refuses it before anything is staged. The update loader refuses it before
  anything is erased. Under 0.1, an installer writing such a package over RemoteFM1 could leave a truncated image
  that was committed, and the unit would stay dark. To install such a firmware, go through the official V15 first.
- **The update loader is TransitFM1 0.1.3's, byte for byte** (`ota.bin` sha256 `d8a959c7…`). It answers
  `ota-FM-1_900`, as 0.1's did. TransitFM1 0.1.2's `ota-FM-1_015`, which bricked a unit leaving to Baud Girl, is
  not in RemoteFM1.
- A crash during the panel's start-up shows the crash screen without starting the panel again inside itself.
- The version reads 0.1.1 on the waiting screen and in HELLO.

These are unchanged: ChoralRoot's boot stub (sha256 `baee55ed…`), the sector 0x4000 layout (`0f33c838…`), the
staged loader written through RAM, MIDI-in draining, and the identity `FM-1_015`.

## Testing

0.1 (sha256 `13035039…`) is the build that was tested on a unit, on 2026-10-18: ChoralRoot played from a Mac through
the FM-1. 0.1.1 has passed the host tests: power cuts after every flash operation for V15 and ChoralRoot 0.25.1 both
ways, plus both refusals of an oversized package. 0.1 is no longer offered here.

0.1.1 on a unit, 2026-10-18:
- **Installed with this page,** in Chrome, over 0.1. The update mode wrote for 30 s, and the unit came back
  answering RemoteFM1 v0.1.1 with its own loader staged ("loader 1": the new loader replaced 0.1's at first boot).
- **ChoralRoot 0.25.1 → RemoteFM1 0.1.1 → ChoralRoot 0.25.1** with `fm1_install.py`:
  - ChoralRoot's boot stub reported "boot stub v3 … marker ok";
  - ChoralRoot's stored data (128 user sounds, favourites, loops, settings) was identical before and after.
