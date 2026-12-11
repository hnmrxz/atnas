#!/usr/bin/env node
// Shared Chrome DevTools Protocol harness for the ATNAS browser gates.
//
// Why this module exists: there are now two gates that drive a real browser —
// `smoke-e2e.mjs` (does every page render?) and `smoke-interactions.mjs` (do the
// controls actually do something?). Duplicating the connection, evaluate,
// screenshot and input plumbing in both would mean two copies of the same 120
// lines, and the second copy is the one that drifts: a fix to the timeout or the
// Edge flags would land in one gate and not the other, and the delivery gate
// would keep passing on a path nobody exercises any more.
//
// Zero dependencies on purpose: Node 22+ ships `fetch` (to read
// /json/list) and a global `WebSocket` (the CDP transport). Edge is already a
// hard requirement of the delivery gate, so this adds no new prerequisite.
//
// Everything here is transport, not policy: what to assert, what to wait for
// and what counts as failure stay in the two gate scripts.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Default Chromium binary: the one every previous round deployed against. */
export const DEFAULT_EDGE =
	'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Parse `--name value` pairs. Same shape the existing gate used, kept here so
 * both scripts accept the same command line without a second parser.
 */
export function parseArgs(argv) {
	return Object.fromEntries(
		argv.slice(2).reduce((acc, cur, i, all) => {
			if (cur.startsWith('--')) acc.push([cur.slice(2), all[i + 1]]);
			return acc;
		}, [])
	);
}

/** A throwaway browser profile: no cookies or state survive the run. */
export function createProfile(prefix = 'atnas-e2e-') {
	return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * Launch headless Edge with a remote debugging port.
 *
 * `--ignore-certificate-errors` is not a convenience: the appliance serves a
 * self-signed certificate until TLS is configured, and a gate that only runs on
 * a properly-certificated box would not be run at all before the first deploy.
 *
 * The four backgrounding flags are determinism, not convenience. A page that
 * Chromium considers backgrounded or occluded has its animation frames,
 * timers and effects deferred: bits-ui's dialog focus/transition never runs (the
 * surface renders but ignores Escape) and polling timers stop. The desktop gate
 * observed exactly that — `document.visibilityState === 'hidden'`, `rAF` never
 * firing, dialogs that took seconds to close — while another headless browser
 * window was on the same desktop. These flags keep the gate's own page active so
 * a context switch elsewhere cannot turn into a product failure.
 *
 * `--disable-extensions` matters for the same reason: stock Edge loads several
 * component extensions, and any of their background pages can take tab
 * activation, which hides the gate's page (verified: activating a second tab
 * makes the page `hidden` and suspends its frames; `Page.bringToFront` brings it
 * back). A gate that measures rendering should not race the browser's own tabs.
 */
export function launchEdge({
	edge = DEFAULT_EDGE,
	port,
	profile,
	width = 1600,
	height = 1000
}) {
	return spawn(
		edge,
		[
			'--headless=new',
			'--disable-gpu',
			'--no-sandbox',
			'--hide-scrollbars',
			'--ignore-certificate-errors',
			'--no-first-run',
			'--disable-background-timer-throttling',
			'--disable-backgrounding-occluded-windows',
			'--disable-renderer-backgrounding',
			'--disable-features=CalculateNativeWinOcclusion',
			'--disable-extensions',
			'--disable-component-extensions-with-background-pages',
			`--user-data-dir=${profile}`,
			`--remote-debugging-port=${port}`,
			`--window-size=${width},${height}`,
			'about:blank'
		],
		{ stdio: 'ignore' }
	);
}

/** Wait for the page target the browser opened, then return its WebSocket URL. */
export async function targetUrl(port, { attempts = 100, intervalMs = 250 } = {}) {
	for (let i = 0; i < attempts; i++) {
		try {
			const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
			const page = list.find((t) => t.type === 'page');
			if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
		} catch {
			/* not up yet */
		}
		await sleep(intervalMs);
	}
	throw new Error('Edge remote debugging did not come up');
}

/**
 * Connect to the page target and return the session the gates talk to.
 *
 * The returned object is deliberately small and closed over its own `pending`
 * map: a gate cannot corrupt another gate's request bookkeeping, and `close()`
 * always leaves the browser process to the caller.
 */
export async function connectCdp({ port, out, timeoutMs = 30000, strictEval = false }) {
	if (out) mkdirSync(out, { recursive: true });

	let id = 0;
	const pending = new Map();
	const handlers = new Set();

	const ws = new WebSocket(await targetUrl(port));
	await new Promise((resolve, reject) => {
		ws.addEventListener('open', resolve, { once: true });
		ws.addEventListener('error', reject, { once: true });
	});

	ws.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.id && pending.has(message.id)) {
			const { resolve, reject } = pending.get(message.id);
			pending.delete(message.id);
			message.error ? reject(new Error(message.error.message)) : resolve(message.result);
		}
		// Every message reaches handlers, responses included: a gate that wants
		// CDP events (page errors, console calls) filters on `method` itself.
		for (const handler of handlers) handler(message);
	});

	const send = (method, params = {}) => {
		const messageId = ++id;
		ws.send(JSON.stringify({ id: messageId, method, params }));
		return new Promise((resolve, reject) => {
			pending.set(messageId, { resolve, reject });
			setTimeout(() => {
				if (pending.delete(messageId)) reject(new Error(`${method} timed out`));
			}, timeoutMs);
		});
	};

	const evalJs = async (expression) => {
		const result = await send('Runtime.evaluate', {
			expression,
			returnByValue: true,
			awaitPromise: true
		});
		// A rejected page promise (or a thrown expression) is an exception, not a
		// value. Returning `undefined` here would turn "the call failed" into "the
		// answer is undefined" — the silent-failure mode a test must never have.
		// The delivery gate predates this and opts out; the interaction gate runs
		// with strictEval so a broken page call is a failure, not a mystery.
		if (strictEval && result.exceptionDetails) {
			const detail =
				result.exceptionDetails.exception?.description ??
				result.exceptionDetails.text ??
				'page exception';
			throw new Error(`evaluating in the page threw: ${detail}`);
		}
		return result.result?.value;
	};

	const shot = async (name) => {
		if (!out) throw new Error('connectCdp({ out }) is required for screenshots');
		const captured = await send('Page.captureScreenshot', {
			format: 'png',
			captureBeyondViewport: false
		});
		writeFileSync(join(out, `${name}.png`), Buffer.from(captured.data, 'base64'));
	};

	return {
		ws,
		send,
		evalJs,
		shot,
		/** Register a CDP event listener; returns an unsubscribe function. */
		onEvent(handler) {
			handlers.add(handler);
			return () => handlers.delete(handler);
		},
		close() {
			try {
				ws.close();
			} catch {
				/* already gone */
			}
		}
	};
}

/** Kill the browser and remove its throwaway profile. Never throws. */
export async function closeEdge(edgeProcess, profile) {
	try {
		edgeProcess?.kill();
	} catch {
		/* already gone */
	}
	await sleep(400);
	if (profile) {
		try {
			rmSync(profile, { recursive: true, force: true });
		} catch {
			/* a locked file in a temp profile must not fail the gate */
		}
	}
}

// ── input ────────────────────────────────────────────────────────────────
//
// Real input, not `element.click()`. A DOM `.click()` proves that a listener is
// attached; it does not prove the element is reachable by a pointer, that a
// modal overlay is not in the way, or that a keyboard handler sees a key. The
// interactions gate exists to prove those, so it has to send the same events a
// user's mouse and keyboard send.

/** CDP modifier bitmask. */
export const MOD = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };

const NAMED_KEYS = {
	Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
	Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
	Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
	ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 },
	ArrowUp: { code: 'ArrowUp', windowsVirtualKeyCode: 38 },
	Home: { code: 'Home', windowsVirtualKeyCode: 36 },
	End: { code: 'End', windowsVirtualKeyCode: 35 },
	ContextMenu: { code: 'ContextMenu', windowsVirtualKeyCode: 93 },
	F10: { code: 'F10', windowsVirtualKeyCode: 121 },
	' ': { code: 'Space', windowsVirtualKeyCode: 32, text: ' ' }
};

/**
 * Press one non-text key. `modifiers` is a bitmask from `MOD`.
 *
 * Text-bearing keys (`Enter`) carry `text` on the keyDown event because
 * Chromium synthesizes the char event from it; without it, a form's implicit
 * submission and an Enter-activated handler both stay silent.
 */
export async function pressKey(session, key, { modifiers = 0 } = {}) {
	const named = NAMED_KEYS[key] ?? uppercaseKey(key);
	const base = {
		key,
		code: named.code,
		windowsVirtualKeyCode: named.windowsVirtualKeyCode,
		nativeVirtualKeyCode: named.windowsVirtualKeyCode,
		modifiers
	};
	await session.send('Input.dispatchKeyEvent', {
		type: named.text ? 'keyDown' : 'rawKeyDown',
		...base,
		...(named.text ? { text: named.text, unmodifiedText: named.text } : {})
	});
	await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

function uppercaseKey(key) {
	const upper = key.toUpperCase();
	return {
		code: /^[A-Z]$/.test(upper) ? `Key${upper}` : '',
		windowsVirtualKeyCode: upper.charCodeAt(0)
	};
}

/**
 * Type text into the focused element the way a keyboard would.
 *
 * Printable ASCII is sent as real key events with the character as `text`, so a
 * page handler that inspects `KeyboardEvent.key` (shortcut predicates do) sees
 * exactly what a user would produce. Everything else — Chinese, in this gate —
 * has no key on a US layout to press; the CDP `Input.insertText` call is the
 * browser's own "input method committed this string" path, and it is the only
 * honest way to enter it. Both routes end in a trusted `input` event, so the
 * page's own handler runs either way; the caller still asserts the resulting
 * value, which is what makes the distinction harmless.
 */
export async function typeText(session, text) {
	for (const char of [...text]) {
		if (/^[\x20-\x7e]$/.test(char)) {
			const upper = char.toUpperCase();
			const isLetter = /^[A-Z]$/.test(upper);
			const vk = isLetter ? upper.charCodeAt(0) : char.charCodeAt(0);
			await session.send('Input.dispatchKeyEvent', {
				type: 'keyDown',
				key: char,
				code: isLetter ? `Key${upper}` : '',
				windowsVirtualKeyCode: vk,
				nativeVirtualKeyCode: vk,
				text: char,
				unmodifiedText: char
			});
			await session.send('Input.dispatchKeyEvent', {
				type: 'keyUp',
				key: char,
				code: isLetter ? `Key${upper}` : '',
				windowsVirtualKeyCode: vk,
				nativeVirtualKeyCode: vk
			});
		} else {
			await session.send('Input.insertText', { text: char });
		}
	}
}

/**
 * Click at viewport coordinates with a real pointer.
 *
 * `button: 'right'` sends the press that Chromium turns into a `contextmenu`
 * event; a synthetic `dispatchEvent(new MouseEvent('contextmenu'))` would skip
 * that translation and prove nothing about whether a user can reach the row.
 */
export async function mouseClick(session, x, y, { button = 'left', clickCount = 1 } = {}) {
	const buttons = button === 'right' ? 2 : 1;
	const base = {
		x: Math.round(x),
		y: Math.round(y),
		button,
		buttons,
		clickCount,
		pointerType: 'mouse'
	};
	await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: base.x, y: base.y });
	await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
	await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
}

/**
 * Double-click at viewport coordinates with a real pointer.
 *
 * A window manager that maximizes on a double click listens for `dblclick`, which
 * Chromium only synthesizes when the SECOND press carries `clickCount: 2` at the
 * same position as the first. Sending two independent clicks (`clickCount: 1`
 * twice) produces two `click` events and NO `dblclick`, so a gate built that way
 * would report "double click does nothing" for a correct implementation. This is
 * the browser's own gesture, delivered through the same input pipeline as
 * `mouseClick` — not `dispatchEvent(new MouseEvent('dblclick'))`, which skips hit
 * testing entirely.
 */
export async function mouseDoubleClick(session, x, y, { delayMs = 40 } = {}) {
	await mouseClick(session, x, y, { clickCount: 1 });
	if (delayMs > 0) await sleep(delayMs);
	await mouseClick(session, x, y, { clickCount: 2 });
}

/**
 * Move the pointer to viewport coordinates with no button held.
 *
 * Hover assertions need a real `mouseMoved`: a page that reveals a control on
 * `pointerenter`/`mousemove` will never show it to a test that only reads the
 * DOM, and a synthetic `MouseEvent` skips Chromium's hit testing (so it cannot
 * prove the point is not covered by an overlay either).
 */
export async function mouseMove(session, x, y) {
	const point = { x: Math.round(x), y: Math.round(y), pointerType: 'mouse' };
	await session.send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		button: 'none',
		buttons: 0,
		...point
	});
	return point;
}

/**
 * Drag a real pointer: mousePressed -> `steps` mouseMoved -> mouseReleased.
 *
 * Why this exists: `mouseClick` cannot prove a move or a resize. A drag is not
 * a click at the destination — the page's own pointermove handler only runs
 * for pointer moves made *between* a press and a release, so a test that sends
 * press+moved+release in one batch can pass on an element that only reacts to
 * the release. And Chromium coalesces synthesized moves into one frame: with
 * no delay, eight `dispatchMouseEvent` calls can arrive as a single
 * `pointermove`, which a handler that samples "the last position" never
 * distinguishes from a teleport. The small delay per step deliberately yields
 * the event loop so each move is delivered as its own pointer event.
 *
 * The press is preceded by one hover move so handlers that arm themselves on
 * `pointerover`/`pointerenter` (drag handles usually do) see a real pointer
 * before the button goes down.
 *
 * `button: 'right'` is accepted for completeness (a right-button drag is a
 * menu gesture on some surfaces); callers that only need a left drag should
 * omit it.
 */
export async function mouseDrag(
	session,
	from,
	to,
	{ steps = 8, button = 'left', stepDelayMs = 16, settleMs = 0 } = {}
) {
	const start = { x: Math.round(from.x), y: Math.round(from.y) };
	const end = { x: Math.round(to.x), y: Math.round(to.y) };
	const stepsToSend = Math.max(1, Math.round(steps));
	const buttons = button === 'right' ? 2 : 1;
	const base = { button, buttons, clickCount: 1, pointerType: 'mouse' };

	await session.send('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		...start,
		pointerType: 'mouse'
	});
	await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, ...base });
	for (let step = 1; step <= stepsToSend; step++) {
		const progress = step / stepsToSend;
		await session.send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x: Math.round(start.x + (end.x - start.x) * progress),
			y: Math.round(start.y + (end.y - start.y) * progress),
			button,
			buttons,
			pointerType: 'mouse'
		});
		if (stepDelayMs > 0) await sleep(stepDelayMs);
	}
	await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, ...base });
	if (settleMs > 0) await sleep(settleMs);
	return { from: start, to: end, steps: stepsToSend };
}

/**
 * Force an exact viewport for the next measurements.
 *
 * `--window-size` is a WINDOW size, not a viewport: at `--window-size=1440,1000`
 * the document reports `innerWidth === 1414` on this platform, so a gate that
 * asserted "no horizontal overflow at 1440" against the launch flag would be
 * measuring 1414 and quietly using the wrong budget. The desktop gate needs three
 * exact widths (1440 / 820 / 375), so it overrides the metrics and reads
 * `innerWidth` back to prove the override took effect.
 */
export async function setViewport(session, { width, height = 900, deviceScaleFactor = 1, mobile = false } = {}) {
	await session.send('Emulation.setDeviceMetricsOverride', {
		width: Math.round(width),
		height: Math.round(height),
		deviceScaleFactor,
		mobile,
		screenWidth: Math.round(width),
		screenHeight: Math.round(height)
	});
}

/** Drop a `setViewport` override (back to the browser window's own size). */
export async function clearViewport(session) {
	try {
		await session.send('Emulation.clearDeviceMetricsOverride');
	} catch {
		/* a session that is already gone must not fail the gate */
	}
}

/**
 * Record the tab's own network activity: HTTP requests AND WebSocket frames.
 *
 * Why both: the appliance's hosted pages poll over JSON-RPC on the `/ws` socket,
 * not over `fetch`, so counting only `Network.requestWillBeSent` would see one
 * handshake and conclude "nothing polls" — the opposite of the truth. A polling
 * RPC is one `webSocketFrameSent` whose payload names the method
 * (`{"jsonrpc":"2.0","id":7,"method":"apps.stats",...}`), which is what
 * `rpcMethods()`/`rpcSent()` count.
 *
 * The recorder is passive: it never sends anything, and `stop()` removes the
 * listener so a later navigation does not keep filling the arrays.
 */
export async function startNetworkRecorder(session) {
	const http = [];
	const wsSent = [];
	const wsRecv = [];
	await session.send('Network.enable');
	const off = session.onEvent((message) => {
		if (message.method === 'Network.requestWillBeSent') {
			http.push({
				url: message.params?.request?.url ?? '',
				type: message.params?.type ?? '',
				ts: message.params?.timestamp ?? 0
			});
		} else if (message.method === 'Network.webSocketFrameSent') {
			wsSent.push({
				data: message.params?.response?.payloadData ?? '',
				ts: message.params?.timestamp ?? 0
			});
		} else if (message.method === 'Network.webSocketFrameReceived') {
			wsRecv.push({
				data: message.params?.response?.payloadData ?? '',
				ts: message.params?.timestamp ?? 0
			});
		}
	});
	return {
		http,
		wsSent,
		wsRecv,
		reset() {
			http.length = 0;
			wsSent.length = 0;
			wsRecv.length = 0;
		},
		/** HTTP requests whose URL matches `pattern`. */
		httpMatching(pattern) {
			return http.filter((row) => pattern.test(row.url));
		},
		/** Count of outbound RPC frames naming `method` (a polling call is one). */
		rpcSent(method) {
			return wsSent.filter((frame) => frame.data.includes(`"method":"${method}"`)).length;
		},
		/** Every RPC method seen outbound, with its count. */
		rpcMethods() {
			const counts = {};
			for (const frame of wsSent) {
				const match = /"method"\s*:\s*"([^"]+)"/.exec(frame.data);
				if (match) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
			}
			return counts;
		},
		stop() {
			off();
		}
	};
}

/**
 * Poll an expression in the page until it is truthy.
 *
 * This is the anti-flake primitive: every wait in the interactions gate is a
 * condition on observable state (an element exists, the URL changed, a toast
 * text appeared), never a fixed sleep. A timeout throws with the last value the
 * condition produced, so a failure says what the page was actually showing
 * instead of "timed out".
 */
export async function waitFor(session, expression, { timeoutMs = 8000, intervalMs = 100 } = {}) {
	const started = Date.now();
	let last;
	let lastError = null;
	for (;;) {
		try {
			last = await session.evalJs(expression);
			lastError = null;
		} catch (error) {
			// A destroyed execution context (a navigation in flight) means "not yet",
			// never "yes": returning the error text as the value made every wait that
			// spans a navigation resolve against the document being replaced. Keep
			// polling, and report the error only if it outlasts the timeout.
			last = null;
			lastError = error.message;
		}
		if (last) return last;
		if (Date.now() - started > timeoutMs) {
			throw new Error(
				`waitFor timed out after ${timeoutMs}ms: ${expression} (last: ${JSON.stringify(last)})` +
					`${lastError ? ` [last eval error: ${lastError}]` : ''}`
			);
		}
		await sleep(intervalMs);
	}
}
