#!/usr/bin/env node
// ATNAS desktop acceptance gate — the third browser gate (DESKTOP.md §5, phase R1).
//
// Why this exists: the R1 review is explicit that **vitest is Node with no DOM**.
// `appRegistry.test.ts` can prove that the dock's item list is *derived* from
// `resolveNavigation()` and that `canOpenDesktopPage()` denies an unknown role —
// as pure functions. It cannot prove that the rendered dock matches that list,
// that a click opens a window, that the focused window is the one on screen, or
// that Escape is consumed by the top surface. Those only exist in a browser, so
// this script drives one through the same CDP input pipeline as
// `smoke-interactions.mjs` (`Input.dispatchMouseEvent` / `dispatchKeyEvent`),
// never `element.click()`.
//
// What it asserts (results, not the presence of controls):
//
//   - `dock`            the items shown to a role are exactly that role's
//                       navigation pages that R1 can window — and no admin-only
//                       page exists anywhere in the desktop for a readonly login
//                       (the review's blocker E1);
//   - `window-open`     two dock clicks mount two windows, each with the hosted
//                       page's own content, and exactly one is topmost/active;
//   - `window-focus`    raising the covered window moves the topmost marker, the
//                       active flag and the taskbar's `aria-pressed`;
//   - `window-close`    closing one window removes it everywhere and leaves the
//                       other usable (its manager can still open a new window);
//   - `escape-ladder`   one Escape is consumed by the palette above the window;
//                       the second-closes-the-window half is R0/R2 work and the
//                       flow is SKIPPED with that reason (never silently green);
//   - `readonly-denial` a readonly login cannot open the admin-only `logs` page
//                       through any surface the UI exposes: dock, launcher,
//                       palette, deep link (`?app=`) or direct route;
//   - `no-poll-multiplication`
//                       minimize unmounts the hosted page (a real suspend, not a
//                       CSS hide); the two-window polling comparison the review
//                       asks for is impossible in R1 (one window per page) and
//                       the hosted pages do not consume the documented
//                       `active` context yet, so that half is SKIPPED;
//   - `cleanliness`     the gate closes every window it opened, deletes the
//                       readonly probe account, revokes the extra login sessions
//                       it minted, and asserts the box is back at baseline.
//
// ## Contract under test
//
// Read from the R1 implementation on `main` (not assumed). `/desktop` is additive
// — it does not replace the sidebar shell, which keeps the other two gates green.
//
//   desktop root     `[data-desktop-root]`
//   dock             `<nav data-desktop-dock>`; one
//                    `<button data-desktop-app="<pageId>">` per item
//   icon grid        the same `[data-desktop-app]` buttons outside the dock
//   launcher         `[data-desktop-launcher]` (opened by
//                    `[data-desktop-launcher-trigger]`), same buttons
//   window           `<div role="region" aria-label="<title>" data-window-id="dw:<pageId>"
//                       data-window-page="<pageId>" data-window-state="open|minimized"
//                       data-window-active="true|false" data-window-z="<stack index>">`
//                    hosted page inside `[data-window-body]` (no nested `<main>`)
//   title bar        `[data-window-titlebar]`, title in `[data-window-title]`,
//                    controls `[data-window-action="minimize"|"close"]` with
//                    accessible names "Minimize <title>" / "Close <title>"
//   taskbar          `<div data-desktop-taskbar role="group">`; per window
//                    `<button data-taskbar-window="dw:<pageId>"
//                       data-window-state="open|minimized" aria-pressed="...">`
//                    plus `[data-desktop-close-all]`
//   focus/raise      there is no per-window `z-index` in R1 (R0 moved the scale to
//                    `--z-window`; every frame shares one class). Stacking between
//                    windows IS DOM order inside one layer: the LAST
//                    `[data-window-id]` is the top window, exactly one carries
//                    `data-window-active="true"`, and `data-window-z` rises with
//                    the stack position (diagnostic, not a CSS z-index).
//   Escape           NOT implemented for windows in R1: the window manager
//                    registers no surface on the dismiss stack, and the shell's
//                    single document listener therefore has no window to close.
//                    The palette above a window IS on the stack (R0), so the
//                    "one Escape closes only the top surface" half is real.
//
// Divergences from the review's sketch are reported by the run, not hidden:
//
//   - The dock is a PINNED subset (the four pages R1 can host in a window), not
//     "every page the session may see". R1 only window-hosts dashboard,
//     filesystems, alerts and logs; Files/Apps/Settings are R2 (DESKTOP.md §4.6
//     deep links live in their pages). The gate therefore asserts
//     `dock === navigation ∩ windowable pages`, and the launcher's "All pages"
//     link is what leads to the other routes. The E1 property — no admin-only
//     entry for a readonly login — is asserted against every desktop surface.
//   - The hosted pages have no `<h1>` (the shell prints the page title in the top
//     bar, outside `main`). The window's accessible name carries the page title;
//     page *content* is asserted with a per-page marker captured from the same
//     page rendered directly at its own route (a filesystem name, an alert rule
//     row, the unit list the logs page loaded, the dashboard's widget grid).
//   - R1 windows are maximized route hosts: no move, no resize. A lower window is
//     therefore fully covered, so "click the obscured window's title bar" is not
//     physically reachable; the taskbar button is the raise mechanism (the
//     implementation says so) and is what this gate drives. The drag helper is
//     exercised against the top title bar to prove R1 ships no geometry (the
//     window moves zero pixels) and that real pointer-move events are delivered.
//
// ## Degrading honestly
//
// The desktop is being built in parallel with this gate, so `/desktop` may be
// absent from the deployed build. When a flow cannot run its feature it prints
// `SKIP not implemented yet: <selector/behaviour> (<why>)` and is counted as
// SKIPPED — not passed, not failed. A flow that runs and fails exits non-zero.
//
// ## Cleanliness
//
// The gate records the baseline (users, sessions, browser locale/theme, window
// storage) before it changes anything. It creates one `readonly` probe account
// (deleted in `cleanliness`; `auth.delete_user` also revokes that user's
// sessions) unless `--readonly-user` names an existing one, and it tracks every
// login session it mints from the `/api/login` response token so it can revoke
// them by their public id (`system.sessions.revoke`) — the shell's own session is
// signed out at the end. It also closes every window it opened and clears the
// persisted window set, then reloads `/desktop` to prove nothing comes back.
//
// Usage:
//   node atnas/scripts/smoke-desktop.mjs --base https://<host> --password <pw>
//        [--readonly-user name --readonly-password pw] [--out dir] [--only flow]
//
// Exit code 0 = every flow passed or skipped; non-zero = at least one flow failed.

import { join } from 'node:path';

import {
	DEFAULT_EDGE,
	MOD,
	closeEdge,
	connectCdp,
	createProfile,
	launchEdge,
	mouseClick,
	mouseDrag,
	mouseMove,
	parseArgs,
	pressKey,
	waitFor
} from './lib/cdp.mjs';

const args = parseArgs(process.argv);
const BASE = args.base;
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const OUT = args.out ?? join(process.cwd(), 'reports', 'desktop');
const EDGE = args.edge ?? DEFAULT_EDGE;
const PORT = Number(args.port ?? 9339);
const ONLY = args.only ? args.only.split(',').map((s) => s.trim()) : null;

if (!BASE || !PASSWORD) {
	console.error(
		'usage: smoke-desktop.mjs --base <url> --password <pw> ' +
			'[--readonly-user name --readonly-password pw] [--out dir] [--only flow]'
	);
	process.exit(2);
}

const js = (value) => JSON.stringify(value);

/**
 * Wrap a CSS selector in the page expression that `elementCenter`/`click`
 * evaluate. Passing a bare selector to `click()` would be parsed as a JS
 * expression and throw (`[data-x]` is `data - x`), which is exactly the kind of
 * silent harness mistake the browser gate exists to avoid.
 */
const q = (selector) => `document.querySelector(${js(selector)})`;

// ── the contract this gate drives (read from webui/src/lib/... on main) ──
const S = {
	root: '[data-desktop-root]',
	dock: '[data-desktop-dock]',
	dockItem: '[data-desktop-dock] [data-desktop-app]',
	gridItem: '[data-desktop-app]',
	launcher: '[data-desktop-launcher]',
	launcherTrigger: '[data-desktop-launcher-trigger]',
	windows: '[data-desktop-windows]',
	window: '[data-window-id]',
	windowBody: '[data-window-body]',
	titlebar: '[data-window-titlebar]',
	title: '[data-window-title]',
	close: '[data-window-action="close"]',
	minimize: '[data-window-action="minimize"]',
	taskbar: '[data-desktop-taskbar]',
	taskbarItem: '[data-taskbar-window]',
	closeAll: '[data-desktop-close-all]',
	windowStorageKey: 'nasty:desktop_windows:v1'
};

/** The page ids R1 can host in a window, in navigation order (appRegistry.ts). */
const WINDOWABLE = ['dashboard', 'filesystems', 'alerts', 'logs'];
const ROUTE_FOR = {
	dashboard: '/',
	filesystems: '/filesystems',
	alerts: '/alerts',
	logs: '/logs',
	settings: '/settings',
	users: '/users',
	terminal: '/terminal',
	welcome: '/welcome'
};
/** Pages whose policy is minRole admin (permissions.ts PAGE_POLICY). */
const ADMIN_ONLY_PAGES = ['logs', 'settings', 'terminal', 'users', 'welcome'];

const PALETTE_DIALOG = `document.querySelector('[role="dialog"][aria-modal="true"]')`;
const PALETTE_INPUT = `document.querySelector('input[role="combobox"]')`;

const probeName = `atnas-desktop-gate-ro-${Date.now()}`;
const probePassword = `Gate-${Date.now().toString(36)}-9`;

// ── flow bookkeeping (same shape as the interaction gate) ────────────────

const flows = [];

function newFlow(name, title) {
	const flow = {
		name,
		title,
		passes: 0,
		failures: [],
		notes: [],
		skipped: null,
		check(description, ok, detail) {
			if (ok) {
				flow.passes++;
				console.log(`    ok   ${description}`);
			} else {
				const message = `${description}${detail ? ` -> ${detail}` : ''}`;
				flow.failures.push(message);
				console.log(`    FAIL ${message}`);
			}
			return ok;
		},
		note(text) {
			flow.notes.push(text);
			console.log(`    note ${text}`);
		},
		skip(reason) {
			flow.skipped = reason;
			console.log(`    SKIP ${reason}`);
		}
	};
	flows.push(flow);
	return flow;
}

/**
 * Run one flow under its own try/catch, and screenshot its final state.
 *
 * `cleanliness` is exempt from `--only`: a debugging run must still undo what it
 * changed. A harness error is recorded as a failure of that flow (not of the
 * run), so a later flow — and cleanliness — still executes.
 */
async function runFlow(name, title, body) {
	const flow = newFlow(name, title);
	if (ONLY && !ONLY.includes(name) && name !== 'cleanliness') {
		flow.skip('not selected by --only');
		return flow;
	}
	try {
		await body(flow);
	} catch (error) {
		flow.check('the flow ran to completion without a harness error', false, error.message);
		try {
			await session.shot(`desktop-${name}-failed`);
		} catch {
			/* screenshot is evidence, not an assertion */
		}
	}
	try {
		await session.shot(`desktop-${name}`);
	} catch {
		/* the page may be gone after the final logout */
	}
	return flow;
}

// ── in-page helpers ──────────────────────────────────────────────────────

/** Run a `fetch` from the page (session cookie included) and return status+JSON. */
async function api(session, method, path, body) {
	const init = { method, credentials: 'same-origin' };
	if (body !== undefined) {
		init.headers = { 'Content-Type': 'application/json' };
		init.body = JSON.stringify(body);
	}
	const raw = await session.evalJs(`(async () => {
		try {
			const response = await fetch(${js(path)}, ${js(init)});
			let data = null;
			try { data = await response.json(); } catch { /* no body */ }
			return JSON.stringify({ status: response.status, data });
		} catch (error) {
			return JSON.stringify({ status: 0, data: { error: String(error) } });
		}
	})()`);
	return JSON.parse(raw);
}

/**
 * JSON-RPC over the engine's WebSocket, called from inside the page.
 *
 * The users/sessions documents have no REST surface (`/api/users` is a 404);
 * they are WebSocket JSON-RPC only, and the handshake authenticates with the
 * HttpOnly session cookie the browser attaches for us.
 *
 * The socket is built fresh in every call — never installed on `window` — because
 * the gate navigates between flows and a navigation destroys page state.
 */
function rpcExpression(method, params) {
	return `new Promise((resolve, reject) => {
		const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
		const timer = setTimeout(() => { try { socket.close(); } catch {} reject(new Error('rpc timeout: ' + ${js(method)})); }, 20000);
		socket.onerror = () => { clearTimeout(timer); reject(new Error('rpc socket error: ' + ${js(method)})); };
		socket.onmessage = (event) => {
			let message;
			try { message = JSON.parse(event.data); } catch { return; }
			if (message.authenticated) {
				socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: ${js(method)}, params: ${params === undefined ? 'undefined' : js(params)} }));
				return;
			}
			if (message.error && message.id === undefined) {
				clearTimeout(timer); try { socket.close(); } catch {}
				reject(new Error(String(message.error)));
				return;
			}
			if (message.id === 1) {
				clearTimeout(timer); try { socket.close(); } catch {}
				message.error ? reject(new Error(message.error.message || JSON.stringify(message.error))) : resolve(message.result);
			}
		};
	})`;
}

async function rpc(session, method, params) {
	return session.evalJs(rpcExpression(method, params));
}

/** Try an RPC: `{ok, value, error}` instead of throwing, for optional probes. */
async function rpcTry(session, method, params) {
	try {
		return { ok: true, value: await rpc(session, method, params) };
	} catch (error) {
		return { ok: false, error: error.message };
	}
}

/** Centre point of the first element matching `expression`, or null. */
async function elementCenter(session, expression) {
	const raw = await session.evalJs(`(() => {
		const element = (${expression});
		if (!element) return 'null';
		let rect = element.getBoundingClientRect();
		if (rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth) {
			element.scrollIntoView({ block: 'center', inline: 'center' });
			rect = element.getBoundingClientRect();
		}
		return JSON.stringify({
			x: rect.x + rect.width / 2,
			y: rect.y + rect.height / 2,
			width: rect.width,
			height: rect.height,
			inViewport: rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth
		});
	})()`);
	const rect = JSON.parse(raw);
	if (!rect || rect.width <= 0 || rect.height <= 0 || !rect.inViewport) return null;
	return rect;
}

/** Real pointer click on an element; throws with `label` when unreachable. */
async function click(session, expression, label, { button = 'left' } = {}) {
	const rect = await elementCenter(session, expression);
	if (!rect) throw new Error(`cannot click ${label}: not visible in the viewport`);
	await mouseClick(session, rect.x, rect.y, { button });
	return rect;
}

async function navigate(session, path) {
	await session.send('Page.navigate', { url: `${BASE}${path}` });
}

/** Log in through the app's own endpoint; returns status and the session token. */
async function loginAs(session, username, password) {
	const raw = await session.evalJs(`(async () => {
		try {
			const response = await fetch('/api/login', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ username: ${js(username)}, password: ${js(password)} })
			});
			let data = null;
			try { data = await response.json(); } catch { /* no body */ }
			return JSON.stringify({ status: response.status, token: data?.token ?? null });
		} catch (error) {
			return JSON.stringify({ status: 0, token: null, error: String(error) });
		}
	})()`);
	return JSON.parse(raw);
}

async function logout(session) {
	const raw = await session.evalJs(`fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
		.then((r) => r.status).catch(() => 0)`);
	return raw;
}

/** `sha256:<hex>` of a session token — the public id used by system.sessions.*. */
async function sessionIdFor(token) {
	if (!token) return null;
	const { createHash } = await import('node:crypto');
	return `sha256:${createHash('sha256').update(token).digest('hex')}`;
}

/**
 * A compact snapshot of everything the desktop renders.
 *
 * One evaluation per assertion group instead of a dozen: every round trip is a
 * chance for the page to change between reads, and a snapshot lets the check
 * compare fields that must agree (the active flag vs the taskbar marker).
 */
async function snapshot(session) {
	const raw = await session.evalJs(`(() => {
		const S = ${js(S)};
		const label = (el) => ((el.getAttribute('aria-label') || el.textContent || '') + '').trim();
		const rect = (el) => {
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const item = (el) => ({
			id: el.getAttribute('data-desktop-app'),
			label: label(el),
			tag: el.tagName,
			rect: rect(el)
		});
		const dock = document.querySelector(S.dock);
		const dockItems = dock ? [...dock.querySelectorAll('[data-desktop-app]')].map(item) : [];
		const launcher = document.querySelector(S.launcher);
		const launcherItems = launcher ? [...launcher.querySelectorAll('[data-desktop-app]')].map(item) : [];
		const gridItems = [...document.querySelectorAll('[data-desktop-app]')]
			.filter((el) => !el.closest(S.dock) && !el.closest(S.launcher))
			.map(item);
		const windows = [...document.querySelectorAll(S.window)].map((el, index) => {
			const body = el.querySelector(S.windowBody);
			const titlebar = el.querySelector(S.titlebar);
			const title = el.querySelector(S.title);
			const closeControl = el.querySelector('[data-window-action="close"]');
			const minimizeControl = el.querySelector('[data-window-action="minimize"]');
			return {
				id: el.getAttribute('data-window-id'),
				page: el.getAttribute('data-window-page'),
				role: el.getAttribute('role'),
				name: (el.getAttribute('aria-label') || '').trim(),
				active: el.getAttribute('data-window-active') === 'true',
				state: el.getAttribute('data-window-state'),
				z: Number(el.getAttribute('data-window-z')),
				index,
				rect: rect(el),
				title: title ? title.textContent.trim() : null,
				hasTitlebar: !!titlebar,
				hasBody: !!body,
				h1: body ? [...body.querySelectorAll('h1')].map((n) => n.textContent.trim()).filter(Boolean) : [],
				closeName: closeControl ? label(closeControl) : null,
				minimizeName: minimizeControl ? label(minimizeControl) : null
			};
		});
		const taskbar = [...document.querySelectorAll(S.taskbarItem)].map((el) => ({
			id: el.getAttribute('data-taskbar-window'),
			state: el.getAttribute('data-window-state'),
			pressed: el.getAttribute('aria-pressed') === 'true',
			label: label(el),
			rect: rect(el)
		}));
		return JSON.stringify({
			path: location.pathname,
			search: location.search,
			mainH1: document.querySelector('main h1')?.textContent.trim() ?? null,
			hasDock: !!dock,
			dockItems,
			gridItems,
			hasLauncher: !!launcher,
			launcherItems,
			hasTaskbar: !!document.querySelector(S.taskbar),
			taskbar,
			windows,
			paletteOpen: !!document.querySelector('[role="dialog"][aria-modal="true"]'),
			windowStorage: (() => { try { return localStorage.getItem(S.windowStorageKey); } catch { return 'unreadable'; } })(),
			lang: document.documentElement.lang
		});
	})()`);
	return JSON.parse(raw);
}

// ── desktop helpers ──────────────────────────────────────────────────────

/**
 * Does `/desktop` exist on this build, and can the current role see an app?
 *
 * A missing route is the honest SKIP: the deployed build may predate the desktop.
 * A route that renders a dock but no app for an authenticated admin is NOT a
 * skip — it is a broken desktop and the flow fails.
 */
async function ensureDesktop(session) {
	await navigate(session, '/desktop');
	const observed = await waitFor(
		session,
		`(() => {
			if (document.querySelector('[data-desktop-dock]')) return 'dock';
			const h1 = document.querySelector('main h1');
			if (h1 && h1.textContent.trim() === '404') return '404';
			return '';
		})()`,
		{ timeoutMs: 20000, intervalMs: 150 }
	).catch(() => 'timeout');

	if (observed === '404') {
		return {
			ok: false,
			reason: 'not implemented yet: [data-desktop-dock] (/desktop renders the 404 page; this build predates the desktop route)'
		};
	}
	if (observed !== 'dock') {
		return {
			ok: false,
			reason: 'not implemented yet: [data-desktop-dock] (no dock appeared on /desktop within 20s)'
		};
	}

	// Wait for the role-gated items (the server-rendered dock is empty until the
	// session's navigation context is available).
	const itemCount = await waitFor(session, `document.querySelectorAll(${js(S.dockItem)}).length`, {
		timeoutMs: 20000,
		intervalMs: 150
	}).catch(() => 0);

	await closeAllWindows(session);
	return { ok: true, itemCount: Number(itemCount) || 0 };
}

/** Close every window (and clear the persisted set) if any survived a reload. */
async function closeAllWindows(session) {
	const open = await session.evalJs(
		`document.querySelectorAll(${js(S.window)}).length + document.querySelectorAll(${js(S.taskbarItem)}).length`
	);
	if (!open) return;

	// `[data-desktop-close-all]` exists only while a window does, and it clears the
	// persisted set too — that is why reloading /desktop afterwards shows an empty
	// desktop instead of restoring what the previous flow left behind.
	if (await session.evalJs(`!!document.querySelector(${js(S.closeAll)})`)) {
		await click(session, q(S.closeAll), 'the close-all taskbar button');
	} else {
		// Fallback: one close control at a time (the close-all button may be
		// scrolled out of view on a short viewport).
		for (let guard = 0; guard < 8; guard++) {
			const remaining = await session.evalJs(
				`document.querySelectorAll(${js(S.window)}).length`
			);
			if (!remaining) break;
			const closed = await session
				.evalJs(`(() => {
					const control = document.querySelector(${js(S.window)} + ' ' + ${js(S.close)});
					if (!control) return false;
					const r = control.getBoundingClientRect();
					return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
				})()`)
				.then((raw) => (raw ? JSON.parse(raw) : null));
			if (!closed) break;
			await mouseClick(session, closed.x, closed.y);
			await waitFor(session, `document.querySelectorAll(${js(S.window)}).length < ${remaining}`, {
				timeoutMs: 3000
			}).catch(() => {});
		}
	}
	await waitFor(
		session,
		`document.querySelectorAll(${js(S.window)}).length === 0 && document.querySelectorAll(${js(S.taskbarItem)}).length === 0`,
		{ timeoutMs: 6000 }
	).catch(() => {});
}

/** Navigate to /desktop and start from an empty stack. */
async function resetDesktop(session) {
	const ready = await ensureDesktop(session);
	return ready;
}

/**
 * Open the window for `pageId` by clicking its dock item.
 *
 * The first click after a cold load can land before Svelte binds the delegated
 * click handler (the same cold-start race the interaction gate documents), so the
 * *open* is retried a bounded number of times and the attempt count is reported.
 * The assertion itself never retries.
 */
async function openApp(session, pageId, flow) {
	const windowFor = `document.querySelector('[data-window-page="${pageId}"]')`;
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (await session.evalJs(`!!${windowFor}`)) return attempt;
		await click(session, q(`${S.dock} [data-desktop-app="${pageId}"]`), `the dock item "${pageId}"`);
		try {
			await waitFor(session, `!!${windowFor}`, { timeoutMs: 3000, intervalMs: 80 });
			return attempt;
		} catch {
			/* not routed yet: try again */
		}
	}
	throw new Error(`clicking the dock item "${pageId}" did not open a window`);
}

/** Wait until the hosted page has painted its content marker (or time out). */
async function waitForContent(session, pageId, marker, timeoutMs = 20000) {
	return waitFor(
		session,
		`(() => {
			const body = document.querySelector('[data-window-page="${pageId}"] ${S.windowBody}');
			if (!body) return false;
			if (!${js(marker)}) return body.innerText.trim().length > 40;
			${marker}
		})()`,
		{ timeoutMs, intervalMs: 150 }
	)
		.then(() => true)
		.catch(() => false);
}

/** Click a window's title bar at a point the window actually owns, or null. */
async function ownedTitleBarPoint(session, pageId) {
	const raw = await session.evalJs(`(() => {
		const windowEl = document.querySelector('[data-window-page="${pageId}"]');
		const bar = windowEl?.querySelector(${js(S.titlebar)});
		if (!bar) return 'null';
		const r = bar.getBoundingClientRect();
		// The lower window is fully covered by the maximized top one, so most of
		// these points hit the top window; scan for one that still belongs to this
		// frame. Returning null is a real answer: the taskbar is then the only
		// pointer path, which is what R1 documents.
		for (const fy of [0.25, 0.5, 0.75]) {
			for (const fx of [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98]) {
				const x = r.x + r.width * fx;
				const y = r.y + r.height * fy;
				if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
				const hit = document.elementFromPoint(x, y);
				if (hit && hit.closest('[data-window-id]') === windowEl) {
					return JSON.stringify({ x: Math.round(x), y: Math.round(y) });
				}
			}
		}
		return 'null';
	})()`);
	return raw && raw !== 'null' ? JSON.parse(raw) : null;
}

/** Click a taskbar entry (real pointer). */
async function clickTaskbar(session, windowId) {
	await click(session, q(`${S.taskbarItem}[data-taskbar-window="${windowId}"]`), `taskbar entry ${windowId}`);
}

// Palette helpers (the palette above a window is the R1 "modal-ish" surface).

async function openPalette(session) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (await session.evalJs(`!!${PALETTE_DIALOG}`)) return attempt;
		await pressKey(session, 'k', { modifiers: MOD.Ctrl });
		try {
			await waitFor(session, `!!${PALETTE_DIALOG}`, { timeoutMs: 1500, intervalMs: 60 });
			return attempt;
		} catch {
			/* not bound yet */
		}
	}
	return 0;
}

async function closePalette(session) {
	if (!(await session.evalJs(`!!${PALETTE_DIALOG}`))) return true;
	await pressKey(session, 'Escape');
	return waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 })
		.then(() => true)
		.catch(() => false);
}

async function paletteIds(session) {
	const raw = await session.evalJs(`(() => {
		const input = document.querySelector('input[role="combobox"]');
		const options = [...document.querySelectorAll('[role="option"]')];
		return JSON.stringify({
			active: input ? input.getAttribute('aria-activedescendant') : null,
			options: options.map((option) => ({
				id: (option.id || '').replace('command-palette-option-', ''),
				// The row's first <span> is its title; the rest of textContent is the
				// group/detail hint, which is not part of the page's nav label.
				label: (option.querySelector('span')?.textContent ?? option.textContent ?? '').trim()
			}))
		});
	})()`);
	return JSON.parse(raw);
}

// `snapshot.taskbar` / `snapshot.windows` are compared by these pure helpers.

const ids = (items) => items.map((item) => item.id).filter(Boolean);
const sorted = (values) => [...values].sort();
const sameSet = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const topWindow = (windows) => (windows.length ? windows[windows.length - 1] : null);

// ── the run ──────────────────────────────────────────────────────────────

const profile = createProfile('atnas-desktop-');
const edge = launchEdge({ edge: EDGE, port: PORT, profile });

let session;
let setupError = null;

const cleanup = [];
const onCleanup = (name, run) => cleanup.push({ name, run });

const ctx = {
	currentRole: null,
	readonlyUser: args['readonly-user'] ?? null,
	readonlyPassword: args['readonly-password'] ?? probePassword,
	readonlyCreated: false,
	createdSessionIds: [],
	adminToken: null,
	markers: {},
	baseline: {
		users: null,
		sessions: null,
		locale: null,
		theme: null,
		lang: null
	}
};

async function ensureRole(role) {
	if (ctx.currentRole === role) return;
	const username = role === 'admin' ? USER : ctx.readonlyUser;
	const password = role === 'admin' ? PASSWORD : ctx.readonlyPassword;
	if (!username) throw new Error('no readonly account is available for this run');
	const login = await loginAs(session, username, password);
	if (login.status !== 200) {
		throw new Error(`login as ${role} failed: HTTP ${login.status}`);
	}
	const id = await sessionIdFor(login.token);
	if (id) ctx.createdSessionIds.push(id);
	ctx.currentRole = role;
}

/**
 * Capture, from the page's own route, a marker the window must reproduce.
 *
 * R1 pages have no `<h1>`; the page title lives in the shell's top bar. So the
 * marker is real rendered content of each page: a table row (alerts), a
 * filesystem name (filesystems), the unit list the logs page loads over RPC, or
 * a widget landmark (dashboard). The same page mounted in a window must produce
 * the same marker — which is what "the page content renders inside the window"
 * means here. Capturing it from the live page keeps the gate locale-independent.
 */
async function captureMarker(pageId) {
	// Wait for content that only exists after the page's own data call answered —
	// not for the shell banners (which sit inside `<main>` on every route) and not
	// for a transient loading label. The E2E gate found three races exactly this
	// way; "a `<p>` exists" would have captured the SSH warning banner.
	const checks = {
		dashboard: `document.querySelectorAll('main h2').length > 0`,
		filesystems: `!!document.querySelector('main strong, main h2')`,
		alerts: `!!document.querySelector('main table tbody tr, main h2')`,
		logs: `document.querySelectorAll('main select option').length > 1`
	};
	try {
		await navigate(session, ROUTE_FOR[pageId]);
		await waitFor(session, checks[pageId], { timeoutMs: 20000, intervalMs: 150 });
		const raw = await session.evalJs(`(() => {
			const main = document.querySelector('main');
			const text = (sel) => [...main.querySelectorAll(sel)].map((n) => (n.textContent || '').trim()).filter(Boolean);
			return JSON.stringify({
				aria: [...main.querySelectorAll('[aria-label]')]
					.map((n) => (n.getAttribute('aria-label') || '').trim()).filter(Boolean).slice(0, 30),
				headings: text('h1,h2,h3').slice(0, 10),
				strongs: text('strong').slice(0, 10),
				rows: [...main.querySelectorAll('table tbody tr')]
					.map((tr) => tr.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean).slice(0, 5),
				pres: text('pre').filter((t) => t.length > 10).slice(0, 3),
				options: [...main.querySelectorAll('select option')]
					.map((o) => (o.textContent || '').trim()).filter(Boolean).slice(0, 40),
				tables: main.querySelectorAll('table').length
			});
		})()`);
		return JSON.parse(raw);
	} catch (error) {
		return { error: error.message };
	}
}

/**
 * An in-page condition that is true when the window body reproduces `marker`.
 *
 * Ordered by how much of a *result* the marker is: a table row or a select's
 * options only exist after the page's own RPC answered; a strong/label is static
 * markup that proves the component mounted.
 */
function contentCondition(pageId, marker) {
	if (!marker || marker.error) return null;
	const body = `document.querySelector('[data-window-page="${pageId}"] ${S.windowBody}')`;
	if (marker.rows?.length) {
		return `(() => {
			const body = ${body};
			if (!body) return false;
			const rows = [...body.querySelectorAll('table tbody tr')]
				.map((tr) => tr.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean);
			return rows.some((row) => ${js(marker.rows[0])}.includes(row) || row.includes(${js(marker.rows[0])}));
		})()`;
	}
	if (marker.options?.length > 1) {
		return `(() => {
			const body = ${body};
			if (!body) return false;
			const options = [...body.querySelectorAll('select option')]
				.map((o) => (o.textContent || '').trim()).filter(Boolean);
			return options.length >= ${Math.min(2, marker.options.length)} &&
				${js(marker.options[0])} && options.includes(${js(marker.options[0])});
		})()`;
	}
	if (marker.strongs?.length) {
		return `(() => {
			const body = ${body};
			if (!body) return false;
			const values = [...body.querySelectorAll('strong')].map((n) => (n.textContent || '').trim());
			return ${js(marker.strongs)}.some((value) => values.includes(value));
		})()`;
	}
	if (marker.headings?.length) {
		return `(() => {
			const body = ${body};
			if (!body) return false;
			const values = [...body.querySelectorAll('h1,h2,h3')].map((n) => (n.textContent || '').trim());
			return ${js(marker.headings)}.some((value) => values.includes(value));
		})()`;
	}
	if (marker.aria?.length) {
		return `(() => {
			const body = ${body};
			if (!body) return false;
			const labels = [...body.querySelectorAll('[aria-label]')].map((n) => (n.getAttribute('aria-label') || '').trim());
			return ${js(marker.aria)}.some((value) => labels.includes(value));
		})()`;
	}
	if (marker.tables > 0) {
		return `!!${body}?.querySelector('table')`;
	}
	return null;
}

function describeMarker(marker) {
	if (!marker) return 'none';
	if (marker.error) return `capture failed: ${marker.error}`;
	if (marker.rows?.length) return `table row "${marker.rows[0].slice(0, 60)}"`;
	if (marker.options?.length > 1) return `select options (${marker.options.length})`;
	if (marker.strongs?.length) return `strong "${marker.strongs[0].slice(0, 60)}"`;
	if (marker.headings?.length) return `heading "${marker.headings[0].slice(0, 60)}"`;
	if (marker.aria?.length) return `aria-label "${marker.aria[0].slice(0, 60)}"`;
	if (marker.tables > 0) return 'table';
	return 'none';
}

// ── setup ────────────────────────────────────────────────────────────────

try {
	session = await connectCdp({ port: PORT, out: OUT, strictEval: true });
	await session.send('Page.enable');
	await session.send('Runtime.enable');

	await navigate(session, '/');
	await waitFor(
		session,
		`!!document.querySelector('input[type="password"]') || !!document.querySelector('aside a[href]')`,
		{ timeoutMs: 20000 }
	).catch(() => {});

	const login = await loginAs(session, USER, PASSWORD);
	if (login.status !== 200) throw new Error(`admin login failed: HTTP ${login.status}`);
	ctx.adminToken = login.token;
	ctx.currentRole = 'admin';
	const adminSessionId = await sessionIdFor(login.token);
	if (adminSessionId) ctx.createdSessionIds.push(adminSessionId);

	await navigate(session, '/');
	await waitFor(session, `document.querySelectorAll('aside a[href]').length > 0`, { timeoutMs: 20000 })
		.catch(() => {});

	// ── baseline ──
	const users = await rpcTry(session, 'auth.list_users');
	const sessions = await rpcTry(session, 'system.sessions.list');
	ctx.baseline.users = users.ok ? users.value : null;
	ctx.baseline.sessions = sessions.ok ? sessions.value : null;
	ctx.baseline.locale = await session.evalJs(`localStorage.getItem('atnas:locale')`);
	ctx.baseline.theme = await session.evalJs(`localStorage.getItem('nasty-theme')`);
	ctx.baseline.lang = await session.evalJs('document.documentElement.lang');

	// ── the readonly probe account (E1 needs a real readonly login) ──
	if (!ctx.readonlyUser) {
		ctx.readonlyUser = probeName;
		ctx.readonlyPassword = probePassword;
		onCleanup('delete the readonly probe account', async () => {
			if (!ctx.readonlyCreated) return { ok: true, detail: 'not created' };
			await rpc(session, 'auth.delete_user', { username: probeName });
			const after = await rpc(session, 'auth.list_users');
			const gone = !(after ?? []).some((row) => row.username === probeName);
			return gone ? { ok: true } : { ok: false, detail: `${probeName} is still listed` };
		});
		const created = await rpcTry(session, 'auth.create_user', {
			username: probeName,
			password: probePassword,
			role: 'readonly',
			file_principal: null
		});
		ctx.readonlyCreated = created.ok;
		if (!created.ok) {
			console.log(`setup: could not create a readonly probe account (${created.error})`);
		}
	}

	// ── page content markers, captured from each page's own route as admin ──
	for (const pageId of WINDOWABLE) {
		ctx.markers[pageId] = await captureMarker(pageId);
	}

	console.log(`desktop gate against ${BASE}`);
	console.log(
		`baseline: users ${ctx.baseline.users ? ctx.baseline.users.length : 'unreadable'}, ` +
			`sessions ${ctx.baseline.sessions ? ctx.baseline.sessions.length : 'unreadable'}, ` +
			`locale ${ctx.baseline.lang}, readonly probe ${ctx.readonlyCreated ? probeName : ctx.readonlyUser ?? '(none)'}`
	);
	console.log(
		`markers: ${WINDOWABLE.map((pageId) => `${pageId} <- ${describeMarker(ctx.markers[pageId])}`).join('; ')}`
	);
} catch (error) {
	setupError = error;
	const flow = newFlow('harness', 'the gate connected, logged in and read the baseline');
	flow.check('setup completed', false, error.message);
}

// ── flow: dock ────────────────────────────────────────────────────────────

if (!setupError) {
	await runFlow('dock', 'dock items === the role\'s navigation ∩ windowable pages', async (flow) => {
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		// The session's own navigation: the command palette is rendered from the
		// same `resolveNavigation()` the sidebar uses, and lists every page this
		// role may see (the sidebar itself may be in "common" mode, a subset).
		await ensureRole('admin');
		const paletteOpened = await openPalette(session);
		if (!paletteOpened) {
			return flow.skip('not implemented yet: the command palette (Ctrl+K) — cannot read the session navigation');
		}
		const adminNav = await paletteIds(session);
		await closePalette(session);

		const state = await snapshot(session);
		const adminDock = ids(state.dockItems);
		const adminExpected = WINDOWABLE.filter((pageId) => ids(adminNav.options).includes(pageId));
		flow.check(
			'the admin dock lists exactly the navigation pages R1 can window',
			sameSet(adminDock, adminExpected),
			`dock [${adminDock}] vs navigation ∩ windowable [${adminExpected}]`
		);
		flow.check(
			'every dock item is a page this session may see',
			adminDock.every((pageId) => ids(adminNav.options).includes(pageId)),
			`dock [${adminDock}] not all in navigation [${ids(adminNav.options).join(', ')}]`
		);
		flow.check(
			'the dock has one item per windowable app, no duplicates',
			adminDock.length === new Set(adminDock).size && adminDock.length === adminExpected.length,
			`${adminDock.length} items`
		);
		flow.check(
			'every dock item has a non-empty accessible name',
			state.dockItems.every((item) => item.label.length > 0),
			state.dockItems.map((item) => `${item.id}:"${item.label}"`).join(' ')
		);
		const dockLabelMatchesNav = adminDock.every((pageId) => {
			const fromNav = adminNav.options.find((option) => option.id === pageId)?.label;
			const fromDock = state.dockItems.find((item) => item.id === pageId)?.label;
			return !!fromNav && fromNav === fromDock;
		});
		flow.check(
			'the dock label is the navigation label (one label source)',
			dockLabelMatchesNav,
			state.dockItems.map((item) => `${item.id}:"${item.label}"`).join(' ')
		);
		flow.check('the dashboard app is listed', adminDock.includes('dashboard'));
		flow.check('the admin-only logs app is listed for admin', adminDock.includes('logs'));
		await session.shot('desktop-dock-admin');

		// ── E1: a readonly login must not see the admin-only page anywhere ──
		if (!ctx.readonlyCreated && !args['readonly-user']) {
			flow.skip(
				'not implemented yet: the readonly half of the dock check — no readonly probe account ' +
					'(auth.create_user failed; see setup)'
			);
			return;
		}
		await ensureRole('readonly');
		const roReady = await resetDesktop(session);
		if (!roReady.ok) return flow.skip(roReady.reason);
		const roPaletteOpened = await openPalette(session);
		if (!roPaletteOpened) return flow.skip('the command palette did not open for the readonly login');
		const roNav = await paletteIds(session);
		await closePalette(session);
		const roState = await snapshot(session);

		const roDock = ids(roState.dockItems);
		const roExpected = WINDOWABLE.filter((pageId) => ids(roNav.options).includes(pageId));
		flow.check(
			'the readonly dock lists exactly the readonly navigation pages R1 can window',
			sameSet(roDock, roExpected),
			`dock [${roDock}] vs navigation ∩ windowable [${roExpected}]`
		);
		flow.check(
			'the readonly dock does not list the admin-only logs app',
			!roDock.includes('logs'),
			roDock.join(', ')
		);
		const adminOnlyInDesktop = await session.evalJs(`(() => {
			const adminOnly = ${js(ADMIN_ONLY_PAGES)};
			return JSON.stringify([...document.querySelectorAll('[data-desktop-app]')]
				.map((el) => el.getAttribute('data-desktop-app'))
				.filter((pageId) => adminOnly.includes(pageId)));
		})()`);
		flow.check(
			'no admin-only page exists anywhere on the readonly desktop',
			JSON.parse(adminOnlyInDesktop).length === 0,
			adminOnlyInDesktop
		);
		flow.check(
			'the readonly desktop still lists the pages it may open',
			roDock.length > 0 && roDock.every((pageId) => roExpected.includes(pageId)),
			`${roDock.length} items: ${roDock.join(', ')}`
		);
		await session.shot('desktop-dock-readonly');
	});

	// ── flow: window-open ─────────────────────────────────────────────────

	await runFlow('window-open', 'two dock clicks mount two labelled windows with page content', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		const first = 'filesystems';
		const second = 'alerts';
		const firstAttempts = await openApp(session, first, flow);
		if (firstAttempts > 1) flow.note(`opening ${first} needed ${firstAttempts} clicks (cold-start binding)`);
		const secondAttempts = await openApp(session, second, flow);
		if (secondAttempts > 1) flow.note(`opening ${second} needed ${secondAttempts} clicks (cold-start binding)`);

		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 2`, {
			timeoutMs: 8000
		}).catch(() => {});
		const state = await snapshot(session);
		flow.check('two different apps produced exactly two windows', state.windows.length === 2, `${state.windows.length} windows`);
		flow.check(
			'the windows are the two apps that were opened, once each',
			sameSet(ids(state.windows), [`dw:${first}`, `dw:${second}`]),
			ids(state.windows).join(', ')
		);
		for (const pageId of [first, second]) {
			const window = state.windows.find((candidate) => candidate.page === pageId);
			const dockItem = state.dockItems.find((item) => item.id === pageId);
			flow.check(
				`the ${pageId} window is a labelled region`,
				!!window && window.role === 'region' && window.name.length > 0,
				window ? `role=${window.role} name="${window.name}"` : 'window missing'
			);
			flow.check(
				`the ${pageId} window names the app it hosts`,
				!!window && !!dockItem && window.name === dockItem.label,
				`window "${window?.name}" vs dock "${dockItem?.label}"`
			);
			flow.check(
				`the ${pageId} window has a title bar with named minimize and close controls`,
				!!window &&
					window.hasTitlebar &&
					typeof window.closeName === 'string' &&
					window.closeName.length > 0 &&
					typeof window.minimizeName === 'string' &&
					window.minimizeName.length > 0,
				window ? `close "${window.closeName}" / minimize "${window.minimizeName}"` : 'window missing'
			);
			const condition = contentCondition(pageId, ctx.markers[pageId]);
			const rendered = condition
				? await waitFor(session, condition, { timeoutMs: 20000, intervalMs: 150 })
						.then(() => true)
						.catch(() => false)
				: await waitForContent(session, pageId, null);
			flow.check(
				`the hosted ${pageId} page rendered its own content`,
				rendered,
				describeMarker(ctx.markers[pageId])
			);
		}
		const withBody = state.windows.filter((window) => window.hasBody).length;
		flow.check('both windows contain a window body (not a nested <main>)', withBody === 2, `${withBody}/2`);

		// Exactly one window is on screen: the last in DOM order (stack) carries the
		// active flag, and no other window does.
		const top = topWindow(state.windows);
		const active = state.windows.filter((window) => window.active);
		flow.check(
			'exactly one of the two windows is focused/topmost',
			!!top && top.active === true && active.length === 1,
			`active [${active.map((window) => window.page).join(', ')}], top ${top?.page}`
		);
		flow.check(
			'the focused window is the last one in DOM order (the top of the stack)',
			!!top && active.length === 1 && active[0].id === top.id,
			`top ${top?.page} vs active ${active[0]?.page}`
		);
		const zRises = state.windows.every((window, index) =>
			index === 0 ? true : window.z > state.windows[index - 1].z
		);
		flow.check('the stack position rises bottom to top', zRises, state.windows.map((window) => window.z).join(','));
		flow.check(
			'the taskbar lists both windows and marks the focused one active',
			state.taskbar.length === 2 &&
				state.taskbar.filter((entry) => entry.pressed).length === 1 &&
				state.taskbar.find((entry) => entry.pressed)?.id === top?.id,
			state.taskbar.map((entry) => `${entry.id}${entry.pressed ? '*' : ''}`).join(', ')
		);
		await session.shot('desktop-two-windows');
	});

	// ── flow: window-focus ────────────────────────────────────────────────

	await runFlow('window-focus', 'raise the covered window; the active marker moves', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		await openApp(session, 'filesystems', flow);
		await openApp(session, 'alerts', flow);
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 2`, { timeoutMs: 8000 })
			.catch(() => {});
		const before = await snapshot(session);
		const lower = before.windows.find((window) => window.page === 'filesystems');
		const upper = before.windows.find((window) => window.page === 'alerts');
		flow.check(
			'the alerts window starts on top and filesystems is covered',
			!!lower && !!upper && upper.active === true && lower.active === false,
			`active ${before.windows.filter((window) => window.active).map((window) => window.page).join(', ')}`
		);

		// The review asks for a click on the obscured window's title bar. R1 windows
		// are maximized route hosts, so the lower title bar may be completely
		// covered; scan for an owned point first and fall back to the documented
		// taskbar raise when the geometry gives none.
		const point = await ownedTitleBarPoint(session, 'filesystems');
		if (point) {
			await mouseMove(session, point.x, point.y);
			await mouseClick(session, point.x, point.y);
			flow.note('the covered title bar had a reachable point, so it was clicked directly');
		} else {
			flow.note(
				'the covered window is fully covered (maximized hosts): its title bar has no reachable point, ' +
					'so the taskbar raise — the documented R1 switch — is used'
			);
			await clickTaskbar(session, 'dw:filesystems');
		}

		const raised = await waitFor(
			session,
			`(() => {
				const windows = [...document.querySelectorAll(${js(S.window)})];
				const top = windows[windows.length - 1];
				return top?.getAttribute('data-window-page') === 'filesystems' &&
					top.getAttribute('data-window-active') === 'true';
			})()`,
			{ timeoutMs: 6000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the covered window becomes the topmost/focused window', raised);

		const after = await snapshot(session);
		const top = topWindow(after.windows);
		flow.check(
			'the raised window is the last one in DOM order and carries the active flag',
			top?.page === 'filesystems' && top?.active === true,
			`top ${top?.page}`
		);
		flow.check(
			'the previously active window lost the active flag',
			after.windows.find((window) => window.page === 'alerts')?.active === false
		);
		flow.check(
			'the stack position of the raised window is now the highest',
			after.windows.every((window) => window.page === 'filesystems' || window.z < top.z),
			after.windows.map((window) => `${window.page}:${window.z}`).join(' ')
		);
		const pressed = after.taskbar.filter((entry) => entry.pressed);
		flow.check(
			'the taskbar active marker moved to the raised window',
			pressed.length === 1 && pressed[0].id === 'dw:filesystems',
			after.taskbar.map((entry) => `${entry.id}${entry.pressed ? '*' : ''}`).join(', ')
		);
		flow.check('the raised window is still the only focused one', after.windows.filter((window) => window.active).length === 1);

		// ── the drag helper, against the real pointer pipeline ──
		//
		// R1 ships no move/resize (DESKTOP.md §5 defers geometry to R2), so the
		// honest assertion is a negative one: a real drag on the title bar delivers
		// pointermove events AND moves the window zero pixels. That exercises
		// `mouseDrag` end to end without claiming a feature the app does not have.
		const row = after.windows.find((window) => window.page === 'filesystems');
		if (!row) return;
		await session.evalJs(`(() => {
			window.__atnasGateMoves = 0;
			if (window.__atnasGateMoveHandler) document.removeEventListener('pointermove', window.__atnasGateMoveHandler, true);
			window.__atnasGateMoveHandler = () => { window.__atnasGateMoves += 1; };
			document.addEventListener('pointermove', window.__atnasGateMoveHandler, true);
			return true;
		})()`);
		const start = { x: row.rect.x + row.rect.w * 0.5, y: row.rect.y + 18 };
		await mouseDrag(session, start, { x: start.x + 140, y: start.y + 60 }, { steps: 8, stepDelayMs: 20 });
		const moves = Number(await session.evalJs('window.__atnasGateMoves')) || 0;
		await session.evalJs(`(() => {
			if (window.__atnasGateMoveHandler) document.removeEventListener('pointermove', window.__atnasGateMoveHandler, true);
			delete window.__atnasGateMoveHandler;
			delete window.__atnasGateMoves;
			return true;
		})()`);
		flow.check(
			'a real drag delivers distinct pointermove events',
			moves >= 4,
			`${moves} pointermove events for 8 steps`
		);
		const afterDrag = await snapshot(session);
		const dragged = afterDrag.windows.find((window) => window.page === 'filesystems');
		flow.check(
			'R1 ships no window geometry: the drag moved the window zero pixels',
			!!dragged &&
				dragged.rect.x === row.rect.x &&
				dragged.rect.y === row.rect.y &&
				dragged.rect.w === row.rect.w &&
				dragged.rect.h === row.rect.h,
			dragged ? `before ${JSON.stringify(row.rect)} after ${JSON.stringify(dragged.rect)}` : 'window vanished'
		);
		flow.check(
			'the drag did not steal focus from the window it started on',
			dragged?.active === true
		);
		await session.shot('desktop-raised');
	});

	// ── flow: window-close ────────────────────────────────────────────────

	await runFlow('window-close', 'close one window: it is gone and the other still works', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		await openApp(session, 'filesystems', flow);
		await openApp(session, 'alerts', flow);
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 2`, { timeoutMs: 8000 })
			.catch(() => {});
		const before = await snapshot(session);
		const closing = 'alerts';
		const remaining = 'filesystems';
		flow.check(
			'both windows are open before the close',
			sameSet(ids(before.windows), [`dw:${closing}`, `dw:${remaining}`]),
			ids(before.windows).join(', ')
		);

		await click(
			session,
			q(`[data-window-page="${closing}"] ${S.close}`),
			`the close control of the ${closing} window`
		);
		const gone = await waitFor(
			session,
			`!document.querySelector('[data-window-page="${closing}"]') &&
			 !document.querySelector('[data-taskbar-window="dw:${closing}"]')`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the closed window is removed from the desktop', gone);

		const after = await snapshot(session);
		flow.check(
			'exactly the other window remains',
			after.windows.length === 1 && after.windows[0].page === remaining,
			ids(after.windows).join(', ')
		);
		flow.check(
			'the taskbar no longer lists the closed window',
			after.taskbar.length === 1 && after.taskbar[0].id === `dw:${remaining}`,
			after.taskbar.map((entry) => entry.id).join(', ')
		);
		const remainingWindow = after.windows[0];
		flow.check(
			'the remaining window is now the focused/topmost one',
			remainingWindow?.active === true && after.taskbar.find((entry) => entry.pressed)?.id === remainingWindow?.id,
			`active ${remainingWindow?.active}`
		);
		const condition = contentCondition(remaining, ctx.markers[remaining]);
		const stillRendered = condition
			? await waitFor(session, condition, { timeoutMs: 10000 }).then(() => true).catch(() => false)
			: (await snapshot(session)).windows[0]?.hasBody === true;
		flow.check('the remaining window still shows its page content', stillRendered);

		// "Still works" is a result, not a claim: the same window can be re-focused
		// and the manager can still open a new window afterwards.
		await clickTaskbar(session, `dw:${remaining}`);
		const stillFocused = await waitFor(
			session,
			`document.querySelector('[data-window-page="${remaining}"]')?.getAttribute('data-window-active') === 'true'`,
			{ timeoutMs: 4000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the remaining window can still be focused from the taskbar', stillFocused);
		await openApp(session, 'dashboard', flow);
		const reopened = await snapshot(session);
		flow.check(
			'the window manager still opens a new window after a close',
			reopened.windows.length === 2 && reopened.windows.some((window) => window.page === 'dashboard'),
			ids(reopened.windows).join(', ')
		);
		await session.shot('desktop-closed-one');
	});

	// ── flow: escape-ladder ───────────────────────────────────────────────

	await runFlow('escape-ladder', 'one Escape closes only the top surface above a window', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		await openApp(session, 'filesystems', flow);
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 1`, { timeoutMs: 8000 })
			.catch(() => {});
		const opened = await snapshot(session);
		flow.check('a window is open before the Escape ladder', opened.windows.length === 1);

		// R1 has no per-window modal/drawer, but the command palette IS a surface
		// above the window and IS registered on the R0 dismiss stack, so the
		// "exactly one surface per Escape" contract can be exercised with it.
		const paletteAttempts = await openPalette(session);
		flow.check('Ctrl+K opens the palette above the window', paletteAttempts > 0);
		const withPalette = await snapshot(session);
		flow.check('the window is still open under the palette', withPalette.windows.length === 1);
		flow.check('the palette is the topmost dismissable surface', withPalette.paletteOpen === true);

		await pressKey(session, 'Escape');
		const paletteClosed = await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		const afterEscape = await snapshot(session);
		flow.check('one Escape closes the palette', paletteClosed);
		flow.check(
			'the same Escape did not close the window behind the palette',
			afterEscape.windows.length === 1,
			`${afterEscape.windows.length} windows`
		);

		// The second half of the reviewed ladder is not part of R1: the window
		// manager registers nothing on the dismiss stack, so a second Escape is a
		// no-op by design. Assert the behaviour as a note and SKIP the flow, so the
		// gate neither fails R1 for unbuilt R2 work nor pretends the ladder passed.
		await pressKey(session, 'Escape');
		const windowAfterSecond = await waitFor(
			session,
			`document.querySelectorAll(${js(S.window)}).length`,
			{ timeoutMs: 1000 }
		)
			.then((count) => Number(count))
			.catch(() => 0);
		flow.note(
			`the second Escape left ${windowAfterSecond} window(s) open (R1 registers no window on the dismiss stack)`
		);
		return flow.skip(
			'not implemented yet: Escape closes a window (R1 window manager pushes no surface onto the R0 dismiss stack; ' +
				'desktop-shell documents this as Dismiss-Stack integration work). The palette-over-window half ran above.'
		);
	});

	// ── flow: readonly-denial ─────────────────────────────────────────────

	await runFlow('readonly-denial', 'readonly cannot open an admin-only page through any surface', async (flow) => {
		if (!ctx.readonlyCreated && !args['readonly-user']) {
			return flow.skip(
				'not implemented yet: the readonly login — no readonly probe account ' +
					'(auth.create_user failed; see setup)'
			);
		}
		await ensureRole('readonly');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		const logsMarker = ctx.markers.logs;
		const logsContent = logsMarker?.options?.[0] ?? logsMarker?.pres?.[0] ?? null;
		const adminOnly = ADMIN_ONLY_PAGES.filter((pageId) => WINDOWABLE.includes(pageId));

		// 1) Dock + icon grid + launcher: the admin-only page must not exist.
		const desktopItems = await session.evalJs(`(() => {
			const adminOnly = ${js(ADMIN_ONLY_PAGES)};
			return JSON.stringify({
				all: [...document.querySelectorAll('[data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app')),
				dock: [...document.querySelectorAll(${js(S.dock)} + ' [data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app')),
				grid: [...document.querySelectorAll('[data-desktop-app]')]
					.filter((el) => !el.closest(${js(S.dock)}) && !el.closest(${js(S.launcher)}))
					.map((el) => el.getAttribute('data-desktop-app')),
				adminOnly: [...document.querySelectorAll('[data-desktop-app]')]
					.map((el) => el.getAttribute('data-desktop-app'))
					.filter((pageId) => adminOnly.includes(pageId))
			});
		})()`);
		const items = JSON.parse(desktopItems);
		flow.check(
			'the readonly dock exposes no admin-only page',
			items.dock.every((pageId) => !ADMIN_ONLY_PAGES.includes(pageId)),
			items.dock.join(', ')
		);
		flow.check(
			'the readonly icon grid exposes no admin-only page',
			items.grid.every((pageId) => !ADMIN_ONLY_PAGES.includes(pageId)),
			items.grid.join(', ')
		);
		await click(session, q(S.launcherTrigger), 'the launcher trigger');
		const launcherOpen = await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		if (launcherOpen) {
			const launcherItems = await session.evalJs(
				`JSON.stringify([...document.querySelectorAll(${js(S.launcher)} + ' [data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app')))`
			);
			flow.check(
				'the launcher exposes no admin-only page',
				JSON.parse(launcherItems).every((pageId) => !ADMIN_ONLY_PAGES.includes(pageId)),
				launcherItems
			);
			const launcherCount = JSON.parse(launcherItems).length;
			flow.check('the launcher lists the readonly apps it may open', launcherCount > 0, `${launcherCount} items`);
			// The launcher has no Escape handler (documented); close it with its own
			// close button, whose visible label is the only stable hook inside the
			// panel. Two locales only, so the alternation is exhaustive.
			await click(
				session,
				`[...document.querySelectorAll(${js(S.launcher)} + ' button')].find((button) => /^(Close|关闭)$/.test(button.textContent.trim()))`,
				'the launcher close button'
			);
			await waitFor(session, `!document.querySelector(${js(S.launcher)})`, { timeoutMs: 4000 }).catch(() => {});
		} else {
			flow.check('the launcher opens for the readonly login', false, 'no [data-desktop-launcher] appeared');
		}

		// 2) Command palette: the admin-only page must not be offered.
		const paletteOpened = await openPalette(session);
		if (paletteOpened) {
			const palette = await paletteIds(session);
			flow.check(
				'the palette does not offer the admin-only page',
				palette.options.every((option) => !ADMIN_ONLY_PAGES.includes(option.id)),
				palette.options.map((option) => option.id).filter((id) => ADMIN_ONLY_PAGES.includes(id)).join(', ')
			);
			await closePalette(session);
		} else {
			flow.check('the palette opens for the readonly login', false, 'Ctrl+K did not open it');
		}

		// 3) Deep link: `/desktop?app=logs` must open nothing at all.
		await navigate(session, `/desktop?app=${adminOnly[0]}`);
		await waitFor(session, `!!document.querySelector(${js(S.dock)})`, { timeoutMs: 20000 }).catch(() => {});
		const deepLink = await snapshot(session);
		flow.check(
			`the deep link /desktop?app=${adminOnly[0]} opens no window`,
			deepLink.windows.length === 0,
			ids(deepLink.windows).join(', ')
		);
		flow.check(
			'the deep link shows no denial dialog either (the parameter is ignored, not honoured)',
			(await session.evalJs(`document.querySelectorAll('[data-window-denied]').length`)) === 0
		);
		flow.check(
			'the readonly desktop still renders its dock after the refused deep link',
			deepLink.hasDock === true && deepLink.dockItems.length > 0,
			`${deepLink.dockItems.length} items`
		);
		const adminContent = logsContent
			? await session.evalJs(`document.body.innerText.includes(${js(logsContent)})`)
			: false;
		flow.check(
			'no admin page content rendered while the deep link was refused',
			adminContent === false,
			logsContent ? `found "${logsContent}"` : 'no marker to search for'
		);

		// 4) Direct route: the shell's own page gate must deny `/logs`.
		await navigate(session, ROUTE_FOR.logs);
		const denied = await waitFor(
			session,
			`(() => {
				const h1 = document.querySelector('main h1');
				return !!h1 && /^(Access denied|拒绝访问)$/.test(h1.textContent.trim());
			})()`,
			{ timeoutMs: 20000, intervalMs: 150 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the direct route /logs renders the access-denied page', denied);
		flow.check(
			'the direct route did not render the admin page content',
			logsContent
				? (await session.evalJs(`!document.body.innerText.includes(${js(logsContent)})`)) === true
				: true,
			logsContent ?? 'no marker to search for'
		);
		flow.check(
			'no window was mounted for the denied route',
			(await session.evalJs(`document.querySelectorAll('[data-window-id]').length`)) === 0
		);

		// Leave the run on an admin session for the remaining flows/cleanup.
		await ensureRole('admin');
		await session.shot('desktop-readonly-denied');
	});

	// ── flow: no-poll-multiplication ──────────────────────────────────────

	await runFlow('no-poll-multiplication', 'minimize suspends the hosted page; polling does not multiply', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) return flow.skip(ready.reason);

		const background = 'dashboard';
		const top = 'filesystems';
		await openApp(session, background, flow);
		await openApp(session, top, flow);
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 2`, { timeoutMs: 8000 })
			.catch(() => {});
		const open = await snapshot(session);
		flow.check('two windows are open before the minimize', open.windows.length === 2);
		flow.check(
			'the taskbar shows both as open',
			open.taskbar.length === 2 && open.taskbar.every((entry) => entry.state === 'open'),
			open.taskbar.map((entry) => `${entry.id}:${entry.state}`).join(', ')
		);

		// Minimize the TOP window: the background window's controls are physically
		// covered by it (maximized hosts), so its minimize button is not pointer
		// reachable — the same geometry that makes the taskbar the R1 switch.
		flow.check(
			'the window to be minimized is the top one',
			open.windows[open.windows.length - 1]?.page === top,
			open.windows.map((window) => window.page).join(' -> ')
		);
		await click(
			session,
			q(`[data-window-page="${top}"] ${S.minimize}`),
			`the minimize control of the ${top} window`
		);
		const suspended = await waitFor(
			session,
			`!document.querySelector('[data-window-page="${top}"]') &&
			 document.querySelector('[data-taskbar-window="dw:${top}"]')?.getAttribute('data-window-state') === 'minimized'`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('minimizing unmounts the hosted page (a real suspend, not a CSS hide)', suspended);
		const afterMinimize = await snapshot(session);
		flow.check(
			'the minimized window is gone from the DOM but stays in the taskbar',
			!ids(afterMinimize.windows).includes(`dw:${top}`) &&
				afterMinimize.taskbar.some((entry) => entry.id === `dw:${top}` && entry.state === 'minimized'),
			afterMinimize.taskbar.map((entry) => `${entry.id}:${entry.state}`).join(', ')
		);
		flow.check(
			'the other window is still mounted and active',
			afterMinimize.windows.length === 1 &&
				afterMinimize.windows[0].page === background &&
				afterMinimize.windows[0].active === true
		);
		flow.check(
			'the taskbar does not mark the suspended window as focused',
			afterMinimize.taskbar.find((entry) => entry.id === `dw:${top}`)?.pressed === false
		);

		await clickTaskbar(session, `dw:${top}`);
		const restored = await waitFor(
			session,
			`document.querySelector('[data-window-page="${top}"]')?.getAttribute('data-window-active') === 'true'`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the taskbar restores the suspended window (fresh mount, active)', restored);
		await session.shot('desktop-suspended');

		return flow.skip(
			'not implemented yet: two windows of the same polling page (R1 is single-instance per page: the id is dw:<pageId> ' +
				'and a dock click focuses the open one) and hosted pages do not consume DESKTOP_WINDOW_CONTEXT, so a ' +
				'"minimized window stops polling while its twin keeps polling" comparison cannot be constructed. ' +
				'Minimize-unmount above is the proven suspension; the shell documents polling-while-behind as R2 work.'
		);
	});

	// ── flow: cleanliness ─────────────────────────────────────────────────

	await runFlow('cleanliness', 'the appliance is back to its pre-run state', async (flow) => {
		// Run the registered inverses newest first (the probe user last was first).
		for (const step of [...cleanup].reverse()) {
			let outcome;
			try {
				outcome = (await step.run()) ?? { ok: true };
			} catch (error) {
				outcome = { ok: false, detail: error.message };
			}
			flow.check(`cleanup: ${step.name}`, outcome.ok === true, outcome.detail);
		}

		// Back to an admin session to inspect state if the last flow ended elsewhere.
		try {
			await ensureRole('admin');
		} catch (error) {
			flow.note(`could not return to an admin session: ${error.message}`);
		}

		// Close every window this gate opened and prove the persisted set is gone.
		const ready = await ensureDesktop(session);
		if (ready.ok) {
			await closeAllWindows(session);
			const empty = await snapshot(session);
			flow.check(
				'cleanup: no window is left open',
				empty.windows.length === 0,
				ids(empty.windows).join(', ')
			);
			flow.check(
				'cleanup: the taskbar is empty',
				empty.taskbar.length === 0,
				empty.taskbar.map((entry) => entry.id).join(', ')
			);
			flow.check(
				'cleanup: the persisted window set is cleared',
				empty.windowStorage === null || empty.windowStorage === '[]',
				empty.windowStorage
			);
			await navigate(session, '/desktop');
			const reloaded = await snapshot(session);
			flow.check(
				'cleanup: reloading /desktop restores no window',
				reloaded.windows.length === 0 && reloaded.taskbar.length === 0,
				ids(reloaded.windows).join(', ')
			);
		} else {
			flow.note(`/desktop is not on this build (${ready.reason}); no windows to close`);
		}

		// The readonly probe account is gone (the inverse asserted that above too;
		// this is the appliance-level view).
		const usersNow = await rpcTry(session, 'auth.list_users');
		if (ctx.baseline.users && usersNow.ok) {
			const norm = (rows) => sorted((rows ?? []).map((row) => `${row.username}:${row.role}`));
			flow.check(
				'cleanup: the user list is back to its baseline',
				JSON.stringify(norm(usersNow.value)) === JSON.stringify(norm(ctx.baseline.users)),
				`${norm(usersNow.value).join(', ')} vs ${norm(ctx.baseline.users).join(', ')}`
			);
		} else {
			flow.note('auth.list_users is unreadable; the user-list baseline could not be compared');
		}
		flow.check(
			'cleanup: no session for the readonly probe account remains',
			!ctx.readonlyCreated ||
				((await rpcTry(session, 'system.sessions.list')).value ?? []).every(
					(row) => row.username !== probeName
				)
		);

		// Revoke the extra login sessions this run minted, except the one it is
		// holding; then sign that one out too.
		const sessionsNow = await rpcTry(session, 'system.sessions.list');
		const current =
			sessionsNow.ok ? sessionsNow.value.find((row) => row.current)?.id ?? null : null;
		if (sessionsNow.ok) {
			const extra = ctx.createdSessionIds.filter((id) => id && id !== current);
			for (const id of extra) {
				const revoked = await rpcTry(session, 'system.sessions.revoke', { id });
				flow.check(
					`cleanup: revoke the session ${id.slice(7, 19)}… this run created`,
					revoked.ok,
					revoked.error
				);
			}
			const after = await rpcTry(session, 'system.sessions.list');
			if (after.ok) {
				const stillThere = after.value.some(
					(row) => ctx.createdSessionIds.includes(row.id) && row.id !== current
				);
				flow.check('cleanup: no extra session this run created survives', stillThere === false);
			}
		} else {
			flow.note('system.sessions.list is unreadable; session cleanup could not be verified');
		}

		// Browser-local preferences: this gate never changes them, so they must
		// match the baseline exactly (including "no key at all").
		flow.check(
			'cleanup: the browser locale preference is unchanged',
			(await session.evalJs(`localStorage.getItem('atnas:locale')`)) === ctx.baseline.locale
		);
		flow.check(
			'cleanup: the theme preference is unchanged',
			(await session.evalJs(`localStorage.getItem('nasty-theme')`)) === ctx.baseline.theme
		);
		flow.check(
			'cleanup: <html lang> is back at its baseline value',
			(await session.evalJs('document.documentElement.lang')) === ctx.baseline.lang
		);

		// Sign the gate's own session out last, so every assertion above still had
		// an authenticated view.
		await logout(session);
		const signedOut = await waitFor(
			session,
			`fetch('/api/auth/check', { credentials: 'same-origin' }).then((r) => r.status)`,
			{ timeoutMs: 10000 }
		)
			.then((status) => Number(status) === 401)
			.catch(() => false);
		flow.check('cleanup: the gate signed its admin session out', signedOut);
		ctx.currentRole = null;
		await session.shot('desktop-clean');
	});
}

// ── teardown and per-flow summary ────────────────────────────────────────

try {
	session?.close();
} catch {
	/* already closed */
}
await closeEdge(edge, profile);

const failed = flows.filter((flow) => flow.failures.length > 0);
const skipped = flows.filter((flow) => flow.skipped);
const ran = flows.filter((flow) => !flow.skipped);
const featureFlows = flows.filter((flow) => flow.name !== 'cleanliness' && flow.name !== 'harness');
const featureRan = featureFlows.filter((flow) => !flow.skipped);
const asserts = flows.reduce((sum, flow) => sum + flow.passes + flow.failures.length, 0);
const ranAsserts = ran.reduce((sum, flow) => sum + flow.passes + flow.failures.length, 0);

console.log('\n=== flow results ===');
for (const flow of flows) {
	if (flow.skipped) {
		console.log(`  SKIP  ${flow.name.padEnd(25)} ${flow.skipped}`);
		if (flow.passes > 0) {
			console.log(`          ${flow.passes} assertion(s) passed before the skip`);
		}
		for (const failure of flow.failures) console.log(`          - ${failure}`);
	} else if (flow.failures.length > 0) {
		console.log(
			`  FAIL  ${flow.name.padEnd(25)} ${flow.passes}/${flow.passes + flow.failures.length} assertions`
		);
		for (const failure of flow.failures) console.log(`          - ${failure}`);
	} else {
		console.log(`  PASS  ${flow.name.padEnd(25)} ${flow.passes} assertions`);
	}
}

if (failed.length > 0) {
	console.log(
		`\nFAIL — ${asserts} assertions in ${flows.length} flows, ${failed.length} failed, ${skipped.length} skipped`
	);
	process.exit(1);
}
// A gate that had nothing to assert must not read as green just because the
// cleanliness flow passed. If every feature flow skipped, the verdict is SKIP —
// the desktop is not on this build — and the exit code stays 0 (nothing failed).
if (featureRan.length === 0 && featureFlows.length > 0) {
	console.log(
		`\nSKIP — 0 feature assertions in ${featureFlows.length} desktop flows ran ` +
			`(${featureFlows.length} skipped, ${ranAsserts} cleanliness assertions passed): ` +
			`the desktop is not implemented on this build`
	);
	process.exit(0);
}
console.log(
	`\nPASS — ${ranAsserts} assertions in ${ran.length} flows, 0 failed, ${skipped.length} skipped`
);
