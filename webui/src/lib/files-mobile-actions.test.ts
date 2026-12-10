import { describe, expect, it } from 'vitest';
import { filesBarState, type FilesBarContext, type FilesBarState } from './files-mobile-actions';

// The mobile action bar decides "what may a phone user press right now" from
// four booleans and two counts. These cases are the behaviour; the component
// test next door only proves those decisions reach the DOM.

const BASE: FilesBarContext = {
	isRoot: false,
	inExternal: false,
	inSnapshot: false,
	entryCount: 3,
	selectedCount: 0,
	uploading: false,
	bulkRunning: false
};

function state(over: Partial<FilesBarContext> = {}): FilesBarState {
	return filesBarState({ ...BASE, ...over });
}

function ids(s: FilesBarState): string[] {
	return s.actions.map((a) => a.id);
}

/** Write actions: never offered where the location is not writable. */
const WRITE_ACTIONS = ['upload', 'newFolder', 'move', 'delete'];

describe('filesBarState — browse mode (nothing selected)', () => {
	it('offers select-all, new folder and upload in a writable directory', () => {
		const s = state();
		expect(s.visible).toBe(true);
		expect(s.selectionMode).toBe(false);
		expect(ids(s)).toEqual(['selectAll', 'newFolder', 'upload']);
	});

	it('drops select-all when the directory lists nothing, keeping the writes', () => {
		const s = state({ entryCount: 0 });
		expect(ids(s)).toEqual(['newFolder', 'upload']);
	});

	it('is absent at the /fs root, where there is nothing to write into', () => {
		const s = state({ isRoot: true, entryCount: 0 });
		expect(s.visible).toBe(false);
		expect(s.actions).toEqual([]);
	});

	it('is absent on a read-only external drive', () => {
		const s = state({ inExternal: true });
		expect(s.visible).toBe(false);
		expect(s.actions).toEqual([]);
	});

	it('is absent in a read-only snapshot, even though the toolbar still shows Upload there', () => {
		// The toolbar's guard is `!isRoot && !inExternal`, so Upload / New Folder
		// render inside a snapshot and the engine then rejects the write. The bar
		// deliberately applies the stricter `!inSnapshot` guard instead of copying
		// that inconsistency.
		const s = state({ inSnapshot: true });
		expect(s.visible).toBe(false);
		expect(s.actions).toEqual([]);
	});

	it('keeps Upload enabled-looking only while it is idle', () => {
		const uploading = state({ uploading: true });
		expect(ids(uploading)).toEqual(['selectAll', 'newFolder', 'upload']);
		expect(uploading.actions.find((a) => a.id === 'upload')?.disabled).toBe(true);
		expect(uploading.actions.find((a) => a.id === 'newFolder')?.disabled).toBe(false);
		// A bulk move/delete in flight does not grey out the create actions.
		const bulk = state({ bulkRunning: true });
		expect(bulk.actions.every((a) => !a.disabled)).toBe(true);
	});
});

describe('filesBarState — selection mode (rows selected)', () => {
	it('offers copy, move, delete and clear in a writable directory', () => {
		const s = state({ selectedCount: 2 });
		expect(s.visible).toBe(true);
		expect(s.selectionMode).toBe(true);
		expect(ids(s)).toEqual(['copy', 'move', 'delete', 'clearSelection']);
	});

	it('never mixes the create actions into the selection row', () => {
		const s = state({ selectedCount: 1 });
		for (const id of ['upload', 'newFolder', 'selectAll']) {
			expect(ids(s)).not.toContain(id);
		}
	});

	it('offers only copy and clear on a read-only external drive', () => {
		const s = state({ inExternal: true, selectedCount: 2 });
		expect(ids(s)).toEqual(['copy', 'clearSelection']);
		expect(ids(s)).not.toContain('move');
		expect(ids(s)).not.toContain('delete');
	});

	it('offers restore and copy in a snapshot', () => {
		const s = state({ inSnapshot: true, selectedCount: 2 });
		expect(ids(s)).toEqual(['restore', 'copy', 'clearSelection']);
		expect(ids(s)).not.toContain('delete');
	});

	it('stays absent at the root, mirroring the desktop bulk bar guard', () => {
		// `selected.size > 0 && !isRoot` is the desktop condition; the bar must not
		// invent a selection mode the page itself would not show.
		const s = state({ isRoot: true, selectedCount: 2 });
		expect(s.visible).toBe(false);
		expect(s.actions).toEqual([]);
	});

	it('greys out every selection action while a bulk action runs', () => {
		const s = state({ selectedCount: 2, bulkRunning: true });
		expect(s.actions.every((a) => a.disabled)).toBe(true);
	});
});

describe('filesBarState — invariants across every reachable state', () => {
	const bools = [false, true];
	const combos: FilesBarContext[] = [];
	for (const isRoot of bools)
		for (const inExternal of bools)
			for (const inSnapshot of bools)
				for (const entryCount of [0, 3])
					for (const selectedCount of [0, 2])
						for (const uploading of bools)
							for (const bulkRunning of bools)
								combos.push({
									isRoot,
									inExternal,
									inSnapshot,
									entryCount,
									selectedCount,
									uploading,
									bulkRunning
								});

	it('covers the whole matrix', () => {
		expect(combos.length).toBe(128);
	});

	it('visible is exactly "there is at least one action"', () => {
		for (const ctx of combos) {
			const s = filesBarState(ctx);
			expect(s.visible, JSON.stringify(ctx)).toBe(s.actions.length > 0);
			if (!s.visible) expect(s.actions).toEqual([]);
		}
	});

	it('never lists an action twice', () => {
		for (const ctx of combos) {
			const s = filesBarState(ctx);
			expect(new Set(ids(s)).size, JSON.stringify(ctx)).toBe(s.actions.length);
		}
	});

	it('never offers a write where the page cannot write', () => {
		for (const ctx of combos) {
			const s = filesBarState(ctx);
			if (ctx.isRoot || ctx.inExternal || ctx.inSnapshot) {
				for (const id of WRITE_ACTIONS) {
					expect(ids(s), `${JSON.stringify(ctx)} offered ${id}`).not.toContain(id);
				}
			}
		}
	});

	it('offers copy / move / delete / restore only with a selection', () => {
		for (const ctx of combos) {
			const s = filesBarState(ctx);
			for (const id of ['copy', 'move', 'delete', 'restore', 'clearSelection']) {
				if (ids(s).includes(id)) {
					expect(ctx.selectedCount, `${JSON.stringify(ctx)} offered ${id} without a selection`).toBeGreaterThan(0);
				}
			}
		}
	});

	it('selectionMode is exactly "a non-root selection owns the bar"', () => {
		for (const ctx of combos) {
			const s = filesBarState(ctx);
			expect(s.selectionMode, JSON.stringify(ctx)).toBe(!ctx.isRoot && ctx.selectedCount > 0);
		}
	});

	it('shows no bar in any read-only location with nothing selected', () => {
		for (const ctx of combos) {
			if (ctx.selectedCount > 0) continue;
			const readOnly = ctx.isRoot || ctx.inExternal || ctx.inSnapshot;
			if (!readOnly) continue;
			expect(filesBarState(ctx).visible, JSON.stringify(ctx)).toBe(false);
		}
	});
});
