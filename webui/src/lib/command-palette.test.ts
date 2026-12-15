import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	PALETTE_SHORTCUTS,
	clampPaletteIndex,
	filterPaletteItems,
	isEditableTarget,
	nextPaletteIndex,
	paletteIntent,
	paletteItems,
	type PaletteItem
} from './command-palette';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';
import { flattenNavigation, resolveNavigation, type NavEntry } from './navigation';

// Every assertion in this file is behaviour of a pure function. The Svelte
// component's own DOM wiring (focus moves, event listeners) cannot be exercised
// in this node environment and is covered structurally in
// `components/CommandPalette.test.ts` — with a comment saying so.

beforeEach(() => {
	i18n.set('en');
});
afterEach(() => {
	i18n.set('en');
});

function adminEntries(kvmAvailable = true): NavEntry[] {
	return resolveNavigation({ role: 'admin', kvmAvailable });
}

function hrefs(entries: NavEntry[]): string[] {
	return paletteItems(entries).map((item) => item.href);
}

describe('paletteItems — what the palette can offer', () => {
	it('lists every management page for an admin, in navigation order', () => {
		const list = paletteItems(adminEntries());
		const urls = list.map((item) => item.href);

		// The palette must offer exactly what the sidebar offers — same order, same
		// entries — because both derive from the same `resolveNavigation` result.
		expect(urls).toEqual(flattenNavigation(adminEntries()).map((item) => item.href));
		expect(urls.length).toBeGreaterThanOrEqual(20);
		expect(urls[0]).toBe('/');
		expect(urls).toContain('/filesystems');
		expect(urls).toContain('/files');
		expect(urls).toContain('/settings');
		expect(urls).toContain('/vms');
		expect(new Set(urls).size, 'no duplicate routes').toBe(urls.length);
	});

	it('a standard user only ever gets the files portal', () => {
		// The gate is `resolveNavigation`/`canSeePageWithCapabilities`, not the
		// palette: this is the regression test for "a standard user must not see
		// admin pages in the palette".
		const list = paletteItems(resolveNavigation({ role: 'user', kvmAvailable: true }));
		expect(list.map((item) => item.href)).toEqual(['/portal']);
		expect(list[0].label).toBe('Files Portal');
	});

	it('hides admin-only pages from an operator and from a read-only account', () => {
		for (const role of ['operator', 'readonly'] as const) {
			const urls = hrefs(resolveNavigation({ role, kvmAvailable: true }));
			for (const adminOnly of ['/settings', '/users', '/logs', '/terminal']) {
				expect(urls, `${role} must not be offered ${adminOnly}`).not.toContain(adminOnly);
			}
			// ... while everyday pages stay reachable.
			expect(urls).toContain('/files');
			expect(urls).toContain('/');
		}
	});

	it('honours the host capability gate: no /dev/kvm means no VMs entry', () => {
		expect(hrefs(adminEntries(true))).toContain('/vms');
		expect(hrefs(adminEntries(false))).not.toContain('/vms');
	});

	it('carries the label of every locale, the current label and the keywords', () => {
		const files = paletteItems(adminEntries()).find((item) => item.href === '/files');
		expect(files).toBeDefined();
		expect(files!.label).toBe('Files'); // current locale
		expect(files!.labels).toEqual(expect.arrayContaining(['Files', '文件']));
		expect(files!.keywords).toContain('folder');
		expect(files!.groupLabel).toBe('Files & Media');

		// The translated group name follows the locale instead of freezing English.
		i18n.set('zh-CN');
		const zhFiles = paletteItems(adminEntries()).find((item) => item.href === '/files');
		expect(zhFiles!.label).toBe('文件');
		expect(zhFiles!.groupLabel).toBe('文件与媒体');
	});
});

describe('filterPaletteItems — matching', () => {
	const items: PaletteItem[] = paletteItems(adminEntries());

	it('an empty or whitespace-only query keeps the full list in order', () => {
		expect(filterPaletteItems(items, '')).toEqual(items);
		expect(filterPaletteItems(items, '   ')).toEqual(items);
	});

	it('filters by the current locale label', () => {
		const labels = filterPaletteItems(items, 'file').map((item) => item.label);
		expect(labels).toContain('Files');
		expect(labels).toContain('Filesystems');
		expect(labels).not.toContain('Terminal');
	});

	it('filters by the Chinese label while the UI is in English', () => {
		// The point of the bilingual index: a Chinese operator on an English
		// browser types 文件 and still lands on /files and /filesystems.
		expect(filterPaletteItems(items, '文件').map((item) => item.href)).toEqual(
			expect.arrayContaining(['/files', '/filesystems'])
		);
		expect(filterPaletteItems(items, '磁盘').map((item) => item.href)).toEqual(['/disks']);
		expect(filterPaletteItems(items, '虚拟机').map((item) => item.href)).toEqual(['/vms']);
	});

	it('filters by the English label while the UI is in Chinese', () => {
		i18n.set('zh-CN');
		const zhItems = paletteItems(adminEntries());
		expect(filterPaletteItems(zhItems, 'files').map((item) => item.href)).toEqual(
			expect.arrayContaining(['/files', '/filesystems'])
		);
		expect(filterPaletteItems(zhItems, 'terminal').map((item) => item.href)).toEqual(['/terminal']);
	});

	it('is case-insensitive and ignores surrounding whitespace', () => {
		expect(filterPaletteItems(items, '  FILESYSTEMS ').map((item) => item.href)).toEqual([
			'/filesystems'
		]);
	});

	it('matches keywords as well as labels', () => {
		// "nftables" appears only in the firewall keywords, "docker" only in the
		// apps/services keywords — neither is a label.
		expect(filterPaletteItems(items, 'nftables').map((item) => item.href)).toContain('/firewall');
		expect(filterPaletteItems(items, 'docker').map((item) => item.href)).toEqual(
			expect.arrayContaining(['/apps'])
		);
	});

	it('ranks a label-prefix hit above a keyword hit', () => {
		// "tls" starts the TLS label, so it must come before anything that merely
		// mentions tls in its keyword list.
		const result = filterPaletteItems(items, 'tls');
		expect(result[0].href).toBe('/tls');
	});

	it('returns nothing for a query no page matches, and never invents one', () => {
		expect(filterPaletteItems(items, 'zzzz-not-a-page')).toEqual([]);
	});
});

describe('palette index movement', () => {
	it('ArrowDown wraps and ArrowUp wraps the other way', () => {
		expect(nextPaletteIndex(0, 3, 'ArrowDown')).toBe(1);
		expect(nextPaletteIndex(1, 3, 'ArrowDown')).toBe(2);
		expect(nextPaletteIndex(2, 3, 'ArrowDown')).toBe(0);
		expect(nextPaletteIndex(0, 3, 'ArrowUp')).toBe(2);
		expect(nextPaletteIndex(2, 3, 'ArrowUp')).toBe(1);
	});

	it('Home and End jump to the ends', () => {
		expect(nextPaletteIndex(2, 3, 'Home')).toBe(0);
		expect(nextPaletteIndex(0, 3, 'End')).toBe(2);
	});

	it('clamps a stale index into the shrunken, filtered list', () => {
		// The operator had row 5 selected, then typed until only 2 rows remained:
		// Enter must not activate a row that is no longer rendered.
		expect(clampPaletteIndex(5, 2)).toBe(1);
		expect(clampPaletteIndex(-1, 2)).toBe(0);
		expect(clampPaletteIndex(5, 0)).toBe(0);
		expect(nextPaletteIndex(5, 2, 'ArrowDown')).toBe(0);
	});

	it('an empty list has no active row to move to', () => {
		expect(nextPaletteIndex(0, 0, 'ArrowDown')).toBe(-1);
		expect(nextPaletteIndex(0, 0, 'Home')).toBe(-1);
	});
});

describe('paletteIntent — when a keypress may open the palette', () => {
	it('Ctrl+K and Cmd+K toggle, even from inside a text field', () => {
		// A deliberate exception: Ctrl+K is the palette's own toggle, so it keeps
		// working while the operator is filling in a form.
		expect(paletteIntent({ key: 'k', ctrlKey: true, typingInField: true })).toBe('toggle');
		expect(paletteIntent({ key: 'k', metaKey: true, typingInField: true })).toBe('toggle');
		expect(paletteIntent({ key: 'k', ctrlKey: true, open: true })).toBe('toggle');
	});

	it('/ opens the palette only when focus is not in a text field', () => {
		expect(paletteIntent({ key: '/' })).toBe('open');
		expect(paletteIntent({ key: '/', typingInField: true })).toBeNull();
	});

	it('isEditableTarget covers input, textarea, select and contenteditable', () => {
		expect(isEditableTarget({ tagName: 'INPUT' })).toBe(true);
		expect(isEditableTarget({ tagName: 'textarea' })).toBe(true);
		expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
		expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
		expect(
			isEditableTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? '' : null) })
		).toBe(true);
		expect(
			isEditableTarget({ tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? 'false' : null) })
		).toBe(false);
		expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
		expect(isEditableTarget({ tagName: 'BODY' })).toBe(false);
		expect(isEditableTarget(null)).toBe(false);
	});

	it('? and Ctrl+/ show the shortcut list', () => {
		expect(paletteIntent({ key: '?', shiftKey: true })).toBe('shortcuts');
		expect(paletteIntent({ key: '?', shiftKey: true, typingInField: true })).toBeNull();
		expect(paletteIntent({ key: '/', ctrlKey: true })).toBe('shortcuts');
		expect(paletteIntent({ key: '/', metaKey: true })).toBe('shortcuts');
	});

	it('Escape closes only when the palette is open', () => {
		expect(paletteIntent({ key: 'Escape', open: true })).toBe('close');
		expect(paletteIntent({ key: 'Escape', open: false })).toBeNull();
		// Even from inside a field: Escape belongs to the open dialog.
		expect(paletteIntent({ key: 'Escape', open: true, typingInField: true })).toBe('close');
	});

	it('modifier combinations are left to the browser', () => {
		const none = [
			// Ctrl+Shift+K opens the devtools console in Chrome/Firefox.
			{ key: 'k', ctrlKey: true, shiftKey: true },
			// AltGr arrives as Ctrl+Alt on Windows.
			{ key: 'k', ctrlKey: true, altKey: true },
			{ key: 'k', altKey: true },
			{ key: 'k', shiftKey: true },
			{ key: 'K', shiftKey: true },
			// Ctrl+Shift+/ is a browser/OS-level binding on several layouts.
			{ key: '/', ctrlKey: true, shiftKey: true },
			{ key: '?', ctrlKey: true },
			{ key: '/', altKey: true }
		];
		for (const descriptor of none) {
			expect(paletteIntent(descriptor), JSON.stringify(descriptor)).toBeNull();
		}
	});

	it('never claims a browser-reserved combination', () => {
		// The predicate matches exactly four keys, so this list can only pass
		// vacuously — which is the point: there is no deny-list to get out of date,
		// and no future page shortcut can start swallowing browser keys.
		const reserved = ['r', 't', 'w', 'l', 'n', 'p', 's', 'f', 'd', 'j', 'u', 'q'];
		for (const key of reserved) {
			expect(paletteIntent({ key, ctrlKey: true })).toBeNull();
			expect(paletteIntent({ key, metaKey: true })).toBeNull();
			expect(paletteIntent({ key })).toBeNull();
		}
		expect(paletteIntent({ key: 'F5' })).toBeNull();
		expect(paletteIntent({ key: 'Tab' })).toBeNull();
		expect(paletteIntent({ key: 'Enter' })).toBeNull();
	});

	it('leaves keys alone while an IME composition is in progress', () => {
		// Taking keys mid-composition corrupts Chinese/Japanese entry.
		expect(paletteIntent({ key: '/', isComposing: true })).toBeNull();
		expect(paletteIntent({ key: 'k', ctrlKey: true, isComposing: true })).toBeNull();
		expect(paletteIntent({ key: 'Escape', open: true, isComposing: true })).toBeNull();
	});
});

describe('PALETTE_SHORTCUTS — the documented list', () => {
	it('has a real translation for every row in both locales', () => {
		for (const row of PALETTE_SHORTCUTS) {
			for (const locale of ['en', 'zh-CN'] as const) {
				const value = catalogs[locale][row.labelKey];
				expect(value, `${locale} is missing ${row.labelKey}`).toBeTruthy();
				// A key that resolves to itself means the row would render as
				// "palette.shortcut.palette" in the dialog.
				expect(value).not.toBe(row.labelKey);
			}
		}
	});

	it('documents every binding the palette claims, and nothing else', () => {
		const documented = PALETTE_SHORTCUTS.flatMap((row) => row.chords.flat()).join(' ');
		for (const key of ['Ctrl/⌘', 'K', '/', '?', '↑', '↓', 'Home', 'End', 'Enter', 'Esc']) {
			expect(documented, `${key} is claimed but not documented`).toContain(key);
		}
		// The list is the complete public surface: seven rows, no hidden extras.
		expect(PALETTE_SHORTCUTS).toHaveLength(7);
	});

	it('contains no destructive action', () => {
		// Every row either opens the palette or moves/activates inside it. The
		// strings that would indicate a destructive binding must not appear.
		const words = PALETTE_SHORTCUTS.map((row) => catalogs.en[row.labelKey].toLowerCase());
		for (const word of ['delete', 'remove', 'destroy', 'format', 'wipe', 'shutdown', 'reboot']) {
			expect(words.some((line) => line.includes(word)), word).toBe(false);
		}
	});
});
