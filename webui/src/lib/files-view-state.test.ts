import { describe, expect, it } from 'vitest';
import {
	createFilesViewState,
	initialFromQuery,
	jobPollingAllowed,
	resetSelectionForNavigation,
	toggleSort
} from './files-view-state';

// Node, no DOM, no component mount: this file proves the STATE MODEL the view
// wraps in `$state(...)`. That it really renders two independent surfaces in a
// browser is the browser gate's job (DESKTOP.md §5 is explicit about that).

describe('files view state: one instance per mount', () => {
	it('gives every call its own object, with the page historical defaults', () => {
		const first = createFilesViewState();
		const second = createFilesViewState();
		expect(first).not.toBe(second);
		// The `/fs` root, no search, nothing selected, list, name-ascending,
		// dot-files hidden — exactly what a fresh page mount used to start from.
		expect(first).toEqual({
			path: '',
			searchQuery: '',
			selection: { selected: new Set(), anchor: -1 },
			focusIndex: -1,
			viewMode: 'list',
			sortKey: 'name',
			sortDir: 'asc',
			showHidden: false
		});
	});

	it('does not share the selection between instances', () => {
		const first = createFilesViewState();
		const second = createFilesViewState();
		// This is the multi-window bug the module exists to prevent: a shared
		// Set would make selecting a row in one window select it in the other.
		expect(first.selection).not.toBe(second.selection);
		expect(first.selection.selected).not.toBe(second.selection.selected);
		(first.selection.selected as Set<string>).add('secret.txt');
		expect(second.selection.selected.size).toBe(0);
	});

	it('seeds an instance from explicit values without aliasing them', () => {
		const seeded = createFilesViewState({
			path: 'tank/photos',
			searchQuery: 'holiday',
			selection: { selected: new Set(['a.jpg', 'b.jpg']), anchor: 1 },
			focusIndex: 1,
			viewMode: 'grid',
			sortKey: 'modified',
			sortDir: 'desc',
			showHidden: true
		});
		const other = createFilesViewState();
		expect(seeded.path).toBe('tank/photos');
		expect(seeded.searchQuery).toBe('holiday');
		expect([...seeded.selection.selected]).toEqual(['a.jpg', 'b.jpg']);
		expect(seeded.selection.anchor).toBe(1);
		expect(seeded.focusIndex).toBe(1);
		expect(seeded.viewMode).toBe('grid');
		expect(seeded.sortKey).toBe('modified');
		expect(seeded.sortDir).toBe('desc');
		expect(seeded.showHidden).toBe(true);
		// The second instance is untouched by the first one's seed.
		expect(other.path).toBe('');
		expect(other.viewMode).toBe('list');
		expect(other.selection.selected.size).toBe(0);
	});

	it('keeps two instances independent field by field', () => {
		const a = createFilesViewState({ path: 'first' });
		const b = createFilesViewState({ path: 'second' });

		// Everything the operator can change in one window.
		a.path = 'first/sub';
		a.searchQuery = 'report';
		a.selection = { selected: new Set(['r.txt']), anchor: 0 };
		a.focusIndex = 0;
		a.viewMode = 'grid';
		a.sortKey = 'size';
		a.sortDir = 'desc';
		a.showHidden = true;

		expect(b).toEqual({
			path: 'second',
			searchQuery: '',
			selection: { selected: new Set(), anchor: -1 },
			focusIndex: -1,
			viewMode: 'list',
			sortKey: 'name',
			sortDir: 'asc',
			showHidden: false
		});
	});
});

describe('files view state: sort toggling', () => {
	it('flips the direction when the active column is clicked again', () => {
		const state = createFilesViewState();
		toggleSort(state, 'name');
		expect([state.sortKey, state.sortDir]).toEqual(['name', 'desc']);
		toggleSort(state, 'name');
		expect([state.sortKey, state.sortDir]).toEqual(['name', 'asc']);
	});

	it('starts a newly chosen column at its useful end', () => {
		const state = createFilesViewState();
		toggleSort(state, 'size');
		expect([state.sortKey, state.sortDir]).toEqual(['size', 'desc']);
		toggleSort(state, 'modified');
		expect([state.sortKey, state.sortDir]).toEqual(['modified', 'desc']);
		toggleSort(state, 'name');
		expect([state.sortKey, state.sortDir]).toEqual(['name', 'asc']);
	});

	it('only touches the instance it is given', () => {
		const a = createFilesViewState();
		const b = createFilesViewState();
		toggleSort(a, 'size');
		expect(b.sortKey).toBe('name');
		expect(b.sortDir).toBe('asc');
	});
});

describe('files view state: navigation reset', () => {
	it('clears the selection and the roving tab stop', () => {
		const state = createFilesViewState({
			selection: { selected: new Set(['x', 'y']), anchor: 2 },
			focusIndex: 2
		});
		resetSelectionForNavigation(state);
		expect(state.selection.selected.size).toBe(0);
		expect(state.selection.anchor).toBe(-1);
		expect(state.focusIndex).toBe(-1);
	});

	it('keeps the display choices the operator made', () => {
		const state = createFilesViewState({
			viewMode: 'grid',
			sortKey: 'modified',
			sortDir: 'desc',
			showHidden: true,
			path: 'tank'
		});
		resetSelectionForNavigation(state);
		expect(state.viewMode).toBe('grid');
		expect([state.sortKey, state.sortDir]).toEqual(['modified', 'desc']);
		expect(state.showHidden).toBe(true);
		// The new directory is written by browse(), not by the reset.
		expect(state.path).toBe('tank');
	});

	it('gives the reset its own empty selection, not a shared one', () => {
		const a = createFilesViewState();
		const b = createFilesViewState();
		resetSelectionForNavigation(a);
		resetSelectionForNavigation(b);
		expect(a.selection.selected).not.toBe(b.selection.selected);
	});
});

describe('files view state: display polling gate (DESKTOP.md C8)', () => {
	it('polls only while the surface is active and the tab is visible', () => {
		// The truth table. `active` is the host's topmost-and-not-minimized
		// flag (route mode is always true); the second half is
		// `document.visibilityState === 'hidden'`.
		expect(jobPollingAllowed(true, false)).toBe(true);
		expect(jobPollingAllowed(true, true)).toBe(false);
		expect(jobPollingAllowed(false, false)).toBe(false);
		expect(jobPollingAllowed(false, true)).toBe(false);
	});
});

describe('files view state: the /files query keeps its R1 meaning', () => {
	it('reads a /fs-relative path and a file inside it', () => {
		expect(initialFromQuery('?path=tank/photos')).toEqual({ path: 'tank/photos' });
		expect(initialFromQuery('?path=tank/photos&file=IMG_0001.jpg')).toEqual({
			path: 'tank/photos',
			file: 'IMG_0001.jpg'
		});
	});

	it('decodes values, and passes a leading /fs through for the view to strip', () => {
		expect(initialFromQuery('?path=a%2Fb%20c')).toEqual({ path: 'a/b c' });
		// The old page stripped `/fs` itself (`replace(/^\/fs\/?/, '')`); the
		// adapter does not rewrite the parameter, so both spellings still land.
		expect(initialFromQuery('?path=/fs/tank')).toEqual({ path: '/fs/tank' });
	});

	it('treats an absent or empty parameter as "not given"', () => {
		expect(initialFromQuery('')).toEqual({});
		expect(initialFromQuery('?')).toEqual({});
		expect(initialFromQuery('?path=&file=')).toEqual({});
		expect(initialFromQuery('?other=1')).toEqual({});
	});

	it('reads a bare ?file= deep link (universal search content hits)', () => {
		expect(initialFromQuery('?file=notes.txt')).toEqual({ file: 'notes.txt' });
	});

	it('never invents keys outside the frozen whitelist', () => {
		// C6 allows `path`/`file`/`app`/`template` to be persisted; this view
		// only consumes its own two, so a stray parameter cannot ride along.
		expect(Object.keys(initialFromQuery('?path=a&file=b&app=c&template=d&token=secret'))).toEqual([
			'path',
			'file'
		]);
	});
});
