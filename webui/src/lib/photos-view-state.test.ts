import { describe, expect, it } from 'vitest';
import {
	closeAlbum,
	closeDetail,
	createPhotosViewState,
	normalizeScope,
	openAlbum,
	setFavoritesOnly,
	setSelecting,
	viewPollingAllowed
} from './photos-view-state';

// The per-instance state factory (DESKTOP.md R2 C4/C8).
//
// What this CAN prove in Node: two calls produce two independent objects, the
// helpers only touch the state they are given, and the scope normalisation is
// the page's old rule. What it CANNOT prove — and a browser still owns — is that
// two mounted windows really render two selections; that is the shell's
// per-instance contract, asserted where the window is mounted.

describe('photos view state factory', () => {
	it('starts where the page started: all storage, everything, nothing selected', () => {
		const state = createPhotosViewState();
		expect(state.root).toBe('');
		expect(state.favoritesOnly).toBe(false);
		expect(state.selecting).toBe(false);
		expect(state.selected).toEqual([]);
		expect(state.activeAlbumId).toBeNull();
		expect(state.albumsOpen).toBe(false);
		expect(state.lightboxPath).toBeNull();
		expect(state.detailPath).toBeNull();
		expect(state.pickerOpen).toBe(false);
		expect(state.coverIndex).toEqual({});
	});

	it('returns a NEW object, and fresh collections, on every call', () => {
		const first = createPhotosViewState();
		const second = createPhotosViewState();
		expect(first).not.toBe(second);
		expect(first.selected).not.toBe(second.selected);
		expect(first.coverIndex).not.toBe(second.coverIndex);

		first.selected.push('tank/a.jpg');
		first.coverIndex.one = 2;
		expect(second.selected).toEqual([]);
		expect(second.coverIndex).toEqual({});
	});

	it('copies a seed instead of aliasing the caller arrays', () => {
		const selected = ['tank/a.jpg'];
		const coverIndex = { one: 1 };
		const state = createPhotosViewState({ selected, coverIndex, root: 'tank' });
		expect(state.root).toBe('tank');
		expect(state.selected).toEqual(['tank/a.jpg']);
		expect(state.selected).not.toBe(selected);
		expect(state.coverIndex).toEqual({ one: 1 });
		expect(state.coverIndex).not.toBe(coverIndex);
	});

	it('two instances do not share the operator’s place', () => {
		const left = createPhotosViewState();
		const right = createPhotosViewState();
		setSelecting(left, true);
		left.selected = ['tank/a.jpg'];
		left.lightboxPath = 'tank/a.jpg';
		expect(right.selecting).toBe(false);
		expect(right.selected).toEqual([]);
		expect(right.lightboxPath).toBeNull();
	});
});

describe('photos view state helpers', () => {
	it('normalizes a picker answer: /fs prefix and stray slashes', () => {
		expect(normalizeScope('/fs/tank/photos/')).toBe('tank/photos');
		expect(normalizeScope('tank/photos')).toBe('tank/photos');
		expect(normalizeScope('/fs')).toBe('');
		expect(normalizeScope('')).toBe('');
	});

	it('opening an album clears the favourites filter and the manager', () => {
		const state = createPhotosViewState({
			favoritesOnly: true,
			albumsOpen: true,
			addTargetId: 'menu'
		});
		openAlbum(state, 'album-1');
		expect(state.activeAlbumId).toBe('album-1');
		expect(state.favoritesOnly).toBe(false);
		expect(state.albumsOpen).toBe(false);
		expect(state.addTargetId).toBeNull();
	});

	it('leaving an album drops the selection, which was scoped to its items', () => {
		const state = createPhotosViewState({ activeAlbumId: 'album-1', selected: ['a', 'b'] });
		closeAlbum(state);
		expect(state.activeAlbumId).toBeNull();
		expect(state.selected).toEqual([]);
	});

	it('the starred filter is exclusive with an open album', () => {
		const state = createPhotosViewState({ activeAlbumId: 'album-1' });
		setFavoritesOnly(state, true);
		expect(state.favoritesOnly).toBe(true);
		expect(state.activeAlbumId).toBeNull();
		// Turning it off leaves the album closed: the user asked for everything.
		setFavoritesOnly(state, false);
		expect(state.favoritesOnly).toBe(false);
		expect(state.activeAlbumId).toBeNull();
	});

	it('leaving selection mode cannot leave invisible rows selected', () => {
		const state = createPhotosViewState({ selecting: true, selected: ['a'] });
		setSelecting(state, false);
		expect(state.selecting).toBe(false);
		expect(state.selected).toEqual([]);
		// Entering selection mode keeps the (empty) selection.
		setSelecting(state, true);
		expect(state.selected).toEqual([]);
		// But an existing selection survives a redundant "on".
		state.selected = ['b'];
		setSelecting(state, true);
		expect(state.selected).toEqual(['b']);
	});

	it('closing the detail drawer leaves the viewer where it was', () => {
		const state = createPhotosViewState({ detailPath: 'tank/a.jpg', lightboxPath: 'tank/a.jpg' });
		closeDetail(state);
		expect(state.detailPath).toBeNull();
		expect(state.lightboxPath).toBe('tank/a.jpg');
	});
});

describe('photos view polling gate (C8)', () => {
	it('only works while the surface is active and the tab is visible', () => {
		expect(viewPollingAllowed(true, false)).toBe(true);
		expect(viewPollingAllowed(true, true)).toBe(false);
		expect(viewPollingAllowed(false, false)).toBe(false);
		expect(viewPollingAllowed(false, true)).toBe(false);
	});
});
