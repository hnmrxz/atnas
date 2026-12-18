import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesPage from '../routes/files/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { contextMenuItems, type FileMenuActionId } from './files-context-menu';

// `/files` needs `$app/navigation` (the view imports `goto`) and `$app/state`
// (the route adapter reads the query), neither of which this vitest setup
// provides — so the page is rendered through `svelte/server` with those two
// modules mocked, exactly as `files.page.test.ts` already does.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://atnas.test/files') } }));

// What these tests can prove: the page mounts in both locales with the menu
// closed, that the context-menu path is actually wired to the listing and the
// grid, that the empty-space decision is in the source, that every entry the
// menu can render has a catalogue string in both locales, and that the undo
// offers exist where they belong.
//
// What needs a browser: that a right-click reaches the handler, that the panel
// paints at the click position, that focus really moves between entries and
// returns to the row on Escape, that window blur / scroll / resize close it,
// and that pressing the toast's button really restores the file.

// The documented behaviour lives in the view (the route file is a two-line
// adapter), so the structural guards read the view's source.
const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');
const LISTING_FILE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesListing.svelte');
const MENU = join(process.cwd(), 'src', 'lib', 'components', 'FileContextMenu.svelte');
const source = readFileSync(PAGE, 'utf8');
const listing = readFileSync(LISTING_FILE, 'utf8');
const menuSource = readFileSync(MENU, 'utf8');

beforeEach(() => {
	i18n.set('en');
});

afterEach(() => {
	i18n.set('en');
});

describe('files page: mounts with the menu closed, both locales', () => {
	it('renders in English without a menu in the markup', () => {
		const body = render(FilesPage).body;
		expect(body).toContain('Recycle bin');
		// The panel is conditional on state the page only enters on a gesture.
		expect(body).not.toContain('role="menu"');
	});

	it('renders in Chinese without a menu in the markup', () => {
		i18n.set('zh-CN');
		const body = render(FilesPage).body;
		expect(body).toContain('回收站');
		expect(body).not.toContain('role="menu"');
	});
});

describe('files page: the context menu is wired to both views', () => {
	it('opens from a right-click on a list row', () => {
		expect(listing).toContain('oncontextmenu={(e) => onRowContextMenu(e, entry)}');
		expect(source).toContain('onRowContextMenu={onRowContextMenu}');
		expect(source).toContain('function onRowContextMenu(');
	});

	it('opens from the ContextMenu key and Shift+F10, not from right-click alone', () => {
		// A right-click-only menu is unreachable for a keyboard user; both
		// gestures go through the same `openMenuFor`. The row now routes its one
		// keydown through the keyboard-navigation handler first, which leaves
		// the context-menu keys to `onRowMenuKey` (the first line of that
		// handler), so the wiring is still asserted here.
		expect(listing).toContain('onRowMenuKey(e, entry)');
		expect(source).toContain('onRowMenuKey={onRowMenuKey}');
		expect(source).toContain('isContextMenuKey(event.key, event.shiftKey)');
	});

	it('passes the grid the same two handlers', () => {
		expect(listing).toContain('onContextMenu={onGridContextMenu}');
		expect(listing).toContain('onMenuKey={onGridMenuKey}');
		expect(source).toContain('onGridContextMenu={onGridContextMenu}');
		expect(source).toContain('onGridMenuKey={onGridMenuKey}');
		const grid = readFileSync(
			join(process.cwd(), 'src', 'lib', 'components', 'FilesGrid.svelte'),
			'utf8'
		);
		expect(grid).toContain('oncontextmenu={(event) => onContextMenu?.(event, entry)}');
		expect(grid).toContain('onkeydown={(event) => onMenuKey?.(event, entry)}');
	});

	it('does not open on empty space', () => {
		// The decision, made explicit: the listing container has no contextmenu
		// handler, so a right-click on the background keeps the browser's own
		// menu. The toolbar and the mobile bar already carry Upload and New
		// Folder as permanent, keyboard-reachable controls, so a second menu there
		// would make the same gesture mean two different things a few pixels
		// apart. The test fails if a handler is ever attached to the region.
		const region = listing.slice(
			listing.indexOf('<div\n\tclass="surface relative min-h-24"'),
			// The table opening tag now carries the grid roles on following
			// lines, so the anchor is the tag itself rather than the old
			// single-line form. The region under test (the listing wrapper and
			// its drop overlay/empty states) is unchanged.
			listing.indexOf('<table')
		);
		expect(region.length, 'listing region not found').toBeGreaterThan(500);
		expect(region).not.toContain('oncontextmenu');
		expect(region).toContain('role="region"');
	});

	it('keeps touch on the mobile action bar rather than long-pressing', () => {
		expect(source).toContain('shouldOpenContextMenu({ pointerType })');
		// The bar is still rendered, so the decision does not remove the touch
		// path it defers to.
		expect(source).toContain('<FilesMobileActionBar');
	});

	it('runs exactly the ids the rule module can emit', () => {
		const emitted: FileMenuActionId[] = [
			'open',
			'download',
			'properties',
			'rename',
			'batchRename',
			'copy',
			'move',
			'compress',
			'extract',
			'share',
			'permissions',
			'delete'
		];
		for (const id of emitted) {
			expect(source, `runMenuAction has no case for ${id}`).toContain(`case '${id}':`);
		}
	});

	it('renders the panel outside the listing and needs no portal root', () => {
		// `fixed` inside a table cell would be clipped by the scroll container.
		const menuAt = source.indexOf('<FileContextMenu');
		const tableAt = source.indexOf('<table class="w-full text-sm">');
		expect(menuAt).toBeGreaterThan(tableAt);
		// No layout change was needed for this, and `+layout.svelte` is not ours.
		expect(menuSource).toContain('fixed z-[60]');
	});

	it('gives the panel the accessibility conventions of the shell menus', () => {
		expect(menuSource).toContain('role="menu"');
		expect(menuSource).toContain('aria-label={label}');
		expect(menuSource).toContain('role="menuitem"');
		expect(menuSource).toContain('tabindex={-1}');
		// Keyboard movement reuses the shell's tested arithmetic.
		expect(menuSource).toContain('nextMenuFocusIndex(');
		expect(menuSource).toContain('isMenuNavKey(');
		// Every close trigger the brief asks for.
		expect(menuSource).toContain("event.key === 'Escape'");
		expect(menuSource).toContain("addEventListener('pointerdown', onPointerDown, true)");
		expect(menuSource).toContain("addEventListener('blur', onBlur)");
		expect(menuSource).toContain("addEventListener('scroll', onScroll, true)");
		expect(menuSource).toContain("addEventListener('resize', onResize)");
	});

	it('keeps a refused entry focusable and prints its reason', () => {
		// `aria-disabled`, never the native `disabled` attribute: a natively
		// disabled control cannot be focused, so its reason could not be read.
		expect(menuSource).toContain('aria-disabled=');
		expect(menuSource).not.toContain('disabled={!item.enabled}');
		expect(menuSource).toContain('i18n.t(item.reasonKey)');
	});

	it('returns focus to where the menu was opened', () => {
		expect(source).toContain('menuAnchor?.focus({ preventScroll: true })');
		// Focus is restored before the panel unmounts, or it is lost.
		const close = source.slice(source.indexOf('function closeMenu()'));
		const focusAt = close.indexOf('menuAnchor?.focus');
		const clearAt = close.indexOf('menu = null');
		expect(focusAt).toBeGreaterThan(-1);
		expect(focusAt).toBeLessThan(clearAt);
	});
});

describe('files page: the selection rule is applied deliberately', () => {
	it('settles the selection before capturing the menu target', () => {
		const body = source.slice(source.indexOf('function openMenuFor('));
		expect(body).toContain('resolveContextSelection(entry.name, selected)');
		expect(body).toContain('replaceSelection');
		// The rows are captured once, so a refresh cannot retarget an open menu.
		expect(body).toContain('menu = { x, y, rows }');
	});
});

describe('files page: undo offers', () => {
	it('offers undo for each reversible Files action', () => {
		for (const action of [
			'files.delete',
			'files.bulkDelete',
			'files.rename',
			'files.move',
			'files.copy',
			'files.permissions'
		]) {
			expect(source, `no inverse is built for ${action}`).toContain(`buildInverse('${action}'`);
		}
	});

	it('labels a delete undo "Restore" and everything else "Undo"', () => {
		// The button says what it does. `files.restore` is the existing string.
		const deleteOffer = source.slice(source.indexOf("buildInverse('files.delete'"));
		expect(deleteOffer.slice(0, 400)).toContain("'files.restore'");
		expect(source).toContain("labelKey = 'undo.action'");
	});

	it('never offers undo for a destructive action', () => {
		for (const action of ['files.deletePermanent', 'files.trashEmpty', 'files.overwrite']) {
			expect(source, `${action} must not be undoable`).not.toContain(`buildInverse('${action}'`);
		}
		// Emptying the bin is offered a confirmation, never an undo.
		expect(source).toContain('emptyTrashConfirm = true');
	});

	it('bounds every offer with the deadline', () => {
		expect(source).toContain('boundedUndo(undoDeadline()');
		expect(source).toContain("i18n.t(labelKey)");
	});

	it('re-checks a mode change before reverting it', () => {
		expect(source).toContain('modeUndoCheck(current, appliedOctal)');
		expect(source).toContain('/api/files/stat?path=');
		expect(source).toContain("i18n.t('undo.modeChanged')");
		expect(source).toContain("i18n.t('undo.modeUnreadable')");
	});

	it('offers no mode undo when the same save also changed ownership', () => {
		expect(source).toContain('modeChanged &&');
		expect(source).toContain('!ownerChanged');
	});

	it('does not offer to undo a copy that failed or was only partly done', () => {
		// Only jobs started here, that finished, and that recorded no item error.
		// A refused item's destination was never created and may be a pre-existing
		// file, so deleting it would be the wrong inverse.
		expect(source).toContain("job.state !== 'succeeded'");
		expect(source).toContain('copyUndoTargets[job.id] === undefined');
		expect(source).toContain('progress.error_count === 0');
		expect(source).toContain('progress.errors.length === 0');
	});
});

describe('files page: the menu catalogue', () => {
	// Every label a menu entry can carry, plus the new page-level strings. All of
	// them must exist in both locales (the catalogues are also checked
	// globally by catalogs.test.ts; this asserts the page references them).
	const KEYS = [
		'files.menu.labelOne',
		'files.menu.labelMany',
		'files.menu.readOnly',
		'files.share.action',
		'files.toast.trashed',
		'files.toast.trashedMany',
		'files.toast.renamed',
		'files.toast.batchRenamed',
		'files.toast.movedOne',
		'files.toast.movedMany',
		'files.toast.copiedOne',
		'files.toast.copiedMany',
		'files.toast.modeChanged',
		'undo.expired',
		'undo.modeChanged',
		'undo.modeUnreadable'
	];

	it('defines every new key in both locales', () => {
		for (const key of KEYS) {
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN ${key} is still English`).not.toBe(
				catalogs.en[key]
			);
		}
	});

	it('references them from the page, the rule module or the inventory', () => {
		const ruleModule = readFileSync(join(process.cwd(), 'src', 'lib', 'files-context-menu.ts'), 'utf8');
		// `undo.expired` is raised by the inventory itself, not by a page.
		const inventory = readFileSync(join(process.cwd(), 'src', 'lib', 'undo.ts'), 'utf8');
		for (const key of KEYS) {
			const used =
				source.includes(`'${key}'`) ||
				ruleModule.includes(`'${key}'`) ||
				inventory.includes(`'${key}'`);
			expect(used, `nothing references ${key}`).toBe(true);
		}
	});

	it('carries Simplified Chinese, not a copy of the English string', () => {
		for (const key of KEYS) {
			expect(catalogs['zh-CN'][key], `zh-CN ${key} is not Chinese`).toMatch(/[\u4e00-\u9fff]/);
		}
	});

	it('names every menu entry through a key the catalogues have', () => {
		// Enumerate the entries the rule module really emits for a few targets and
		// check each label, rather than trusting the source list above.
		const targets = [
			{ target: { count: 1, single: { isDir: false, isZip: true } }, atRoot: false, external: false, snapshot: false, canShare: true },
			{ target: { count: 2, single: null }, atRoot: false, external: false, snapshot: true, canShare: true },
			{ target: { count: 1, single: { isDir: true, isZip: false } }, atRoot: true, external: false, snapshot: false, canShare: false }
		];
		for (const view of targets) {
			for (const item of contextMenuItems(view)) {
				expect(catalogs.en[item.labelKey], `en ${item.labelKey}`).toBeTruthy();
				expect(catalogs['zh-CN'][item.labelKey], `zh-CN ${item.labelKey}`).toBeTruthy();
				if (item.reasonKey) {
					expect(catalogs.en[item.reasonKey], `en ${item.reasonKey}`).toBeTruthy();
					expect(catalogs['zh-CN'][item.reasonKey], `zh-CN ${item.reasonKey}`).toBeTruthy();
				}
			}
		}
	});
});
