import { describe, expect, it } from 'vitest';
import {
	MENU_ITEM_HEIGHT,
	MENU_PADDING,
	MENU_READ_ONLY_REASON,
	MENU_WIDTH,
	clampMenuPosition,
	contextMenuItems,
	enabledMenuIds,
	isContextMenuKey,
	menuHeight,
	nextMenuFocusIndex,
	resolveContextSelection,
	shouldOpenContextMenu,
	type ContextMenuItem,
	type FileMenuActionId,
	type MenuView
} from './files-context-menu';
import type { MenuNavKey } from './menu-nav';

// Real logic tests, no DOM: the menu's contents, its selection rule, its
// keyboard arithmetic and its placement are all pure functions, so every
// assertion below runs the code the page runs. What a browser is still needed
// for is that the panel renders at those coordinates, that focus really moves,
// and that a right-click reaches the handler at all.

function view(over: Partial<MenuView> = {}): MenuView {
	return {
		target: { count: 1, single: { isDir: false, isZip: false } },
		atRoot: false,
		external: false,
		snapshot: false,
		canShare: true,
		...over
	};
}

function ids(items: readonly ContextMenuItem[]): FileMenuActionId[] {
	return items.map((item) => item.id);
}

function byId(items: readonly ContextMenuItem[], id: FileMenuActionId): ContextMenuItem {
	const item = items.find((candidate) => candidate.id === id);
	if (!item) throw new Error(`menu has no ${id} entry`);
	return item;
}

describe('context menu contents: one plain file', () => {
	const items = contextMenuItems(view());

	it('offers open, download, properties, the mutations, and delete last', () => {
		expect(ids(items)).toEqual([
			'open',
			'download',
			'properties',
			'rename',
			'copy',
			'move',
			'compress',
			'share',
			'permissions',
			'delete'
		]);
	});

	it('offers no extract for a file that is not an archive', () => {
		// Not "disabled with a reason": extraction is not an action this object
		// could ever have. A greyed row on every ordinary file is noise.
		expect(ids(items)).not.toContain('extract');
	});

	it('offers no single-entry actions for a selection', () => {
		const multi = contextMenuItems(view({ target: { count: 3, single: null } }));
		expect(ids(multi)).toEqual(['batchRename', 'copy', 'move', 'compress', 'delete']);
		for (const single of ['open', 'download', 'properties', 'rename', 'extract', 'share', 'permissions']) {
			expect(ids(multi), `multi-selection kept ${single}`).not.toContain(single);
		}
	});

	it('labels every entry through a catalogue key', () => {
		for (const item of items) {
			expect(item.labelKey).toMatch(/^(files|common)\./);
		}
	});
});

describe('context menu contents: what the target is', () => {
	it('offers Open but not Download for a folder', () => {
		const items = contextMenuItems(view({ target: { count: 1, single: { isDir: true, isZip: false } } }));
		expect(ids(items)).toContain('open');
		expect(ids(items)).not.toContain('download');
	});

	it('offers Extract for a .zip file, and only then', () => {
		const zip = contextMenuItems(view({ target: { count: 1, single: { isDir: false, isZip: true } } }));
		expect(ids(zip)).toContain('extract');
		const dir = contextMenuItems(view({ target: { count: 1, single: { isDir: true, isZip: true } } }));
		// A directory named `*.zip` is still a directory: nothing to unzip.
		expect(ids(dir)).not.toContain('extract');
	});

	it('offers no batch rename to one row, and no single rename to several', () => {
		expect(ids(contextMenuItems(view()))).not.toContain('batchRename');
		const multi = contextMenuItems(view({ target: { count: 2, single: null } }));
		expect(ids(multi)).toContain('batchRename');
		expect(ids(multi)).not.toContain('rename');
	});

	it('offers Share only where the page does', () => {
		expect(ids(contextMenuItems(view()))).toContain('share');
		expect(ids(contextMenuItems(view({ canShare: false })))).not.toContain('share');
		// An external drive is read-only and the page never offers a share of it.
		expect(ids(contextMenuItems(view({ external: true })))).not.toContain('share');
		// A snapshot file can be shared: creating a link only reads it.
		const snapshot = contextMenuItems(view({ snapshot: true }));
		expect(ids(snapshot)).toContain('share');
		expect(byId(snapshot, 'share').enabled).toBe(true);
	});

	it('produces nothing at all for an empty target', () => {
		// The page's answer to "right-click on empty space": no target, no menu.
		expect(contextMenuItems(view({ target: { count: 0, single: null } }))).toEqual([]);
	});
});

describe('context menu contents: a read-only tree', () => {
	const items = contextMenuItems(view({ snapshot: true, target: { count: 1, single: { isDir: false, isZip: true } } }));

	it('keeps every entry in place instead of dropping the mutations', () => {
		// The menu must not change shape between a writable folder and a
		// snapshot; the operator sees the same list and reads why each item is
		// refused.
		expect(ids(items)).toEqual([
			'open',
			'download',
			'properties',
			'rename',
			'copy',
			'move',
			'compress',
			'extract',
			'share',
			'permissions',
			'delete'
		]);
	});

	it('disables every mutating entry with the read-only reason', () => {
		for (const id of ['rename', 'move', 'compress', 'extract', 'permissions', 'delete'] as const) {
			const item = byId(items, id);
			expect(item.enabled, `${id} is offered in a snapshot`).toBe(false);
			expect(item.reasonKey, `${id} has no reason`).toBe(MENU_READ_ONLY_REASON);
		}
	});

	it('leaves the read-only-safe entries enabled', () => {
		// Opening, downloading, inspecting, sharing and copying out of a snapshot
		// are reads.
		for (const id of ['open', 'download', 'properties', 'copy', 'share'] as const) {
			const item = byId(items, id);
			expect(item.enabled, `${id} should stay available`).toBe(true);
			expect(item.reasonKey, `${id} carries a reason while enabled`).toBeUndefined();
		}
	});

	it('treats an external drive the same way', () => {
		const external = contextMenuItems(view({ external: true }));
		expect(byId(external, 'delete').enabled).toBe(false);
		expect(byId(external, 'copy').enabled).toBe(true);
		// Properties reads the entry, so an external (read-only) drive still has it.
		expect(byId(external, 'properties').enabled).toBe(true);
	});

	it('exposes exactly the runnable ids', () => {
		expect(enabledMenuIds(items)).toEqual(['open', 'download', 'properties', 'copy', 'share']);
	});
});

describe('context menu contents: the filesystem root', () => {
	it('offers only Open for a storage root', () => {
		const items = contextMenuItems(
			view({ atRoot: true, target: { count: 1, single: { isDir: true, isZip: false } } })
		);
		expect(ids(items)).toEqual(['open']);
		expect(items[0].enabled).toBe(true);
	});

	it('offers nothing when the root row is not a directory', () => {
		expect(contextMenuItems(view({ atRoot: true }))).toEqual([]);
	});
});

describe('right-click selection rule', () => {
	const selected = new Set(['a.txt', 'b.txt', 'c.txt']);

	it('keeps the selection when the pressed row is inside it', () => {
		expect(resolveContextSelection('b.txt', selected)).toEqual({
			names: ['a.txt', 'b.txt', 'c.txt'],
			replaceSelection: false
		});
	});

	it('selects just the pressed row when it is outside the selection', () => {
		expect(resolveContextSelection('d.txt', selected)).toEqual({
			names: ['d.txt'],
			replaceSelection: true
		});
	});

	it('selects the row when nothing is selected', () => {
		expect(resolveContextSelection('a.txt', new Set())).toEqual({
			names: ['a.txt'],
			replaceSelection: true
		});
	});
});

describe('keyboard model', () => {
	const items = contextMenuItems(view());
	const keys: MenuNavKey[] = ['ArrowDown', 'ArrowUp', 'Home', 'End'];

	it('walks every rendered entry, disabled ones included', () => {
		// The read-only target keeps all ten entries for a plain file, none of
		// them skipped: a disabled entry is focusable so its reason can be read.
		const readOnly = contextMenuItems(view({ snapshot: true }));
		expect(readOnly).toHaveLength(10);
		expect(nextMenuFocusIndex(-1, readOnly, 'ArrowDown')).toBe(0);
		expect(nextMenuFocusIndex(readOnly.length - 1, readOnly, 'ArrowDown')).toBe(0);
	});

	it('treats "nothing focused" as before the first entry', () => {
		expect(nextMenuFocusIndex(-1, items, 'ArrowDown')).toBe(0);
		expect(nextMenuFocusIndex(-1, items, 'ArrowUp')).toBe(items.length - 1);
	});

	it('wraps in both directions', () => {
		expect(nextMenuFocusIndex(0, items, 'ArrowUp')).toBe(items.length - 1);
		expect(nextMenuFocusIndex(items.length - 1, items, 'ArrowDown')).toBe(0);
	});

	it('jumps to the ends with Home and End', () => {
		expect(nextMenuFocusIndex(4, items, 'Home')).toBe(0);
		expect(nextMenuFocusIndex(2, items, 'End')).toBe(items.length - 1);
	});

	it('recovers from a stale index after the contents changed', () => {
		for (const key of keys) {
			const next = nextMenuFocusIndex(99, items, key);
			expect(next).toBeGreaterThanOrEqual(0);
			expect(next).toBeLessThan(items.length);
		}
	});

	it('has no index for an empty menu', () => {
		expect(nextMenuFocusIndex(-1, [], 'ArrowDown')).toBe(-1);
	});
});

describe('opening gestures', () => {
	it('opens for a mouse and for an event with no pointer type', () => {
		expect(shouldOpenContextMenu({ pointerType: 'mouse' })).toBe(true);
		expect(shouldOpenContextMenu({ pointerType: 'pen' })).toBe(true);
		// Firefox reports no pointerType on `contextmenu`.
		expect(shouldOpenContextMenu({})).toBe(true);
	});

	it('leaves a touch long-press to the browser', () => {
		expect(shouldOpenContextMenu({ pointerType: 'touch' })).toBe(false);
	});

	it('accepts the ContextMenu key and Shift+F10, and nothing else', () => {
		expect(isContextMenuKey('ContextMenu', false)).toBe(true);
		expect(isContextMenuKey('ContextMenu', true)).toBe(true);
		expect(isContextMenuKey('F10', true)).toBe(true);
		// A bare F10 is not a context-menu request.
		expect(isContextMenuKey('F10', false)).toBe(false);
		expect(isContextMenuKey('Enter', false)).toBe(false);
	});
});

describe('placement', () => {
	const base = {
		x: 100,
		y: 100,
		width: MENU_WIDTH,
		height: menuHeight(10),
		viewportWidth: 1280,
		viewportHeight: 800
	};

	it('opens at the press point when it fits', () => {
		expect(clampMenuPosition(base)).toEqual({ left: 100, top: 100 });
	});

	it('flips back inside the right and bottom edges', () => {
		expect(clampMenuPosition({ ...base, x: 1270, y: 795 })).toEqual({
			left: 1280 - MENU_WIDTH - 8,
			top: 800 - menuHeight(10) - 8
		});
	});

	it('pins to the margin when the viewport is smaller than the panel', () => {
		expect(
			clampMenuPosition({ ...base, x: 40, y: 40, viewportWidth: 100, viewportHeight: 100 })
		).toEqual({ left: 8, top: 8 });
	});

	it('counts one row per entry plus the panel padding', () => {
		expect(menuHeight(0)).toBe(MENU_PADDING);
		expect(menuHeight(3)).toBe(3 * MENU_ITEM_HEIGHT + MENU_PADDING);
	});
});
