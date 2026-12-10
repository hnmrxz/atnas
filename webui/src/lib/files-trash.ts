/**
 * Pure logic behind the Files page recycle-bin dialog.
 *
 * The dialog needs three things that are easy to get subtly wrong and easy to
 * test without a browser: which rows are selected after a toggle, what a
 * refresh does to a stale selection, and the exact wording of the "delete
 * forever" confirmation (it must name the item, not just say "Delete?").
 *
 * The engine's entry `path` is deliberately absent from these helpers: it is an
 * implementation detail of the bin layout, and the UI acts by `id` through
 * `POST /api/files/trash/purge`. Nothing here may surface it as copy.
 */

/** The parts of a recycle-bin row this logic needs. */
export interface TrashRow {
	id: string;
	name: string;
}

/** How many names the confirmation lists before collapsing to "and N more". */
export const TRASH_CONFIRM_NAME_LIMIT = 5;

/**
 * Toggle one row in the selection set. Returns a new Set so Svelte runes see a
 * value change; every other row's state is preserved exactly.
 */
export function toggleTrashSelection(
	selected: ReadonlySet<string>,
	id: string
): Set<string> {
	const next = new Set(selected);
	if (next.has(id)) next.delete(id);
	else next.add(id);
	return next;
}

/** Every id currently listed, as a selection set. */
export function selectAllTrash(entries: readonly TrashRow[]): Set<string> {
	return new Set(entries.map((entry) => entry.id));
}

/** True when every listed row is selected (and there is at least one row). */
export function isAllTrashSelected(
	entries: readonly TrashRow[],
	selected: ReadonlySet<string>
): boolean {
	return entries.length > 0 && entries.every((entry) => selected.has(entry.id));
}

/**
 * Keep only ids that are still in the listing. Called after every reload, so a
 * row purged or restored elsewhere can never keep a ghost selection alive.
 */
export function pruneTrashSelection(
	selected: ReadonlySet<string>,
	entries: readonly TrashRow[]
): Set<string> {
	const listed = new Set(entries.map((entry) => entry.id));
	return new Set([...selected].filter((id) => listed.has(id)));
}

/** The selected rows, in listing order (never the click order). */
export function selectedTrashEntries<T extends TrashRow>(
	entries: readonly T[],
	selected: ReadonlySet<string>
): T[] {
	return entries.filter((entry) => selected.has(entry.id));
}

/** The confirmation the dialog renders for a permanent delete. */
export interface TrashPurgeConfirmation {
	/** Ids to send to `POST /api/files/trash/purge`, in listing order. */
	ids: string[];
	/** Every name being deleted, in listing order. */
	names: string[];
	/** The names the dialog lists (bounded by `TRASH_CONFIRM_NAME_LIMIT`). */
	shownNames: string[];
	/** How many names the "and N more" line covers; 0 when none are hidden. */
	hiddenCount: number;
	/** i18n key + placeholders for the dialog title. */
	titleKey: string;
	titleVars: Record<string, string | number>;
	/** i18n key + placeholders for the dialog body. */
	bodyKey: string;
	bodyVars: Record<string, string | number>;
}

/**
 * Build the "delete forever" confirmation for a selection.
 *
 * One row is named in the title (`Delete “report.txt” forever?`); several are
 * counted (`Delete 3 items forever?`) and listed underneath. Returns null when
 * the selection names no listed row, which is what stops the dialog from ever
 * opening on an empty or stale selection.
 */
export function trashPurgeConfirmation<T extends TrashRow>(
	entries: readonly T[],
	selected: ReadonlySet<string>
): TrashPurgeConfirmation | null {
	const rows = selectedTrashEntries(entries, selected);
	if (rows.length === 0) return null;
	const ids = rows.map((row) => row.id);
	const names = rows.map((row) => row.name);
	if (rows.length === 1) {
		return {
			ids,
			names,
			shownNames: names,
			hiddenCount: 0,
			titleKey: 'files.trash.deleteForeverTitleOne',
			titleVars: { name: names[0] },
			bodyKey: 'files.trash.deleteForeverBody',
			bodyVars: {}
		};
	}
	return {
		ids,
		names,
		shownNames: names.slice(0, TRASH_CONFIRM_NAME_LIMIT),
		hiddenCount: Math.max(0, names.length - TRASH_CONFIRM_NAME_LIMIT),
		titleKey: 'files.trash.deleteForeverTitleMany',
		titleVars: { count: rows.length },
		bodyKey: 'files.trash.deleteForeverBodyMany',
		bodyVars: { count: rows.length }
	};
}
