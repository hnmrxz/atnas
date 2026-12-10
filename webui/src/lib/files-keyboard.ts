/**
 * Keyboard navigation and selection for the Files listing.
 *
 * The list/grid is a **selection widget**, not a table of independent tab
 * stops: one row holds the roving tab stop, the arrow keys move the focus and
 * the selection, and the mouse is a second input path into this same model
 * rather than a second model. Everything in this file is pure, so the awkward
 * parts — extension past the end of the list, shrinking a backwards extension,
 * toggling the anchor row, the type-ahead buffer expiring — are tested without
 * a DOM. `+page.svelte` only applies the answers and moves real focus.
 *
 * ARIA pattern: `role="grid"` on the list table (see the page). A listbox was
 * the alternative, but an `option` may not contain interactive children and
 * this table has a select-all checkbox and per-row action buttons; a grid also
 * models the sortable column headers honestly. Focus is managed with the
 * WAI-ARIA *roving tabindex* pattern on the rows (`rowTabIndex`), and each row
 * carries `aria-selected`. The grid view renders its tiles through
 * `FilesGrid.svelte`, which currently exposes no focus/selection props; the
 * page moves DOM focus there and reports the missing tile-level ARIA.
 *
 * Key map implemented by `applyKeyboardMove` / the page:
 *
 *   ArrowUp / ArrowDown      move one row (list) / one grid row
 *   ArrowLeft / ArrowRight   grid only: move one cell (the list ignores them)
 *   Home / End               first / last row
 *   Shift + Arrow            extend the selection from the anchor
 *   Ctrl/Cmd + Arrow         move focus without touching the selection
 *   Space                    toggle the focused row, leaving the rest alone
 *   Ctrl/Cmd + A             select every row in the current view
 *   Escape                   clear the selection only (the search stays)
 *   Enter                    open the focused row
 *   F2 / Delete              rename / ask to delete the focused row
 *   ContextMenu / Shift+F10  open the row menu (already wired by the page)
 *   printable characters     type-ahead
 *
 * Ctrl/Cmd+Arrow deliberately does **not** toggle. A toggle on every repeated
 * arrow key (including key repeat) would make the selection jump unpredictably;
 * moving focus and toggling with Space is the Windows Explorer / Finder
 * convention, and the brief allows either mapping as long as it is stated.
 */

/** The keys this module understands as focus movement. */
export type FilesNavKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

const NAV_KEYS: ReadonlySet<string> = new Set([
	'ArrowUp',
	'ArrowDown',
	'ArrowLeft',
	'ArrowRight',
	'Home',
	'End'
]);

export function isFilesNavKey(key: string): key is FilesNavKey {
	return NAV_KEYS.has(key);
}

/**
 * The selection half of the widget state.
 *
 * `selected` is keyed by entry name, which is stable across re-sorts and is
 * what every existing action on the page already uses. `anchor` is an index
 * into the current view: Shift+Arrow (and Shift+click) extend the inclusive
 * range between it and the focused row. -1 means "no anchor yet"; the next
 * extension seeds it from the focused row.
 */
export interface FilesSelectionState {
	selected: ReadonlySet<string>;
	anchor: number;
}

/** A fresh, empty selection. Never share one mutable Set between states. */
export function emptySelection(): FilesSelectionState {
	return { selected: new Set<string>(), anchor: -1 };
}

export interface MoveFocusOptions {
	/** Grid only: how many tiles the rendered layout puts on one row. */
	columns?: number;
	/** Grid only: ArrowUp/Down move by `columns`, Left/Right by one. */
	spatial?: boolean;
}

/**
 * Index of the row that should receive focus after `key`.
 *
 * List (`spatial: false`): Up/Down move by one and clamp; Home/End jump;
 * Left/Right are not navigation and return the current index unchanged.
 *
 * Grid (`spatial: true`): Left/Right move by one index (crossing a row edge is
 * still "one cell along the reading order"), Up/Down move by `columns`. A move
 * that would leave the grid clamps *to the current row/edge* instead of
 * jumping to index 0: Up on the top row and Down on the last row stay put, and
 * Left at index 0 / Right at the last index stay put. That is what makes key
 * repeat at an edge harmless.
 *
 * `current` is -1 when nothing is focused yet. The first arrow then enters the
 * list at the first row (Home also 0, End at the last row).
 */
export function moveFocusIndex(
	current: number,
	count: number,
	key: FilesNavKey,
	options: MoveFocusOptions = {}
): number {
	if (count <= 0) return -1;
	const last = count - 1;

	// A stale index (the listing shrank under a focused row) is clamped rather
	// than treated as "no focus", so the next arrow still moves from somewhere
	// predictable.
	if (current > last) current = last;
	if (current < 0) {
		return key === 'End' ? last : 0;
	}

	if (key === 'Home') return 0;
	if (key === 'End') return last;

	if (!options.spatial) {
		if (key === 'ArrowUp') return Math.max(0, current - 1);
		if (key === 'ArrowDown') return Math.min(last, current + 1);
		return current;
	}

	const columns = Math.max(1, Math.floor(options.columns ?? 1));
	switch (key) {
		case 'ArrowLeft':
			return current <= 0 ? 0 : current - 1;
		case 'ArrowRight':
			return current >= last ? last : current + 1;
		case 'ArrowUp':
			return current - columns >= 0 ? current - columns : current;
		case 'ArrowDown':
			return current + columns <= last ? current + columns : current;
	}
	return current;
}

/**
 * The inclusive name range between two indices, with the anchor held.
 *
 * Extending **replaces** the previous range rather than merging with it, so
 * Shift+Arrow back towards the anchor shrinks the selection the way every file
 * manager does. Discontiguous selections made with Ctrl+click are therefore
 * replaced when a range extension starts; mixing the two models would make the
 * first Shift press unpredictable.
 */
export function extendSelection(
	selection: FilesSelectionState,
	names: readonly string[],
	focus: number,
	next: number
): FilesSelectionState {
	if (names.length === 0) return selection;
	const anchor =
		selection.anchor >= 0 && selection.anchor < names.length
			? selection.anchor
			: focus >= 0 && focus < names.length
				? focus
				: next;
	const low = Math.min(anchor, next);
	const high = Math.max(anchor, next);
	return { selected: new Set(names.slice(low, high + 1)), anchor };
}

export interface KeyboardMoveOptions extends MoveFocusOptions {
	/** Shift: extend the range from the anchor. */
	extend?: boolean;
	/** Ctrl/Cmd: move focus only, leaving the selected names untouched. */
	keep?: boolean;
}

export interface SelectionChange {
	selection: FilesSelectionState;
	/** The row that should now hold focus (DOM focus is the caller's job). */
	focus: number;
}

/**
 * Apply one navigation key.
 *
 * Without a modifier the focused row becomes the whole selection and the
 * anchor — the normal file-manager behaviour, and the reason a plain arrow
 * followed by Enter cannot open something different from what the user sees
 * selected. This is the same rule `applyClick` applies to a plain click, so the
 * two input paths cannot disagree.
 */
export function applyKeyboardMove(
	selection: FilesSelectionState,
	names: readonly string[],
	focus: number,
	key: FilesNavKey,
	options: KeyboardMoveOptions = {}
): SelectionChange {
	const next = moveFocusIndex(focus, names.length, key, options);
	if (next < 0) return { selection, focus };

	if (options.extend) {
		return { selection: extendSelection(selection, names, focus, next), focus: next };
	}
	if (options.keep) {
		// Only the anchor moves: a subsequent Shift+Arrow extends from where the
		// focus was parked, not from the row that was selected before.
		return { selection: { selected: selection.selected, anchor: next }, focus: next };
	}
	return {
		selection: { selected: new Set([names[next]]), anchor: next },
		focus: next
	};
}

/** Toggle one row in or out of the selection, leaving every other row alone. */
export function toggleAt(
	selection: FilesSelectionState,
	names: readonly string[],
	index: number
): FilesSelectionState {
	const name = names[index];
	if (name === undefined) return selection;
	const next = new Set(selection.selected);
	if (next.has(name)) next.delete(name);
	else next.add(name);
	// Toggling a row makes it the anchor even when it was the anchor already:
	// the next Shift+Arrow then extends from the row the user just touched.
	return { selected: next, anchor: index };
}

export interface ClickModifiers {
	/** Ctrl/Cmd: toggle this row, keep the rest. */
	toggle?: boolean;
	/** Shift: extend the range from the anchor. */
	range?: boolean;
}

/**
 * The mouse path into the same selection model.
 *
 * Plain click replaces the selection with the clicked row; Ctrl/Cmd+click
 * toggles it; Shift+click extends from the anchor. The list rows call this
 * together with the keyboard, so "clicked row" and "arrowed-to row" mean the
 * same thing.
 */
export function applyClick(
	selection: FilesSelectionState,
	names: readonly string[],
	index: number,
	modifiers: ClickModifiers = {}
): SelectionChange {
	const name = names[index];
	if (name === undefined) return { selection, focus: index };
	if (modifiers.range) {
		return { selection: extendSelection(selection, names, index, index), focus: index };
	}
	if (modifiers.toggle) {
		return { selection: toggleAt(selection, names, index), focus: index };
	}
	return { selection: { selected: new Set([name]), anchor: index }, focus: index };
}

/** Select every row in the current view. The focused row anchors the range. */
export function selectAll(names: readonly string[], focus: number): FilesSelectionState {
	if (names.length === 0) return emptySelection();
	return {
		selected: new Set(names),
		anchor: focus >= 0 && focus < names.length ? focus : 0
	};
}

/**
 * Which row should be the single tab stop.
 *
 * Before anything is focused, the first row carries it, so Tab enters the list
 * at its top rather than skipping it. After that the focused row owns it; a
 * stale focus index falls back to the first row.
 */
export function rowTabIndex(index: number, focus: number, count: number): 0 | -1 {
	if (index < 0 || index >= count) return -1;
	const active = focus >= 0 && focus < count ? focus : 0;
	return index === active ? 0 : -1;
}

/**
 * Number of tracks in a resolved `grid-template-columns` value.
 *
 * Callers pass `getComputedStyle(ul).gridTemplateColumns`, which browsers
 * resolve to a list of pixel values (`"168px 168px 168px"`); parsing that
 * avoids hard-coding the `grid-cols-2 sm:grid-cols-3 …` breakpoints here. A
 * raw `minmax(0px, 1fr)` token is still counted once, so a browser that returns
 * unresolved tracks does not inflate the column count.
 *
 * Trade-off: this needs layout (so it cannot run during SSR) and is re-read on
 * each arrow key, which is cheap for a directory listing but not free. The
 * alternative — duplicating the responsive breakpoint table in TypeScript —
 * would silently disagree with the markup the moment a class changes.
 */
export function columnsFromGridTemplate(value: string | null | undefined): number {
	const text = (value ?? '').trim();
	if (!text || text === 'none') return 1;
	const tokens = text.match(/[^\s(]+(?:\([^)]*\))?/g);
	return tokens && tokens.length > 0 ? tokens.length : 1;
}

/** How long a multi-character type-ahead buffer stays alive. */
export const TYPEAHEAD_TIMEOUT_MS = 700;

export interface TypeaheadState {
	buffer: string;
	/** `Date.now()` of the keystroke that last extended the buffer. */
	at: number;
}

export interface TypeaheadStep extends TypeaheadState {
	/** True when this keystroke started a new buffer (so the match should advance). */
	fresh: boolean;
}

/**
 * Advance the type-ahead buffer for one keystroke.
 *
 * Returns `null` for anything that is not a single printable character (Enter,
 * Tab, Space — Space is the selection toggle — and modified keys are handled by
 * the caller), so a caller can simply ignore `null`.
 *
 * The buffer expires after `TYPEAHEAD_TIMEOUT_MS` (700 ms) of inactivity: after
 * that, a new character starts a new search instead of extending the old one.
 * 700 ms is long enough for a normal typist between two letters and short
 * enough that coming back to the list later does not resurrect an old prefix.
 */
export function typeaheadStep(
	previous: TypeaheadState | null,
	key: string,
	now: number
): TypeaheadStep | null {
	if (key.length !== 1 || key === ' ') return null;
	const continues =
		previous !== null &&
		previous.buffer.length > 0 &&
		now - previous.at <= TYPEAHEAD_TIMEOUT_MS;
	return {
		buffer: continues ? previous.buffer + key : key,
		at: now,
		fresh: !continues
	};
}

/**
 * First row whose name starts with the buffer, searching from `from` and
 * wrapping once. Case-insensitive so "readme" matches "README.md".
 *
 * `from` is `focus + 1` for a fresh buffer (typing a letter advances to the
 * next match) and `focus` while the buffer is still growing (typing more
 * letters stays on the current match if it still matches).
 */
export function typeaheadMatch(
	names: readonly string[],
	buffer: string,
	from: number
): number {
	if (!buffer || names.length === 0) return -1;
	const needle = buffer.toLocaleLowerCase();
	const count = names.length;
	for (let offset = 0; offset < count; offset++) {
		const index = (((from + offset) % count) + count) % count;
		if (names[index].toLocaleLowerCase().startsWith(needle)) return index;
	}
	return -1;
}

/**
 * Scroll behaviour for revealing the focused row.
 *
 * A file manager scrolls into view on every arrow key, so honouring
 * `prefers-reduced-motion` matters here more than in a one-off reveal. Pure so
 * the decision can be asserted; the page supplies the media-query result.
 */
export function revealBehavior(reducedMotion: boolean): 'auto' | 'smooth' {
	return reducedMotion ? 'auto' : 'smooth';
}
