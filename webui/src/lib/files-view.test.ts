import { beforeEach, describe, expect, it } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';
import { filesBarState } from './files-mobile-actions';
import {
	COMPACT_BREADCRUMB_TAIL,
	breadcrumbPlan,
	fileCategory,
	fileExt,
	filesToolbarVisibility,
	formatSize,
	type Breadcrumb,
	type FilesToolbarContext
} from './files-view';

// These functions replace decisions that used to be spelled out (or duplicated)
// in `routes/files/+page.svelte`:
//  - how a filename is bucketed (both views must agree on the icon/preview);
//  - which toolbar controls render, the 375px clipping fix;
//  - how much breadcrumb path a phone keeps.
// The component applies the answers; the answers are asserted here.

// `formatSize` renders its number through the locale-aware formatter, so pin
// English rather than inherit the language another test left behind.
beforeEach(() => {
	i18n.set('en');
});

const FULL_TOOLBAR: FilesToolbarContext = {
	compact: false,
	isRoot: false,
	inExternal: false,
	hasParent: true
};

function toolbar(over: Partial<FilesToolbarContext> = {}) {
	return filesToolbarVisibility({ ...FULL_TOOLBAR, ...over });
}

/** A breadcrumb list as `+page.svelte` builds it from `currentPath`. */
function crumbs(...segments: string[]): Breadcrumb[] {
	return segments.map((label, i) => ({ label, path: segments.slice(0, i + 1).join('/') }));
}

describe('fileExt / fileCategory', () => {
	it('buckets every extension family the preview modal knows', () => {
		expect(fileCategory('holiday.JPG')).toBe('image');
		expect(fileCategory('clip.webp')).toBe('image');
		expect(fileCategory('movie.MP4')).toBe('video');
		expect(fileCategory('song.flac')).toBe('audio');
		expect(fileCategory('manual.pdf')).toBe('pdf');
		expect(fileCategory('notes.md')).toBe('text');
		expect(fileCategory('archive.tar.gz')).toBe('other');
		expect(fileCategory('README')).toBe('other');
	});

	it('reads the extension after the last dot, lower-cased', () => {
		expect(fileExt('a.b.C.svg')).toBe('svg');
		expect(fileExt('.bashrc')).toBe('bashrc');
		expect(fileExt('trailing.')).toBe('');
		expect(fileExt('no-dot')).toBe('');
	});

	it('treats dotfiles as unknown rather than guessing', () => {
		// `.bashrc` has no meaningful extension, so the list view downloads it
		// instead of opening a text preview. Pinning this here makes a future
		// change of that policy deliberate.
		expect(fileCategory('.bashrc')).toBe('other');
		expect(fileCategory('.gitignore')).toBe('other');
	});
});

describe('formatSize', () => {
	it('formats each binary unit boundary exactly as the list did', () => {
		expect(formatSize(0)).toBe('—');
		expect(formatSize(1)).toBe('1 B');
		expect(formatSize(1023)).toBe('1023 B');
		expect(formatSize(1024)).toBe('1.0 KiB');
		expect(formatSize(1536)).toBe('1.5 KiB');
		expect(formatSize(1024 * 1024)).toBe('1.0 MiB');
		expect(formatSize(1024 * 1024 * 1024)).toBe('1.0 GiB');
	});
});

describe('filesToolbarVisibility — the 375px clipping rule', () => {
	it('is a total table over the four toolbar controls', () => {
		expect(Object.keys(toolbar()).sort()).toEqual(['newFolder', 'showHidden', 'up', 'upload']);
	});

	it('keeps the whole toolbar from `lg` up', () => {
		expect(toolbar()).toEqual({ up: true, upload: true, newFolder: true, showHidden: true });
	});

	it('below `lg` drops the create/upload duplicates and keeps navigation', () => {
		// This is the fix: the bottom action bar already carries Upload / New
		// Folder there, and rendering both copies is what clipped "New Folder".
		expect(toolbar({ compact: true })).toEqual({
			up: true,
			upload: false,
			newFolder: false,
			showHidden: true
		});
	});

	it('never offers a write the location cannot take, at any width', () => {
		for (const compact of [false, true]) {
			for (const isRoot of [false, true]) {
				for (const inExternal of [false, true]) {
					const visible = toolbar({ compact, isRoot, inExternal });
					const writable = !isRoot && !inExternal && !compact;
					expect(visible.upload, JSON.stringify({ compact, isRoot, inExternal })).toBe(writable);
					expect(visible.newFolder, JSON.stringify({ compact, isRoot, inExternal })).toBe(writable);
				}
			}
		}
	});

	it('follows the path for Up and never hides the hidden-file filter', () => {
		expect(toolbar({ hasParent: false }).up).toBe(false);
		expect(toolbar({ hasParent: true }).up).toBe(true);
		expect(toolbar({ compact: true, hasParent: false }).showHidden).toBe(true);
	});
});

describe('compact toolbar and mobile bottom bar do not duplicate each other', () => {
	const combos: FilesToolbarContext[] = [];
	for (const compact of [false, true]) {
		for (const isRoot of [false, true]) {
			for (const inExternal of [false, true]) {
				for (const hasParent of [false, true]) {
					combos.push({ compact, isRoot, inExternal, hasParent });
				}
			}
		}
	}

	it('covers the matrix', () => {
		expect(combos.length).toBe(16);
	});

	it('below `lg` the bar is the only copy of every action the toolbar drops', () => {
		for (const ctx of combos) {
			if (!ctx.compact) continue;
			const visible = filesToolbarVisibility(ctx);
			// Same page state, no selection, one row listed.
			const bar = filesBarState({
				isRoot: ctx.isRoot,
				inExternal: ctx.inExternal,
				inSnapshot: false,
				entryCount: 1,
				selectedCount: 0,
				uploading: false,
				bulkRunning: false
			});
			const ids = bar.actions.map((action) => action.id);
			if (ctx.isRoot || ctx.inExternal) {
				// Read-only target: neither surface offers the write.
				expect(visible.upload).toBe(false);
				expect(visible.newFolder).toBe(false);
				expect(bar.visible).toBe(false);
			} else {
				// The bar must carry exactly what the toolbar gave up.
				expect(ids).toContain('newFolder');
				expect(ids).toContain('upload');
				expect(visible.upload).toBe(false);
				expect(visible.newFolder).toBe(false);
			}
		}
	});
});

describe('breadcrumbPlan — truncate, keep the current directory', () => {
	it('renders the whole path from `lg` up', () => {
		const all = crumbs('tank', 'photos', '2024', 'winter');
		expect(breadcrumbPlan(all, false)).toEqual({ visible: all, collapsedCount: 0 });
	});

	it('leaves a path that already fits untouched', () => {
		const short = crumbs('tank', 'photos');
		expect(breadcrumbPlan(short, true)).toEqual({ visible: short, collapsedCount: 0 });
		expect(breadcrumbPlan([], true)).toEqual({ visible: [], collapsedCount: 0 });
	});

	it('keeps a tail of the path and counts what it hid', () => {
		const plan = breadcrumbPlan(crumbs('a', 'b', 'c', 'd', 'e'), true);
		expect(plan.collapsedCount).toBe(5 - COMPACT_BREADCRUMB_TAIL);
		expect(plan.visible.map((c) => c.label)).toEqual(['d', 'e']);
	});

	it('never hides the current directory', () => {
		for (const depth of [0, 1, 2, 3, 8]) {
			const all = crumbs(...Array.from({ length: depth }, (_, i) => `d${i}`));
			const plan = breadcrumbPlan(all, true);
			if (depth === 0) {
				expect(plan.visible).toEqual([]);
				continue;
			}
			expect(plan.visible.at(-1)?.label).toBe(`d${depth - 1}`);
			// What survives is the deepest contiguous suffix of the path.
			expect(plan.visible).toEqual(all.slice(all.length - plan.visible.length));
		}
	});
});
