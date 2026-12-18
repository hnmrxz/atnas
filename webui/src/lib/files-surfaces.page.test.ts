/**
 * The files view's R2 surfaces (A8/A9/A12/A13/A14) — structural guards.
 *
 * `smoke-desktop.mjs` is the behavioural proof (it drives a real browser); this
 * file proves the WIRING the browser gate cannot inspect: that the New Folder /
 * Rename / Batch rename dialogs render through the project's dialog composition
 * (not a hand-rolled overlay), that they are per instance, that the properties
 * panel is the drawer primitive, that every close path goes through the shared
 * unsaved guard, and that the dialog paints on the layer that keeps the shell's
 * confirm above it.
 *
 * Comments are stripped before asserting: every claim below is also explained in
 * prose in the same file, and matching the prose would let the gate pass while the
 * code regressed.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// `$lib/appRegistry` imports the real route components (a window hosts the page,
// it does not copy it), and the route adapters import SvelteKit's virtual
// modules, which only exist inside a SvelteKit build.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

import { catalogs } from './i18n/catalogs';
import { appInstances, isDesktopPageId } from './appRegistry';
import { contextMenuItems } from './files-context-menu';

const SRC = join(process.cwd(), 'src');
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8');

/** Comments and `<script>` prose blanked so documentation cannot satisfy a check. */
function codeOnly(source: string): string {
	return source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}

const VIEW_RAW = read('lib', 'components', 'files', 'FilesView.svelte');
const VIEW = codeOnly(VIEW_RAW);
const ENTRY_RAW = read('lib', 'components', 'files', 'FilesEntryDialogs.svelte');
const ENTRY = codeOnly(ENTRY_RAW);
const ARCHIVE = codeOnly(read('lib', 'components', 'files', 'FilesArchiveDialogs.svelte'));
const DIALOG = codeOnly(read('lib', 'components', 'files', 'FileDialog.svelte'));
const DRAWER = codeOnly(read('lib', 'components', 'files', 'FilePropertiesDrawer.svelte'));
const MENU = read('lib', 'components', 'FileContextMenu.svelte');
const MENU_RULES = read('lib', 'files-context-menu.ts');

/** The New Folder dialog's markup, from its marker to the rename dialog's. */
function newFolderBlock(): string {
	const from = ENTRY_RAW.indexOf('<!-- New folder modal');
	const to = ENTRY_RAW.indexOf('<!-- Rename modal');
	expect(from, 'the New Folder dialog marker is missing').toBeGreaterThan(-1);
	expect(to, 'the Rename dialog marker is missing').toBeGreaterThan(from);
	return ENTRY_RAW.slice(from, to);
}

describe('A8: New Folder / Rename / Batch rename are MODALS', () => {
	it('the view renders the three surfaces through the dialog composition', () => {
		// Three call sites, each bound to its own state — not a second overlay.
		const callSites = [...ENTRY.matchAll(/<FileDialog/g), ...ARCHIVE.matchAll(/<FileDialog/g)];
		expect(callSites).toHaveLength(3);
		for (const binding of ['bind:open={newFolderOpen}', 'bind:open={renameOpen}']) {
			expect(ENTRY, `the entry dialogs do not bind ${binding}`).toContain(binding);
		}
		expect(VIEW).toContain('bind:newFolderOpen');
		expect(VIEW).toContain('bind:renameOpen');
		expect(ARCHIVE, 'the archive dialogs do not bind bind:open={batchOpen}').toContain('bind:open={batchOpen}');
		expect(VIEW).toContain('bind:batchOpen');
	});

	it('the inline new-folder field is gone, and its replacement has a real input', () => {
		// The old implementation was an inline row behind `{#if showMkdir}`.
		expect(VIEW).not.toContain('showMkdir');
		expect(VIEW).not.toContain('newFolderField');
		// The field now lives INSIDE the dialog, through the <Input> primitive (no
		// new native <input>: the ratchet has no headroom for one).
		expect(ENTRY).toContain('data-files-new-folder-input');
		expect(ENTRY).toContain('files-new-folder-name-{instanceId}');
		// The dialog is what A8 looks for: the primitive's own slot + role.
		expect(DIALOG).toContain('data-slot="dialog-content"');
		expect(DIALOG).toContain('DialogPrimitive.Content');
	});

	it('the validation message is rendered inside the dialog', () => {
		// "A name is required." next to the field, not beside the toolbar.
		const block = newFolderBlock();
		expect(block).toContain('role="alert"');
		expect(block).toContain("{i18n.t('files.batchRename.problem.empty')}");
		expect(block).toContain("{i18n.t('common.create')}");
		expect(block).toContain('autofocus');
		expect(ENTRY).toContain("{i18n.t('files.renameUnchanged')}");
	});

	it('the dialog derives its own dismiss-stack id per instance', () => {
		expect(DIALOG).toContain('id = `files-dialog-${uid}`');
		expect(DIALOG).toContain('$props.id()');
	});
});

describe('A9: properties open a DRAWER from the context menu', () => {
	it('the row context menu offers a Properties entry before the permissions editor', () => {
		const items = contextMenuItems({
			target: { count: 1, single: { isDir: true, isZip: false } },
			atRoot: false,
			external: false,
			snapshot: false,
			canShare: true
		});
		const ids = items.map((item) => item.id);
		expect(ids).toContain('properties');
		// The acceptance gate clicks the FIRST menu item whose text matches
		// /^(Properties|属性|Details|…|Permissions|权限)$/, so the read-only
		// inspection entry has to come before the permissions EDITOR.
		expect(ids.indexOf('properties')).toBeLessThan(ids.indexOf('permissions'));
		expect(items.find((item) => item.id === 'properties')?.labelKey).toBe(
			'files.properties.action'
		);
	});

	it('the menu renders an icon for every action id (the Record is exhaustive)', () => {
		expect(MENU).toContain('properties: Info');
		expect(MENU_RULES).toContain("id: 'properties'");
		expect(MENU_RULES).toContain("labelKey: 'files.properties.action'");
	});

	it('the view opens the drawer from the menu action, via the stat endpoint', () => {
		expect(VIEW).toContain("case 'properties':");
		expect(VIEW).toContain('void openProperties(one)');
		expect(VIEW).toContain('/api/files/stat?path=');
		expect(VIEW).toContain('<FilePropertiesDrawer');
	});

	it('the properties panel is the drawer primitive, not a centred dialog', () => {
		expect(DRAWER).toContain("from '$lib/components/ui/drawer'");
		expect(DRAWER).toContain('<Drawer');
		// A drawer is edge-anchored by the primitive; this file must not carry its
		// own full-viewport overlay (the overlay ratchet would also fail).
		expect(DRAWER).not.toContain('fixed inset-0');
		expect(DRAWER).not.toContain('role="dialog"');
		// It names the entry it describes (A9's text assertion).
		expect(DRAWER).toContain('title={entry?.name');
	});

	it('the permissions editor stays a separate surface', () => {
		// The drawer only offers a button to the existing dialog.
		expect(DRAWER).toContain('onopenpermissions');
		expect(VIEW).toContain('void openPermissions(target)');
	});
});

describe('A12/A13/A14: Escape, focus and the unsaved guard', () => {
	it('the dialog registers on the dismiss stack and gates Escape on it', () => {
		expect(DIALOG).toContain('surfaceLease(');
		expect(DIALOG).toContain('lease.sync(open)');
		expect(DIALOG).toContain('return () => lease.dispose()');
		expect(DIALOG).toContain('isTopSurface(');
		expect(DIALOG).toContain('event.preventDefault()');
		// One arbiter: no second document listener, no svelte:window key handler.
		expect(DIALOG).not.toContain("document.addEventListener('keydown'");
		expect(DIALOG).not.toContain('<svelte:window');
	});

	it('every close path asks the shared guard (the guard is not hand-rolled)', () => {
		for (const surface of ['newFolderGuard', 'renameGuard']) {
			expect(VIEW, `${surface} is not created`).toContain(`${surface} = createUnsavedGuard(`);
		}
		expect(VIEW, 'newFolderGuard is not passed to the entry dialogs').toContain('onBeforeCloseNewFolder={() => newFolderGuard.confirmClose()}');
		expect(VIEW, 'renameGuard is not passed to the entry dialogs').toContain('onBeforeCloseRename={() => renameGuard.confirmClose()}');
		expect(ENTRY, 'newFolderGuard callback is not consulted on close').toContain('onBeforeClose={onBeforeCloseNewFolder}');
		expect(ENTRY, 'renameGuard callback is not consulted on close').toContain('onBeforeClose={onBeforeCloseRename}');
		expect(VIEW, 'batchRenameGuard is not created').toContain('batchRenameGuard = createUnsavedGuard(');
		expect(ARCHIVE, 'batchRenameGuard is not consulted on close').toContain('onBeforeClose={onBeforeCloseBatch}');
		expect(VIEW, 'batchRenameGuard is not passed as the batch close guard').toContain('onBeforeCloseBatch={() => batchRenameGuard.confirmClose()}');
		expect(VIEW).toContain("from '$lib/unsaved-guard.svelte'");
		// Unmount must drop the `<id>:confirm` registration, or Escape dies.
		expect(VIEW).toContain('newFolderGuard.dispose()');
		expect(VIEW).toContain('renameGuard.dispose()');
		expect(VIEW).toContain('batchRenameGuard.dispose()');
	});

	it('the guard ids are per instance, never module-level state', () => {
		for (const id of [
			'files-new-folder-${instanceId}',
			'files-rename-${instanceId}',
			'files-batch-rename-${instanceId}'
		]) {
			expect(VIEW, `guard id ${id} is not per instance`).toContain(id);
		}
		// The dialog state lives in the component, so two windows own two dialogs.
		expect(VIEW).toContain('let newFolderOpen = $state(false)');
		expect(VIEW).toContain('let renameOpen = $state(false)');
	});

	it('the dialog paints BELOW the shell modal layer, so the confirm stays on top', () => {
		// The shell's ConfirmDialog is mounted in +layout before any page, so its
		// portal is earlier in <body>; at equal z-index the later portal wins and
		// would cover the prompt A14 clicks. Both dialog parts therefore use the
		// popover layer (45): above windows/dock, below the shell's overlay (50).
		const parts = DIALOG.split('DialogPrimitive.Content');
		expect(parts.length).toBeGreaterThan(1);
		expect(DIALOG.match(/Z\.popover/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
		expect(DIALOG).not.toContain('Z.overlay');
	});
});

describe('the files fragment of the catalogue carries every new key', () => {
	const keys = [
		'files.newFolderIn',
		'files.renameUnchanged',
		'files.dialog.discard',
		'files.properties.action',
		'files.properties.title',
		'files.properties.name',
		'files.properties.path',
		'files.properties.kind',
		'files.properties.kindFolder',
		'files.properties.kindFile',
		'files.properties.kindSymlink',
		'files.properties.size',
		'files.properties.folderSize',
		'files.properties.sizePending',
		'files.properties.calculating',
		'files.properties.sizeFailed',
		'files.properties.calculateSize',
		'files.properties.modified',
		'files.properties.mode',
		'files.properties.owner',
		'files.properties.group',
		'files.properties.links',
		'files.properties.loading',
		'files.properties.detailsUnavailable'
	];

	it('defines them in both locales, translated', () => {
		for (const key of keys) {
			expect(catalogs.en[key], `en is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN is missing ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN ${key} is still English`).not.toBe(
				catalogs.en[key]
			);
		}
	});

	it('keeps the {path} placeholder in the New Folder description', () => {
		expect(catalogs.en['files.newFolderIn']).toContain('{path}');
		expect(catalogs['zh-CN']['files.newFolderIn']).toContain('{path}');
	});

	it('the acceptance gate\'s discard button is the two-word label it drives', () => {
		// smoke-desktop A14 clicks a button whose text is exactly Discard/放弃.
		expect(catalogs.en['files.dialog.discard']).toBe('Discard');
		expect(catalogs['zh-CN']['files.dialog.discard']).toBe('放弃');
	});
});

describe('the app centre is a windowable desktop app (R2 §4.6)', () => {
	it('apps is registered, single-instance, and openable', () => {
		expect(isDesktopPageId('apps')).toBe(true);
		expect(appInstances('apps')).toBe('single');
	});
});
