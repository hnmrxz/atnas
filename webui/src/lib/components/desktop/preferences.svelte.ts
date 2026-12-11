/**
 * The reactive desktop-personalization store.
 *
 * A thin rune wrapper over `$lib/desktop-preferences.ts`: the document, its
 * parser and every mutation are pure functions there (and are tested in Node);
 * this file only adds `$state`, the `localStorage` mirror and the owner switch.
 * The split exists because the Svelte compiler transforms runes only in
 * `.svelte.ts` — a `$state` in a plain `.ts` would not compile at all.
 *
 * ## Keys
 *
 * `nasty:desktop_prefs:v1` (shared) or `nasty:desktop_prefs:v1:<owner>` when an
 * owner is known. The owner is the signed-in account, read from the shell's
 * `SETUP_SESSION_CONTEXT` (`DesktopShell` wires it), so two accounts that share a
 * browser keep their own wallpaper, dock order, shortcuts and folders.
 *
 * ## Why the shared document is adopted, not copied on logout
 *
 * The first account to customize a browser writes the shared document before the
 * shell has told us who it is; when the owner finally arrives we MIGRATE that
 * document into the owner's key (null → owner only). The reverse (owner → null on
 * logout) never copies anything: one account's shortcuts must not become the next
 * account's defaults.
 *
 * ## Persistence is best-effort by construction
 *
 * Private mode, a blocked storage partition or a quota error must not break the
 * desktop, so every write is wrapped: the in-memory document stays correct and
 * only durability is lost. Same rule as `desktop.svelte.ts`'s `writeRaw`.
 */

import {
	addShortcut,
	createFolder,
	defaultDesktopPreferences,
	deleteFolder,
	desktopPreferencesStorageKey,
	moveShortcutToFolder,
	parseDesktopPreferences,
	removeShortcut,
	renameFolder,
	reorderFolder,
	reorderLooseShortcut,
	serializeDesktopPreferences,
	setDockFavourite,
	setDockFavourites,
	setDockOrder,
	setWallpaper,
	type DesktopFolder,
	type DesktopPreferences,
	type DesktopShortcut,
	type WallpaperId
} from '$lib/desktop-preferences';
import type { AppInitial } from './context';

const storage = typeof localStorage !== 'undefined' ? localStorage : null;

function readDocument(key: string): DesktopPreferences {
	if (!storage) return defaultDesktopPreferences();
	try {
		return parseDesktopPreferences(storage.getItem(key));
	} catch {
		/* A blocked storage partition reads as "no preferences", not as a crash. */
		return defaultDesktopPreferences();
	}
}

/** Is this document indistinguishable from a fresh one? */
function isPristine(doc: DesktopPreferences): boolean {
	return (
		doc.shortcuts.length === 0 &&
		doc.folders.length === 0 &&
		doc.dockOrder.length === 0 &&
		JSON.stringify(doc) === JSON.stringify(defaultDesktopPreferences())
	);
}

function createDesktopPreferences() {
	let doc = $state<DesktopPreferences>(readDocument(desktopPreferencesStorageKey(null)));
	let owner = $state<string | null>(null);

	function write(): void {
		if (!storage) return;
		try {
			storage.setItem(desktopPreferencesStorageKey(owner), serializeDesktopPreferences(doc));
		} catch {
			/* Quota/private mode: the desktop keeps working in memory. */
		}
	}

	/** Replace the document and mirror it. Every mutator goes through here. */
	function apply(next: DesktopPreferences): void {
		if (next === doc) return;
		doc = next;
		write();
	}

	return {
		/** The whole document (reactive). Components read meaningful slices instead. */
		get current(): DesktopPreferences {
			return doc;
		},
		get wallpaper(): WallpaperId {
			return doc.wallpaper;
		},
		get shortcuts(): DesktopShortcut[] {
			return doc.shortcuts;
		},
		get folders(): DesktopFolder[] {
			return doc.folders;
		},
		get dockOrder(): string[] {
			return doc.dockOrder;
		},
		/**
		 * The dock's favourite membership.
		 *
		 * Read through a getter, not a copy: `DesktopDock` derives the visible
		 * favourites from it on every render, and the app grid's drag-reorder writes
		 * only `dockOrder` — the two preferences are independent on purpose, so
		 * arranging the grid never silently throws an app out of the dock.
		 */
		get dockFavourites(): string[] {
			return doc.dockFavourites;
		},
		/** The account this document belongs to, once the shell has told us. */
		get owner(): string | null {
			return owner;
		},

		/**
		 * Bind the document to the signed-in account.
		 *
		 * Called from `DesktopShell`'s effect with the shell's own username, so it
		 * re-runs as the session resolves and when it changes. Adopts the shared
		 * document on the first null → owner transition only.
		 */
		setOwner(next: string | null): void {
			const normalized = typeof next === 'string' && next.trim().length > 0 ? next.trim() : null;
			if (normalized === owner) return;
			const previousOwner = owner;
			owner = normalized;
			let stored = readDocument(desktopPreferencesStorageKey(normalized));
			if (previousOwner === null && normalized !== null && isPristine(stored)) {
				const shared = readDocument(desktopPreferencesStorageKey(null));
				if (!isPristine(shared)) stored = shared;
			}
			doc = stored;
			write();
		},

		setWallpaper(wallpaper: string | null | undefined): void {
			apply(setWallpaper(doc, wallpaper));
		},

		setDockOrder(order: readonly string[]): void {
			apply(setDockOrder(doc, order));
		},

		setDockFavourites(ids: readonly string[]): void {
			apply(setDockFavourites(doc, ids));
		},

		/** Add one app to the dock's favourites, or remove it (the context menu's two entries). */
		setDockFavourite(appId: string, favourite: boolean): void {
			apply(setDockFavourite(doc, appId, favourite));
		},

		/** Pin an app launch. Returns true when a tile was actually added. */
		pinShortcut(appId: string, initial?: AppInitial): boolean {
			const next = addShortcut(doc, appId, initial);
			if (next === doc) return false;
			apply(next);
			return true;
		},

		removeShortcut(shortcutId: string): void {
			apply(removeShortcut(doc, shortcutId));
		},

		createFolder(name: string, shortcutIds: readonly string[] = []): boolean {
			const next = createFolder(doc, name, shortcutIds);
			if (next === doc) return false;
			apply(next);
			return true;
		},

		renameFolder(folderId: string, name: string): boolean {
			const next = renameFolder(doc, folderId, name);
			if (next === doc) return false;
			apply(next);
			return true;
		},

		deleteFolder(folderId: string): void {
			apply(deleteFolder(doc, folderId));
		},

		moveShortcutToFolder(shortcutId: string, folderId: string | null): void {
			apply(moveShortcutToFolder(doc, shortcutId, folderId));
		},

		reorderLooseShortcut(fromId: string, toId: string): void {
			apply(reorderLooseShortcut(doc, fromId, toId));
		},

		reorderFolder(fromId: string, toId: string): void {
			apply(reorderFolder(doc, fromId, toId));
		},

		/**
		 * Return to the fresh-desktop document and mirror it.
		 *
		 * Not wired to a control yet: it exists so a test can put the singleton back
		 * to a known state (the store lives for the whole test file), and it is the
		 * operation a future "reset desktop personalization" action would call. It is
		 * deliberately not a `localStorage.clear()` — a shared browser may hold other
		 * preferences that this store does not own.
		 */
		reset(): void {
			apply(defaultDesktopPreferences());
		}
	};
}

export const desktopPreferences = createDesktopPreferences();
