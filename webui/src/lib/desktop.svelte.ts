/**
 * Desktop window manager — the model, the z-order maths and the store.
 *
 * DESKTOP.md R1 delivers "maximized route hosts": a window is a page mounted in
 * a frame, one per page id, stacked in the desktop area. Free move/resize is R2,
 * and no geometry is shipped here — the review's point is that a drag claim
 * cannot be verified until the CDP `mouseDrag` helper exists (DESKTOP.md §5:
 * "any conclusion about dragging/resizing/focus must come from the browser
 * gate"). So this module contains what can be proven by unit tests: list order,
 * stacking computation, persistence and session ownership.
 *
 * Design decisions worth knowing before reading the code:
 *
 *  - **Order IS the stack.** The window array is kept sorted bottom→top, so
 *    "raise" is "move to the end" and the top window is the last element.
 *    `zIndexOf()` is the position, i.e. a pure function of the list; closing a
 *    window renumbers implicitly. The renderer paints windows in list order in
 *    one z layer (`Z.window`), so the last sibling is on screen — the frame never
 *    invents its own stacking, and there is no per-window z number to drift.
 *
 *  - **One window per page.** The id is derived from the page id
 *    (`dw:<pageId>`), so opening an already-open page focuses it instead of
 *    stacking a twin. Two windows of the same page need per-window parameters
 *    (`initial`), which is the R2 half of DESKTOP.md §4.6; until pages accept
 *    explicit parameters, two windows would read the same global query and fight
 *    over it — the exact bug §4.6 describes.
 *
 *  - **Minimize = suspend, not hide** (DESKTOP.md §4.7, BLOCKER). A minimized
 *    window stays in the list (so the taskbar can restore it) but the renderer
 *    UNMOUNTS it, which runs the hosted page's `onDestroy` and clears its
 *    timers/sockets. `isWindowActive(id)` is the flag a page may read to decide
 *    whether it is allowed to keep polling.
 *
 *  - **Session ownership** (DESKTOP.md §4.2, BLOCKER). `registerSessionReset`
 *    empties the list AND deletes the persisted set, so a logout / 401 leaves no
 *    administrator interface on screen and no rebuild of it on the next login in
 *    the same tab. Each window also carries the `getSessionGeneration()` it was
 *    opened in, so a stale window can never become "active" again even if a
 *    reset handler were skipped.
 *
 *  - **Persistence is per owner and re-validated.** Only page ids are stored, in
 *    stack order. On load every id goes back through the registry predicate the
 *    caller supplies (`allowed`), so a persisted `/logs` window cannot reappear
 *    for a session that may not open `/logs`, and a page id that is no longer
 *    registered is dropped rather than rendered.
 */

import { isDesktopPageId, type DesktopPageId } from './appRegistry';
import { getSessionGeneration, registerSessionReset } from './client';

/**
 * The suspend contract for a HOSTED PAGE (DESKTOP.md §4.7).
 *
 * `WindowFrame.svelte` provides this through Svelte context, so a page mounted
 * inside a window can ask whether it is still allowed to poll:
 *
 * ```ts
 * const host = getContext<DesktopWindowContext | undefined>(DESKTOP_WINDOW_CONTEXT);
 * const mayPoll = host === undefined || host.active; // undefined = not in a window
 * ```
 *
 * R1 status — deliberately split into proven and documented:
 *   PROVEN: minimizing a window unmounts the hosted component, which runs its
 *   `onDestroy` (e.g. `/logs` closes its follow WebSocket there). That is a real
 *   suspension, not a CSS hide.
 *   DOCUMENTED, NOT PROVEN: a window that is merely BEHIND another still polls,
 *   because the four hosted pages poll from `onMount` and this context is not
 *   consumed by them yet. Adding `getContext` reads to those pages is R2 —
 *   touching them in R1 would mean editing four pages this phase does not own.
 */
export interface DesktopWindowContext {
	/** The window's id (`dw:<pageId>`) — for a page that has to key its own state. */
	readonly windowId: string;
	/** False while the window is minimized/suspended. */
	readonly active: boolean;
}

export const DESKTOP_WINDOW_CONTEXT = Symbol('desktop-window');

/** Everything one open window is (pure data: the store owns the reactivity). */
export interface DesktopWindow {
	/** Stable, derived from the page: `dw:<pageId>`. */
	id: string;
	pageId: DesktopPageId;
	/** True while the window is minimized (suspended). */
	minimized: boolean;
	/** Optional title override supplied by the opener; the chrome prefers the catalog title. */
	title?: string;
	/**
	 * Explicit launch parameters (DESKTOP.md §4.6). Stored and carried to the
	 * frame, but R1 pages do not accept parameters yet — wiring them is R2.
	 */
	initial?: Record<string, string>;
	/** Session generation the window was opened in (§4.2). */
	session: number;
}

export interface OpenWindowOptions {
	pageId: string;
	title?: string;
	initial?: Record<string, string>;
}

/** The storage key prefix. Namespaced like the other `nasty:*` UI preferences. */
export const DESKTOP_STORAGE_PREFIX = 'nasty:desktop_windows:v1';

/**
 * Persistence key for one owner.
 *
 * The desktop has no username in its navigation context, so R1 passes `null` and
 * the two accounts that can share a browser are kept apart by
 * `registerSessionReset` clearing both the state and the key on logout. Passing
 * an owner namespaces the set per account as well, which is what R2 will do once
 * the shell exposes the signed-in name to the page context.
 */
export function desktopStorageKey(owner: string | null = null): string {
	return owner ? `${DESKTOP_STORAGE_PREFIX}:${owner}` : DESKTOP_STORAGE_PREFIX;
}

export function desktopWindowId(pageId: DesktopPageId): string {
	return `dw:${pageId}`;
}

/** Position in the stack, bottom = 0. -1 when the window is not open. */
export function zIndexOf(windows: readonly DesktopWindow[], id: string): number {
	return windows.findIndex((win) => win.id === id);
}

/** The id of the top-most window that is not suspended, or null. */
export function focusedWindowId(windows: readonly DesktopWindow[]): string | null {
	for (let index = windows.length - 1; index >= 0; index -= 1) {
		const win = windows[index];
		if (!win.minimized) return win.id;
	}
	return null;
}

/** Raise to the top of the stack. Pure: a missing id returns an equal copy. */
export function raiseWindow(windows: readonly DesktopWindow[], id: string): DesktopWindow[] {
	const index = zIndexOf(windows, id);
	if (index < 0 || index === windows.length - 1) return [...windows];
	const next = [...windows];
	const [win] = next.splice(index, 1);
	next.push(win);
	return next;
}

/** Close one window. Pure: the returned array is already renumbered (by index). */
export function removeWindow(windows: readonly DesktopWindow[], id: string): DesktopWindow[] {
	return windows.filter((win) => win.id !== id);
}

/**
 * Is this window allowed to run (poll, stream, hold a socket)?
 *
 * False for a closed window, a minimized (suspended) one, and one opened in a
 * previous session generation. R1's frame unmounts minimized windows, so this is
 * the CONTRACT a hosted page reads — see `DESKTOP_WINDOW_CONTEXT` — not the
 * mechanism that stops it today.
 */
export function windowIsActive(
	windows: readonly DesktopWindow[],
	id: string,
	generation = getSessionGeneration()
): boolean {
	const win = windows.find((candidate) => candidate.id === id);
	return !!win && !win.minimized && win.session === generation;
}

/** The persisted shape of one window. Page ids only: everything else is derived. */
interface PersistedWindow {
	page: string;
}

/** Serialize the open set in stack order. `session`/`title`/`initial` are not persisted. */
export function serializeWindows(windows: readonly DesktopWindow[]): string {
	const payload: PersistedWindow[] = windows.map((win) => ({ page: win.pageId }));
	return JSON.stringify(payload);
}

/**
 * Parse a persisted set back into windows, in the stored order.
 *
 * Every id is re-validated: valid JSON is not a trusted source, and this is the
 * second place (after `openWindow`) where DESKTOP.md §4.1's whitelist has to
 * hold. `allowed` is the caller's live authorization predicate — the registry's
 * `canOpenDesktopPage` bound to the current role — so a role change (or a
 * downgrade in another tab) drops windows instead of restoring them.
 */
export function parsePersistedWindows(
	raw: string | null,
	allowed: (pageId: string) => boolean
): DesktopWindow[] {
	if (!raw) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const generation = getSessionGeneration();
	const out: DesktopWindow[] = [];
	const seen = new Set<string>();
	for (const entry of parsed) {
		const page = (entry as PersistedWindow | null)?.page;
		if (!isDesktopPageId(page)) continue;
		if (!allowed(page)) continue;
		const id = desktopWindowId(page);
		if (seen.has(id)) continue;
		seen.add(id);
		out.push({ id, pageId: page, minimized: false, session: generation });
	}
	return out;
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
	let windows = $state<DesktopWindow[]>([]);
	/**
	 * Persistence starts disabled: the server render and the first client frame
	 * must agree (both empty), and a stored set is applied by `hydrate()` from the
	 * page's `onMount`. Writing before that would overwrite the stored set with
	 * `[]` on every navigation into `/desktop`.
	 */
	let hydrated = $state(false);
	let owner: string | null = null;

	function persist(): void {
		if (!hydrated) return;
		writeRaw(desktopStorageKey(owner), serializeWindows(windows));
	}

	const store = {
		/** Bottom → top. The last element is the window on screen. */
		get windows(): DesktopWindow[] {
			return windows;
		},
		/** Whether the stored set has been applied (always false during SSR). */
		get hydrated(): boolean {
			return hydrated;
		},
		/** The top-most non-suspended window. */
		get focusedId(): string | null {
			return focusedWindowId(windows);
		},
		/** May this window stay mounted and keep working? (DESKTOP.md §4.7) */
		isWindowActive(id: string): boolean {
			return windowIsActive(windows, id);
		},
		/** Is this the window on screen? (what the frame's `data-window-active` shows) */
		isWindowFocused(id: string): boolean {
			return focusedWindowId(windows) === id;
		},

		/**
		 * Open a window, or focus it when the page already has one.
		 *
		 * Returns the window id, or null when the id is not in the registry —
		 * callers must not treat that as "nothing happened yet" and retry with a
		 * component path: the registry is the only way in (DESKTOP.md §4.1).
		 */
		openWindow(options: OpenWindowOptions): string | null {
			if (!isDesktopPageId(options.pageId)) return null;
			const pageId = options.pageId;
			const id = desktopWindowId(pageId);
			const existing = windows.find((win) => win.id === id);
			if (existing) {
				const restored = windows.map((win) =>
					win.id === id ? { ...win, minimized: false } : win
				);
				windows = raiseWindow(restored, id);
				persist();
				return id;
			}
			windows = [
				...windows,
				{
					id,
					pageId,
					minimized: false,
					title: options.title,
					initial: options.initial,
					session: getSessionGeneration()
				}
			];
			persist();
			return id;
		},

		closeWindow(id: string): void {
			windows = removeWindow(windows, id);
			persist();
		},

		/** Raise to the top (the window manager's "focus"). */
		focusWindow(id: string): void {
			if (zIndexOf(windows, id) < 0) return;
			const restored = windows.map((win) => (win.id === id ? { ...win, minimized: false } : win));
			windows = raiseWindow(restored, id);
			persist();
		},

		/**
		 * Suspend a window without closing it: it leaves the screen (the frame
		 * unmounts the page, so its timers stop) but stays in the taskbar.
		 */
		minimizeWindow(id: string): void {
			if (zIndexOf(windows, id) < 0) return;
			windows = windows.map((win) => (win.id === id ? { ...win, minimized: true } : win));
			persist();
		},

		/** Bring a minimized window back and raise it. */
		restoreWindow(id: string): void {
			const index = zIndexOf(windows, id);
			if (index < 0) return;
			const restored = windows.map((win) => (win.id === id ? { ...win, minimized: false } : win));
			windows = raiseWindow(restored, id);
			persist();
		},

		/** Close everything — also the session-reset handler (DESKTOP.md §4.2). */
		closeAllWindows(): void {
			windows = [];
			// The persisted set belongs to the session that opened it: drop it too,
			// so the next sign-in in this browser starts on an empty desktop.
			hydrated = false;
			writeRaw(desktopStorageKey(owner), null);
		},

		/**
		 * Apply the persisted set once, from the page's `onMount`.
		 *
		 * `allowed` is the live authorization predicate; see
		 * `parsePersistedWindows`. Safe to call repeatedly: the stored set is only
		 * applied while the store is un-hydrated, so returning to `/desktop` in the
		 * same tab keeps the windows the operator left open.
		 */
		hydrate(options: { allowed: (pageId: string) => boolean; owner?: string | null }): void {
			if (hydrated) return;
			owner = options.owner ?? null;
			windows = parsePersistedWindows(readRaw(desktopStorageKey(owner)), options.allowed);
			hydrated = true;
		}
	};

	// DESKTOP.md §4.2 (BLOCKER): a window host sits outside `{@render children()}`,
	// so the shell's `pageDenial` never sees it. Every module that outlives a
	// session has to register here or it stays on screen after a logout.
	registerSessionReset(() => store.closeAllWindows());

	return store;
}

export const desktop = createDesktopStore();
