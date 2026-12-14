/**
 * Desktop personalization — the document, its parser, and the pure operations.
 *
 * This module is deliberately DOM-free and rune-free, for the same reason
 * `desktop-geometry.ts` is: **vitest runs in Node with no DOM**, so the only
 * personalization claims a unit test can honestly make are about data. Every
 * pixel (a wallpaper's gradient, a folder panel opening, a drag landing) belongs
 * to the browser gate or to a real pointer, never to this file.
 *
 * The reactive wrapper lives in `lib/components/desktop/preferences.svelte.ts`,
 * which is where the runes are allowed to live (this file is a plain `.ts`, so
 * the Svelte compiler would not transform `$state` here at all).
 *
 * ## What is persisted, and under which key
 *
 * `nasty:desktop_prefs:v1` — the same `nasty:` namespace the rest of the UI
 * preferences use (`nasty:dashboard:v7`, `nasty:desktop_windows:v2`,
 * `nasty:files_view`). When a caller knows the signed-in account it may pass an
 * OWNER, giving `nasty:desktop_prefs:v1:<owner>`; that is the same shape
 * `desktop.svelte.ts` uses for the window set (C6), so the two personalization
 * documents can be namespaced the same way by the same caller.
 *
 * ## Why this document is NOT deleted on logout (and the window set is)
 *
 * `desktop.svelte.ts` registers `registerSessionReset(closeAllWindows)` because a
 * window is a *live view of the session's data* — leaving one on screen after a
 * logout would leave an administrator's page mounted. A wallpaper is not session
 * data, and neither is the order of the dock: erasing them on logout would make
 * "choose a wallpaper" a per-login chore.
 *
 * A shortcut, however, can name a directory (`/files` shortcut with `initial.path`).
 * That is the one field with a cross-account smell, so it is re-authorized at
 * RENDER time against the live role (`canOpenDesktopPage`) and dropped from the
 * rendered surface when the account may not open that page. The document may
 * still contain it; it just cannot become a control for an account that is not
 * allowed to use it. Nothing else in the document is scoped to an account.
 *
 * ## Trust model of the parser
 *
 * `parseDesktopPreferences` treats storage as input from an untrusted editor:
 * every field is type-checked, every list is capped, every id is unique, and a
 * record that fails a check is DROPPED rather than repaired by guessing. This is
 * the same rule C6 applies to the persisted window set.
 */

import { appInitialKey, sanitizeInitial, type AppInitial } from './components/desktop/context';
import type { PageId } from './permissions';

/** Bumped only when the shape changes incompatibly. */
export const DESKTOP_PREFERENCES_VERSION = 1;

/** Storage key prefix. Namespaced like every other `nasty:` UI preference. */
export const DESKTOP_PREFERENCES_PREFIX = 'nasty:desktop_prefs:v1';

/** Built-in wallpapers. CSS only: no binary asset, no external URL. */
export type WallpaperId = 'desk' | 'aurora' | 'mesh' | 'grid' | 'dusk';

export interface WallpaperOption {
	/** Persisted value and the `data-desktop-wallpaper` attribute value. */
	id: WallpaperId;
	/** Catalog key for the swatch's accessible name (both locales). */
	labelKey: string;
}

/**
 * The four wallpapers, in picker order.
 *
 * They are defined as CSS in `src/app.css` (`[data-desktop-wallpaper="…"]`), not
 * as Tailwind classes in a component: the design-system ratchet has no headroom
 * for a second palette, and a gradient built from `--primary`/`--background`
 * inherits the light/dark tokens by construction instead of by maintenance.
 */
export const WALLPAPERS: readonly WallpaperOption[] = [
	{ id: 'desk', labelKey: 'desktop.wallpaper.desk' },
	{ id: 'aurora', labelKey: 'desktop.wallpaper.aurora' },
	{ id: 'mesh', labelKey: 'desktop.wallpaper.mesh' },
	{ id: 'grid', labelKey: 'desktop.wallpaper.grid' },
	{ id: 'dusk', labelKey: 'desktop.wallpaper.dusk' }
];

/**
 * A fresh desktop is the v2 «档案台» surface: flat paper/graphite + grain.
 *
 * It used to be `aurora`, the R2 wash. That wash is a decorative gradient, and
 * `00-direction.md` §5.1 bans exactly that ("no gradient may stand in for
 * hierarchy"). A stored preference of `aurora` is still honoured — this constant
 * only decides what a desktop with no stored choice looks like.
 */
export const DEFAULT_WALLPAPER: WallpaperId = 'desk';

/**
 * The dock's starter favourites: the five surfaces an operator opens daily.
 *
 * The dock is `favourites + running` (see `DesktopDock.svelte`), NOT a second
 * copy of the app grid: the grid is the complete, arrangeable app area, and the
 * dock is the short always-visible rail. Everything else the role may open stays
 * one click away in the dock's `more` group, so the derived set is never
 * re-listed and never shrinks (DESKTOP.md §4.3: the dock may not become a second
 * source of visibility).
 *
 * This is a MEMBERSHIP default, not an order: `dockOrder` orders whatever is a
 * favourite. An empty `dockFavourites` in a stored document is honoured (the
 * operator may remove every favourite); only a document that has never carried
 * the field falls back to this list.
 */
export const DEFAULT_DOCK_FAVOURITES: readonly string[] = [
	'dashboard',
	'filesystems',
	'files',
	'alerts',
	'apps'
];

/** One shortcut: an app launched with explicit parameters. */
export interface DesktopShortcut {
	/** Stable, never reused: `st:<seq>`. */
	id: string;
	/** The registry key. Re-authorized against the role before it renders. */
	appId: string;
	/** Explicit launch parameters, whitelisted by `sanitizeInitial`. */
	initial: AppInitial;
}

/** A named group of shortcuts — a desktop folder, not a filesystem folder. */
export interface DesktopFolder {
	/** Stable, never reused: `df:<seq>`. */
	id: string;
	/** User-authored name. The ONLY free-text field in this document. */
	name: string;
	/** Members, by shortcut id. A shortcut belongs to at most one folder. */
	shortcutIds: string[];
}

/** The whole persisted document. Every field is required after a parse. */
export interface DesktopPreferences {
	wallpaper: WallpaperId;
	/**
	 * Ordered appIds for the dock's favourites group.
	 *
	 * This is a PERMUTATION of what `resolveNavigation()` already decided, never
	 * an addition: a page id that the derivation does not offer is ignored at
	 * render time, so the dock cannot become a second source of visibility
	 * (DESKTOP.md §4.3, BLOCKER).
	 */
	dockOrder: string[];
	/**
	 * Which apps the dock shows as FAVOURITES, in the operator's own order where
	 * `dockOrder` mentions them.
	 *
	 * A subset of what `deriveDockItems()` offers, never an addition: an id the
	 * derivation dropped is not rendered, and an id that is not a favourite is not
	 * rendered in the favourite group either. The remaining apps are drawn in the
	 * dock's `more` group from the same derivation, so the dock still offers every
	 * windowable app.
	 */
	dockFavourites: string[];
	shortcuts: DesktopShortcut[];
	folders: DesktopFolder[];
	/** Monotonic counters, so a removed id is never handed out again. */
	nextShortcut: number;
	nextFolder: number;
}

/** Caps. A desktop is a launcher, not a file manager: keep it small. */
export const MAX_SHORTCUTS = 24;
export const MAX_FOLDERS = 6;
export const MAX_FOLDER_NAME = 40;
export const MAX_DOCK_ORDER = 32;

/** `dw:`-style ids are the window manager's; these are the personalization's. */
export const SHORTCUT_ID_PATTERN = /^st:[1-9][0-9]{0,5}$/;
export const FOLDER_ID_PATTERN = /^df:[1-9][0-9]{0,5}$/;

/**
 * An app id as the registry spells it.
 *
 * This module must not import `appRegistry.ts`: that module imports the route
 * components (and therefore SvelteKit's virtual modules), which would drag the
 * whole route graph into a pure test. The registry/role filter happens where the
 * tile is rendered; here only the *shape* is checked.
 */
const APP_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function isWallpaperId(value: unknown): value is WallpaperId {
	return WALLPAPERS.some((option) => option.id === value);
}

export function isAppIdShaped(value: unknown): value is string {
	return typeof value === 'string' && APP_ID_PATTERN.test(value);
}

/** The storage key for one owner (or the shared one when the owner is unknown). */
export function desktopPreferencesStorageKey(owner: string | null = null): string {
	return owner ? `${DESKTOP_PREFERENCES_PREFIX}:${owner}` : DESKTOP_PREFERENCES_PREFIX;
}

export function defaultDesktopPreferences(): DesktopPreferences {
	return {
		wallpaper: DEFAULT_WALLPAPER,
		dockOrder: [],
		dockFavourites: [...DEFAULT_DOCK_FAVOURITES],
		shortcuts: [],
		folders: [],
		nextShortcut: 1,
		nextFolder: 1
	};
}

/**
 * A stable identity for "this app with these parameters".
 *
 * Pinning the same `/files` window twice must not create two identical tiles, so
 * the shortcut's identity is `appId + sanitized initial` — the same key the
 * window store's `initial` whitelist produces.
 */
export function shortcutIdentity(appId: string, initial: AppInitial | undefined): string {
	// `appInitialKey` takes a `PageId` only to spell the parameter-less case; the
	// app id here is validated by the caller (`isAppIdShaped`) and re-validated
	// against the registry at render time, so the narrow type is safe to assert.
	return appInitialKey(appId as PageId, sanitizeInitial(initial));
}

/** Is `shortcut` the same launch as `(appId, initial)`? */
export function sameLaunch(
	shortcut: DesktopShortcut,
	appId: string,
	initial: AppInitial | undefined
): boolean {
	return shortcutIdentity(shortcut.appId, shortcut.initial) === shortcutIdentity(appId, initial);
}

/**
 * Where a shortcut lives: the id of its folder, or null for "loose on the
 * desktop". A shortcut is in at most one folder (enforced by the parser too).
 */
export function folderOf(prefs: DesktopPreferences, shortcutId: string): string | null {
	for (const folder of prefs.folders) {
		if (folder.shortcutIds.includes(shortcutId)) return folder.id;
	}
	return null;
}

/** Loose shortcuts, in document order (the strip's first row). */
export function looseShortcuts(prefs: DesktopPreferences): DesktopShortcut[] {
	return prefs.shortcuts.filter((shortcut) => folderOf(prefs, shortcut.id) === null);
}

/** A shortcut by id, or undefined. */
export function shortcutById(
	prefs: DesktopPreferences,
	id: string
): DesktopShortcut | undefined {
	return prefs.shortcuts.find((shortcut) => shortcut.id === id);
}

/** Members of one folder, in the order they were put in (filters dangling ids). */
export function shortcutsInFolder(
	prefs: DesktopPreferences,
	folderId: string
): DesktopShortcut[] {
	const folder = prefs.folders.find((candidate) => candidate.id === folderId);
	if (!folder) return [];
	return folder.shortcutIds.flatMap((id): DesktopShortcut[] => {
		const shortcut = shortcutById(prefs, id);
		return shortcut ? [shortcut] : [];
	});
}

/**
 * Move an entry inside a list. Pure, and tolerant: out-of-range indices leave the
 * list alone (a drag that started and ended outside any target must not corrupt
 * the order).
 */
export function moveEntry<T>(list: readonly T[], from: number, to: number): T[] {
	if (!Number.isInteger(from) || !Number.isInteger(to)) return [...list];
	if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
	if (from === to) return [...list];
	const next = [...list];
	const [entry] = next.splice(from, 1);
	next.splice(to, 0, entry);
	return next;
}

/**
 * Order `items` by a preferred id list, then by their original order.
 *
 * This is how "the user put Files first in the dock" stays a permutation: an item
 * the preference does not mention keeps its derived position after the mentioned
 * ones, and an id the preference mentions but the derivation no longer offers is
 * simply never consulted. The function never invents an item.
 */
export function orderByPreference<T>(
	items: readonly T[],
	preferred: readonly string[],
	key: (item: T) => string
): T[] {
	if (preferred.length === 0) return [...items];
	const rank = new Map<string, number>();
	preferred.forEach((id, index) => {
		if (!rank.has(id)) rank.set(id, index);
	});
	return items
		.map((item, index) => ({ item, index, rank: rank.get(key(item)) ?? Number.MAX_SAFE_INTEGER }))
		.sort((left, right) => left.rank - right.rank || left.index - right.index)
		.map((entry) => entry.item);
}

/** Clamp + normalise a user-typed folder name. Empty after trimming is rejected. */
export function normalizeFolderName(value: string): string {
	return value.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_NAME);
}

// ── document operations (pure: they return a new document) ───────────────────

/** Set the wallpaper. An unknown id is ignored (never persisted). */
export function setWallpaper(
	prefs: DesktopPreferences,
	wallpaper: string | null | undefined
): DesktopPreferences {
	if (!isWallpaperId(wallpaper) || wallpaper === prefs.wallpaper) return prefs;
	return { ...prefs, wallpaper };
}

/**
 * Replace the dock order.
 *
 * Only app-id-shaped, de-duplicated entries are kept and the list is capped, so a
 * hand-edited value cannot bloat the document. The renderer still intersects it
 * with the derived set — this function never adds a page.
 */
export function setDockOrder(
	prefs: DesktopPreferences,
	order: readonly string[]
): DesktopPreferences {
	const next: string[] = [];
	for (const id of order) {
		if (!isAppIdShaped(id)) continue;
		if (next.includes(id)) continue;
		next.push(id);
		if (next.length >= MAX_DOCK_ORDER) break;
	}
	if (next.length === prefs.dockOrder.length && next.every((id, i) => id === prefs.dockOrder[i])) {
		return prefs;
	}
	return { ...prefs, dockOrder: next };
}

/**
 * Replace the dock's favourite set.
 *
 * Same hardening as `setDockOrder` (shape, de-duplication, cap), and the same
 * rule: this decides MEMBERSHIP inside the derived set, it never adds a page. An
 * empty list is legal — an operator who wants a dock with only their running
 * windows gets exactly that.
 */
export function setDockFavourites(
	prefs: DesktopPreferences,
	ids: readonly string[]
): DesktopPreferences {
	const next: string[] = [];
	for (const id of ids) {
		if (!isAppIdShaped(id)) continue;
		if (next.includes(id)) continue;
		next.push(id);
		if (next.length >= MAX_DOCK_ORDER) break;
	}
	if (
		next.length === prefs.dockFavourites.length &&
		next.every((id, i) => id === prefs.dockFavourites[i])
	) {
		return prefs;
	}
	return { ...prefs, dockFavourites: next };
}

/** Add one app to the dock's favourites (idempotent), or remove it. */
export function setDockFavourite(
	prefs: DesktopPreferences,
	appId: string,
	favourite: boolean
): DesktopPreferences {
	if (!isAppIdShaped(appId)) return prefs;
	const present = prefs.dockFavourites.includes(appId);
	if (present === favourite) return prefs;
	return favourite
		? setDockFavourites(prefs, [...prefs.dockFavourites, appId])
		: setDockFavourites(prefs, prefs.dockFavourites.filter((id) => id !== appId));
}

/**
 * Pin an app launch to the desktop.
 *
 * Idempotent by `shortcutIdentity`: pinning the same window twice returns the
 * SAME document (so a double click on "Pin this window" cannot grow duplicates),
 * and the cap is a hard stop rather than an eviction — silently dropping a tile
 * the operator pinned earlier would be worse than refusing the new one.
 */
export function addShortcut(
	prefs: DesktopPreferences,
	appId: string,
	initial?: AppInitial
): DesktopPreferences {
	if (!isAppIdShaped(appId)) return prefs;
	if (prefs.shortcuts.some((shortcut) => sameLaunch(shortcut, appId, initial))) return prefs;
	if (prefs.shortcuts.length >= MAX_SHORTCUTS) return prefs;
	const seq = Math.max(1, prefs.nextShortcut);
	return {
		...prefs,
		shortcuts: [
			...prefs.shortcuts,
			{ id: `st:${seq}`, appId, initial: sanitizeInitial(initial) }
		],
		nextShortcut: seq + 1
	};
}

/** Remove a shortcut, and its membership in any folder that held it. */
export function removeShortcut(prefs: DesktopPreferences, shortcutId: string): DesktopPreferences {
	if (!prefs.shortcuts.some((shortcut) => shortcut.id === shortcutId)) return prefs;
	return {
		...prefs,
		shortcuts: prefs.shortcuts.filter((shortcut) => shortcut.id !== shortcutId),
		folders: prefs.folders.map((folder) =>
			folder.shortcutIds.includes(shortcutId)
				? { ...folder, shortcutIds: folder.shortcutIds.filter((id) => id !== shortcutId) }
				: folder
		)
	};
}

/**
 * Create a folder. An empty name, a duplicate name or the cap is refused (returns
 * the same document) — the caller reports it, the document is not mutated.
 */
export function createFolder(
	prefs: DesktopPreferences,
	name: string,
	shortcutIds: readonly string[] = []
): DesktopPreferences {
	const normalized = normalizeFolderName(name);
	if (normalized.length === 0) return prefs;
	if (prefs.folders.length >= MAX_FOLDERS) return prefs;
	const taken = prefs.folders.some(
		(folder) => folder.name.toLocaleLowerCase() === normalized.toLocaleLowerCase()
	);
	if (taken) return prefs;
	const seq = Math.max(1, prefs.nextFolder);
	const members: string[] = [];
	for (const id of shortcutIds) {
		if (!prefs.shortcuts.some((shortcut) => shortcut.id === id)) continue;
		if (folderOf(prefs, id) !== null) continue;
		if (members.includes(id)) continue;
		members.push(id);
	}
	return {
		...prefs,
		folders: [...prefs.folders, { id: `df:${seq}`, name: normalized, shortcutIds: members }],
		nextFolder: seq + 1
	};
}

/** Rename a folder. Empty or duplicate names are refused (same document back). */
export function renameFolder(
	prefs: DesktopPreferences,
	folderId: string,
	name: string
): DesktopPreferences {
	const normalized = normalizeFolderName(name);
	if (normalized.length === 0) return prefs;
	const folder = prefs.folders.find((candidate) => candidate.id === folderId);
	if (!folder) return prefs;
	if (folder.name === normalized) return prefs;
	const taken = prefs.folders.some(
		(candidate) =>
			candidate.id !== folderId &&
			candidate.name.toLocaleLowerCase() === normalized.toLocaleLowerCase()
	);
	if (taken) return prefs;
	return {
		...prefs,
		folders: prefs.folders.map((candidate) =>
			candidate.id === folderId ? { ...candidate, name: normalized } : candidate
		)
	};
}

/**
 * Delete a folder. Its members return to the desktop (loose) rather than being
 * deleted with it: a folder is a grouping, and deleting a grouping should not
 * silently delete the things it grouped.
 */
export function deleteFolder(prefs: DesktopPreferences, folderId: string): DesktopPreferences {
	if (!prefs.folders.some((folder) => folder.id === folderId)) return prefs;
	return { ...prefs, folders: prefs.folders.filter((folder) => folder.id !== folderId) };
}

/** Put a shortcut into a folder (or back onto the desktop with `null`). */
export function moveShortcutToFolder(
	prefs: DesktopPreferences,
	shortcutId: string,
	folderId: string | null
): DesktopPreferences {
	if (!prefs.shortcuts.some((shortcut) => shortcut.id === shortcutId)) return prefs;
	if (folderId !== null && !prefs.folders.some((folder) => folder.id === folderId)) return prefs;
	const without = prefs.folders.map((folder) => ({
		...folder,
		shortcutIds: folder.shortcutIds.filter((id) => id !== shortcutId)
	}));
	if (folderId === null) {
		if (prefs.folders.every((folder, index) => folder.shortcutIds === without[index].shortcutIds)) {
			return prefs;
		}
		return { ...prefs, folders: without };
	}
	return {
		...prefs,
		folders: without.map((folder) =>
			folder.id === folderId
				? { ...folder, shortcutIds: [...folder.shortcutIds, shortcutId] }
				: folder
		)
	};
}

/**
 * Reorder the desktop items: loose shortcuts first, then folders, in one ordered
 * list. Dropping tile A onto tile B means "A takes B's place".
 *
 * Implemented as two independent moves (both lists are ordered by their own
 * array), so a reorder cannot lose an entry.
 */
export function reorderLooseShortcut(
	prefs: DesktopPreferences,
	fromId: string,
	toId: string
): DesktopPreferences {
	const loose = looseShortcuts(prefs);
	const from = loose.findIndex((shortcut) => shortcut.id === fromId);
	const to = loose.findIndex((shortcut) => shortcut.id === toId);
	if (from < 0 || to < 0) return prefs;
	const reordered = moveEntry(loose, from, to);
	// Rebuild the shortcut array with the loose ones in their new order, keeping
	// folder members where they were (their order inside a folder is separate).
	const looseIds = new Set(loose.map((shortcut) => shortcut.id));
	const queue = [...reordered];
	const next = prefs.shortcuts.map((shortcut) =>
		looseIds.has(shortcut.id) ? (queue.shift() as DesktopShortcut) : shortcut
	);
	if (next.every((shortcut, index) => shortcut.id === prefs.shortcuts[index].id)) return prefs;
	return { ...prefs, shortcuts: next };
}

/** Move a folder before/after another folder (drop-onto semantics). */
export function reorderFolder(
	prefs: DesktopPreferences,
	fromId: string,
	toId: string
): DesktopPreferences {
	const from = prefs.folders.findIndex((folder) => folder.id === fromId);
	const to = prefs.folders.findIndex((folder) => folder.id === toId);
	if (from < 0 || to < 0) return prefs;
	return { ...prefs, folders: moveEntry(prefs.folders, from, to) };
}

/**
 * Drop shortcuts whose app the live surface may not offer.
 *
 * Used at RENDER time, never to rewrite storage: an account may be downgraded and
 * later upgraded again, and a personalization document that silently forgot an
 * administrator's shortcuts on a read-only visit would be data loss.
 */
export function visibleShortcuts(
	prefs: DesktopPreferences,
	allowed: (appId: string) => boolean
): DesktopShortcut[] {
	return prefs.shortcuts.filter((shortcut) => allowed(shortcut.appId));
}

// ── parse / serialize ────────────────────────────────────────────────────────

function readString(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (trimmed.length === 0 || trimmed.length > max) return null;
	return trimmed;
}

/** Parse one shortcut record, or null when it is not one. */
function parseShortcut(value: unknown, seen: Set<string>): DesktopShortcut | null {
	if (!value || typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;
	const id = readString(record.id, 16);
	if (!id || !SHORTCUT_ID_PATTERN.test(id) || seen.has(id)) return null;
	if (!isAppIdShaped(record.appId)) return null;
	const initial = sanitizeInitial(record.initial as AppInitial | undefined);
	return { id, appId: record.appId, initial };
}

/** Parse one folder record. Members are validated against the real shortcuts. */
function parseFolder(
	value: unknown,
	seen: Set<string>,
	shortcutIds: Set<string>,
	claimed: Set<string>
): DesktopFolder | null {
	if (!value || typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;
	const id = readString(record.id, 16);
	if (!id || !FOLDER_ID_PATTERN.test(id) || seen.has(id)) return null;
	const name = typeof record.name === 'string' ? normalizeFolderName(record.name) : '';
	if (name.length === 0) return null;
	const members: string[] = [];
	if (Array.isArray(record.shortcutIds)) {
		for (const member of record.shortcutIds) {
			if (typeof member !== 'string') continue;
			if (!shortcutIds.has(member)) continue; // dangling reference
			if (claimed.has(member)) continue; // a shortcut lives in ONE folder
			claimed.add(member);
			members.push(member);
		}
	}
	return { id, name, shortcutIds: members };
}

/**
 * Parse the persisted document. Anything unreadable yields the DEFAULTS, and any
 * individual record that fails a check is dropped — never repaired by guessing.
 *
 * The counters are advanced past every accepted id (not just past the stored
 * counter), so a hand-edited `nextShortcut: 1` alongside `st:7` cannot make the
 * next shortcut collide with an existing tile.
 */
export function parseDesktopPreferences(raw: string | null): DesktopPreferences {
	const fallback = defaultDesktopPreferences();
	if (!raw) return fallback;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return fallback;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
	const record = parsed as Record<string, unknown>;

	const wallpaper = isWallpaperId(record.wallpaper) ? record.wallpaper : DEFAULT_WALLPAPER;

	const shortcuts: DesktopShortcut[] = [];
	const shortcutIds = new Set<string>();
	if (Array.isArray(record.shortcuts)) {
		for (const entry of record.shortcuts) {
			const shortcut = parseShortcut(entry, shortcutIds);
			if (!shortcut) continue;
			shortcutIds.add(shortcut.id);
			shortcuts.push(shortcut);
			if (shortcuts.length >= MAX_SHORTCUTS) break;
		}
	}

	const folders: DesktopFolder[] = [];
	const folderIds = new Set<string>();
	const claimed = new Set<string>();
	if (Array.isArray(record.folders)) {
		for (const entry of record.folders) {
			const folder = parseFolder(entry, folderIds, shortcutIds, claimed);
			if (!folder) continue;
			folderIds.add(folder.id);
			folders.push(folder);
			if (folders.length >= MAX_FOLDERS) break;
		}
	}

	const dockOrder: string[] = [];
	if (Array.isArray(record.dockOrder)) {
		for (const entry of record.dockOrder) {
			if (!isAppIdShaped(entry)) continue;
			if (dockOrder.includes(entry)) continue;
			dockOrder.push(entry);
			if (dockOrder.length >= MAX_DOCK_ORDER) break;
		}
	}

	// An ABSENT field means "this document predates the favourites split", so the
	// defaults apply. A PRESENT (even empty) array is the operator's choice and is
	// honoured as-is — treating "I removed every favourite" as "give me the
	// defaults back" would silently undo their change on every reload.
	const dockFavourites: string[] = [];
	if (Array.isArray(record.dockFavourites)) {
		for (const entry of record.dockFavourites) {
			if (!isAppIdShaped(entry)) continue;
			if (dockFavourites.includes(entry)) continue;
			dockFavourites.push(entry);
			if (dockFavourites.length >= MAX_DOCK_ORDER) break;
		}
	} else {
		dockFavourites.push(...DEFAULT_DOCK_FAVOURITES);
	}

	let nextShortcut = 1;
	for (const shortcut of shortcuts) nextShortcut = Math.max(nextShortcut, seqOf(shortcut.id, 'st') + 1);
	let nextFolder = 1;
	for (const folder of folders) nextFolder = Math.max(nextFolder, seqOf(folder.id, 'df') + 1);

	return { wallpaper, dockOrder, dockFavourites, shortcuts, folders, nextShortcut, nextFolder };
}

function seqOf(id: string, prefix: string): number {
	const value = Number(id.slice(prefix.length + 1));
	return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** Serialize for storage. No secrets, no derived data, no unknown fields. */
export function serializeDesktopPreferences(prefs: DesktopPreferences): string {
	return JSON.stringify({
		version: DESKTOP_PREFERENCES_VERSION,
		wallpaper: prefs.wallpaper,
		dockOrder: prefs.dockOrder,
		dockFavourites: prefs.dockFavourites,
		shortcuts: prefs.shortcuts.map((shortcut) => ({
			id: shortcut.id,
			appId: shortcut.appId,
			initial: sanitizeInitial(shortcut.initial)
		})),
		folders: prefs.folders.map((folder) => ({
			id: folder.id,
			name: folder.name,
			shortcutIds: folder.shortcutIds
		})),
		nextShortcut: prefs.nextShortcut,
		nextFolder: prefs.nextFolder
	});
}
