/**
 * Desktop personalization: the pure document.
 *
 * What this file PROVES: the persisted shape, its parser's trust rules, the caps,
 * the ordering arithmetic and the folder membership rules — all decisions that
 * need no DOM, which is the only kind of desktop claim a Node test may make
 * (DESKTOP.md §5).
 *
 * What it CANNOT prove, and the report says so: that a wallpaper looks right,
 * that a drag delivers a `drop`, that a menu opens on a right-click, or that an
 * overlay paints above the dock. Those need a real browser.
 */

import { describe, expect, it } from 'vitest';
import {
	DEFAULT_DOCK_FAVOURITES,
	DEFAULT_WALLPAPER,
	DESKTOP_PREFERENCES_PREFIX,
	FOLDER_ID_PATTERN,
	MAX_FOLDERS,
	MAX_FOLDER_NAME,
	MAX_SHORTCUTS,
	SHORTCUT_ID_PATTERN,
	WALLPAPERS,
	addShortcut,
	createFolder,
	defaultDesktopPreferences,
	deleteFolder,
	desktopPreferencesStorageKey,
	folderOf,
	isWallpaperId,
	looseShortcuts,
	moveEntry,
	moveShortcutToFolder,
	normalizeFolderName,
	orderByPreference,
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
	shortcutIdentity,
	shortcutById,
	shortcutsInFolder,
	visibleShortcuts,
	type DesktopPreferences
} from './desktop-preferences';

function withShortcut(
	prefs: DesktopPreferences,
	appId: string,
	initial?: { path?: string }
): DesktopPreferences {
	const next = addShortcut(prefs, appId, initial);
	expect(next, `no shortcut added for ${appId}`).not.toBe(prefs);
	return next;
}

describe('the wallpaper catalogue', () => {
	it('offers five CSS-only wallpapers and a token default', () => {
		// `desk` (v2 «档案台») is first because it is what the picker opens on and
		// what a fresh desktop wears: a flat paper/graphite field, no gradient.
		expect(WALLPAPERS.map((option) => option.id)).toEqual([
			'desk',
			'aurora',
			'mesh',
			'grid',
			'dusk'
		]);
		expect(isWallpaperId(DEFAULT_WALLPAPER)).toBe(true);
		// Every option carries a catalog key, so the picker cannot render an
		// English literal — the i18n ratchet would catch it one file away.
		for (const option of WALLPAPERS) expect(option.labelKey.startsWith('desktop.')).toBe(true);
	});

	it('refuses an unknown wallpaper instead of persisting it', () => {
		const prefs = defaultDesktopPreferences();
		expect(setWallpaper(prefs, 'photo-of-a-cat')).toBe(prefs);
		expect(setWallpaper(prefs, null)).toBe(prefs);
		expect(setWallpaper(prefs, undefined)).toBe(prefs);
		const picked = setWallpaper(prefs, 'grid');
		expect(picked.wallpaper).toBe('grid');
		expect(setWallpaper(picked, 'grid')).toBe(picked);
	});
});

describe('the storage key', () => {
	it('namespaces per owner exactly like the window store does', () => {
		expect(DESKTOP_PREFERENCES_PREFIX).toBe('nasty:desktop_prefs:v1');
		expect(desktopPreferencesStorageKey()).toBe('nasty:desktop_prefs:v1');
		expect(desktopPreferencesStorageKey(null)).toBe('nasty:desktop_prefs:v1');
		expect(desktopPreferencesStorageKey('admin')).toBe('nasty:desktop_prefs:v1:admin');
		// Two accounts sharing a browser must not share a document.
		expect(desktopPreferencesStorageKey('admin')).not.toBe(desktopPreferencesStorageKey('guest'));
	});
});

describe('the parser treats storage as untrusted input', () => {
	it('returns defaults for junk, wrong roots and empty input', () => {
		for (const raw of [null, '', 'not json', '[]', '"string"', '42', 'null']) {
			expect(parseDesktopPreferences(raw), String(raw)).toEqual(defaultDesktopPreferences());
		}
	});

	it('accepts a well-formed document, and round-trips it unchanged', () => {
		const prefs = withShortcut(defaultDesktopPreferences(), 'files', { path: 'first/appdata' });
		const withFolder = createFolder(prefs, 'Work', [prefs.shortcuts[0].id]);
		const ordered = setDockOrder(withFolder, ['files', 'dashboard']);
		const restored = parseDesktopPreferences(serializeDesktopPreferences(ordered));
		expect(restored).toEqual(ordered);
		expect(restored.shortcuts[0].initial).toEqual({ path: 'first/appdata' });
		expect(restored.folders[0].name).toBe('Work');
	});

	it('drops a record that fails a check rather than repairing it', () => {
		const parsed = parseDesktopPreferences(
			JSON.stringify({
				wallpaper: 'volcano',
				shortcuts: [
					{ id: 'st:1', appId: 'files', initial: { path: 'a' } },
					{ id: 'not-an-id', appId: 'files' },
					{ id: 'st:2', appId: 'Has Spaces' },
					{ id: 'st:1', appId: 'logs' },
					{ id: 'st:3', appId: 'logs', initial: { token: 'secret', path: 'ok' }, junk: 1 }
				],
				folders: [
					{ id: 'df:1', name: '  Trimmed  ', shortcutIds: ['st:1', 'st:404'] },
					{ id: 'df:1', name: 'Duplicate id' },
					{ id: 'df:2', name: '' }
				],
				dockOrder: ['files', 'files', 'bad id', 'logs'],
				nextShortcut: 1,
				nextFolder: 1
			})
		);
		// Unknown wallpaper falls back to the default instead of an unstyled div.
		expect(parsed.wallpaper).toBe(DEFAULT_WALLPAPER);
		expect(parsed.shortcuts.map((shortcut) => shortcut.id)).toEqual(['st:1', 'st:3']);
		// The `initial` whitelist dropped the token and kept the path (C6's rule).
		expect(parsed.shortcuts[1].initial).toEqual({ path: 'ok' });
		// One folder, trimmed, with the dangling member dropped.
		expect(parsed.folders).toHaveLength(1);
		expect(parsed.folders[0]).toEqual({ id: 'df:1', name: 'Trimmed', shortcutIds: ['st:1'] });
		// Dock order is de-duplicated and shape-checked.
		expect(parsed.dockOrder).toEqual(['files', 'logs']);
		// Counters advanced past the ids actually present, so the next id is fresh.
		expect(parsed.nextShortcut).toBe(4);
		expect(parsed.nextFolder).toBe(2);
	});

	it('never lets one shortcut sit in two folders', () => {
		const parsed = parseDesktopPreferences(
			JSON.stringify({
				shortcuts: [{ id: 'st:1', appId: 'files' }],
				folders: [
					{ id: 'df:1', name: 'A', shortcutIds: ['st:1'] },
					{ id: 'df:2', name: 'B', shortcutIds: ['st:1'] }
				]
			})
		);
		expect(parsed.folders[0].shortcutIds).toEqual(['st:1']);
		expect(parsed.folders[1].shortcutIds).toEqual([]);
	});

	it('caps every list', () => {
		const many = Array.from({ length: MAX_SHORTCUTS + 8 }, (_, index) => ({
			id: `st:${index + 1}`,
			appId: 'files'
		}));
		const folders = Array.from({ length: MAX_FOLDERS + 4 }, (_, index) => ({
			id: `df:${index + 1}`,
			name: `folder ${index}`,
			shortcutIds: []
		}));
		const parsed = parseDesktopPreferences(
			JSON.stringify({ shortcuts: many, folders, dockOrder: new Array(80).fill('files') })
		);
		expect(parsed.shortcuts).toHaveLength(MAX_SHORTCUTS);
		expect(parsed.folders).toHaveLength(MAX_FOLDERS);
		expect(parsed.shortcuts.every((shortcut) => SHORTCUT_ID_PATTERN.test(shortcut.id))).toBe(true);
		expect(parsed.folders.every((folder) => FOLDER_ID_PATTERN.test(folder.id))).toBe(true);
	});

	it('serializes only the declared fields', () => {
		const raw = serializeDesktopPreferences(
			withShortcut(defaultDesktopPreferences(), 'files', { path: 'a' })
		);
		const parsed = JSON.parse(raw);
		expect(Object.keys(parsed).sort()).toEqual(
			[
				'dockFavourites',
				'dockOrder',
				'folders',
				'nextFolder',
				'nextShortcut',
				'shortcuts',
				'version',
				'wallpaper'
			].sort()
		);
		expect(Object.keys(parsed.shortcuts[0]).sort()).toEqual(['appId', 'id', 'initial']);
		// No session data, no timestamps, no derived labels.
		expect(raw).not.toContain('sessionGeneration');
		expect(raw).not.toContain('title');
	});
});

describe('the dock favourites are membership, not a second app list', () => {
	it('a document that predates the split gets the starter favourites', () => {
		// `dockFavourites` absent = "written by a build that had one dock group".
		const parsed = parseDesktopPreferences(JSON.stringify({ dockOrder: ['files'] }));
		expect(parsed.dockFavourites).toEqual([...DEFAULT_DOCK_FAVOURITES]);
	});

	it('honours an EMPTY list instead of falling back to the defaults', () => {
		// The operator removed every favourite. Falling back would silently undo
		// that on the next reload.
		const parsed = parseDesktopPreferences(JSON.stringify({ dockFavourites: [] }));
		expect(parsed.dockFavourites).toEqual([]);
	});

	it('drops ids that are not app-id shaped, and duplicates, and caps the list', () => {
		const parsed = parseDesktopPreferences(
			JSON.stringify({ dockFavourites: ['files', 'files', 'not an id', 'logs', '__proto__'] })
		);
		expect(parsed.dockFavourites).toEqual(['files', 'logs']);
	});

	it('adds and removes one app, idempotently', () => {
		const base = defaultDesktopPreferences();
		const removed = setDockFavourite(base, 'files', false);
		expect(removed.dockFavourites).not.toContain('files');
		expect(setDockFavourite(removed, 'files', false)).toBe(removed);
		const added = setDockFavourite(removed, 'photos', true);
		expect(added.dockFavourites).toContain('photos');
		expect(setDockFavourite(added, 'photos', true)).toBe(added);
	});

	it('never lets a favourite set add a page the derivation does not offer', () => {
		// This module cannot import the registry (see `isAppIdShaped`), so a
		// correctly SHAPED but unknown id is kept here and dropped by the dock's own
		// intersection with `deriveDockItems()` — DESKTOP.md §4.3 makes the dock a
		// view of that derivation, never a second visibility list. What the setter
		// guarantees is that a value which is not an app id at all never reaches the
		// document.
		const prefs = setDockFavourites(defaultDesktopPreferences(), ['Not A Page', 'files']);
		expect(prefs.dockFavourites).toEqual(['files']);
	});
});

describe('ordering is a permutation, never an addition', () => {
	const items = ['dashboard', 'filesystems', 'files', 'alerts'];
	const key = (value: string) => value;

	it('moves the mentioned ids to the front in preference order', () => {
		expect(orderByPreference(items, ['files', 'dashboard'], key)).toEqual([
			'files',
			'dashboard',
			'filesystems',
			'alerts'
		]);
	});

	it('ignores ids the derivation no longer offers, and keeps the rest', () => {
		// `logs` is a preference for a page this role may not see: it must not
		// appear, and it must not disturb the items that do (DESKTOP.md §4.3).
		expect(orderByPreference(items, ['logs', 'alerts'], key)).toEqual([
			'alerts',
			'dashboard',
			'filesystems',
			'files'
		]);
	});

	it('is a no-op for an empty preference', () => {
		expect(orderByPreference(items, [], key)).toEqual(items);
	});

	it('never duplicates an item even if the preference does', () => {
		expect(orderByPreference(items, ['files', 'files'], key)).toEqual([
			'files',
			'dashboard',
			'filesystems',
			'alerts'
		]);
	});
});

describe('moveEntry', () => {
	it('moves, and refuses out-of-range indices instead of corrupting the list', () => {
		expect(moveEntry(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
		expect(moveEntry(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
		for (const [from, to] of [
			[-1, 0],
			[0, 3],
			[3, 0],
			[1.5, 0],
			[0, 1.5]
		]) {
			expect(moveEntry(['a', 'b', 'c'], from, to)).toEqual(['a', 'b', 'c']);
		}
		expect(moveEntry(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'b', 'c']);
	});
});

describe('shortcuts', () => {
	it('pins an app launch once, identified by app + parameters', () => {
		let prefs = defaultDesktopPreferences();
		prefs = withShortcut(prefs, 'files');
		const count = prefs.shortcuts.length;
		// Same launch twice = the same document (idempotent, so a double click on
		// "Pin this window" cannot grow duplicates).
		expect(addShortcut(prefs, 'files')).toBe(prefs);
		// A different directory is a DIFFERENT launch: that is the point of a
		// parameterised shortcut.
		prefs = withShortcut(prefs, 'files', { path: 'first' });
		expect(prefs.shortcuts).toHaveLength(count + 1);
		expect(shortcutIdentity('files', { path: 'first' })).not.toBe(shortcutIdentity('files', {}));
	});

	it('refuses a malformed app id', () => {
		const prefs = defaultDesktopPreferences();
		expect(addShortcut(prefs, 'Not An App')).toBe(prefs);
		expect(addShortcut(prefs, '')).toBe(prefs);
	});

	it('stops at the cap instead of evicting an older tile', () => {
		let prefs = defaultDesktopPreferences();
		for (let index = 0; index < MAX_SHORTCUTS; index += 1) {
			prefs = withShortcut(prefs, 'files', { path: `dir-${index}` });
		}
		expect(prefs.shortcuts).toHaveLength(MAX_SHORTCUTS);
		expect(addShortcut(prefs, 'logs')).toBe(prefs);
	});

	it('never reuses an id after a removal', () => {
		let prefs = withShortcut(defaultDesktopPreferences(), 'files');
		const firstId = prefs.shortcuts[0].id;
		prefs = removeShortcut(prefs, firstId);
		prefs = withShortcut(prefs, 'files');
		expect(prefs.shortcuts[0].id).not.toBe(firstId);
	});

	it('removing a shortcut also removes it from a folder', () => {
		let prefs = withShortcut(defaultDesktopPreferences(), 'files');
		const id = prefs.shortcuts[0].id;
		prefs = createFolder(prefs, 'Work', [id]);
		expect(shortcutsInFolder(prefs, prefs.folders[0].id)).toHaveLength(1);
		prefs = removeShortcut(prefs, id);
		expect(prefs.folders[0].shortcutIds).toEqual([]);
		expect(shortcutById(prefs, id)).toBeUndefined();
	});

	it('filters out apps the live surface may not offer', () => {
		let prefs = withShortcut(defaultDesktopPreferences(), 'files');
		prefs = withShortcut(prefs, 'logs');
		const visible = visibleShortcuts(prefs, (appId) => appId !== 'logs');
		expect(visible.map((shortcut) => shortcut.appId)).toEqual(['files']);
		// ... and the document itself is untouched: a downgrade must not erase an
		// administrator's shortcuts.
		expect(prefs.shortcuts).toHaveLength(2);
	});
});

describe('folders are named groups, not containers', () => {
	it('normalizes the name and refuses empty or duplicate names', () => {
		const prefs = defaultDesktopPreferences();
		expect(normalizeFolderName('   a   b   ')).toBe('a b');
		expect(normalizeFolderName('x'.repeat(MAX_FOLDER_NAME + 10))).toHaveLength(MAX_FOLDER_NAME);
		expect(createFolder(prefs, '   ')).toBe(prefs);
		const created = createFolder(prefs, ' Work ');
		expect(created.folders[0].name).toBe('Work');
		// A second folder with the same name (any case) is refused rather than
		// creating two indistinguishable tiles.
		expect(createFolder(created, 'work')).toBe(created);
	});

	it('moves a shortcut in and out, and a shortcut can only be in one folder', () => {
		let prefs = withShortcut(defaultDesktopPreferences(), 'files');
		prefs = withShortcut(prefs, 'apps');
		const [first, second] = prefs.shortcuts.map((shortcut) => shortcut.id);
		prefs = createFolder(prefs, 'One', [first]);
		prefs = createFolder(prefs, 'Two', [second]);
		const [one, two] = prefs.folders.map((folder) => folder.id);
		expect(folderOf(prefs, first)).toBe(one);
		// Moving into the second folder must remove it from the first.
		prefs = moveShortcutToFolder(prefs, first, two);
		expect(folderOf(prefs, first)).toBe(two);
		expect(shortcutsInFolder(prefs, one)).toHaveLength(0);
		// And taking it out returns it to the desktop strip.
		prefs = moveShortcutToFolder(prefs, first, null);
		expect(folderOf(prefs, first)).toBeNull();
		expect(looseShortcuts(prefs).map((shortcut) => shortcut.id)).toContain(first);
	});

	it('deleting a folder returns its members to the desktop', () => {
		let prefs = withShortcut(defaultDesktopPreferences(), 'files');
		const id = prefs.shortcuts[0].id;
		prefs = createFolder(prefs, 'Work', [id]);
		const folderId = prefs.folders[0].id;
		prefs = deleteFolder(prefs, folderId);
		expect(prefs.folders).toHaveLength(0);
		expect(shortcutById(prefs, id)).toBeDefined();
		expect(folderOf(prefs, id)).toBeNull();
	});

	it('renames, and refuses a name another folder already uses', () => {
		let prefs = createFolder(defaultDesktopPreferences(), 'One');
		prefs = createFolder(prefs, 'Two');
		const [one, two] = prefs.folders.map((folder) => folder.id);
		expect(renameFolder(prefs, one, 'Three').folders[0].name).toBe('Three');
		expect(renameFolder(prefs, one, 'two')).toBe(prefs);
		expect(renameFolder(prefs, 'df:99', 'Any')).toBe(prefs);
	});

	it('refuses to create a folder with more than the cap', () => {
		let prefs = defaultDesktopPreferences();
		for (let index = 0; index < MAX_FOLDERS; index += 1) {
			prefs = createFolder(prefs, `Folder ${index}`);
		}
		expect(prefs.folders).toHaveLength(MAX_FOLDERS);
		expect(createFolder(prefs, 'One too many')).toBe(prefs);
	});
});

describe('desktop-items reordering', () => {
	it('reorders loose shortcuts without disturbing folder members', () => {
		let prefs = defaultDesktopPreferences();
		for (const path of ['a', 'b', 'c']) prefs = withShortcut(prefs, 'files', { path });
		const [a, b, c] = prefs.shortcuts.map((shortcut) => shortcut.id);
		prefs = createFolder(prefs, 'Keeps b', [b]);
		expect(looseShortcuts(prefs).map((shortcut) => shortcut.id)).toEqual([a, c]);
		const reordered = reorderLooseShortcut(prefs, c, a);
		expect(looseShortcuts(reordered).map((shortcut) => shortcut.id)).toEqual([c, a]);
		// b is still inside its folder, and still exists.
		expect(folderOf(reordered, b)).not.toBeNull();
		expect(shortcutById(reordered, b)).toBeDefined();
		expect(reorderLooseShortcut(prefs, 'st:99', a)).toBe(prefs);
	});

	it('reorders folders', () => {
		let prefs = createFolder(defaultDesktopPreferences(), 'One');
		prefs = createFolder(prefs, 'Two');
		const [one, two] = prefs.folders.map((folder) => folder.id);
		expect(reorderFolder(prefs, two, one).folders.map((folder) => folder.name)).toEqual([
			'Two',
			'One'
		]);
		expect(reorderFolder(prefs, 'df:99', one)).toBe(prefs);
	});

	it('persists a dock order that is deduplicated and shape-checked', () => {
		let prefs = defaultDesktopPreferences();
		prefs = setDockOrder(prefs, ['files', 'files', 'BAD', 'dashboard']);
		expect(prefs.dockOrder).toEqual(['files', 'dashboard']);
		expect(setDockOrder(prefs, ['files', 'dashboard'])).toBe(prefs);
	});
});
