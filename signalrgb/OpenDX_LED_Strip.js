import Serial from "@SignalRGB/serial";

// SignalRGB plugin for Robobloq / QuikLight USB LED strip controllers, USB-serial model (1A86:FE0C).
// Protocol: see DX-Light-protocol.md in the OpenDX repo.

export function Name() { return "OpenDX LED Strip"; }
export function VendorId() { return 0x1A86; }
export function ProductId() { return 0xFE0C; }
export function Publisher() { return "OpenDX"; }
export function Type() { return "serial"; }
export function DeviceType() { return "lightingcontroller"; }
// The FE0C controller is a single-function CDC device; checking endpoint.interface === 0 (as some
// built-in serial plugins do) rejected it, so accept the port SignalRGB matched by VID/PID.
export function Validate() { return true; }
// SignalRGB sets a new device's scale from Size() and keeps it when the plugin resizes the grid,
// so this has to match the default layout (63 LEDs, left/top/right on a 16:9 screen: 32 x 19 cells).
// 32 x 8 = 256 by 19 x 8 = 152 fits the 320 x 200 canvas.
export function Size() { return [32, 19]; }
export function DefaultPosition() { return [30, 20]; }
export function DefaultScale() { return 8.0; }
export function ImageUrl() { return "https://assets.signalrgb.com/devices/default/misc/monitor-led-strip.png"; }

/* global
layout:readonly
usbCorner:readonly
direction:readonly
topLeds:readonly
ledCountOverride:readonly
colorOrder:readonly
shutdownColor:readonly
LightingMode:readonly
forcedColor:readonly
stripBrightness:readonly
*/
export function ControllableParameters() {
	return [
		{ "property": "layout", "group": "lighting", "label": "Layout", description: "Line: the LEDs in a row. Monitor: a frame around the screen, so screen-ambient effects line up with the edges", "type": "combobox", "values": ["Line", "Monitor: left, top, right", "Monitor: all four sides"], "default": "Monitor: left, top, right" },
		{ "property": "usbCorner", "group": "lighting", "label": "USB End Corner", description: "Corner where the strip starts (the USB end), as seen from the FRONT of the screen", "type": "combobox", "values": ["Bottom left", "Bottom right", "Top left", "Top right"], "default": "Bottom left" },
		{ "property": "direction", "group": "lighting", "label": "Direction", description: "Which way the strip runs from the USB end, as seen from the front. Bottom left uses Clockwise and Bottom right uses Counter-clockwise for a left/top/right mount", "type": "combobox", "values": ["Clockwise", "Counter-clockwise"], "default": "Clockwise" },
		{ "property": "topLeds", "group": "lighting", "label": "LEDs on Top Edge", description: "LEDs along the top edge (and the bottom edge for all four sides). 0 picks a split for a 16:9 screen", "step": "1", "type": "number", "min": "0", "max": "250", "default": "0" },
		{ "property": "ledCountOverride", "group": "lighting", "label": "LED Count", description: "0 uses the count the controller reports", "step": "1", "type": "number", "min": "0", "max": "253", "default": "0" },
		{ "property": "stripBrightness", "group": "lighting", "label": "Strip Brightness", description: "The controller's own brightness in percent, applied on top of SignalRGB's colors. 0 leaves the controller's current setting alone", "step": "1", "type": "number", "min": "0", "max": "100", "default": "0" },
		{ "property": "colorOrder", "group": "lighting", "label": "Color Order", description: "Byte order the strip expects. RGB was confirmed on a 63-LED strip", "type": "combobox", "values": ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"], "default": "RGB" },
		{ "property": "shutdownColor", "group": "lighting", "label": "Shutdown Color", description: "This color is applied to the device when the System, or SignalRGB is shutting down", "min": "0", "max": "360", "type": "color", "default": "#000000" },
		{ "property": "LightingMode", "group": "lighting", "label": "Lighting Mode", description: "Determines where the device's RGB comes from. Canvas will pull from the active Effect, while Forced will override it to a specific color", "type": "combobox", "values": ["Canvas", "Forced"], "default": "Canvas" },
		{ "property": "forcedColor", "group": "lighting", "label": "Forced Color", description: "The color used when 'Forced' Lighting Mode is enabled", "min": "0", "max": "360", "type": "color", "default": "#009bde" },
	];
}

const SERIAL_OPTIONS = { baudRate: 115200, dataBits: 8, stopBits: "One", parity: "None" };
// The controller takes data at about 11.5 KB/s, so a full 63-LED frame (322 bytes) tops out near 35 fps.
const FRAME_RATE = 30;
// Firmware 1.0.2 and older has no SC frame: colors go in RB 0x86 chunks of 11 groups, 20 ms apart.
const RB_CHUNK = 55;
const KEEPALIVE_MS = 1000;
const ACT_READ_INFO = 0x82;
const ACT_SET_SECTION = 0x86;
// 0x88 keeps any value 0..255. The older setBrightness 0x87 drops 0xFE and 0xFF.
const ACT_SET_BRIGHTNESS = 0x88;
const DEFAULT_LEDS = 63;

let seq = 1;
let deviceLeds = DEFAULT_LEDS;
let useScFrames = true;
let ledCount = DEFAULT_LEDS;
let ledPositions = [];
let lastFrameKey = "";
let lastSendTime = 0;

export function Initialize() {
	if (!ensureSerialConnection()) {
		device.log("OpenDX: could not open the serial port. Is the OpenDX app or DX Light using it?");
		return false;
	}
	readDeviceInfo();
	applyStripBrightness();
	buildLayout();
	device.setFrameRateTarget(FRAME_RATE);
	return true;
}

export function Render() {
	if (!ensureSerialConnection()) {
		return;
	}
	sendColors();
}

export function Shutdown(SystemSuspending) {
	if (!Serial.isConnected()) {
		return;
	}
	lastFrameKey = "";
	sendColors(SystemSuspending ? "#000000" : shutdownColor);
	// Closing the port drops bytes that are still queued, so give the last frame time to go out.
	device.pause(100);
	Serial.disconnect();
}

export function onlayoutChanged() { buildLayout(); }
export function onusbCornerChanged() { buildLayout(); }
export function ondirectionChanged() { buildLayout(); }
export function ontopLedsChanged() { buildLayout(); }
export function onledCountOverrideChanged() { buildLayout(); }
export function onstripBrightnessChanged() { applyStripBrightness(); }

function ensureSerialConnection() {
	if (Serial.isConnected()) {
		return true;
	}
	Serial.disconnect();
	Serial.connect(SERIAL_OPTIONS);
	return Serial.isConnected();
}

// ---------- protocol ----------

function nextSeq() {
	seq = seq >= 254 ? 1 : seq + 1;
	return seq;
}

function sum8(bytes) {
	let sum = 0;
	for (const b of bytes) { sum += b; }
	return sum & 0xFF;
}

/** 'R' 'B' length seq action payload checksum */
function rbFrame(action, payload) {
	const frame = [0x52, 0x42, 6 + payload.length, nextSeq(), action, ...payload];
	frame.push(sum8(frame));
	return frame;
}

/** 'S' 'C' u16BE length, seq, 0x80, groups, checksum (firmware newer than 1.0.2) */
function scFrame(groups) {
	const length = 7 + groups.length;
	const frame = [0x53, 0x43, length >> 8, length & 0xFF, nextSeq(), 0x80, ...groups];
	frame.push(sum8(frame));
	return frame;
}

/** Colors (3 bytes per LED) to [start, r, g, b, end] groups, 1-based; runs of one color become one group. */
function toGroups(rgb, count) {
	const groups = [];
	let start = 0;
	for (let i = 1; i <= count; i++) {
		const same = i < count && rgb[i * 3] === rgb[start * 3] && rgb[i * 3 + 1] === rgb[start * 3 + 1] && rgb[i * 3 + 2] === rgb[start * 3 + 2];
		if (!same) {
			groups.push(start + 1, rgb[start * 3], rgb[start * 3 + 1], rgb[start * 3 + 2], i);
			start = i;
		}
	}
	return groups;
}

/** Asks the controller for its LED count and firmware; keeps the defaults when it does not answer. */
function readDeviceInfo() {
	const request = rbFrame(ACT_READ_INFO, []);
	Serial.read(256); // drop anything already waiting
	Serial.write(request);
	device.pause(300);
	const reply = Serial.read(256) ?? [];
	let info = null;
	for (let i = 0; i + 24 <= reply.length; i++) {
		if (reply[i] === 0x52 && reply[i + 1] === 0x42 && reply[i + 4] === ACT_READ_INFO) {
			info = reply.slice(i, i + 24);
			if (reply[i + 3] === request[3]) { break; }
		}
	}
	if (!info) {
		device.log("OpenDX: no device info reply, assuming " + DEFAULT_LEDS + " LEDs and SC frames");
		return;
	}
	if (info[11] > 0 && info[11] < 254) { deviceLeds = info[11]; }
	const firmware = info[21] * 10000 + info[22] * 100 + info[23];
	useScFrames = firmware > 10002;
	device.log(`OpenDX: ${deviceLeds} LEDs, firmware ${info[21]}.${info[22]}.${info[23]}, brightness ${info[20]}, ${useScFrames ? "SC" : "RB"} frames`);
}

/** Sets the controller's own brightness from the Strip Brightness setting; 0 leaves it as it is. */
function applyStripBrightness() {
	const percent = Number(stripBrightness);
	if (!(percent > 0) || !Serial.isConnected()) {
		return;
	}
	const value = Math.max(1, Math.min(255, Math.round(percent * 255 / 100)));
	Serial.write(rbFrame(ACT_SET_BRIGHTNESS, [value]));
	device.log(`OpenDX: strip brightness ${percent}% (${value})`);
}

// ---------- layout ----------

const CORNERS = { "Bottom left": "bl", "Bottom right": "br", "Top left": "tl", "Top right": "tr" };
// Order of the sides walking around the screen from each corner, seen from the front.
const SIDE_ORDER = {
	cw: { bl: ["left", "top", "right", "bottom"], tl: ["top", "right", "bottom", "left"], tr: ["right", "bottom", "left", "top"], br: ["bottom", "left", "top", "right"] },
	ccw: { bl: ["bottom", "right", "top", "left"], br: ["right", "top", "left", "bottom"], tr: ["top", "left", "bottom", "right"], tl: ["left", "bottom", "right", "top"] },
};

/** u in 0..1 along the walking direction -> normalized [x, y] on that edge (y grows downward). */
function sidePoint(side, dir, u) {
	if (dir === "cw") { return { left: [0, 1 - u], top: [u, 0], right: [1, u], bottom: [1 - u, 1] }[side]; }
	return { left: [0, u], top: [1 - u, 0], right: [1, 1 - u], bottom: [u, 1] }[side];
}

function sideCounts(count, allFour) {
	const aspect = 16 / 9;
	let top = Number(topLeds) | 0;
	if (allFour) {
		if (top <= 0) { top = Math.round((count * aspect) / (2 * (1 + aspect))); }
		top = Math.min(top, Math.floor(count / 2));
		const left = Math.floor((count - 2 * top) / 2);
		return { left, top, right: count - 2 * top - left, bottom: top };
	}
	if (top <= 0) { top = Math.round((count * aspect) / (aspect + 2)); }
	top = Math.min(top, count);
	const left = Math.floor((count - top) / 2);
	return { left, top, right: count - top - left, bottom: 0 };
}

function buildLayout() {
	const override = Number(ledCountOverride) | 0;
	ledCount = Math.max(1, Math.min(253, override > 0 ? override : deviceLeds));
	const names = [];
	ledPositions = [];

	if (layout === "Line") {
		for (let i = 0; i < ledCount; i++) {
			names.push("LED " + (i + 1));
			ledPositions.push([i, 0]);
		}
		device.setSize([ledCount, 1]);
	} else {
		const counts = sideCounts(ledCount, layout === "Monitor: all four sides");
		const dir = direction === "Counter-clockwise" ? "ccw" : "cw";
		const corner = CORNERS[usbCorner] ?? "bl";
		const width = Math.max(counts.top, counts.bottom) + 2;
		const height = Math.max(counts.left, counts.right) + 2;
		for (const side of SIDE_ORDER[dir][corner]) {
			const n = counts[side];
			for (let k = 0; k < n; k++) {
				const [x, y] = sidePoint(side, dir, (k + 0.5) / n);
				names.push("LED " + (names.length + 1));
				ledPositions.push([Math.round(x * (width - 1)), Math.round(y * (height - 1))]);
			}
		}
		device.setSize([width, height]);
	}
	device.setControllableLeds(names, ledPositions);
	lastFrameKey = "";
}

// ---------- output ----------

const ORDERS = { RGB: [0, 1, 2], RBG: [0, 2, 1], GRB: [1, 0, 2], GBR: [1, 2, 0], BRG: [2, 0, 1], BGR: [2, 1, 0] };

function hexToRgb(hex) {
	const v = parseInt(String(hex).replace("#", ""), 16) || 0;
	return [(v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF];
}

function sendColors(overrideColor) {
	const order = ORDERS[colorOrder] ?? ORDERS.RGB;
	const fixed = overrideColor ? hexToRgb(overrideColor) : LightingMode === "Forced" ? hexToRgb(forcedColor) : null;
	const rgb = new Array(ledCount * 3);
	for (let i = 0; i < ledCount; i++) {
		const c = fixed ?? device.color(ledPositions[i][0], ledPositions[i][1]);
		rgb[i * 3] = c[order[0]];
		rgb[i * 3 + 1] = c[order[1]];
		rgb[i * 3 + 2] = c[order[2]];
	}

	// Skip frames that did not change, but resend once a second as a keep-alive.
	const key = rgb.join(",");
	const now = Date.now();
	if (key === lastFrameKey && now - lastSendTime < KEEPALIVE_MS) {
		return;
	}
	lastFrameKey = key;
	lastSendTime = now;

	const groups = toGroups(rgb, ledCount);
	if (useScFrames) {
		Serial.write(scFrame(groups));
		return;
	}
	for (let i = 0; i < groups.length; i += RB_CHUNK) {
		Serial.write(rbFrame(ACT_SET_SECTION, groups.slice(i, i + RB_CHUNK)));
		if (i + RB_CHUNK < groups.length) { device.pause(20); }
	}
}
