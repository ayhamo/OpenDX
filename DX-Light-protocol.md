# DX Light (Robobloq QuikLight) LED controller protocol

Recovered statically from `C:\Program Files\DX Light\resources\app.asar`
(app "quiklight-desktop" v3.11.0, Robobloq), the Electron app's bundled main process
(`.webpack/main/index.js`). The core of it was then confirmed on real hardware (see
"Verified on the device" at the end).

## Transport

| Item | Value |
|---|---|
| USB device | `1A86:FE0C` (WCH chip, USB CDC serial), appears as a COM port (COM5 on the dev PC) |
| App constant | `CDC_VID = 6790 (0x1A86)`, `CDC_PID = 65036 (0xFE0C)` |
| Serial settings | 115200 baud, 8 data bits (defaults: no parity, 1 stop bit) |
| Other variants in the app | HID `1A86:FE07` (manufacturer "ROBOBLOQ", see "HID variant (1A86:FE07)" below), BLE, wireless dongle `5656:FFAA` |

Replies come back on the same port, start with ASCII `RB`, and echo the request's
sequence byte at offset 3. The app waits 200 ms for a reply after `write`, 2 ms after
`writeWithoutResponse` (used for color frames).

## "RB" command frame

```
offset 0-1  'R' 'B'            (0x52 0x42)
offset 2    total frame length (bytes, including checksum)
offset 3    sequence id        (2..254, increments, wraps to 1)
offset 4    action
offset 5..  payload
last byte   checksum = (sum of all previous bytes) & 0xFF
```

### Actions

| Action | Code | Payload |
|---|---|---|
| setSyncScreen | 0x80 | (uses the "SC" frame below) |
| writeDeviceInfo | 0x81 | u16BE, u8, u8, 0x01, u16BE (LED count config) |
| readDeviceInfo | 0x82 | none, see reply layout below |
| readDeviceUUID | 0x83 | none, reply bytes 5..12 = UUID |
| setLedEffect | 0x85 | effectIndex, param (built-in animations) |
| **setSectionLED** | **0x86** | N x 5-byte groups (see below) |
| setBrightness | 0x87 | brightness |
| setAutoOff | 0x89 | a, b |
| setDynamicSpeed | 0x8A | speed |
| setSoundSensitivity | 0x8B | sensitivity |
| setExternalAudio | 0x91 | u16BE |
| setOpenUrl | 0x93 | u8 |
| setLampsAmount | 0x95 | LED count |
| setWhiteBright | 0x96 | a, b |
| turnOffLight | 0x97 | none |
| setComputerRhythm | 0x98 | a, b (music mode) |
| (reply) sync-screen status report | 0xF1 | byte 6 = on/off |

### readDeviceInfo reply (0x82)

| Bytes | Meaning |
|---|---|
| 5..7 | device id (hex string, used for per-model tweaks). Bytes 5..6 read as a u16BE model number (6 here, 5 on the HID example in OpenRGB); byte 7 is unknown (3 here, 1 there) |
| 8 | display size in inches |
| 9 | always `0x01`; the same constant `writeDeviceInfo (0x81)` sends in this position |
| 10..11 | **LED count (lampsAmount)**, u16BE. Readers that take only byte 11 work up to 255 LEDs |
| 12..19 | UUID: 8 bytes, likely the WCH chip's unique ID (see "Probe results") |
| 20 | **current brightness** (`setBrightness 0x87` / `0x88` change it) |
| 21..23 | firmware version (major.minor.patch) |

Bytes 5..11 follow the same layout as the `writeDeviceInfo (0x81)` payload:
u16BE, u8, u8, `0x01`, u16BE.

## Color data: 5-byte range groups

Both `setSectionLED` and the screen-sync frame carry groups of:

```
[startLed, R, G, B, endLed]     LEDs are 1-based, range inclusive
```

- `endLed = 254` means "to the end of the strip". Solid color = `[1, R, G, B, 254]`.
- One group per LED (`[i, R, G, B, i]`) gives full per-LED control.
- Byte order follows the user's `wireMap` setting (default "RGB"); some strips need GRB etc.

### Real-time streaming (how screen sync works)

- **Firmware > 1.0.2**: one "SC" frame per update:
  ```
  'S' 'C' (0x53 0x43), u16BE total length, sequence id, 0x80, groups..., checksum
  ```
- **Older firmware**: the groups are split into chunks of 55 bytes (11 groups), each sent as an
  `RB 0x86 setSectionLED` frame, with 20 ms between chunks.

Before sending, the app only applies cosmetic tweaks (optional saturation boost, dimming of
near-black colors), so they are not needed for a driver.

## Built-in effects and music

- `setLedEffect (0x85)` takes `[effectType, effectIndex]`. `effectType 3` is music ("rhythm").
- DX Light's music has two sources (`rhythmType`): `2` = the controller's own microphone,
  `1` = computer audio. DX Light only uses computer audio for the **HID** variant (`1A86:FE07`)
  on firmware >= 1.8.2. On this USB-serial controller its music mode is mic-only.
- `setComputerRhythm (0x98)` = `[effectIndex, level 0..100]`. This is how PC audio levels would be
  fed to the controller's own music effects. Untested on this device (see the app's
  "PC audio -> controller effects" option).

## HID variant (1A86:FE07)

Newer controllers ship as a USB HID device instead of a USB CDC serial port. They accept the
**exact same `RB` and `SC` frame layouts** and the **same 8-bit additive checksum**
(`sum(bytes before checksum) & 0xFF`) as the `1A86:FE0C` serial model—only the USB transport
framing differs, so one driver or SignalRGB plugin can support both models with the same frame
builders.

### USB descriptors and interfaces

Verified on macOS (`ioreg` on a `1A86:FE07` controller):

| Item | Value |
|---|---|
| USB VID:PID | `1A86:FE07` (`0x1a86:0xfe07`, vendor `6790`, product `65031`) |
| Strings / revision | Manufacturer `"ROBOBLOQ"`, product `"USBHID"`, serial `"0123456789"`, `bcdDevice 0x0100` |
| Interface 1 (lighting) | Vendor-defined collection: `usagePage 0xFF00`, `usage 1` (`0x01`), 64-byte input & output reports, **no report ID** |
| Interface 2 (keyboard) | Boot keyboard collection: `usagePage 0x01`, `usage 0x06` (ignored for lighting; blocked by WebHID) |

Vendor lighting HID report descriptor (34 bytes):

```
06 00 ff 09 01 a1 01 09 02 26 ff 00 75 08 15 00 95 40 81 06 09 02 15 00 26 ff 00 75 08 95 40 91 06 c0
(0600ff0901a101090226ff0075081500954081060902150026ff00750895409106c0)
```

Because the controller exposes both interfaces under `1A86:FE07`, WebHID must filter by the
vendor usage page and usage so the browser picker only lists the lighting interface:

```js
{ vendorId: 0x1a86, productId: 0xfe07, usagePage: 0xff00, usage: 1 }
```

### 64-byte report framing and multi-report splitting

- **Output reports:** 64-byte payload sent with `reportId = 0` (`device.sendReport(0, report)` in
  WebHID; on native HID APIs such as Windows HID or Linux `/dev/hidraw`, a 65-byte write with byte
  `0 = 0x00` and bytes `1..64` carrying the 64-byte chunk).
- **Single-report frames (`<= 64` bytes):** the `RB` or `SC` frame is copied to offset `0` of a
  64-byte buffer and zero-padded to 64 bytes.
- **Multi-report frames (`> 64` bytes):** longer frames (such as per-LED `SC` frames) are split
  into consecutive 64-byte continuation reports at byte offsets `0, 64, 128, ...`. Continuation
  reports carry the next raw bytes of the same frame with **no extra header**, the final report is
  zero-padded to 64 bytes, and reports are awaited in order with a `1 ms` pause between
  continuation reports of the same frame.

### Input reports and `readDeviceInfo` (`0x82`) reply

- **Input reports:** arrive as 64-byte payloads (`reportId = 0`) with the `RB` reply at offset `0`
  and trailing zero padding. When bytes `0..1` are `'R' 'B'` (`0x52 0x42`), byte `2` gives the
  exact frame length (`6..64`) so the trailing zeros can be trimmed before logging or parsing.
- **`readDeviceInfo` (`0x82`) reply layout:** identical to the serial model—`0..1` `'R' 'B'`, `2`
  length (`0x18` = 24), `3` echoed sequence ID, `4` action `0x82`, `5..7` device ID, `8` display
  size (inches), `11` LED count (`lampsAmount`), `12..19` UUID, `21..23` firmware version
  (`major.minor.patch`). Older replies may be queued ahead of the current query, so readers should
  scan incoming reports for an `RB` frame with action `0x82` at byte `4` matching the request's
  sequence ID at byte `3`.

### Reference

HID report framing, multi-report splitting, the 1 ms inter-report pause, and the `0xFF00`/`1`
interface filter were confirmed against **HyperHDR's SyncLight HID driver**
(`DriverHidSyncLight.cpp` and `SyncLightProtocol.md` in
[`awawa-dev/HyperHDR`](https://github.com/awawa-dev/HyperHDR) under `sources/led-drivers/hid/`).

## Verified on the device

Tested against the real controller (firmware 1.1.2, device id `000603`, display size 27, 63 LEDs):

- `readDeviceInfo` request `52 42 06 02 82 1e` gets a valid reply; the field layout above is correct.
- Solid color via `RB 0x86 [1,R,G,B,254]` works.
- Per-LED frames work over both transports: `SC` frames and chunked `RB 0x86`.
- Range compression (merging neighbouring LEDs with the same color into one group) is accepted.
- The 3 buttons on the controller (power, mode, music) send **nothing** over USB. They only act
  inside the controller, so the PC can't react to them.
- The controller has no Wi-Fi or Bluetooth. Without a PC it only runs its built-in effects
  (last mode is kept by the controller itself).

### Second round of tests (December 2026)

Same controller (`1A86:FE0C`, fw 1.1.2, 63 LEDs), driven from a script over COM3 and from the app.

- **Color order is RGB.** Frames sent as pure red, green and blue showed as red, green and blue.
- **LED 1 is at the USB end** of the strip and LED 63 at the far end, so no reverse is needed.
- **One address is one physical LED.** A live `SC` frame with only address 2 red and address 4
  green lit exactly the 2nd and 4th LEDs from the USB end. LEDs 1 and 3 stayed off.
- **Frame rate tops out at about 35 fps** for a full per-LED frame (63 groups, 322 bytes).
  Up to 30 fps every write returned in about 2 ms. Asking for 45 or 60 fps gave 35.3 fps, with
  single writes blocking for up to 64 ms: 322 B x 35 fps is about 11.3 KB/s, the payload rate of
  115200 baud, so the controller paces the USB link at its serial speed. The strip never froze,
  even when pushed past that limit. Frames with fewer groups (merged runs of one color) are
  smaller and can go faster.
- **No reply to color frames.** Neither `SC` frames nor `RB 0x98` get an answer, so there is no
  acknowledgment to wait for. A sender has to rely on write backpressure.
- **Closing the port drops queued data.** If the port is closed while frames are still waiting
  to be sent, the last frame (for example a final "all off") is lost. Wait for writes to finish
  before closing.
- **The app at 30 fps runs smoothly:** Rainbow wave sent a steady 30-31 fps of 322-byte frames
  and kept moving. The earlier freeze at ~20 fps did not come back.
- **No PC-audio music on this model.** After `setLedEffect [3, 0]` (music effect, which answers
  `52 42 07 .. 85 01 00`), feeding levels with `setComputerRhythm 0x98` for 10 s changed nothing.
  The effect kept following the controller's own mic. Sending `setExternalAudio 0x91 [0, 1]`
  first got no reply and stalled the port: the next writes timed out until the port was
  reopened. Do not send `0x91` to this model.

### Screen sync layout

The app describes a layout as LEDs per side, a start corner and a direction, all **as seen from
the front** of the screen. A strip on the back of a monitor that starts at the back's bottom-left
starts at the front's bottom-right. For a 3-side mount (left, top, right, no bottom):

| USB end, seen from the front | Start | Direction | Order of sides |
|---|---|---|---|
| bottom-left | `bl` | clockwise | left, top, right |
| bottom-right | `br` | counter-clockwise | right, top, left |

### Probe results (December 2026)

**USB identity** (Windows device properties): USB CDC-ACM (class 02, subclass 02, protocol 01),
`USB\VID_1A86&PID_FE0C&REV_0001`, product string `WSB Serial`, no serial number, a single USB
function with no other interfaces, bound to Windows' own `usbser` driver. VID `1A86` is WCH (Nanjing
Qinheng), so the controller is a WCH microcontroller with native USB.

**Replies:**

- `readDeviceInfo (0x82)` on this controller returns
  `52 42 0d 02 82 00 06 03 1b 01 00 3f cd ab d5 0a 65 bc 07 73 f5 01 01 02 00`, identical every time.
  Byte 2 is `0x0d` although the reply is 25 bytes long, so on this firmware byte 2 of a reply is not
  its length (the HID model sends `0x19` = 25 there).
- `readDeviceUUID (0x83)` returns `52 42 12 .. 83 cd ab d5 0a 65 bc 07 73 00`: the same 8 bytes as
  `0x82` bytes 12..19. Byte 2 is `0x12` for a 14-byte reply, so again not a length.
- `setLedEffect (0x85)` is answered with `52 42 07 .. 85 01 00`. Byte 5 is `01` for every type and
  index tried, including type `0x09` and dynamic indexes 7..9, which do not exist. It acknowledges
  that the frame arrived, not whether the command was valid.
- `0x82` bytes 9, 10 and 20 are decoded in the table above (constant `01`, LED count high byte,
  brightness). The last byte of a reply is not a checksum.
- The UUID's bytes 0, 1 and 5 (`cd ab` .. `bc`) match on both controllers seen so far, which fits a
  chip unique ID with a lot prefix. WCH's bootloader tools also read an 8-byte chip UID. Not confirmed.

**Blind probe** of every unused action code (`0x00`..`0x7F`, `0x84`..`0xFF` without the known ones),
each sent with no payload and followed by a `readDeviceInfo` health check. The controller stayed up
the whole time, and its info changed only where noted. Only five codes answered:

| Action | Reply | What it does |
|---|---|---|
| `0x88` | echoes the value | Sets brightness, like `0x87`, and keeps any value `0x00`..`0xFF` (`0x87` drops `0xFE`/`0xFF`). Higher is brighter. It also scales streamed colors: solid white sent with SC frames dimmed at `0x28` and came back at `0xF5`. |
| `0x8D` | `01` | Stores 4 bytes (payload bytes 5..8). No visible effect on streamed colors or on the Breathing effect. |
| `0x8E` | `52 42 0d .. 8e a b c d 00` | Reads back the 4 bytes `0x8D` stored. |
| `0x8F` | `01` | Unknown; nothing visible changed. |
| `0x90` | echoes the value | Unknown setter; nothing visible changed and nothing reads it back. |

Every other code got no reply and changed nothing.

**Firmware updates:** DX Light has no update command (none of the codes it uses writes firmware), and
Robobloq publishes no firmware files. The blind probe found no code that switches to a bootloader. The
only route would be WCH's own USB bootloader, which needs the chip type known and usually a boot pin
held at plug-in, and would replace the firmware rather than update it.

- **The firmware reads parameters past the end of short frames.** Sent with no payload, `0x88` and
  `0x90` took the checksum byte as their value, and `0x8D` stored the checksum plus leftover bytes of
  the previous frame. Always send the full payload a command expects.
- The probe overwrote the original `0x8D` value (the first read already showed the probe's own
  write), so the factory value is unknown. Brightness was restored to `0xF5`.
- This also explains `setExternalAudio (0x91)` stalling the port: it probably waits for more bytes.

**Built-in effects** (`setLedEffect 0x85 [type, index]`), from OpenRGB's Robobloq driver and checked
on this controller: type `0x02` "dynamic" effects 0 Rainbow, 1 Breathing, 2 Twist, 3 Beat, 4 Twirl,
5 Lemon, 6 Electric. All seven ran and looked different. OpenRGB lists type `0x03` music effects
as `0x07` Circles, `0x08` Twirl, `0x09` Sparkle, `0x10` Bubbles, `0x11` Spotlight, `0x12` Rainbow,
`0x13` Blast. The jump from `0x09` to `0x10` suggests those were written in hex by mistake. Not
checked here.

**From OpenRGB** (`Controllers/RobobloqLightStripController` in
[OpenRGB](https://gitlab.com/CalcProgrammer1/OpenRGB), HID model `1A86:FE07` only):

- `setBrightness (0x87)`: a value of 0 means full brightness, so OpenRGB sends 1 for its lowest setting.
- `setDynamicSpeed (0x8A)`: `0x00` is fastest, `0x64` (100) slowest.
- `setOpenUrl (0x93) [0x00]`: on the HID model the controller also shows up as a USB keyboard and can
  type the URL of the driver download page. `0x00` turns that off for good. This serial controller
  has no keyboard interface, so the command does not apply here.
- OpenRGB maps display size 34" to 15 LEDs per side and has no table for other sizes.

## Open questions

- The music effect indexes on this controller (type `0x03`).
- What `0x8D`/`0x8E`, `0x8F` and `0x90` are for, and what byte 7 of the device id means.
- Whether PC-audio music (`0x91` / `0x98`) works on the HID model with firmware 1.8.2 or newer,
  the only case where DX Light uses it.
