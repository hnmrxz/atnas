#!/usr/bin/env node
// ATNAS interaction gate — the second half of the delivery proof.
//
// Why this exists: `smoke-e2e.mjs` proves that every page *renders*. That gate
// is worth keeping exactly as it is (it caught real bugs), but it can pass on a
// page whose every control is dead: it asserts that a button exists, never that
// pressing it does something. This script asserts the *result* of a real user
// action — a keypress, a typed query, a right-click, an undo — against the
// deployed appliance, through the browser's own input pipeline (CDP
// `Input.dispatchKeyEvent` / `dispatchMouseEvent`), not `element.click()`.
//
// What it can prove:
//
//   - the command palette's keyboard contract (Ctrl+K, filtering, Enter,
//     Escape, focus restore) and its `aria-activedescendant` contract, which no
//     static test can reach because it only exists while ArrowDown moves it;
//   - the Files context menu opens from a right-click AND from the keyboard,
//     and Escape closes it;
//   - delete → toast → restore is wired end to end, so the round-22 undo work
//     actually restores the file instead of merely showing a button;
//   - switching the UI language re-renders a *page* label in place without a
//     reload (a JS marker set before the switch survives);
//   - the first-run wizard advances a step and can be skipped;
//   - an unknown route paints a real 404 page instead of a blank shell.
//
// What it cannot prove: visual quality, pixel layout, or anything that needs a
// screen reader. It also only drives Chromium (Edge), like the other gate.
//
// ## Cleanliness is part of the contract
//
// Two previous rounds shipped tests that left state behind (an installed app,
// five scheduler tasks). So this script treats "what I changed" as a
// first-class part of the run:
//
//   1. Before touching anything it records the baseline: the target
//      directory's listing, the recycle-bin entry ids, the `setup_wizard`
//      settings value, the locale and the theme.
//   2. Every state change registers its inverse immediately, so the probe file
//      is removed even if the flow that created it is the flow that fails.
//      Each flow's body is also isolated: one flow's failure cannot stop the
//      `cleanliness` flow from running.
//   3. At the end the `cleanliness` flow runs those inverses and then asserts
//      the appliance is observably back at the baseline: same listing, same
//      recycle bin, same settings value, same locale/theme. A leftover probe
//      file or bin entry fails the gate by name.
//
// The probe file is created through the files API (not by typing in an upload
// dialog) and removed through the API as well: `DELETE /api/files` only moves an
// entry into the per-filesystem recycle bin, so cleanup also purges that one bin
// entry with `?permanent=true`. Only the id this run created is ever purged, so
// a pre-existing bin is left untouched. Leftover probes from an earlier crashed
// run are recognised by their reserved name prefix and purged at startup.
//
// ## Flake policy
//
// No `sleep` decides an assertion: every wait is a condition on observable state
// (`waitFor`) with a timeout, and a timeout reports what the page was actually
// showing. Where a browser-level race is real — the first keypress after a cold
// load can land before Svelte has bound its document listener — the script
// retries the *open* (bounded, and printed as a note), never the assertion. A
// flow that cannot be made reliable is not shipped as a flaky assertion; it is
// skipped with a printed reason.
//
// Usage:
//   node atnas/scripts/smoke-interactions.mjs --base https://<host> --password <pw> [--out dir] [--only flow1,flow2]
//
// Exit codes: 0 = every flow passed (`PASS`), or every flow that could run
// passed and the rest were skipped for a printed environment reason (`PARTIAL`,
// which names them and withholds the total-flow count); 1 = at least one flow
// failed; 2 = `--only` narrowed the run (`INCOMPLETE` — a debug run, not a
// coverage claim).

import { join } from 'node:path';

import {
	DEFAULT_EDGE,
	MOD,
	closeEdge,
	connectCdp,
	createProfile,
	launchEdge,
	mouseClick,
	parseArgs,
	pressKey,
	sleep,
	typeText,
	waitFor
} from './lib/cdp.mjs';

const args = parseArgs(process.argv);
const BASE = args.base;
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const OUT = args.out ?? join(process.cwd(), 'reports', 'interactions');
const EDGE = args.edge ?? DEFAULT_EDGE;
const PORT = Number(args.port ?? 9338);
const ONLY = args.only ? args.only.split(',').map((s) => s.trim()) : null;

if (!BASE || !PASSWORD) {
	console.error(
		'usage: smoke-interactions.mjs --base <url> --password <pw> [--out dir] [--only flow]'
	);
	process.exit(2);
}

// Reserved name prefix for the probe file. Used both to create this run's file
// and to recognise (and purge) one left behind by an aborted run.
const PROBE_PREFIX = 'atnas-interaction-probe-';
const PROBE_PATTERN = /^atnas-interaction-probe-\d+\.txt$/;

const js = (value) => JSON.stringify(value);

// ── flow bookkeeping ─────────────────────────────────────────────────────
//
// One Flow per named area, so a failure names the area and the summary can
// print pass/fail per flow instead of one aggregate number. `check` is the only
// way to assert, so nothing can be recorded outside a flow and lost.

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
 * Run one flow body under its own try/catch.
 *
 * A harness error (a selector that no longer matches, a click that cannot be
 * reached) must not abort the remaining flows — in particular it must not skip
 * `cleanliness`. It is recorded as a failure of *that* flow, which is where an
 * operator would look.
 */
async function runFlow(name, title, body) {
	const flow = newFlow(name, title);
	// `--only` narrows which feature flows run. `cleanliness` is exempt: a
	// debugging run must still undo what it changed, or `--only` becomes a way
	// to leave the appliance dirty.
	if (ONLY && !ONLY.includes(name) && name !== 'cleanliness') {
		flow.skip('not selected by --only');
		return flow;
	}
	try {
		await body(flow);
	} catch (error) {
		flow.check('the flow ran to completion without a harness error', false, error.message);
	}
	return flow;
}

// ── in-page helpers ──────────────────────────────────────────────────────

/** Run a `fetch` from the page (session cookie included) and return status+JSON. */
async function api(session, method, path, body) {
	const init = { method };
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

/** Upload one small text file through the files API; returns status+JSON. */
async function uploadFile(session, dir, name, content) {
	const raw = await session.evalJs(`(async () => {
		const body = new FormData();
		body.append('file', new File([${js(content)}], ${js(name)}, { type: 'text/plain' }));
		const response = await fetch('/api/files/upload?path=' + encodeURIComponent(${js(dir)}), { method: 'POST', body });
		let data = null;
		try { data = await response.json(); } catch { /* no body */ }
		return JSON.stringify({ status: response.status, data });
	})()`);
	return JSON.parse(raw);
}

/** Move one `/fs`-relative path into the recycle bin; returns its bin id. */
async function trashOne(session, dir, name) {
	const deleted = await api(
		session,
		'DELETE',
		`/api/files?path=${encodeURIComponent(`${dir}/${name}`)}`
	);
	return { deleted, id: deleted.data?.id ?? null };
}

/** Purge exactly one bin entry (never the whole bin). */
async function purgeBinEntry(session, dir, id, name) {
	return api(
		session,
		'DELETE',
		`/api/files?path=${encodeURIComponent(`${dir}/.atnas-trash/${id}/${name}`)}&permanent=true`
	);
}

/**
 * JSON-RPC over the engine's WebSocket, called from inside the page.
 *
 * The settings document (which holds `setup_wizard`) has no REST surface — it is
 * WebSocket JSON-RPC only — and the WS handshake authenticates with the
 * HttpOnly session cookie, which JavaScript cannot read but the browser attaches
 * for us. A second authenticated socket is fine: the engine does not supersede
 * it and the page's own client keeps running.
 *
 * The promise is built fresh in every call, not installed on `window`: the gate
 * navigates between flows and a page navigation destroys `window` state, which
 * would silently turn every later RPC into `undefined`.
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

/** Centre point of the first element matching `expression`, or null. */
async function elementCenter(session, expression) {
	const raw = await session.evalJs(`(() => {
		const element = (${expression});
		if (!element) return 'null';
		let rect = element.getBoundingClientRect();
		// Settings and Files are long pages: an element below the fold is real and
		// clickable, it just needs scrolling into view. Only scroll when it is
		// actually out of view — scrolling a header that is already visible would
		// measure a point that is no longer where the control is.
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

/** Real pointer click on an element; throws with `label` when it is unreachable. */
async function click(session, expression, label, { button = 'left' } = {}) {
	const rect = await elementCenter(session, expression);
	if (!rect) throw new Error(`cannot click ${label}: not visible in the viewport`);
	await mouseClick(session, rect.x, rect.y, { button });
	return rect;
}

// ── app-specific helpers ────────────────────────────────────────────────

async function navigate(session, path) {
	await session.send('Page.navigate', { url: `${BASE}${path}` });
}

/**
 * The authenticated shell: not the login card, the header mounted, and the one
 * way back to the desk (P1 deleted the sidebar, so `aside a[href]` no longer
 * exists — this waited on it and timed out for every flow).
 */
async function shellReady(session, timeoutMs = 20000) {
	return waitFor(
		session,
		`(() => {
			const login = !!document.querySelector('input[type="password"]');
			const trigger = !!document.querySelector('header button[aria-keyshortcuts]');
			const home = !!document.querySelector('[data-desktop-home-link]');
			return !login && trigger && home;
		})()`,
		{ timeoutMs }
	);
}

const PALETTE_DIALOG = `document.querySelector('[role="dialog"][aria-modal="true"]')`;
const PALETTE_INPUT = `document.querySelector('input[role="combobox"]')`;

/**
 * Open the palette with Ctrl+K.
 *
 * The first keypress after a cold load can land while Svelte is still binding
 * its document-level listener (the trigger element exists before hydration
 * finishes). Rather than sleeping a guessed number of milliseconds, press the
 * shortcut and wait a bounded time; if nothing appears, press again. The retry
 * is reported as a note so a regression that needs three presses stays visible
 * — and if every attempt fails, the flow fails.
 */
async function openPalette(session) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (await session.evalJs(`!!${PALETTE_DIALOG}`)) return attempt;
		await pressKey(session, 'k', { modifiers: MOD.Ctrl });
		try {
			await waitFor(session, `!!${PALETTE_DIALOG}`, { timeoutMs: 1500, intervalMs: 60 });
			return attempt;
		} catch {
			/* not bound yet: try again */
		}
	}
	throw new Error('the palette did not open after 3 Ctrl+K presses');
}

/**
 * Open the palette with a real pointer click on the top-bar trigger.
 *
 * Same cold-start race as the shortcut: Svelte 5 talks to the app root through
 * delegated listeners, and the trigger element can exist a moment before its
 * click is routed. Retrying a *click* is what a user does when the first one
 * seems to be ignored — and the caller reports the attempt count, so a real
 * regression (three clicks needed) stays visible.
 */
async function openPaletteByPointer(session) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (await session.evalJs(`!!${PALETTE_DIALOG}`)) return attempt;
		await click(
			session,
			`document.querySelector('header button[aria-keyshortcuts]')`,
			'palette trigger'
		);
		try {
			await waitFor(session, `!!${PALETTE_DIALOG}`, { timeoutMs: 1500, intervalMs: 60 });
			return attempt;
		} catch {
			/* not routed yet: try again */
		}
	}
	throw new Error('the palette did not open after 3 pointer clicks');
}

async function paletteState(session) {
	const raw = await session.evalJs(`(() => {
		const input = document.querySelector('input[role="combobox"]');
		const options = [...document.querySelectorAll('[role="option"]')];
		const active = input ? input.getAttribute('aria-activedescendant') : null;
		return JSON.stringify({
			open: !!document.querySelector('[role="dialog"][aria-modal="true"]'),
			combo: !!input,
			value: input ? input.value : null,
			active,
			focusInInput: !!input && document.activeElement === input,
			activeExists: !!(active && document.getElementById(active)),
			options: options.map((option) => ({
				id: option.id,
				text: option.textContent.trim(),
				selected: option.getAttribute('aria-selected')
			}))
		});
	})()`);
	return JSON.parse(raw);
}

/** Row for `name` on the Files listing (a `<tr>`; the name cell is the 2nd). */
const rowExpression = (name) =>
	`[...document.querySelectorAll('table tbody tr')].find((tr) => tr.innerText.includes(${js(name)}))`;

/** The open file context menu (`role="menu"`), if any. */
const MENU = `document.querySelector('[role="menu"]')`;

async function openRowMenuByPointer(session, name) {
	// The menu opens on the row's own `contextmenu` handler; retry once if the
	// very first press lands before hydration, and say so in the output.
	for (let attempt = 1; attempt <= 2; attempt++) {
		if (await session.evalJs(`!!${MENU}`)) return;
		await click(
			session,
			`${rowExpression(name)}?.querySelector('td:nth-child(2)')`,
			`row ${name}`,
			{ button: 'right' }
		);
		try {
			await waitFor(session, `!!${MENU}`, { timeoutMs: 1500, intervalMs: 60 });
			return;
		} catch {
			/* try again */
		}
	}
	throw new Error('the context menu did not open on right-click');
}

const DELETE_ITEM = `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((item) => /^(Delete|删除)$/.test(item.textContent.trim()))`;
const CONFIRM_OVERLAY = `[...document.querySelectorAll('div.fixed.inset-0')].find((node) => node.querySelector('h3'))`;

const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── the run ─────────────────────────────────────────────────────────────

const profile = createProfile('atnas-interactions-');
const edge = launchEdge({ edge: EDGE, port: PORT, profile });

let session;
// Everything this run changes, and the inverse for it. Registered at the moment
// the change is made, so a failing flow cannot leave the appliance dirty.
const cleanup = [];
const onCleanup = (name, run) => cleanup.push({ name, run });

const ctx = {
	base: BASE,
	user: USER,
	filesDir: null,
	probeName: null,
	baseline: {
		locale: null,
		theme: null,
		lang: null,
		setupWizard: null,
		hasSetupWizard: false,
		listing: [],
		trashIds: [],
		trashDirExisted: false
	}
};

try {
	session = await connectCdp({ port: PORT, out: OUT, strictEval: true });
	await session.send('Page.enable');
	await session.send('Runtime.enable');

	// ── login ──
	await navigate(session, '/');
	await sleep(1500);
	const loginStatus = await session.evalJs(
		`fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ username: ${js(USER)}, password: ${js(PASSWORD)} }) }).then((r) => r.status)`
	);
	await navigate(session, '/');
	await shellReady(session);

	// ── baseline ──
	//
	// Taken before the first state-changing action. `hasSetupWizard` matters: on
	// an engine that predates the settings key, skipping the wizard persists
	// nothing and there is nothing to restore.
	const settings = await rpc(session, 'system.settings.get');
	ctx.baseline.hasSetupWizard = Object.prototype.hasOwnProperty.call(settings ?? {}, 'setup_wizard');
	ctx.baseline.setupWizard = settings?.setup_wizard ?? null;
	ctx.baseline.locale = await session.evalJs(`localStorage.getItem('atnas:locale')`);
	ctx.baseline.theme = await session.evalJs(`localStorage.getItem('atnas-theme')`);
	ctx.baseline.lang = await session.evalJs('document.documentElement.lang');

	const root = await api(session, 'GET', '/api/files/browse?path=');
	const mounts = (root.data?.entries ?? []).filter((entry) => entry.is_dir);
	if (mounts.length > 0) {
		ctx.filesDir = mounts[0].name;

		// A crashed earlier run can leave its own probe file behind (it has this
		// gate's reserved prefix). Remove it before the baseline is captured, so
		// "the listing is back to N entries" is measured against a clean box.
		const listingBefore = await api(
			session,
			'GET',
			`/api/files/browse?path=${encodeURIComponent(ctx.filesDir)}`
		);
		const residue = (listingBefore.data?.entries ?? [])
			.map((entry) => entry.name)
			.filter((name) => PROBE_PATTERN.test(name));
		for (const name of residue) {
			const { id } = await trashOne(session, ctx.filesDir, name);
			if (id) await purgeBinEntry(session, ctx.filesDir, id, name);
		}
		if (residue.length > 0) {
			console.log(
				`residue: purged ${residue.length} probe file(s) left by an earlier aborted run: ${residue.join(', ')}`
			);
		}

		const listing = await api(
			session,
			'GET',
			`/api/files/browse?path=${encodeURIComponent(ctx.filesDir)}`
		);
		ctx.baseline.listing = (listing.data?.entries ?? []).map((entry) => entry.name).sort();
		const trash = await api(
			session,
			'GET',
			`/api/files/trash?path=${encodeURIComponent(ctx.filesDir)}`
		);
		ctx.baseline.trashIds = (trash.data?.entries ?? []).map((entry) => entry.id).sort();
		const trashDir = await api(
			session,
			'GET',
			`/api/files/stat?path=${encodeURIComponent(`${ctx.filesDir}/.atnas-trash`)}`
		);
		ctx.baseline.trashDirExisted = trashDir.status === 200;
	}

	console.log(`interaction gate against ${BASE}`);
	console.log(
		`baseline: login ${loginStatus}, locale ${ctx.baseline.lang}, ` +
			`filesystem ${ctx.filesDir ?? '(none)'}, listing ${ctx.baseline.listing.length} entries, ` +
			`recycle bin ${ctx.baseline.trashIds.length} entries, ` +
			`setup_wizard ${ctx.baseline.hasSetupWizard ? 'present' : 'absent'}`
	);

	// ── flow: command palette ──────────────────────────────────────────
	await runFlow('palette', 'Ctrl+K, filter, Enter, Escape, focus restore', async (flow) => {
		await navigate(session, '/');
		await shellReady(session);

		// Readiness and the pointer path in one: clicking the trigger must open
		// the same dialog the shortcut does, and it proves the component is
		// interactive before a keypress is judged.
		const pointerAttempts = await openPaletteByPointer(session);
		const openedByClick = await session.evalJs(`!!${PALETTE_DIALOG}`);
		flow.check('the palette trigger opens the dialog by pointer', openedByClick === true);
		if (pointerAttempts > 1) {
			flow.note(`the pointer click needed ${pointerAttempts} attempts (cold-start binding)`);
		}
		await pressKey(session, 'Escape');
		await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 }).catch(() => {});

		// The keyboard path. Focus is on the trigger, so the focus-restore
		// assertion below is about a known element, not about <body>.
		await session.evalJs(`document.querySelector('header button[aria-keyshortcuts]').focus()`);
		const attempts = await openPalette(session);
		const opened = await paletteState(session);
		await session.shot('palette-open');
		flow.check('Ctrl+K opens the palette dialog', opened.open === true);
		if (attempts > 1) flow.note(`Ctrl+K needed ${attempts} presses (cold-start binding)`);
		flow.check('the search field is a combobox', opened.combo === true);
		flow.check(
			'the palette focuses its search field',
			opened.focusInInput === true,
			`focus in input: ${opened.focusInInput}`
		);
		flow.check(
			'the empty query lists the pages (more than 10)',
			opened.options.length > 10,
			`${opened.options.length} options`
		);

		// Type a page name in Chinese. This is the cross-locale filter: the
		// labels are matched against every locale, so "文件" finds Files even
		// when the UI is in English. The rendered label is in the *current*
		// locale, so the assertion is on the ids and the count, not the text.
		await typeText(session, '\u6587\u4ef6');
		await waitFor(session, `${PALETTE_INPUT}.value === '\u6587\u4ef6'`, { timeoutMs: 4000 });
		const filtered = await paletteState(session);
		await session.shot('palette-filtered');
		flow.check(
			'typing "文件" narrows the result set',
			filtered.options.length > 0 && filtered.options.length < opened.options.length,
			`${opened.options.length} -> ${filtered.options.length}`
		);
		const ids = filtered.options.map((option) =>
			option.id.replace('command-palette-option-', '')
		);
		flow.check(
			'the results are the pages whose labels contain 文件',
			ids.length > 0 && ids.every((id) => ['files', 'filesystems'].includes(id)),
			`ids ${ids.join(', ')}`
		);
		flow.check(
			'aria-activedescendant points at the first result',
			filtered.active === filtered.options[0]?.id,
			`${filtered.active} vs ${filtered.options[0]?.id}`
		);
		flow.check('the active option id resolves to a real element', filtered.activeExists === true);

		// Enter activates the highlighted row. The contract is "the route of the
		// page you selected", so derive the expectation from the id that was
		// actually active rather than hard-coding a page.
		const ROUTE_FOR = { files: '/files', filesystems: '/filesystems' };
		const activeId = filtered.active?.replace('command-palette-option-', '');
		const expectedRoute = ROUTE_FOR[activeId];
		flow.check(
			'the first result is a page this gate knows how to route',
			typeof expectedRoute === 'string',
			`active id ${activeId}`
		);
		await pressKey(session, 'Enter');
		const navigated = await waitFor(session, `location.pathname === ${js(expectedRoute)}`, {
			timeoutMs: 6000
		})
			.then(() => true)
			.catch(() => false);
		flow.check(
			`Enter navigates to ${expectedRoute}`,
			navigated,
			`at ${await session.evalJs('location.pathname')}`
		);
		flow.check(
			'activating a result closes the palette',
			(await session.evalJs(`!!${PALETTE_DIALOG}`)) === false
		);

		// Ctrl+K is a toggle, and Escape restores focus to the trigger.
		await shellReady(session);
		await session.evalJs(`document.querySelector('header button[aria-keyshortcuts]').focus()`);
		await openPalette(session);
		await pressKey(session, 'k', { modifiers: MOD.Ctrl });
		const toggledShut = await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		flow.check('Ctrl+K toggles the palette closed', toggledShut);

		await session.evalJs(`document.querySelector('header button[aria-keyshortcuts]').focus()`);
		await openPalette(session);
		await pressKey(session, 'Escape');
		const closedByEscape = await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		flow.check('Escape closes the palette', closedByEscape);
		flow.check(
			'Escape returns focus to the trigger it was opened from',
			(await session.evalJs(
				`document.activeElement === document.querySelector('header button[aria-keyshortcuts]')`
			)) === true
		);
	});

	// ── flow: palette keyboard navigation ──────────────────────────────
	await runFlow('palette-keys', 'ArrowDown moves aria-activedescendant', async (flow) => {
		await shellReady(session);
		await openPalette(session);
		const start = await paletteState(session);
		flow.check(
			'the first option is active before any arrow key',
			start.active === start.options[0]?.id,
			`active ${start.active}`
		);

		await pressKey(session, 'ArrowDown');
		await waitFor(
			session,
			`${PALETTE_INPUT}.getAttribute('aria-activedescendant') === ${js(start.options[1]?.id)}`,
			{ timeoutMs: 3000 }
		).catch(() => {});
		const first = await paletteState(session);
		flow.check(
			'ArrowDown moves the active option to the second row',
			first.active === start.options[1]?.id,
			`active ${first.active}`
		);

		await pressKey(session, 'ArrowDown');
		await waitFor(
			session,
			`${PALETTE_INPUT}.getAttribute('aria-activedescendant') === ${js(start.options[2]?.id)}`,
			{ timeoutMs: 3000 }
		).catch(() => {});
		const second = await paletteState(session);
		flow.check(
			'two ArrowDowns move it to the third row',
			second.active === start.options[2]?.id,
			`active ${second.active}`
		);
		flow.check(
			'aria-activedescendant resolves to the option it names',
			second.activeExists === true,
			`${second.active} is not in the DOM`
		);
		flow.check(
			'only that option is aria-selected',
			second.options.every(
				(option) => (option.selected === 'true') === (option.id === second.active)
			),
			second.options
				.filter((option) => option.selected === 'true')
				.map((option) => option.id)
				.join(', ')
		);

		// Home/End and the wrap are the same `nextMenuIndex` contract; End is the
		// cheap proof that jumping still works after arrowing.
		await pressKey(session, 'End');
		const atEnd = await waitFor(
			session,
			`${PALETTE_INPUT}.getAttribute('aria-activedescendant') === ${js(start.options[start.options.length - 1]?.id)}`,
			{ timeoutMs: 3000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('End jumps to the last option', atEnd);
		await pressKey(session, 'ArrowDown');
		const wrapped = await waitFor(
			session,
			`${PALETTE_INPUT}.getAttribute('aria-activedescendant') === ${js(start.options[0]?.id)}`,
			{ timeoutMs: 3000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('ArrowDown on the last option wraps to the first', wrapped);

		await pressKey(session, 'Escape');
		await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 3000 }).catch(() => {});
	});

	// ── probe row (created through the files API, cleaned up by inverse) ──
	if (ctx.filesDir) {
		ctx.probeName = `${PROBE_PREFIX}${Date.now()}.txt`;
		const created = await uploadFile(
			session,
			ctx.filesDir,
			ctx.probeName,
			'ATNAS interaction gate probe.\n'
		);
		if (created.status === 200) {
			onCleanup('remove the probe file', async () => {
				const { deleted, id } = await trashOne(session, ctx.filesDir, ctx.probeName);
				if (deleted.status !== 200) return { ok: false, detail: `delete ${deleted.status}` };
				if (!id) return { ok: false, detail: 'delete returned no recycle-bin id' };
				const purged = await purgeBinEntry(session, ctx.filesDir, id, ctx.probeName);
				return purged.status === 200
					? { ok: true }
					: { ok: false, detail: `purge ${purged.status} ${JSON.stringify(purged.data)}` };
			});
		} else {
			ctx.probeName = null;
		}
	}

	// ── flow: file context menu ────────────────────────────────────────
	await runFlow('files-menu', 'right-click and Shift+F10 open role="menu"', async (flow) => {
		if (!ctx.filesDir) {
			flow.check('a filesystem fixture is reachable under /fs', false, 'no directory under /fs');
			return;
		}
		if (!ctx.probeName) {
			flow.check('the probe file was created through the files API', false, 'upload/create failed');
			return;
		}

		await navigate(session, `/files?path=/fs/${ctx.filesDir}`);
		await shellReady(session);
		const rowAppeared = await waitFor(session, `!!${rowExpression(ctx.probeName)}`, {
			timeoutMs: 15000
		})
			.then(() => true)
			.catch(() => false);
		flow.check('the probe row is listed on the Files page', rowAppeared);

		await openRowMenuByPointer(session, ctx.probeName);
		const menu = JSON.parse(
			(await session.evalJs(`(() => {
				const panel = ${MENU};
				if (!panel) return 'null';
				return JSON.stringify({
					role: panel.getAttribute('role'),
					label: panel.getAttribute('aria-label'),
					items: [...panel.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim()),
					focus: document.activeElement === panel
				});
			})()`)) ?? 'null'
		);
		flow.check('right-click opens a menu', menu?.role === 'menu', JSON.stringify(menu));
		await session.shot('files-context-menu');
		flow.check(
			'the menu is named after the row it acts on',
			typeof menu?.label === 'string' && menu.label.includes(ctx.probeName),
			menu?.label
		);
		flow.check('the menu lists real actions', (menu?.items.length ?? 0) > 1, `${menu?.items.length} items`);
		flow.check(
			'the destructive action is one of them',
			(menu?.items ?? []).some((item) => /^(Delete|删除)$/.test(item)),
			(menu?.items ?? []).join(' | ')
		);
		flow.check('the menu panel takes focus when it opens', menu?.focus === true);

		await pressKey(session, 'Escape');
		const closed = await waitFor(session, `!${MENU}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		flow.check('Escape closes the context menu', closed);

		// Keyboard route: focus a control inside the row, then Shift+F10. A click
		// on the row's checkbox is what gives the row focus, exactly as a
		// keyboard user would get there with Tab.
		await click(
			session,
			`${rowExpression(ctx.probeName)}?.querySelector('input[type="checkbox"]')`,
			'row checkbox'
		);
		const rowFocused = await session.evalJs(
			`document.activeElement === ${rowExpression(ctx.probeName)}?.querySelector('input[type="checkbox"]')`
		);
		flow.check('the row control holds focus before the keyboard gesture', rowFocused === true);

		await pressKey(session, 'F10', { modifiers: MOD.Shift });
		const keyboardMenu = await waitFor(session, `!!${MENU}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		flow.check('Shift+F10 opens the same menu from the keyboard', keyboardMenu);
		if (keyboardMenu) {
			flow.check(
				'the keyboard-opened menu is the row menu',
				(await session.evalJs(
					`(${MENU}.getAttribute('aria-label') || '').includes(${js(ctx.probeName)})`
				)) === true
			);
		}
		await pressKey(session, 'Escape');
		await waitFor(session, `!${MENU}`, { timeoutMs: 4000 }).catch(() => {});
	});

	// ── flow: list/grid toggle through the actual toolbar ─────────────
	await runFlow('files-view-toggle', 'the Files toolbar switches list and grid views', async (flow) => {
		if (!ctx.filesDir) {
			flow.check('a filesystem fixture is reachable under /fs', false, 'no directory under /fs');
			return;
		}
		if (!ctx.probeName) {
			flow.check('the probe file was created through the files API', false, 'upload/create failed');
			return;
		}
		await navigate(session, `/files?path=/fs/${ctx.filesDir}`);
		await shellReady(session);
		const listed = await waitFor(session, `!!${rowExpression(ctx.probeName)}`, { timeoutMs: 15000 })
			.then(() => true)
			.catch(() => false);
		flow.check('the directory opens in list view with the probe row', listed);
		flow.check(
			'the list view exposes the grid toggle',
			(await session.evalJs(`!!document.querySelector('button[aria-label="Grid view"]')`)) === true
		);
		await click(session, `document.querySelector('button[aria-label="Grid view"]')`, 'the Grid view button');
		const gridShown = await waitFor(
			session,
			`!!document.querySelector('[role="group"][aria-label="File grid"]')`,
			{ timeoutMs: 5000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('clicking Grid renders the file grid', gridShown);
		await click(session, `document.querySelector('button[aria-label="List view"]')`, 'the List view button');
		const listShown = await waitFor(session, `!!${rowExpression(ctx.probeName)}`, { timeoutMs: 5000 })
			.then(() => true)
			.catch(() => false);
		flow.check('clicking List returns to the row table', listShown);
	});

	// ── flow: delete + undo ────────────────────────────────────────────
	await runFlow('delete-undo', 'delete through the page, then press Restore', async (flow) => {
		if (!ctx.filesDir) {
			flow.check('a filesystem fixture is reachable under /fs', false, 'no directory under /fs');
			return;
		}
		if (!ctx.probeName) {
			flow.check('the probe file was created through the files API', false, 'upload/create failed');
			return;
		}

		await navigate(session, `/files?path=/fs/${ctx.filesDir}`);
		await shellReady(session);
		await waitFor(session, `!!${rowExpression(ctx.probeName)}`, { timeoutMs: 15000 });

		// Chosen path: the UI. The most valuable wiring in the suite is the one an
		// operator can reach, so the row menu → confirmation → toast → restore is
		// driven by real clicks. (If this ever becomes brittle, the fallback is
		// the same API the page calls; it is deliberately not used while the UI
		// path works, because an API-only test would not prove the page's own
		// wiring.)
		await openRowMenuByPointer(session, ctx.probeName);
		await click(session, DELETE_ITEM, 'the menu Delete entry');
		const confirmShown = await waitFor(
			session,
			`(() => {
				const overlay = ${CONFIRM_OVERLAY};
				return !!overlay && overlay.innerText.includes(${js(ctx.probeName)});
			})()`,
			{ timeoutMs: 5000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('choosing Delete asks for confirmation and names the file', confirmShown);

		await click(
			session,
			`(() => {
				const overlay = ${CONFIRM_OVERLAY};
				if (!overlay) return null;
				return [...overlay.querySelectorAll('button')].find((button) => /^(Delete|删除)$/.test(button.textContent.trim()));
			})()`,
			'the dialog Delete button'
		);

		const gone = await waitFor(session, `!${rowExpression(ctx.probeName)}`, { timeoutMs: 8000 })
			.then(() => true)
			.catch(() => false);
		flow.check('confirming the delete removes the row from the listing', gone);

		// The row disappears when the listing refresh lands; the toast is offered
		// after that refresh resolves, so the two DOM updates are not one frame.
		// Wait for the toast itself instead of reading the moment the row is gone
		// (that read raced the toast render and was the one flaky assertion here).
		const toastAppeared = await waitFor(
			session,
			`[...document.querySelectorAll('[role="alert"]')].some((alert) => alert.innerText.includes(${js(ctx.probeName)}))`,
			{ timeoutMs: 8000 }
		)
			.then(() => true)
			.catch(() => false);
		const toast = toastAppeared
			? JSON.parse(
					(await session.evalJs(`(() => {
						const named = [...document.querySelectorAll('[role="alert"]')].find((alert) => alert.innerText.includes(${js(ctx.probeName)}));
						if (!named) return 'null';
						const buttons = [...named.querySelectorAll('button')];
						const action = buttons.find((button) => !button.getAttribute('aria-label'));
						return JSON.stringify({
							text: named.innerText.trim(),
							actionLabel: action ? action.textContent.trim() : null,
							actionCount: buttons.filter((button) => !button.getAttribute('aria-label')).length
						});
					})()`)) ?? 'null'
				)
			: null;
		flow.check(
			'a toast reports the file was moved to the recycle bin',
			typeof toast?.text === 'string' && toast.text.includes(ctx.probeName),
			toast?.text
		);
		flow.check(
			'the toast offers exactly one action (Restore)',
			toast?.actionCount === 1 && /^(Restore|恢复|Undo|撤销)$/.test(toast?.actionLabel ?? ''),
			`label ${toast?.actionLabel}, ${toast?.actionCount} actions`
		);
		await session.shot('delete-toast');

		await click(
			session,
			`(() => {
				const alert = [...document.querySelectorAll('[role="alert"]')].find((node) => node.innerText.includes(${js(ctx.probeName)}));
				if (!alert) return null;
				return [...alert.querySelectorAll('button')].find((button) => !button.getAttribute('aria-label'));
			})()`,
			'the toast Restore action'
		);

		const restored = await waitFor(session, `!!${rowExpression(ctx.probeName)}`, {
			timeoutMs: 10000
		})
			.then(() => true)
			.catch(() => false);
		flow.check('pressing Restore puts the file back in the listing', restored);
		const undoneToast = await waitFor(
			session,
			`/Undone|已撤销/.test(document.body.innerText)`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the toast layer confirms the undo ran', undoneToast);

		const onDisk = await api(
			session,
			'GET',
			`/api/files/browse?path=${encodeURIComponent(ctx.filesDir)}`
		);
		flow.check(
			'the engine lists the restored file (not just the DOM)',
			(onDisk.data?.entries ?? []).some((entry) => entry.name === ctx.probeName),
			onDisk.status
		);
	});

	// ── flow: locale + theme switch ────────────────────────────────────
	await runFlow('locale-theme', 'switch language and theme without a reload', async (flow) => {
		await navigate(session, '/settings');
		await shellReady(session);
		await waitFor(
			session,
			`!!document.querySelector('[data-settings-section="general.appearance"]')`,
			{ timeoutMs: 15000 }
		);
		// A JS marker survives a live switch and dies on a reload; that is what
		// makes "did the page reload?" an observable fact.
		await session.evalJs(`window.__atnasGateMarker = 'alive'`);

		const appearanceLabel = () =>
			session.evalJs(
				`document.querySelector('[data-settings-section="general.appearance"] h2')?.textContent.trim() ?? null`
			);
		// The shell's own chrome, not the page body: this proves the locale switch
		// re-renders the frame around the page too. It used to read the sidebar's
		// Settings link; P1 deleted the sidebar, so it reads the top bar's title,
		// which is the same shell chrome (and is outside `main`).
		const shellLabel = () =>
			session.evalJs(
				`document.querySelector('header [data-shell-title]')?.textContent.trim() ?? ''`
			);
		const lang = () => session.evalJs('document.documentElement.lang');
		const marker = () => session.evalJs('window.__atnasGateMarker ?? null');

		const LANGUAGE_BUTTONS = `[...document.querySelectorAll('[data-settings-section="general.appearance"] button[aria-pressed]')]`;
		const languageCount = await session.evalJs(`${LANGUAGE_BUTTONS}.length`);
		flow.check('the language control offers both locales', languageCount === 2, `${languageCount} buttons`);

		const originalLang = await lang();

		// English.
		await click(session, `${LANGUAGE_BUTTONS}[0]`, 'the English language button');
		const toEnglish = await waitFor(session, `document.documentElement.lang === 'en'`, {
			timeoutMs: 5000
		})
			.then(() => true)
			.catch(() => false);
		flow.check('switching to English sets <html lang>', toEnglish, await lang());
		const englishLabel = await appearanceLabel();
		flow.check(
			'the page label is re-rendered in English',
			englishLabel === 'Appearance',
			englishLabel
		);
		flow.check(
			'the shell title is re-rendered in English',
			(await shellLabel()) === 'Settings',
			await shellLabel()
		);
		flow.check('the page did not reload while switching to English', (await marker()) === 'alive');
		await session.shot('locale-en');

		// Chinese.
		await click(session, `${LANGUAGE_BUTTONS}[1]`, 'the Chinese language button');
		const toChinese = await waitFor(session, `document.documentElement.lang === 'zh-CN'`, {
			timeoutMs: 5000
		})
			.then(() => true)
			.catch(() => false);
		flow.check('switching back to Chinese sets <html lang>', toChinese, await lang());
		const chineseLabel = await appearanceLabel();
		flow.check(
			'the page label is re-rendered in Chinese',
			chineseLabel === '\u5916\u89c2',
			chineseLabel
		);
		flow.check(
			'the label differs between the two locales',
			englishLabel !== chineseLabel,
			`en ${englishLabel} vs zh ${chineseLabel}`
		);
		flow.check('the page did not reload while switching to Chinese', (await marker()) === 'alive');
		await session.shot('locale-zh');

		// Restore the operator's language. Not counted as a pass/fail: this is
		// cleanup, and the final state is asserted in the cleanliness flow.
		if ((await lang()) !== originalLang) {
			const index = originalLang === 'en' ? 0 : 1;
			await click(session, `${LANGUAGE_BUTTONS}[${index}]`, 'the original language button');
			await waitFor(session, `document.documentElement.lang === ${js(originalLang)}`, {
				timeoutMs: 5000
			}).catch(() => {});
		}

		// Theme: the topbar profile menu's first entry toggles it, and the choice
		// is persisted to localStorage.
		const wasDark = await session.evalJs(
			`document.documentElement.classList.contains('dark')`
		);
		await click(session, `document.querySelector('#topbar-profile-trigger')`, 'the profile menu trigger');
		await waitFor(session, `!!document.querySelector('#topbar-profile-menu')`, { timeoutMs: 4000 });
		await click(
			session,
			`document.querySelector('#topbar-profile-menu [role="menuitem"]')`,
			'the theme menu item'
		);
		const toggled = await waitFor(
			session,
			`document.documentElement.classList.contains('dark') === ${!wasDark}`,
			{ timeoutMs: 4000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the account menu toggles the theme', toggled, `was dark=${wasDark}`);
		flow.check(
			'the theme choice is persisted for the browser',
			(await session.evalJs(`localStorage.getItem('atnas-theme')`)) === (wasDark ? 'light' : 'dark')
		);

		// Toggle back; the storage key itself is restored to its exact original
		// value (including "no key") by the cleanliness flow.
		await click(session, `document.querySelector('#topbar-profile-trigger')`, 'the profile menu trigger');
		await waitFor(session, `!!document.querySelector('#topbar-profile-menu')`, { timeoutMs: 4000 });
		await click(
			session,
			`document.querySelector('#topbar-profile-menu [role="menuitem"]')`,
			'the theme menu item'
		);
		const restoredTheme = await waitFor(
			session,
			`document.documentElement.classList.contains('dark') === ${wasDark}`,
			{ timeoutMs: 4000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the theme toggles back to its original value', restoredTheme);
		flow.check('the page did not reload during any of the switching', (await marker()) === 'alive');
	});

	// ── flow: first-run wizard ─────────────────────────────────────────
	await runFlow('welcome', '/welcome step indicator, Next, Skip setup', async (flow) => {
		// Register the restore before the write it restores.
		onCleanup('restore the setup_wizard settings value', async () => {
			if (!ctx.baseline.hasSetupWizard) {
				return { ok: true, detail: 'the engine has no setup_wizard key; nothing was persisted' };
			}
			await rpc(session, 'system.settings.update', {
				setup_wizard: ctx.baseline.setupWizard
			});
			const after = await rpc(session, 'system.settings.get');
			return deepEqual(after?.setup_wizard, ctx.baseline.setupWizard)
				? { ok: true }
				: { ok: false, detail: `still ${JSON.stringify(after?.setup_wizard)}` };
		});

		await navigate(session, '/welcome');
		await shellReady(session);
		const stepsReady = await waitFor(
			session,
			`document.querySelectorAll('nav[aria-label] ol li').length > 1`,
			{ timeoutMs: 15000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the wizard renders a step indicator', stepsReady);

		const steps = JSON.parse(
			(await session.evalJs(`(() => {
				const items = [...document.querySelectorAll('nav[aria-label] ol li')];
				const current = items.findIndex((item) => item.getAttribute('aria-current') === 'step');
				const skipButton = [...document.querySelectorAll('button')].find((button) => /^(Skip setup|跳过设置)$/.test(button.textContent.trim()));
				return JSON.stringify({
					count: items.length,
					current,
					headings: items.map((item) => item.textContent.trim()),
					heading: document.querySelector('#welcome-step-heading')?.textContent.trim() ?? null,
					skip: !!skipButton,
					skipDisabled: skipButton ? skipButton.disabled : null
				});
			})()`)) ?? 'null'
		);
		flow.check('the indicator marks exactly one current step', steps?.current === 0, `current ${steps?.current}`);
		flow.check(
			'the step heading matches the current step',
			typeof steps?.heading === 'string' &&
				steps.heading.length > 0 &&
				(steps.headings?.[steps.current] ?? '').includes(steps.heading),
			`${steps?.heading} vs ${steps?.headings?.[steps.current]}`
		);
		flow.check('Skip setup is offered', steps?.skip === true);
		// The wizard renders before its settings load finishes, and Skip setup is
		// disabled until then. Clicking a disabled button is a no-op that would
		// look like "Skip is broken", so wait for the control to be usable — the
		// state a user would see a moment later.
		const skipReady = await waitFor(
			session,
			`(() => {
				const button = [...document.querySelectorAll('button')].find((node) => /^(Skip setup|跳过设置)$/.test(node.textContent.trim()));
				return !!button && button.disabled === false;
			})()`,
			{ timeoutMs: 15000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('Skip setup is enabled once the wizard has finished loading', skipReady);

		const firstHeading = steps?.heading;
		await click(
			session,
			`[...document.querySelectorAll('button')].find((button) => /^(Next|下一步)$/.test(button.textContent.trim()))`,
			'the wizard Next button'
		);
		const advanced = await waitFor(
			session,
			`(() => {
				const items = [...document.querySelectorAll('nav[aria-label] ol li')];
				return items.findIndex((item) => item.getAttribute('aria-current') === 'step') === 1;
			})()`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('Next advances the current step from 1 to 2', advanced);
		const afterNext = JSON.parse(
			(await session.evalJs(`(() => {
				const items = [...document.querySelectorAll('nav[aria-label] ol li')];
				const current = items.findIndex((item) => item.getAttribute('aria-current') === 'step');
				return JSON.stringify({
					current,
					heading: document.querySelector('#welcome-step-heading')?.textContent.trim() ?? null,
					currentText: items[current]?.textContent.trim() ?? ''
				});
			})()`)) ?? 'null'
		);
		flow.check(
			'step 2 shows its own heading',
			typeof afterNext?.heading === 'string' &&
				afterNext.heading !== firstHeading &&
				(afterNext.currentText ?? '').includes(afterNext.heading),
			`${afterNext?.heading}`
		);
		await session.shot('welcome-step2');

		// `goTo` persists the new step in the background. Wait for that write to
		// be visible in the settings document before the next click, so the two
		// writes cannot land out of order (Skip would otherwise be overwritten by
		// a slower "step: admin" write, and the run would be flaky for a reason
		// that has nothing to do with the feature).
		if (ctx.baseline.hasSetupWizard) {
			const nextPersisted = await waitFor(
				session,
				`(${rpcExpression('system.settings.get')}).then((s) => s?.setup_wizard?.step === 'admin')`,
				{ timeoutMs: 8000 }
			)
				.then(() => true)
				.catch(() => false);
			flow.check('Next persisted the new step to the settings document', nextPersisted);
		}

		// Skip setup is the write that must be restored: it persists
		// `skipped: true`, which would flip this appliance back into setup.
		await click(
			session,
			`[...document.querySelectorAll('button')].find((button) => /^(Skip setup|跳过设置)$/.test(button.textContent.trim()))`,
			'the Skip setup button'
		);
		const skipped = await waitFor(session, `location.pathname === '/'`, { timeoutMs: 8000 })
			.then(() => true)
			.catch(() => false);
		flow.check(
			'Skip setup leaves the wizard for the dashboard',
			skipped,
			await session.evalJs('location.pathname')
		);

		const stored = await rpc(session, 'system.settings.get');
		if (ctx.baseline.hasSetupWizard) {
			flow.check(
				'skipping persisted to the settings document',
				stored?.setup_wizard?.skipped === true,
				JSON.stringify(stored?.setup_wizard)
			);
		} else {
			flow.check(
				'nothing was persisted on an engine without the setup key',
				stored?.setup_wizard === undefined,
				JSON.stringify(stored?.setup_wizard)
			);
		}
	});

	// ── flow: not-found / error path ───────────────────────────────────
	await runFlow('not-found', 'an unknown route paints a real 404 page', async (flow) => {
		const unknown = `/this-route-does-not-exist-${Date.now()}`;
		await navigate(session, unknown);
		await shellReady(session);
		const notFound = await waitFor(session, `!!document.querySelector('h1')`, {
			timeoutMs: 15000
		})
			.then(() => true)
			.catch(() => false);
		flow.check('the unknown route renders a heading', notFound);
		const page = JSON.parse(
			(await session.evalJs(`JSON.stringify({
				path: location.pathname,
				h1: document.querySelector('h1')?.textContent.trim() ?? null,
				text: document.body.innerText.trim(),
				dialog: !!document.querySelector('[role="dialog"]')
			})`)) ?? 'null'
		);
		flow.check('the heading is the 404 status', page?.h1 === '404', page?.h1);
		flow.check(
			'the page says Not Found rather than staying blank',
			/404/.test(page?.h1 ?? '') && /Not\s*Found/.test(page?.text ?? '') && (page?.text ?? '').length > 20,
			// The detail quotes the TAIL, not a 400-char prefix: on a stack that
			// boots without storage the shell paints its boot-phase banners above
			// the content, so a prefix window can end before the 404 region starts
			// and make a page that does say "Not Found" look blank (run 48944829167).
			(page?.text ?? '').slice(-60)
		);
		flow.check('the unknown route is kept in the address bar', page?.path === unknown, page?.path);
		flow.check('no dialog or overlay is left open', page?.dialog === false);
		await session.shot('not-found');
	});

	// ── flow: cleanliness (runs the inverses, then asserts the baseline) ──
	await runFlow('cleanliness', 'the appliance is back to its pre-run state', async (flow) => {
		await navigate(session, '/');
		await shellReady(session);

		// Run every inverse, newest first.
		for (const step of [...cleanup].reverse()) {
			let outcome;
			try {
				outcome = (await step.run()) ?? { ok: true };
			} catch (error) {
				outcome = { ok: false, detail: error.message };
			}
			flow.check(`cleanup: ${step.name}`, outcome.ok === true, outcome.detail);
		}

		// Restore the browser-local preferences to exactly what they were
		// (including "no key at all"), then reload once so the document reflects
		// it.
		await session.evalJs(`(() => {
			if (${js(ctx.baseline.locale)} === null) localStorage.removeItem('atnas:locale');
			else localStorage.setItem('atnas:locale', ${js(ctx.baseline.locale)});
			if (${js(ctx.baseline.theme)} === null) localStorage.removeItem('atnas-theme');
			else localStorage.setItem('atnas-theme', ${js(ctx.baseline.theme)});
		})()`);
		await navigate(session, '/');
		await shellReady(session);

		if (ctx.filesDir) {
			const listing = await api(
				session,
				'GET',
				`/api/files/browse?path=${encodeURIComponent(ctx.filesDir)}`
			);
			const names = (listing.data?.entries ?? []).map((entry) => entry.name).sort();
			flow.check(
				`cleanup: the filesystem listing is back to ${ctx.baseline.listing.length} entries`,
				deepEqual(names, ctx.baseline.listing),
				`${names.join(',')} vs ${ctx.baseline.listing.join(',')}`
			);
			const trash = await api(
				session,
				'GET',
				`/api/files/trash?path=${encodeURIComponent(ctx.filesDir)}`
			);
			const ids = (trash.data?.entries ?? []).map((entry) => entry.id).sort();
			flow.check(
				'cleanup: no recycle-bin entry was left behind',
				deepEqual(ids, ctx.baseline.trashIds),
				`${ids.join(',')} vs ${ctx.baseline.trashIds.join(',')}`
			);

			// The engine creates `<mount>/.atnas-trash` on the first delete. If it
			// did not exist before this run, it is test residue; removing it is
			// guarded on the bin being empty (asserted just above), so it can never
			// delete somebody else's entry.
			if (!ctx.baseline.trashDirExisted && ids.length === 0) {
				const stat = await api(
					session,
					'GET',
					`/api/files/stat?path=${encodeURIComponent(`${ctx.filesDir}/.atnas-trash`)}`
				);
				if (stat.status === 200) {
					const removed = await api(
						session,
						'DELETE',
						`/api/files?path=${encodeURIComponent(`${ctx.filesDir}/.atnas-trash`)}&permanent=true`
					);
					flow.check(
						'cleanup: the empty recycle-bin directory the run created is removed',
						removed.status === 200,
						`status ${removed.status} ${JSON.stringify(removed.data)}`
					);
				}
			}
		}

		const afterSettings = await rpc(session, 'system.settings.get');
		flow.check(
			'cleanup: setup_wizard is back to the value it had before the run',
			ctx.baseline.hasSetupWizard
				? deepEqual(afterSettings?.setup_wizard, ctx.baseline.setupWizard)
				: afterSettings?.setup_wizard === undefined,
			JSON.stringify(afterSettings?.setup_wizard)
		);
		flow.check(
			'cleanup: the browser locale is back to its original value',
			(await session.evalJs(`localStorage.getItem('atnas:locale')`)) === ctx.baseline.locale
		);
		flow.check(
			'cleanup: the theme is back to its original value',
			(await session.evalJs(`localStorage.getItem('atnas-theme')`)) === ctx.baseline.theme
		);
		flow.check(
			'cleanup: <html lang> is back to its original value',
			(await session.evalJs('document.documentElement.lang')) === ctx.baseline.lang
		);
		await session.shot('clean-state');
	});
} catch (error) {
	// Only reached when the harness itself could not run (browser, login).
	const flow = newFlow('harness', 'the gate could start');
	flow.check('the gate connected, logged in and read the baseline', false, error.message);
} finally {
	try {
		session?.close();
	} catch {
		/* already closed */
	}
	await closeEdge(edge, profile);
}

// ── per-flow summary ────────────────────────────────────────────────────
//
// One line per flow, because "3 assertions failed" does not tell an operator
// which feature to look at. A skipped flow is visible as SKIP with its reason.
const failed = flows.filter((flow) => flow.failures.length > 0);
const skipped = flows.filter((flow) => flow.skipped);
const ran = flows.filter((flow) => !flow.skipped);
const ranAsserts = ran.reduce((sum, flow) => sum + flow.passes + flow.failures.length, 0);

console.log('\n=== flow results ===');
for (const flow of flows) {
	if (flow.skipped) {
		console.log(`  SKIP  ${flow.name.padEnd(14)} ${flow.skipped}`);
	} else if (flow.failures.length > 0) {
		console.log(
			`  FAIL  ${flow.name.padEnd(14)} ${flow.passes}/${flow.passes + flow.failures.length} assertions`
		);
		for (const failure of flow.failures) console.log(`          - ${failure}`);
	} else {
		console.log(`  PASS  ${flow.name.padEnd(14)} ${flow.passes} assertions`);
	}
}
// A skipped flow is not a passed flow, so the verdict is never plain PASS once
// something was skipped. Two kinds of skip exist and they are not the same claim:
//
//   PARTIAL     the appliance lacks something the flow needs (a mounted
//               filesystem, a writable probe file). Exit 0 — the gates that did
//               run really ran — but the line must be quoted as "N assertions in
//               M flows, K skipped", never as "8 flows / 75 assertions".
//   INCOMPLETE  `--only` narrowed the run. Exit 2: a debug run cannot be cited
//               as coverage. (On the hermetic stack this is what a run with
//               skipped flows used to look like: `PASS — 55 assertions in
//               8 flows, 0 failed, 2 skipped`, exit 0.)
if (failed.length > 0) {
	console.log(
		`\nFAIL — ${ranAsserts} assertions in ${ran.length} flows, ` +
			`${failed.length} failed, ${skipped.length} skipped`
	);
	process.exit(1);
}

if (skipped.length > 0) {
	const debug = Boolean(ONLY);
	console.log(
		`\n${debug ? 'INCOMPLETE' : 'PARTIAL'} — ${ranAsserts} assertions in ${ran.length} flows, ` +
			`0 failed, ${skipped.length} skipped (${skipped.map((flow) => flow.name).join(', ')})`
	);
	console.log(
		debug
			? '  --only was used: this run covers a subset and cannot be quoted as a gate pass'
			: '  a skipped flow covers nothing: quote the assertion and ran-flow counts, never the total flow count'
	);
	if (debug) process.exit(2);
} else {
	console.log(`\nPASS — ${ranAsserts} assertions in ${ran.length} flows, 0 failed, 0 skipped`);
}
