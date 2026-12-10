import { describe, expect, it } from 'vitest';
import {
	TYPEAHEAD_TIMEOUT_MS,
	applyClick,
	applyKeyboardMove,
	columnsFromGridTemplate,
	emptySelection,
	extendSelection,
	isFilesNavKey,
	moveFocusIndex,
	revealBehavior,
	rowTabIndex,
	selectAll,
	toggleAt,
	typeaheadMatch,
	typeaheadStep,
	type FilesSelectionState
} from './files-keyboard';

// Pure file-manager keyboard logic.
//
// These tests are the behaviour proof for the navigation/selection model:
// every awkward case the feature has to survive is ordinary arithmetic here,
// so it can be asserted without a browser. What they cannot prove — that a
// real key event reaches the handler, that DOM focus lands on the row, that a
// screen reader announces the count — needs a browser.

const NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];

function selection(...names: string[]): FilesSelectionState {
	return { selected: new Set(names), anchor: -1 };
}

describe('moveFocusIndex: list', () => {
	it('moves by one and clamps at both ends', () => {
		expect(moveFocusIndex(2, 5, 'ArrowDown')).toBe(3);
		expect(moveFocusIndex(2, 5, 'ArrowUp')).toBe(1);
		expect(moveFocusIndex(4, 5, 'ArrowDown')).toBe(4);
		expect(moveFocusIndex(0, 5, 'ArrowUp')).toBe(0);
	});

	it('jumps to the first and last row with Home/End', () => {
		expect(moveFocusIndex(3, 5, 'Home')).toBe(0);
		expect(moveFocusIndex(1, 5, 'End')).toBe(4);
	});

	it('enters the list at the first row when nothing is focused yet', () => {
		expect(moveFocusIndex(-1, 5, 'ArrowDown')).toBe(0);
		expect(moveFocusIndex(-1, 5, 'ArrowUp')).toBe(0);
		expect(moveFocusIndex(-1, 5, 'End')).toBe(4);
	});

	it('does not treat Left/Right as list navigation', () => {
		expect(moveFocusIndex(2, 5, 'ArrowLeft')).toBe(2);
		expect(moveFocusIndex(2, 5, 'ArrowRight')).toBe(2);
	});

	it('clamps a stale index instead of throwing or going negative', () => {
		expect(moveFocusIndex(99, 5, 'ArrowDown')).toBe(4);
		expect(moveFocusIndex(99, 5, 'ArrowUp')).toBe(3);
	});

	it('returns -1 for an empty view', () => {
		expect(moveFocusIndex(0, 0, 'ArrowDown')).toBe(-1);
		expect(moveFocusIndex(-1, 0, 'Home')).toBe(-1);
	});
});

describe('moveFocusIndex: grid columns', () => {
	// 7 tiles in 3 columns: rows are [0 1 2] [3 4 5] [6].
	const COUNT = 7;
	const COLS = 3;
	const move = (current: number, key: Parameters<typeof moveFocusIndex>[2]) =>
		moveFocusIndex(current, COUNT, key, { spatial: true, columns: COLS });

	it('moves Left/Right by one cell', () => {
		expect(move(1, 'ArrowRight')).toBe(2);
		expect(move(1, 'ArrowLeft')).toBe(0);
		// Crossing a row boundary is still one cell along the reading order.
		expect(move(2, 'ArrowRight')).toBe(3);
		expect(move(3, 'ArrowLeft')).toBe(2);
	});

	it('moves Up/Down by the measured column count', () => {
		// Row 2 would start at index 6, but index 4 has no row below it.
		expect(move(4, 'ArrowDown')).toBe(4);
		expect(move(1, 'ArrowDown')).toBe(4);
		expect(move(4, 'ArrowUp')).toBe(1);
	});

	it('clamps at the top and bottom instead of leaving the grid', () => {
		// Top row: Up stays in the same column rather than jumping to index 0.
		expect(move(2, 'ArrowUp')).toBe(2);
		// Last row: Down stays put (5 + 3 > 6).
		expect(move(5, 'ArrowDown')).toBe(5);
		expect(move(6, 'ArrowDown')).toBe(6);
	});

	it('clamps Left/Right at the first and last cell', () => {
		expect(move(0, 'ArrowLeft')).toBe(0);
		expect(move(6, 'ArrowRight')).toBe(6);
	});

	it('handles a single-column grid and a fresh focus', () => {
		expect(moveFocusIndex(1, 4, 'ArrowDown', { spatial: true, columns: 1 })).toBe(2);
		expect(moveFocusIndex(-1, 7, 'ArrowDown', { spatial: true, columns: 3 })).toBe(0);
		expect(moveFocusIndex(-1, 7, 'End', { spatial: true, columns: 3 })).toBe(6);
	});

	it('ignores a non-positive column count', () => {
		expect(moveFocusIndex(2, 7, 'ArrowDown', { spatial: true, columns: 0 })).toBe(3);
	});
});

describe('arrow-key selection', () => {
	it('a plain arrow selects exactly the focused row', () => {
		const before = selection('bravo');
		const result = applyKeyboardMove(before, NAMES, 1, 'ArrowDown');
		expect(result.focus).toBe(2);
		expect([...result.selection.selected]).toEqual(['charlie']);
		expect(result.selection.anchor).toBe(2);
	});

	it('Shift+Arrow extends from the anchor and moves the focus', () => {
		const before: FilesSelectionState = { selected: new Set(['bravo']), anchor: 1 };
		const result = applyKeyboardMove(before, NAMES, 1, 'ArrowDown', {
			extend: true,
			columns: 1
		});
		expect(result.focus).toBe(2);
		expect([...result.selection.selected]).toEqual(['bravo', 'charlie']);
		expect(result.selection.anchor).toBe(1);
	});

	it('Shift+Arrow backwards shrinks the range instead of growing it', () => {
		let state: FilesSelectionState = { selected: new Set(NAMES), anchor: 0 };
		// Extend out to index 4, then walk back to 2: the range must shrink.
		state = applyKeyboardMove(state, NAMES, 0, 'End', { extend: true }).selection;
		expect([...state.selected]).toEqual(NAMES);
		state = applyKeyboardMove(state, NAMES, 4, 'ArrowUp', { extend: true }).selection;
		expect([...state.selected]).toEqual(['alpha', 'bravo', 'charlie', 'delta']);
		state = applyKeyboardMove(state, NAMES, 3, 'ArrowUp', { extend: true }).selection;
		expect([...state.selected]).toEqual(['alpha', 'bravo', 'charlie']);
	});

	it('Shift+Arrow past the end clamps the focus and selects through the last row', () => {
		const before: FilesSelectionState = { selected: new Set(['delta']), anchor: 3 };
		const result = applyKeyboardMove(before, NAMES, 4, 'ArrowDown', { extend: true });
		expect(result.focus).toBe(4);
		expect([...result.selection.selected]).toEqual(['delta', 'echo']);
	});

	it('seeds a missing anchor from the focused row', () => {
		const result = applyKeyboardMove(emptySelection(), NAMES, 2, 'ArrowDown', {
			extend: true
		});
		expect([...result.selection.selected]).toEqual(['charlie', 'delta']);
		expect(result.selection.anchor).toBe(2);
	});

	it('Ctrl/Cmd+Arrow moves focus without touching the selection and moves the anchor', () => {
		const selected = new Set(['alpha', 'echo']);
		const before: FilesSelectionState = { selected, anchor: 1 };
		const result = applyKeyboardMove(before, NAMES, 1, 'ArrowDown', { keep: true });
		expect(result.focus).toBe(2);
		expect(result.selection.selected).toBe(selected);
		expect(result.selection.anchor).toBe(2);
	});

	it('a clamped move still replaces/extends as the key implies', () => {
		const clamped = applyKeyboardMove(
			selection('alpha', 'echo'),
			NAMES,
			4,
			'ArrowDown'
		);
		expect(clamped.focus).toBe(4);
		expect([...clamped.selection.selected]).toEqual(['echo']);
	});
});

describe('extendSelection', () => {
	it('keeps an anchor that is still in range', () => {
		const state = extendSelection({ selected: new Set(), anchor: 1 }, NAMES, 0, 3);
		expect([...state.selected]).toEqual(['bravo', 'charlie', 'delta']);
		expect(state.anchor).toBe(1);
	});

	it('treats an out-of-range anchor as the focused row', () => {
		const state = extendSelection({ selected: new Set(), anchor: 99 }, NAMES, 3, 1);
		expect([...state.selected]).toEqual(['bravo', 'charlie', 'delta']);
		expect(state.anchor).toBe(3);
	});

	it('returns the same state for an empty listing', () => {
		const before = selection('x');
		expect(extendSelection(before, [], -1, 0)).toBe(before);
	});
});

describe('toggling with Space', () => {
	it('adds a row without clearing the others', () => {
		const before = selection('alpha');
		const next = toggleAt(before, NAMES, 2);
		expect([...next.selected].sort()).toEqual(['alpha', 'charlie']);
		expect(next.anchor).toBe(2);
	});

	it('removes a row without clearing the others', () => {
		const before = selection('alpha', 'charlie');
		const next = toggleAt(before, NAMES, 2);
		expect([...next.selected]).toEqual(['alpha']);
	});

	it('toggles the anchor itself and keeps it as the anchor', () => {
		const before: FilesSelectionState = { selected: new Set(['bravo']), anchor: 1 };
		const off = toggleAt(before, NAMES, 1);
		expect([...off.selected]).toEqual([]);
		expect(off.anchor).toBe(1);
		const on = toggleAt(off, NAMES, 1);
		expect([...on.selected]).toEqual(['bravo']);
		expect(on.anchor).toBe(1);
	});

	it('ignores an out-of-range row', () => {
		const before = selection('alpha');
		expect(toggleAt(before, NAMES, 9)).toBe(before);
	});
});

describe('mouse clicks share the keyboard model', () => {
	it('a plain click selects just the clicked row', () => {
		const result = applyClick(selection('alpha', 'bravo'), NAMES, 3);
		expect(result.focus).toBe(3);
		expect([...result.selection.selected]).toEqual(['delta']);
		expect(result.selection.anchor).toBe(3);
	});

	it('Ctrl/Cmd+click toggles the clicked row', () => {
		const result = applyClick(selection('alpha'), NAMES, 1, { toggle: true });
		expect([...result.selection.selected].sort()).toEqual(['alpha', 'bravo']);
	});

	it('Shift+click extends from the anchor', () => {
		const before: FilesSelectionState = { selected: new Set(['bravo']), anchor: 1 };
		const result = applyClick(before, NAMES, 3, { range: true });
		expect([...result.selection.selected]).toEqual(['bravo', 'charlie', 'delta']);
		expect(result.selection.anchor).toBe(1);
	});

	it('Shift+click with no anchor behaves like a plain click', () => {
		const result = applyClick(emptySelection(), NAMES, 2, { range: true });
		expect([...result.selection.selected]).toEqual(['charlie']);
		expect(result.selection.anchor).toBe(2);
	});

	it('ignores a click outside the listing', () => {
		const before = selection('alpha');
		const result = applyClick(before, NAMES, 9);
		expect(result.selection).toBe(before);
	});
});

describe('select all and clear', () => {
	it('selects every name in the current view', () => {
		const state = selectAll(NAMES, 2);
		expect([...state.selected]).toEqual(NAMES);
		expect(state.anchor).toBe(2);
	});

	it('anchors at the first row when nothing is focused', () => {
		expect(selectAll(NAMES, -1).anchor).toBe(0);
	});

	it('has nothing to select in an empty view', () => {
		expect([...selectAll([], 0).selected]).toEqual([]);
		expect(selectAll([], 0).anchor).toBe(-1);
	});

	it('clearing drops the selection and the anchor but not the focus concept', () => {
		expect([...emptySelection().selected]).toEqual([]);
		expect(emptySelection().anchor).toBe(-1);
	});
});

describe('roving tabindex', () => {
	it('gives one row the tab stop and the rest -1', () => {
		expect([0, 1, 2].map((i) => rowTabIndex(i, 1, 3))).toEqual([-1, 0, -1]);
	});

	it('falls back to the first row when nothing is focused', () => {
		expect([0, 1, 2].map((i) => rowTabIndex(i, -1, 3))).toEqual([0, -1, -1]);
	});

	it('returns -1 for an out-of-range row or an empty listing', () => {
		expect(rowTabIndex(3, 0, 3)).toBe(-1);
		expect(rowTabIndex(0, 0, 0)).toBe(-1);
	});
});

describe('grid columns from the rendered layout', () => {
	it('counts the resolved track list', () => {
		expect(columnsFromGridTemplate('168px 168px 168px')).toBe(3);
		expect(columnsFromGridTemplate('100px')).toBe(1);
	});

	it('counts a minmax() track once', () => {
		expect(columnsFromGridTemplate('minmax(0px, 1fr) 200px')).toBe(2);
	});

	it('falls back to one column without layout information', () => {
		expect(columnsFromGridTemplate('')).toBe(1);
		expect(columnsFromGridTemplate(null)).toBe(1);
		expect(columnsFromGridTemplate('none')).toBe(1);
	});
});

describe('type-ahead', () => {
	const T0 = 1_000_000;

	it('starts a fresh buffer on the first character', () => {
		const step = typeaheadStep(null, 'c', T0);
		expect(step).not.toBeNull();
		expect(step?.buffer).toBe('c');
		expect(step?.fresh).toBe(true);
	});

	it('extends the buffer inside the timeout', () => {
		let step = typeaheadStep(null, 'c', T0);
		step = typeaheadStep(step, 'h', T0 + 200);
		expect(step?.buffer).toBe('ch');
		expect(step?.fresh).toBe(false);
		step = typeaheadStep(step, 'a', T0 + 400);
		expect(step?.buffer).toBe('cha');
	});

	it('resets the buffer once the timeout has elapsed', () => {
		let step = typeaheadStep(null, 'c', T0);
		step = typeaheadStep(step, 'h', T0 + TYPEAHEAD_TIMEOUT_MS + 1);
		expect(step?.buffer).toBe('h');
		expect(step?.fresh).toBe(true);
	});

	it('treats a keystroke exactly at the timeout as still continuing', () => {
		const first = typeaheadStep(null, 'c', T0);
		const next = typeaheadStep(first, 'h', T0 + TYPEAHEAD_TIMEOUT_MS);
		expect(next?.buffer).toBe('ch');
	});

	it('ignores Space and multi-character keys', () => {
		expect(typeaheadStep(null, ' ', T0)).toBeNull();
		expect(typeaheadStep(null, 'Enter', T0)).toBeNull();
		expect(typeaheadStep(null, 'ArrowDown', T0)).toBeNull();
	});

	it('matches case-insensitively from the given row', () => {
		const names = ['README.md', 'report.txt', 'zeta.bin'];
		expect(typeaheadMatch(names, 'r', 0)).toBe(0);
		expect(typeaheadMatch(names, 'RE', 0)).toBe(0);
		expect(typeaheadMatch(names, 're', 1)).toBe(1);
	});

	it('wraps around to find a match above the starting row', () => {
		expect(typeaheadMatch(NAMES, 'a', 3)).toBe(0);
	});

	it('returns -1 when nothing starts with the buffer', () => {
		expect(typeaheadMatch(NAMES, 'zz', 0)).toBe(-1);
		expect(typeaheadMatch(NAMES, '', 0)).toBe(-1);
	});

	it('matches a non-Latin prefix', () => {
		expect(typeaheadMatch(['报告.txt', '照片.png'], '报', 0)).toBe(0);
	});

	it('resets the search start after the buffer expires', () => {
		// Type "c" on row 3: a fresh buffer advances to the next match (charlie,
		// index 2 after wrapping), not to the row under the cursor.
		const fresh = typeaheadStep(null, 'c', T0);
		expect(typeaheadMatch(NAMES, fresh!.buffer, 3 + 1)).toBe(2);

		// Once the buffer continues, matching stays on the current row.
		const continuing = typeaheadStep(fresh, 'h', T0 + 100);
		const match = typeaheadMatch(NAMES, continuing!.buffer, 2);
		expect(match).toBe(2);
		expect(continuing?.fresh).toBe(false);
	});
});

describe('reduced-motion scroll behaviour', () => {
	it('uses smooth scrolling only when motion is allowed', () => {
		expect(revealBehavior(false)).toBe('smooth');
		expect(revealBehavior(true)).toBe('auto');
	});
});

describe('isFilesNavKey', () => {
	it('accepts exactly the six navigation keys', () => {
		for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
			expect(isFilesNavKey(key), key).toBe(true);
		}
		for (const key of ['Enter', 'Space', 'a', 'PageDown']) {
			expect(isFilesNavKey(key), key).toBe(false);
		}
	});
});
