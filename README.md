# OpenDX

An open replacement for **DX Light**, the desktop app for Robobloq / "QuikLight" USB LED strip
controllers (the kind sold as monitor or desk backlights). It works on **Windows and macOS** in
Edge or Chrome, talks directly to both the **USB-serial (`1A86:FE0C`)** and **USB-HID
(`1A86:FE07`)** controller models over Web Serial / WebHID, and does everything DX Light does:
static colors, effects, music and screen sync. It adds more effects, PC-audio music and a proper
LED layout editor.

## Why this exists

DX Light works, but it's a heavy Electron app with cloud and telemetry bits, a clunky UI, and its
music mode only listens to the controller's own microphone. The goal was to get rid of it:

1. Find out how DX Light talks to the controller.
2. Build a cleaner app that controls the strip the same way. **This repo.**
3. A **SignalRGB plugin** so the strip syncs with the rest of the RGB setup. See
   [SignalRGB plugin](#signalrgb-plugin).

## Quick start

### Windows

1. Install [Node.js](https://nodejs.org) (only used for a tiny local web server).
2. Double-click **`app/Start OpenDX.bat`**. It closes DX Light (which locks the COM
   port), starts the server on `http://localhost:8642` and opens the app in an Edge window.
3. Click **Connect** and pick the controller. It reconnects automatically after that.
4. Use ⏻ to turn the strip on or off, then pick a mode.

To stop it, close the app window and the minimized "OpenDX server" window.
To keep DX Light from coming back, disable it in Task Manager > Startup apps.

### macOS

1. Install [Node.js](https://nodejs.org) (only used for a tiny local web server) and **Google Chrome** or **Microsoft Edge**.
2. Double-click **`app/Start OpenDX.command`**. It starts the local server on `http://localhost:8642` (if not already running) and opens the app in a Chrome or Edge app window without closing any other apps.
3. Click **Connect**, choose **HID (FE07)** or **USB serial (FE0C)**, and pick the controller. It reconnects automatically after that.
4. Use ⏻ to turn the strip on or off, then pick a mode.

## What i found (summary)

Full details, with byte layouts, are in [DX-Light-protocol.md](DX-Light-protocol.md).

- **How it was found:** DX Light is an Electron app. Its `resources/app.asar` was unpacked
  (`npx @electron/asar extract`), and `.webpack/main/index.js` was beautified and read. The
  protocol lives there in plain JavaScript. The extracted code isn't part of this repo
  (`.gitignore` blocks it).
- **Device:** Two USB controller variants share the same protocol:
  - **USB-serial (`1A86:FE0C`):** WCH USB CDC serial port, 115200 baud 8N1. No custom driver or encryption.
  - **USB-HID (`1A86:FE07`):** manufacturer `"ROBOBLOQ"`, product `"USBHID"`. Uses the same `RB` and `SC` frames and 8-bit sum checksum, sent as 64-byte HID output reports (`reportId = 0`, split across continuation reports when > 64 bytes) on vendor usage page `0xFF00` / usage `1`.
- **Frames:** `RB` command frames (`'R' 'B' len seq action payload checksum`), plus an `SC` frame
  for fast per-LED updates on firmware > 1.0.2. The checksum is the sum of all bytes & 0xFF.
- **Colors:** 5-byte groups `[startLed, R, G, B, endLed]`, 1-based and inclusive, where `254`
  means "to the end". A run of same-colored LEDs can be one group.
- **Test device:** firmware 1.1.2, 63 LEDs, reported by the controller itself (`readDeviceInfo`).
- **Hardware limits:** USB only, no Wi-Fi or Bluetooth. Its 3 buttons don't send anything to the
  PC. The controller's built-in music uses its onboard mic. On a wall charger it just runs its
  built-in effects.
- **Tested limits (serial model):** colors are RGB, LED 1 is at the USB end, and full per-LED
  frames top out at about 35 fps because the controller accepts data at 115200-baud speed. The
  app runs smoothly at 30 fps. PC-audio music (`0x98`) does nothing on this model, and `0x91`
  stalls the port. Details are in the protocol doc.
- **Probing the controller:** all 7 built-in dynamic effects work. Every unused command code was
  sent once with a health check after each, and the controller never crashed. Five undocumented
  commands answered, including `0x88`, a brightness setter that takes 0-255. The controller's
  brightness also dims streamed colors. There is no firmware update command, so firmware can only
  be replaced through WCH's own bootloader, not updated.
- **Open questions:** the built-in music effect indexes, what `0x8D`/`0x8E`, `0x8F` and `0x90` do,
  and whether PC-audio music works on the HID model with firmware 1.8.2 or newer.

## SignalRGB plugin

[signalrgb/OpenDX_LED_Strip.js](signalrgb/OpenDX_LED_Strip.js) lets SignalRGB drive the USB-serial
controller (`1A86:FE0C`) directly over its COM port, with no bridge program.

**Install:** copy the file to `Documents\WhirlwindFX\Plugins\OpenDX\` and restart SignalRGB
(tray icon > Quit, then start it again). It shows up under Devices as "OpenDX LED Strip". Close the
OpenDX app and DX Light first: only one program can hold the COM port.

**What it does:**

- Reads the LED count and firmware from the controller on start (`readDeviceInfo`), then streams one
  `SC` frame per update at 30 fps, merging runs of one color into one group. Firmware 1.0.2 and
  older gets chunked `RB 0x86` frames instead.
- Skips frames that did not change and resends once a second as a keep-alive.
- On Quit it sends the shutdown color (black by default) and waits for it to go out before closing
  the port.
- Settings, on the device's Lighting tab in SignalRGB: Layout (a line, or a frame around a monitor on three or four
  sides), the corner where the USB end sits and the direction (both as seen from the front), LEDs on
  the top edge, an LED count override, color order, and Strip Brightness. Strip Brightness sets the
  controller's own brightness (0 leaves it alone). It works on top of SignalRGB's colors, and while
  SignalRGB holds the port it is the only way to change it.
- The device page shows SignalRGB's generic monitor LED strip picture.

**Tested on a 63-LED strip (fw 1.1.2):** the device is detected, all 63 LEDs follow SignalRGB
effects in the three-side monitor layout, it keeps running with the window closed to the tray, and
Quit turns the strip off. Switching Layout rebuilds the LED map right away (63 x 1 for Line,
32 x 19 for the three-side frame). The device keeps its size on the canvas when you switch, so
after picking Line, resize it in Lighting > Layout. A device that was first placed with an older copy of the plugin can sit
partly off the canvas: drag or resize it in Lighting > Layout so the whole frame is on the canvas.

The HID model (`1A86:FE07`) is not covered yet. It takes the same frames, but SignalRGB would talk to
it as a HID device in 64-byte reports.

## How the app works

Everything is in one file, [app/index.html](app/index.html), with no build step
and no dependencies. [serve.js](app/serve.js) only serves it on `127.0.0.1`, because
Web Serial and WebHID need a secure origin.

| Part | Where (search for) | Notes |
|---|---|---|
| Settings | `DEFAULTS`, `save()` | Saved in the browser's `localStorage` (key `ledctl`), not on the controller |
| Protocol | `rbFrame`, `scFrame`, `toGroups`, `ACT` | Byte-for-byte checked against frames the device accepted |
| Device I/O | `connect`, `FILTER`, `HID_FILTER` | Web Serial (`1A86:FE0C`) + WebHID (`1A86:FE07`, `0xFF00`/`1`); reads device info on connect, sets the LED count, picks SC or RB transport by firmware |
| Effects | `EFFECTS` | 17 effects, rendered in JS and streamed to the strip |
| Music | `startMusicSource`, `MUSIC` | Sources: PC audio (screen share + system audio), mic, controller mic, PC audio → controller (HID fw 1.8.2+ only; does nothing on the serial model) |
| Screen sync | `startScreen`, `layoutLeds`, `renderScreen`, `autoLayout` | Captures at 128×72 and averages an edge region per LED. Layout = LEDs per side + start corner + direction |
| Output | `tick`, `finalize` | A Worker timer drives the loop, so it keeps running when minimized. Applies brightness, color order and reverse, then skips unchanged frames (1 s keep-alive) |
| Hardware tab | `setMode("hardware")`, `ACT.setLedEffect` | Raw access to the controller's built-in effects |

## Status

- **Done:** protocol decoded and verified, app with all DX Light modes plus extras, Windows and macOS launchers, Web Serial (`1A86:FE0C`) and WebHID (`1A86:FE07`) support.
- **Tested on the strip:** color order, LED direction, max frame rate, 30 fps effects in the app,
  and PC audio → controller music (not supported on the serial model).
- **Needs testing on the strip:** screen sync on a mounted monitor, and the music effects in the
  Hardware tab.
- **SignalRGB plugin:** done for the serial model (`1A86:FE0C`), see above. Next is the HID model
  (`1A86:FE07`): same `RB`/`SC` frames, sent as 64-byte HID reports. Never send `0x91`.
- **Idea:** for Wi-Fi, standalone use and native SignalRGB/WLED support, the strip itself
  (probably WS2812B) could be wired to a WLED board instead of this controller.

## Repo layout

```
DX-Light-protocol.md        full protocol reference
signalrgb/
  OpenDX_LED_Strip.js       SignalRGB plugin (serial model)
app/
  index.html                the whole app
  serve.js                  local static server (127.0.0.1:8642)
  Start OpenDX.bat          Windows launcher
  Start OpenDX.command      macOS launcher
```

Not affiliated with Robobloq. The protocol was worked out for interoperability with hardware I own.
