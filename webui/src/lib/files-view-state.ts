/**
 * The Files view's per-INSTANCE state (DESKTOP.md R2, C4/C8).
 *
 * Before the desktop could host `/files` twice, "which directory am I looking
 * at", "what is in the search box" and "which rows are selected" were page
 * fields. A page is a singleton — one mount, one set of fields — so that was
 * correct by accident. A view that renders in two windows is a *factory*: each
 * mount needs its own copy, or the second window's selection would silently be
 * the first window's, and clicking a row in one would highlight a row in the
 * other.
 *
 * So the state the view used to declare inline lives here as one plain object,
 * and `createFilesViewState()` is the only way to get one. Two properties make
 * it safe to own per instance:
 *
 *  1. **Nothing is module-level.** The object is built fresh on every call, and
 *     the two collections inside it (`selection.selected`, and the object that
 *     carries it) exist once per instance. There is no shared default that a
 *     first instance could mutate for the second.
 *  2. **It is data only.** No functions, no Svelte imports, no module state —
 *     which is what lets it be `$state(...)`-wrapped by the component (Svelte
 *     deep-proxies plain objects, and a class or a live binding would not) and
 *     tested in Node, where there is no DOM and no component to mount.
 *
 * Why these fields and no others: they are the ones that describe *what this
 * surface is showing*. The listing (`entries`), the dialogs, the job rows and
 * the drag queue are also per instance, but they are derived or transient and
 * never part of the "address" of a view; keeping them as component-local
 * `$state` keeps this object small enough to reason about. `focusIndex` is here
 * because a selection without its roving tab stop would leak focus between
 * instances the moment both render.
 *
 * `viewMode` and the sort are the exception to "transient": they were a
 * persisted browser preference (`uiPrefs.filesViewMode`). They are per-instance
 * here — a new instance is seeded from the preference, and changing the mode in
 * one instance writes the preference back for the next one — but the instance
 * already on screen keeps its own value. That is the deliberate multi-instance
 * change: two windows may show different modes, and `files-view-state.test.ts`
 * pins it. The preference itself still works: a reload still restores the mode.
 */

import { emptySelection, type FilesSelectionState } from './files-keyboard';
import type { FilesViewMode } from './uiPrefs.svelte';

/** The listing's sort column. Same three columns the table headers offer. */
export type FilesSortKey = 'name' | 'size' | 'modified';
export type FilesSortDir = 'asc' | 'desc';

/**
 * The per-instance state of one mounted Files view.
 *
 * Plain, serialisable-shaped data (the `Set` inside `selection` is the one
 * exception, and it is always read as an immutable value: every mutation below
 * replaces the whole `selection` object rather than editing the Set in place,
 * which is also what Svelte needs to see a change).
 */
export interface FilesViewState {
	/** Current directory, `/fs`-relative. `''` is the filesystem root. */
	path: string;
	/** The text in the name-search box. `''` means "not searching". */
	searchQuery: string;
	/** Selected names (stable across re-sorts) plus the anchor Shift extends from. */
	selection: FilesSelectionState;
	/** Row that owns the roving tab stop and the visible focus ring. */
	focusIndex: number;
	/** list | grid, seeded from the persisted preference. */
	viewMode: FilesViewMode;
	sortKey: FilesSortKey;
	sortDir: FilesSortDir;
	/** Show dot-files in the listing. A filter, not an action. */
	showHidden: boolean;
}

/** Everything a fresh instance may be seeded with; every field is optional. */
export interface FilesViewStateInit {
	path?: string;
	searchQuery?: string;
	selection?: FilesSelectionState;
	focusIndex?: number;
	viewMode?: FilesViewMode;
	sortKey?: FilesSortKey;
	sortDir?: FilesSortDir;
	showHidden?: boolean;
}

/**
 * Build the state for ONE view instance. Call it once per mount, never at
 * module scope: the whole point is that the returned object is not shared.
 *
 * Defaults are the page's historical ones: the `/fs` root, no search, nothing
 * selected, the list, name-ascending, hidden entries filtered out. `viewMode`
 * is passed in by the component from `uiPrefs` rather than read here, because
 * this module must stay rune-free and Node-testable.
 */
export function createFilesViewState(init: FilesViewStateInit = {}): FilesViewState {
	return {
		path: init.path ?? '',
		searchQuery: init.searchQuery ?? '',
		selection: init.selection ?? emptySelection(),
		focusIndex: init.focusIndex ?? -1,
		viewMode: init.viewMode ?? 'list',
		sortKey: init.sortKey ?? 'name',
		sortDir: init.sortDir ?? 'asc',
		showHidden: init.showHidden ?? false
	};
}

/**
 * The reset a navigation performs: a new listing has no meaningful focus index
 * or anchor, and an old selection would name rows that are not on screen any
 * more. The sort, the view mode and the "show hidden" filter are *display*
 * choices and deliberately survive navigation — clearing them on every folder
 * change would undo the operator's choice (and the real page already kept
 * them).
 *
 * The search query is cleared by the caller's `browse()` (which owns the
 * `clearSearch()` call that also cancels in-flight requests); this helper only
 * owns the selection half so the two cannot disagree about who resets what.
 */
export function resetSelectionForNavigation(state: FilesViewState): void {
	state.selection = emptySelection();
	state.focusIndex = -1;
}

/**
 * Toggle a sort column, or flip the direction when it is already active.
 *
 * A newly chosen column starts from the useful end: names ascending, sizes and
 * mtimes descending (the biggest / newest first is what the click usually
 * wants). Identical to the inline `toggleSort` the page had, so a refactor
 * cannot drift the ordering.
 */
export function toggleSort(state: FilesViewState, key: FilesSortKey): void {
	if (state.sortKey === key) {
		state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
		return;
	}
	state.sortKey = key;
	state.sortDir = key === 'name' ? 'asc' : 'desc';
}

/**
 * May this instance run its DISPLAY polling right now? (DESKTOP.md C8.)
 *
 * High-frequency polling is only allowed while the surface is active (topmost,
 * not minimized) AND the browser tab is visible. Both halves are the caller's
 * to supply: `active` comes from the host context (route mode is always true),
 * `hidden` from `document.visibilityState`.
 *
 * This is only about the view's polling. Engine jobs (upload, copy, archive,
 * extract) are requests the server runs to completion; a backgrounded window
 * pauses the *reporting*, never the work.
 */
export function jobPollingAllowed(active: boolean, documentHidden: boolean): boolean {
	return active && !documentHidden;
}

/**
 * The `initial` parameters the `/files` URL has always carried, read from a
 * query string.
 *
 * The semantics are the R1 ones, unchanged, because they are bookmarked and
 * linked from universal search:
 *   - `?path=` is relative to `/fs` (a leading `/fs` is tolerated and stripped
 *     by the view, which is what the old `replace(/^\/fs\/?/, '')` did);
 *   - `?file=` names one entry inside that directory; the view opens its
 *     preview once the listing that contains it has loaded;
 *   - an absent or empty parameter means "not given" — exactly what the old
 *     `if (deepLinkedFile)` test did.
 *
 * It lives here, not in the adapter, for one reason: the adapter is a template
 * with no logic, and this is the piece of URL semantics worth a Node test.
 * The return type is structurally the frozen `AppInitial` (C4) without
 * depending on the desktop module — the state module stays free of it.
 */
export function initialFromQuery(search: string): { path?: string; file?: string } {
	const params = new URLSearchParams(search);
	const initial: { path?: string; file?: string } = {};
	const path = params.get('path');
	const file = params.get('file');
	if (path) initial.path = path;
	if (file) initial.file = file;
	return initial;
}
