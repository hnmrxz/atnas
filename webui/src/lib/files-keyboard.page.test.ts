import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';
import FilesView from './components/files/FilesView.svelte';
import { i18n } from './i18n/i18n.svelte';
import { catalogs } from './i18n/catalogs';
import { uiPrefs } from './uiPrefs.svelte';

// `$app/navigation` has no implementation in this vitest setup; mocking `goto`
// is what lets the view itself render (same workaround as files.page.test.ts).
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

// Server-side rendering of the Files VIEW in a seeded selection state.
//
// This is the only test that can show the ARIA contract in real markup: the
// listing is normally fetched in `onMount`, which does not run during SSR, so
// the view accepts an initial-state seam (`FilesViewSeed`) used only by tests.
// It renders `FilesView` directly rather than the `/files` route, because the
// seed is a view-level seam and the route adapter deliberately has no props to
// pass it through.
//
// What this proves: both locales render the list as a multi-selectable grid,
// every row states its selection, the focused row is the single roving tab
// stop, and the polite live region exists. What it cannot prove: that an arrow
// key reaches the handler, that DOM focus moves, that a screen reader speaks
// the count, or that the grid measures its columns from real layout — all of
// that needs a browser (the pure arithmetic is tested in files-keyboard.test.ts).

const PAGE = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesView.svelte');
const source = readFileSync(PAGE, 'utf8');
const LISTING = join(process.cwd(), 'src', 'lib', 'components', 'files', 'FilesListing.svelte');
const listing = readFileSync(LISTING, 'utf8');

const ENTRIES = [
	{ name: 'albums', is_dir: true, size: 0, modified: 1_700_000_000 },
	{ name: 'notes.txt', is_dir: false, size: 120, modified: 1_700_000_100 },
	{ name: 'zeta.bin', is_dir: false, size: 4096, modified: 1_700_000_200 }
];

const LIST_SEED = {
	path: 'photos',
	entries: ENTRIES,
	selected: ['zeta.bin'],
	focus: 2
};

interface Seed {
	path?: string;
	entries?: typeof ENTRIES;
	selected?: string[];
	focus?: number;
}

function page(seed: Seed): string {
	return render(FilesView, { props: { seed } }).body;
}

beforeEach(() => {
	i18n.set('en');
	uiPrefs.setFilesViewMode('list');
});

afterEach(() => {
	i18n.set('en');
	uiPrefs.setFilesViewMode('list');
});

describe('files page SSR: the list is a multi-selectable grid', () => {
	it('renders the grid role, multiselectable state and the row selection state in English', () => {
		const body = page(LIST_SEED);
		expect(body).toContain('role="grid"');
		expect(body).toContain('aria-multiselectable="true"');
		expect(body).toContain('aria-label="File list"');
		expect(body).toContain('aria-selected="true"');
		expect(body).toContain('aria-selected="false"');
		// The row the seed focused is the single roving tab stop; the other
		// rows are programmatically focusable only.
		expect(body).toMatch(/data-file-index="2"[^>]*tabindex="0"[^>]*aria-selected="true"/);
		expect(body).toMatch(/data-file-index="0"[^>]*tabindex="-1"[^>]*aria-selected="false"/);
		// One polite announcement slot, present (empty) before any change.
		expect(body).toContain('aria-live="polite"');
	});

	it('renders the same contract in Simplified Chinese', () => {
		i18n.set('zh-CN');
		const body = page(LIST_SEED);
		expect(body).toContain('role="grid"');
		expect(body).toContain('aria-multiselectable="true"');
		expect(body).toContain('aria-label="文件列表"');
		expect(body).toContain('aria-selected="true"');
		expect(body).toContain('已选择 1 项');
		expect(body).not.toContain('File list');
	});

	it('marks the root view as not multi-selectable (rows are filesystems)', () => {
		const body = page({ path: '', entries: ENTRIES });
		expect(body).toContain('aria-multiselectable="false"');
	});
});

describe('files page SSR: the grid view carries its selection state', () => {
	it('exposes the selected tile through the toggle that FilesGrid owns', () => {
		uiPrefs.setFilesViewMode('grid');
		const body = page(LIST_SEED);
		// FilesGrid is not editable from this workstream: its selection state is
		// `aria-pressed` on the per-tile toggle, not `aria-selected` on the tile.
		expect(body).toContain('aria-label="File grid"');
		expect(body).toContain('aria-pressed="true"');
		// The list (and its role=grid) is not rendered in grid mode.
		expect(body).not.toContain('role="grid"');
	});
});

describe('files page SSR: the keyboard wiring is present', () => {
	// Structural guards only. They fail if the wiring is deleted or renamed,
	// but they are NOT behaviour proof: the browser test is what proves a key
	// really navigates. The pure navigation model is proved for real in
	// files-keyboard.test.ts.
	it('wires both views to the shared key handler', () => {
		expect(source).toContain('isFilesNavKey(event.key)');
		expect(source).toContain('handleListKey(event, index, false)');
		expect(source).toContain('handleListKey(event, index, true)');
		expect(listing).toContain('onkeydown={(e) => { onRowKeydown(e, index); onRowMenuKey(e, entry); }}');
		expect(listing).toContain('onkeydown={onGridKeydown}');
		expect(source).toContain('onRowKeydown={onRowKeydown}');
		expect(source).toContain('onGridKeydown={onGridKeydown}');
	});

	it('implements the entry-activation keys with the existing actions', () => {
		expect(source).toContain("if (event.key === 'Enter')");
		expect(source).toContain('activateEntry(index)');
		expect(source).toContain("if (event.key === 'F2')");
		expect(source).toContain('renameFocused(index)');
		expect(source).toContain("if (event.key === 'Delete')");
		expect(source).toContain('deleteFocused(index)');
		// The ContextMenu key is left to files-context-menu.ts, which already
		// implements both keyboard gestures.
		expect(source).toContain('isContextMenuKey(event.key, event.shiftKey)');
	});

	it('uses the tested modules for movement, type-ahead and reveal', () => {
		// The selection/focus fields moved into the per-instance state object
		// (`view.*`, see DESKTOP.md R2 C4 and files-view-state.test.ts); the
		// wiring to the tested modules is unchanged.
		expect(source).toContain('applyKeyboardMove(view.selection, keys, index, event.key');
		expect(source).toContain('typeaheadStep(typeahead, event.key, Date.now())');
		expect(source).toContain('typeaheadMatch(keys, step.buffer');
		expect(listing).toContain('rowTabIndex(index, view.focusIndex, entries.length)');
		expect(source).toContain('{rowTabIndex}');
		expect(source).toContain('columnsFromGridTemplate(getComputedStyle(list).gridTemplateColumns)');
		expect(source).toContain('revealBehavior(prefersReducedMotion())');
	});

	it('applies one selection model to clicks and keys', () => {
		expect(source).toContain('applyClick(view.selection, viewNames(), index');
		expect(source).toContain('toggleAt(view.selection, viewNames(), index)');
		expect(source).toContain('selectAll(viewNames(), view.focusIndex)');
		expect(source).toContain('commitSelection(emptySelection())');
	});

	it('moves focus with a measured, reduced-motion-aware reveal', () => {
		expect(source).toContain("prefers-reduced-motion: reduce");
		expect(source).toContain("row.scrollIntoView({ block: 'nearest', behavior: revealBehavior");
		expect(source).toContain("tile.scrollIntoView({ block: 'nearest', behavior: revealBehavior");
	});

	it('keeps the inner row controls out of the tab rotation', () => {
		// One tab stop for the row list: the row owns it, the checkbox, name and
		// action controls are reachable by mouse (and their actions by key).
		expect((source + listing).match(/tabindex="-1"/g)?.length ?? 0).toBeGreaterThanOrEqual(8);
	});
});

describe('files page: the new announcement copy is translated', () => {
	it('defines the cleared-selection string in both locales, in real Chinese', () => {
		for (const locale of ['en', 'zh-CN'] as const) {
			const value = catalogs[locale]['files.a11y.selectionCleared'];
			expect(value, `${locale} value`).toBeTruthy();
		}
		expect(catalogs['zh-CN']['files.a11y.selectionCleared']).not.toBe(
			catalogs.en['files.a11y.selectionCleared']
		);
		expect(catalogs['zh-CN']['files.a11y.selectionCleared']).toMatch(/[\u4e00-\u9fff]/);
		expect(source).toContain("i18n.t('files.a11y.selectionCleared')");
	});
});
