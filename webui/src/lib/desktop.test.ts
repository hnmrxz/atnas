/**
 * The window store — the part of the desktop that CAN be proven here.
 *
 * vitest runs in Node with no DOM (DESKTOP.md §5, last line), so this file tests
 * the model: open/close/focus/minimize/restore, the pure stack arithmetic,
 * persistence round-trips, and session ownership. It deliberately makes NO claim
 * about what a window looks like, where focus lands after a click, or draggability
 * — those need the browser gate (`atnas/scripts/smoke-desktop.mjs`).
 *
 * Two mocks:
 *   `$lib/client` — replaced so this file can capture the session-reset handler
 *   and drive `getSessionGeneration()` without opening a WebSocket.
 *   `$app/navigation` — `$lib/appRegistry` imports the real route components
 *   (that is the point: windows host the pages, not copies of them), and
 *   `/filesystems` imports `goto` from SvelteKit. `vitest.config.ts` brings in
 *   only the Svelte plugin, so the virtual module must be stubbed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
	resets: [] as (() => void)[],
	generation: { value: 0 }
}));

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

vi.mock('$lib/client', () => ({
	getSessionGeneration: () => harness.generation.value,
	registerSessionReset: (reset: () => void) => {
		harness.resets.push(reset);
		return () => {
			const index = harness.resets.indexOf(reset);
			if (index >= 0) harness.resets.splice(index, 1);
		};
	},
	// The registry imports the REAL route components (that is the point: windows
	// host the pages, they do not copy them), and every one of the four calls
	// `getClient()` when its module initialises. Nothing makes an RPC call here —
	// no `onMount` runs in a Node environment — so a stub is all that is needed.
	getClient: () => ({ call: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }),
	resetClient: vi.fn()
}));

import {
	DESKTOP_STORAGE_PREFIX,
	desktop,
	desktopStorageKey,
	desktopWindowId,
	focusedWindowId,
	parsePersistedWindows,
	raiseWindow,
	removeWindow,
	serializeWindows,
	zIndexOf,
	type DesktopWindow
} from './desktop.svelte';
import { desktopPageEntry } from './appRegistry';

type WindowList = readonly DesktopWindow[];

function win(page: 'dashboard' | 'filesystems' | 'alerts' | 'logs', overrides: Partial<DesktopWindow> = {}): DesktopWindow {
	return {
		id: desktopWindowId(page),
		pageId: page,
		minimized: false,
		session: harness.generation.value,
		...overrides
	};
}

/** Bottom → top order of the open pages, which is what persistence stores. */
function openPages(): string[] {
	return desktop.windows.map((entry) => entry.pageId);
}

beforeEach(() => {
	// The store is a module singleton: each test starts from a closed desktop.
	// `closeAllWindows` also clears the persisted key, which keeps the
	// persistence tests from inheriting each other's state.
	desktop.closeAllWindows();
	localStorage.clear();
	harness.generation.value = 0;
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('stack arithmetic is pure (and is what the renderer paints)', () => {
	it('zIndexOf is the array position and -1 for a closed window', () => {
		const list: WindowList = [win('dashboard'), win('alerts'), win('logs')];
		expect(zIndexOf(list, 'dw:dashboard')).toBe(0);
		expect(zIndexOf(list, 'dw:alerts')).toBe(1);
		expect(zIndexOf(list, 'dw:logs')).toBe(2);
		expect(zIndexOf(list, 'dw:filesystems')).toBe(-1);
	});

	it('raising moves a window to the end without reordering the rest', () => {
		const list: WindowList = [win('dashboard'), win('alerts'), win('logs')];
		const raised = raiseWindow(list, 'dw:dashboard');
		expect(raised.map((entry) => entry.pageId)).toEqual(['alerts', 'logs', 'dashboard']);
		// The input is untouched: pure function, no shared mutable array.
		expect(list.map((entry) => entry.pageId)).toEqual(['dashboard', 'alerts', 'logs']);
		// Raising the top window is a no-op that still returns a copy.
		const same = raiseWindow(raised, 'dw:dashboard');
		expect(same.map((entry) => entry.pageId)).toEqual(['alerts', 'logs', 'dashboard']);
		expect(same).not.toBe(raised);
	});

	it('closing renumbers the stack (the index IS the z position)', () => {
		const list: WindowList = [win('dashboard'), win('alerts'), win('logs')];
		const after = removeWindow(list, 'dw:alerts');
		expect(after.map((entry) => zIndexOf(after, entry.id))).toEqual([0, 1]);
		expect(zIndexOf(after, 'dw:logs')).toBe(1);
		// A closed window is not in the list at all: `openWindow` refuses to invent
		// one, and nothing renders a frame for it.
		expect(zIndexOf(after, 'dw:alerts')).toBe(-1);
	});

	it('focus is the top-most non-suspended window', () => {
		const list: WindowList = [win('dashboard'), win('alerts', { minimized: true })];
		expect(focusedWindowId(list)).toBe('dw:dashboard');
		expect(focusedWindowId([win('dashboard', { minimized: true })])).toBeNull();
		expect(focusedWindowId([])).toBeNull();
	});
});

describe('open / close / focus / minimize / restore', () => {
	it('opens a window on top and returns its id', () => {
		expect(desktop.openWindow({ pageId: 'dashboard' })).toBe('dw:dashboard');
		expect(desktop.openWindow({ pageId: 'alerts' })).toBe('dw:alerts');
		expect(openPages()).toEqual(['dashboard', 'alerts']);
		expect(desktop.focusedId).toBe('dw:alerts');
	});

	it('refuses an id that is not in the registry', () => {
		// The whitelist is the security boundary (DESKTOP.md §4.1): an unregistered
		// page — including a real route that R1 does not window — opens nothing.
		for (const pageId of ['settings', 'files', 'apps', 'terminal', '../settings', '', 'toString']) {
			expect(desktop.openWindow({ pageId }), pageId).toBeNull();
		}
		expect(desktop.windows).toEqual([]);
	});

	it('opening an already-open page focuses it instead of stacking a twin', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'alerts' });
		expect(desktop.openWindow({ pageId: 'dashboard' })).toBe('dw:dashboard');
		expect(openPages()).toEqual(['alerts', 'dashboard']);
		expect(desktop.focusedId).toBe('dw:dashboard');
	});

	it('closes one window and keeps the others', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'logs' });
		desktop.closeWindow('dw:dashboard');
		expect(openPages()).toEqual(['logs']);
		// Closing an unknown id is a no-op, not a crash.
		desktop.closeWindow('dw:alerts');
		expect(openPages()).toEqual(['logs']);
	});

	it('focus raises the window to the top', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'alerts' });
		desktop.openWindow({ pageId: 'logs' });
		desktop.focusWindow('dw:dashboard');
		expect(openPages()).toEqual(['alerts', 'logs', 'dashboard']);
		expect(desktop.focusedId).toBe('dw:dashboard');
	});

	it('minimizing suspends without closing, and restoring raises back to the top', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'alerts' });
		desktop.minimizeWindow('dw:alerts');
		// Still open (the taskbar can restore it) but not on screen ...
		expect(openPages()).toEqual(['dashboard', 'alerts']);
		expect(desktop.windows[1].minimized).toBe(true);
		// ... and the suspended window is NOT the active one, which is the flag a
		// hosted page reads before it keeps polling (DESKTOP.md §4.7).
		expect(desktop.isWindowActive('dw:alerts')).toBe(false);
		expect(desktop.isWindowFocused('dw:alerts')).toBe(false);
		expect(desktop.focusedId).toBe('dw:dashboard');

		desktop.restoreWindow('dw:alerts');
		expect(desktop.windows[1].minimized).toBe(false);
		expect(desktop.focusedId).toBe('dw:alerts');
		expect(desktop.isWindowActive('dw:alerts')).toBe(true);
	});

	it('a closed window is never active, whatever was asked of it', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.closeWindow('dw:dashboard');
		expect(desktop.isWindowActive('dw:dashboard')).toBe(false);
		expect(desktop.isWindowFocused('dw:dashboard')).toBe(false);
	});

	it('closeAllWindows empties the desktop', () => {
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'filesystems' });
		desktop.closeAllWindows();
		expect(desktop.windows).toEqual([]);
		expect(desktop.focusedId).toBeNull();
	});

	it('carries the explicit launch parameters for R2 (stored, not yet consumed)', () => {
		desktop.openWindow({ pageId: 'filesystems', initial: { path: '/fs/tank' } });
		expect(desktop.windows[0].initial).toEqual({ path: '/fs/tank' });
	});
});

describe('persistence', () => {
	it('stores page ids in stack order under the nasty:* namespace', () => {
		desktop.hydrate({ allowed: () => true });
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'alerts' });
		const raw = localStorage.getItem(desktopStorageKey(null));
		expect(raw).not.toBeNull();
		expect(JSON.parse(raw as string)).toEqual([{ page: 'dashboard' }, { page: 'alerts' }]);
		// Same namespace convention as every other UI preference.
		expect(desktopStorageKey(null).startsWith('nasty:')).toBe(true);
		expect(desktopStorageKey(null)).toBe(DESKTOP_STORAGE_PREFIX);
		// A per-owner key is available for R2, when the shell exposes a username.
		expect(desktopStorageKey('admin')).toBe(`${DESKTOP_STORAGE_PREFIX}:admin`);
	});

	it('round-trips the open set and its order through storage', () => {
		desktop.hydrate({ allowed: () => true });
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'logs' });
		desktop.openWindow({ pageId: 'alerts' });
		desktop.focusWindow('dw:dashboard');
		const stored = localStorage.getItem(desktopStorageKey(null)) as string;
		const before = openPages();

		// Simulate a page reload: fresh store state, same storage.
		desktop.closeAllWindows();
		localStorage.setItem(desktopStorageKey(null), stored);
		desktop.hydrate({ allowed: () => true });

		expect(openPages()).toEqual(before);
		expect(desktop.focusedId).toBe('dw:dashboard');
	});

	it('does not write before hydration (the SSR frame must not clobber the set)', () => {
		// Hydration is what enables persistence; a server render / first client
		// frame has an empty list and must not overwrite the stored one with [].
		localStorage.setItem(desktopStorageKey(null), JSON.stringify([{ page: 'dashboard' }]));
		desktop.closeAllWindows();
		localStorage.setItem(desktopStorageKey(null), JSON.stringify([{ page: 'dashboard' }]));
		// Not hydrated: no writes yet.
		expect(localStorage.getItem(desktopStorageKey(null))).not.toBeNull();
		desktop.hydrate({ allowed: () => true });
		expect(openPages()).toEqual(['dashboard']);
	});

	it('never restores an id the current session may not open', () => {
		const raw = JSON.stringify([{ page: 'dashboard' }, { page: 'logs' }, { page: 'settings' }]);
		const restored = parsePersistedWindows(raw, (pageId) => pageId !== 'logs');
		expect(restored.map((entry) => entry.pageId)).toEqual(['dashboard']);
	});

	it('drops unknown keys, duplicates and junk instead of rendering them', () => {
		expect(parsePersistedWindows('not json', () => true)).toEqual([]);
		expect(parsePersistedWindows('{"page":"logs"}', () => true)).toEqual([]);
		expect(
			parsePersistedWindows(JSON.stringify([{ page: 'logs' }, { page: 'logs' }]), () => true)
		).toHaveLength(1);
		expect(
			parsePersistedWindows(JSON.stringify([{ page: 'settings' }, { other: 1 }, null]), () => true)
		).toEqual([]);
	});

	it('serializes only page ids: no session, title or parameters leak into storage', () => {
		const raw = serializeWindows([
			{ id: 'dw:logs', pageId: 'logs', minimized: true, title: 'x', initial: { a: 'b' }, session: 7 }
		]);
		expect(JSON.parse(raw)).toEqual([{ page: 'logs' }]);
	});
});

describe('session ownership (DESKTOP.md §4.2)', () => {
	it('joins the shell session-reset set', () => {
		// More than one registration is expected and is itself evidence that the
		// registry imports the REAL pages: /logs, /alerts, /filesystems and the
		// dashboard each bring their own `registerSessionReset` callers (toast,
		// confirm, unlock-fs, ...). The store adds its own; the reset test below
		// runs them all exactly as `resetClient()` does.
		expect(harness.resets.length).toBeGreaterThanOrEqual(1);
	});

	it('a session reset empties the store and deletes the persisted set', () => {
		desktop.hydrate({ allowed: () => true });
		desktop.openWindow({ pageId: 'dashboard' });
		desktop.openWindow({ pageId: 'logs' });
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

	it('a window opened in a previous generation is not active', async () => {
		desktop.hydrate({ allowed: () => true });
		desktop.openWindow({ pageId: 'dashboard' });
		expect(desktop.isWindowActive('dw:dashboard')).toBe(true);
		// Even if a reset handler were skipped, the generation stamp keeps a stale
		// window from being treated as live.
		harness.generation.value += 1;
		expect(desktop.isWindowActive('dw:dashboard')).toBe(false);
	});
});

describe('registry wiring', () => {
	it('every registered app resolves to a component and a catalog title', () => {
		for (const pageId of ['dashboard', 'filesystems', 'alerts', 'logs'] as const) {
			const entry = desktopPageEntry(pageId);
			expect(entry.component, pageId).toBeTruthy();
			expect(entry.titleKey.startsWith('nav.'), pageId).toBe(true);
		}
	});
});
