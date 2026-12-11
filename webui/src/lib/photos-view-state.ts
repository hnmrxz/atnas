/**
 * The Photos view's per-INSTANCE state (DESKTOP.md R2 C4/C8).
 *
 * Why this file exists, in one sentence: the photos surface used to be a page,
 * and a page is a singleton — one mount, one set of fields. It is now a VIEW
 * that a desktop window can host, so every field that describes *what this
 * surface is showing* has to be built per mount. Two Photos windows that shared
 * `selected` or `lightboxPath` would select and step through photos together —
 * the exact multi-instance bug `files-view-state.ts` was written to prevent.
 *
 * What lives here and what does not:
 *
 *   - HERE: the operator's place in the surface — the scan root, the filter
 *     (everything / starred), selection mode and the selection itself, the
 *     album being viewed and the album manager's draft fields, the picker, the
 *     lightbox position and the detail drawer's subject. These are the fields
 *     that must not leak between instances.
 *   - NOT HERE: the scanned images, the capture map, the album list and the
 *     load/error flags. Those are DATA that arrives from the engine; they are
 *     `$state` in the component, the same way `FilesView` keeps its listing
 *     local. Putting them here would make this module the second place that
 *     knows the engine's response shape.
 *
 * This module is data + pure functions only: no Svelte imports, no module-level
 * mutable state, so it is safe to `$state(...)`-wrap in the component (Svelte
 * deep-proxies plain objects) and testable in Node, where there is no DOM.
 *
 * The state is per instance, but the persisted `uiPrefs` of a page remain the
 * page's: nothing in Photos was persisted, so nothing had to move.
 */

/** The scan root, `/fs`-relative: `''` means every mounted filesystem. */
export type PhotosScope = string;

/**
 * The per-instance state of one mounted Photos view.
 *
 * Field-for-field the page-level variables that described the surface, with
 * names that say which surface they belong to (`albumsOpen` is the manager, not
 * the album being viewed).
 */
export interface PhotosViewState {
	/** Chosen scan root, relative to `/fs` (`''` = every mounted filesystem). */
	root: PhotosScope;
	/** Restrict the wall to starred photos. */
	favoritesOnly: boolean;
	/** Selection mode: a tile click selects instead of opening the viewer. */
	selecting: boolean;
	/** Selected paths, in the order they were chosen. */
	selected: string[];
	/** The album being viewed, if any. */
	activeAlbumId: string | null;
	/** Is the album manager panel open? */
	albumsOpen: boolean;
	/** Draft name in the create form. */
	newAlbumName: string;
	/** Why the create form refuses the typed name, if it does. */
	newAlbumProblem: string;
	/** Album being renamed, if any. */
	renamingId: string | null;
	renameDraft: string;
	renameProblem: string;
	/** Which album's "add the selection here" menu is open (`null` = closed). */
	addTargetId: string | null;
	/** The path the viewer is on (`null` = closed). Path, never an index: the wall re-sorts. */
	lightboxPath: string | null;
	/** The path the EXIF/details drawer is on (`null` = closed). */
	detailPath: string | null;
	/** Is the folder picker open? */
	pickerOpen: boolean;
	/** Cover candidate index per album id, advanced by failed thumbnails. */
	coverIndex: Record<string, number>;
}

/** Everything a fresh instance may be seeded with; every field is optional. */
export type PhotosViewStateInit = Partial<PhotosViewState>;

/**
 * Build the state for ONE view instance. Call it once per mount, never at module
 * scope: the whole point of the factory is that the returned object is not
 * shared. Defaults are the page's historical ones — all storage, everything,
 * no selection, every overlay closed.
 */
export function createPhotosViewState(init: PhotosViewStateInit = {}): PhotosViewState {
	return {
		root: init.root ?? '',
		favoritesOnly: init.favoritesOnly ?? false,
		selecting: init.selecting ?? false,
		selected: [...(init.selected ?? [])],
		activeAlbumId: init.activeAlbumId ?? null,
		albumsOpen: init.albumsOpen ?? false,
		newAlbumName: init.newAlbumName ?? '',
		newAlbumProblem: init.newAlbumProblem ?? '',
		renamingId: init.renamingId ?? null,
		renameDraft: init.renameDraft ?? '',
		renameProblem: init.renameProblem ?? '',
		addTargetId: init.addTargetId ?? null,
		lightboxPath: init.lightboxPath ?? null,
		detailPath: init.detailPath ?? null,
		pickerOpen: init.pickerOpen ?? false,
		coverIndex: { ...(init.coverIndex ?? {}) }
	};
}

/**
 * `/fs/tank/photos` and `tank/photos` both mean `tank/photos`.
 *
 * Exactly the page's old `normalizeScope`, lifted here so both the folder
 * picker's answer and a seeded `initial.root` go through one rule; the view no
 * longer carries URL arithmetic of its own.
 */
export function normalizeScope(path: string): string {
	return path.replace(/^\/fs\/?/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * Opening an album is an explicit view: it clears the favourites filter and
 * closes the album manager, because two simultaneous filters would leave the
 * operator unable to explain why a photo is missing. Same rule the page had.
 */
export function openAlbum(state: PhotosViewState, albumId: string): void {
	state.activeAlbumId = albumId;
	state.favoritesOnly = false;
	state.albumsOpen = false;
	state.addTargetId = null;
}

/** Leaving an album drops the selection, which was scoped to its items. */
export function closeAlbum(state: PhotosViewState): void {
	state.activeAlbumId = null;
	state.selected = [];
}

/** The starred filter is exclusive with an open album. */
export function setFavoritesOnly(state: PhotosViewState, next: boolean): void {
	state.favoritesOnly = next;
	if (next) state.activeAlbumId = null;
}

/** Turning selection mode off cannot leave invisible rows selected. */
export function setSelecting(state: PhotosViewState, next: boolean): void {
	state.selecting = next;
	if (!next) state.selected = [];
}

/** Close the detail drawer without touching the viewer. */
export function closeDetail(state: PhotosViewState): void {
	state.detailPath = null;
}

/**
 * The C8 polling gate is shared with every other windowed view: see
 * `$lib/view-lifecycle`. Re-exported here because this module is where a Photos
 * reader looks for "what may this instance do, and when?".
 */
export { viewPollingAllowed } from './view-lifecycle';
