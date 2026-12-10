/**
 * Which primary actions the Files page offers in its mobile bottom bar.
 *
 * The bar is a thumb-reachable duplicate of controls that already exist
 * elsewhere on the page (toolbar and bulk-selection bar), so the interesting
 * question is not "what can the page do" but "what may a phone user press right
 * now, given the location and the current selection". That decision is a pure
 * function on purpose: the node test environment has no layout engine, and the
 * component should only wire props to buttons.
 *
 * The rules below mirror the guards on the existing controls exactly, with one
 * deliberate exception: the toolbar's Upload / New Folder buttons are shown in
 * a read-only snapshot (`{@html}`-free `{#if !isRoot && !inExternal}`), even
 * though writes there fail. The bottom bar applies the stricter
 * `!inSnapshot` guard from `canMoveEntries`, because a bar that keeps offering
 * a write the engine will reject is worse than one action fewer. See
 * `files/mobileReadOnly` in the tests.
 */

/** Every action the bar knows how to render. */
export type FilesBarActionId =
	| 'selectAll'
	| 'upload'
	| 'newFolder'
	| 'copy'
	| 'move'
	| 'delete'
	| 'restore'
	| 'clearSelection';

/** The page state the decision depends on. All fields are read-only inputs. */
export interface FilesBarContext {
	/** At the `/fs` top level: no writable target and no selectable rows. */
	isRoot: boolean;
	/** Inside an external drive: mounted read-only. */
	inExternal: boolean;
	/** Inside a read-only snapshot (`<fs>/<subvol>@<snap>/…`). */
	inSnapshot: boolean;
	/** Rows currently listed (folders + files) after the hidden-file filter. */
	entryCount: number;
	/** Rows currently selected. */
	selectedCount: number;
	/** A button-path upload is in flight. */
	uploading: boolean;
	/** A bulk move/delete/restore is in flight. */
	bulkRunning: boolean;
}

export interface FilesBarAction {
	id: FilesBarActionId;
	/**
	 * Greyed out but still present, exactly like the desktop control it mirrors:
	 * removing it would make the bar's width jump while an upload runs.
	 */
	disabled: boolean;
}

export interface FilesBarState {
	/** Whether the bar renders at all. */
	visible: boolean;
	/**
	 * True when the bar shows the selection actions instead of the create
	 * actions. The bar has one row of room on a 375px screen, so the two sets
	 * never appear together.
	 */
	selectionMode: boolean;
	actions: FilesBarAction[];
}

const NOTHING: FilesBarState = { visible: false, selectionMode: false, actions: [] };

/**
 * Decide the bar's contents.
 *
 * Precedence:
 *  1. A live selection owns the bar — those actions are the user's current
 *     intent, and they are the ones that need to be under the thumb.
 *  2. With nothing selected, the bar offers the page's write actions, but only
 *     where the page can actually write.
 *  3. Otherwise the bar is absent rather than disabled: an always-on bar with
 *     nothing usable in it just steals 48px from a phone screen.
 */
export function filesBarState(ctx: FilesBarContext): FilesBarState {
	// Mirrors the desktop bulk bar's own guard (`selected.size > 0 && !isRoot`).
	if (!ctx.isRoot && ctx.selectedCount > 0) {
		const ids: FilesBarActionId[] = ctx.inExternal
			? ['copy']
			: ctx.inSnapshot
				? ['restore', 'copy']
				: ['copy', 'move', 'delete'];
		// Clearing the selection is always possible, and always last.
		ids.push('clearSelection');
		return {
			visible: true,
			selectionMode: true,
			actions: ids.map((id) => ({ id, disabled: ctx.bulkRunning }))
		};
	}

	// Read-only locations (and the filesystem root, which has nothing to write
	// into) get no bar while nothing is selected: there is no primary action.
	if (ctx.isRoot || ctx.inExternal || ctx.inSnapshot) return NOTHING;

	const actions: FilesBarAction[] = [];
	// The header select-all checkbox only exists when there is a listing.
	if (ctx.entryCount > 0) actions.push({ id: 'selectAll', disabled: false });
	actions.push({ id: 'newFolder', disabled: false });
	// Mirrors `<Button ... disabled={uploading}>` on the toolbar's Upload.
	actions.push({ id: 'upload', disabled: ctx.uploading });
	return { visible: true, selectionMode: false, actions };
}
