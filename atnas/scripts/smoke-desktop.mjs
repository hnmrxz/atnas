#!/usr/bin/env node
// ATNAS desktop acceptance gate — the third browser gate, now the R2 acceptance
// proof (DESKTOP.md §5 / "R2 冻结契约" C9).
//
// ## Why this file was rewritten
//
// R1 shipped this gate with two honest SKIPs (`Escape closes a window` and
// `minimized windows stop polling`) because the features did not exist yet. The
// R2 task book closes that door: **"本轮实现范围内不能有 SKIP"**. So every flow
// below either proves its assertion with real input or FAILS naming the exact
// contract that is missing. There is no third state for a feature in scope.
//
// The only exceptions are the two the task book itself excludes — device/viewport
// adaptation and physical hardware. Those are printed in a separate
// `NOT IMPLEMENTED (out of scope)` section and are NEVER mixed into the pass
// count or the exit code. `flow.checkOut()` is the only way to record one.
//
// ## Exit codes (a skipped run is not a pass)
//
//   0  PASS        every selected flow ran; zero failures, zero skips
//   1  FAIL        at least one assertion failed
//   2  INCOMPLETE  flows were skipped (only `--only` can do that), so this run
//                  covers a subset. It stays usable for debugging, but it must
//                  never be quoted as a gate pass: the word PASS is not printed.
//
// Before this, `--only shell` printed `PASS — ... 35 skipped` and exited 0, so a
// debug run could be cited as proof of 36 flows. Exit code and wording now agree.
//
// ## The rule this gate is built on
//
// **Real input, observable result.** Every assertion drives
// `Input.dispatchMouseEvent` / `dispatchKeyEvent` / `Input.insertText` through
// `./lib/cdp.mjs` — never `element.click()`, never a synthetic
// `dispatchEvent(new MouseEvent(...))`, never "the DOM state looks right". A
// window that "should" have moved is asserted by reading
// `getBoundingClientRect()` back and comparing it to the drag delta; a modal that
// "should" have closed is asserted by the window still being there and the modal
// not. This is the distinction the R1 gate documented and the task book restates:
// a DOM mutation is not a user action, and a state snapshot is not a result.
//
// ## The 20 task-book assertions → the flows that prove them
//
//   A1  shell             /desktop renders inside the shell; icon grid + dock +
//                         taskbar visible; no page-level horizontal scroll @1440
//   A2  window-open       files + apps + a third app open together, each window
//                         renders its OWN page content (not the same view twice)
//   A3  window-move       real title-bar drag of a known delta; the rect moved by
//                         that delta (the assertion R1 could not make)
//   A4  window-resize     real corner-handle drag; both dimensions changed
//   A5  window-maximize   double-click title bar → rect == workspace; double-click
//                         again → the previous rect returns (equality)
//   A6  window-minimize   minimize → gone from DOM + taskbar says `minimized`;
//                         taskbar click → back with its geometry intact
//   A7  files-two-dirs    two files windows, different directories, each listing
//                         its own path; neither changes the other
//   A8  files-modal       New Folder dialog: type, confirm, listing gained it
//   A9  files-drawer      file properties: the panel names the entry
//   A10 apps-wizard       template create dialog, one step, review summary shows
//                         ports AND the data location
//   A11 apps-drawer       an app's detail drawer opens and names the app
//   A12 escape-ladder     with a window open, one Escape closes only the modal;
//                         the window stays (and a second Escape still does not
//                         close it — C7 says Escape never closes a window)
//   A13 focus-restore     after the modal closes, document.activeElement is the
//                         control that opened it
//   A14 unsaved-confirm   Escape over a dialog WITH edits asks before discarding
//   A15 minimized-polling  the hosted page's polling RPC stops after minimize
//   A16 background-polling a visible-but-unfocused window's polling is stopped or
//                         reduced — whichever the build does is named
//   A17 logout-clears     sign out → no window remains, persisted key gone
//   A18 readonly-denial   readonly cannot open an admin page through ANY entry
//                         point (dock, grid, launcher, palette, ?app=, route)
//   A19 viewport-phone    375px: usable desktop, no horizontal overflow, dock
//                         reachable  [device adaptation — out-of-scope section
//                         when unimplemented]
//   A20 viewport-tablet-pc 820px + 1440px  [820 = out-of-scope section]
//   A21 viewport-phone-model  phone (<640): one full-screen app, stack + back,
//                         bottom bar, app switcher, long-press menu — IN SCOPE
//                         since R2.1-07, driven with Input.dispatchTouchEvent
//   A22 viewport-tablet-split  820px: two windows tile as a split view, no
//                         resize handles, 44px chrome — IN SCOPE since R2.1-07
//
// ## A1.1 — the desktop ENTRY story (A23–A30, appended)
//
// R2 proved the window model and R2.1 the phone/tablet presentations. R123
// rewrote A23–A28 / A30 for the single-desk product: the classic console (its
// sidebar, its mobile drawer and the account-menu desktop ↔ classic switch) was
// removed, so a management route only ever renders one shell. These flows keep
// the original acceptance duties — entry points, a way back to the desk, reload
// persistence, browser history, deep links, the role matrix and the phone's own
// chrome — and assert them against the product that exists now. A29 is unchanged.
//
//   A23 single-desk-shell    one management shell: `data-shell-mode="desktop"`,
//                            no `#app-sidebar`, no drawer trigger, no classic
//                            status-bar entry and no `a[data-shell-mode]` link in
//                            the account menu; dock/taskbar/launcher remain
//   A24 desk-return          every management route reached directly has exactly
//                            one visible top-bar home link to /desktop (also 820px)
//   A25 desk-reload          a reload keeps the route, its query, the login
//                            session and the persisted window set
//   A26 desk-history         browser back/forward walk real page navigation
//                            (launcher → /settings → back → forward) in one shell
//   A27 deep-links           `?path=` stays on `/files`, `?app=` opens a seeded
//                            window on the desk, `?file=` is read as a seed and an
//                            absent entry does not blank the page
//   A28 role-policy          admin's launcher reaches settings/users/storage and
//                            admin-only pages; readonly's launcher exposes none of
//                            them, may open allowed pages, returns via the home
//                            link, and `/logs` is still denied on direct navigation
//   A29 session-expiry       unchanged: a server-side revocation drops the UI to
//                            sign-in with no window and no persisted set, and
//                            re-authenticating lands on the DESKTOP
//   A30 phone-single-shell   375px: the four-entry bottom bar (首页/照片/文件/更多)
//                            and the touch window switcher; no sidebar, no drawer
//                            trigger and no classic marker anywhere
//
// The marker these read: `div[data-shell-mode]` is always `desktop` on a
// management route; there are no `a[data-shell-mode]` links any more (asserted
// absent). Selectors still carry the element type so "the document's mode" and
// "the way to the other mode" can never answer for each other.
//
// ## Contract under test (read from webui/src/lib on the R2 branch, not invented)
//
// The window frame and the store are the R2 freeze's own implementation, so the
// gate reads the attributes they publish rather than inventing a second contract:
//
//   desktop root     `[data-desktop-root]`; window layer `[data-desktop-windows]`
//                    (the workspace, measured by the page itself)
//   dock/grid        `[data-desktop-app="<pageId>"]` (dock, icon grid, launcher)
//   launcher         `[data-desktop-launcher]`, trigger in the taskbar
//   window           `[data-window-id="dw:<appId>:<seq>"]` with
//                    `data-window-app`, `data-window-page`,
//                    `data-window-state="open|minimized|maximized"`,
//                    `data-window-active`, `data-window-z`,
//                    `data-window-bounds="x,y,w,h"` (workspace coordinates)
//   chrome           `[data-window-titlebar]`, `[data-window-title]`,
//                    `[data-window-action="maximize|restore|minimize|close"]`,
//                    eight `[data-window-resize="n|s|e|w|ne|nw|se|sw"]`
//   taskbar          `[data-taskbar-window="<windowId>"]` with
//                    `data-window-state`, `data-tabbar-active`/aria-pressed
//   surfaces         bits-ui primitives: `[data-slot="dialog-content"]` (modal),
//                    `[data-slot="drawer-content"]` + `[data-drawer-side]`
//                    (drawer). A drawer is ALSO accepted as an edge-anchored
//                    modal (the AppDetailDrawer composes Dialog.Content with
//                    `right-0 top-0 h-dvh`), which is what that component does.
//   files rows       `[data-file-index]` inside `[data-window-body]`
//   persistence      `nasty:desktop_windows:v2[:<owner>]` (v1 accepted: an older
//                    build persists `nasty:desktop_windows:v1`)
//
// Anything this gate needs that the build does not publish is REPORTED as a
// missing contract in the failure text — that list is the useful part of an early
// run, because it tells the implementing agent the exact hook to add.
//
// ## Re-runnable after a crash, and the appliance must stay byte-identical
//
// The pattern is copied from `smoke-interactions.mjs`, because that gate already
// solved it:
//
//   1. **Baseline first** — before anything is created: the user list, the
//      session list, the `/fs` root and `<fs>` listings, that filesystem's
//      recycle-bin ids, and the browser locale/theme/lang.
//   2. **Reserved prefix purge before the baseline** — everything this gate
//      creates is named `atnas-r2-gate-*`. At startup, leftovers from an aborted
//      earlier run are recognised by that prefix and purged (users by name,
//      entries by listing + bin), so "the listing is back to N entries" is
//      measured against a clean box.
//   3. **Inverse registered at the moment of mutation** — the probe directory's
//      delete/purge, the readonly probe account's deletion and every minted
//      session's revocation are registered the instant they are created, so the
//      flow that fails is still cleaned up.
//   4. **`cleanliness` runs them newest-first, then asserts the appliance is
//      observably back at the baseline** — same listing, same bin, same users, no
//      extra session, no window, no persisted key, and the viewport override
//      cleared. A leftover fails the gate by name.
//
// The browser profile is a fresh temp dir per run, so browser-local state cannot
// leak between runs; the appliance state above is what could.
//
// Usage:
//   node atnas/scripts/smoke-desktop.mjs --base https://<host> --password <pw>
//        [--readonly-user name --readonly-password pw] [--out dir] [--only flow]
//
// Exit code 0 = every in-scope assertion passed. Non-zero = at least one failed
// (a missing feature is a failure, never a skip).

import { join } from 'node:path';
import { createServer } from 'node:net';

import {
	DEFAULT_EDGE,
	MOD,
	clearViewport,
	closeEdge,
	connectCdp,
	createProfile,
	launchEdge,
	mouseClick,
	mouseDoubleClick,
	mouseDrag,
	mouseMove,
	parseArgs,
	pressKey,
	setViewport,
	sleep,
	startNetworkRecorder,
	typeText,
	waitFor
} from './lib/cdp.mjs';

/**
 * Pick a free loopback port for this run's browser.
 *
 * Two gate runs on one host used to share the default 9339. Whichever browser
 * lost the race could not bind the port, so `targetUrl(9339)` connected the
 * second gate to the FIRST gate's page: two drivers on one tab, each navigating
 * and pressing keys under the other. The symptoms were indistinguishable from
 * product flakes (dialogs that ignored Escape, empty listings, a page reported
 * hidden because the other run was navigating it). A run therefore asks the OS
 * for a port nobody else holds unless `--port` pins one deliberately.
 */
async function freeDebugPort(from = 9400, to = 9800) {
	for (let attempt = 0; attempt < 50; attempt += 1) {
		const port = from + Math.floor(Math.random() * (to - from));
		const free = await new Promise((resolve) => {
			const server = createServer();
			server.once('error', () => resolve(false));
			server.once('listening', () => server.close(() => resolve(true)));
			server.listen(port, '127.0.0.1');
		});
		if (free) return port;
	}
	return 9339;
}

const args = parseArgs(process.argv);
const BASE = args.base;
const PASSWORD = args.password;
const USER = args.user ?? 'admin';
const OUT = args.out ?? join(process.cwd(), 'reports', 'desktop');
const EDGE = args.edge ?? DEFAULT_EDGE;
const PORT = args.port ? Number(args.port) : await freeDebugPort();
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
 * evaluate. A bare selector would be parsed as JS (`[data-x]` is `data - x`).
 */
const q = (selector) => `document.querySelector(${js(selector)})`;

/** A JS `RegExp` literal built from a source string (used for label matching). */
const reg = (source, flags = '') => `new RegExp(${js(source)}, ${js(flags)})`;

/** Escape a literal string so it can be used inside a `RegExp` source. */
const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** First `<button>` inside `scopeExpr` whose trimmed text matches `source`. */
const buttonByText = (scopeExpr, source, flags = '') =>
	`[...(${scopeExpr}).querySelectorAll('button, a')].find((node) => ${reg(source, flags)}.test((node.textContent || '').trim()))`;

/** First element inside `scopeExpr` whose aria-label matches `source`. */
const byAriaLabel = (scopeExpr, source, flags = '') =>
	`[...(${scopeExpr}).querySelectorAll('[aria-label]')].find((node) => ${reg(source, flags)}.test((node.getAttribute('aria-label') || '').trim()))`;

// ── reserved prefix ──────────────────────────────────────────────────────
//
// Everything this gate creates on the appliance carries it. Two jobs: name the
// throwaway things it makes, and recognise (and purge) anything an aborted run of
// this same gate left behind before the baseline is captured.
const PROBE_PREFIX = 'atnas-r2-gate-';
const PROBE_NAME_PATTERN = /^atnas-r2-gate-\d+/;

const runStamp = Date.now();
const probeFolder = `${PROBE_PREFIX}${runStamp}`;
const probeNames = {
	readonly: `${PROBE_PREFIX}ro-${runStamp}`,
	escape: `${PROBE_PREFIX}esc-${runStamp}`,
	unsaved: `${PROBE_PREFIX}unsaved-${runStamp}`
};
const probePassword = `Gate-${runStamp.toString(36)}-9`;

// ── the contract this gate drives ───────────────────────────────────────
const S = {
	root: '[data-desktop-root]',
	windowsLayer: '[data-desktop-windows]',
	dock: '[data-desktop-dock]',
	dockItem: '[data-desktop-dock] [data-desktop-app]',
	launcher: '[data-desktop-launcher]',
	launcherTrigger: '[data-desktop-launcher-trigger]',
	window: '[data-window-id]',
	windowBody: '[data-window-body]',
	titlebar: '[data-window-titlebar]',
	title: '[data-window-title]',
	actionClose: '[data-window-action="close"]',
	actionMinimize: '[data-window-action="minimize"]',
	actionMaximize: '[data-window-action="maximize"]',
	actionRestore: '[data-window-action="restore"]',
	resize: '[data-window-resize]',
	taskbar: '[data-desktop-taskbar]',
	taskbarItem: '[data-taskbar-window]',
	closeAll: '[data-desktop-close-all]',
	dialog: '[data-slot="dialog-content"]',
	dialogFallback: '[role="dialog"][aria-modal="true"], [role="alertdialog"]',
	drawer: '[data-slot="drawer-content"], [data-drawer-side]',
	fileRow: '[data-file-index]',
	newFolderInput: '[data-files-new-folder-input], input[id^="files-new-folder-name"], [data-slot="dialog-content"] input[type="text"]',
	storage: /^nasty:desktop_windows/
};

/**
 * Pages R2 can host in a window, in registry order (`appRegistry.ts`). `files` is
 * the multi-instance app (C2); everything else is single. `apps` is the second R2
 * app (the app centre) — it is in this list because the task book requires an
 * apps window in A2/A10/A11, not because this gate may assume it exists.
 *
 * This list MUST track `appRegistry.ts`: the `dock` flow asserts
 * `dock === WINDOWABLE ∩ navigation`, so an app that became windowable and is
 * missing here fails the gate even though the product is right. R2.1 made the
 * backup centre and the media surfaces windowable (`backups`, `photos`,
 * `downloads`); the dock on a current build offers them, and the readonly role
 * sees them too.
 *
 * `/vms` is deliberately absent even though the registry has it: `canOpenPage`
 * also checks the `kvmAvailable` capability, while this gate's expectation can
 * only be filtered by role-visible navigation. On a host without `/dev/kvm`
 * (this appliance) the dock correctly omits it, and listing it here would turn a
 * correct build into a failure. Opening it on a KVM host would need the
 * capability fact, which this gate does not read.
 */
const WINDOWABLE = [
	'dashboard',
	'filesystems',
	'files',
	'alerts',
	'apps',
	'backups',
	'logs',
	'photos',
	'downloads',
	// v3.3 (R142): settings/users/sharing/disks joined the windowable registry.
	'settings',
	'users',
	'sharing',
	'disks',
	// v3.3 (R143): terminal is windowable now (xterm loads on demand).
	'terminal'
];

const ROUTE_FOR = {
	dashboard: '/',
	filesystems: '/filesystems',
	files: '/files',
	alerts: '/alerts',
	logs: '/logs',
	apps: '/apps',
	backups: '/backups',
	photos: '/photos',
	downloads: '/downloads',
	sharing: '/sharing',
	disks: '/disks',
	settings: '/settings',
	users: '/users',
	terminal: '/terminal',
	welcome: '/welcome'
};

/** Pages whose policy is minRole admin (permissions.ts PAGE_POLICY). */
const ADMIN_ONLY_PAGES = ['logs', 'settings', 'terminal', 'users', 'welcome'];

const PALETTE_DIALOG = `document.querySelector('[role="dialog"][aria-modal="true"]')`;
const PALETTE_INPUT = `document.querySelector('input[role="combobox"]')`;

// ── the assertion map (task book — flow) ────────────────────────────────
const ASSERTIONS = [
	['A1', 'shell', 'PC desktop layout: shell + icon grid + dock + taskbar, no page-level horizontal scroll @1440'],
	['A2', 'window-open', 'files + apps + a third app open together; each window renders its own content'],
	['A3', 'window-move', 'a real title-bar drag moves the window by the drag delta'],
	['A4', 'window-resize', 'a real corner-handle drag changes both dimensions'],
	['A5', 'window-maximize', 'double-click maximizes to the workspace; double-click restores the previous rect'],
	['A6', 'window-minimize', 'minimize unmounts + taskbar says minimized; taskbar restores the geometry'],
	['A7', 'files-two-dirs', 'two files windows, different directories, each listing its own path'],
	['A8', 'files-modal', 'New Folder is a modal; typing + confirming adds the entry'],
	['A9', 'files-drawer', 'file properties open a drawer panel naming the entry'],
	['A10', 'apps-wizard', 'template create dialog: one step, review shows ports + data location'],
	['A11', 'apps-drawer', 'an app detail drawer opens and names the app'],
	['A12', 'escape-ladder', 'one Escape closes only the modal, never the window'],
	['A13', 'focus-restore', 'closing the modal returns focus to the control that opened it'],
	['A14', 'unsaved-confirm', 'Escape over an edited dialog asks before discarding'],
	['A15', 'minimized-polling', 'a minimized window stops polling (network-observed)'],
	['A16', 'background-polling', 'an unfocused visible window polls less or not at all (named)'],
	['A17', 'logout-clears', 'sign out leaves no window and no persisted key'],
	['A18', 'readonly-denial', 'readonly cannot open an admin page through any entry point'],
	['A19', 'viewport-phone', '375px: usable desktop, no horizontal overflow, dock reachable'],
	['A20', 'viewport-tablet-pc', '820px + 1440px desktop layouts'],
	// R2.1-07: the five viewports the task book names, with the phone and tablet
	// behaviours those widths must now have. A19/A20 above stay untouched (they
	// are the device-adaptation rows the R2 round recorded as out of scope);
	// these two are the IN-SCOPE assertions for the phone/tablet implementation.
	['A21', 'viewport-phone-model', 'phone: one full-screen app, stack + back, bottom nav, app switcher, touch menus'],
	['A22', 'viewport-tablet-split', 'tablet: tiled split view, no free resize, 44px hit targets'],
	// A1.1 — the desktop ENTRY story (DESKTOP.md §1.1/§1.4, §4.1). R2 proved the
	// window model and R2.1 the phone/tablet presentations; these eight prove the
	// thing between them: the desktop is the ordinary workplace, the classic
	// console is an explicit and reversible mode, and neither mode grows chrome
	// that belongs to the other.
	['A23', 'single-desk-shell', 'one management shell: the desk is the only chrome; no classic switch, sidebar or drawer trigger survives'],
	['A24', 'desk-return', 'a management route reached by deep link has one visible way back to the desk (PC and tablet)'],
	['A25', 'desk-reload', 'a reload keeps the route, its parameters, the login session and the open workspace'],
	['A26', 'desk-history', 'browser back/forward walk real page navigation inside the one shell'],
	['A27', 'deep-links', '?path= / ?app= / ?file= keep their route and parameters in the single shell'],
	['A28', 'role-policy', 'admin vs readonly: unified entries and policy hold in the single shell, including direct-route denial'],
	['A29', 'session-expiry', 'an expired session drops to the login screen, and re-authenticating lands on the desktop'],
	['A30', 'phone-single-shell', '375px: the phone keeps its own four-entry bottom bar and window switcher; no stale sidebar or drawer exists']
];

// ── flow bookkeeping (same shape as the interaction gate) ───────────────

const flows = [];

function newFlow(name, title) {
	const flow = {
		name,
		title,
		passes: 0,
		failures: [],
		notes: [],
		skipped: null,
		/**
		 * `check` is a real assertion: it counts as a pass or a failure.
		 * `checkOut` is the task book's excluded category (device adaptation):
		 * a pass still counts, a failure is recorded in the NOT IMPLEMENTED
		 * section and never in the pass count or the exit code.
		 */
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
		checkOut(description, ok, detail) {
			if (ok) {
				flow.passes++;
				console.log(`    ok   ${description}`);
				return true;
			}
			const message = `${description}${detail ? ` -> ${detail}` : ''}`;
			outOfScope.push({ flow: flow.name, assertion: assertionForFlow(flow.name), detail: message });
			console.log(`    OUT  ${message}`);
			return false;
		},
		note(text) {
			flow.notes.push(text);
			console.log(`    note ${text}`);
		},
		skip(reason) {
			/* only `--only` may skip: see the module docblock */
			flow.skipped = reason;
			console.log(`    SKIP ${reason}`);
		}
	};
	flows.push(flow);
	return flow;
}

const outOfScope = [];

function assertionForFlow(flowName) {
	const row = ASSERTIONS.find(([, flow]) => flow === flowName);
	return row ? row[0] : null;
}

/**
 * One geometry for every flow.
 *
 * This used to be implicit: A1 set 1440x900 and every later flow inherited it,
 * so `--only apps-wizard` ran at the browser window's own 1600x1000 instead.
 * The layout is not the same at the two sizes — the apps window is shorter at
 * 1440x900 — which is exactly how a "passes alone, fails in the suite" report
 * appears. Isolation now gives every flow this viewport, whether it was selected
 * or not.
 */
const FLOW_VIEWPORT = { width: 1440, height: 900 };

/** Both persisted desktop documents: the window set (C6) and personalization. */
const DESKTOP_STORAGE = /^nasty:desktop_(windows|prefs)/;

/**
 * Keep the run's tab visible.
 *
 * A hidden tab defers animation frames, and every surface this gate judges is
 * frame-driven: bits-ui's dialog focus and exit transitions, the window
 * animations, and the hosted pages' polling timers. When the tab was hidden the
 * gate reported a dialog that rendered but never took focus and never closed on
 * Escape - a false product failure. Isolation re-activates the tab at each flow
 * start, but something on a shared host can hide it mid-flow (verified: an
 * activated second tab reports `hidden` and stops firing frames, and
 * `Page.bringToFront` restores it). This loop is the run-wide version of that
 * repair, and it is counted so a run that needed it says so in its summary.
 */
let visibilityWatchdog = null;
let watchdogStopped = false;

function startVisibilityWatchdog() {
	const tick = async () => {
		if (watchdogStopped) return;
		try {
			const state = await session.evalJs('document.visibilityState');
			if (state !== 'visible') {
				ctx.visibilityRecoveries += 1;
				console.log(
					`    note the tab became "${state}" mid-run; re-activating it (frame-driven UI cannot settle hidden)`
				);
				await session.send('Page.bringToFront').catch(() => {});
			}
		} catch {
			/* a navigation in flight: the next tick retries */
		}
		visibilityWatchdog = setTimeout(tick, 700);
	};
	visibilityWatchdog = setTimeout(tick, 700);
	visibilityWatchdog.unref?.();
}

function stopVisibilityWatchdog() {
	watchdogStopped = true;
	if (visibilityWatchdog) clearTimeout(visibilityWatchdog);
	visibilityWatchdog = null;
}

/** Every surface that participates in the Escape / dismiss stack. */
const OVERLAY_SURFACES =
	'[data-slot="dialog-content"], [data-slot="drawer-content"], [data-drawer-side], ' +
	'[role="dialog"][aria-modal="true"], [role="alertdialog"]';

/**
 * Facts that separate "the product ignored the key" from "the harness could not
 * deliver it": page visibility, whether the document has focus, what is focused,
 * and one animation-frame round trip. A surface whose open/focus/close effects
 * are frame-driven cannot settle while the renderer defers frames, and a failing
 * Escape then looks identical to a missing handler. The gate reports this in the
 * failure detail instead of guessing.
 */
async function renderState(session) {
	const raw = await session
		.evalJs(`(async () => {
			const raf = await Promise.race([
				new Promise((resolve) => {
					const started = performance.now();
					requestAnimationFrame(() => resolve(Math.round(performance.now() - started)));
				}),
				new Promise((resolve) => setTimeout(() => resolve('none'), 800))
			]);
			return JSON.stringify({
				visibility: document.visibilityState,
				focus: document.hasFocus(),
				active: document.activeElement?.tagName ?? null,
				raf,
				overlays: document.querySelectorAll(${js(OVERLAY_SURFACES)}).length
			});
		})()`)
		.catch((error) => `unreadable: ${error.message}`);
	try {
		return JSON.parse(raw);
	} catch {
		return raw;
	}
}

/**
 * The clean starting state every flow runs from, applied by `runFlow` so a new
 * flow cannot forget it and `--only` cannot silently change it.
 *
 * Four things are reset, and each one leaked between flows before:
 *
 *   1. **the role/session** — `logout-clears` ends signed out while
 *      `ctx.currentRole` still says "admin", so the live session is probed with
 *      `/api/auth/check` instead of trusted, and the bookkeeping is corrected so
 *      the next `ensureRole` really logs in.
 *   2. **the viewport** — see FLOW_VIEWPORT above.
 *   3. **the persisted desktop documents** — the window set AND the
 *      personalization document, cleared before the navigation so the fresh
 *      mount reads defaults rather than the previous flow's document.
 *   4. **the dismiss stack** — every window closed, and then the start line is
 *      *asserted*: no window, no taskbar entry, no dialog/drawer/palette, and no
 *      persisted window set or personalized document. A flow that still starts
 *      dirty fails by name here instead of failing three assertions later for an
 *      unrelated reason.
 *   5. **a visible document** — activated after the navigation and required,
 *      because a hidden tab defers frames and every surface here is frame-driven.
 */
async function isolateFlow(flow, role) {
	if (role === 'readonly' && !ctx.readonlyCreated && !args['readonly-user']) {
		// A18 reports this itself; a harness error here would replace that
		// assertion with a less useful one.
		return;
	}

	// 1. the role the flow needs
	const probe = await api(session, 'GET', '/api/auth/check');
	if (probe.status === 401) ctx.currentRole = null;
	await ensureRole(role);

	// 2. the canonical viewport
	await setViewport(session, FLOW_VIEWPORT);

	// 3. the persisted desktop documents, cleared before the reload
	await session.evalJs(`(() => {
		for (const key of Object.keys(localStorage)) if (${DESKTOP_STORAGE}.test(key)) localStorage.removeItem(key);
		return true;
	})()`);

	// 4. /desktop with every window closed (and the window key cleared again)
	const ready = await resetDesktop(session);
	if (!ready.ok) throw new Error(`isolation: ${ready.reason}`);
	// 4b. the page must be VISIBLE, and this is checked AFTER the navigation: a
	// document that comes up hidden defers animation frames from its first paint,
	// and every surface in this gate is frame-driven (bits-ui dialog focus and
	// transitions, window animations, polling timers). That is what a dialog which
	// renders but never takes focus and never closes on Escape actually is — a
	// false product failure caused by a hidden tab. Activate the target and require
	// the visibility the rest of the flow assumes.
	await session.send('Page.bringToFront').catch(() => {});
	const visible = await waitFor(session, `document.visibilityState === 'visible'`, {
		timeoutMs: 5000,
		intervalMs: 50
	})
		.then(() => true)
		.catch(() => false);
	if (!visible) {
		const state = await session
			.evalJs(`JSON.stringify({ visibility: document.visibilityState, focus: document.hasFocus() })`)
			.catch(() => 'unreadable');
		throw new Error(
			`isolation: the page is not visible (${state}); a hidden tab defers frames, so this flow's ` +
				'assertions would judge the environment rather than the build'
		);
	}
	// The desktop's own mount re-writes a PRISTINE personalization document
	// (`preferences.svelte.ts` persists on `setOwner`), so clear both namespaces a
	// second time after the mount and then judge the document by its content.
	await session.evalJs(`(() => {
		for (const key of Object.keys(localStorage)) if (${DESKTOP_STORAGE}.test(key)) localStorage.removeItem(key);
		return true;
	})()`);

	// 5. the start line, asserted rather than assumed. A persisted document is
	// dirty only if it says something: the store legitimately writes defaults.
	const start = JSON.parse(
		await session.evalJs(`(() => {
			const surfaces = [...document.querySelectorAll(${js(OVERLAY_SURFACES)})]
				.map((el) => el.getAttribute('data-slot') ?? el.getAttribute('role') ?? el.tagName);
			const windowsDirty = [];
			const prefsDirty = [];
			for (const key of Object.keys(localStorage)) {
				if (!${DESKTOP_STORAGE}.test(key)) continue;
				const value = localStorage.getItem(key) ?? '';
				if (/desktop_windows/.test(key)) {
					if (!['', '[]', 'null'].includes(value)) windowsDirty.push(key + '=' + value.slice(0, 40));
					continue;
				}
				try {
					const doc = JSON.parse(value);
					const dirty = (doc.shortcuts?.length ?? 0) > 0 || (doc.folders?.length ?? 0) > 0 ||
						(doc.dockOrder?.length ?? 0) > 0 || (doc.wallpaper && doc.wallpaper !== 'aurora');
					if (dirty) prefsDirty.push(key + '=' + value.slice(0, 40));
				} catch {
					prefsDirty.push(key + ' (unreadable)');
				}
			}
			return JSON.stringify({
				windows: document.querySelectorAll('[data-window-id]').length,
				taskbar: document.querySelectorAll('[data-taskbar-window]').length,
				surfaces,
				windowsDirty,
				prefsDirty,
				innerW: innerWidth,
				innerH: innerHeight,
				visibility: document.visibilityState
			});
		})()`)
	);
	if (
		start.windows !== 0 ||
		start.taskbar !== 0 ||
		start.surfaces.length !== 0 ||
		start.windowsDirty.length !== 0 ||
		start.prefsDirty.length !== 0
	) {
		throw new Error(`isolation left the desktop dirty: ${JSON.stringify(start)}`);
	}
	flow.note(
		`isolation: ${role} session, ${start.innerW}x${start.innerH}, ${start.visibility}, 0 windows, 0 overlays, ` +
			'no persisted windows/prefs'
	);
}

/**
 * Run one flow under its own try/catch, and screenshot its final state.
 *
 * `cleanliness` is exempt from `--only`: a debugging run must still undo what it
 * changed. A harness error is recorded as a failure of that flow (not of the
 * run), so a later flow — and cleanliness — still executes.
 *
 * Every flow except the inverse runner (`cleanliness`) starts from
 * `isolateFlow` — the isolation is in the runner, not in each body, so a flow
 * added later cannot start from the previous flow's leftovers.
 */
async function runFlow(name, title, body, { role = 'admin', isolate = true } = {}) {
	const flow = newFlow(name, title);
	if (ONLY && !ONLY.includes(name) && name !== 'cleanliness') {
		flow.skip('not selected by --only (debug run; not a coverage statement)');
		return flow;
	}
	try {
		if (isolate && !setupError) await isolateFlow(flow, role);
		await body(flow);
	} catch (error) {
		const frame = (error.stack ?? '').split('\n').find((line) => line.trim().startsWith('at ')) ?? '';
		flow.check(
			'the flow ran to completion without a harness error',
			false,
			`${error.message}${frame ? ` [${frame.trim()}]` : ''}`
		);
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
 * The users/sessions/settings documents have no REST surface; they are WebSocket
 * JSON-RPC only, and the handshake authenticates with the HttpOnly session cookie
 * the browser attaches for us. The socket is built fresh in every call — never
 * installed on `window` — because the gate navigates between flows.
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

/**
 * Centre point of the first element matching `expression`, or null when the
 * element is missing or has no box. The returned point carries `reachable` (the
 * hit test below) and `blockedBy` for the caller's error message.
 *
 * "Inside the browser viewport" is NOT the same as "clickable". A desktop
 * window's body is its own scrollport, so a control can sit at y = 760 in a
 * 900 px viewport while being clipped by the window frame that owns it. The old
 * check only compared the rect to `innerHeight`, accepted that point, and the
 * click landed on the taskbar instead of the control - which is how A10 failed
 * once a preceding flow had set the 1440x900 viewport: the apps window is short,
 * the template card's Create button is below the window's bottom edge, and the
 * click silently hit the desk. Nothing in the DOM said "unreachable".
 *
 * So the point must pass the same hit test the browser runs before dispatching a
 * pointer event: `document.elementFromPoint` returns the element itself or one of
 * its descendants (an icon inside the button). An ANCESTOR is deliberately NOT
 * accepted: when a control is clipped by its scrollport, `elementFromPoint`
 * returns the scrollport - an ancestor of the control - so accepting ancestors
 * would recreate the original silent miss. When the first point fails, the
 * element is scrolled into view (`scrollIntoView` walks every scrollable
 * ancestor, so the window body scrolls) and the hit test is repeated once. That
 * makes a clipped control actually clickable rather than silently missed.
 */
async function elementCenter(session, expression) {
	const raw = await session.evalJs(`(async () => {
		const element = (${expression});
		if (!element) return 'null';
		const measure = () => {
			const r = element.getBoundingClientRect();
			const x = r.x + r.width / 2;
			const y = r.y + r.height / 2;
			const inside = r.width > 0 && r.height > 0 &&
				x >= 0 && y >= 0 && x <= innerWidth - 1 && y <= innerHeight - 1;
			const hit = inside ? document.elementFromPoint(x, y) : null;
			const reachable = !!hit && (hit === element || element.contains(hit));
			return {
				x, y, width: r.width, height: r.height, inside, reachable,
				blockedBy: hit && !reachable
					? (hit.closest('[data-slot], [role]')?.getAttribute('data-slot') ?? hit.tagName)
					: null
			};
		};
		let rect = measure();
		if (!rect.reachable) {
			element.scrollIntoView({ block: 'center', inline: 'center' });
			// scrollIntoView updates the scroll position synchronously; reading the
			// rect back forces the layout, so no animation frame is needed (and waiting
			// for one would hang if the renderer ever deferred frames).
			rect = measure();
		}
		return JSON.stringify(rect);
	})()`);
	const rect = JSON.parse(raw);
	if (!rect || rect.width <= 0 || rect.height <= 0) return null;
	return rect;
}

/** Real pointer click on an element; throws with `label` when unreachable. */
async function click(session, expression, label, { button = 'left' } = {}) {
	const rect = await elementCenter(session, expression);
	if (!rect || !rect.reachable) {
		throw new Error(
			`cannot click ${label}: not reachable with a real pointer` +
				`${rect?.blockedBy ? ` (blocked by ${rect.blockedBy})` : ''}`
		);
	}
	await mouseClick(session, rect.x, rect.y, { button });
	return rect;
}

/** Click if the element exists; returns false instead of throwing. */
async function clickMaybe(session, expression, label) {
	try {
		await click(session, expression, label);
		return true;
	} catch (error) {
		if (/not visible in the viewport/.test(error.message)) return false;
		if (/cannot click/.test(error.message)) return false;
		throw error;
	}
}

/**
 * Navigate the tab, and WAIT for the new document to commit.
 *
 * `Page.navigate` resolves when the navigation STARTS, not when the new document
 * is the one being evaluated. Until the commit, the old document is still
 * evaluable — and it is already `visibilityState === 'hidden'` (it is unloading),
 * which defers animation frames. This gate navigates `/desktop -> /desktop` on
 * every flow, and the old desktop still shows a dock, so "the desktop is ready"
 * passed against the page that was being replaced. The new document then mounted
 * with whatever the old one had persisted, the flow drove a document that
 * vanished under it, and the symptoms were the ones this gate kept reporting as
 * product failures: a dialog that rendered but never took focus (its effects ran
 * in a hidden document with no frames), Escape that closed nothing, empty
 * listings, and polling that never started.
 *
 * A document's `performance.timeOrigin` is unique per document, so waiting for it
 * to change is a commit barrier that needs no event bookkeeping and cannot be
 * fooled by an identical URL.
 */
async function navigate(session, path) {
	const before = await session.evalJs(`performance.timeOrigin`).catch(() => null);
	await session.send('Page.navigate', { url: `${BASE}${path}` });
	if (typeof before !== 'number') return;
	await waitFor(session, `performance.timeOrigin !== ${js(before)}`, {
		timeoutMs: 20000,
		intervalMs: 50
	}).catch(() => {});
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
	// The cookie is gone: the role bookkeeping must not claim otherwise.
	ctx.currentRole = null;
	return raw;
}


/** `sha256:<hex>` of a session token — the public id used by system.sessions.*. */
async function sessionIdFor(token) {
	if (!token) return null;
	const { createHash } = await import('node:crypto');
	return `sha256:${createHash('sha256').update(token).digest('hex')}`;
}

// ── snapshot: one evaluation per assertion group ────────────────────────

/**
 * A compact snapshot of everything the desktop renders.
 *
 * One evaluation instead of a dozen: every round trip is a chance for the page to
 * change between reads, and a snapshot lets the check compare fields that must
 * agree (the active flag vs the taskbar marker, the bounds attribute vs the
 * measured rect).
 */
async function snapshot(session) {
	const raw = await session.evalJs(`(() => {
		const S = ${js(S)};
		const text = (el) => ((el?.getAttribute?.('aria-label') || el?.textContent || '') + '').trim();
		const rect = (el) => {
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const item = (el) => ({ id: el.getAttribute('data-desktop-app'), label: text(el), rect: rect(el) });
		const dock = document.querySelector(S.dock);
		const launcher = document.querySelector(S.launcher);
		const dockItems = dock ? [...dock.querySelectorAll('[data-desktop-app]')].map(item) : [];
		const launcherItems = launcher ? [...launcher.querySelectorAll('[data-desktop-app]')].map(item) : [];
		const gridItems = [...document.querySelectorAll('[data-desktop-app]')]
			.filter((el) => !el.closest(S.dock) && !el.closest(S.launcher))
			.map(item);
		const windows = [...document.querySelectorAll(S.window)].map((el, index) => {
			const body = el.querySelector(S.windowBody);
			const actions = [...el.querySelectorAll('[data-window-action]')].map((node) => node.getAttribute('data-window-action'));
			const bounds = el.getAttribute('data-window-bounds');
			return {
				id: el.getAttribute('data-window-id'),
				app: el.getAttribute('data-window-app'),
				page: el.getAttribute('data-window-page'),
				role: el.getAttribute('role'),
				name: (el.getAttribute('aria-label') || '').trim(),
				state: el.getAttribute('data-window-state'),
				active: el.getAttribute('data-window-active') === 'true',
				z: Number(el.getAttribute('data-window-z')),
				bounds: bounds,
				boundsRect: bounds
					? (() => {
							const parts = bounds.split(',').map((n) => Number(n));
							return parts.length === 4 && parts.every((n) => Number.isFinite(n))
								? { x: parts[0], y: parts[1], w: parts[2], h: parts[3] }
								: null;
						})()
					: null,
				index,
				rect: rect(el),
				title: el.querySelector(S.title)?.textContent.trim() ?? null,
				hasBody: !!body,
				hasTitlebar: !!el.querySelector(S.titlebar),
				actions,
				resizeHandles: [...el.querySelectorAll(S.resize)].map((node) => node.getAttribute('data-window-resize')),
				bodyText: body ? body.innerText.trim().replace(/\\s+/g, ' ').slice(0, 4000) : '',
				fileRows: body
					? [...body.querySelectorAll('[data-file-index]')].map((row) => {
							const button = row.querySelector('td button');
							return ((button ? button.textContent : row.innerText) || '').trim().replace(/\\s+/g, ' ');
						}).filter(Boolean)
					: []
			};
		});
		const taskbar = [...document.querySelectorAll(S.taskbarItem)].map((el) => ({
			id: el.getAttribute('data-taskbar-window'),
			app: el.getAttribute('data-taskbar-app'),
			state: el.getAttribute('data-window-state'),
			active: el.getAttribute('data-taskbar-active') === 'true',
			pressed: el.getAttribute('aria-pressed') === 'true',
			label: text(el)
		}));
		const modalSurfaces = [...document.querySelectorAll(S.dialog + ', ' + S.dialogFallback)]
			.filter((el, index, all) => all.indexOf(el) === index)
			.map((el) => ({
				slot: el.getAttribute('data-slot'),
				side: el.getAttribute('data-drawer-side'),
				role: el.getAttribute('role'),
				modal: el.getAttribute('aria-modal'),
				rect: rect(el),
				title: (el.querySelector('h2,h3,[data-slot="dialog-title"]')?.textContent || '').trim(),
				buttons: [...el.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 20),
				text: (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 8000)
			}));
		const drawers = [...document.querySelectorAll(S.drawer)].map((el) => ({
			slot: el.getAttribute('data-slot'),
			side: el.getAttribute('data-drawer-side'),
			rect: rect(el),
			title: (el.querySelector('h2,h3,[data-slot="dialog-title"]')?.textContent || '').trim(),
			text: (el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 8000)
		}));
		const main = document.querySelector('main');
		const storage = {};
		try {
			for (const key of Object.keys(localStorage)) {
				if (/^nasty:desktop_windows/.test(key)) storage[key] = localStorage.getItem(key);
			}
		} catch { /* storage unavailable */ }
		return JSON.stringify({
			path: location.pathname,
			search: location.search,
			innerW: innerWidth,
			innerH: innerHeight,
			docScrollW: document.documentElement.scrollWidth,
			docScrollLeft: document.documentElement.scrollLeft,
			mainScrollW: main ? main.scrollWidth : null,
			mainClientW: main ? main.clientWidth : null,
			mainRect: main ? rect(main) : null,
			asideRect: document.querySelector('aside') ? rect(document.querySelector('aside')) : null,
			rootRect: document.querySelector(S.root) ? rect(document.querySelector(S.root)) : null,
			windowsRect: document.querySelector(S.windowsLayer) ? rect(document.querySelector(S.windowsLayer)) : null,
			hasDock: !!dock,
			dockRect: dock ? rect(dock) : null,
			dockItems,
			gridItems,
			hasLauncher: !!launcher,
			launcherItems,
			hasTaskbar: !!document.querySelector(S.taskbar),
			taskbarRect: document.querySelector(S.taskbar) ? rect(document.querySelector(S.taskbar)) : null,
			taskbar,
			windows,
			modals: modalSurfaces,
			drawers,
			paletteOpen: !!document.querySelector('[role="dialog"][aria-modal="true"]'),
			loginVisible: !!document.querySelector('input[type="password"]'),
			storage,
			lang: document.documentElement.lang
		});
	})()`);
	return JSON.parse(raw);
}

// ── geometry helpers ─────────────────────────────────────────────────────

/**
 * `snapshot` for the moments the page is mid-navigation (sign-out, logout): a
 * destroyed execution context is retried for a bounded time instead of failing
 * the flow with a harness error that would hide the real assertion.
 */
async function safeSnapshot(session, { attempts = 10 } = {}) {
	let lastError = null;
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			return await snapshot(session);
		} catch (error) {
			lastError = error;
			await sleep(400);
		}
	}
	throw lastError;
}

/** The workspace the store measures: the window layer's box (else the desk root). */
function workspaceOf(state) {
	return state.windowsRect ?? state.rootRect ?? null;
}

const windowById = (state, id) => state.windows.find((window) => window.id === id) ?? null;
const windowsFor = (state, pageId) => state.windows.filter((window) => window.page === pageId || window.app === pageId);
/** Last in DOM order = the top of the stack. Accepts a snapshot or a window list. */
const topWindow = (stateOrList) => {
	const list = Array.isArray(stateOrList) ? stateOrList : stateOrList?.windows ?? [];
	return list.length ? list[list.length - 1] : null;
};
const ids = (items) => items.map((item) => item.id).filter(Boolean);
const sortedIds = (values) => [...values].sort();
const sameSet = (a, b) => JSON.stringify(sortedIds(a)) === JSON.stringify(sortedIds(b));

/** `a ≈ b` on every field, within `tolerance` px. */
function rectNear(a, b, tolerance = 2) {
	if (!a || !b) return false;
	return (
		Math.abs(a.x - b.x) <= tolerance &&
		Math.abs(a.y - b.y) <= tolerance &&
		Math.abs(a.w - b.w) <= tolerance &&
		Math.abs(a.h - b.h) <= tolerance
	);
}

/** `a` moved/`resized` from `b` by exactly `dx`/`dy` (within tolerance). */
function rectShifted(a, b, dx, dy, tolerance = 4) {
	if (!a || !b) return false;
	return (
		Math.abs(a.x - (b.x + dx)) <= tolerance &&
		Math.abs(a.y - (b.y + dy)) <= tolerance &&
		Math.abs(a.w - (b.w + dx)) <= tolerance &&
		Math.abs(a.h - (b.h + dy)) <= tolerance
	);
}

// ── desktop helpers ──────────────────────────────────────────────────────

/**
 * `/desktop` must exist. A missing route is NOT a skip any more: the task book
 * says a feature that does not exist fails, naming the contract.
 *
 * The navigation is attempted twice. A single cold navigation can land while the
 * shell is still resolving the session and paint nothing for 20 s (observed once
 * on the appliance, between two flows); that is a harness race, not a missing
 * route, and a product verdict must not be built on it. Two independent
 * navigations that both fail to render the dock ARE the product answer, and the
 * failure then reports what the page was actually showing.
 */
async function ensureDesktop(session) {
	let lastObserved = 'timeout';
	for (let attempt = 1; attempt <= 2; attempt++) {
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
		lastObserved = observed;

		if (observed === '404') {
			return { ok: false, reason: 'missing contract: [data-desktop-dock] (/desktop renders the 404 page)' };
		}
		if (observed === 'dock') {
			await waitFor(session, `document.querySelectorAll(${js(S.dockItem)}).length`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			return { ok: true };
		}
		if (attempt === 1) await sleep(1500);
	}
	const diag = await session
		.evalJs(`JSON.stringify({
			path: location.pathname,
			h1: document.querySelector('main h1')?.textContent?.trim() ?? null,
			login: !!document.querySelector('input[type="password"]'),
			text: (document.body.innerText || '').trim().slice(0, 120)
		})`)
		.catch(() => 'unreadable');
	return {
		ok: false,
		reason:
			`missing contract: [data-desktop-dock] (two navigations to /desktop rendered no dock in 20 s each; ` +
			`page was ${diag})`
	};
}

/**
 * Close every window, and only return once the DOM has STAYED empty.
 *
 * Two traps this avoids, both found on a real build:
 *
 *   1. R2 hydrates the persisted window set in `onMount`, so the dock is already
 *      rendered when the restored windows appear. A single "if none are open,
 *      return" check therefore runs too early and leaves the restored window
 *      which is exactly how the first run of this gate dirtied the appliance.
 *   2. R1 windows are maximized route hosts, so a lower window's close button is
 *      physically covered. Closing the LAST window in DOM order (the top of the
 *      stack) is always reachable, and each close promotes the next one.
 *
 * So: loop, prefer the close-all control, fall back to the top window, and treat
 * "empty twice in a row, 400 ms apart" as the stable answer.
 */
async function closeAllWindows(session) {
	const counts = async () =>
		Number(
			await session.evalJs(
				`document.querySelectorAll(${js(S.window)}).length + document.querySelectorAll(${js(S.taskbarItem)}).length`
			)
		);
	let emptyRounds = 0;
	for (let round = 0; round < 12; round++) {
		const open = await counts();
		if (open === 0) {
			emptyRounds++;
			if (emptyRounds >= 2) return;
			await sleep(400);
			continue;
		}
		emptyRounds = 0;
		if (await session.evalJs(`!!document.querySelector(${js(S.closeAll)})`)) {
			await clickMaybe(session, q(S.closeAll), 'the close-all taskbar button');
			await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 0`, {
				timeoutMs: 3000
			}).catch(() => {});
			continue;
		}
		// Top window's close control: the last `[data-window-id]` in the stack.
		const point = await session
			.evalJs(`(() => {
				const windows = [...document.querySelectorAll(${js(S.window)})];
				const top = windows[windows.length - 1];
				const control = top?.querySelector(${js(S.actionClose)});
				if (!control) return 'null';
				control.scrollIntoView({ block: 'center', inline: 'center' });
				const r = control.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) return 'null';
				return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
			})()`)
			.then((raw) => (raw && raw !== 'null' ? JSON.parse(raw) : null));
		if (!point) {
			// A taskbar entry without a visible window (minimized): close the top
			// window through its own close action is impossible, so drop it from the
			// store by closing every listed taskbar entry's window via the close-all
			// path above; if that is unavailable, report it instead of spinning.
			break;
		}
		await mouseClick(session, point.x, point.y);
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length < ${open}`, {
			timeoutMs: 3000
		}).catch(() => {});
	}
}

/**
 * Navigate to /desktop and start from an empty stack.
 *
 * The persisted window set is cleared as well: R2 restores it on hydrate (C6), so
 * a flow that leaves a window behind would otherwise change the NEXT flow's
 * starting state. Clearing it is safe — it is this gate's own throwaway browser
 * profile, and `logout-clears` re-creates windows to prove persistence.
 */
/**
 * Wait until the window/taskbar count has stopped changing.
 *
 * R2 hydrates the persisted window set in `onMount`, so the dock renders first
 * and restored windows land a tick later. A fixed sleep cannot say when that
 * finished — a slow hydration outlasted 700 ms and left a restored window for
 * `closeAllWindows` to miss. The count is stable when two reads a bounded time
 * apart agree; that is the condition `resetDesktop` actually needs.
 */
async function waitForStableWindowCount(session, { stableMs = 400, timeoutMs = 15000 } = {}) {
	const started = Date.now();
	let last = -1;
	let stableSince = Date.now();
	for (;;) {
		const count = Number(
			await session.evalJs(
				`document.querySelectorAll(${js(S.window)}).length + document.querySelectorAll(${js(S.taskbarItem)}).length`
			)
		);
		if (count === last) {
			if (Date.now() - stableSince >= stableMs) return count;
		} else {
			last = count;
			stableSince = Date.now();
		}
		if (Date.now() - started > timeoutMs) return last;
		await sleep(100);
	}
}

async function resetDesktop(session) {
	const ready = await ensureDesktop(session);
	if (!ready.ok) return ready;
	// Let the store's `onMount` hydration settle before judging "there are no
	// windows" (the dock renders first; restored windows land a tick later).
	await waitForStableWindowCount(session);
	await closeAllWindows(session);
	await session.evalJs(`(() => {
		for (const key of Object.keys(localStorage)) {
			if (/^nasty:desktop_windows/.test(key)) localStorage.removeItem(key);
		}
		return true;
	})()`);
	await closeAllWindows(session);
	await session.evalJs(`(() => {
		for (const key of Object.keys(localStorage)) {
			if (/^nasty:desktop_windows/.test(key)) localStorage.removeItem(key);
		}
		return true;
	})()`);
	return ready;
}

/**
 * Open a window by clicking its dock item (real pointer).
 *
 * `fresh` = open a NEW instance (the `files` app is multi-instance, C2); without
 * it, an existing window for the page is returned instead of clicking, because a
 * `single` app focuses rather than duplicates.
 */
async function openWindow(session, pageId, { fresh = false, attempts = 3 } = {}) {
	if (!fresh) {
		const state = await snapshot(session);
		const existing = windowsFor(state, pageId);
		if (existing.length) return existing[existing.length - 1].id;
	}
	let lastError = null;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		const before = await snapshot(session);
		const countBefore = windowsFor(before, pageId).length;
		await click(session, q(`${S.dock} [data-desktop-app="${pageId}"]`), `the dock item "${pageId}"`);
		const grew = await waitFor(
			session,
			`[...document.querySelectorAll(${js(S.window)})].filter((el) =>
				el.getAttribute('data-window-page') === ${js(pageId)} ||
				el.getAttribute('data-window-app') === ${js(pageId)}).length > ${countBefore}`,
			{ timeoutMs: 4000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		if (grew) {
			const after = await snapshot(session);
			const opened = windowsFor(after, pageId);
			return opened[opened.length - 1].id;
		}
		lastError = `click ${attempt} did not open a ${pageId} window`;
	}
	throw new Error(lastError ?? `the dock item "${pageId}" did not open a window`);
}

/** Open a window if the app exists in the dock; `null` when it does not. */
async function tryOpenWindow(session, pageId, options = {}) {
	const present = await session.evalJs(
		`!!document.querySelector(${js(S.dock)} + ' [data-desktop-app="' + ${js(pageId)} + '"]')`
	);
	if (!present) return null;
	try {
		return await openWindow(session, pageId, options);
	} catch {
		return null;
	}
}

/** Click a taskbar entry (real pointer). */
async function clickTaskbar(session, windowId) {
	await click(session, q(`${S.taskbarItem}[data-taskbar-window="${windowId}"]`), `taskbar entry ${windowId}`);
}

/**
 * A point on `windowId`'s title bar that this window actually owns.
 *
 * R2 windows are free rectangles, so the point must be hit-tested: the top window
 * covers part of the one below it, and a drag that starts on the wrong frame
 * moves the wrong window. Points over a `[data-window-action]` are rejected
 * they would press a title-bar button instead of starting a gesture.
 */
async function ownedTitlebarPoint(session, windowId) {
	const raw = await session.evalJs(`(() => {
		const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
		const bar = win?.querySelector(${js(S.titlebar)});
		if (!bar) return 'null';
		const r = bar.getBoundingClientRect();
		for (const fy of [0.5, 0.3, 0.75]) {
			for (const fx of [0.3, 0.1, 0.5, 0.7, 0.9, 0.03]) {
				const x = r.x + r.width * fx;
				const y = r.y + r.height * fy;
				if (x <= 0 || y <= 0 || x >= innerWidth - 1 || y >= innerHeight - 1) continue;
				const hit = document.elementFromPoint(x, y);
				if (!hit) continue;
				if (hit.closest('[data-window-action]')) continue;
				if (hit.closest('[data-window-id]') !== win) continue;
				return JSON.stringify({ x: Math.round(x), y: Math.round(y) });
			}
		}
		return 'null';
	})()`);
	return raw && raw !== 'null' ? JSON.parse(raw) : null;
}

/** Resize-handle centre for `windowId` (`se` preferred), or null. */
async function resizeHandlePoint(session, windowId, handle = 'se') {
	const raw = await session.evalJs(`(() => {
		const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
		const handle = win?.querySelector(${js(S.resize)} + '[data-window-resize="' + ${js(handle)} + '"]')
			?? win?.querySelector(${js(S.resize)});
		if (!handle) return 'null';
		const r = handle.getBoundingClientRect();
		return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) });
	})()`);
	return raw && raw !== 'null' ? JSON.parse(raw) : null;
}

// ── shell-mode helpers (A23+ — the desktop-productization acceptance) ────
//
// The two shells publish WHICH mode they are in with `data-shell-mode` on the
// management root (a `div`). The account-menu entries carry the same attribute
// naming the mode they SWITCH TO (`a[data-shell-mode]`), so every selector here
// keeps `div` / `a` in it: "the current mode" and "the way to the other mode"
// are different questions and must not answer each other.
//
// Why these flows exist at all: R2 proved the desktop's window model, and R2.1
// proved the phone/tablet presentations. What no gate proved is the ENTRY story —
// that the classic console is an explicit, reversible mode, that a reload or a
// back/forward step keeps whatever mode the operator chose, that a deep link
// lands in the mode its route belongs to, and that the desktop does not render
// classic-shell chrome that cannot act. The mobile drawer's trigger was exactly
// that: rendered on `/desktop`, where there is no sidebar to open, so pressing it
// painted the drawer's scrim over the desk and revealed nothing.

/**
 * The mode marker plus everything that must agree with it, in one round trip.
 *
 * A snapshot rather than a dozen reads: "the sidebar is gone" and "the desktop is
 * here" must be judged against the SAME document state, or a mid-navigation read
 * makes a correct build look half-switched.
 */
async function shellChrome(session) {
	const raw = await session.evalJs(`(() => {
		const box = (el) => {
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const root = document.querySelector('div[data-shell-mode]');
		const aside = document.querySelector('#app-sidebar');
		const topbar = document.querySelector('[data-desktop-topbar]');
		const classic = document.querySelector('[data-desktop-classic-mode]');
		return JSON.stringify({
			path: location.pathname,
			search: location.search,
			mode: root ? root.getAttribute('data-shell-mode') : null,
			sidebar: aside ? box(aside) : null,
			sidebarLinks: aside ? aside.querySelectorAll('a[href]').length : 0,
			drawerTriggers: document.querySelectorAll('[aria-controls="app-sidebar"]').length,
			scrims: document.querySelectorAll('#app-sidebar, .fixed.inset-0.z-30').length,
			desktopRoot: !!document.querySelector('[data-desktop-root]'),
			desktopX: document.querySelector('[data-desktop-root]') ? box(document.querySelector('[data-desktop-root]')) : null,
			dock: !!document.querySelector('[data-desktop-dock]'),
			taskbar: !!document.querySelector('[data-desktop-taskbar]'),
			launcherTrigger: !!document.querySelector('[data-desktop-launcher-trigger]'),
			topbar: topbar ? box(topbar) : null,
			classicEntry: classic
				? { tag: classic.tagName, href: classic.getAttribute('href'), inTopbar: !!classic.closest('[data-desktop-topbar]') }
				: null,
			menuLinks: [...document.querySelectorAll('a[data-shell-mode]')].map((a) => ({
				mode: a.getAttribute('data-shell-mode'),
				href: a.getAttribute('href')
			})),
			windows: document.querySelectorAll('[data-window-id]').length,
			windowIds: [...document.querySelectorAll('[data-window-id]')].map((w) => w.getAttribute('data-window-id')),
			loginVisible: !!document.querySelector('input[type="password"]'),
			historyLength: history.length,
			visibility: document.visibilityState
		});
	})()`);
	return JSON.parse(raw);
}

/**
 * `shellChrome` for the moment a navigation commits: a destroyed execution
 * context is retried for a bounded time instead of failing the flow with a
 * harness error that would hide the assertion being made.
 */
async function safeShellChrome(session, { attempts = 12 } = {}) {
	let lastError = null;
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			return await shellChrome(session);
		} catch (error) {
			lastError = error;
			await sleep(250);
		}
	}
	throw lastError;
}

/** Open the account menu with a real pointer. Returns false when it does not open. */
async function openAccountMenu(session) {
	if (await session.evalJs(`!!document.querySelector('#topbar-profile-menu')`).catch(() => false)) return true;
	const trigger = `document.querySelector('#topbar-profile-trigger')`;
	if (!(await session.evalJs(`!!${trigger}`).catch(() => false))) return false;
	await click(session, trigger, 'the account menu trigger');
	return waitFor(session, `!!document.querySelector('#topbar-profile-menu')`, { timeoutMs: 5000, intervalMs: 80 })
		.then(() => true)
		.catch(() => false);
}

/**
 * Switch modes through the account menu: open it, click the real link.
 *
 * Returns the chrome before and after so the caller asserts the transition, not
 * just the endpoint: "the desktop is gone and the sidebar is here" is what makes
 * this a mode change rather than a URL change.
 */
async function switchModeViaMenu(session, target) {
	const opened = await openAccountMenu(session);
	if (!opened) return { ok: false, detail: 'the account menu did not open with a real pointer' };
	const expression = `document.querySelector('#topbar-profile-menu a[data-shell-mode="${target}"]')`;
	const present = await session.evalJs(`!!(${expression})`).catch(() => false);
	if (!present) return { ok: false, detail: `the account menu has no link with data-shell-mode="${target}"` };
	const before = await safeShellChrome(session);
	await click(session, expression, `the account menu's "${target}" link`);
	const expected = target === 'classic' ? '/' : '/desktop';
	await waitFor(session, `location.pathname === ${js(expected)}`, { timeoutMs: 15000, intervalMs: 80 }).catch(
		() => {}
	);
	const after = await safeShellChrome(session);
	return { ok: after.path === expected, before, after, expected };
}

/**
 * Reload the document and wait for the NEW one.
 *
 * `Page.reload` resolves when the reload starts; a `performance.timeOrigin` that
 * changed is the commit barrier (the same one `navigate()` uses, for the same
 * reason: the old document is still evaluable and already `hidden`).
 */
async function reloadDocument(session) {
	const before = await session.evalJs(`performance.timeOrigin`).catch(() => null);
	await session.send('Page.reload', { ignoreCache: false });
	if (typeof before !== 'number') return;
	await waitFor(session, `performance.timeOrigin !== ${js(before)}`, { timeoutMs: 25000, intervalMs: 50 }).catch(
		() => {}
	);
}

/**
 * Walk the browser's OWN history by `delta` entries.
 *
 * `Alt+Left` dispatched through `Input.dispatchKeyEvent` does NOT reach the
 * browser's history shortcut (verified on this build: the key arrives at the
 * renderer and the URL does not change), so the gate drives the history stack
 * through the CDP `Page` domain instead — a browser-level history operation, not
 * a DOM mutation. It is the closest real equivalent to the toolbar's back button.
 */
async function historyStep(session, delta) {
	const history = await session.send('Page.getNavigationHistory');
	const target = history.entries[history.currentIndex + delta];
	if (!target) return null;
	await session.send('Page.navigateToHistoryEntry', { entryId: target.id });
	return { url: target.url, index: history.currentIndex + delta };
}

/**
 * Wait until the shell PUBLISHES `mode`, and say precisely what happened when it
 * does not.
 *
 * A reload is the interesting case: the shell legitimately has no mode marker
 * while it boots, so "wait for the sidebar OR the login form" would accept the
 * sign-in screen as an answer and report a signed-out operator as a pass in one
 * assertion and a mystery in the next. Waiting for the MARKER makes a real
 * sign-out a failure, and the diagnostic separates the two possible causes —
 * the session is gone (401) or the shell rendered the sign-in form with a live
 * session (a product defect, reported as one).
 */
async function waitForMode(session, mode, { timeoutMs = 25000 } = {}) {
	const condition = `document.querySelector('div[data-shell-mode]')?.getAttribute('data-shell-mode') === ${js(mode)}`;
	const reached = await waitFor(session, condition, { timeoutMs, intervalMs: 100 })
		.then(() => true)
		.catch(() => false);
	if (reached) return { ok: true, chrome: await safeShellChrome(session) };
	const check = await api(session, 'GET', '/api/auth/check').catch(() => ({ status: 0 }));
	const chrome = await safeShellChrome(session).catch(() => null);
	return {
		ok: false,
		check: check.status,
		chrome,
		detail:
			`no document in "${mode}" mode after ${timeoutMs} ms; the page was ${chrome?.path ?? 'unreadable'}` +
			` with ${chrome?.loginVisible ? 'the SIGN-IN FORM visible' : 'no sign-in form'}` +
			` and /api/auth/check answering ${check.status}`
	};
}

/**
 * Sign in through the shell's own form (real typing), not `/api/login`.
 *
 * The values are COMMITTED through the browser's own input-method path
 * (`Input.insertText`) rather than per-key, and then READ BACK before the submit
 * is clicked. Reason: `typeText`'s per-key route maps `.` to virtual-key 46
 * (DELETE) on a US layout, so the trailing dot of a password is silently dropped
 * — a harness limitation that would look exactly like "the product rejects valid
 * credentials". `insertText` is the same path cdp.mjs documents for CJK text and
 * it ends in a trusted `input` event, so the page's own binding runs; the
 * read-back is what keeps the distinction honest.
 */
async function loginThroughForm(session, username, password) {
	const usernameField = `document.querySelector('#username')`;
	const passwordField = `document.querySelector('#password')`;
	if (!(await session.evalJs(`!!${passwordField}`).catch(() => false))) {
		return { ok: false, detail: 'no #password field on the login screen' };
	}
	const fill = async (expression, value, label) => {
		await click(session, expression, label);
		await pressKey(session, 'a', { modifiers: MOD.Ctrl });
		await pressKey(session, 'Delete');
		await session.send('Input.insertText', { text: value });
		await sleep(120);
		const actual = await session.evalJs(`(${expression})?.value ?? null`).catch(() => null);
		return actual;
	};
	if (await session.evalJs(`!!${usernameField}`).catch(() => false)) {
		const typed = await fill(usernameField, username, 'the username field');
		if (typed !== username) return { ok: false, detail: `the username field holds "${typed}", not "${username}"` };
	}
	const typed = await fill(passwordField, password, 'the password field');
	if (typed !== password) {
		return { ok: false, detail: `the password field holds ${String(typed).length} character(s), not ${password.length}` };
	}
	const submit = buttonByText(`document.querySelector('form') ?? document`, '^(Sign in|登录|Sign In)$');
	if (!(await session.evalJs(`!!(${submit})`).catch(() => false))) {
		return { ok: false, detail: 'no submit button in the login form' };
	}
	await click(session, submit, 'the login submit button');
	return { ok: true };
}

// Palette helpers (the palette is the R0 surface above a window).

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
				label: (option.querySelector('span')?.textContent ?? option.textContent ?? '').trim()
			}))
		});
	})()`);
	return JSON.parse(raw);
}

// ── files helpers ────────────────────────────────────────────────────────

async function apiListing(session, path) {
	const result = await api(session, 'GET', `/api/files/browse?path=${encodeURIComponent(path)}`);
	const entries = result.data?.entries ?? [];
	return { status: result.status, entries, names: entries.map((entry) => entry.name).sort() };
}

async function apiTrash(session, dir) {
	const result = await api(session, 'GET', `/api/files/trash?path=${encodeURIComponent(dir)}`);
	return { status: result.status, entries: result.data?.entries ?? [], ids: (result.data?.entries ?? []).map((e) => e.id).sort() };
}

/**
 * Delete one path for good: a permanent delete when the engine allows it, else a
 * normal delete plus the exact bin entry it produced (never the whole bin).
 */
async function purgePath(session, dir, name) {
	const path = dir ? `${dir}/${name}` : name;
	const hard = await api(session, 'DELETE', `/api/files?path=${encodeURIComponent(path)}&permanent=true`);
	if (hard.status === 200) return { ok: true, detail: 'permanent' };
	const soft = await api(session, 'DELETE', `/api/files?path=${encodeURIComponent(path)}`);
	if (soft.status !== 200) {
		return { ok: false, detail: `DELETE ${soft.status} ${JSON.stringify(soft.data)}` };
	}
	const id = soft.data?.id ?? null;
	if (!id) return { ok: false, detail: 'deleted but the engine returned no bin id' };
	const purge = await api(
		session,
		'DELETE',
		`/api/files?path=${encodeURIComponent(`${dir}/.atnas-trash/${id}/${name}`)}&permanent=true`
	);
	return purge.status === 200
		? { ok: true, detail: 'deleted + bin purged' }
		: { ok: false, detail: `purge ${purge.status} ${JSON.stringify(purge.data)}` };
}

/** Is `name` currently in `dir`'s listing? */
async function listingHas(session, dir, name) {
	const listing = await apiListing(session, dir);
	return listing.names.includes(name);
}

/**
 * Click the name cell of the directory `name` inside the files window `windowId`.
 *
 * The row's name is a real `<button onclick={navigateTo(entry)}>` in FilesView —
 * a tree entry in the listing, not a hidden navigation API — so this is a normal
 * pointer click at the row's own coordinates.
 */
async function enterDirectory(session, windowId, name) {
	const expression = `(() => {
		const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
		const body = win?.querySelector(${js(S.windowBody)});
		if (!body) return null;
		for (const row of body.querySelectorAll('[data-file-index]')) {
			const button = row.querySelector('td button');
			if (button && button.textContent.trim() === ${js(name)}) return button;
		}
		return null;
	})()`;
	await click(session, expression, `the "${name}" row in the files window`);
}

/** Wait until the files window shows `name` in its listing. */
async function waitForRow(session, windowId, name, timeoutMs = 15000) {
	return waitFor(
		session,
		`(() => {
			const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
			const body = win?.querySelector(${js(S.windowBody)});
			if (!body) return false;
			return [...body.querySelectorAll('[data-file-index]')].some((row) => {
				const button = row.querySelector('td button');
				return ((button ? button.textContent : row.innerText) || '').includes(${js(name)});
			});
		})()`,
		{ timeoutMs, intervalMs: 150 }
	)
		.then(() => true)
		.catch(() => false);
}

/**
 * The files window's toolbar "New Folder" control.
 *
 * Preferred contract: `[data-files-new-folder]`. The FilesView that shipped
 * exposes the control only by its visible label (`files.newFolder`, two locales),
 * so the label is the fallback — and the caller notes which one was used, because
 * a label is a weaker hook than an attribute.
 */
async function newFolderControl(session, windowId) {
	const expression = `(() => {
		const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
		const body = win?.querySelector(${js(S.windowBody)});
		if (!body) return null;
		const named = body.querySelector('[data-files-new-folder]');
		if (named) return named;
		return [...body.querySelectorAll('button')].find((button) =>
			/^(New Folder|新建文件夹|New folder)$/.test((button.textContent || '').trim()));
	})()`;
	const via = await session.evalJs(`(() => {
		const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
		const body = win?.querySelector(${js(S.windowBody)});
		if (!body) return 'none';
		if (body.querySelector('[data-files-new-folder]')) return '[data-files-new-folder]';
		const byLabel = [...body.querySelectorAll('button')].some((button) =>
			/^(New Folder|新建文件夹|New folder)$/.test((button.textContent || '').trim()));
		return byLabel ? 'label' : 'none';
	})()`);
	if (via === 'none') return null;
	return { via, expression };
}

/** Is the first open modal a real modal surface (role=dialog, aria-modal)? */
function firstModal(state) {
	return state.modals[0] ?? null;
}

/** Best-effort drawer: an explicit drawer primitive or an edge-anchored modal. */
function drawerOf(state) {
	if (state.drawers.length) return { surface: state.drawers[0], kind: 'drawer-primitive' };
	const edge = state.modals.find((modal) => {
		const tall = modal.rect.h >= state.innerH * 0.6;
		const narrow = modal.rect.w <= state.innerW * 0.6;
		const left = modal.rect.x <= 2;
		const right = Math.abs(modal.rect.x + modal.rect.w - state.innerW) <= 2;
		return tall && narrow && (left || right);
	});
	return edge ? { surface: edge, kind: 'edge-anchored modal' } : null;
}

// ── apps helpers ─────────────────────────────────────────────────────────

/** Templates that have both ports and volumes (what A10's review must show). */
async function templateCandidates(session) {
	const list = await rpcTry(session, 'apps.template.list');
	if (!list.ok) return [];
	const rows = Array.isArray(list.value) ? list.value : [];
	return rows
		.filter((row) => row?.template && (row.template.ports?.length ?? 0) > 0 && (row.template.volumes?.length ?? 0) > 0)
		.map((row) => ({
			id: row.id,
			valid: row.valid !== false && (row.problems?.length ?? 0) === 0,
			name: row.template.name?.en ?? row.template.name?.zh ?? row.id,
			ports: row.template.ports ?? [],
			volumes: row.template.volumes ?? []
		}));
}

// ── page content markers ─────────────────────────────────────────────────

/**
 * Capture, from the page's own route, a marker the window must reproduce.
 *
 * R1 pages have no `<h1>` (the page title lives in the shell's top bar), so the
 * marker is real rendered content of each page: a table row (alerts), a
 * filesystem name (filesystems), the unit list the logs page loads over RPC
 * (select options), the files listing's first rows, or a widget/gallery landmark.
 * The same page mounted in a window must produce the same marker — which is what
 * "the page content renders inside the window" means here.
 */
async function captureMarker(pageId) {
	const checks = {
		dashboard: `document.querySelectorAll('main h2').length > 0`,
		filesystems: `!!document.querySelector('main strong, main h2')`,
		alerts: `!!document.querySelector('main table tbody tr, main h2')`,
		logs: `document.querySelectorAll('main select option').length > 1`,
		files: `document.querySelectorAll('main [data-file-index]').length > 0`,
		apps: `document.querySelectorAll('main h3, main table tbody tr').length > 0`,
		// R2.1 adapters: each route renders ONE view, and that view's own heading
		// (or, for backups, its jobs section / controls) is the rendered evidence
		// that the route mounted. The marker itself is only diagnostic for these
		// three — no flow asserts their window content — but the capture must not
		// block for 20 s on a route it has no condition for.
		backups: `!!document.querySelector('main h2, main button')`,
		photos: `!!document.querySelector('main h1')`,
		downloads: `!!document.querySelector('main h1')`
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
				rows: [...main.querySelectorAll('[data-file-index]')]
					.map((row) => {
						const button = row.querySelector('td button');
						return ((button ? button.textContent : row.innerText) || '').trim().replace(/\\s+/g, ' ');
					}).filter(Boolean).slice(0, 5),
				tableRows: [...main.querySelectorAll('table tbody tr')]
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
 * A factory returning "the window body reproduces `marker`" for one window id.
 *
 * A function rather than a string because the caller knows the window id only
 * after the click that opens it, and the condition must be scoped to THAT window
 * (two files windows would otherwise match each other's content).
 */
function contentCondition(pageId, marker) {
	if (!marker || marker.error) return null;
	const bodyFor = (windowId) =>
		`document.querySelector('[data-window-id="' + ${js(windowId)} + '"] ${S.windowBody}')`;
	if (marker.rows?.length) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const rows = [...body.querySelectorAll('[data-file-index]')].map((row) => {
				const button = row.querySelector('td button');
				return ((button ? button.textContent : row.innerText) || '').trim().replace(/\\s+/g, ' ');
			});
			return ${js(marker.rows)}.some((value) => rows.includes(value));
		})()`;
	}
	if (marker.tableRows?.length) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const rows = [...body.querySelectorAll('table tbody tr')]
				.map((tr) => tr.innerText.trim().replace(/\\s+/g, ' ')).filter(Boolean);
			return rows.some((row) => ${js(marker.tableRows[0])}.includes(row) || row.includes(${js(marker.tableRows[0])}));
		})()`;
	}
	if (marker.options?.length > 1) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const options = [...body.querySelectorAll('select option')]
				.map((o) => (o.textContent || '').trim()).filter(Boolean);
			return options.length >= ${Math.min(2, marker.options.length)} && options.includes(${js(marker.options[0])});
		})()`;
	}
	if (marker.strongs?.length) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const values = [...body.querySelectorAll('strong')].map((n) => (n.textContent || '').trim());
			return ${js(marker.strongs)}.some((value) => values.includes(value));
		})()`;
	}
	if (marker.headings?.length) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const values = [...body.querySelectorAll('h1,h2,h3')].map((n) => (n.textContent || '').trim());
			return ${js(marker.headings)}.some((value) => values.includes(value));
		})()`;
	}
	if (marker.aria?.length) {
		return (windowId) => `(() => {
			const body = ${bodyFor(windowId)};
			if (!body) return false;
			const labels = [...body.querySelectorAll('[aria-label]')].map((n) => (n.getAttribute('aria-label') || '').trim());
			return ${js(marker.aria)}.some((value) => labels.includes(value));
		})()`;
	}
	if (marker.tables > 0) {
		return (windowId) => `!!${bodyFor(windowId)}?.querySelector('table')`;
	}
	return null;
}

function describeMarker(marker) {
	if (!marker) return 'none';
	if (marker.error) return `capture failed: ${marker.error}`;
	if (marker.rows?.length) return `file row "${marker.rows[0].slice(0, 60)}"`;
	if (marker.tableRows?.length) return `table row "${marker.tableRows[0].slice(0, 60)}"`;
	if (marker.options?.length > 1) return `select options (${marker.options.length})`;
	if (marker.strongs?.length) return `strong "${marker.strongs[0].slice(0, 60)}"`;
	if (marker.headings?.length) return `heading "${marker.headings[0].slice(0, 60)}"`;
	if (marker.aria?.length) return `aria-label "${marker.aria[0].slice(0, 60)}"`;
	if (marker.tables > 0) return 'table';
	return 'none';
}

// ── the run ──────────────────────────────────────────────────────────────

const profile = createProfile('atnas-desktop-');
const edge = launchEdge({ edge: EDGE, port: PORT, profile, width: 1600, height: 1000 });

let session;
let setupError = null;
let recorder = null;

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
	templates: [],
	filesDir: null,
	probeCreation: null,
	visibilityRecoveries: 0,
	baseline: {
		users: null,
		sessions: null,
		locale: null,
		theme: null,
		lang: null,
		listing: [],
		trashIds: []
	}
};

async function ensureRole(role) {
	if (ctx.currentRole === role) return;
	const username = role === 'admin' ? USER : ctx.readonlyUser;
	const password = role === 'admin' ? PASSWORD : ctx.readonlyPassword;
	if (!username) throw new Error('no readonly account is available for this run');
	const login = await loginAs(session, username, password);
	if (login.status !== 200) throw new Error(`login as ${role} failed: HTTP ${login.status}`);
	const id = await sessionIdFor(login.token);
	if (id) ctx.createdSessionIds.push(id);
	ctx.currentRole = role;
}

/**
 * Purge leftovers from an earlier aborted run of THIS gate, by its reserved
 * prefix, before the baseline is captured. A crashed run must not make the next
 * run's "back to baseline" assertion lie.
 */
async function purgeResidue() {
	const purged = [];
	if (ctx.filesDir) {
		const listing = await apiListing(session, ctx.filesDir);
		for (const name of listing.names.filter((name) => PROBE_NAME_PATTERN.test(name))) {
			const outcome = await purgePath(session, ctx.filesDir, name);
			purged.push(`${name}${outcome.ok ? '' : ` (FAILED: ${outcome.detail})`}`);
		}
		const trash = await apiTrash(session, ctx.filesDir);
		for (const entry of trash.entries.filter((row) => PROBE_NAME_PATTERN.test(row.name ?? ''))) {
			await api(
				session,
				'DELETE',
				`/api/files?path=${encodeURIComponent(`${ctx.filesDir}/.atnas-trash/${entry.id}/${entry.name}`)}&permanent=true`
			);
			purged.push(`bin:${entry.name}`);
		}
	}
	const users = await rpcTry(session, 'auth.list_users');
	if (users.ok) {
		for (const row of users.value ?? []) {
			if (typeof row.username === 'string' && row.username.startsWith(PROBE_PREFIX)) {
				const removed = await rpcTry(session, 'auth.delete_user', { username: row.username });
				purged.push(`user:${row.username}${removed.ok ? '' : ' (FAILED)'}`);
			}
		}
	}
	return purged;
}

// ── setup ────────────────────────────────────────────────────────────────

try {
	session = await connectCdp({ port: PORT, out: OUT, strictEval: true });
	await session.send('Page.enable');
	await session.send('Runtime.enable');
	startVisibilityWatchdog();

	await navigate(session, '/');
	await waitFor(
		session,
		`!!document.querySelector('input[type="password"]') || !!document.querySelector('[data-shell-title]')`,
		{ timeoutMs: 20000 }
	).catch(() => {});

	const login = await loginAs(session, USER, PASSWORD);
	if (login.status !== 200) throw new Error(`admin login failed: HTTP ${login.status}`);
	ctx.adminToken = login.token;
	ctx.currentRole = 'admin';
	const adminSessionId = await sessionIdFor(login.token);
	if (adminSessionId) ctx.createdSessionIds.push(adminSessionId);

	await navigate(session, '/');
	// P1 deleted the classic sidebar; the authenticated shell is the one with the
	// top bar's page title.
	await waitFor(session, `!!document.querySelector('[data-shell-title]')`, { timeoutMs: 20000 })
		.catch(() => {});

	// The first filesystem mount is where the files flows create their probe
	// directory (root is a mount LIST, not a writable directory).
	const rootListing = await apiListing(session, '');
	ctx.filesDir = rootListing.entries.find((entry) => entry.is_dir)?.name ?? null;

	// ── residue purge, then the baseline ──
	const residue = await purgeResidue();
	if (residue.length > 0) {
		console.log(`residue: purged leftovers from an earlier run: ${residue.join(', ')}`);
	}

	const users = await rpcTry(session, 'auth.list_users');
	const sessions = await rpcTry(session, 'system.sessions.list');
	ctx.baseline.users = users.ok ? users.value : null;
	ctx.baseline.sessions = sessions.ok ? sessions.value : null;
	ctx.baseline.locale = await session.evalJs(`localStorage.getItem('atnas:locale')`);
	ctx.baseline.theme = await session.evalJs(`localStorage.getItem('nasty-theme')`);
	ctx.baseline.lang = await session.evalJs('document.documentElement.lang');
	if (ctx.filesDir) {
		ctx.baseline.listing = (await apiListing(session, ctx.filesDir)).names;
		ctx.baseline.trashIds = (await apiTrash(session, ctx.filesDir)).ids;
	}

	// ── the readonly probe account (A18 needs a real readonly login) ──
	if (!ctx.readonlyUser) {
		ctx.readonlyUser = probeNames.readonly;
		ctx.readonlyPassword = probePassword;
		onCleanup('delete the readonly probe account', async () => {
			if (!ctx.readonlyCreated) return { ok: true, detail: 'not created' };
			await rpc(session, 'auth.delete_user', { username: probeNames.readonly });
			const after = await rpc(session, 'auth.list_users');
			const gone = !(after ?? []).some((row) => row.username === probeNames.readonly);
			return gone ? { ok: true } : { ok: false, detail: `${probeNames.readonly} is still listed` };
		});
		const created = await rpcTry(session, 'auth.create_user', {
			username: probeNames.readonly,
			password: probePassword,
			role: 'readonly',
			file_principal: null
		});
		ctx.readonlyCreated = created.ok;
		if (!created.ok) console.log(`setup: could not create a readonly probe account (${created.error})`);
	}

	// ── page content markers, captured from each page's own route as admin ──
	for (const pageId of WINDOWABLE) {
		ctx.markers[pageId] = await captureMarker(pageId);
	}

	// ── the app catalogue the apps flows drive (one RPC, real data) ──
	ctx.templates = await templateCandidates(session);

	// ── the network recorder (A15/A16) ──
	recorder = await startNetworkRecorder(session);

	console.log(`desktop gate against ${BASE}`);
	console.log(
		`baseline: users ${ctx.baseline.users ? ctx.baseline.users.length : 'unreadable'}, ` +
			`sessions ${ctx.baseline.sessions ? ctx.baseline.sessions.length : 'unreadable'}, ` +
			`locale ${ctx.baseline.lang}, filesystem ${ctx.filesDir ?? '(none)'}, ` +
			`listing ${ctx.baseline.listing.length} entries, recycle bin ${ctx.baseline.trashIds.length}, ` +
			`readonly probe ${ctx.readonlyCreated ? probeNames.readonly : ctx.readonlyUser ?? '(none)'}`
	);
	console.log(
		`markers: ${WINDOWABLE.map((pageId) => `${pageId} <- ${describeMarker(ctx.markers[pageId])}`).join('; ')}`
	);
	console.log(`templates with ports+volumes: ${ctx.templates.length}`);
} catch (error) {
	setupError = error;
	const flow = newFlow('harness', 'the gate connected, logged in and read the baseline');
	flow.check('setup completed', false, error.message);
}

// ── A1: desktop layout inside the shell ──────────────────────────────────

if (!setupError) {
	await runFlow('shell', 'A1 — PC layout: shell + icon grid + dock + taskbar, no h-scroll @1440', async (flow) => {
		await setViewport(session, { width: 1440, height: 900 });
		// Wait for the metrics override to reach the page, not 300 ms of hope.
		await waitFor(session, `innerWidth === 1440`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}

		const state = await snapshot(session);
		flow.check('the viewport is exactly 1440 CSS pixels', state.innerW === 1440, `innerWidth ${state.innerW}`);
		flow.check('/desktop renders the desktop root', !!state.rootRect, 'no [data-desktop-root]');
		flow.check(
			'the desktop renders inside the shell (inside <main>, below the top bar)',
			!!state.mainRect &&
				!!state.rootRect &&
				state.rootRect.x >= state.mainRect.x - 1 &&
				state.rootRect.y >= state.mainRect.y - 1 &&
				state.rootRect.x + state.rootRect.w <= state.mainRect.x + state.mainRect.w + 1,
			`root ${JSON.stringify(state.rootRect)} main ${JSON.stringify(state.mainRect)}`
		);
		flow.check('the dock is visible', !!state.dockRect && state.dockRect.h > 0, JSON.stringify(state.dockRect));
		flow.check('the dock has at least one app', state.dockItems.length > 0, `${state.dockItems.length} items`);
		flow.check(
			'the desk has no second app-icon grid (v2.1: the dock is the only app entry)',
			state.gridItems.length === 0,
			`${state.gridItems.length} non-dock app entries`
		);
		flow.check('the taskbar is visible', !!state.taskbarRect && state.taskbarRect.h > 0, JSON.stringify(state.taskbarRect));
		flow.check(
			'the dock sits at the bottom of the desktop surface',
			!!state.dockRect && !!state.rootRect && state.dockRect.y > state.rootRect.y + state.rootRect.h / 2,
			JSON.stringify(state.dockRect)
		);
		flow.check(
			'no page-level horizontal scroll at 1440',
			state.docScrollW <= state.innerW && state.docScrollLeft === 0,
			`scrollWidth ${state.docScrollW} > innerWidth ${state.innerW}, scrollLeft ${state.docScrollLeft}`
		);
		flow.check(
			'no horizontal scroll inside <main> at 1440',
			(state.mainScrollW ?? 0) <= (state.mainClientW ?? 0) + 1,
			`main scrollWidth ${state.mainScrollW} > clientWidth ${state.mainClientW}`
		);
		await session.shot('desktop-shell-1440');
	});

	// ── dock: the R1 derivation assertion (kept, now with the R2 app set) ──

	await runFlow('dock', "dock items === the role's navigation ∩ windowable pages", async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}

		// The session's own navigation: the command palette is rendered from the
		// same `resolveNavigation()` the sidebar uses, and lists every page this
		// role may see (the dock is a filtered subset of that list).
		const paletteOpened = await openPalette(session);
		flow.check('Ctrl+K opens the palette (the navigation reader)', paletteOpened > 0);
		if (!paletteOpened) return;
		const adminNav = await paletteIds(session);
		await closePalette(session);

		const state = await snapshot(session);
		const adminDock = ids(state.dockItems);
		const navIds = ids(adminNav.options);
		const adminExpected = WINDOWABLE.filter((pageId) => navIds.includes(pageId));
		flow.check(
			'the admin dock lists exactly the navigation pages the registry can window',
			sameSet(adminDock, adminExpected),
			`dock [${adminDock}] vs navigation ∩ windowable [${adminExpected}]`
		);
		flow.check(
			'every dock item is a page this session may see',
			adminDock.every((pageId) => navIds.includes(pageId)),
			`dock [${adminDock}] not all in navigation [${navIds.join(', ')}]`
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

		// ── the readonly half: no admin-only page on any desktop surface ──
		if (!ctx.readonlyCreated && !args['readonly-user']) {
			flow.check(
				'a readonly account is available for the dock check',
				false,
				'auth.create_user failed for the readonly probe (see setup output)'
			);
			return;
		}
		await ensureRole('readonly');
		const roReady = await resetDesktop(session);
		if (!roReady.ok) {
			flow.check('the /desktop route exists for the readonly login', false, roReady.reason);
			return;
		}
		const roPaletteOpened = await openPalette(session);
		flow.check('the palette opens for the readonly login', roPaletteOpened > 0);
		if (!roPaletteOpened) return;
		const roNav = await paletteIds(session);
		await closePalette(session);
		const roState = await snapshot(session);
		const roDock = ids(roState.dockItems);
		const roNavIds = ids(roNav.options);
		const roExpected = WINDOWABLE.filter((pageId) => roNavIds.includes(pageId));
		flow.check(
			'the readonly dock lists exactly the readonly navigation pages the registry can window',
			sameSet(roDock, roExpected),
			`dock [${roDock}] vs navigation ∩ windowable [${roExpected}]`
		);
		flow.check(
			'the readonly dock does not list the admin-only logs app',
			!roDock.includes('logs'),
			roDock.join(', ')
		);
		const adminOnlyInDesktop = await session
			.evalJs(`(() => {
				const adminOnly = ${js(ADMIN_ONLY_PAGES)};
				return JSON.stringify([...document.querySelectorAll('[data-desktop-app]')]
					.map((el) => el.getAttribute('data-desktop-app'))
					.filter((pageId) => adminOnly.includes(pageId)));
			})()`)
			.then((raw) => JSON.parse(raw));
		flow.check(
			'no admin-only page exists anywhere on the readonly desktop',
			adminOnlyInDesktop.length === 0,
			adminOnlyInDesktop.join(', ')
		);
		flow.check(
			'the readonly desktop still lists the pages it may open',
			roDock.length > 0 && roDock.every((pageId) => roExpected.includes(pageId)),
			`${roDock.length} items: ${roDock.join(', ')}`
		);
		await session.shot('desktop-dock-readonly');
	});

	// ── A2: several windows, each with its own content ────────────────────

	await runFlow('window-open', 'A2 — files + apps + a third app: each window renders its own content', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}

		// The R1 pair first: this is the same assertion set the R1 gate proved, so
		// a regression in the R1 window host is visible before the R2 apps are.
		const first = await openWindow(session, 'filesystems');
		const second = await openWindow(session, 'alerts');
		const pair = await snapshot(session);
		flow.check('two R1 apps produced exactly two windows', pair.windows.length === 2, `${pair.windows.length} windows`);
		flow.check(
			'the two windows are the two apps opened, once each',
			sameSet(
				pair.windows.map((window) => window.page),
				['filesystems', 'alerts']
			),
			pair.windows.map((window) => `${window.id}:${window.page}`).join(', ')
		);
		for (const pageId of ['filesystems', 'alerts']) {
			const window = pair.windows.find((candidate) => candidate.page === pageId);
			flow.check(
				`the ${pageId} window is a labelled region`,
				!!window && window.role === 'region' && window.name.length > 0,
				window ? `role=${window.role} name="${window.name}"` : 'window missing'
			);
			const condition = contentCondition(pageId, ctx.markers[pageId]);
			const rendered = condition
				? await waitFor(session, condition(window.id), { timeoutMs: 20000, intervalMs: 150 })
						.then(() => true)
						.catch(() => false)
				: (window?.bodyText ?? '').length > 40;
			flow.check(
				`the hosted ${pageId} page rendered its own content`,
				rendered,
				rendered
					? describeMarker(ctx.markers[pageId])
					: `${describeMarker(ctx.markers[pageId])}; body "${(window?.bodyText ?? '').slice(0, 160)}" ` +
						`${JSON.stringify(await renderState(session))}`
			);
		}
		flow.check(
			'exactly one of the R1 windows is focused/topmost',
			pair.windows.filter((window) => window.active).length === 1 &&
				topWindow(pair.windows)?.active === true,
			pair.windows.map((window) => `${window.page}:${window.active}`).join(' ')
		);
		flow.check(
			'the taskbar lists both windows and marks the focused one',
			pair.taskbar.length === 2 && pair.taskbar.filter((entry) => entry.pressed).length === 1,
			pair.taskbar.map((entry) => `${entry.id}${entry.pressed ? '*' : ''}`).join(', ')
		);

		// Now the R2 requirement: files AND apps must be windowable too, and a
		// third app must be open with them. A missing dock item is a FAILURE that
		// names the contract — a windowing app the dock does not offer cannot be
		// opened by a user at all.
		for (const appId of ['files', 'apps']) {
			const present = await session.evalJs(
				`!!document.querySelector(${js(S.dock)} + ' [data-desktop-app="' + ${js(appId)} + '"]')`
			);
			flow.check(
				`the dock offers the R2 app "${appId}" (A2/A7/A10/A11 need it)`,
				present === true,
				`missing contract: [data-desktop-dock] [data-desktop-app="${appId}"] — the app is not windowable on this build`
			);
		}

		const filesWindow = await tryOpenWindow(session, 'files');
		const appsWindow = await tryOpenWindow(session, 'apps');
		const third = await tryOpenWindow(session, 'dashboard');
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length >= 4`, { timeoutMs: 4000 }).catch(() => {});
		const state = await snapshot(session);

		flow.check(
			'at least three app windows are open together',
			state.windows.length >= 3,
			`${state.windows.length} windows: ${state.windows.map((window) => window.page).join(', ')}`
		);
		flow.check(
			'a files window exists and renders a listing',
			!!filesWindow && (windowById(state, filesWindow)?.fileRows.length ?? 0) > 0,
			filesWindow
				? `files window ${filesWindow}: rows ${JSON.stringify(windowById(state, filesWindow)?.fileRows ?? [])}`
				: 'missing contract: a windowed files view ([data-window-page="files"] with [data-file-index] rows)'
		);
		flow.check(
			'an apps window exists and renders the app centre',
			!!appsWindow && !!windowById(state, appsWindow),
			appsWindow ? `apps window ${appsWindow}` : 'missing contract: a windowed apps view ([data-window-page="apps"])'
		);
		if (appsWindow) {
			const appsBody = windowById(state, appsWindow)?.bodyText ?? '';
			flow.check(
				'the apps window rendered the app centre content',
				appsBody.length > 40,
				`apps window body ${JSON.stringify(appsBody.slice(0, 80))}`
			);
		}
		if (third) {
			flow.check(
				'the third app window rendered its own content',
				(windowById(state, third)?.bodyText ?? '').length > 20,
				`third window ${third}`
			);
		}
		const bodies = state.windows
			.map((window) => ({ page: window.page, head: window.bodyText.slice(0, 60) }))
			.filter((row) => row.head.length > 0);
		const distinct = new Set(bodies.map((row) => row.head));
		flow.check(
			'each window shows its own page content (no window is a copy of another)',
			bodies.length >= 3 && distinct.size === bodies.length,
			bodies.map((row) => `${row.page}:"${row.head.slice(0, 24)}"`).join(' | ')
		);
		await session.shot('desktop-three-windows');
	});

	// ── window-focus: raising the covered window moves the markers ────────

	await runFlow('window-focus', 'raise the covered window: the active marker moves', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		await openWindow(session, 'filesystems');
		const second = await openWindow(session, 'alerts');
		const before = await snapshot(session);
		const lower = before.windows.find((window) => window.page === 'filesystems');
		const upper = windowById(before, second);
		flow.check(
			'the alerts window starts on top and filesystems is below it',
			!!lower && !!upper && upper.active === true && lower.active === false,
			`active ${before.windows.filter((window) => window.active).map((window) => window.page).join(', ')}`
		);
		flow.check('the two windows are stacked bottom to top', before.windows.length === 2, `${before.windows.length}`);

		// A real pointer raise: click a title-bar point the lower window owns. R2
		// windows are free rectangles, so such a point normally exists; when the
		// lower window is fully covered the taskbar is the documented switch.
		const point = lower ? await ownedTitlebarPoint(session, lower.id) : null;
		if (point) {
			await mouseMove(session, point.x, point.y);
			await mouseClick(session, point.x, point.y);
			flow.note('the lower title bar had a reachable point, so it was clicked directly');
		} else if (lower) {
			flow.note('the covered window had no reachable title-bar point; the taskbar raise is used');
			await clickTaskbar(session, lower.id);
		}
		if (!lower) return;
		const raised = await waitFor(
			session,
			`(() => {
				const windows = [...document.querySelectorAll(${js(S.window)})];
				const top = windows[windows.length - 1];
				return top?.getAttribute('data-window-id') === ${js(lower.id)} &&
					top.getAttribute('data-window-active') === 'true';
			})()`,
			{ timeoutMs: 6000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the covered window becomes the topmost/focused window', raised === true);

		const after = await snapshot(session);
		const top = topWindow(after);
		flow.check(
			'the raised window is the last one in DOM order and carries the active flag',
			top?.id === lower.id && top?.active === true,
			`top ${top?.id}`
		);
		flow.check(
			'the previously active window lost the active flag',
			windowById(after, second)?.active === false,
			`alerts active=${windowById(after, second)?.active}`
		);
		flow.check(
			'the stack position of the raised window is now the highest',
			after.windows.every((window) => window.id === lower.id || window.z < top.z),
			after.windows.map((window) => `${window.id}:${window.z}`).join(' ')
		);
		const pressed = after.taskbar.filter((entry) => entry.pressed);
		flow.check(
			'the taskbar active marker moved to the raised window',
			pressed.length === 1 && pressed[0].id === lower.id,
			after.taskbar.map((entry) => `${entry.id}${entry.pressed ? '*' : ''}`).join(', ')
		);
		flow.check(
			'the raised window is still the only focused one',
			after.windows.filter((window) => window.active).length === 1
		);
		await session.shot('desktop-raised');
	});

	// ── window-close: close one window; the rest keeps working ────────────

	await runFlow('window-close', 'close one window: it is gone everywhere and the other still works', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const remaining = await openWindow(session, 'filesystems');
		const closing = await openWindow(session, 'alerts');
		const before = await snapshot(session);
		flow.check(
			'both windows are open before the close',
			before.windows.length === 2 && !!windowById(before, closing) && !!windowById(before, remaining),
			before.windows.map((window) => window.id).join(', ')
		);

		await click(session, q(`[data-window-id="${closing}"] ${S.actionClose}`), 'the close control of the alerts window');
		const gone = await waitFor(
			session,
			`!document.querySelector('[data-window-id="${closing}"]') &&
			 !document.querySelector('[data-taskbar-window="${closing}"]')`,
			{ timeoutMs: 6000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the closed window is removed from the desktop and the taskbar', gone === true);

		const after = await snapshot(session);
		flow.check(
			'exactly the other window remains',
			after.windows.length === 1 && after.windows[0].id === remaining,
			after.windows.map((window) => window.id).join(', ')
		);
		flow.check(
			'the taskbar no longer lists the closed window',
			after.taskbar.length === 1 && after.taskbar[0].id === remaining,
			after.taskbar.map((entry) => entry.id).join(', ')
		);
		flow.check(
			'the remaining window is the focused/topmost one',
			windowById(after, remaining)?.active === true && after.taskbar[0]?.pressed === true,
			`active=${windowById(after, remaining)?.active}`
		);
		const condition = contentCondition('filesystems', ctx.markers.filesystems);
		const stillRendered = condition
			? await waitFor(session, condition(remaining), { timeoutMs: 10000 })
					.then(() => true)
					.catch(() => false)
			: (windowById(after, remaining)?.bodyText.length ?? 0) > 40;
		flow.check(
			'the remaining window still shows its page content',
			stillRendered === true,
			stillRendered === true
				? undefined
				: `${describeMarker(ctx.markers.filesystems)}; body "${(windowById(after, remaining)?.bodyText ?? '').slice(0, 160)}" ` +
					JSON.stringify(await renderState(session))
		);

		// "Still works" is a result, not a claim: focus it again, then open a new one.
		await clickTaskbar(session, remaining);
		const stillFocused = await waitFor(
			session,
			`document.querySelector('[data-window-id="${remaining}"]')?.getAttribute('data-window-active') === 'true'`,
			{ timeoutMs: 4000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the remaining window can still be focused from the taskbar', stillFocused === true);
		const reopened = await openWindow(session, 'dashboard');
		const final = await snapshot(session);
		flow.check(
			'the window manager still opens a new window after a close',
			final.windows.length === 2 && !!windowById(final, reopened),
			final.windows.map((window) => window.id).join(', ')
		);
		await session.shot('desktop-closed-one');
	});

	// ── A3: free move ─────────────────────────────────────────────────────

	await runFlow('window-move', 'A3 — a real title-bar drag moves the window by the drag delta', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await openWindow(session, 'filesystems');
		let state = await snapshot(session);
		let window = windowById(state, windowId);
		flow.check('the window opened in the open (non-maximized) state', window?.state === 'open', window?.state);

		// A maximized window cannot be moved (C5): restore it if the build opened
		// one that way, through the real control, before judging the drag.
		if (window?.state === 'maximized') {
			await click(session, q(`${S.actionRestore}`), 'the restore action');
			await waitFor(session, `document.querySelector('[data-window-id]').getAttribute('data-window-state') === 'open'`, {
				timeoutMs: 3000
			}).catch(() => {});
			state = await snapshot(session);
			window = windowById(state, windowId);
		}

		const start = await ownedTitlebarPoint(session, windowId);
		flow.check('the title bar has a reachable point owned by this window', !!start, JSON.stringify(start));
		if (!start) return;

		// Instrument the real pointer pipeline: the assertion is "the rect moved by
		// the delta", but a drag that delivered no pointermove would prove nothing.
		await session.evalJs(`(() => {
			window.__atnasGateMoves = 0;
			if (window.__atnasGateMoveHandler) document.removeEventListener('pointermove', window.__atnasGateMoveHandler, true);
			window.__atnasGateMoveHandler = () => { window.__atnasGateMoves += 1; };
			document.addEventListener('pointermove', window.__atnasGateMoveHandler, true);
			return true;
		})()`);
		const delta = { x: 140, y: 60 };
		const workspaceBefore = workspaceOf(state);
		await mouseDrag(
			session,
			start,
			{ x: start.x + delta.x, y: start.y + delta.y },
			{ steps: 12, stepDelayMs: 16, settleMs: 250 }
		);
		const moves = Number(await session.evalJs('window.__atnasGateMoves')) || 0;
		await session.evalJs(`(() => {
			if (window.__atnasGateMoveHandler) document.removeEventListener('pointermove', window.__atnasGateMoveHandler, true);
			delete window.__atnasGateMoveHandler;
			delete window.__atnasGateMoves;
			return true;
		})()`);
		flow.check('the drag delivered real pointermove events', moves >= 4, `${moves} pointermove events for 12 steps`);

		const after = await snapshot(session);
		const moved = windowById(after, windowId);
		flow.check(
			'the window moved by the drag delta (within a few px)',
			Math.abs(moved.rect.x - (window.rect.x + delta.x)) <= 3 &&
				Math.abs(moved.rect.y - (window.rect.y + delta.y)) <= 3,
			`before ${JSON.stringify(window.rect)} after ${JSON.stringify(moved.rect)} delta wanted ${JSON.stringify(delta)}`
		);
		flow.check(
			'the drag changed neither the window size nor the workspace',
			moved.rect.w === window.rect.w &&
				moved.rect.h === window.rect.h &&
				JSON.stringify(workspaceOf(after)) === JSON.stringify(workspaceBefore),
			`size ${moved.rect.w}x${moved.rect.h} vs ${window.rect.w}x${window.rect.h}`
		);
		flow.check(
			'the published bounds attribute agrees with the measured rect',
			!!moved.boundsRect &&
				Math.abs(moved.boundsRect.w - moved.rect.w) <= 2 &&
				Math.abs(moved.boundsRect.h - moved.rect.h) <= 2,
			`bounds ${moved.bounds} vs rect ${JSON.stringify(moved.rect)}`
		);
		flow.check('the drag did not steal focus from the window it moved', moved.active === true, `active=${moved.active}`);
		await session.shot('desktop-moved');
	});

	// ── A4: resize ────────────────────────────────────────────────────────

	await runFlow('window-resize', 'A4 — a real corner-handle drag changes both dimensions', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await openWindow(session, 'filesystems');
		let state = await snapshot(session);
		let window = windowById(state, windowId);
		if (window?.state === 'maximized') {
			await click(session, q(`${S.actionRestore}`), 'the restore action');
			await waitFor(session, `document.querySelector('[data-window-id]').getAttribute('data-window-state') === 'open'`, {
				timeoutMs: 3000
			}).catch(() => {});
			state = await snapshot(session);
			window = windowById(state, windowId);
		}
		flow.check(
			'the window publishes at least one resize handle',
			(window?.resizeHandles.length ?? 0) > 0,
			`missing contract: [data-window-resize] (${window?.resizeHandles.length ?? 0} handles)`
		);
		const handle = await resizeHandlePoint(session, windowId, 'se');
		if (!handle) {
			flow.check('a resize handle is reachable by pointer', false, 'no [data-window-resize] point found');
			return;
		}
		const workspace = workspaceOf(state);
		const roomRight = workspace ? workspace.x + workspace.w - (window.rect.x + window.rect.w) : 0;
		const roomBottom = workspace ? workspace.y + workspace.h - (window.rect.y + window.rect.h) : 0;
		const canShrinkW = window.rect.w - 320;
		const canShrinkH = window.rect.h - 200;
		const dx = roomRight >= 120 ? 120 : canShrinkW >= 120 ? -120 : roomRight >= 60 ? 60 : 0;
		const dy = roomBottom >= 80 ? 80 : canShrinkH >= 80 ? -80 : roomBottom >= 40 ? 40 : 0;
		flow.check(
			'the workspace leaves room to resize on both axes',
			dx !== 0 && dy !== 0,
			`room right ${roomRight}, room bottom ${roomBottom}, window ${JSON.stringify(window.rect)}`
		);
		if (!dx || !dy) return;

		await mouseDrag(
			session,
			{ x: handle.x, y: handle.y },
			{ x: handle.x + dx, y: handle.y + dy },
			{ steps: 12, stepDelayMs: 16, settleMs: 250 }
		);
		const after = await snapshot(session);
		const resized = windowById(after, windowId);
		flow.check(
			'both dimensions changed by the handle delta (within a few px)',
			Math.abs(resized.rect.w - (window.rect.w + dx)) <= 4 && Math.abs(resized.rect.h - (window.rect.h + dy)) <= 4,
			`was ${window.rect.w}x${window.rect.h}, wanted ${window.rect.w + dx}x${window.rect.h + dy}, got ${resized.rect.w}x${resized.rect.h}`
		);
		flow.check(
			'the opposite corner stayed put (a south-east resize)',
			Math.abs(resized.rect.x - window.rect.x) <= 1 && Math.abs(resized.rect.y - window.rect.y) <= 1,
			`x ${resized.rect.x} vs ${window.rect.x}, y ${resized.rect.y} vs ${window.rect.y}`
		);
		flow.check(
			'the window stayed inside the workspace after the resize',
			!workspace ||
				(resized.rect.x >= workspace.x - 1 &&
					resized.rect.y >= workspace.y - 1 &&
					resized.rect.x + resized.rect.w <= workspace.x + workspace.w + 1),
			`rect ${JSON.stringify(resized.rect)} workspace ${JSON.stringify(workspace)}`
		);
		await session.shot('desktop-resized');
	});

	// ── A5: maximize / restore ────────────────────────────────────────────

	await runFlow('window-maximize', 'A5 — double-click maximizes to the workspace; double-click restores', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await openWindow(session, 'filesystems');
		const state = await snapshot(session);
		const window = windowById(state, windowId);
		const workspace = workspaceOf(state);
		flow.check('the window opened in the open state', window?.state === 'open', window?.state);
		if (!window || window.state !== 'open' || !workspace) return;
		const original = { ...window.rect };

		const point = await ownedTitlebarPoint(session, windowId);
		flow.check('the title bar has a reachable point for the double click', !!point, JSON.stringify(point));
		if (!point) return;

		await mouseDoubleClick(session, point.x, point.y);
		await waitFor(
			session,
			`document.querySelector('[data-window-id="' + ${js(windowId)} + '"]')?.getAttribute('data-window-state') === 'maximized'`,
			{ timeoutMs: 4000, intervalMs: 80 }
		).catch(() => {});
		const maximizedState = await snapshot(session);
		const maximized = windowById(maximizedState, windowId);
		const maximizedOk = flow.check(
			'a double click on the title bar maximizes the window',
			maximized?.state === 'maximized',
			`state=${maximized?.state} (a real dblclick was delivered; missing contract: state=maximized)`
		);
		flow.check(
			'a maximized window fills the workspace exactly',
			maximized?.state === 'maximized' && rectNear(maximized.rect, workspace, 2),
			`window ${JSON.stringify(maximized.rect)} vs workspace ${JSON.stringify(workspace)}`
		);

		// The restore half is only judged once the maximize half actually happened:
		// on a build that cannot maximize, "a second double click restores" would be
		// trivially true and would read as a pass for a feature that does not exist.
		const closeUp = maximizedOk ? await ownedTitlebarPoint(session, windowId) : null;
		if (!maximizedOk) {
			flow.note('the restore half was not judged: the maximize half did not happen, so a restore would be a no-op');
		} else if (!closeUp) {
			flow.check('the maximized title bar has a reachable point for the second double click', false, 'no owned point');
		} else {
			await mouseDoubleClick(session, closeUp.x, closeUp.y);
			await waitFor(
				session,
				`document.querySelector('[data-window-id="' + ${js(windowId)} + '"]')?.getAttribute('data-window-state') === 'open'`,
				{ timeoutMs: 4000, intervalMs: 80 }
			).catch(() => {});
			const restoredState = await snapshot(session);
			const restored = windowById(restoredState, windowId);
			flow.check(
				'a second double click restores the open state',
				restored?.state === 'open',
				`state=${restored?.state}`
			);
			flow.check(
				'the restored rect is exactly the pre-maximize rect',
				JSON.stringify(restored?.rect) === JSON.stringify(original),
				`before ${JSON.stringify(original)} after ${JSON.stringify(restored?.rect)}`
			);
		}
		await session.shot('desktop-maximized');
	});

	// ── A6: minimize / restore ────────────────────────────────────────────

	await runFlow('window-minimize', 'A6 — minimize unmounts, taskbar restores the geometry', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await openWindow(session, 'filesystems');
		const before = await snapshot(session);
		const window = windowById(before, windowId);
		flow.check('the window is open with a measured rect before the minimize', !!window && window.rect.w > 0);
		if (!window) return;

		await click(session, q(`[data-window-id="${windowId}"] ${S.actionMinimize}`), 'the minimize action');
		const suspended = await waitFor(
			session,
			`!document.querySelector('[data-window-id="${windowId}"]') &&
			 document.querySelector('[data-taskbar-window="${windowId}"]')?.getAttribute('data-window-state') === 'minimized'`,
			{ timeoutMs: 6000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		const minimized = await snapshot(session);
		flow.check(
			'the minimized window is gone from the DOM (a real suspend, not a CSS hide)',
			!ids(minimized.windows).includes(windowId),
			ids(minimized.windows).join(', ')
		);
		flow.check(
			'the taskbar shows the window as minimized',
			minimized.taskbar.some((entry) => entry.id === windowId && entry.state === 'minimized'),
			minimized.taskbar.map((entry) => `${entry.id}:${entry.state}`).join(', ')
		);
		flow.check(
			'the taskbar still lists exactly the same entries (only the state changed)',
			minimized.taskbar.length === before.taskbar.length && minimized.taskbar.every((entry) => entry.id === windowId),
			`before ${before.taskbar.map((entry) => entry.id).join(',')} after ${minimized.taskbar.map((entry) => entry.id).join(',')}`
		);

		await clickTaskbar(session, windowId);
		const restoredOk = await waitFor(
			session,
			`document.querySelector('[data-window-id="${windowId}"]')?.getAttribute('data-window-state') === 'open'`,
			{ timeoutMs: 6000, intervalMs: 80 }
		)
			.then(() => true)
			.catch(() => false);
		const after = await snapshot(session);
		const restored = windowById(after, windowId);
		flow.check('a taskbar click restores the window', restoredOk && !!restored, `state=${restored?.state}`);
		flow.check(
			'the restored window has exactly its previous geometry',
			JSON.stringify(restored?.rect) === JSON.stringify(window.rect),
			`before ${JSON.stringify(window.rect)} after ${JSON.stringify(restored?.rect)}`
		);
		flow.check(
			'the restored window is the focused one',
			restored?.active === true && after.taskbar.find((entry) => entry.id === windowId)?.pressed === true,
			`active=${restored?.active}`
		);
		await session.shot('desktop-minimized');
	});

	// ── no-poll-multiplication: minimize is a suspend, not a CSS hide ─────

	await runFlow('no-poll-multiplication', 'minimize suspends the hosted page (a real unmount)', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const background = await openWindow(session, 'dashboard');
		const top = await openWindow(session, 'filesystems');
		const open = await snapshot(session);
		flow.check('two windows are open before the minimize', open.windows.length === 2, `${open.windows.length}`);
		flow.check(
			'the taskbar shows both as open',
			open.taskbar.length === 2 && open.taskbar.every((entry) => entry.state === 'open'),
			open.taskbar.map((entry) => `${entry.id}:${entry.state}`).join(', ')
		);
		flow.check(
			'the window to be minimized is the top one',
			topWindow(open)?.id === top,
			open.windows.map((window) => window.id).join(' -> ')
		);

		await click(session, q(`[data-window-id="${top}"] ${S.actionMinimize}`), 'the minimize control of the top window');
		const suspended = await waitFor(
			session,
			`!document.querySelector('[data-window-id="${top}"]') &&
			 document.querySelector('[data-taskbar-window="${top}"]')?.getAttribute('data-window-state') === 'minimized'`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('minimizing unmounts the hosted page (a real suspend, not a CSS hide)', suspended === true);
		const afterMinimize = await snapshot(session);
		flow.check(
			'the minimized window is gone from the DOM but stays in the taskbar',
			!ids(afterMinimize.windows).includes(top) &&
				afterMinimize.taskbar.some((entry) => entry.id === top && entry.state === 'minimized'),
			afterMinimize.taskbar.map((entry) => `${entry.id}:${entry.state}`).join(', ')
		);
		flow.check(
			'the other window is still mounted and active',
			afterMinimize.windows.length === 1 &&
				afterMinimize.windows[0].id === background &&
				afterMinimize.windows[0].active === true,
			afterMinimize.windows.map((window) => `${window.id}:${window.active}`).join(', ')
		);
		flow.check(
			'the taskbar does not mark the suspended window as focused',
			afterMinimize.taskbar.find((entry) => entry.id === top)?.pressed === false,
			JSON.stringify(afterMinimize.taskbar.find((entry) => entry.id === top))
		);

		await clickTaskbar(session, top);
		const restored = await waitFor(
			session,
			`document.querySelector('[data-window-id="${top}"]')?.getAttribute('data-window-active') === 'true'`,
			{ timeoutMs: 6000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('the taskbar restores the suspended window (fresh mount, active)', restored === true);
		// The R1 flow's second half is now a real assertion rather than a SKIP: the
		// polling behaviour of a minimized and of an unfocused window is measured on
		// the network in A15 (`minimized-polling`) and A16 (`background-polling`).
		flow.note(
			'the minimize-suspends-polling and background-polling halves are asserted with network frame ' +
				'counts by A15 (minimized-polling) and A16 (background-polling)'
		);
		await session.shot('desktop-suspended');
	});

	// ── A7: two files windows, different directories ─────────────────────

	await runFlow('files-two-dirs', 'A7 — two files windows with DIFFERENT directories, each listing its own path', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		if (!ctx.filesDir) {
			flow.check('a filesystem is available for the files flows', false, 'the /fs root listed no directory');
			return;
		}
		const firstWindow = await tryOpenWindow(session, 'files');
		if (!firstWindow) {
			flow.check(
				'a files window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build'
			);
			return;
		}
		// Window 1: into the first filesystem.
		await waitForRow(session, firstWindow, ctx.filesDir);
		await enterDirectory(session, firstWindow, ctx.filesDir);
		await waitFor(session, `document.querySelector('[data-window-id="${firstWindow}"] [data-file-index]')`, { timeoutMs: 15000 })
			.catch(() => {});
		const dirAListing = await apiListing(session, ctx.filesDir);
		const dirA = dirAListing.entries.find((entry) => entry.is_dir)?.name ?? null;
		const firstState = await snapshot(session);
		const firstRows = windowById(firstState, firstWindow)?.fileRows ?? [];
		flow.check(
			`the first files window lists the entries of "${ctx.filesDir}"`,
			dirAListing.names.length > 0 && dirAListing.names.every((name) => firstRows.includes(name)),
			`rendered ${JSON.stringify(firstRows)} vs API ${JSON.stringify(dirAListing.names)}`
		);
		flow.check(
			'the first files window found a subdirectory to open next',
			!!dirA,
			`no subdirectory under ${ctx.filesDir}`
		);
		if (!dirA) return;

		// Window 2: a NEW instance (files is multi-instance, C2), navigated elsewhere.
		const secondWindow = await openWindow(session, 'files', { fresh: true });
		flow.check('the files app opens a second, independent window', secondWindow !== firstWindow, `${firstWindow} vs ${secondWindow}`);
		await waitForRow(session, secondWindow, ctx.filesDir);
		await enterDirectory(session, secondWindow, ctx.filesDir);
		await waitForRow(session, secondWindow, dirA);
		await enterDirectory(session, secondWindow, dirA);
		const dirBListing = await apiListing(session, `${ctx.filesDir}/${dirA}`);
		// Wait for the second window to render the directory it navigated into
		// ("the listing of dirB") instead of assuming 600 ms is enough.
		await waitFor(
			session,
			`(() => {
				const body = document.querySelector('[data-window-id="' + ${js(secondWindow)} + '"] ${S.windowBody}');
				if (!body) return false;
				const rows = [...body.querySelectorAll('[data-file-index]')].map((row) => {
					const button = row.querySelector('td button');
					return ((button ? button.textContent : row.innerText) || '').trim().replace(/\\s+/g, ' ');
				});
				return ${js(dirBListing.names)}.every((name) => rows.includes(name)) || ${dirBListing.names.length === 0};
			})()`,
			{ timeoutMs: 15000, intervalMs: 150 }
		).catch(() => {});
		const bothState = await snapshot(session);
		const secondRows = windowById(bothState, secondWindow)?.fileRows ?? [];
		const firstRowsAgain = windowById(bothState, firstWindow)?.fileRows ?? [];

		flow.check(
			'two files windows are open at once',
			windowsFor(bothState, 'files').length === 2,
			windowsFor(bothState, 'files').map((window) => window.id).join(', ')
		);
		flow.check(
			`the second files window lists its own path "${ctx.filesDir}/${dirA}"`,
			dirBListing.names.every((name) => secondRows.includes(name)) || (dirBListing.names.length === 0 && secondRows.length === 0),
			`rendered ${JSON.stringify(secondRows)} vs API ${JSON.stringify(dirBListing.names)}`
		);
		flow.check(
			'the two windows render DIFFERENT directories',
			JSON.stringify(secondRows) !== JSON.stringify(firstRowsAgain),
			`first ${JSON.stringify(firstRowsAgain)} vs second ${JSON.stringify(secondRows)}`
		);
		flow.check(
			'navigating the second window did not change the first one',
			JSON.stringify(firstRowsAgain) === JSON.stringify(firstRows),
			`was ${JSON.stringify(firstRows)} now ${JSON.stringify(firstRowsAgain)}`
		);
		flow.check(
			'the first window still shows its own directory (not the second one)',
			!dirBListing.names.every((name) => firstRowsAgain.includes(name)) || dirBListing.names.length === 0,
			`first ${JSON.stringify(firstRowsAgain)}`
		);
		await session.shot('desktop-two-files-windows');
	});

	// ── A8: files Modal (New Folder) ─────────────────────────────────────

	await runFlow('files-modal', 'A8 — New Folder is a modal: type a name, confirm, the listing gains it', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		if (!ctx.filesDir) {
			flow.check('a filesystem is available for the files flows', false, 'the /fs root listed no directory');
			return;
		}
		const windowId = await tryOpenWindow(session, 'files');
		if (!windowId) {
			flow.check(
				'a files window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build'
			);
			return;
		}
		await waitForRow(session, windowId, ctx.filesDir);
		await enterDirectory(session, windowId, ctx.filesDir);
		await waitFor(session, `document.querySelector('[data-window-id="${windowId}"] [data-file-index]')`, { timeoutMs: 15000 })
			.catch(() => {});

		const control = await newFolderControl(session, windowId);
		flow.check(
			'the files toolbar offers a New Folder control',
			!!control,
			'missing contract: a "New Folder" button (or [data-files-new-folder]) in the files window'
		);
		if (!control) return;
		if (control.via !== '[data-files-new-folder]') {
			flow.note('the New Folder control was found by its visible label, not by [data-files-new-folder]');
		}
		await click(session, control.expression, 'the New Folder control');
		// Wait for the modal surface A8 asserts instead of a fixed 400 ms.
		await waitFor(session, `!!document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`, {
			timeoutMs: 8000,
			intervalMs: 100
		}).catch(() => {});
		const withSurface = await snapshot(session);
		const modal = firstModal(withSurface);
		flow.check(
			'New Folder opens a MODAL surface (role=dialog / [data-slot="dialog-content"])',
			!!modal && (modal.modal === 'true' || modal.role === 'dialog' || modal.slot === 'dialog-content'),
			modal
				? `surface slot=${modal.slot} role=${modal.role} aria-modal=${modal.modal}`
				: 'missing contract: New Folder is not a modal dialog (the inline field is the implementation\'s equivalent, ' +
					'but A8 asks for a dialog) — [data-slot="dialog-content"] / [role="dialog"][aria-modal="true"]'
		);
		const inputExpr = modal
			? `document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})?.querySelector('input[type="text"], input:not([type])')`
			: `document.querySelector(${js(S.newFolderInput)})`;
		const hasInput = await session.evalJs(`!!(${inputExpr})`);
		flow.check('the New Folder surface has a name field', hasInput === true, inputExpr);
		if (!hasInput) return;

		// Real typing: click the field (a pointer press focuses it) then insert text.
		await click(session, inputExpr, 'the new folder name field');
		await typeText(session, probeFolder);
		const typed = await session.evalJs(`(${inputExpr})?.value ?? ''`);
		flow.check('the typed name reached the field', typed === probeFolder, `field value ${JSON.stringify(typed)}`);

		// Confirm with the dialog's own button when there is one (a real click);
		// Enter inside the field is the field's documented confirm path otherwise.
		const confirmExpr = modal
			? buttonByText(
					`document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`,
					'^(Create|创建|Confirm|确认|Save|保存|OK|确定)$'
				)
			: `(() => {
					const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
					if (!win) return null;
					return ${buttonByText('win', '^(Create|创建)$')};
				})()`;
		const hasConfirm = await session.evalJs(`!!(${confirmExpr})`);
		if (hasConfirm) {
			await click(session, confirmExpr, 'the confirm button');
		} else {
			await pressKey(session, 'Enter');
		}
		// Register the inverse unconditionally: if the confirm half-created the
		// directory before failing, cleanup must still remove it. `purgePath` is
		// tolerant of "it was never created".
		onCleanup('delete the probe directory (A8)', async () => {
			const present = await listingHas(session, ctx.filesDir, probeFolder);
			if (!present) return { ok: true, detail: 'never created' };
			const outcome = await purgePath(session, ctx.filesDir, probeFolder);
			const stillThere = await listingHas(session, ctx.filesDir, probeFolder);
			return outcome.ok && !stillThere
				? { ok: true, detail: outcome.detail }
				: { ok: false, detail: `${outcome.detail ?? ''}${stillThere ? ' (still listed)' : ''}` };
		});
		const listedViaApi = await waitFor(
			session,
			`fetch('/api/files/browse?path=' + encodeURIComponent(${js(ctx.filesDir)}), { credentials: 'same-origin' })
				.then((r) => r.json())
				.then((j) => JSON.stringify((j.entries || []).map((e) => e.name)))
				.then((names) => names.includes(${js(probeFolder)}))`,
			{ timeoutMs: 15000, intervalMs: 400 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(
			'the engine created the directory the dialog submitted',
			listedViaApi === true,
			`${ctx.filesDir}/${probeFolder} is not in the API listing`
		);
		const gained = await waitForRow(session, windowId, probeFolder, 15000);
		flow.check('the window listing gained the new folder', gained === true, `no row "${probeFolder}" in the listing`);
		const closed = await waitFor(
			session,
			`!document.querySelector(${js(S.dialog)}) && !document.querySelector(${js(S.newFolderInput)})`,
			{ timeoutMs: 5000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(
			'the dialog closed after the confirm',
			closed === true,
			closed === true ? undefined : JSON.stringify(await renderState(session))
		);
		await session.shot('desktop-files-modal');
	});

	// ── A9: files Drawer (properties) ────────────────────────────────────

	await runFlow('files-drawer', 'A9 — file properties open a DRAWER panel naming the entry', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		if (!ctx.filesDir) {
			flow.check('a filesystem is available for the files flows', false, 'the /fs root listed no directory');
			return;
		}
		const windowId = await tryOpenWindow(session, 'files');
		if (!windowId) {
			flow.check(
				'a files window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view on this build'
			);
			return;
		}
		await waitForRow(session, windowId, ctx.filesDir);
		await enterDirectory(session, windowId, ctx.filesDir);
		const listing = await apiListing(session, ctx.filesDir);
		const entry = listing.entries.find((row) => row.is_dir)?.name ?? listing.names[0] ?? null;
		flow.check('the directory has an entry to inspect', !!entry, JSON.stringify(listing.names));
		if (!entry) return;

		// Right-click the row: the properties entry lives in the row's context menu
		// (that is how the files view exposes per-entry actions today).
		const rowPoint = await session.evalJs(`(() => {
			const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
			const body = win?.querySelector(${js(S.windowBody)});
			if (!body) return 'null';
			for (const row of body.querySelectorAll('[data-file-index]')) {
				const button = row.querySelector('td button');
				if (!button || button.textContent.trim() !== ${js(entry)}) continue;
				const r = button.getBoundingClientRect();
				return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
			}
			return 'null';
		})()`);
		const point = rowPoint && rowPoint !== 'null' ? JSON.parse(rowPoint) : null;
		flow.check('the entry row is reachable for a right click', !!point, JSON.stringify(point));
		if (!point) return;
		await mouseClick(session, point.x, point.y, { button: 'right' });
		const menuItem = await waitFor(
			session,
			`(() => {
				const items = [...document.querySelectorAll('[role="menuitem"], [data-slot="context-menu-item"]')];
				const wanted = items.find((item) =>
					/^(Properties|属性|Details|详情|Info|信息|Permissions|权限)$/i.test((item.textContent || '').trim()));
				return wanted ? 'found' : '';
			})()`,
			{ timeoutMs: 4000, intervalMs: 100 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(
			'the row context menu offers a properties/details entry',
			menuItem === true,
			'missing contract: a Properties/Details item in the files row context menu'
		);
		if (!menuItem) return;
		const itemExpr = `[...document.querySelectorAll('[role="menuitem"], [data-slot="context-menu-item"]')]
			.find((item) => /^(Properties|属性|Details|详情|Info|信息|Permissions|权限)$/i.test((item.textContent || '').trim()))`;
		await click(session, itemExpr, 'the properties menu item');
		// The panel is the surface A9 asserts; wait for it to mount.
		await waitFor(session, `!!document.querySelector(${js(OVERLAY_SURFACES)})`, {
			timeoutMs: 8000,
			intervalMs: 100
		}).catch(() => {});

		const state = await snapshot(session);
		const drawer = drawerOf(state);
		const panel = drawer?.surface ?? firstModal(state);
		flow.check(
			'a properties panel opened',
			!!panel,
			'missing contract: a properties surface (drawer or dialog) after the menu item'
		);
		if (!panel) return;
		flow.check(
			'the panel names the entry it describes',
			(panel.text ?? '').includes(entry) || (panel.title ?? '').includes(entry),
			`panel title "${panel.title}" text "${(panel.text ?? '').slice(0, 120)}" (entry "${entry}")`
		);
		flow.check(
			'the properties panel is a DRAWER (edge-anchored), not a centred dialog',
			!!drawer,
			drawer
				? `drawer via ${drawer.kind}`
				: `missing contract: the files properties surface is a centred modal (${JSON.stringify(panel.rect)}); ` +
					'A9 wants a drawer ([data-slot="drawer-content"]/[data-drawer-side] or an edge-anchored panel)'
		);
		await session.shot('desktop-files-drawer');
		await pressKey(session, 'Escape');
		const closed = await waitFor(
			session,
			`!document.querySelector(${js(S.dialog)}) && !document.querySelector(${js(S.drawer)})`,
			{ timeoutMs: 5000 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check('Escape closes the properties panel', closed === true);
	});

	// ── A10: apps template wizard ────────────────────────────────────────

	await runFlow('apps-wizard', 'A10 — template create dialog: one step, review shows ports + data location', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await tryOpenWindow(session, 'apps');
		if (!windowId) {
			flow.check(
				'an apps window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the app centre is not windowable on this build'
			);
			return;
		}
		const candidate = ctx.templates.find((template) => template.valid);
		flow.check(
			'the app catalogue has a valid template with ports AND volumes',
			!!candidate,
			`${ctx.templates.length} candidates, ${ctx.templates.filter((t) => t.valid).length} valid`
		);
		if (!candidate) return;
		flow.note(`driving template "${candidate.id}" (${candidate.name}), ports=${candidate.ports.length}, volumes=${candidate.volumes.length}`);

		// Filter the gallery by typing the template's own name into its search box.
		const searchExpr = `document.querySelector('[data-window-id="' + ${js(windowId)} + '"] input[type="search"], [data-window-id="' + ${js(windowId)} + '"] [role="search"] input')`;
		const hasSearch = await session.evalJs(`!!(${searchExpr})`);
		flow.check('the apps window exposes the template search', hasSearch === true, searchExpr);
		if (!hasSearch) return;
		await click(session, searchExpr, 'the template search field');
		await typeText(session, candidate.name);

		const createExpr = `(() => {
			const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
			if (!win) return null;
			const buttons = [...win.querySelectorAll('button')];
			const named = ${reg(escapeRe(candidate.name), 'i')};
			const wanted = ${reg('^(Create|创建)$')};
			for (const button of buttons) {
				if (!wanted.test((button.textContent || '').trim())) continue;
				let node = button;
				for (let depth = 0; depth < 8 && node; depth++, node = node.parentElement) {
					if (named.test((node.textContent || ''))) return button;
				}
			}
			return buttons.find((button) => wanted.test((button.textContent || '').trim())) ?? null;
		})()`;
		// Wait for the FILTERED gallery ("a Create button for the template after
		// the filter") rather than assuming 600 ms is enough: the search is
		// debounced and the gallery re-renders, so the button this assertion talks
		// about may not exist yet when a fixed sleep expires.
		const hasCreate = await waitFor(session, `!!(${createExpr})`, { timeoutMs: 10000, intervalMs: 100 })
			.then(() => true)
			.catch(() => false);
		flow.check(
			`the gallery offers Create for "${candidate.name}" after the filter`,
			hasCreate === true,
			'missing contract: a per-template Create button in the apps window'
		);
		if (!hasCreate) return;
		await click(session, createExpr, 'the template Create button');
		// The click handler opens the dialog asynchronously (and the gallery may
		// still be filtering): wait for the surface, don't sleep 700 ms and hope.
		await waitFor(session, `!!document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`, {
			timeoutMs: 10000,
			intervalMs: 100
		}).catch(() => {});

		const opened = await snapshot(session);
		const modal = firstModal(opened);
		flow.check(
			'the Create button opens the template dialog',
			!!modal,
			'missing contract: [data-slot="dialog-content"] after Create'
		);
		if (!modal) return;

		// Walk the wizard to its REVIEW step — not just one step. The dialog is a
		// multi-step wizard (source -> configure -> review -> install), and the
		// review is where the ports/data rows live. The old single "Next" reading
		// depended on which step the dialog happened to open at, which is why this
		// flow passed alone and failed in the suite.
		//
		// Only Next/Continue/Review are ever clicked: Install is never pressed, so
		// the flow cannot create anything on the appliance.
		const REVIEW_PORTS = /→\s*\d+\s*\/\s*[A-Za-z]+/;
		const REVIEW_VOLUMES = /→\s*\/[^\s]/;
		let walked = 0;
		for (let hop = 0; hop < 5; hop += 1) {
			const state = await snapshot(session);
			const surface = firstModal(state);
			if (!surface) break;
			const text = surface.text ?? '';
			if (REVIEW_PORTS.test(text) && REVIEW_VOLUMES.test(text)) break;
			const advanceExpr = buttonByText(
				`document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`,
				'^(Next|下一步|Continue|继续|Review|预览)$'
			);
			if (!(await session.evalJs(`!!(${advanceExpr})`))) break;
			await click(session, advanceExpr, 'the wizard advance button');
			walked += 1;
			// Wait for the step to settle: either the review rows appear, or the
			// dialog's text changes (the next step rendered).
			await waitFor(
				session,
				`(() => {
					const surface = document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)});
					if (!surface) return false;
					const text = surface.innerText || '';
					return /→\\s*\\d+\\s*\\/\\s*[A-Za-z]+/.test(text) || text !== ${js(text)};
				})()`,
				{ timeoutMs: 8000, intervalMs: 100 }
			).catch(() => {});
		}
		if (walked === 0) {
			flow.note('the dialog has no step control: the gallery -> dialog transition is the one step A10 walks');
		} else {
			flow.note(`walked ${walked} wizard step(s) to the review step`);
		}

		const review = await snapshot(session);
		const step = firstModal(review);
		flow.check('the review step is still a dialog', !!step, 'the dialog disappeared after the step');
		if (!step) return;
		// Ports: the summary renders `host — container/protocol` rows.
		const hasPortRow = /→\s*\d+\s*\/\s*[A-Za-z]+/.test(step.text ?? '');
		const portValues = candidate.ports
			// `apps.template.list` publishes the container side as `container` (e.g.
			// {"container":53,"protocol":"tcp","param":"dns_port","label":{…}}); older dumps
			// used `container_port`. Read both, because reading only the old name made this
			// assertion unsatisfiable for EVERY implementation - a defect in this gate, not
			// in the product.
			.map((port) => String(port.container ?? port.container_port ?? ''))
			.filter((value) => value.length > 1);
		const portNamed = portValues.some((value) => (step.text ?? '').includes(value));
		flow.check(
			'the review summary shows the ports that will be exposed',
			hasPortRow && portNamed,
			`port row match ${hasPortRow}, template ports ${portValues.join(',')}, dialog text "${(step.text ?? '').slice(0, 200)}"`
		);
		// Data location: the volumes summary renders `host path — container path`.
		const hasVolumeRow = /→\s*\/[^\s]/.test(step.text ?? '') || /\/appdata|\/mnt|\/fs\//.test(step.text ?? '');
		const volumePaths = candidate.volumes
			.map((volume) => String(volume.container ?? volume.mount_path ?? ''))
			.filter(Boolean);
		const volumeNamed = volumePaths.some((value) => (step.text ?? '').includes(value.split('/').pop() ?? ''));
		flow.check(
			'the review summary shows where the data will live',
			hasVolumeRow && volumeNamed,
			`volume row match ${hasVolumeRow}, template volumes ${volumePaths.join(',')}, dialog text "${(step.text ?? '').slice(0, 200)}"`
		);

		// Leave without installing: the gate must not mutate the appliance.
		const cancelExpr = buttonByText(
			`document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`,
			'^(Cancel|取消|Close|关闭)$'
		);
		if (await session.evalJs(`!!(${cancelExpr})`)) await click(session, cancelExpr, 'the dialog cancel button');
		else await pressKey(session, 'Escape');
		let closed = await waitFor(session, `!document.querySelector(${js(S.dialog)})`, {
			timeoutMs: 8000,
			intervalMs: 100
		})
			.then(() => true)
			.catch(() => false);
		if (!closed) {
			// A dialog that consumed the Cancel click but is still open gets one
			// real Escape, then the flow judges the observable result.
			await pressKey(session, 'Escape');
			closed = await waitFor(session, `!document.querySelector(${js(S.dialog)})`, {
				timeoutMs: 8000,
				intervalMs: 100
			})
				.then(() => true)
				.catch(() => false);
		}
		flow.check(
			'the dialog can be dismissed without creating an app',
			closed === true,
			closed === true ? undefined : JSON.stringify(await renderState(session))
		);
		await session.shot('desktop-apps-wizard');
	});

	// ── A11: apps detail drawer ──────────────────────────────────────────

	await runFlow('apps-drawer', 'A11 — an app detail DRAWER opens and names the app', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const installed = await rpcTry(session, 'apps.list');
		const appName = (installed.ok ? installed.value : [])?.find((app) => app?.name)?.name ?? null;
		flow.check(
			'an installed app exists to open a detail drawer for',
			!!appName,
			'apps.list is empty; A11 cannot be exercised on this appliance'
		);
		if (!appName) return;
		const windowId = await tryOpenWindow(session, 'apps');
		if (!windowId) {
			flow.check(
				'an apps window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the app centre is not windowable on this build'
			);
			return;
		}
		const listed = await waitFor(
			session,
			`(document.querySelector('[data-window-id="' + ${js(windowId)} + '"]')?.innerText ?? '').includes(${js(appName)})`,
			{ timeoutMs: 15000, intervalMs: 200 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(`the apps window lists the installed app "${appName}"`, listed === true);
		if (!listed) return;

		const rowExpr = `(() => {
			const win = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
			if (!win) return null;
			const rows = [...win.querySelectorAll('tr, [data-app-row], li, article')];
			return rows.find((row) => (row.textContent || '').includes(${js(appName)})) ?? null;
		})()`;
		const rowPoint = await session.evalJs(`(() => {
			const row = ${rowExpr};
			if (!row) return 'null';
			const r = row.getBoundingClientRect();
			return JSON.stringify({ x: Math.round(r.x + Math.min(60, r.width / 2)), y: Math.round(r.y + r.height / 2) });
		})()`);
		const point = rowPoint && rowPoint !== 'null' ? JSON.parse(rowPoint) : null;
		flow.check(`the row for "${appName}" is reachable`, !!point, JSON.stringify(point));
		if (!point) return;
		await mouseClick(session, point.x, point.y);
		// Wait for the panel this flow exists to assert (drawer primitive or the
		// edge-anchored modal it composes) instead of sleeping 700 ms.
		await waitFor(session, `!!document.querySelector(${js(OVERLAY_SURFACES)})`, {
			timeoutMs: 8000,
			intervalMs: 100
		}).catch(() => {});
		const state = await snapshot(session);
		const drawer = drawerOf(state);
		flow.check(
			`clicking the app row opens a detail DRAWER for "${appName}"`,
			!!drawer,
			drawer
				? `drawer via ${drawer.kind}`
				: 'missing contract: an apps detail drawer ([data-slot="drawer-content"]/[data-drawer-side], ' +
					'or an edge-anchored panel) opened from the app row — AppDetailDrawer.svelte exists but is not wired'
		);
		if (!drawer) return;
		flow.check(
			'the drawer names the app it describes',
			(drawer.surface.text ?? '').includes(appName) || (drawer.surface.title ?? '').includes(appName),
			`title "${drawer.surface.title}" text "${(drawer.surface.text ?? '').slice(0, 120)}"`
		);
		flow.check(
			'the drawer shows the app data location (the R2 drawer contract)',
			/\/appdata|\/fs\/|数据存放|data location/i.test(drawer.surface.text ?? ''),
			`text "${(drawer.surface.text ?? '').slice(0, 160)}"`
		);
		await session.shot('desktop-apps-drawer');
		await pressKey(session, 'Escape');
		const closed = await waitFor(session, `!document.querySelector(${js(S.drawer)})`, { timeoutMs: 5000 })
			.then(() => true)
			.catch(() => false);
		flow.check(
			'Escape closes the app drawer',
			closed === true,
			closed === true ? undefined : JSON.stringify(await renderState(session))
		);
	});

	// ── A31: uninstall asks keep-vs-delete, then asks again before destroying ──

	await runFlow(
		'uninstall-two-answers',
		'A31 — uninstall offers keep-vs-delete, and deleting data needs a second confirmation',
		async (flow) => {
			await ensureRole('admin');
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists', false, ready.reason);
				return;
			}
			const installed = await rpcTry(session, 'apps.list');
			const app = (installed.ok ? installed.value : [])?.find((entry) => entry?.name) ?? null;
			flow.check(
				'an installed app exists to exercise the uninstall dialog (it is never confirmed)',
				!!app,
				'apps.list is empty; A31 cannot be exercised on this appliance'
			);
			if (!app) return;
			const windowId = await tryOpenWindow(session, 'apps');
			if (!windowId) {
				flow.check('an apps window can be opened', false, 'missing contract: a dock item for apps');
				return;
			}
			const win = `document.querySelector('[data-window-id="' + ${js(windowId)} + '"]')`;
			const listed = await waitFor(
				session,
				`(${win}?.innerText ?? '').includes(${js(app.name)})`,
				{ timeoutMs: 15000, intervalMs: 200 }
			)
				.then(() => true)
				.catch(() => false);
			flow.check(`the apps window lists "${app.name}"`, listed === true);
			if (!listed) return;

			const rowExpr = `(() => {
				const w = ${win};
				if (!w) return null;
				const rows = [...w.querySelectorAll('tr, [data-app-row], li, article')];
				return rows.find((row) => (row.textContent || '').includes(${js(app.name)})) ?? null;
			})()`;
			await click(session, rowExpr, `the row for "${app.name}"`);
			await waitFor(session, `!!document.querySelector(${js(OVERLAY_SURFACES)})`, {
				timeoutMs: 8000,
				intervalMs: 100
			}).catch(() => {});
			const drawer = drawerOf(await snapshot(session));
			flow.check('the app detail drawer is open', !!drawer, 'no drawer appeared after clicking the row');
			if (!drawer) return;

			const removeButton = `(() => {
				const surface = document.querySelector(${js(S.drawer)}) ?? document.querySelector(${js(OVERLAY_SURFACES)});
				if (!surface) return null;
				const wanted = ${reg('^(Remove|移除|卸载)$')};
				return [...surface.querySelectorAll('button')].find((button) => wanted.test((button.textContent || '').trim())) ?? null;
			})()`;
			const hasRemove = await session.evalJs(`!!(${removeButton})`);
			flow.check('the drawer offers Remove', hasRemove === true, 'missing a Remove button in the drawer');
			if (!hasRemove) return;
			// The drawer scrolls; a button below the fold is 'present' but not
			// reachable by a real pointer, and this gate refuses to call
			// element.click(). Centre it, then click it for real.
			await session.evalJs(`(${removeButton})?.scrollIntoView({ block: 'center' })`);
			await sleep(300);
			await click(session, removeButton, 'the drawer Remove button');

			// The confirm dialog is tagged by the component itself: the drawer is also a
			// dialog-content surface, so "any dialog" would keep matching after the
			// confirmation closes and the Escape assertion below could never pass.
			const dialogExpr = `document.querySelector('[data-confirm-dialog]')`;
			const firstOpen = await waitFor(session, `!!(${dialogExpr})`, { timeoutMs: 8000, intervalMs: 100 })
				.then(() => true)
				.catch(() => false);
			flow.check('Remove opens a confirmation dialog instead of deleting at once', firstOpen === true);
			if (!firstOpen) return;

			const firstText = String((await session.evalJs(`(${dialogExpr})?.innerText ?? ''`)) ?? '');
			flow.check(
				'the recommended answer is KEEP the data, and it is labelled as such',
				new RegExp('保留数据|keep[^\\n]*data', 'i').test(firstText),
				JSON.stringify(firstText.slice(0, 200))
			);
			flow.check(
				'the destructive answer is offered in the same dialog',
				new RegExp('删除数据|delete[^\\n]*data', 'i').test(firstText),
				JSON.stringify(firstText.slice(0, 200))
			);

			const deleteButton = `(() => {
				const dialog = ${dialogExpr};
				if (!dialog) return null;
				const wanted = ${reg('删除数据|delete data', 'i')};
				return [...dialog.querySelectorAll('button')].find((button) => wanted.test((button.textContent || '').trim())) ?? null;
			})()`;
			const hasDelete = await session.evalJs(`!!(${deleteButton})`);
			flow.check('the destructive answer is a real button, not a sentence', hasDelete === true);
			if (!hasDelete) return;
			await click(session, deleteButton, 'the delete-data answer');

			// The second confirmation reuses the same dialog element with new copy,
			// so the assertion is on its text, not on a second surface appearing.
			const secondExpr =
				reg('永久|permanent|cannot be recovered|不可恢复', 'i').toString() +
				'.test((' +
				dialogExpr +
				')?.innerText ?? "")';
			const secondOpen = await waitFor(session, secondExpr, { timeoutMs: 8000, intervalMs: 100 })
				.then(() => true)
				.catch(() => false);
			flow.check(
				'the destructive answer opens a SECOND, explicitly irreversible confirmation',
				secondOpen === true,
				JSON.stringify(String((await session.evalJs(`(${dialogExpr})?.innerText ?? ''`)) ?? '').slice(0, 200))
			);

			// Cancel everything. Nothing was ever confirmed, so the app must still exist:
			// this is the assertion that the two-step dialog cannot delete by accident.
			await pressKey(session, 'Escape');
			const closed = await waitFor(session, `!(${dialogExpr})`, { timeoutMs: 5000 })
				.then(() => true)
				.catch(() => false);
			flow.check('Escape closes the confirmation', closed === true);
			const stillThere = await rpcTry(session, 'apps.list');
			flow.check(
				`"${app.name}" was not removed by cancelling the dialog`,
				stillThere.ok && (stillThere.value ?? []).some((entry) => entry?.name === app.name),
				stillThere.ok ? 'app missing from apps.list' : stillThere.error
			);
			await session.shot('desktop-apps-uninstall-two-answers');
		}
	);
	// ── A12: Escape priority ─────────────────────────────────────────────

	await runFlow('escape-ladder', 'A12 — one Escape closes only the modal; the window survives', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}

		// The R1-proven half: the palette above a window is on the R0 dismiss stack.
		const windowId = await openWindow(session, 'filesystems');
		const paletteAttempts = await openPalette(session);
		flow.check('Ctrl+K opens the palette above the window', paletteAttempts > 0);
		const withPalette = await snapshot(session);
		flow.check('the window is still open under the palette', withPalette.windows.length === 1, `${withPalette.windows.length}`);
		await pressKey(session, 'Escape');
		const paletteClosed = await waitFor(session, `!${PALETTE_DIALOG}`, { timeoutMs: 4000 })
			.then(() => true)
			.catch(() => false);
		const afterPalette = await snapshot(session);
		flow.check('one Escape closes the palette', paletteClosed === true);
		flow.check(
			'the same Escape did not close the window behind the palette',
			afterPalette.windows.length === 1 && afterPalette.windows[0].id === windowId,
			afterPalette.windows.map((window) => window.id).join(', ')
		);

		// The R2 half: a window-owned modal must be the surface Escape closes.
		const filesWindow = await tryOpenWindow(session, 'files');
		if (!filesWindow) {
			flow.check(
				'a window-owned modal can be opened (A12 needs one)',
				false,
				'missing contract: [data-desktop-app="files"] — no windowed view to open a modal from'
			);
		} else {
			await waitForRow(session, filesWindow, ctx.filesDir ?? '');
			if (ctx.filesDir) {
				await enterDirectory(session, filesWindow, ctx.filesDir);
			}
			const control = await newFolderControl(session, filesWindow);
			flow.check(
				'the files window has a modal-opening control',
				!!control,
				'missing contract: a New Folder control in the files window'
			);
			if (control) {
				await click(session, control.expression, 'the New Folder control');
				// Wait for the modal surface, then for its focus scope (the dialog
				// focuses itself on open): Escape only means "close the modal" once
				// the layer is live, and a fixed 400 ms raced that mount.
				await waitFor(session, `!!document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`, {
					timeoutMs: 10000,
					intervalMs: 100
				}).catch(() => {});
				await waitFor(
					session,
					`!!(document.activeElement && document.activeElement.closest(
						'[data-slot="dialog-content"], [role="dialog"], [data-slot="drawer-content"]'))`,
					{ timeoutMs: 4000, intervalMs: 50 }
				).catch(() => {});
				const opened = await snapshot(session);
				flow.check('the modal is open above the window', !!firstModal(opened), 'no modal surface appeared');
				await pressKey(session, 'Escape');
				const escaped = await waitFor(
					session,
					`!document.querySelector(${js(S.dialog)}) && !document.querySelector(${js(S.dialogFallback)})`,
					{ timeoutMs: 5000, intervalMs: 100 }
				)
					.then(() => true)
					.catch(() => false);
				const afterEscape = await snapshot(session);
				flow.check(
					'one Escape closes the modal',
					escaped === true && !firstModal(afterEscape),
					JSON.stringify({ modals: afterEscape.modals.map((m) => m.role), state: await renderState(session) })
				);
				flow.check(
					'the Escape did not close the window that owns the modal',
					afterEscape.windows.some((window) => window.id === filesWindow),
					afterEscape.windows.map((window) => window.id).join(', ')
				);
				await pressKey(session, 'Escape');
				// The stable state a second Escape must leave behind: no surface, both
				// windows. Wait for the surface to STAY closed instead of sleeping 400 ms.
				await waitFor(
					session,
					`!document.querySelector(${js(S.dialog)}) && !document.querySelector(${js(S.dialogFallback)})`,
					{ timeoutMs: 3000, intervalMs: 100 }
				).catch(() => {});
				const afterSecond = await snapshot(session);
				flow.check(
					'a second Escape does not close the window either (C7: Escape never closes a window)',
					afterSecond.windows.some((window) => window.id === filesWindow),
					afterSecond.windows.map((window) => window.id).join(', ')
				);
				// This flow deliberately opened TWO windows (a filesystems window for the
				// palette half, then a files window for the modal half), so the earlier
				// "exactly one" assertion contradicted the flow's own setup. What the ladder
				// must prove is narrower and true: no Escape closed a WINDOW.
				flow.check(
					'the Escape ladder closed no window at all',
					afterSecond.windows.length === 2 &&
						afterSecond.windows.some((window) => window.id === windowId),
					`${afterSecond.windows.length} windows: ${afterSecond.windows
						.map((window) => window.id)
						.join(', ')}`
				);
			}
		}
		await session.shot('desktop-escape-ladder');
	});

	// ── A13: focus restore ───────────────────────────────────────────────

	await runFlow('focus-restore', 'A13 — closing the modal returns focus to the control that opened it', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await tryOpenWindow(session, 'files');
		if (!windowId) {
			flow.check(
				'a files window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed view to open a modal from'
			);
			return;
		}
		if (ctx.filesDir) {
			await waitForRow(session, windowId, ctx.filesDir);
			await enterDirectory(session, windowId, ctx.filesDir);
		}
		const control = await newFolderControl(session, windowId);
		flow.check('the files window has a modal-opening control', !!control, 'missing contract: a New Folder control');
		if (!control) return;

		// Remember the opener by REFERENCE: focus restore means the same element
		// has focus again, not merely "an element that looks like it".
		await session.evalJs(`(() => {
			window.__gateOpener = (${control.expression});
			return !!window.__gateOpener;
		})()`);
		await click(session, control.expression, 'the New Folder control');
		// Wait for the surface ("the modal opened from the control") and then for
		// its focus scope ("focus moved into it"). The second wait is bounded and
		// tolerant: if the build never focuses the dialog, the assertion below still
		// fails - it just no longer fails because 400 ms elapsed before the effect ran.
		await waitFor(session, `!!document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`, {
			timeoutMs: 10000,
			intervalMs: 100
		}).catch(() => {});
		const opened = await snapshot(session);
		flow.check('the modal opened from the control', !!firstModal(opened), 'no modal surface appeared');
		if (!firstModal(opened)) return;
		const focusMoved = await waitFor(
			session,
			`!!(document.activeElement && document.activeElement.closest(
				'[data-slot="dialog-content"], [role="dialog"], [data-slot="drawer-content"]'))`,
			{ timeoutMs: 4000, intervalMs: 50 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(
			'opening the modal moved focus into it',
			focusMoved === true,
			focusMoved === true
				? undefined
				: `activeElement=${await session.evalJs('document.activeElement?.tagName')} ${JSON.stringify(await renderState(session))}`
		);

		await pressKey(session, 'Escape');
		// Wait for focus to return to the opener (the fact A13 asserts), then read
		// it back for the assertion and its detail.
		await waitFor(session, `!!window.__gateOpener && document.activeElement === window.__gateOpener`, {
			timeoutMs: 4000,
			intervalMs: 50
		}).catch(() => {});
		const restored = await session.evalJs(
			`(() => {
				const active = document.activeElement;
				return JSON.stringify({
					sameElement: !!window.__gateOpener && active === window.__gateOpener,
					tag: active?.tagName ?? null,
					label: (active?.getAttribute?.('aria-label') || active?.textContent || '').trim().slice(0, 60)
				});
			})()`
		).then((raw) => JSON.parse(raw));
		flow.check(
			'after the modal closes, document.activeElement is the control that opened it',
			restored.sameElement === true,
			`focused ${restored.tag} "${restored.label}" (expected the New Folder control)`
		);
		await session.evalJs(`(() => { delete window.__gateOpener; return true; })()`);
	});

	// ── A14: unsaved-changes confirm ─────────────────────────────────────

	await runFlow('unsaved-confirm', 'A14 — Escape over an edited dialog asks before discarding', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const windowId = await tryOpenWindow(session, 'files');
		if (!windowId) {
			flow.check(
				'a files window can be opened',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="files"] — no windowed files view'
			);
			return;
		}
		if (ctx.filesDir) {
			await waitForRow(session, windowId, ctx.filesDir);
			await enterDirectory(session, windowId, ctx.filesDir);
		}
		const control = await newFolderControl(session, windowId);
		flow.check('the files window has a New Folder control', !!control, 'missing contract: a New Folder control');
		if (!control) return;
		await click(session, control.expression, 'the New Folder control');
		// Wait for the dialog this flow asserts instead of a fixed 400 ms.
		await waitFor(session, `!!document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`, {
			timeoutMs: 10000,
			intervalMs: 100
		}).catch(() => {});
		const opened = await snapshot(session);
		const modal = firstModal(opened);
		flow.check('the New Folder dialog is open', !!modal, 'no modal surface appeared');
		if (!modal) return;

		const inputExpr = `document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})?.querySelector('input[type="text"], input:not([type])')
			?? document.querySelector(${js(S.newFolderInput)})`;
		if (!(await session.evalJs(`!!(${inputExpr})`))) {
			flow.check('the dialog has a field to edit', false, inputExpr);
			return;
		}
		await click(session, inputExpr, 'the new folder name field');
		await typeText(session, probeNames.unsaved);
		const typed = await session.evalJs(`(${inputExpr})?.value ?? ''`);
		flow.check('the dialog has unsaved edits', typed === probeNames.unsaved, `field value ${JSON.stringify(typed)}`);

		const confirmSurfaceExpr = `(() => {
			const surfaces = [...document.querySelectorAll(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})];
			return surfaces.find((el) =>
				${reg('alertdialog', 'i')}.test(el.getAttribute('role') || '') ||
				${reg('discard|abandon|放弃|丢弃|未保存', 'i')}.test(el.innerText || '')) ?? null;
		})()`;
		await pressKey(session, 'Escape');
		// Wait for the confirmation this flow asserts (role=alertdialog / discard
		// copy) instead of assuming 600 ms is long enough for it to render.
		await waitFor(session, `!!(${confirmSurfaceExpr})`, { timeoutMs: 8000, intervalMs: 100 }).catch(() => {});
		const afterEscape = await snapshot(session);
		const stillOpen = !!firstModal(afterEscape);
		const confirmSurface = afterEscape.modals.find((surface) =>
			/alertdialog/i.test(surface.role ?? '') ||
			/discard|abandon|放弃|丢弃|未保存/i.test(surface.text ?? '')
		);
		const stillHasEdits = await session.evalJs(`(${inputExpr})?.value ?? ''`).catch(() => '');
		flow.check(
			'Escape over an edited dialog does not silently discard it',
			stillOpen || !!confirmSurface,
			`modal open=${stillOpen}, text still ${JSON.stringify(stillHasEdits)} (a silent close loses the edit)`
		);
		flow.check(
			'a discard confirmation appears instead (role=alertdialog / a confirm surface)',
			!!confirmSurface,
			confirmSurface
				? `confirm surface role=${confirmSurface.role}`
				: 'missing contract: an unsaved-changes confirmation ([role="alertdialog"] or [data-confirm-dialog]) ' +
					'before the dialog discards its edits'
		);

		// Finish cleanly: discard through the confirm when there is one, then make
		// sure nothing was created.
		if (confirmSurface) {
			const discardExpr = buttonByText(
				`document.querySelector(${js(S.dialog)} + ', ' + ${js(S.dialogFallback)})`,
				'^(Discard|放弃|Delete|删除|Confirm|确认|Close|关闭)$'
			);
			if (await session.evalJs(`!!(${discardExpr})`)) {
				await click(session, discardExpr, 'the discard button');
				// Let the confirmation leave the dismiss stack BEFORE the next Escape:
				// an Escape delivered while it is still registered is consumed by it,
				// and the dialog underneath never sees the key (the observed failure).
				await waitFor(session, `!(${confirmSurfaceExpr})`, { timeoutMs: 5000, intervalMs: 100 }).catch(() => {});
			}
		}
		// Dismiss the remaining dialog with a real Escape when it is still there. The
		// assertion is "can still be dismissed after the confirmation", not "one key
		// press closes it", so a build that needs the second Escape after its own
		// confirmation is judged on the observable result.
		const stillOpenNow = await session.evalJs(
			`!!document.querySelector(${js(S.dialog)}) || !!document.querySelector(${js(S.newFolderInput)})`
		);
		if (stillOpenNow) await pressKey(session, 'Escape');
		const closed = await waitFor(
			session,
			`!document.querySelector(${js(S.dialog)}) && !document.querySelector(${js(S.newFolderInput)})`,
			{ timeoutMs: 8000, intervalMs: 100 }
		)
			.then(() => true)
			.catch(() => false);
		flow.check(
			'the dialog can still be dismissed after the confirmation',
			closed === true,
			closed === true ? undefined : JSON.stringify(await renderState(session))
		);
		flow.check(
			'the discarded edit created no directory',
			ctx.filesDir ? !(await listingHas(session, ctx.filesDir, probeNames.unsaved)) : true,
			`${probeNames.unsaved} exists in ${ctx.filesDir}`
		);
		await session.shot('desktop-unsaved-confirm');
	});

	// ── A15: a minimized window stops polling ───────────────────────────

	/**
	 * Wait until the tab has sent at least one RPC frame, and report the methods.
	 *
	 * A15/A16 measure a RATE, so the measurement window must start after the hosted
	 * page has mounted its poller. Starting it at a fixed 1200 ms after opening the
	 * window meant a slow mount produced an empty sample and the flow called the
	 * product silent (A16's observed `{}`). This wait names the condition it waits
	 * for — the first polling frame — and is bounded; on timeout the caller's
	 * assertion still fails, now saying how long the gate waited for one.
	 */
	async function waitForFirstPoll(recorder, { timeoutMs = 30000, intervalMs = 200 } = {}) {
		const started = Date.now();
		for (;;) {
			const counts = recorder.rpcMethods();
			if (Object.keys(counts).length > 0 || Date.now() - started > timeoutMs) {
				return { counts, waitedMs: Date.now() - started };
			}
			await sleep(intervalMs);
		}
	}

	await runFlow('minimized-polling', 'A15 — a minimized window stops polling (network-observed)', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const MEASURE_MS = 6000;
		const sum = (counts) => Object.values(counts).reduce((total, value) => total + value, 0);
		const windowId = await tryOpenWindow(session, 'apps');
		if (!windowId) {
			flow.check(
				'a hosted polling page can be windowed',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the R2 polling page (apps stats, 2 s) is not windowable'
			);
			return;
		}
		// Shell baseline: the same window of time with nothing windowed, so the
		// shell's own timers are subtracted rather than mistaken for page polling.
		await closeAllWindows(session);
		// Wait for the empty desk ("no window left to poll") instead of 500 ms.
		await waitFor(session, `document.querySelectorAll(${js(S.window)}).length === 0`, {
			timeoutMs: 5000,
			intervalMs: 100
		}).catch(() => {});
		recorder.reset();
		await sleep(MEASURE_MS);
		const shellCounts = recorder.rpcMethods();

		const reopened = await tryOpenWindow(session, 'apps');
		// Wait for the hosted page's first polling frame before measuring its rate.
		recorder.reset();
		await waitForFirstPoll(recorder);
		recorder.reset();
		await sleep(MEASURE_MS);
		const openCounts = recorder.rpcMethods();
		// Methods the SHELL polls on its own timer, whatever is on the desk: the
		// top-bar task centre aggregates them (operations, backups, downloads,
		// snapshot restores, app deploys) and the lock badge reads
		// fs.locked_dependents. They are excluded from "what the page polls",
		// because the assertion's subject is the minimized window, not the shell —
		// subtracting a single shell baseline window cannot do that reliably when a
		// 20–30 s shell timer happens to land after the minimize (A15 saw one
		// jobs.list and nothing else).
		const SHELL_OWNED = new Set([
			'system.operations.list',
			'backup.jobs.list',
			'backup.profile.list',
			'downloads.list',
			'snapshot_files.restore.status',
			'jobs.list',
			'fs.locked_dependents'
		]);
		const pageMethods = Object.keys(openCounts).filter(
			(method) => !SHELL_OWNED.has(method) && (openCounts[method] ?? 0) > (shellCounts[method] ?? 0)
		);
		flow.check(
			'the hosted page polls while it is open (something to stop)',
			pageMethods.length > 0,
			`methods seen open: ${JSON.stringify(openCounts)}; shell-only: ${JSON.stringify(shellCounts)}`
		);
		if (pageMethods.length === 0) return;
		flow.note(`polling methods attributable to the hosted page: ${pageMethods.join(', ')}`);

		// Minimize the very window that polls, through its own control.
		await click(session, q(`[data-window-id="${reopened}"] ${S.actionMinimize}`), 'the minimize action');
		const gone = await waitFor(session, `!document.querySelector('[data-window-id="${reopened}"]')`, {
			timeoutMs: 6000,
			intervalMs: 80
		})
			.then(() => true)
			.catch(() => false);
		flow.check('the polling window is unmounted by the minimize', gone === true);
		recorder.reset();
		await sleep(MEASURE_MS);
		const minimizedCounts = recorder.rpcMethods();
		const leftover = pageMethods
			.map((method) => ({ method, count: Math.max(0, (minimizedCounts[method] ?? 0) - (shellCounts[method] ?? 0)) }))
			.filter((row) => row.count > 0);
		flow.check(
			'the page polling stops once the window is minimized (count stops growing)',
			leftover.length === 0,
			leftover.length === 0
				? ''
				: `still polling while minimized: ${leftover.map((row) => `${row.method}×${row.count}`).join(', ')} ` +
					`(before ${JSON.stringify(pageMethods.map((m) => [m, openCounts[m]]))})`
		);
		flow.note(
			`network evidence: before ${sum(openCounts)} RPC frame(s), minimized ${sum(minimizedCounts)} RPC frame(s), shell-only ${sum(shellCounts)}`
		);
		await session.shot('desktop-minimized-polling');
	});

	// ── A16: background window polling ──────────────────────────────────

	await runFlow('background-polling', 'A16 — an unfocused visible window polls less or not at all', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const MEASURE_MS = 6000;
		const windowId = await tryOpenWindow(session, 'apps');
		if (!windowId) {
			flow.check(
				'a hosted polling page can be windowed',
				false,
				'missing contract: [data-desktop-dock] [data-desktop-app="apps"] — the R2 polling page is not windowable'
			);
			return;
		}
		// Focused reference: the polling window alone, focused, measured. The sample
		// starts after the page's FIRST polling frame ("the hosted page's poller to
		// start"), never at a fixed 1200 ms that can precede the mount.
		recorder.reset();
		const firstPoll = await waitForFirstPoll(recorder);
		flow.note(`first polling frame after ${firstPoll.waitedMs} ms (focused window)`);
		recorder.reset();
		await sleep(MEASURE_MS);
		const focusedCounts = recorder.rpcMethods();
		const pageMethods = Object.keys(focusedCounts).filter((method) => (focusedCounts[method] ?? 0) > 0);
		flow.check(
			'the hosted page polls while it is focused (the reference rate)',
			pageMethods.length > 0,
			`${JSON.stringify(focusedCounts)} (waited ${firstPoll.waitedMs} ms for a first polling frame)`
		);
		if (pageMethods.length === 0) return;

		// Open a second window on top: the polling window is now visible but NOT
		// focused — the state C8 says must not run high-frequency polling.
		const cover = await tryOpenWindow(session, 'dashboard');
		flow.check('a second window can be opened on top', !!cover, 'missing contract: a second windowable app');
		if (!cover) return;
		// Wait for the apps window to actually lose the active flag ("the polling
		// window is no longer the focused one") instead of a fixed 1200 ms.
		await waitFor(
			session,
			`(() => {
				const el = document.querySelector('[data-window-id="' + ${js(windowId)} + '"]');
				return !!el && el.getAttribute('data-window-active') === 'false';
			})()`,
			{ timeoutMs: 8000, intervalMs: 100 }
		).catch(() => {});
		const state = await snapshot(session);
		flow.check(
			'the polling window is visible but no longer active',
			windowById(state, windowId)?.active === false && !!windowById(state, windowId),
			`apps active=${windowById(state, windowId)?.active}, top=${topWindow(state)?.page}`
		);
		recorder.reset();
		await sleep(MEASURE_MS);
		const backgroundCounts = recorder.rpcMethods();
		const backgroundTotal = pageMethods.reduce((total, method) => total + (backgroundCounts[method] ?? 0), 0);
		const focusedTotal = pageMethods.reduce((total, method) => total + (focusedCounts[method] ?? 0), 0);
		const outcome =
			backgroundTotal === 0 ? 'STOPPED' : backgroundTotal < focusedTotal ? 'REDUCED' : 'UNCHANGED';
		flow.check(
			`the unfocused visible window's polling is reduced or stopped (observed: ${outcome})`,
			outcome !== 'UNCHANGED',
			`focused ${focusedTotal} frame(s) in ${MEASURE_MS}ms, background ${backgroundTotal} ` +
				`(${JSON.stringify(pageMethods.map((method) => [method, focusedCounts[method], backgroundCounts[method] ?? 0]))})`
		);
		flow.note(`A16 outcome named by the implementation: ${outcome} — C8 allows "active && !document.hidden" only`);
		await session.shot('desktop-background-polling');
	});

	// ── A17: logout clears windows ──────────────────────────────────────

	await runFlow('logout-clears', 'A17 — sign out leaves no window and no persisted key', async (flow) => {
		await ensureRole('admin');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		await openWindow(session, 'filesystems');
		await openWindow(session, 'alerts');
		await tryOpenWindow(session, 'files');
		const open = await snapshot(session);
		flow.check('at least two windows are open before the sign out', open.windows.length >= 2, `${open.windows.length}`);
		const persistedKeys = Object.keys(open.storage);
		flow.check(
			'the window set is persisted while signed in (C6)',
			persistedKeys.length > 0 && persistedKeys.some((key) => (open.storage[key] ?? '').length > 2),
			`keys ${JSON.stringify(persistedKeys)} (missing contract: nasty:desktop_windows:v2[:<owner>])`
		);

		// Real sign-out: open the account menu, click its Sign Out entry.
		const trigger = await session.evalJs(`!!document.querySelector('#topbar-profile-trigger')`);
		flow.check('the account menu trigger exists in the shell', trigger === true, '#topbar-profile-trigger');
		if (!trigger) return;
		await click(session, q('#topbar-profile-trigger'), 'the account menu trigger');
		const signOutExpr = buttonByText(
			`document.querySelector('#topbar-profile-menu') ?? document`,
			'^(Sign Out|Sign out|退出登录|登出)$'
		);
		// Wait for the menu's Sign Out entry ("the account menu opened") rather than
		// 300 ms.
		await waitFor(session, `!!(${signOutExpr})`, { timeoutMs: 5000, intervalMs: 100 }).catch(() => {});
		const hasSignOut = await session.evalJs(`!!(${signOutExpr})`);
		flow.check('the account menu offers Sign Out', hasSignOut === true, 'missing entry in #topbar-profile-menu');
		if (!hasSignOut) {
			// The task book allows revoking the session instead; do it and say so.
			const sessions = await rpcTry(session, 'system.sessions.list');
			const current = (sessions.ok ? sessions.value : []).find((row) => row.current)?.id;
			flow.note('the UI sign-out entry was not found; revoking the session instead (allowed by the task book)');
			if (current) await rpcTry(session, 'system.sessions.revoke', { id: current });
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('input[type="password"]')`, { timeoutMs: 15000 }).catch(
				() => {}
			);
		} else {
			await click(session, signOutExpr, 'the Sign Out menu item');
			await waitFor(session, `!!document.querySelector('input[type="password"]')`, { timeoutMs: 15000 })
				.catch(() => {});
		}
		const after = await safeSnapshot(session);
		flow.check(
			'the sign out reached the login screen',
			after.loginVisible === true || after.path === '/login',
			`path ${after.path}, login form ${after.loginVisible}`
		);
		flow.check(
			'no desktop window survives the sign out',
			!after.hasDock && after.windows.length === 0,
			`dock ${after.hasDock}, windows ${after.windows.length}`
		);
		const leftoverKeys = Object.entries(after.storage ?? {}).filter(([, value]) => (value ?? '').length > 2);
		flow.check(
			'the persisted window key is gone after the sign out',
			leftoverKeys.length === 0,
			leftoverKeys.map(([key, value]) => `${key}=${String(value).slice(0, 40)}`).join(', ') ||
				'no persisted window key remains'
		);
		await session.shot('desktop-logged-out');
		// Back to an admin session for the remaining flows. The bookkeeping must be
		// invalidated first, or ensureRole would trust a cookie this flow just
		// destroyed (and every later flow would start signed out).
		ctx.currentRole = null;
		await ensureRole('admin');
	});

	// ── A18: readonly cannot open an admin page ─────────────────────────

	await runFlow('readonly-denial', 'A18 — readonly cannot open an admin page through any entry point', async (flow) => {
		if (!ctx.readonlyCreated && !args['readonly-user']) {
			flow.check(
				'a readonly account is available for the denial checks',
				false,
				'auth.create_user failed for the readonly probe (see setup output)'
			);
			return;
		}
		await ensureRole('readonly');
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.check('the /desktop route exists', false, ready.reason);
			return;
		}
		const logsMarker = ctx.markers.logs;
		const logsContent = logsMarker?.options?.[0] ?? logsMarker?.pres?.[0] ?? null;
		const adminOnly = ADMIN_ONLY_PAGES;

		// 1) Dock + icon grid: the admin-only page must not exist anywhere.
		const items = await session.evalJs(`(() => {
			const adminOnly = ${js(adminOnly)};
			const all = [...document.querySelectorAll('[data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app'));
			return JSON.stringify({
				all,
				dock: [...document.querySelectorAll(${js(S.dock)} + ' [data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app')),
				grid: [...document.querySelectorAll('[data-desktop-app]')]
					.filter((el) => !el.closest(${js(S.dock)}) && !el.closest(${js(S.launcher)}))
					.map((el) => el.getAttribute('data-desktop-app')),
				adminOnly: all.filter((pageId) => adminOnly.includes(pageId))
			});
		})()`).then((raw) => JSON.parse(raw));
		flow.check(
			'the readonly dock exposes no admin-only page',
			items.dock.every((pageId) => !adminOnly.includes(pageId)),
			items.dock.join(', ')
		);
		flow.check(
			'the readonly icon grid exposes no admin-only page',
			items.grid.every((pageId) => !adminOnly.includes(pageId)),
			items.grid.join(', ')
		);
		flow.check(
			'no admin-only page exists on any desktop surface',
			items.adminOnly.length === 0,
			items.adminOnly.join(', ')
		);
		// Every dock item is really clicked: each may open the page it names, and
		// none of them may be an admin-only page. A click that landed on the wrong
		// item would still be judged by what actually mounted.
		const readonlyDock = (await snapshot(session)).dockItems;
		flow.check('the readonly dock has items to click', readonlyDock.length > 0, `${readonlyDock.length} items`);
		for (const item of readonlyDock) {
			const x = item.rect.x + item.rect.w / 2;
			const y = item.rect.y + item.rect.h / 2;
			await mouseMove(session, x, y);
			await mouseClick(session, x, y);
			// Wait for THIS dock item to own a window ("the click was handled")
			// instead of sleeping 250 ms per item.
			await waitFor(
				session,
				`!!document.querySelector('[data-window-page="' + ${js(item.id)} + '"], [data-window-app="' + ${js(item.id)} + '"]')`,
				{ timeoutMs: 4000, intervalMs: 100 }
			).catch(() => {});
		}
		const afterClicks = await snapshot(session);
		flow.check(
			'no real dock click opened an admin-only page',
			afterClicks.windows.every((window) => !adminOnly.includes(window.page ?? '')),
			afterClicks.windows.map((window) => window.page).join(', ')
		);
		flow.check(
			'the readonly clicks opened the pages they name (the dock is live)',
			afterClicks.windows.length > 0,
			`${afterClicks.windows.length} windows`
		);
		// Start the remaining entry-point checks from an empty desk.
		await closeAllWindows(session);

		// 2) Launcher.
		const launcherOpened = await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger');
		const launcherVisible = launcherOpened
			? await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 4000 })
					.then(() => true)
					.catch(() => false)
			: false;
		flow.check('the launcher opens for the readonly login', launcherVisible === true);
		if (launcherVisible) {
			const launcherIds = await session.evalJs(
				`JSON.stringify([...document.querySelectorAll(${js(S.launcher)} + ' [data-desktop-app]')].map((el) => el.getAttribute('data-desktop-app')))`
			).then((raw) => JSON.parse(raw));
			flow.check(
				'the launcher exposes no admin-only page',
				launcherIds.every((pageId) => !adminOnly.includes(pageId)),
				launcherIds.join(', ')
			);
			flow.check('the launcher lists the readonly apps it may open', launcherIds.length > 0, `${launcherIds.length} items`);
			await clickMaybe(
				session,
				buttonByText(`document.querySelector(${js(S.launcher)})`, '^(Close|关闭)$'),
				'the launcher close button'
			);
			await waitFor(session, `!document.querySelector(${js(S.launcher)})`, { timeoutMs: 4000 }).catch(() => {});
		}

		// 3) Command palette.
		const paletteOpened = await openPalette(session);
		flow.check('the palette opens for the readonly login', paletteOpened > 0);
		if (paletteOpened) {
			const palette = await paletteIds(session);
			flow.check(
				'the palette does not offer the admin-only page',
				palette.options.every((option) => !adminOnly.includes(option.id)),
				palette.options.map((option) => option.id).filter((id) => adminOnly.includes(id)).join(', ')
			);
			await closePalette(session);
		}

		// 4) Deep link `/desktop?app=logs` must open nothing at all.
		await navigate(session, `/desktop?app=${adminOnly[0]}`);
		await waitFor(session, `!!document.querySelector(${js(S.dock)})`, { timeoutMs: 20000 }).catch(() => {});
		const deepLink = await snapshot(session);
		flow.check(
			`the deep link /desktop?app=${adminOnly[0]} opens no window`,
			deepLink.windows.length === 0,
			deepLink.windows.map((window) => window.page).join(', ')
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
		flow.check(
			'no admin page content rendered while the deep link was refused',
			logsContent ? (await session.evalJs(`!document.body.innerText.includes(${js(logsContent)})`)) === true : true,
			logsContent ? `found "${logsContent}"` : 'no marker to search for'
		);

		// 5) Direct route.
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
		flow.check('the direct route /logs renders the access-denied page', denied === true);
		flow.check(
			'the direct route did not render the admin page content',
			logsContent ? (await session.evalJs(`!document.body.innerText.includes(${js(logsContent)})`)) === true : true,
			logsContent ?? 'no marker to search for'
		);
		flow.check(
			'no window was mounted for the denied route',
			(await session.evalJs(`document.querySelectorAll('[data-window-id]').length`)) === 0
		);
		await ensureRole('admin');
		await session.shot('desktop-readonly-denied');
	}, { role: 'readonly' });

	// ── A19: 375px phone viewport (out-of-scope when unimplemented) ──────

	await runFlow('viewport-phone', 'A19 — 375px: usable desktop, no horizontal overflow, dock reachable [out of scope]', async (flow) => {
		await ensureRole('admin');
		await setViewport(session, { width: 375, height: 812, mobile: true });
		// Wait for the metrics override to reach the page ("the 375px viewport").
		await waitFor(session, `innerWidth === 375`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
		const ready = await resetDesktop(session);
		if (!ready.ok) {
			flow.checkOut('the /desktop route exists at 375px', false, ready.reason);
			await clearViewport(session);
			return;
		}
		const state = await snapshot(session);
		flow.checkOut('the viewport is exactly 375 CSS pixels', state.innerW === 375, `innerWidth ${state.innerW}`);
		flow.checkOut(
			'the desktop renders at 375px (not a replaced/empty shell)',
			!!state.rootRect && state.rootRect.w > 0 && state.dockItems.length > 0,
			`root ${JSON.stringify(state.rootRect)}, ${state.dockItems.length} dock items`
		);
		flow.checkOut(
			'no horizontal page overflow at 375px',
			state.docScrollW <= state.innerW && state.docScrollLeft === 0,
			`scrollWidth ${state.docScrollW} > innerWidth ${state.innerW}`
		);
		flow.checkOut(
			'the dock is reachable at 375px (inside the viewport)',
			!!state.dockRect && state.dockRect.w > 0 && state.dockRect.x >= 0 && state.dockRect.x + state.dockRect.w <= state.innerW + 1,
			JSON.stringify(state.dockRect)
		);
		// Usable = a real click still opens a window at this width.
		const opened = await tryOpenWindow(session, 'dashboard');
		flow.checkOut('a dock click still opens a window at 375px', !!opened, 'the dock click opened no window');
		if (opened) {
			const after = await snapshot(session);
			flow.checkOut(
				'the opened window fits the 375px viewport',
				windowById(after, opened)?.rect.w <= 375,
				`window width ${windowById(after, opened)?.rect.w}`
			);
		}
		await session.shot('desktop-375');
		await clearViewport(session);
		// Wait for the browser's own viewport to come back ("the override is gone").
		await waitFor(session, `innerWidth > 375`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
	});

	// ── A20: tablet + PC viewports ───────────────────────────────────────

	await runFlow('viewport-tablet-pc', 'A20 — 820px (out of scope) and 1440px (in scope) layouts', async (flow) => {
		await ensureRole('admin');
		// Tablet: device adaptation, the task book's excluded category.
		await setViewport(session, { width: 820, height: 1180, mobile: false });
		await waitFor(session, `innerWidth === 820`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
		const tabletReady = await resetDesktop(session);
		if (!tabletReady.ok) {
			flow.checkOut('the /desktop route exists at 820px', false, tabletReady.reason);
		} else {
			const tablet = await snapshot(session);
			flow.checkOut('the viewport is exactly 820 CSS pixels', tablet.innerW === 820, `innerWidth ${tablet.innerW}`);
			flow.checkOut(
				'no horizontal page overflow at 820px',
				tablet.docScrollW <= tablet.innerW && tablet.docScrollLeft === 0,
				`scrollWidth ${tablet.docScrollW} > innerWidth ${tablet.innerW}`
			);
			flow.checkOut(
				'the dock and taskbar are reachable at 820px',
				!!tablet.dockRect && !!tablet.taskbarRect && tablet.dockItems.length > 0,
				`dock ${JSON.stringify(tablet.dockRect)} taskbar ${JSON.stringify(tablet.taskbarRect)}`
			);
			await session.shot('desktop-820');
		}

		// PC 1440: IN SCOPE. A20's desktop half is a real assertion.
		await setViewport(session, { width: 1440, height: 900, mobile: false });
		await waitFor(session, `innerWidth === 1440`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
		const pcReady = await resetDesktop(session);
		if (!pcReady.ok) {
			flow.check('the /desktop route exists at 1440px', false, pcReady.reason);
			await clearViewport(session);
			return;
		}
		const pc = await snapshot(session);
		flow.check('the viewport is exactly 1440 CSS pixels', pc.innerW === 1440, `innerWidth ${pc.innerW}`);
		flow.check(
			'the desktop shows its workbench, dock and taskbar at 1440px (no icon grid)',
			pc.gridItems.length === 0 && pc.dockItems.length > 0 && !!pc.taskbarRect,
			`grid ${pc.gridItems.length}, dock ${pc.dockItems.length}, taskbar ${!!pc.taskbarRect}`
		);
		flow.check(
			'no horizontal page overflow at 1440px',
			pc.docScrollW <= pc.innerW && pc.docScrollLeft === 0,
			`scrollWidth ${pc.docScrollW} > innerWidth ${pc.innerW}`
		);
		const windowId = await tryOpenWindow(session, 'filesystems');
		flow.check('a window still opens at 1440px', !!windowId, 'no window opened');
		if (windowId) {
			const after = await snapshot(session);
			const window = windowById(after, windowId);
			flow.check(
				'the window fits inside the workspace at 1440px',
				!!window && !!workspaceOf(after) && window.rect.w <= workspaceOf(after).w && window.rect.h <= workspaceOf(after).h,
				`window ${JSON.stringify(window?.rect)} workspace ${JSON.stringify(workspaceOf(after))}`
			);
		}
		await session.shot('desktop-1440');
		await clearViewport(session);
		await waitFor(session, `innerWidth > 820`, { timeoutMs: 5000, intervalMs: 50 }).catch(() => {});
	});

	// ── A21/A22: the phone and tablet models (R2.1-07) ───────────────────
	//
	// These two flows are ADDED, not a rewrite of A19/A20: those encode the
	// "device adaptation is out of scope" state of the R2 round and stay exactly
	// as they were (with a phone and a tablet implementation they now pass their
	// out-of-scope checks, which is a bonus, not the proof).
	//
	// The proof lives here, and it is driven with `Input.dispatchTouchEvent` — a
	// real finger on a real touch plane. That matters: the phone model's whole
	// claim is "a touch user can navigate, open, switch and dismiss without a
	// mouse", and `element.click()` would pass even if no touch handler existed.
	//
	// Touch helpers live here (the gate's `lib/cdp.mjs` is a shared module this
	// change does not add to). A tap is touchStart → touchEnd at the element's
	// centre; a hold keeps the contact down past the long-press threshold.

	/** Turn the tab into a touch device. Idempotent; safe to call per flow. */
	async function enableTouch(session) {
		await session
			.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
			.catch(() => {});
	}

	/** The centre (or a fraction) of an element, in CSS px, or null. */
	async function pointIn(session, selector, { fx = 0.5, fy = 0.5 } = {}) {
		const raw = await session.evalJs(`(() => {
			const el = document.querySelector(${js(selector)});
			if (!el) return JSON.stringify(null);
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) return JSON.stringify(null);
			return JSON.stringify({
				x: Math.round(r.x + r.width * ${fx}),
				y: Math.round(r.y + r.height * ${fy})
			});
		})()`);
		return JSON.parse(raw);
	}

	/** A real touch tap at a point. */
	async function touchAt(session, point) {
		if (!point) return false;
		await session.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [{ x: point.x, y: point.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]
		});
		await sleep(60);
		await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(240);
		return true;
	}

	/** A real touch tap on the centre of `selector`. */
	async function touchTap(session, selector, fractions) {
		const point = await pointIn(session, selector, fractions);
		return touchAt(session, point);
	}

	/** A real press-and-hold at a point (the touch path to a context menu). */
	async function touchHold(session, point, holdMs = 750) {
		if (!point) return false;
		await session.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [{ x: point.x, y: point.y, id: 1, radiusX: 6, radiusY: 6, force: 1 }]
		});
		await sleep(holdMs);
		await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(260);
		return true;
	}

	/** The app id of the ONE painted frame, or null. */
	const paintedApp = (session) =>
		session.evalJs(`(() => {
			const el = document.querySelector('[data-window-id]');
			return el ? el.getAttribute('data-window-app') : null;
		})()`);

	/** How many instances the STORE keeps, read from its persisted set (C6). */
	const storedInstances = (session) =>
		session.evalJs(`(() => {
			for (const key of Object.keys(localStorage)) {
				if (!/^nasty:desktop_windows/.test(key)) continue;
				try {
					const parsed = JSON.parse(localStorage.getItem(key));
					return Array.isArray(parsed) ? parsed.length : 0;
				} catch {
					return 0;
				}
			}
			return 0;
		})()`);

	const paintedCount = (session) =>
		session.evalJs(`document.querySelectorAll('[data-window-id]').length`);

	const waitForPainted = (session, count) =>
		waitFor(session, `document.querySelectorAll('[data-window-id]').length === ${count}`, {
			timeoutMs: 8000,
			intervalMs: 80
		});

	await runFlow(
		'viewport-phone-model',
		'A21 — phone: one full-screen app, stack + back, bottom nav, switcher, touch menus',
		async (flow) => {
			await ensureRole('admin');
			await enableTouch(session);

			for (const width of [375, 430]) {
				await setViewport(session, { width, height: 812, mobile: true });
				await waitFor(session, `innerWidth === ${width}`, { timeoutMs: 6000, intervalMs: 50 }).catch(
					() => {}
				);
				const ready = await resetDesktop(session);
				if (!ready.ok) {
					flow.check(`the /desktop route exists at ${width}px`, false, ready.reason);
					continue;
				}

				const home = await snapshot(session);
				flow.check(
					`${width}px: the viewport is exactly ${width} CSS pixels`,
					home.innerW === width,
					`innerWidth ${home.innerW}`
				);
				flow.check(
					`${width}px: no horizontal overflow anywhere`,
					home.docScrollW <= home.innerW && home.docScrollLeft === 0,
					`scrollWidth ${home.docScrollW} > innerWidth ${home.innerW}`
				);
				flow.check(
					`${width}px: the primary navigation is a bottom bar, fully reachable`,
					home.hasDock &&
						home.dockItems.length > 0 &&
						!!home.dockRect &&
						home.dockRect.y >= home.innerH / 2 &&
						home.dockRect.x >= 0 &&
						home.dockRect.x + home.dockRect.w <= home.innerW + 1 &&
						home.dockRect.y + home.dockRect.h <= home.innerH + 1,
					`dock ${JSON.stringify(home.dockRect)}, viewport ${home.innerW}x${home.innerH}, ${home.dockItems.length} destinations`
				);
				flow.check(
					`${width}px: the home surface is the icon grid (no floating window, no taskbar)`,
					home.windows.length === 0 && !!home.gridItems.length && !home.hasTaskbar,
					`windows ${home.windows.length}, grid ${home.gridItems.length}, taskbar ${home.hasTaskbar}`
				);

				// Open the first app BY TOUCH: it must fill the work area, not float.
				// `dashboard` and `filesystems` are both primary destinations in the
				// phone bar (the bar shows the first `navLimit` of the role's dock
				// order), so neither tap depends on the launcher.
				const opened = await touchTap(session, `${S.dock} [data-desktop-app="dashboard"]`);
				await waitForPainted(session, 1).catch(() => {});
				const first = await snapshot(session);
				const firstWindow = first.windows[0] ?? null;
				flow.check(
					`${width}px: tapping a bottom-bar destination opens an app full-screen`,
					opened === true &&
						!!firstWindow &&
						firstWindow.app === 'dashboard' &&
						firstWindow.state === 'open',
					`opened ${opened}, window ${firstWindow ? JSON.stringify(firstWindow.rect) : 'none'}`
				);
				flow.check(
					`${width}px: the phone app paints the WHOLE work area (not a floating window)`,
					!!firstWindow &&
						!!first.windowsRect &&
						rectNear(firstWindow.rect, first.windowsRect, 2) &&
						firstWindow.rect.w === first.innerW,
					`window ${JSON.stringify(firstWindow?.rect)} workspace ${JSON.stringify(first.windowsRect)}`
				);
				flow.check(
					`${width}px: the app frame is presented as a phone app, not a desktop window`,
					(await session.evalJs(
						`document.querySelector('[data-window-id]').getAttribute('data-window-presentation')`
					)) === 'app'
				);
				flow.check(
					`${width}px: the phone app has no resize handles and no maximize control`,
					(await session.evalJs(`document.querySelectorAll('[data-window-resize]').length`)) === 0 &&
						(await session.evalJs(
							`document.querySelectorAll('[data-window-action="maximize"]').length`
						)) === 0
				);

				// A second app REPLACES the view; both stay in the store's stack.
				await touchTap(session, `${S.dock} [data-desktop-app="photos"]`);
				await waitForPainted(session, 1).catch(() => {});
				const secondApp = await paintedApp(session);
				const stack = await storedInstances(session);
				flow.check(
					`${width}px: opening a second app shows only that app (one picture, a stack of two)`,
					secondApp === 'photos' && stack === 2,
					`painted ${secondApp}, stack ${stack}`
				);

				// Back: the previous app comes back, then the home surface.
				await touchTap(session, '[data-window-action="back"]');
				await waitForPainted(session, 1).catch(() => {});
				const backApp = await paintedApp(session);
				flow.check(
					`${width}px: the back affordance returns to the previous app`,
					backApp === 'dashboard',
					`painted ${backApp}`
				);
				await touchTap(session, '[data-window-action="back"]');
				await waitForPainted(session, 0).catch(() => {});
				const homeAgain = await snapshot(session);
				flow.check(
					`${width}px: back from the last app returns to the home grid`,
					homeAgain.windows.length === 0 &&
						(await session.evalJs(`!!document.querySelector('[data-phone-home]')`)) === true
				);

				// The app switcher: open, switch by touch, close by touch.
				await touchTap(session, `${S.dock} [data-desktop-app="dashboard"]`);
				await waitForPainted(session, 1).catch(() => {});
				await touchTap(session, '[data-phone-switcher-trigger]');
				const sheetOpen = await waitFor(
					session,
					`!!document.querySelector('[data-slot="drawer-content"][data-drawer-side="bottom"]')`,
					{ timeoutMs: 6000, intervalMs: 80 }
				)
					.then(() => true)
					.catch(() => false);
				const rows = await session.evalJs(
					`document.querySelectorAll('[data-phone-switcher-item]').length`
				);
				flow.check(
					`${width}px: the app switcher opens as a bottom sheet listing the stack`,
					sheetOpen === true && rows === 1,
					`sheet ${sheetOpen}, rows ${rows}`
				);
				await touchTap(session, '[data-slot="drawer-content"] [data-phone-switcher-open]');
				const sheetClosed = await waitFor(
					session,
					`!document.querySelector('[data-slot="drawer-content"]')`,
					{ timeoutMs: 6000, intervalMs: 80 }
				)
					.then(() => true)
					.catch(() => false);
				flow.check(
					`${width}px: picking an app in the switcher closes the sheet and focuses it`,
					sheetClosed === true && (await paintedApp(session)) === 'dashboard'
				);
				await touchTap(session, '[data-phone-switcher-trigger]');
				await waitFor(
					session,
					`!!document.querySelector('[data-slot="drawer-content"] [data-drawer-close]')`,
					{ timeoutMs: 6000, intervalMs: 80 }
				).catch(() => {});
				await touchTap(session, '[data-slot="drawer-content"] [data-drawer-close]');
				flow.check(
					`${width}px: the drawer closes by touch (its own close control)`,
					await waitFor(session, `!document.querySelector('[data-slot="drawer-content"]')`, {
						timeoutMs: 6000,
						intervalMs: 80
					})
						.then(() => true)
						.catch(() => false)
				);

				// Empty the stack, then a LONG PRESS opens the surface menu; one of
				// its entries opens a real modal, which closes by tapping outside.
				await session.evalJs(`(() => {
					const close = document.querySelector('[data-window-action="close"]');
					if (close) close.click();
					return true;
				})()`);
				await waitForPainted(session, 0).catch(() => {});
				const blank = await pointIn(session, '[data-desktop-root]', { fx: 0.5, fy: 0.55 });
				await touchHold(session, blank);
				const menuOpen = await waitFor(
					session,
					`!!document.querySelector('[data-slot="desktop-context-menu"]')`,
					{ timeoutMs: 4000, intervalMs: 80 }
				)
					.then(() => true)
					.catch(() => false);
				flow.check(`${width}px: a long press opens the desktop context menu`, menuOpen === true);
				if (menuOpen) {
					await touchTap(session, '[data-desktop-menu-entry="new-folder"]');
					const modalOpen = await waitFor(
						session,
						`!!document.querySelector('[data-slot="dialog-content"]')`,
						{ timeoutMs: 6000, intervalMs: 80 }
					)
						.then(() => true)
						.catch(() => false);
					flow.check(`${width}px: the menu entry opens a real modal`, modalOpen === true);
					// A tap outside the panel is the modal's own dismiss path.
					await touchAt(session, { x: 4, y: 4 });
					flow.check(
						`${width}px: the modal closes by touch (tap outside)`,
						await waitFor(session, `!document.querySelector('[data-slot="dialog-content"]')`, {
							timeoutMs: 6000,
							intervalMs: 80
						})
							.then(() => true)
							.catch(() => false)
					);
				}

				await session.shot(`phone-${width}`);
			}

			await clearViewport(session);
			await session
				.send('Emulation.setTouchEmulationEnabled', { enabled: false })
				.catch(() => {});
			await waitFor(session, `innerWidth > 430`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
		}
	);

	await runFlow(
		'viewport-tablet-split',
		'A22 — tablet: tiled split view, no free resize, 44px hit targets',
		async (flow) => {
			await ensureRole('admin');
			await enableTouch(session);
			await setViewport(session, { width: 820, height: 1180, mobile: true });
			await waitFor(session, `innerWidth === 820`, { timeoutMs: 6000, intervalMs: 50 }).catch(
				() => {}
			);
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists at 820px', false, ready.reason);
				await clearViewport(session);
				return;
			}
			const state = await snapshot(session);
			flow.check('the 820px viewport is exactly 820 CSS pixels', state.innerW === 820);
			flow.check(
				'820px: no horizontal overflow',
				state.docScrollW <= state.innerW && state.docScrollLeft === 0,
				`scrollWidth ${state.docScrollW}`
			);
			flow.check(
				'820px: the desktop layout is kept (workbench, dock and taskbar reachable; no icon grid)',
				state.gridItems.length === 0 && state.hasDock && state.hasTaskbar,
				`grid ${state.gridItems.length}, dock ${state.hasDock}, taskbar ${state.hasTaskbar}`
			);

			// Two apps, opened BY TOUCH, must tile as a split view.
			await touchTap(session, `${S.dock} [data-desktop-app="filesystems"]`);
			await waitForPainted(session, 1).catch(() => {});
			await touchTap(session, `${S.dock} [data-desktop-app="alerts"]`);
			await waitForPainted(session, 2).catch(() => {});
			const split = await snapshot(session);
			const [left, right] = split.windows;
			const workspace = workspaceOf(split);
			flow.check(
				'820px: two windows are both painted (unlike the phone)',
				!!left && !!right,
				`painted ${split.windows.length}`
			);
			flow.check(
				'820px: each window is presented as a tiled slot, not a floating frame',
				!!left &&
					!!right &&
					(await session.evalJs(
						`[...document.querySelectorAll('[data-window-id]')].every((el) => el.getAttribute('data-window-presentation') === 'tiled')`
					)) === true
			);
			flow.check(
				'820px: the two windows form a SPLIT VIEW (side by side, full height, no overlap)',
				!!left &&
					!!right &&
					!!workspace &&
					Math.abs((left.rect.w + right.rect.w) - workspace.w) <= 2 &&
					Math.abs(left.rect.h - workspace.h) <= 2 &&
					Math.abs(right.rect.h - workspace.h) <= 2 &&
					left.rect.x === workspace.x &&
					Math.abs(right.rect.x - (left.rect.x + left.rect.w)) <= 1,
				`left ${JSON.stringify(left?.rect)} right ${JSON.stringify(right?.rect)} workspace ${JSON.stringify(workspace)}`
			);
			flow.check(
				'820px: neither window can be resized or dragged freely (no resize handles)',
				(await session.evalJs(`document.querySelectorAll('[data-window-resize]').length`)) === 0
			);
			flow.check(
				'820px: the window chrome is finger-sized (close control >= 44px)',
				(await session.evalJs(`(() => {
					const el = document.querySelector('[data-window-action="close"]');
					if (!el) return 0;
					const r = el.getBoundingClientRect();
					return Math.min(r.width, r.height);
				})()`)) >= 44,
				'close control smaller than 44 CSS px'
			);
			flow.check(
				'820px: the bottom navigation is finger-sized too (dock item >= 44px tall)',
				(await session.evalJs(`(() => {
					const el = document.querySelector('[data-desktop-dock] [data-desktop-app]');
					if (!el) return 0;
					return Math.round(el.getBoundingClientRect().height);
				})()`)) >= 44
			);
			await session.shot('tablet-820');
			await clearViewport(session);
			await session
				.send('Emulation.setTouchEmulationEnabled', { enabled: false })
				.catch(() => {});
			await waitFor(session, `innerWidth > 820`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
		}
	);

	// ── A23–A30: the single-desk shell story (R123–R128 rewrite) ─────────
	//
	// The classic console (sidebar + mobile drawer + account-menu desktop ↔
	// classic switch) was removed by the single-desk architecture. These flows
	// keep the ORIGINAL acceptance duties of A23–A28 / A30 — real entry points,
	// a way back to the desk, reload persistence, browser history, deep links,
	// the role matrix and the phone's own chrome — and assert them against the
	// product that exists now: one management shell (`data-shell-mode="desktop"`
	// on every management route), no `a[data-shell-mode]` links, no `#app-sidebar`
	// and no `[aria-controls="app-sidebar"]` trigger. A29 (session-expiry) is
	// unchanged. Every assertion drives real input and reads the DOM afterwards.

	await runFlow(
		'single-desk-shell',
		'A23 — one management shell: the desk is the only chrome; no classic switch, sidebar or drawer trigger survives',
		async (flow) => {
			await ensureRole('admin');
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists', false, ready.reason);
				return;
			}

			const desk = await safeShellChrome(session);
			flow.check(
				'the shell publishes one mode: /desktop is a "desktop" document',
				desk.mode === 'desktop',
				`data-shell-mode ${desk.mode ?? 'MISSING'} (missing contract: div[data-shell-mode])`
			);
			flow.check(
				'the desktop renders no classic sidebar',
				desk.sidebar === null,
				`#app-sidebar ${JSON.stringify(desk.sidebar)}`
			);
			flow.check(
				'the desktop renders no drawer trigger (a control with nothing to open)',
				desk.drawerTriggers === 0,
				`${desk.drawerTriggers} [aria-controls="app-sidebar"] control(s)`
			);
			flow.check(
				'the desktop keeps its dock, taskbar and unified application entry',
				desk.dock === true && desk.taskbar === true && desk.launcherTrigger === true,
				`dock ${desk.dock}, taskbar ${desk.taskbar}, launcher ${desk.launcherTrigger}`
			);
			flow.check(
				'the desktop status bar carries no classic-console entry',
				desk.classicEntry === null,
				JSON.stringify(desk.classicEntry)
			);
			flow.check(
				'no mode-switch link exists anywhere in the shell',
				desk.menuLinks.length === 0,
				JSON.stringify(desk.menuLinks)
			);

			const outOpened = await openAccountMenu(session);
			flow.check('the account menu opens with a real pointer', outOpened === true);
			if (!outOpened) return;
			const outMenu = await safeShellChrome(session);
			flow.check(
				'the account menu offers no desktop/classic switch links',
				outMenu.menuLinks.length === 0,
				JSON.stringify(outMenu.menuLinks)
			);
			const accountActions = Number(
				await session.evalJs(`document.querySelectorAll('#topbar-profile-menu button').length`)
			);
			flow.check(
				'the account menu still carries its real actions (the menu is not empty)',
				accountActions > 0,
				`${accountActions} button(s)`
			);
			await session.evalJs(`document.querySelector('#topbar-profile-trigger')?.click()`);
			await sleep(250);

			// The launcher is the unified application entry point for every role.
			const opened = await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger');
			const launcherOpen = opened
				? await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 })
						.then(() => true)
						.catch(() => false)
				: false;
			flow.check('the unified application entry opens with a real pointer', launcherOpen === true);
			if (launcherOpen) {
				const count = Number(
					await session.evalJs(`document.querySelectorAll(${js(S.launcher)} + ' [data-desktop-app]').length`)
				);
				flow.check('the application list offers entries to open', count > 0, `${count} entr(ies)`);
				await clickMaybe(
					session,
					buttonByText(`document.querySelector(${js(S.launcher)}) ?? document`, '^(Close|关闭|Close the application list)$'),
					'the launcher close button'
				);
				await waitFor(session, `!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(
					() => {}
				);
			}
			await session.shot('desktop-single-shell');
		}
	);

	await runFlow(
		'desk-return',
		'A24 — a management route reached by deep link has exactly one visible way back to the desk (PC and tablet)',
		async (flow) => {
			await ensureRole('admin');
			await navigate(session, '/filesystems');
			const loaded = await waitFor(session, `!!document.querySelector('[data-desktop-home-link]')`, {
				timeoutMs: 20000,
				intervalMs: 100
			})
				.then(() => true)
				.catch(() => false);
			flow.check('a management route renders the home link', loaded === true);
			if (!loaded) return;
			const page = await safeShellChrome(session);
			flow.check(
				'a management route still runs in the one desktop shell (no desktop root, no classic sidebar)',
				page.path === '/filesystems' && page.mode === 'desktop' && page.desktopRoot === false && page.sidebar === null,
				`${page.path}, mode ${page.mode}, desktop ${page.desktopRoot}, sidebar ${JSON.stringify(page.sidebar)}`
			);
			flow.check(
				'that route renders no drawer trigger either',
				page.drawerTriggers === 0,
				`${page.drawerTriggers} trigger(s)`
			);
			const link = await session
				.evalJs(
					`(() => {
						const els = [...document.querySelectorAll('[data-desktop-home-link]')];
						const el = els[0];
						if (!el) return 'null';
						return JSON.stringify({ count: els.length, tag: el.tagName, href: el.getAttribute('href'), inTopbar: !!el.closest('header') });
					})()`
				)
				.then((raw) => (raw === 'null' ? null : JSON.parse(raw)));
			flow.check(
				'exactly one home link exists, as a real top-bar link to /desktop',
				!!link && link.count === 1 && link.href === '/desktop' && link.inTopbar === true,
				JSON.stringify(link)
			);
			if (!link) return;
			await click(session, q('[data-desktop-home-link]'), 'the back-to-desk link');
			const landed = await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, {
				timeoutMs: 15000,
				intervalMs: 80
			})
				.then(() => true)
				.catch(() => false);
			const back = await safeShellChrome(session);
			flow.check(
				'the link really lands on the desk',
				landed === true && back.path === '/desktop' && back.desktopRoot === true && back.mode === 'desktop',
				`landed ${landed}, ${back.path}, desktop ${back.desktopRoot}, mode ${back.mode}`
			);

			// The same single way back exists at tablet width.
			await setViewport(session, { width: 820, height: 1180, mobile: false });
			await waitFor(session, `innerWidth === 820`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
			await navigate(session, '/filesystems');
			await waitFor(session, `!!document.querySelector('[data-desktop-home-link]')`, { timeoutMs: 20000, intervalMs: 100 })
				.catch(() => {});
			const tablet = await session.evalJs(
				`(() => { const els = [...document.querySelectorAll('[data-desktop-home-link]')]; const el = els[0]; return JSON.stringify({ count: els.length, href: el?.getAttribute('href'), w: el ? Math.round(el.getBoundingClientRect().width) : 0 }); })()`
			).then(JSON.parse);
			flow.check(
				'820px: the same single visible way back to the desk exists',
				tablet.count === 1 && tablet.href === '/desktop' && tablet.w > 0,
				JSON.stringify(tablet)
			);
			await session.shot('desktop-desk-return');
			await clearViewport(session);
			await waitFor(session, `innerWidth > 820`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 })
				.catch(() => {});
		}
	);

	await runFlow(
		'desk-reload',
		'A25 — a reload keeps the route, its parameters, the login session and the open workspace',
		async (flow) => {
			await ensureRole('admin');
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists', false, ready.reason);
				return;
			}
			const windowId = await openWindow(session, 'filesystems');
			flow.check('a window is open before the reload', !!windowId, 'the dock click opened no window');

			await reloadDocument(session);
			let after = await waitForMode(session, 'desktop');
			// v3.3 (R157): the mode marker can appear a tick before the desktop root mounts
			// after a reload — wait for the root, then re-read the same chrome snapshot.
			if (after.ok) {
				await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 15000, intervalMs: 100 }).catch(() => {});
				after = { ...after, chrome: await safeShellChrome(session) };
			}
			flow.check(
				'reloading /desktop stays on the desktop, signed in',
				after.ok === true &&
					after.chrome.path === '/desktop' &&
					after.chrome.desktopRoot === true &&
					after.chrome.loginVisible === false,
				after.detail
			);
			flow.check(
				'the reloaded desktop still renders no classic sidebar or trigger',
				after.chrome?.sidebar === null && after.chrome?.drawerTriggers === 0 && after.chrome?.mode === 'desktop',
				`sidebar ${JSON.stringify(after.chrome?.sidebar)}, triggers ${after.chrome?.drawerTriggers}, mode ${after.chrome?.mode}`
			);
			const restored = await waitFor(
				session,
				`[...document.querySelectorAll('[data-window-id]')].some((el) => el.getAttribute('data-window-id') === ${js(windowId ?? '')})`,
				{ timeoutMs: 10000, intervalMs: 120 }
			)
				.then(() => true)
				.catch(() => false);
			flow.check('the workspace survives the reload: the same window is restored', restored === true);

			// A seeded deep link keeps its query verbatim across a reload.
			const dir = ctx.filesDir ? `/fs/${ctx.filesDir}` : '/fs';
			await navigate(session, `/desktop?app=files&path=${encodeURIComponent(dir)}`);
			await waitFor(session, `!!document.querySelector('[data-window-id]')`, { timeoutMs: 20000, intervalMs: 120 }).catch(
				() => {}
			);
			const seeded = await safeShellChrome(session);
			flow.check(
				'a seeded desktop link carries its parameters before the reload',
				seeded.path === '/desktop' && seeded.search.includes('app=files') && seeded.search.includes('path='),
				`${seeded.path}${seeded.search}`
			);
			await reloadDocument(session);
			const afterDeep = await waitForMode(session, 'desktop');
			flow.check(
				'reloading that URL keeps the same path, parameters and session',
				afterDeep.ok === true &&
					afterDeep.chrome.path === '/desktop' &&
					afterDeep.chrome.search === seeded.search &&
					afterDeep.chrome.loginVisible === false,
				`${afterDeep.chrome?.path ?? 'unreadable'}${afterDeep.chrome?.search ?? ''} vs ${seeded.search}`
			);

			// A classic route reached directly keeps its own path across a reload.
			await navigate(session, `/files?path=${encodeURIComponent(dir)}&file=atnas-r3-reload-absent`);
			await waitFor(session, `location.pathname === '/files' && document.querySelectorAll('[data-file-index]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			const routeBefore = await safeShellChrome(session);
			await reloadDocument(session);
			await waitForMode(session, 'desktop');
			await waitFor(session, `location.pathname === '/files' && document.querySelectorAll('[data-file-index]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			const routeAfter = await safeShellChrome(session);
			flow.check(
				'reloading a deep-linked route keeps its path and parameters',
				routeAfter.path === '/files' && routeAfter.search === routeBefore.search && routeAfter.loginVisible === false,
				`${routeAfter.path}${routeAfter.search} vs ${routeBefore.search}`
			);
			await session.shot('desktop-desk-reload');
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 }).catch(
				() => {}
			);
		}
	);

	await runFlow(
		'desk-history',
		'A26 — browser back/forward walk real page navigation inside the one shell',
		async (flow) => {
			await ensureRole('admin');
			await navigate(session, '/desktop');
			const ready = await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, {
				timeoutMs: 20000,
				intervalMs: 100
			})
				.then(() => true)
				.catch(() => false);
			flow.check('the walk starts on the desktop', ready === true);
			if (!ready) return;
			const started = await safeShellChrome(session);
			flow.check('the starting document is in the desktop mode', started.mode === 'desktop', `mode ${started.mode}`);

			// v3.3 (R142): settings/users/sharing/disks are windowable now — clicking
			// them in the launcher opens a window. "Storage" is still route-only, so
			// the history walk uses it to prove real page navigation in one shell.
			const opened = await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger');
			if (!opened) {
				flow.check('the launcher opens', false);
				return;
			}
			await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(
				() => {}
			);
			await click(
				session,
				`document.querySelector(${js(S.launcher)} + ' [data-desktop-app="storage"]')`,
				'the storage entry in the application list'
			);
			await waitFor(session, `location.pathname === '/storage'`, { timeoutMs: 15000, intervalMs: 80 }).catch(() => {});
			const storagePage = await safeShellChrome(session);
			flow.check(
				'the launcher navigates to /storage in the same single shell (no sidebar, no extra window)',
				storagePage.path === '/storage' &&
					storagePage.mode === 'desktop' &&
					storagePage.sidebar === null &&
					storagePage.drawerTriggers === 0 &&
					storagePage.windows === 0,
				`${storagePage.path}, mode ${storagePage.mode}, sidebar ${JSON.stringify(storagePage.sidebar)}, triggers ${storagePage.drawerTriggers}, windows ${storagePage.windows}`
			);

			const back = await historyStep(session, -1);
			flow.check('the browser history has an entry to go back to', !!back, 'no previous history entry');
			await waitFor(session, `location.pathname === '/desktop'`, { timeoutMs: 15000, intervalMs: 80 }).catch(() => {});
			const afterBack = await safeShellChrome(session);
			flow.check(
				'back returns to the DESKTOP, not merely to a URL',
				afterBack.path === '/desktop' && afterBack.desktopRoot === true && afterBack.mode === 'desktop',
				`${afterBack.path}, desktop ${afterBack.desktopRoot}, mode ${afterBack.mode}`
			);
			flow.check(
				'back restores the desktop chrome (no sidebar, no drawer trigger, no mode links)',
				afterBack.sidebar === null && afterBack.drawerTriggers === 0 && afterBack.menuLinks.length === 0,
				`sidebar ${JSON.stringify(afterBack.sidebar)}, triggers ${afterBack.drawerTriggers}, links ${JSON.stringify(afterBack.menuLinks)}`
			);

			const forward = await historyStep(session, 1);
			flow.check('the browser history has an entry to go forward to', !!forward, 'no forward history entry');
			await waitFor(session, `location.pathname === '/storage'`, { timeoutMs: 15000, intervalMs: 80 }).catch(() => {});
			const afterForward = await safeShellChrome(session);
			flow.check(
				'forward returns to the STORAGE route, still in the single shell',
				afterForward.path === '/storage' &&
					afterForward.mode === 'desktop' &&
					afterForward.desktopRoot === false &&
					afterForward.sidebar === null,
				`${afterForward.path}, mode ${afterForward.mode}, desktop ${afterForward.desktopRoot}, sidebar ${JSON.stringify(afterForward.sidebar)}`
			);
			flow.check(
				'neither history step asked for a sign-in (the session outlives navigation)',
				afterBack.loginVisible === false && afterForward.loginVisible === false
			);
			// v3.3 (R142): a newly windowable page (settings) opens as a WINDOW from the launcher.
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 }).catch(() => {});
			await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger (windowable check)');
			await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(() => {});
			await click(session, `document.querySelector(${js(S.launcher)} + ' [data-desktop-app="settings"]')`, 'the windowable settings entry');
			const windowOpened = await waitFor(session, `[...document.querySelectorAll('[data-window-id]')].some((el) => el.getAttribute('data-window-page') === 'settings' || el.getAttribute('data-window-app') === 'settings')`, { timeoutMs: 15000, intervalMs: 100 }).then(() => true).catch(() => false);
			const withSettings = await safeShellChrome(session);
			flow.check(
				'v3.3 (R142): the launcher opens the windowable settings page as a desktop window',
				windowOpened === true && withSettings.path === '/desktop' && withSettings.windows >= 1 && withSettings.sidebar === null,
				`opened ${windowOpened}, path ${withSettings.path}, windows ${withSettings.windows}`
			);
			// v3.3 (R143): the terminal page is windowable now — its xterm loads on demand,
			// so the window must really mount a terminal (not an empty frame).
			await closeAllWindows(session);
			await sleep(400);
			await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger (terminal check)');
			await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(() => {});
			await click(session, `document.querySelector(${js(S.launcher)} + ' [data-desktop-app="terminal"]')`, 'the terminal entry in the application list');
			const termMounted = await waitFor(session, `(() => { const w = document.querySelector('[data-window-id][data-window-page="terminal"]'); return !!w && !!w.querySelector('.xterm'); })()`, { timeoutMs: 20000, intervalMs: 150 }).then(() => true).catch(() => false);
			const withTerm = await safeShellChrome(session);
			flow.check(
				'v3.3 (R143): the windowed terminal mounts xterm on demand (lazy import works in a window)',
				termMounted === true && withTerm.path === '/desktop' && withTerm.windows >= 1,
				`mounted ${termMounted}, path ${withTerm.path}, windows ${withTerm.windows}`
			);
			await closeAllWindows(session);
			await session.shot('desktop-history');
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 }).catch(
				() => {}
			);
		}
	);

	await runFlow(
		'deep-links',
		'A27 — ?path= / ?app= / ?file= keep their route and parameters in the single shell',
		async (flow) => {
			await ensureRole('admin');
			if (!ctx.filesDir) {
				flow.check('a filesystem exists to deep-link into', false, 'setup found no filesystem mount');
				return;
			}
			const listing = await apiListing(session, ctx.filesDir);
			flow.check(
				`the probe filesystem "${ctx.filesDir}" has entries to show`,
				listing.names.length > 0,
				`${listing.names.length} entries`
			);
			const dir = `/fs/${ctx.filesDir}`;
			const child = listing.names.find((name) => !name.startsWith('.')) ?? listing.names[0] ?? null;

			// 1. ?path= on its own route: the route stays, the named directory is shown.
			await navigate(session, `/files?path=${encodeURIComponent(dir)}`);
			await waitFor(session, `location.pathname === '/files'`, { timeoutMs: 20000, intervalMs: 100 }).catch(
				() => {}
			);
			await waitFor(session, `document.querySelectorAll('[data-file-index]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			const files = await safeShellChrome(session);
			flow.check(
				'a ?path= deep link stays on its own route (no redirect into the desktop)',
				files.path === '/files' && files.search.startsWith('?path='),
				`${files.path}${files.search}`
			);
			flow.check(
				'... and renders in the single shell: desktop mode, no sidebar, no desktop root',
				files.mode === 'desktop' && files.sidebar === null && files.desktopRoot === false && files.drawerTriggers === 0,
				`mode ${files.mode}, sidebar ${JSON.stringify(files.sidebar)}, desktop ${files.desktopRoot}, triggers ${files.drawerTriggers}`
			);
			flow.check(
				'... with the one visible home link back to the desk',
				(await session.evalJs(`document.querySelectorAll('[data-desktop-home-link]').length`)) === 1
			);
			const rows = await session
				.evalJs(
					`JSON.stringify([...document.querySelectorAll('[data-file-index]')].map((row) => (row.innerText || '').trim()).slice(0, 8))`
				)
				.then((raw) => JSON.parse(raw));
			flow.check(
				'the deep link opened the directory it names',
				!!child && rows.some((text) => text.includes(child)),
				`rows ${JSON.stringify(rows).slice(0, 240)} vs first child "${child}"`
			);

			// 2. ?app= on /desktop: the DESKTOP opens a window seeded with that path.
			await navigate(session, `/desktop?app=files&path=${encodeURIComponent(dir)}`);
			await waitFor(session, `document.querySelectorAll('[data-window-id]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 120
			}).catch(() => {});
			await waitFor(session, `document.querySelectorAll('[data-file-index]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			const deep = await safeShellChrome(session);
			flow.check(
				'a ?app= deep link stays on /desktop and keeps its parameters',
				deep.path === '/desktop' && deep.search.includes('app=files') && deep.search.includes('path='),
				`${deep.path}${deep.search}`
			);
			flow.check(
				'... and lands on the desk: desktop mode, desktop root, no classic sidebar',
				deep.mode === 'desktop' && deep.sidebar === null && deep.desktopRoot === true,
				`mode ${deep.mode}, sidebar ${JSON.stringify(deep.sidebar)}, desktop ${deep.desktopRoot}`
			);
			const seeded = await snapshot(session);
			flow.check(
				'the deep link opened exactly one window, for the app it names',
				seeded.windows.length === 1 && seeded.windows[0].page === 'files',
				seeded.windows.map((window) => window.page).join(', ')
			);
			flow.check(
				'the window is seeded with the ?path= directory (the URL is read once, as a launch seed)',
				!!child && (seeded.windows[0]?.fileRows ?? []).some((row) => row.includes(child)),
				`rows ${(seeded.windows[0]?.fileRows ?? []).slice(0, 4).join(' | ')} vs "${child}"`
			);

			// 3. ?file= reaches the view as well; an entry that does not exist must
			//    leave the seeded directory in place instead of blanking the page.
			await navigate(session, `/files?path=${encodeURIComponent(dir)}&file=atnas-r2-gate-absent`);
			await waitFor(session, `location.pathname === '/files'`, { timeoutMs: 20000, intervalMs: 100 }).catch(
				() => {}
			);
			await waitFor(session, `document.querySelectorAll('[data-file-index]').length > 0`, {
				timeoutMs: 20000,
				intervalMs: 150
			}).catch(() => {});
			const withFile = await safeShellChrome(session);
			flow.check(
				'a ?file= seed keeps the route, the single-shell mode and its parameters',
				withFile.path === '/files' &&
					withFile.mode === 'desktop' &&
					withFile.sidebar === null &&
					withFile.search.includes('file=') &&
					withFile.search.includes('path='),
				`${withFile.path}${withFile.search}, mode ${withFile.mode}, sidebar ${JSON.stringify(withFile.sidebar)}`
			);
			const fileRows = Number(await session.evalJs(`document.querySelectorAll('[data-file-index]').length`));
			flow.check(
				'a ?file= naming an absent entry leaves the listing in place',
				fileRows > 0,
				`${fileRows} file row(s)`
			);
			flow.note(
				'no previewable file exists on this appliance, so the ?file= PREVIEW half is not exercised; ' +
					'the route, mode and seed behaviour is.'
			);
			await session.shot('desktop-deep-links');
		}
	);

	await runFlow(
		'role-policy',
		'A28 — admin vs readonly: unified entries and policy hold in the single shell, including direct-route denial',
		async (flow) => {
			await ensureRole('admin');
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists', false, ready.reason);
				return;
			}

			// The launcher is the unified application entry point: the product must
			// be reachable from it for an administrator.
			const opened = await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger');
			const launcherOpen = opened
				? await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 })
						.then(() => true)
						.catch(() => false)
				: false;
			flow.check('the application list opens with a real pointer', launcherOpen === true);
			if (!launcherOpen) return;
			const entries = await session
				.evalJs(
					`JSON.stringify([...document.querySelectorAll(${js(S.launcher)} + ' [data-desktop-app]')].map((el) => ({
						id: el.getAttribute('data-desktop-app'),
						tag: el.tagName,
						href: el.getAttribute('href')
					})))`
				)
				.then((raw) => JSON.parse(raw));
			// v3.3 (R142): settings/users/sharing/disks are windowable now (BUTTON entries
			// that open a window); a page the registry cannot host stays a real <a> link.
			for (const pageId of ['settings', 'users', 'sharing', 'disks']) {
				const entry = entries.find((row) => row.id === pageId);
				flow.check(
					`the admin's application list offers "${pageId}" as a windowable entry`,
					!!entry && entry.tag === 'BUTTON',
					JSON.stringify(entry ?? null)
				);
			}
			{
				const entry = entries.find((row) => row.id === 'storage');
				flow.check(
					'the admin\'s application list offers "storage" (not windowable) as a real link entry',
					!!entry && entry.tag === 'A' && !!entry.href,
					JSON.stringify(entry ?? null)
				);
			}
			flow.check(
				'the admin application list also lists admin-only pages (so the readonly check below is not vacuous)',
				entries.some((row) => ADMIN_ONLY_PAGES.includes(row.id)),
				entries.map((row) => row.id).join(', ')
			);
			flow.check(
				'the application list still windowables the pages the registry knows',
				entries.some((row) => row.id === 'filesystems' && row.tag === 'BUTTON'),
				entries.filter((row) => row.tag === 'BUTTON').map((row) => row.id).join(', ')
			);

			await click(
				session,
				`document.querySelector(${js(S.launcher)} + ' [data-desktop-app="storage"]')`,
				'the storage entry in the application list'
			);
			await waitFor(session, `location.pathname === '/storage'`, { timeoutMs: 15000, intervalMs: 80 }).catch(
				() => {}
			);
			const storagePage = await safeShellChrome(session);
			flow.check(
				'an app the registry cannot host opens as its own route in the single shell, not in a broken window',
				storagePage.path === '/storage' &&
					storagePage.mode === 'desktop' &&
					storagePage.sidebar === null &&
					storagePage.desktopRoot === false &&
					storagePage.windows === 0,
				`${storagePage.path}, mode ${storagePage.mode}, sidebar ${JSON.stringify(storagePage.sidebar)}, desktop ${storagePage.desktopRoot}, windows ${storagePage.windows}`
			);
			flow.check(
				'the shell does not render a denial for a page this role may open',
				(await session.evalJs(
					`(() => { const h1 = document.querySelector('main h1'); return !h1 || !/^(Access denied|拒绝访问)$/.test(h1.textContent.trim()); })()`
				)) === true
			);
			flow.check(
				'a management route still offers the one home link back to the desk',
				(await session.evalJs(`document.querySelectorAll('[data-desktop-home-link]').length`)) === 1
			);

			const back = await clickMaybe(session, q('[data-desktop-home-link]'), 'the back-to-desk link');
			flow.check('the desktop is one click away from a management route', back === true);
			await waitFor(session, `location.pathname === '/desktop'`, { timeoutMs: 15000, intervalMs: 80 }).catch(() => {});
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 15000, intervalMs: 80 }).catch(
				() => {}
			);

			// ── readonly: the desktop, its policy, and the way back ──
			if (!ctx.readonlyCreated && !args['readonly-user']) {
				flow.check(
					'a readonly account is available for the policy check',
					false,
					'auth.create_user failed for the readonly probe (see setup output)'
				);
				return;
			}
			await ensureRole('readonly');
			const roReady = await resetDesktop(session);
			if (!roReady.ok) {
				flow.check('the /desktop route exists for the readonly login', false, roReady.reason);
				return;
			}
			const ro = await safeShellChrome(session);
			flow.check(
				'readonly gets the desktop, in desktop mode, with no classic sidebar or drawer trigger',
				ro.mode === 'desktop' && ro.desktopRoot === true && ro.sidebar === null && ro.drawerTriggers === 0,
				`mode ${ro.mode}, desktop ${ro.desktopRoot}, sidebar ${JSON.stringify(ro.sidebar)}, triggers ${ro.drawerTriggers}`
			);
			const roLauncherOpened = await clickMaybe(session, q(S.launcherTrigger), 'the launcher trigger (readonly)');
			if (roLauncherOpened) {
				await waitFor(session, `!!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(
					() => {}
				);
			}
			const roEntries = (await snapshot(session)).launcherItems.map((item) => item.id);
			flow.check(
				'the readonly application list exposes no admin-only page',
				roEntries.every((pageId) => !ADMIN_ONLY_PAGES.includes(pageId)),
				roEntries.join(', ')
			);
			flow.check(
				'the readonly application list is not empty (the desktop is still a workplace)',
				roEntries.length > 3,
				`${roEntries.length} entries`
			);
			flow.check(
				'the readonly shell shows no mode-switch links and no sidebar either',
				ro.menuLinks.length === 0 && ro.sidebar === null,
				`links ${JSON.stringify(ro.menuLinks)}, sidebar ${JSON.stringify(ro.sidebar)}`
			);
			await clickMaybe(
				session,
				buttonByText(`document.querySelector(${js(S.launcher)}) ?? document`, '^(Close|关闭|Close the application list)$'),
				'the launcher close button (readonly)'
			);
			await waitFor(session, `!document.querySelector(${js(S.launcher)})`, { timeoutMs: 6000, intervalMs: 80 }).catch(
				() => {}
			);

			// A page the readonly role MAY open is reachable in the same shell, with
			// real content (not a denial) — and the one home link brings it back.
			await navigate(session, '/filesystems');
			await waitFor(session, `!!document.querySelector('[data-desktop-home-link]')`, { timeoutMs: 20000, intervalMs: 100 })
				.catch(() => {});
			const roPage = await safeShellChrome(session);
			flow.check(
				'readonly reaches a page its role may open in the same single shell (no sidebar, no desktop root)',
				roPage.path === '/filesystems' &&
					roPage.mode === 'desktop' &&
					roPage.sidebar === null &&
					roPage.desktopRoot === false,
				`${roPage.path}, mode ${roPage.mode}, sidebar ${JSON.stringify(roPage.sidebar)}, desktop ${roPage.desktopRoot}`
			);
			const roDeniedHere = await session.evalJs(
				`(() => { const h1 = document.querySelector('main h1'); return !!h1 && /^(Access denied|拒绝访问)$/.test(h1.textContent.trim()); })()`
			);
			flow.check(
				'the filesystems page is not an access-denial for readonly',
				roDeniedHere === false
			);
			await click(session, q('[data-desktop-home-link]'), 'the back-to-desk link (readonly)');
			await waitFor(session, `location.pathname === '/desktop'`, { timeoutMs: 15000, intervalMs: 80 }).catch(() => {});
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 })
				.catch(() => {});
			const roBack = await safeShellChrome(session);
			flow.check(
				'readonly returns to the DESKTOP through the same home link, still with no classic sidebar',
				roBack.path === '/desktop' && roBack.desktopRoot === true && roBack.mode === 'desktop' && roBack.sidebar === null,
				`${roBack.path}, desktop ${roBack.desktopRoot}, mode ${roBack.mode}, sidebar ${JSON.stringify(roBack.sidebar)}`
			);

			// Direct-route denial: typing an admin-only URL still lands on the
			// shell's own access-denied page (the policy does not depend on the menu).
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
			flow.check('readonly is still denied the admin page directly, in the single shell', denied === true);
			await navigate(session, '/desktop');
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, { timeoutMs: 20000, intervalMs: 100 })
				.catch(() => {});
			const roEnd = await safeShellChrome(session);
			flow.check(
				'readonly lands on the DESKTOP again, still with no classic sidebar',
				roEnd.path === '/desktop' && roEnd.mode === 'desktop' && roEnd.sidebar === null,
				`${roEnd.path}, mode ${roEnd.mode}, sidebar ${JSON.stringify(roEnd.sidebar)}`
			);
			await session.shot('desktop-role-policy');
			await ensureRole('admin');
		}
	);

	await runFlow(
		'session-expiry',
		'A29 — an expired session drops to the login screen, and re-authenticating lands on the desktop',
		async (flow) => {
			await ensureRole('admin');
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists', false, ready.reason);
				return;
			}
			await openWindow(session, 'filesystems');
			await openWindow(session, 'alerts');
			const before = await snapshot(session);
			flow.check('the workspace has windows before the session expires', before.windows.length >= 2, `${before.windows.length}`);
			flow.check(
				'the window set is persisted while the session is live',
				Object.keys(before.storage).some((key) => (before.storage[key] ?? '').length > 2),
				JSON.stringify(Object.keys(before.storage))
			);

			// Expiry happens SERVER-side: revoke this very session, the way an idle
			// timeout or an operator's "sign out everywhere" does. The UI is not told;
			// the next load finds a 401.
			const sessions = await rpcTry(session, 'system.sessions.list');
			const current = (sessions.ok ? sessions.value : []).find((row) => row.current)?.id ?? null;
			flow.check('the shell can see its own session', !!current, sessions.ok ? 'no current row' : sessions.error);
			if (!current) return;
			const revoked = await rpcTry(session, 'system.sessions.revoke', { id: current });
			flow.note(`system.sessions.revoke: ${revoked.ok ? 'accepted' : revoked.error}`);
			ctx.currentRole = null;

			await navigate(session, '/desktop');
			const loginShown = await waitFor(session, `!!document.querySelector('input[type="password"]')`, {
				timeoutMs: 25000,
				intervalMs: 120
			})
				.then(() => true)
				.catch(() => false);
			flow.check(
				'the expired session lands on the sign-in screen',
				loginShown === true,
				`path ${await session.evalJs('location.pathname').catch(() => 'unreadable')}`
			);
			const check = await api(session, 'GET', '/api/auth/check');
			flow.check('the engine agrees the session is gone (401)', check.status === 401, `HTTP ${check.status}`);
			const expired = await safeShellChrome(session).catch(() => null);
			flow.check(
				'no desktop and no window survives the expiry',
				!expired || (expired.desktopRoot === false && expired.windows === 0),
				expired ? `desktop ${expired.desktopRoot}, windows ${expired.windows}` : 'unreadable'
			);
			const leftover = await session
				.evalJs(
					`(() => {
						const keys = [];
						for (const key of Object.keys(localStorage)) {
							if (/^nasty:desktop_windows/.test(key)) keys.push(key + '=' + (localStorage.getItem(key) || '').slice(0, 30));
						}
						return JSON.stringify(keys);
					})()`
				)
				.then((raw) => JSON.parse(raw));
			flow.check(
				'the persisted window set is dropped with the session',
				leftover.every((entry) => /=\[\]$|=$|=(null)?$/.test(entry)),
				JSON.stringify(leftover)
			);

			// Sign back in through the shell's own form: the landing decision has to
			// send a management role to the DESKTOP (the "desktop is the landing"
			// contract — the expired session used to be the way it was missed).
			const typed = await loginThroughForm(session, USER, PASSWORD);
			flow.check('the sign-in form accepts the credentials', typed.ok === true, typed.detail);
			if (!typed.ok) return;
			const landed = await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, {
				timeoutMs: 30000,
				intervalMs: 120
			})
				.then(() => true)
				.catch(() => false);
			const after = await safeShellChrome(session).catch(() => null);
			flow.check(
				'signing in again lands on the DESKTOP, not the classic dashboard',
				landed === true && after?.path === '/desktop',
				`path ${after?.path ?? 'unreadable'}, desktop root ${landed}`
			);
			flow.check(
				'the fresh session starts in desktop mode with its own chrome',
				after?.mode === 'desktop' && after?.sidebar === null && after?.desktopRoot === true,
				`mode ${after?.mode}, sidebar ${!!after?.sidebar}`
			);
			flow.check(
				"the previous session's windows are not resurrected",
				(after?.windows ?? -1) === 0,
				`${after?.windows ?? 'unreadable'} window(s)`
			);
			await session.shot('desktop-mode-session-expiry');
			ctx.currentRole = 'admin';
		}
	);

	await runFlow(
		'phone-single-shell',
		'A30 — 375px: the phone keeps its own four-entry bottom bar and window switcher; no stale sidebar or drawer exists',
		async (flow) => {
			await ensureRole('admin');
			await enableTouch(session);
			await setViewport(session, { width: 375, height: 812, mobile: true });
			await waitFor(session, `innerWidth === 375`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
			const ready = await resetDesktop(session);
			if (!ready.ok) {
				flow.check('the /desktop route exists at 375px', false, ready.reason);
				await clearViewport(session);
				return;
			}
			const phone = await safeShellChrome(session);
			const state = await snapshot(session);
			flow.check(
				'375px: the desktop is in the single desktop mode',
				phone.mode === 'desktop' && phone.desktopRoot === true,
				`mode ${phone.mode}, desktop ${phone.desktopRoot}`
			);
			flow.check(
				'375px: the desktop renders NO classic sidebar',
				phone.sidebar === null,
				`#app-sidebar ${JSON.stringify(phone.sidebar)}`
			);
			flow.check(
				'375px: the desktop renders no drawer trigger either (nothing to open)',
				phone.drawerTriggers === 0,
				`${phone.drawerTriggers} [aria-controls="app-sidebar"] control(s)`
			);
			const home = await session.evalJs(`!!document.querySelector('[data-phone-home]')`);
			flow.check(
				'375px: the desktop keeps its own phone chrome (home grid, bottom bar, no taskbar)',
				home === true && phone.dock === true && phone.taskbar === false,
				`home ${home}, dock ${phone.dock}, taskbar ${phone.taskbar}`
			);
			flow.check(
				'375px: no horizontal page overflow',
				state.docScrollW <= state.innerW && state.docScrollLeft === 0,
				`scrollWidth ${state.docScrollW} > innerWidth ${state.innerW}`
			);
			flow.check(
				'375px: no classic marker exists on the phone (no mode link, sidebar or drawer trigger)',
				(await session.evalJs(
					`document.querySelectorAll('[data-desktop-classic-mode], a[data-shell-mode], #app-sidebar, [aria-controls="app-sidebar"]').length`
				)) === 0
			);

			// The phone's own bar: 首页 / 照片 / 文件 tabs + the "更多" launcher entry.
			const bar = await session
				.evalJs(
					`JSON.stringify({
						tabs: [...document.querySelectorAll('[data-phone-nav-item]')].map((el) => el.getAttribute('data-phone-nav-item')),
						launcher: !!document.querySelector('[data-phone-launcher]'),
						switcher: !!document.querySelector('[data-phone-switcher-trigger]')
					})`
				)
				.then((raw) => JSON.parse(raw));
			flow.check(
				'375px: the bottom bar carries its four entries (首页 / 照片 / 文件 / 更多)',
				JSON.stringify(bar.tabs) === JSON.stringify(['dashboard', 'photos', 'files']) &&
					bar.launcher === true &&
					bar.switcher === true,
				JSON.stringify(bar)
			);

			// The window switcher: real touch opens it, it lists the running stack,
			// carries no classic entry and closes by its own control.
			await touchTap(session, '[data-phone-switcher-trigger]');
			const sheetOpen = await waitFor(
				session,
				`!!document.querySelector('[data-slot="drawer-content"][data-drawer-side="bottom"]')`,
				{ timeoutMs: 8000, intervalMs: 80 }
			)
				.then(() => true)
				.catch(() => false);
			flow.check('375px: the window switcher opens by touch as a bottom sheet', sheetOpen === true);
			if (!sheetOpen) {
				await clearViewport(session);
				await session.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
				return;
			}
			const sheet = await session
				.evalJs(
					`JSON.stringify({
						close: !!document.querySelector('[data-slot="drawer-content"] [data-drawer-close]'),
						classic: document.querySelectorAll('[data-slot="drawer-content"] [data-desktop-classic-mode], [data-slot="drawer-content"] a[data-shell-mode]').length
					})`
				)
				.then((raw) => JSON.parse(raw));
			flow.check(
				'375px: the switcher sheet carries its own close control and no classic-console entry',
				sheet.close === true && sheet.classic === 0,
				JSON.stringify(sheet)
			);
			await touchTap(session, '[data-slot="drawer-content"] [data-drawer-close]');
			const sheetClosed = await waitFor(session, `!document.querySelector('[data-slot="drawer-content"]')`, {
				timeoutMs: 6000,
				intervalMs: 80
			})
				.then(() => true)
				.catch(() => false);
			flow.check('375px: the switcher sheet closes by touch', sheetClosed === true);

			// The dashboard tab opens the overview window on the phone.
			await touchTap(session, '[data-phone-nav-item="dashboard"]');
			const opened = await waitFor(session, `document.querySelectorAll('[data-window-id]').length > 0`, {
				timeoutMs: 8000,
				intervalMs: 100
			})
				.then(() => true)
				.catch(() => false);
			const phoneAfter = await safeShellChrome(session);
			flow.check(
				'375px: a bottom-bar tab opens its app as a full-screen window in the same shell',
				opened === true && phoneAfter.windows > 0 && phoneAfter.sidebar === null && phoneAfter.mode === 'desktop',
				`opened ${opened}, windows ${phoneAfter.windows}, sidebar ${JSON.stringify(phoneAfter.sidebar)}, mode ${phoneAfter.mode}`
			);
			await session.shot('phone-single-shell');
			await clearViewport(session);
			await session.send('Emulation.setTouchEmulationEnabled', { enabled: false }).catch(() => {});
			await waitFor(session, `innerWidth > 375`, { timeoutMs: 6000, intervalMs: 50 }).catch(() => {});
		}
	);

	// ── cleanliness ──────────────────────────────────────────────────────

	await runFlow('cleanliness', 'the appliance is back to its pre-run state', async (flow) => {
		try {
			await ensureRole('admin');
		} catch (error) {
			flow.note(`could not return to an admin session: ${error.message}`);
		}
		await clearViewport(session);
		await navigate(session, '/desktop');
		// Wait for the page to be mounted ("the desktop, or the login screen when
		// the session is gone") instead of a fixed 800 ms.
		await waitFor(
			session,
			`!!document.querySelector('[data-desktop-root]') || !!document.querySelector('input[type="password"]')`,
			{ timeoutMs: 20000, intervalMs: 100 }
		).catch(() => {});

		// Run the registered inverses, newest first.
		for (const step of [...cleanup].reverse()) {
			let outcome;
			try {
				outcome = (await step.run()) ?? { ok: true };
			} catch (error) {
				outcome = { ok: false, detail: error.message };
			}
			flow.check(`cleanup: ${step.name}`, outcome.ok === true, outcome.detail);
		}

		// Windows: close them and prove the persisted set is gone.
		const ready = await ensureDesktop(session);
		if (ready.ok) {
			await closeAllWindows(session);
			const empty = await snapshot(session);
			flow.check('cleanup: no window is left open', empty.windows.length === 0, ids(empty.windows).join(', '));
			flow.check('cleanup: the taskbar is empty', empty.taskbar.length === 0, ids(empty.taskbar).join(', '));
			const keys = Object.keys(empty.storage);
			flow.check(
				'cleanup: the persisted window set is cleared',
				keys.length === 0 || keys.every((key) => ['', '[]', 'null'].includes(empty.storage[key])),
				keys.map((key) => `${key}=${String(empty.storage[key]).slice(0, 40)}`).join(', ')
			);
			await navigate(session, '/desktop');
			// Wait for the reload's desktop root ("no window after a reload").
			await waitFor(session, `!!document.querySelector('[data-desktop-root]')`, {
				timeoutMs: 20000,
				intervalMs: 100
			}).catch(() => {});
			const reloaded = await snapshot(session);
			flow.check(
				'cleanup: reloading /desktop restores no window',
				reloaded.windows.length === 0 && reloaded.taskbar.length === 0,
				ids(reloaded.windows).join(', ')
			);
		} else {
			flow.check('cleanup: the desktop is reachable for the final check', false, ready.reason);
		}

		// Appliance state against the baseline.
		const usersNow = await rpcTry(session, 'auth.list_users');
		if (ctx.baseline.users && usersNow.ok) {
			const norm = (rows) => [...(rows ?? []).map((row) => `${row.username}:${row.role}`)].sort();
			flow.check(
				'cleanup: the user list is back to its baseline',
				JSON.stringify(norm(usersNow.value)) === JSON.stringify(norm(ctx.baseline.users)),
				`${norm(usersNow.value).join(', ')} vs ${norm(ctx.baseline.users).join(', ')}`
			);
		} else {
			flow.note('auth.list_users is unreadable; the user-list baseline could not be compared');
		}
		if (ctx.filesDir) {
			const listing = await apiListing(session, ctx.filesDir);
			flow.check(
				`cleanup: the filesystem listing is back to ${ctx.baseline.listing.length} entries`,
				JSON.stringify(listing.names) === JSON.stringify(ctx.baseline.listing),
				`${listing.names.join(',')} vs ${ctx.baseline.listing.join(',')}`
			);
			const trash = await apiTrash(session, ctx.filesDir);
			flow.check(
				'cleanup: no recycle-bin entry was left behind',
				JSON.stringify(trash.ids) === JSON.stringify(ctx.baseline.trashIds),
				`${trash.ids.join(',')} vs ${ctx.baseline.trashIds.join(',')}`
			);
		}
		flow.check(
			'cleanup: no session for the readonly probe account remains',
			!ctx.readonlyCreated ||
				((await rpcTry(session, 'system.sessions.list')).value ?? []).every((row) => row.username !== probeNames.readonly)
		);

		// Revoke the extra login sessions this run minted, except the one it holds.
		const sessionsNow = await rpcTry(session, 'system.sessions.list');
		const current = sessionsNow.ok ? sessionsNow.value.find((row) => row.current)?.id ?? null : null;
		if (sessionsNow.ok) {
			const extra = ctx.createdSessionIds.filter((id) => id && id !== current);
			for (const id of extra) {
				const revoked = await rpcTry(session, 'system.sessions.revoke', { id });
				flow.check(`cleanup: revoke the session ${id.slice(7, 19)}… this run created`, revoked.ok, revoked.error);
			}
			const after = await rpcTry(session, 'system.sessions.list');
			if (after.ok) {
				const stillThere = after.value.some((row) => ctx.createdSessionIds.includes(row.id) && row.id !== current);
				flow.check('cleanup: no extra session this run created survives', stillThere === false);
			}
		} else {
			flow.note('system.sessions.list is unreadable; session cleanup could not be verified');
		}

		// Browser-local preferences: this gate never changes them.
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
		recorder?.stop();

		// Sign the gate's own session out last.
		await logout(session);
		const signedOut = await waitFor(
			session,
			`fetch('/api/auth/check', { credentials: 'same-origin' }).then((r) => r.status)`,
			{ timeoutMs: 10000 }
		)
			.then((status) => Number(status) === 401)
			.catch(() => false);
		flow.check('cleanup: the gate signed its admin session out', signedOut === true);
		ctx.currentRole = null;
		await session.shot('desktop-clean');
	}, { isolate: false });
}

// ── teardown ─────────────────────────────────────────────────────────────

try {
	stopVisibilityWatchdog();
	session?.close();
} catch {
	/* already closed */
}
await closeEdge(edge, profile);

// ── per-flow summary (the existing shape) ────────────────────────────────

const failed = flows.filter((flow) => flow.failures.length > 0);
const skipped = flows.filter((flow) => flow.skipped);
const ran = flows.filter((flow) => !flow.skipped);
const asserts = flows.reduce((sum, flow) => sum + flow.passes + flow.failures.length, 0);
const ranAsserts = ran.reduce((sum, flow) => sum + flow.passes + flow.failures.length, 0);

if (ctx.visibilityRecoveries > 0) {
	console.log(
		`\nvisibility: the tab was re-activated ${ctx.visibilityRecoveries} time(s) during the run ` +
			'(a hidden tab defers frames; the assertions still ran against a visible page)'
	);
}
console.log('\n=== flow results ===');
for (const flow of flows) {
	if (flow.skipped) {
		console.log(`  SKIP  ${flow.name.padEnd(20)} ${flow.skipped}`);
		if (flow.passes > 0) console.log(`          ${flow.passes} assertion(s) passed before the skip`);
		for (const failure of flow.failures) console.log(`          - ${failure}`);
	} else if (flow.failures.length > 0) {
		console.log(
			`  FAIL  ${flow.name.padEnd(20)} ${flow.passes}/${flow.passes + flow.failures.length} assertions`
		);
		for (const failure of flow.failures) console.log(`          - ${failure}`);
	} else {
		console.log(`  PASS  ${flow.name.padEnd(20)} ${flow.passes} assertions`);
	}
}

// ── the 20 task-book assertions → the flow that proves them ─────────────

const flowByName = Object.fromEntries(flows.map((flow) => [flow.name, flow]));
console.log('\n=== R2 task-book assertion coverage ===');
for (const [id, flowName, title] of ASSERTIONS) {
	const flow = flowByName[flowName];
	let status;
	if (!flow) status = 'NOT RUN';
	else if (flow.skipped) status = 'NOT RUN (not selected)';
	else if (flow.failures.length > 0) status = `FAIL (${flow.failures.length} failed assertion(s))`;
	else if (outOfScope.some((row) => row.assertion === id)) status = 'NOT IMPLEMENTED (out of scope)';
	else status = 'PASS';
	console.log(`  ${id.padEnd(4)} ${status.padEnd(38)} ${flowName.padEnd(20)} ${title}`);
}

// ── the task book's excluded category, printed separately ───────────────

console.log('\n=== NOT IMPLEMENTED (out of scope) ===');
if (outOfScope.length === 0) {
	console.log('  (none)');
} else {
	for (const row of outOfScope) {
		console.log(`  ${(row.assertion ?? '—').padEnd(4)} ${row.flow.padEnd(20)} ${row.detail}`);
	}
	console.log(
		'  device/viewport adaptation is the task book\'s excluded category (R5); these are reported, ' +
			'never counted as passes or as failures'
	);
}
console.log('  physical hardware: none of the 20 assertions requires physical hardware.');

// ── verdict ─────────────────────────────────────────────────────────────

if (failed.length > 0) {
	console.log(
		`\nFAIL —${ranAsserts} assertions in ${ran.length} flows, ${failed.length} failed, ` +
			`${skipped.length} skipped, ${outOfScope.length} not implemented (out of scope)`
	);
	process.exit(1);
}
if (skipped.length > 0) {
	console.log(
		`\nINCOMPLETE —${ranAsserts} assertions in ${ran.length} flows, 0 failed, ` +
			`${skipped.length} skipped (${skipped.map((flow) => flow.name).join(', ')}), ` +
			`${outOfScope.length} not implemented (out of scope)`
	);
	console.log(
		'  a run with skipped flows covers a subset (--only was used): it is a debug run, ' +
			'not a coverage statement, and cannot be quoted as a gate pass'
	);
	process.exit(2);
}

console.log(
	`\nPASS —${ranAsserts} assertions in ${ran.length} flows, 0 failed, ${skipped.length} skipped, ` +
		`${outOfScope.length} not implemented (out of scope)`
);

