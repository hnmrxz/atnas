/**
 * The window store — the part of the desktop that CAN be proven here.
 *
 * vitest runs in Node with no DOM (DESKTOP.md §5, last line), so this file tests
 * the MODEL: the descriptor, the instance policy, every operation, the geometry
 * clamp rules and persistence v2. It deliberately makes NO claim about what a
 * window looks like, where focus lands after a click, or draggability — those
 * need the browser gate (`atnas/scripts/smoke-desktop.mjs`), because there is no
 * DOM here to move a pointer over.
 *
 * Two mocks:
 *   `$lib/client` — replaced so this file can capture the session-reset handler
 *   and drive `getSessionGeneration()` without opening a WebSocket.
 *   `$app/navigation` / `$app/state` — `$lib/appRegistry` imports the real route
 *   components (that is the point: windows host the pages, not copies of them),
 *   and the `/files` and `/filesystems` adapters import SvelteKit virtual modules.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
	resets: [] as (() => void)[],
	generation: { value: 0 }
}));

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

vi.mock('$lib/client', () => ({
	getSessionGeneration: () => harness.generation.value,
	registerSessionReset: (reset: () => void) => {
		harness.resets.push(reset);
		return () => {
			const index = harness.resets.indexOf(reset);
			if (index >= 0) harness.resets.splice(index, 1);
		};
	},
	getClient: () => ({ call: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }),
	resetClient: vi.fn()
}));

import {
	DESKTOP_STORAGE_PREFIX,
	desktop,
	desktopStorageKey,
	focusedWindowId,
	highestWindowSeq,
	parsePersistedWindows,
	parseWindowId,
	raise,
	raiseWindow,
	remove,
	removeWindow,
	renumber,
	serializeWindows,
	windowIdFor,
	windowsFor,
	windowIsActive,
	zIndexOf,
	type WindowDescriptor
} from './desktop.svelte';
import { sanitizeInitial } from './components/desktop/context';
import { MIN_WINDOW_SIZE, MOVE_MIN_VISIBLE_W, MOVE_MIN_VISIBLE_BODY, TITLEBAR_HEIGHT, type WindowBounds, type Workspace } from './desktop-geometry';

const WS: Workspace = { left: 0, top: 0, width: 1000, height: 600 };

type WindowList = readonly WindowDescriptor[];

/** A descriptor for the pure-function tests (no store, no storage). */
function win(appId: string, seq = 1, bounds: WindowBounds = { x: 10, y: 10, w: 400, h: 300 }): WindowDescriptor {
	return {
		windowId: windowIdFor(appId, seq),
		appId,
		pageId: appId as WindowDescriptor['pageId'],
		initial: {},
		bounds,
		state: 'open',
		order: 0,
		sessionGeneration: harness.generation.value
	};
}

function list(...entries: WindowDescriptor[]): WindowDescriptor[] {
	return renumber(entries);
}

/** Bottom → top app ids of the open set. */
function openApps(): string[] {
	return desktop.windows.map((entry) => entry.appId);
}

/** Open an app and return the instance id (asserts it opened). */
function open(appId: string, initial?: Record<string, string>): string {
	const windowId = desktop.openWindow(appId, initial);
	expect(windowId, `${appId} did not open`).toBeTruthy();
	return windowId as string;
}

beforeEach(() => {
	// The store is a module singleton: each test starts from a closed, un-hydrated,
	// storage-disabled desktop. Running the session handlers is exactly what
	// `resetClient()` does on logout, and it is the operation that disables
	// persistence for the rest of a tab's life — a plain "close all" would leave it
	// enabled (see the close-all test in the persistence block).
	harness.generation.value = 0;
	for (const reset of [...harness.resets]) reset();
	desktop.setWorkspace(WS);
	localStorage.clear();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('the descriptor (C1)', () => {
	it('an opened window is `dw:<appId>:<seq>` with a dense order and a generation', () => {
		const windowId = open('logs');
		expect(windowId).toMatch(/^dw:logs:\d+$/);
		const [logged] = desktop.windows;
		expect(logged.windowId).toBe(windowId);
		expect(logged.appId).toBe('logs');
		expect(logged.pageId).toBe('logs');
		expect(logged.state).toBe('open');
		expect(logged.order).toBe(0);
		expect(logged.sessionGeneration).toBe(harness.generation.value);
		expect(logged.initial).toEqual({});
	});

	it('windowIdFor / parseWindowId round-trip and reject anything else', () => {
		expect(windowIdFor('files', 7)).toBe('dw:files:7');
		expect(parseWindowId('dw:files:7')).toEqual({ appId: 'files', seq: 7 });
		for (const bad of ['dw:files', 'dw:files:0', 'dw:files:-1', 'dw:files:1.5', 'dw::1', 'files:1', 'dw:files:7:x', 'x'.repeat(4)]) {
			expect(parseWindowId(bad), bad).toBeNull();
		}
	});

	it('seq is monotonic and never reused after a close (C1 invariant 1)', () => {
		const first = open('alerts');
		const second = open('alerts');
		// `alerts` is single-instance, so the second open focuses the first.
		expect(second).toBe(first);
		desktop.closeWindow(first);
		const reopened = open('alerts');
		expect(reopened).not.toBe(first);
		const firstSeq = parseWindowId(first)?.seq ?? 0;
		const reopenedSeq = parseWindowId(reopened)?.seq ?? 0;
		expect(reopenedSeq).toBeGreaterThan(firstSeq);
	});

	it('order is dense 0..n-1 and follows the stack, not the open history', () => {
		open('dashboard');
		open('alerts');
		const logs = open('logs');
		expect(desktop.windows.map((entry) => entry.order)).toEqual([0, 1, 2]);
		desktop.closeWindow(desktop.windows[0].windowId);
		expect(desktop.windows.map((entry) => entry.order)).toEqual([0, 1]);
		desktop.focusWindow(logs);
		expect(desktop.windows.map((entry) => entry.order)).toEqual([0, 1]);
	});
});

describe('stack arithmetic is pure (and is what the renderer paints)', () => {
	it('zIndexOf is the array position and -1 for a closed window', () => {
		const entries = list(win('dashboard', 1), win('alerts', 2), win('logs', 3));
		expect(zIndexOf(entries, 'dw:dashboard:1')).toBe(0);
		expect(zIndexOf(entries, 'dw:alerts:2')).toBe(1);
		expect(zIndexOf(entries, 'dw:logs:3')).toBe(2);
		expect(zIndexOf(entries, 'dw:filesystem:1')).toBe(-1);
	});

	it('raise moves a window to the end without reordering the rest, and renumbers', () => {
		const entries = list(win('dashboard', 1), win('alerts', 2), win('logs', 3));
		const raised = raise(entries, 'dw:dashboard:1');
		expect(raised.map((entry) => entry.appId)).toEqual(['alerts', 'logs', 'dashboard']);
		expect(raised.map((entry) => entry.order)).toEqual([0, 1, 2]);
		// The input is untouched: pure function, no shared mutable array.
		expect(entries.map((entry) => entry.appId)).toEqual(['dashboard', 'alerts', 'logs']);
		// Raising the top window is a no-op that still returns a copy.
		expect(raise(raised, 'dw:dashboard:1').map((entry) => entry.appId)).toEqual([
			'alerts',
			'logs',
			'dashboard'
		]);
		// The R1 names remain the same functions (the components import them).
		expect(raiseWindow).toBe(raise);
	});

	it('remove renumbers the stack; the removed window is gone', () => {
		const entries = list(win('dashboard', 1), win('alerts', 2), win('logs', 3));
		const after = remove(entries, 'dw:alerts:2');
		expect(after.map((entry) => entry.order)).toEqual([0, 1]);
		expect(zIndexOf(after, 'dw:logs:3')).toBe(1);
		expect(zIndexOf(after, 'dw:alerts:2')).toBe(-1);
		expect(removeWindow).toBe(remove);
	});

	it('focus is the top-most non-suspended window, and null when all are suspended', () => {
		expect(focusedWindowId(list(win('dashboard', 1), { ...win('alerts', 2), state: 'minimized' }))).toBe(
			'dw:dashboard:1'
		);
		expect(focusedWindowId([{ ...win('dashboard', 1), state: 'minimized' }])).toBeNull();
		expect(focusedWindowId([])).toBeNull();
		// A maximized window IS focused: it is on screen, just full-size.
		expect(focusedWindowId([{ ...win('dashboard', 1), state: 'maximized' }])).toBe('dw:dashboard:1');
	});

	it('highestWindowSeq finds the maximum instance number of a set', () => {
		expect(highestWindowSeq([])).toBe(0);
		expect(highestWindowSeq(list(win('files', 1), win('files', 9), win('logs', 3)))).toBe(9);
		// A hand-edited id is ignored rather than trusted.
		expect(highestWindowSeq([{ ...win('files', 1), windowId: 'nonsense' }])).toBe(0);
	});

	it('windowsFor counts the instances of one app (multi-instance bookkeeping)', () => {
		expect(windowsFor(list(win('files', 1), win('files', 2), win('logs', 3)), 'files')).toHaveLength(2);
		expect(windowsFor(list(win('files', 1)), 'logs')).toEqual([]);
	});
});

describe('instance policy (C2)', () => {
	it('a single-instance app is focused, not duplicated', () => {
		const first = open('dashboard');
		const second = open('dashboard');
		expect(second).toBe(first);
		expect(openApps()).toEqual(['dashboard']);
		expect(desktop.focusedId).toBe(first);
	});

	it('the registry marks /files multi and everything else single', () => {
		expect(desktop.openWindow('files')).toBeTruthy();
		expect(openApps()).toEqual(['files']);
		// Not a focus: a second open is a second instance.
		const second = open('files');
		expect(openApps()).toEqual(['files', 'files']);
		expect(desktop.windows.map((entry) => entry.windowId)).toEqual([
			desktop.windows[0].windowId,
			second
		]);
		expect(new Set(desktop.windows.map((entry) => entry.windowId)).size).toBe(2);
	});

	it('multi instances keep their own initial parameters', () => {
		const first = desktop.openWindow('files', { path: 'first/appdata' }) as string;
		const second = desktop.openWindow('files', { path: 'second/appdata' }) as string;
		expect(first).not.toBe(second);
		expect(desktop.window(first)?.initial).toEqual({ path: 'first/appdata' });
		expect(desktop.window(second)?.initial).toEqual({ path: 'second/appdata' });
	});

	it('re-opening a single app with different parameters keeps the existing window', () => {
		const first = desktop.openWindow('filesystems', { path: '/fs/tank' }) as string;
		const second = desktop.openWindow('filesystems', { path: '/fs/other' }) as string;
		expect(second).toBe(first);
		// The parameters of the live instance win: swapping a directory underneath
		// the operator would be worse than ignoring the new ones.
		expect(desktop.window(first)?.initial).toEqual({ path: '/fs/tank' });
	});

	it('refuses an app that is not in the registry', () => {
		for (const appId of ['terminal', 'storage', 'snapshots', '../settings', '', 'toString', 'constructor']) {
			expect(desktop.openWindow(appId), appId).toBeNull();
		}
		expect(desktop.windows).toEqual([]);
	});
});

describe('open / close / focus / minimize / restore', () => {
	it('opens on top with a default rectangle inside the workspace', () => {
		open('dashboard');
		open('alerts');
		expect(openApps()).toEqual(['dashboard', 'alerts']);
		expect(desktop.focusedId).toBe(desktop.windows[1].windowId);
		for (const entry of desktop.windows) {
			expect(entry.bounds.w).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.w);
			expect(entry.bounds.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.h);
			expect(entry.bounds.x).toBeGreaterThanOrEqual(WS.left);
			expect(entry.bounds.y).toBeGreaterThanOrEqual(WS.top);
		}
		// Cascaded: the second window is not exactly on the first.
		expect(desktop.windows[1].bounds.x).toBeGreaterThan(desktop.windows[0].bounds.x);
	});

	it('accepts an explicit rectangle and clamps it to the workspace', () => {
		const windowId = desktop.openWindow('logs', undefined, {
			bounds: { x: -10_000, y: -10_000, w: 10, h: 10 }
		}) as string;
		const bounds = desktop.window(windowId)?.bounds as WindowBounds;
		expect(bounds.w).toBe(MIN_WINDOW_SIZE.w);
		expect(bounds.h).toBe(MIN_WINDOW_SIZE.h);
		expect(bounds.y).toBe(WS.top);
	});

	it('closes one window and keeps the others; an unknown id is a no-op', () => {
		open('dashboard');
		open('logs');
		desktop.closeWindow(desktop.windows[0].windowId);
		expect(openApps()).toEqual(['logs']);
		desktop.closeWindow('dw:alerts:99');
		expect(openApps()).toEqual(['logs']);
	});

	it('focus raises the window to the top', () => {
		const dashboard = open('dashboard');
		open('alerts');
		open('logs');
		desktop.focusWindow(dashboard);
		expect(openApps()).toEqual(['alerts', 'logs', 'dashboard']);
		expect(desktop.focusedId).toBe(dashboard);
	});

	it('minimizing suspends without closing, and restoring raises back to the top', () => {
		const dashboard = open('dashboard');
		const alerts = open('alerts');
		desktop.minimizeWindow(alerts);
		// Still open (the taskbar can restore it) but not on screen ...
		expect(openApps()).toEqual(['dashboard', 'alerts']);
		expect(desktop.window(alerts)?.state).toBe('minimized');
		// ... and the suspended window is NOT the active one, which is the flag a
		// hosted page reads before it keeps polling (DESKTOP.md §4.7).
		expect(desktop.isWindowActive(alerts)).toBe(false);
		expect(desktop.isWindowFocused(alerts)).toBe(false);
		expect(desktop.focusedId).toBe(dashboard);

		desktop.restoreWindow(alerts);
		expect(desktop.window(alerts)?.state).toBe('open');
		expect(desktop.focusedId).toBe(alerts);
		expect(desktop.isWindowActive(alerts)).toBe(true);
	});

	it('a closed window is never active, whatever was asked of it', () => {
		const dashboard = open('dashboard');
		desktop.closeWindow(dashboard);
		expect(desktop.isWindowActive(dashboard)).toBe(false);
		expect(desktop.isWindowFocused(dashboard)).toBe(false);
	});

	it('closeAllWindows empties the desktop', () => {
		open('dashboard');
		open('filesystems');
		desktop.closeAllWindows();
		expect(desktop.windows).toEqual([]);
		expect(desktop.focusedId).toBeNull();
	});
});

describe('geometry operations (C3 + C5)', () => {
	it('moveWindow clamps: the title bar stays recoverable and the top edge is inside', () => {
		const windowId = open('logs');
		desktop.moveWindow(windowId, -10_000, -10_000);
		let bounds = desktop.window(windowId)?.bounds as WindowBounds;
		expect(bounds.y).toBe(WS.top);
		expect(bounds.x + bounds.w).toBeGreaterThanOrEqual(96);
		desktop.moveWindow(windowId, 10_000, 10_000);
		bounds = desktop.window(windowId)?.bounds as WindowBounds;
		expect(bounds.x).toBeLessThanOrEqual(WS.left + WS.width - 96);
		expect(bounds.y).toBeLessThanOrEqual(WS.top + WS.height - 32);
	});

	it('resizeWindow enforces the 320x200 minimum', () => {
		const windowId = open('logs');
		desktop.resizeWindow(windowId, 5, 5);
		expect(desktop.window(windowId)?.bounds).toMatchObject(MIN_WINDOW_SIZE);
	});

	it('maximizeWindow keeps the restore rectangle; restoreSize returns to it', () => {
		const windowId = open('logs');
		const before = { ...(desktop.window(windowId)?.bounds as WindowBounds) };
		desktop.maximizeWindow(windowId);
		expect(desktop.window(windowId)?.state).toBe('maximized');
		// C1: `bounds` is the restore rectangle and survives the maximize.
		expect(desktop.window(windowId)?.bounds).toEqual(before);
		expect(desktop.maximizedBounds(windowId)).toEqual({
			x: WS.left,
			y: WS.top,
			w: WS.width,
			h: WS.height
		});
		desktop.restoreSize(windowId);
		expect(desktop.window(windowId)?.state).toBe('open');
		expect(desktop.window(windowId)?.bounds).toEqual(before);
	});

	it('restoreSize is a no-op on a window that is not maximized', () => {
		const windowId = open('logs');
		const before = { ...(desktop.window(windowId)?.bounds as WindowBounds) };
		desktop.restoreSize(windowId);
		expect(desktop.window(windowId)?.state).toBe('open');
		expect(desktop.window(windowId)?.bounds).toEqual(before);
	});

	it('snapWindow tiles to a half and keeps the window open (not maximized)', () => {
		const windowId = open('logs');
		desktop.snapWindow(windowId, 'left');
		let bounds = desktop.window(windowId)?.bounds as WindowBounds;
		expect(bounds).toEqual({ x: 0, y: 0, w: WS.width / 2, h: WS.height });
		expect(desktop.window(windowId)?.state).toBe('open');

		desktop.snapWindow(windowId, 'right');
		bounds = desktop.window(windowId)?.bounds as WindowBounds;
		expect(bounds.x).toBe(WS.width / 2);
		expect(bounds.x + bounds.w).toBe(WS.width);

		desktop.snapWindow(windowId, 'maximize');
		expect(desktop.window(windowId)?.state).toBe('maximized');
	});

	it('shrinking the workspace re-clamps every window (C5)', () => {
		const first = open('logs');
		const second = open('alerts');
		desktop.moveWindow(first, 900, 500);
		desktop.resizeWindow(first, 800, 500);
		desktop.setWorkspace({ left: 0, top: 0, width: 480, height: 320 });
		for (const windowId of [first, second]) {
			const bounds = desktop.window(windowId)?.bounds as WindowBounds;
			expect(bounds.w, windowId).toBeLessThanOrEqual(480);
			expect(bounds.h, windowId).toBeLessThanOrEqual(320);
			expect(bounds.y, windowId).toBeGreaterThanOrEqual(0);
			expect(bounds.x + bounds.w, windowId).toBeGreaterThanOrEqual(96);
		}
	});

	it('setWindowTitle stores an override that is not in the descriptor whitelist', () => {
		const windowId = open('logs');
		desktop.setWindowTitle(windowId, '  tank — journal  ');
		expect(desktop.window(windowId)?.title).toBe('tank — journal');
		// Empty clears it; the catalog title comes back.
		desktop.setWindowTitle(windowId, '   ');
		expect(desktop.window(windowId)?.title).toBeUndefined();
	});
});

describe('persistence v2 (C6)', () => {
	it('stores the v2 key under the nasty:* namespace, per owner', () => {
		expect(desktopStorageKey(null)).toBe('nasty:desktop_windows:v2');
		expect(desktopStorageKey(null)).toBe(DESKTOP_STORAGE_PREFIX);
		expect(desktopStorageKey('admin')).toBe('nasty:desktop_windows:v2:admin');
		expect(DESKTOP_STORAGE_PREFIX.startsWith('nasty:')).toBe(true);
	});

	it('writes exactly the seven whitelisted fields, in stack order', () => {
		desktop.hydrate({ allowed: () => true });
		open('dashboard');
		open('alerts');
		desktop.focusWindow(desktop.windows[0].windowId);
		const raw = localStorage.getItem(desktopStorageKey(null)) as string;
		const parsed = JSON.parse(raw);
		expect(parsed.map((entry: { appId: string }) => entry.appId)).toEqual(['alerts', 'dashboard']);
		for (const entry of parsed) {
			expect(Object.keys(entry).sort()).toEqual(
				['appId', 'bounds', 'initial', 'order', 'pageId', 'state', 'windowId'].sort()
			);
			expect(entry.sessionGeneration).toBeUndefined();
			expect(entry.title).toBeUndefined();
		}
		expect(parsed.map((entry: { order: number }) => entry.order)).toEqual([0, 1]);
	});

	it('serializeWindows drops sessionGeneration, the title and non-whitelisted parameters', () => {
		const raw = serializeWindows([
			{
				...win('files', 3),
				state: 'maximized',
				initial: { path: 'first/appdata', token: 'secret' } as never,
				title: 'private'
			}
		]);
		const [entry] = JSON.parse(raw);
		expect(entry.sessionGeneration).toBeUndefined();
		expect(entry.title).toBeUndefined();
		expect(entry.initial).toEqual({ path: 'first/appdata' });
		// C6: only whitelisted `initial` keys survive, and the bounds are integers.
		expect(sanitizeInitial({ ...entry.initial, token: 'x' } as never)).toEqual({ path: 'first/appdata' });
		expect(entry.bounds).toEqual({ x: 10, y: 10, w: 400, h: 300 });
	});

	it('round-trips the open set, the geometry and the instance ids through storage', () => {
		desktop.hydrate({ allowed: () => true });
		const dashboard = open('dashboard');
		const filesA = desktop.openWindow('files', { path: 'a' }) as string;
		const filesB = desktop.openWindow('files', { path: 'b' }) as string;
		desktop.moveWindow(filesA, 120, 80);
		desktop.resizeWindow(filesA, 500, 360);
		desktop.maximizeWindow(filesB);
		const before = desktop.windows.map((entry) => ({
			windowId: entry.windowId,
			appId: entry.appId,
			initial: entry.initial,
			bounds: entry.bounds,
			state: entry.state
		}));
		const stored = localStorage.getItem(desktopStorageKey(null)) as string;

		// Simulate a page reload: fresh store state (a session teardown, which is
		// what disables persistence and un-hydrates the store), then the same
		// storage.
		for (const reset of [...harness.resets]) reset();
		localStorage.setItem(desktopStorageKey(null), stored);
		desktop.hydrate({ allowed: () => true });

		expect(
			desktop.windows.map((entry) => ({
				windowId: entry.windowId,
				appId: entry.appId,
				initial: entry.initial,
				bounds: entry.bounds,
				state: entry.state
			}))
		).toEqual(before);
		expect(desktop.focusedId).toBe(filesB);
		// The restored ids keep their seq, and a NEW window may not collide with one.
		expect(before.map((entry) => entry.windowId)).toEqual(
			desktop.windows.map((entry) => entry.windowId)
		);
		const fresh = open('files');
		expect(before.map((entry) => entry.windowId)).not.toContain(fresh);
		expect(dashboard).toBeTruthy();
	});

	it('does not write before hydration (the SSR frame must not clobber the set)', () => {
		desktop.openWindow('dashboard');
		expect(localStorage.getItem(desktopStorageKey(null))).toBeNull();
	});

	it('the taskbar close-all empties the set but keeps persistence working', () => {
		// The browser gate's `logout-clears` flow opens windows AFTER a close-all and
		// asserts the set is persisted again: a "close all" that also disabled
		// persistence would make every following window invisible to C6.
		desktop.hydrate({ allowed: () => true });
		open('dashboard');
		desktop.closeAllWindows();
		expect(desktop.windows).toEqual([]);
		expect(localStorage.getItem(desktopStorageKey(null))).toBeNull();

		open('alerts');
		const raw = localStorage.getItem(desktopStorageKey(null)) as string;
		expect(raw).not.toBeNull();
		expect(JSON.parse(raw)).toHaveLength(1);
		expect(JSON.parse(raw)[0].appId).toBe('alerts');
	});

	it('re-authorizes every window on load and drops the refused ones', () => {
		const raw = JSON.stringify([
			{ windowId: 'dw:dashboard:1', appId: 'dashboard', pageId: 'dashboard', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 0 },
			{ windowId: 'dw:logs:2', appId: 'logs', pageId: 'logs', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 1 }
		]);
		const restored = parsePersistedWindows(raw, (pageId) => pageId !== 'logs');
		expect(restored.map((entry) => entry.appId)).toEqual(['dashboard']);
		expect(restored[0].order).toBe(0);
	});

	it('drops a window entirely when any field fails validation', () => {
		const good = {
			windowId: 'dw:files:1',
			appId: 'files',
			pageId: 'files',
			initial: {},
			bounds: { x: 0, y: 0, w: 400, h: 300 },
			state: 'open',
			order: 0
		};
		const cases: [string, unknown][] = [
			['unknown app', { ...good, appId: 'settings', windowId: 'dw:settings:1' }],
			['page/app mismatch', { ...good, pageId: 'logs' }],
			['malformed window id', { ...good, windowId: 'dw:files' }],
			['window id for another app', { ...good, windowId: 'dw:logs:1' }],
			['seq zero', { ...good, windowId: 'dw:files:0' }],
			['bounds too small', { ...good, bounds: { x: 0, y: 0, w: 10, h: 10 } }],
			['bounds not numbers', { ...good, bounds: { x: '0', y: 0, w: 400, h: 300 } }],
			['unknown state', { ...good, state: 'closed' }],
			['not an object', null],
			['a bare string', 'dw:files:1']
		];
		for (const [label, entry] of cases) {
			expect(parsePersistedWindows(JSON.stringify([entry]), () => true), label).toEqual([]);
		}
	});

	it('repairs duplicated orders and duplicate ids instead of guessing', () => {
		const raw = JSON.stringify([
			{ windowId: 'dw:files:1', appId: 'files', pageId: 'files', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 5 },
			{ windowId: 'dw:files:2', appId: 'files', pageId: 'files', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 5 },
			// The same id twice: the second is dropped, not merged.
			{ windowId: 'dw:logs:3', appId: 'logs', pageId: 'logs', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 1 },
			{ windowId: 'dw:logs:3', appId: 'logs', pageId: 'logs', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 1 },
			// A non-numeric order falls back to the stored position.
			{ windowId: 'dw:alerts:4', appId: 'alerts', pageId: 'alerts', initial: {}, bounds: { x: 0, y: 0, w: 400, h: 300 }, state: 'open', order: 'first' }
		]);
		const restored = parsePersistedWindows(raw, () => true);
		expect(restored.map((entry) => entry.windowId)).toEqual([
			'dw:logs:3',
			'dw:alerts:4',
			'dw:files:1',
			'dw:files:2'
		]);
		expect(restored.map((entry) => entry.order)).toEqual([0, 1, 2, 3]);
	});

	it('stamps the CURRENT generation on load and clamps restored bounds', () => {
		const raw = JSON.stringify([
			{ windowId: 'dw:files:1', appId: 'files', pageId: 'files', initial: {}, bounds: { x: -10_000, y: -10_000, w: 400, h: 300 }, state: 'open', order: 0 }
		]);
		harness.generation.value = 42;
		for (const reset of [...harness.resets]) reset();
		localStorage.setItem(desktopStorageKey(null), raw);
		desktop.hydrate({ allowed: () => true });
		expect(desktop.windows[0].sessionGeneration).toBe(42);
		const bounds = desktop.windows[0].bounds;
		expect(bounds.y).toBe(WS.top);
		expect(bounds.x + bounds.w).toBeGreaterThanOrEqual(96);
		expect(desktop.isWindowActive(desktop.windows[0].windowId)).toBe(true);
	});

	it('never restores junk, unparseable JSON or a non-array payload', () => {
		expect(parsePersistedWindows('not json', () => true)).toEqual([]);
		expect(parsePersistedWindows('{"windowId":"dw:files:1"}', () => true)).toEqual([]);
		expect(parsePersistedWindows('null', () => true)).toEqual([]);
		expect(parsePersistedWindows(null, () => true)).toEqual([]);
	});
});

describe('session ownership (DESKTOP.md §4.2)', () => {
	it('joins the shell session-reset set', () => {
		// More than one registration is expected and is itself evidence that the
		// registry imports the REAL pages: each route component brings its own
		// `registerSessionReset` callers (toast, confirm, unlock-fs, ...). The store
		// adds its own; the reset test below runs them all exactly as
		// `resetClient()` does.
		expect(harness.resets.length).toBeGreaterThanOrEqual(1);
	});

	it('a session reset empties the store and deletes the persisted set', () => {
		desktop.hydrate({ allowed: () => true });
		open('dashboard');
		open('logs');
		expect(localStorage.getItem(desktopStorageKey(null))).not.toBeNull();

		// What `resetClient()` does on logout / 401.
		harness.generation.value += 1;
		for (const reset of [...harness.resets]) reset();

		expect(desktop.windows).toEqual([]);
		expect(desktop.focusedId).toBeNull();
		// The next sign-in in this browser must not inherit the previous admin's
		// windows, so the key goes too.
		expect(localStorage.getItem(desktopStorageKey(null))).toBeNull();
	});

	it('a window opened in a previous generation is not active', () => {
		desktop.hydrate({ allowed: () => true });
		const dashboard = open('dashboard');
		expect(desktop.isWindowActive(dashboard)).toBe(true);
		// Even if a reset handler were skipped, the generation stamp keeps a stale
		// window from being treated as live.
		harness.generation.value += 1;
		expect(desktop.isWindowActive(dashboard)).toBe(false);
		expect(windowIsActive(desktop.windows, dashboard)).toBe(false);
	});
});


describe('R57 — the dragged-window clamp is reachable through the store', () => {
	it('a move can hang over the right/bottom edge; the left edge (traffic lights) stays inside', () => {
		const id = open('logs');
		desktop.moveWindow(id, 10_000, 10_000);
		let b = desktop.window(id)?.bounds as WindowBounds;
		expect(b.x).toBe(WS.left + WS.width - MOVE_MIN_VISIBLE_W);
		expect(b.y).toBe(WS.top + WS.height - TITLEBAR_HEIGHT - MOVE_MIN_VISIBLE_BODY);
		desktop.moveWindow(id, -10_000, -10_000);
		b = desktop.window(id)?.bounds as WindowBounds;
		expect(b.x).toBe(WS.left);
		expect(b.y).toBe(WS.top);
	});
	it('a workspace shrink pulls a hanging window fully back inside (documented)', () => {
		const id = open('logs');
		desktop.moveWindow(id, 10_000, 10_000);
		desktop.setWorkspace({ ...WS, width: WS.width - 100, height: WS.height - 80 });
		const b = desktop.window(id)?.bounds as WindowBounds;
		expect(b.x + b.w).toBeLessThanOrEqual(WS.width - 100);
		expect(b.y + b.h).toBeLessThanOrEqual(WS.height - 80);
	});
});
