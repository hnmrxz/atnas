/**
 * Desktop window manager — the model, the pure stack arithmetic and the store.
 *
 * DESKTOP.md R2 is where "a window is a page mounted in a frame" becomes "a
 * window is an instance with geometry, a stack position and its own parameters".
 * Everything that can be decided without a browser lives here, because vitest
 * runs in Node with no DOM:
 *
 *   - the descriptor (C1), including the never-reused `dw:<appId>:<seq>` id;
 *   - the instance policy (C2) — `multi` apps open a new instance per call,
 *     `single` apps focus the existing one;
 *   - the operations (C3) — open/close/focus/minimize/restore/maximize/
 *     restoreSize/move/resize/snap — with the geometry from
 *     `desktop-geometry.ts` applied on every one of them;
 *   - persistence v2 (C6), which stores only whitelisted data and re-authorizes
 *     every window on load.
 *
 * What this module still CANNOT prove, and the browser gate must: that a drag
 * delivers pointer events, that the frame is rAF-throttled, that a title-bar drag
 * does not scroll the page, and that focus lands where the click was. There is no
 * DOM here to move.
 *
 * Design decisions worth knowing before reading the code:
 *
 *  - **Order IS the stack.** The array is kept bottom→top and `order` is its
 *    index (0..n-1, dense — C1's invariant 3). "Raise" moves a window to the end
 *    and renumbers; the renderer paints in list order inside one z layer
 *    (`Z.window`), so the last sibling is the one on screen. `zIndexOf()` is a
 *    pure function of the list, so the frame never invents its own stacking.
 *
 *  - **`windowId` is an instance id, not a page id.** `dw:<appId>:<seq>`, with a
 *    monotonic seq that is never reused (C1 invariant 1). Two `/files` windows
 *    are two different ids; that is what makes multi-instance persistence safe.
 *    Persisted ids are kept on restore, and the store advances its counter past
 *    the highest restored seq so a new window can never collide with a restored
 *    one.
 *
 *  - **Minimize = suspend, not hide** (DESKTOP.md §4.7, BLOCKER). A minimized
 *    window stays in the list (so the taskbar can restore it) but the renderer
 *    UNMOUNTS it, which runs the hosted page's `onDestroy` and clears its
 *    timers/sockets. `isWindowActive(id)` is the flag a page may read to decide
 *    whether it is allowed to keep polling.
 *
 *  - **Maximizing keeps the restore rectangle** (C1: "bounds ... maximized 时保留
 *    ​以便还原"). `maximizeWindow` only changes `state`; `restoreSize` changes it
 *    back. One consequence, documented because it is a real trade-off: minimizing
 *    a maximized window and restoring it from the taskbar returns it to its
 *    pre-maximize size, because C1's three states cannot express
 *    "minimized AND maximized".
 *
 *  - **Session ownership** (DESKTOP.md §4.2, BLOCKER). `registerSessionReset`
 *    empties the list AND deletes the persisted set, so a logout / 401 leaves no
 *    administrator interface on screen and no rebuild of it on the next login in
 *    the same tab. Each window also carries the `getSessionGeneration()` it was
 *    opened in, so a stale window can never become "active" again even if a reset
 *    handler were skipped.
 *
 *  - **Persistence is per owner and re-validated** (C6). Only
 *    `{windowId, appId, pageId, initial, bounds, state, order}` is stored, with
 *    `initial` reduced to the whitelist by `sanitizeInitial`; `sessionGeneration`
 *    and the view-supplied `title` never reach storage. On load, every window goes
 *    back through `canOpenDesktopPage` (bound to the current role by the caller),
 *    then the bounds are clamped and `order` is repaired. A window that fails any
 *    check is DROPPED — never repaired by guessing.
 *
 *  - **Persistence is written on purpose, not on every animation frame.** The
 *    move/resize operations accept `{ persist: false }` so the frame can update
 *    the rectangle per rAF during a drag and write once on `pointerup` (C5).
 */

import {
	clampBounds,
	clampMoveBounds,
	defaultBounds,
	isWindowBounds,
	isWindowState,
	maximize,
	snap,
	type SnapEdge,
	type WindowBounds,
	type WindowState,
	type Workspace
} from './desktop-geometry';
import { desktopPageEntry, isDesktopPageId, type DesktopPageId } from './appRegistry';
import { sanitizeInitial, type AppInitial } from './components/desktop/context';
import { getSessionGeneration, registerSessionReset } from './client';

export type {
	ResizeHandle,
	SnapEdge,
	WindowBounds,
	WindowState,
	Workspace
} from './desktop-geometry';

/**
 * One window (C1). `DesktopWindow` is the legacy alias R1 used and the components
 * still import; it is the same object, not a second shape.
 */
export interface WindowDescriptor {
	/** Unique and stable: `dw:<appId>:<seq>`. Never reused (C1 invariant 1). */
	windowId: string;
	/** The registry key. `pageId` is derived from it, never the other way round. */
	appId: string;
	/** The authorization key (`canOpenPage` uses this). */
	pageId: DesktopPageId;
	/** Explicit, serializable launch parameters. Whitelisted by `sanitizeInitial`. */
	initial: AppInitial;
	/** The restore rectangle, in workspace coordinates. Kept while maximized. */
	bounds: WindowBounds;
	state: WindowState;
	/** Dense stack index, 0 at the bottom; equals the array position. */
	order: number;
	/** `getSessionGeneration()` at open time. Never persisted (C1 invariant 4). */
	sessionGeneration: number;
	/**
	 * A view-supplied title override (`ctx.setTitle`). NOT part of C1's persisted
	 * set: it is never written to storage, so a stale directory name cannot come
	 * back for a different session.
	 */
	title?: string;
}

/** R1's name for the same descriptor (the components import this one). */
export type DesktopWindow = WindowDescriptor;

/** Options for `openWindow`. Geometry/title are cosmetic; the id and page are not. */
export interface OpenWindowOptions {
	/** Explicit starting rectangle (already in workspace coordinates). */
	bounds?: WindowBounds;
	/** Title override for the first render (a view may change it later). */
	title?: string;
}

/** `{ persist }` lets a drag update the model without hammering localStorage. */
export interface WindowMutationOptions {
	persist?: boolean;
}

/** The storage key prefix. Namespaced like the other `atnas:*` UI preferences. */
export const DESKTOP_STORAGE_PREFIX = 'atnas:desktop_windows:v2';

/**
 * Persistence key for one owner.
 *
 * The desktop has no username in its navigation context, so the page passes
 * `null` and the two accounts that can share a browser are kept apart by
 * `registerSessionReset` clearing both the state and the key on logout. Passing an
 * owner namespaces the set per account as well (C6 allows both).
 */
export function desktopStorageKey(owner: string | null = null): string {
	return owner ? `${DESKTOP_STORAGE_PREFIX}:${owner}` : DESKTOP_STORAGE_PREFIX;
}

/** The instance id format from C1. */
export function windowIdFor(appId: string, seq: number): string {
	return `dw:${appId}:${seq}`;
}

/** Parse an instance id. Null for anything that is not `dw:<appId>:<seq>`. */
export function parseWindowId(windowId: string): { appId: string; seq: number } | null {
	const match = /^dw:([a-z][a-z0-9-]*):([1-9][0-9]*)$/.exec(windowId);
	if (!match) return null;
	const seq = Number(match[2]);
	if (!Number.isSafeInteger(seq)) return null;
	return { appId: match[1], seq };
}

/** The highest seq in a window list, for advancing the never-reuse counter. */
export function highestWindowSeq(windows: readonly WindowDescriptor[]): number {
	let highest = 0;
	for (const win of windows) {
		const parsed = parseWindowId(win.windowId);
		if (parsed && parsed.seq > highest) highest = parsed.seq;
	}
	return highest;
}

/** Position in the stack, bottom = 0. -1 when the window is not open. */
export function zIndexOf(windows: readonly WindowDescriptor[], windowId: string): number {
	return windows.findIndex((win) => win.windowId === windowId);
}

/**
 * The id of the top-most window that is not suspended, or null.
 *
 * A minimized window is still in the list but cannot be "the focused one": the
 * taskbar is what un-suspends it.
 */
export function focusedWindowId(windows: readonly WindowDescriptor[]): string | null {
	for (let index = windows.length - 1; index >= 0; index -= 1) {
		if (windows[index].state !== 'minimized') return windows[index].windowId;
	}
	return null;
}

/** Renumber `order` to the array position (C1 invariant 3: dense 0..n-1). */
export function renumber(windows: readonly WindowDescriptor[]): WindowDescriptor[] {
	return windows.map((win, index) => (win.order === index ? win : { ...win, order: index }));
}

/**
 * Every open instance of one app.
 *
 * This is what makes the instance policy observable: `windowsFor(...).length` is
 * the number of `/files` windows, and `openWindow` uses the same lookup to decide
 * whether a `single` app already has one.
 */
export function windowsFor(
	windows: readonly WindowDescriptor[],
	appId: string
): WindowDescriptor[] {
	return windows.filter((win) => win.appId === appId);
}

/** Raise to the top of the stack. Pure: a missing id returns an equal copy. */
export function raise(
	windows: readonly WindowDescriptor[],
	windowId: string
): WindowDescriptor[] {
	const index = zIndexOf(windows, windowId);
	if (index < 0 || index === windows.length - 1) return renumber(windows);
	const next = [...windows];
	const [win] = next.splice(index, 1);
	next.push(win);
	return renumber(next);
}

/** R1's name for `raise` (kept so the existing call sites/tests read the same). */
export const raiseWindow = raise;

/** Close one window. Pure: the returned array is already renumbered. */
export function remove(
	windows: readonly WindowDescriptor[],
	windowId: string
): WindowDescriptor[] {
	return renumber(windows.filter((win) => win.windowId !== windowId));
}

/** R1's name for `remove`. */
export const removeWindow = remove;

/**
 * Is this window allowed to run (poll, stream, hold a socket)?
 *
 * False for a closed window, a minimized (suspended) one, and one opened in a
 * previous session generation. The frame provides the same answer to a hosted
 * page as `ctx.active`, so a view has one source of truth.
 */
export function windowIsActive(
	windows: readonly WindowDescriptor[],
	windowId: string,
	generation = getSessionGeneration()
): boolean {
	const win = windows.find((candidate) => candidate.windowId === windowId);
	return !!win && win.state !== 'minimized' && win.sessionGeneration === generation;
}

/** The persisted shape of one window (C6). Nothing else survives a reload. */
interface PersistedWindow {
	windowId: string;
	appId: string;
	/** Written for diagnostics and validated against the registry on load. */
	pageId: DesktopPageId;
	initial: AppInitial;
	bounds: WindowBounds;
	state: WindowState;
	order: number;
}

/**
 * Serialize the open set in stack order.
 *
 * `sessionGeneration` and the view-supplied `title` are NOT written, and `initial`
 * is re-sanitized on the way out — a caller that stuffed a token into a parameter
 * cannot leak it into localStorage through this function (C6).
 */
export function serializeWindows(windows: readonly WindowDescriptor[]): string {
	const payload: PersistedWindow[] = windows.map((win) => ({
		windowId: win.windowId,
		appId: win.appId,
		pageId: win.pageId,
		initial: sanitizeInitial(win.initial),
		bounds: {
			x: Math.round(win.bounds.x),
			y: Math.round(win.bounds.y),
			w: Math.round(win.bounds.w),
			h: Math.round(win.bounds.h)
		},
		state: win.state,
		order: win.order
	}));
	return JSON.stringify(payload);
}

/**
 * Parse a persisted set back into windows, in the repaired stack order (C6).
 *
 * Valid JSON is not a trusted source. A window is accepted only when ALL of these
 * hold, and is dropped entirely otherwise (no downgrade, no guessing):
 *
 *   - `appId` is in the registry;
 *   - `pageId` equals the registry's page for that app (a mismatch is a tampered
 *     or stale record, not something to reconcile);
 *   - the caller's live authorization predicate (`canOpenDesktopPage` bound to the
 *     current role) allows the page;
 *   - `windowId` is a well-formed `dw:<appId>:<seq>` with the SAME appId, and no
 *     other entry already claimed that id;
 *   - `bounds` is four finite numbers at or above the minimum size;
 *   - `state` is one of the three contract states.
 *
 * Then `order` is repaired: duplicated or non-numeric orders (which a
 * hand-edited record can contain) fall back to the stored position, and the
 * accepted list is sorted by order and renumbered 0..n-1. `sessionGeneration` is
 * stamped with the CURRENT generation — C1 invariant 4.
 */
export function parsePersistedWindows(
	raw: string | null,
	allowed: (pageId: string) => boolean
): WindowDescriptor[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];

	const generation = getSessionGeneration();
	const seen = new Set<string>();
	const accepted: (PersistedWindow & { index: number; sortOrder: number })[] = [];

	parsed.forEach((entry, index) => {
		if (!entry || typeof entry !== 'object') return;
		const record = entry as Record<string, unknown>;
		const appId = record.appId;
		if (!isDesktopPageId(appId)) return;
		if (record.pageId !== desktopPageEntry(appId).pageId) return;
		if (!allowed(desktopPageEntry(appId).pageId)) return;
		if (typeof record.windowId !== 'string') return;
		const parsedId = parseWindowId(record.windowId);
		if (!parsedId || parsedId.appId !== appId || parsedId.seq < 1) return;
		if (seen.has(record.windowId)) return;
		if (!isWindowBounds(record.bounds)) return;
		if (!isWindowState(record.state)) return;
		seen.add(record.windowId);
		accepted.push({
			windowId: record.windowId,
			appId,
			pageId: desktopPageEntry(appId).pageId,
			initial: sanitizeInitial(record.initial as AppInitial | undefined),
			bounds: { ...record.bounds },
			state: record.state,
			order: typeof record.order === 'number' && Number.isFinite(record.order) ? record.order : index,
			sortOrder: typeof record.order === 'number' && Number.isFinite(record.order) ? record.order : index,
			index
		});
	});

	accepted.sort((a, b) => a.sortOrder - b.sortOrder || a.index - b.index);

	return accepted.map((win, index) => ({
		windowId: win.windowId,
		appId: win.appId,
		pageId: win.pageId,
		initial: win.initial,
		bounds: win.bounds,
		state: win.state,
		order: index,
		sessionGeneration: generation
	}));
}

function readRaw(key: string): string | null {
	if (typeof localStorage === 'undefined') return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeRaw(key: string, value: string | null): void {
	if (typeof localStorage === 'undefined') return;
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* Private mode / blocked storage: the desktop simply does not persist. */
	}
}

/**
 * The reactive store.
 *
 * Svelte 5 runes live on a factory's closure (the same shape as
 * `uiPrefs.svelte.ts`), so importing this module from a Node test gives plain
 * functions over plain data — vitest has no DOM and this file never needs one.
 */
function createDesktopStore() {
	let windows = $state<WindowDescriptor[]>([]);
	let workspace = $state<Workspace>({ left: 0, top: 0, width: 1024, height: 640 });
	/**
	 * Persistence starts disabled: the server render and the first client frame
	 * must agree (both empty), and a stored set is applied by `hydrate()` from the
	 * page's `onMount`. Writing before that would overwrite the stored set with
	 * `[]` on every navigation into `/desktop`.
	 */
	let hydrated = $state(false);
	let owner: string | null = null;
	/** Next instance number. Monotonic; never rewound, never reused (C1). */
	let nextSeq = 1;

	function persist(): void {
		if (!hydrated) return;
		writeRaw(desktopStorageKey(owner), serializeWindows(windows));
	}

	function find(windowId: string): WindowDescriptor | undefined {
		return windows.find((win) => win.windowId === windowId);
	}

	/**
	 * Empty the desktop and delete the persisted set.
	 *
	 * `disablePersistence` distinguishes the two callers, and the difference is a
	 * real behaviour the browser gate asserts: the taskbar's "close all" must leave
	 * persistence WORKING (the next dock click is stored again), while a session
	 * reset must leave the store unable to write anything until the next hydrate —
	 * otherwise a post-logout write could re-create an administrator's window set.
	 */
	function clearWindows(disablePersistence: boolean): void {
		windows = [];
		writeRaw(desktopStorageKey(owner), null);
		if (disablePersistence) hydrated = false;
	}

	/** Mutate one window in place (deep `$state` keeps the list identity stable). */
	function patch(windowId: string, change: Partial<WindowDescriptor>): boolean {
		const win = find(windowId);
		if (!win) return false;
		Object.assign(win, change);
		return true;
	}

	const store = {
		/** Bottom → top. The last element is the window on screen. */
		get windows(): WindowDescriptor[] {
			return windows;
		},
		/** The measured desktop surface, in workspace coordinates. */
		get workspace(): Workspace {
			return workspace;
		},
		/** Whether the stored set has been applied (always false during SSR). */
		get hydrated(): boolean {
			return hydrated;
		},
		/** The top-most non-suspended window. */
		get focusedId(): string | null {
			return focusedWindowId(windows);
		},
		/** One window by instance id, or undefined. */
		window(windowId: string): WindowDescriptor | undefined {
			return find(windowId);
		},
		/** May this window stay mounted and keep working? (DESKTOP.md §4.7) */
		isWindowActive(windowId: string): boolean {
			return windowIsActive(windows, windowId);
		},
		/** Is this the window on screen? (what `data-window-active` shows) */
		isWindowFocused(windowId: string): boolean {
			return focusedWindowId(windows) === windowId;
		},

		/**
		 * Measure the desktop surface (C5). Every existing window is re-clamped, so
		 * shrinking the browser cannot park a window outside the work area — and
		 * cannot leave its bottom edge in the dock strip, which is the row below the
		 * measured surface (`clampBounds` keeps the whole window inside it).
		 */
		setWorkspace(next: Workspace): void {
			if (
				next.left === workspace.left &&
				next.top === workspace.top &&
				next.width === workspace.width &&
				next.height === workspace.height
			) {
				return;
			}
			workspace = { ...next };
			for (const win of windows) {
				// R57 (review P0.3): a workspace shrink/resize pulls EVERY window fully inside —
				// clampBounds alone only guarantees 96px of title bar horizontally, so a
				// window left hanging over the right edge would stay half off-screen.
				const clamped = clampBounds(win.bounds, workspace);
				const maxX = workspace.left + Math.max(0, workspace.width - clamped.w);
				const x = Math.round(Math.min(Math.max(clamped.x, workspace.left), Math.max(workspace.left, maxX)));
				win.bounds = { ...clamped, x };
			}
			persist();
		},

		/**
		 * Open a window, or focus the existing one for a `single` app (C2).
		 *
		 * Returns the instance id, or null when the app is not in the registry —
		 * callers must not treat that as "nothing happened yet" and retry with a
		 * component path: the registry is the only way in (DESKTOP.md §4.1).
		 *
		 * `multi` apps (currently `/files`) always create a NEW instance, even when
		 * one is already open: two directory windows are the point.
		 */
		openWindow(appId: string, initial?: AppInitial, options: OpenWindowOptions = {}): string | null {
			if (!isDesktopPageId(appId)) return null;
			const entry = desktopPageEntry(appId);
			if (entry.instances === 'single') {
				const existing = windows.find((win) => win.appId === appId);
				if (existing) {
					// Re-opening a single app is a focus, not a second window. The
					// parameters of the existing instance win: silently swapping its
					// directory under the operator would be worse than ignoring the
					// new ones.
					store.focusWindow(existing.windowId);
					return existing.windowId;
				}
			}
			const seq = nextSeq;
			nextSeq += 1;
			const windowId = windowIdFor(appId, seq);
			const bounds = options.bounds
				? clampBounds(options.bounds, workspace)
				: defaultBounds(workspace, windows.length);
			windows = renumber([
				...windows,
				{
					windowId,
					appId,
					pageId: entry.pageId,
					initial: sanitizeInitial(initial),
					bounds,
					state: 'open',
					order: windows.length,
					sessionGeneration: getSessionGeneration(),
					...(options.title ? { title: options.title } : {})
				}
			]);
			persist();
			return windowId;
		},

		closeWindow(windowId: string): void {
			if (zIndexOf(windows, windowId) < 0) return;
			windows = remove(windows, windowId);
			persist();
		},

		/** Raise to the top and un-suspend (C3's "置顶 + 取消最小化"). */
		focusWindow(windowId: string): void {
			const win = find(windowId);
			if (!win) return;
			if (win.state === 'minimized') win.state = 'open';
			windows = raise(windows, windowId);
			persist();
		},

		/**
		 * Suspend a window without closing it: it leaves the screen (the frame
		 * unmounts the page, so its timers stop) but stays in the taskbar.
		 */
		minimizeWindow(windowId: string): void {
			if (!patch(windowId, { state: 'minimized' })) return;
			persist();
		},

		/** Bring a suspended window back and raise it. */
		restoreWindow(windowId: string): void {
			const win = find(windowId);
			if (!win) return;
			win.state = 'open';
			windows = raise(windows, windowId);
			persist();
		},

		/**
		 * Maximize: the state says so, the restore rectangle is untouched (C1).
		 * Maximizing also focuses, because that is what clicking it means.
		 */
		maximizeWindow(windowId: string): void {
			const win = find(windowId);
			if (!win) return;
			if (win.state !== 'maximized') win.state = 'maximized';
			windows = raise(windows, windowId);
			persist();
		},

		/** Go back to the resize rectangle captured before the maximize (C3). */
		restoreSize(windowId: string): void {
			const win = find(windowId);
			if (!win || win.state !== 'maximized') return;
			win.state = 'open';
			persist();
		},

		/** Move within the C5 limits. `persist: false` while a drag is in flight. */
		moveWindow(
			windowId: string,
			x: number,
			y: number,
			options: WindowMutationOptions = {}
		): void {
			const win = find(windowId);
			if (!win) return;
			// R55: a dragged window may hang over an edge, but keeps a usable slice
			// of title bar + content on screen (stricter than the old 96px title strip).
			win.bounds = clampMoveBounds({ ...win.bounds, x, y }, workspace);
			if (options.persist !== false) persist();
		},

		/** Resize within the C5 limits. `persist: false` while a drag is in flight. */
		resizeWindow(
			windowId: string,
			w: number,
			h: number,
			options: WindowMutationOptions = {}
		): void {
			const win = find(windowId);
			if (!win) return;
			win.bounds = clampBounds({ ...win.bounds, w, h }, workspace);
			if (options.persist !== false) persist();
		},

		/**
		 * Snap to a workspace half (or the whole workspace) — C3's tiling entry.
		 * A half-snap is still state `'open'`: it is a rectangle, not a maximize.
		 */
		snapWindow(windowId: string, edge: SnapEdge): void {
			const win = find(windowId);
			if (!win) return;
			if (edge === 'maximize') {
				store.maximizeWindow(windowId);
				return;
			}
			win.bounds = snap(win.bounds, workspace, edge);
			win.state = 'open';
			windows = raise(windows, windowId);
			persist();
		},

		/** The restore rectangle of a maximized window, for tests and diagnostics. */
		maximizedBounds(windowId: string): WindowBounds | null {
			const win = find(windowId);
			return win ? maximize(win.bounds, workspace) : null;
		},

		/** Title override from a hosted view (`ctx.setTitle`). Never persisted. */
		setWindowTitle(windowId: string, title: string): void {
			const win = find(windowId);
			if (!win) return;
			const trimmed = title.trim().slice(0, 200);
			if (trimmed.length === 0) {
				delete win.title;
				return;
			}
			win.title = trimmed;
		},

		/**
		 * Close every window the operator can see.
		 *
		 * This is the TASKBAR's "close all", not the session teardown: it also
		 * deletes the persisted set (an empty desktop must stay empty after a
		 * reload), but persistence stays ENABLED, so the next window the operator
		 * opens is written again. The session-reset handler below is the stricter
		 * one, and it also disables persistence for the rest of this tab's life.
		 */
		closeAllWindows(): void {
			clearWindows(false);
		},

		/** Write the current set. Public so a frame can flush once on pointerup. */
		persist(): void {
			persist();
		},

		/**
		 * Apply the persisted set once, from the page's `onMount`.
		 *
		 * `allowed` is the live authorization predicate — `canOpenDesktopPage`
		 * bound to the current role and capabilities — so a role change (or a
		 * downgrade in another tab) drops windows instead of restoring them. Safe to
		 * call repeatedly: the stored set is only applied while the store is
		 * un-hydrated, so returning to `/desktop` in the same tab keeps the windows
		 * the operator left open.
		 */
		hydrate(options: { allowed: (pageId: string) => boolean; owner?: string | null }): void {
			if (hydrated) return;
			owner = options.owner ?? null;
			const restored = parsePersistedWindows(readRaw(desktopStorageKey(owner)), options.allowed);
			windows = renumber(restored.map((win) => ({ ...win, bounds: clampBounds(win.bounds, workspace) })));
			// Never hand out an id a restored window already owns (C1 invariant 1).
			nextSeq = highestWindowSeq(windows) + 1;
			hydrated = true;
		}
	};

	// DESKTOP.md §4.2 (BLOCKER): a window host sits outside `{@render children()}`,
	// so the shell's `pageDenial` never sees it. Every module that outlives a
	// session has to register here or it stays on screen after a logout.
	registerSessionReset(() => clearWindows(true));

	return store;
}

export const desktop = createDesktopStore();
