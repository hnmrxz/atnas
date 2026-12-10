import { describe, expect, it } from 'vitest';
import {
	TRASH_CONFIRM_NAME_LIMIT,
	isAllTrashSelected,
	pruneTrashSelection,
	selectAllTrash,
	selectedTrashEntries,
	toggleTrashSelection,
	trashPurgeConfirmation,
	type TrashRow
} from './files-trash';

const rows: TrashRow[] = [
	{ id: 'a', name: 'report.txt' },
	{ id: 'b', name: 'holiday' },
	{ id: 'c', name: 'notes.md' }
];

describe('recycle-bin multi-select set', () => {
	it('toggling one row never drops a sibling selection', () => {
		let selected = new Set<string>();
		selected = toggleTrashSelection(selected, 'a');
		selected = toggleTrashSelection(selected, 'b');
		expect([...selected]).toEqual(['a', 'b']);

		// Toggling a third row adds it, and toggling it again keeps the others.
		selected = toggleTrashSelection(selected, 'c');
		expect([...selected]).toEqual(['a', 'b', 'c']);
		selected = toggleTrashSelection(selected, 'c');
		expect([...selected]).toEqual(['a', 'b']);
		selected = toggleTrashSelection(selected, 'a');
		expect([...selected]).toEqual(['b']);
	});

	it('toggling the same row twice returns an equal set and leaves no residue', () => {
		const original = new Set(['a', 'b']);
		const toggled = toggleTrashSelection(toggleTrashSelection(original, 'c'), 'c');
		expect([...toggled].sort()).toEqual([...original].sort());
		// The input set is never mutated in place.
		expect([...original]).toEqual(['a', 'b']);
	});

	it('select-all and all-selected agree, and an empty listing is never "all selected"', () => {
		const all = selectAllTrash(rows);
		expect([...all]).toEqual(['a', 'b', 'c']);
		expect(isAllTrashSelected(rows, all)).toBe(true);
		expect(isAllTrashSelected([], new Set())).toBe(false);
		expect(isAllTrashSelected(rows, new Set(['a', 'b']))).toBe(false);
	});

	it('a reload prunes ids that are gone but keeps visible ones', () => {
		const selected = new Set(['a', 'ghost']);
		expect([...pruneTrashSelection(selected, rows)]).toEqual(['a']);
		// An emptied bin clears the selection entirely.
		expect(pruneTrashSelection(selected, []).size).toBe(0);
	});

	it('selected rows keep listing order, not click order', () => {
		const selected = new Set(['c', 'a']);
		expect(selectedTrashEntries(rows, selected).map((row) => row.id)).toEqual(['a', 'c']);
		expect(selectedTrashEntries(rows, new Set())).toEqual([]);
	});
});

describe('delete-forever confirmation text', () => {
	it('names the one entry being deleted', () => {
		const confirmation = trashPurgeConfirmation(rows, new Set(['b']));
		expect(confirmation).not.toBeNull();
		expect(confirmation?.ids).toEqual(['b']);
		expect(confirmation?.names).toEqual(['holiday']);
		expect(confirmation?.titleKey).toBe('files.trash.deleteForeverTitleOne');
		expect(confirmation?.titleVars).toEqual({ name: 'holiday' });
		// The title is the strong part: the dialog names the item, not just a count.
		expect(confirmation?.titleVars.name).toContain('holiday');
		expect(confirmation?.bodyKey).toBe('files.trash.deleteForeverBody');
	});

	it('counts several entries, lists them, and keeps listing order', () => {
		const confirmation = trashPurgeConfirmation(rows, new Set(['c', 'a']));
		expect(confirmation?.ids).toEqual(['a', 'c']);
		expect(confirmation?.names).toEqual(['report.txt', 'notes.md']);
		expect(confirmation?.titleKey).toBe('files.trash.deleteForeverTitleMany');
		expect(confirmation?.titleVars).toEqual({ count: 2 });
		expect(confirmation?.bodyKey).toBe('files.trash.deleteForeverBodyMany');
		expect(confirmation?.bodyVars).toEqual({ count: 2 });
		expect(confirmation?.hiddenCount).toBe(0);
	});

	it('bounds the listed names and reports how many are hidden', () => {
		const many: TrashRow[] = Array.from({ length: TRASH_CONFIRM_NAME_LIMIT + 3 }, (_, i) => ({
			id: `id-${i}`,
			name: `file-${i}.txt`
		}));
		const confirmation = trashPurgeConfirmation(many, selectAllTrash(many));
		expect(confirmation?.titleVars).toEqual({ count: many.length });
		expect(confirmation?.shownNames).toHaveLength(TRASH_CONFIRM_NAME_LIMIT);
		expect(confirmation?.hiddenCount).toBe(3);
	});

	it('refuses to build a confirmation for an empty or stale selection', () => {
		expect(trashPurgeConfirmation(rows, new Set())).toBeNull();
		expect(trashPurgeConfirmation(rows, new Set(['ghost']))).toBeNull();
		// An empty listing cannot confirm anything either.
		expect(trashPurgeConfirmation([], new Set(['a']))).toBeNull();
	});

	it('never carries the engine-internal path into the dialog', () => {
		const withPath = rows.map((row) => ({ ...row, path: `first/.atnas-trash/${row.id}` }));
		const confirmation = trashPurgeConfirmation(withPath, new Set(['a']));
		expect(JSON.stringify(confirmation)).not.toContain('.atnas-trash');
		expect(Object.keys(confirmation ?? {})).not.toContain('path');
	});
});
