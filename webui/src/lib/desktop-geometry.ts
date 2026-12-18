/**
 * Desktop window geometry — pure functions only (DESKTOP.md R2 C5).
 *
 * This module exists so the hard part of "windows can be moved and resized" is a
 * *function* rather than a pile of pointer handlers: vitest runs in Node with no
 * DOM, so a browser is only needed for "does a drag deliver pointermove events
 * and keep the page still". Every rule below is a truth table that can be
 * asserted without a browser, and `WindowFrame.svelte` is reduced to
 * "measure the pointer delta, call the pure function, write the result".
 *
 * Coordinates: `bounds` are in WORKSPACE coordinates, i.e. pixels relative to the
 * desktop surface that hosts the windows (the same box the store calls its
 * workspace). `workspace.left` / `workspace.top` are therefore normally 0, but
 * they are kept explicit because the contract states its invariants in terms of
 * them (`y >= workspace.top`) and a future shell may inset the surface.
 *
 * The rules, from C5, are:
 *
 *   - minimum window size 320 x 200 (nobody can shrink a window to nothing);
 *   - **the whole window stays inside the workspace vertically.** The top edge
 *     never sits above `workspace.top` and the bottom edge never sits below
 *     `workspace.top + workspace.height`, so the bottom edge and its
 *     `s`/`se`/`sw` resize handles are always reachable. This is not cosmetic:
 *     the work area ENDS at the dock strip (`[data-desktop-windows]` is the row
 *     above `[data-desktop-dock]`), and a window whose bottom hangs below it is
 *     painted under the dock — which is a flex item at `--z-dock` and therefore
 *     hit-tests first. The `se` handle then cannot start a resize at all (the
 *     R2.1 defect this rule exists to make impossible). Keeping only the title
 *     bar recoverable is NOT enough: it allows the body to disappear behind the
 *     dock;
 *   - horizontally at least 96 px of the title bar lies inside the workspace,
 *     so a window dragged mostly off the left or right edge can still be
 *     grabbed;
 *   - a NEW window leaves `WINDOW_BOTTOM_ROOM` px of work area below it, so it
 *     is never born bottom-flush (a drag or resize downward must have somewhere
 *     to go);
 *   - maximized means *exactly* the workspace (not viewport, not a magic size);
 *   - the workspace changing size re-clamps every window. In practice the page
 *     calls the store's `setWorkspace`, which maps every window through
 *     `clampBounds`; the function itself is pure so the rule is testable.
 *
 * No DOM, no reactivity, no imports. If this module ever needs an import, the
 * rule it encodes belongs with the store instead.
 */

/** A window's rectangle, in workspace coordinates. */
export interface WindowBounds {
	x: number;
	y: number;
	w: number;
	h: number;
}

/**
 * The surface windows live on. Already normalised to the containing block the
 * frames are absolutely positioned inside, so `left`/`top` are the surface's
 * offset within that block.
 */
export interface Workspace {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** A width/height pair, for the minimum-size argument. */
export interface Size {
	w: number;
	h: number;
}

/** C1's window state machine. `minimized` is a real state, not a CSS hide. */
export type WindowState = 'open' | 'minimized' | 'maximized';

/**
 * The eight resize handles. Corners and edges are one type: an edge is a corner
 * with one axis locked, which is why `resizeWithin` can express all eight with
 * two booleans per axis instead of eight branches.
 */
export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Where `snapWindow` puts a window. `'maximize'` is the full-workspace snap. */
export type SnapEdge = 'left' | 'right' | 'maximize';

/** How close to a screen edge a move gesture must end to snap there. */
export const SNAP_EDGE_PX = 8;

/**
 * The edge a released *move* gesture snaps to, or `null` for "no snap".
 *
 * Pure so the threshold is testable without a browser: the drag path in
 * `WindowFrame.svelte` only decides *when* to ask. The top edge means maximize —
 * the same meaning it has on every desktop OS, and the gesture users try first.
 * Corners are deliberately not a snap target: `snapWindow` has no quarter-tile
 * geometry, and guessing one would be a new contract rather than a wired one.
 */
export function snapEdgeAt(
	clientX: number,
	clientY: number,
	viewportWidth: number,
	threshold: number = SNAP_EDGE_PX
): SnapEdge | null {
	if (clientY <= threshold) return 'maximize';
	if (clientX <= threshold) return 'left';
	if (clientX >= viewportWidth - threshold) return 'right';
	return null;
}

/** C5: 320 x 200 minimum. */
export const MIN_WINDOW_SIZE: Size = { w: 320, h: 200 };

/** The title bar's height, in px. The recoverability rule is stated against it. */
export const TITLEBAR_HEIGHT = 32;

/** C5: at least this much of the title bar must stay inside the workspace. */
export const TITLEBAR_MIN_VISIBLE = 96;

/**
 * Work area a NEW window must leave below its bottom edge, in px.
 *
 * Two title bars: enough that the window's bottom edge — and with it the
 * `s`/`se`/`sw` resize handles — is visibly inside the work area from the
 * moment it opens, and that a downward move or resize has room to move. A
 * bottom-flush window is not merely ugly: its bottom edge is the dock's top
 * edge, so the first pointer that lands on the handle is a pixel from being
 * swallowed by the dock strip.
 */
export const WINDOW_BOTTOM_ROOM = TITLEBAR_HEIGHT * 2;

/** How far each successive window is offset, so a new window is not exactly on top. */
export const CASCADE_OFFSET = 26;

/** v2.1 R55: extra shrink per cascade step so saturated positions stay distinguishable. */
export const CASCADE_SHRINK = 12;

/** How many cascade steps before the next window wraps back to the start. */
export const CASCADE_STEPS = 8;

/**
 * The default window size cap, so a huge monitor does not open a huge window.
 *
 * Chosen to leave room for the cascade on a 1024x640 workspace: a cap that fills
 * the surface would make every "new" window land exactly on the previous one.
 */
/**
 * The ceiling a new window's opening size is derived from.
 *
 * `defaultBounds` asks for ~72% of the work area inside the [DEFAULT_WINDOW_MIN,
 * DEFAULT_WINDOW_MAX] band rather than a fixed pixel rectangle: 840×520 was
 * sized for the R2 gate's 1190×432 work area, and on a 1440×900 desktop it left
 * two thirds of the surface empty. The band keeps a window on a 1024-wide
 * workspace small enough to still cascade (see `CASCADE_OFFSET`), and lets a
 * 1440-wide one open at ~1040×580.
 */
export const DEFAULT_WINDOW_MAX: Size = { w: 1080, h: 680 };

/** The floor the 72%-of-work-area rule is raised to. */
export const DEFAULT_WINDOW_MIN: Size = { w: 840, h: 520 };

/**
 * The workspace assumed before the page has measured the real one (server render,
 * or the first frame). Deliberately not the viewport: geometry must be
 * deterministic in a Node render, and the page replaces it in `onMount`.
 */
export const DEFAULT_WORKSPACE: Workspace = { left: 0, top: 0, width: 1024, height: 640 };

function clamp(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(Math.max(value, min), max);
}

function isNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Is this a usable persisted rectangle?
 *
 * Used by the persistence parser: a stored bound that is not four finite numbers
 * with a positive size is junk, and C6 says a window that fails validation is
 * dropped rather than repaired by guessing.
 */
export function isWindowBounds(value: unknown): value is WindowBounds {
	if (!value || typeof value !== 'object') return false;
	const bounds = value as Partial<WindowBounds>;
	return (
		isNumber(bounds.x) &&
		isNumber(bounds.y) &&
		isNumber(bounds.w) &&
		isNumber(bounds.h) &&
		bounds.w >= MIN_WINDOW_SIZE.w &&
		bounds.h >= MIN_WINDOW_SIZE.h
	);
}

/** Is this one of C1's three states? (`persisted state: 'closed'` must not pass.) */
export function isWindowState(value: unknown): value is WindowState {
	return value === 'open' || value === 'minimized' || value === 'maximized';
}

/**
 * The workspace the page derives from the measured surface.
 *
 * `width`/`height` come from `getBoundingClientRect()` (or `clientWidth`); the
 * offsets are zero because the frames are absolutely positioned inside that same
 * box. A zero-sized measurement (a hidden tab, the server render) is replaced by
 * `DEFAULT_WORKSPACE` so geometry never divides by zero or clamps to nothing.
 */
export function workspaceFromRect(rect: { width: number; height: number }): Workspace {
	const width = Math.round(rect.width);
	const height = Math.round(rect.height);
	if (!(width > 0) || !(height > 0)) return DEFAULT_WORKSPACE;
	return { ...DEFAULT_WORKSPACE, left: 0, top: 0, width, height };
}

/**
 * The rectangle a NEW window gets.
 *
 * Cascading (`index` steps, wrapping) keeps a freshly opened window visibly
 * distinct from the previous one instead of hiding it exactly behind it. The
 * result always goes through `clampBounds`, so a tiny workspace produces a small
 * window rather than an off-screen one.
 */
export function defaultBounds(
	workspace: Workspace,
	index = 0,
	minSize: Size = MIN_WINDOW_SIZE
): WindowBounds {
	const step = CASCADE_STEPS > 0 ? Math.abs(Math.floor(index)) % CASCADE_STEPS : 0;
	const inset = CASCADE_OFFSET + 14;
	const offset = step * CASCADE_OFFSET;
	// R55: each cascade step also gives up a little size. On a small workspace
	// the position saturates against the right/bottom edge and two successive
	// windows would otherwise land on the same rectangle; a shrinking silhouette
	// keeps them distinguishable without ever letting a new window leave the
	// workspace.
	// Cascade wraps after CASCADE_STEPS (existing contract, pinned by a unit test):
	// a 9th window lands on the first window's rectangle. <=8 distinct positions.
	const shrink = step * CASCADE_SHRINK;
	// 72% of the work area, held inside [DEFAULT_WINDOW_MIN, DEFAULT_WINDOW_MAX].
	const targetW = Math.min(
		DEFAULT_WINDOW_MAX.w,
		Math.max(DEFAULT_WINDOW_MIN.w, Math.round(workspace.width * 0.72))
	);
	const targetH = Math.min(
		DEFAULT_WINDOW_MAX.h,
		Math.max(DEFAULT_WINDOW_MIN.h, Math.round(workspace.height * 0.72))
	);
	const w = Math.max(minSize.w, Math.min(workspace.width - inset - shrink, targetW, workspace.width));
	// The height keeps `WINDOW_BOTTOM_ROOM` clear at the bottom as well as
	// `inset` at the top, so the window does not open bottom-flush against the
	// work area's last pixel (see `WINDOW_BOTTOM_ROOM`). On a workspace too short
	// for that, `clampBounds` still caps the size and places what fits.
	const h = Math.max(
		minSize.h,
		Math.min(workspace.height - inset - WINDOW_BOTTOM_ROOM - shrink, targetH, workspace.height)
	);
	// Prefer the cascade origin, but never open a window whose far edge is outside
	// the workspace: an oversized window is as lost as an off-screen one.
	const maxX = workspace.left + Math.max(0, workspace.width - Math.round(w));
	const maxY = workspace.top + Math.max(0, workspace.height - Math.round(h));
	// Horizontally centred (v2: the window rides the grid seam) plus the cascade
	// step, so the first window is balanced and the third does not drift into the
	// edge. Vertically it stays anchored to `inset` because `WINDOW_BOTTOM_ROOM`
	// is what guarantees a resize/drag has somewhere to go.
	return clampBounds(
		{
			x: Math.round(
				clamp(workspace.left + (workspace.width - w) / 2 + offset, workspace.left, maxX)
			),
			y: Math.round(clamp(workspace.top + inset + offset, workspace.top, maxY)),
			w: Math.round(w),
			h: Math.round(h)
		},
		workspace,
		minSize
	);
}

/**
 * Fit a rectangle into a workspace without losing it (C5).
 *
 * Order matters and is asserted in `desktop-geometry.test.ts`:
 *   1. size first - it decides how much room the other rules have to work with;
 *   2. the top edge may never be above `workspace.top`, and the BOTTOM edge may
 *      never be below `workspace.top + workspace.height`. Together those mean
 *      the window is fully inside the work area vertically: the bottom edge (and
 *      the `s`/`se`/`sw` handles living on it) can never end up in the dock
 *      strip, which is a separate flex row below the workspace and paints above
 *      the frames;
 *   3. horizontally, at least `TITLEBAR_MIN_VISIBLE` px of the window stays
 *      inside, so a window dragged mostly off the left or right edge can still be
 *      grabbed. When the workspace itself is narrower than two minimum-visible
 *      title bars, the workspace's left edge wins (there is no satisfying answer,
 *      and "pinned to the left" is the recoverable one).
 *
 * Size is capped at the workspace: a window larger than its surface is
 * unreachable the same way an off-screen one is, and C5 defines "maximized" as
 * the workspace, so nothing legitimate needs to exceed it.
 */
export function clampBounds(
	bounds: WindowBounds,
	workspace: Workspace,
	minSize: Size = MIN_WINDOW_SIZE
): WindowBounds {
	const minW = Math.max(1, Math.round(minSize.w));
	const minH = Math.max(1, Math.round(minSize.h));
	const maxW = Math.max(minW, Math.round(workspace.width));
	const maxH = Math.max(minH, Math.round(workspace.height));

	const w = Math.round(clamp(bounds.w, minW, maxW));
	const h = Math.round(clamp(bounds.h, minH, maxH));

	const minX = workspace.left + TITLEBAR_MIN_VISIBLE - w;
	const maxX = workspace.left + workspace.width - TITLEBAR_MIN_VISIBLE;
	const x = Math.round(minX <= maxX ? clamp(bounds.x, minX, maxX) : workspace.left);

	// `h <= maxH` above, so the bottom edge can always be brought inside; when
	// the workspace is shorter than the minimum window the two rules coincide at
	// `workspace.top` and the (now oversized) window is pinned to the top.
	const minY = workspace.top;
	const maxY = workspace.top + Math.max(0, workspace.height - h);
	const y = Math.round(clamp(bounds.y, minY, maxY));

	return { x, y, w, h };
}

/**
 * C5's "maximized = the workspace".
 *
 * `bounds` is unused on purpose: maximizing must not overwrite the restore
 * rectangle, so the descriptor keeps its `bounds` and only its `state` changes.
 * The parameter stays in the signature because a caller reading
 * `maximize(win.bounds, workspace)` should see the relationship.
 */
/**
 * v2.1 R55 — where a DRAGGED window may go.
 *
 * Dragging is allowed to hang a window over an edge (that is how you park it
 * half out of the way), but not so far that what is on screen stops being
 * usable: at least MOVE_MIN_VISIBLE_W px of the window width stays inside
 * horizontally, the title bar never leaves the top edge, and the bottom edge
 * may hang below the workspace only while TITLEBAR_HEIGHT +
 * MOVE_MIN_VISIBLE_BODY px of the window is still visible. `clampBounds` is
 * unchanged: NEW windows, resizes and a workspace change still keep the whole
 * rectangle inside.
 */
export const MOVE_MIN_VISIBLE_W = 200;
export const MOVE_MIN_VISIBLE_BODY = 120;

export function clampMoveBounds(
	bounds: WindowBounds,
	workspace: Workspace,
	minSize: Size = MIN_WINDOW_SIZE
): WindowBounds {
	const minW = Math.max(1, Math.round(minSize.w));
	const minH = Math.max(1, Math.round(minSize.h));
	const maxW = Math.max(minW, Math.round(workspace.width));
	const maxH = Math.max(minH, Math.round(workspace.height));
	const w = Math.round(clamp(bounds.w, minW, maxW));
	const h = Math.round(clamp(bounds.h, minH, maxH));

	// Horizontally: keep at least min(w, MOVE_MIN_VISIBLE_W) px of the window
	// inside — the title bar spans the whole width, so this also keeps the
	// grab region and a slice of the content on screen.
	const keepX = Math.min(w, MOVE_MIN_VISIBLE_W);
	// v3 R56: the macOS traffic lights live at the window's LEFT edge, so a
	// floating window may not leave the workspace on the left (its controls must
	// stay clickable); it may hang over the right/bottom only.
	const minX = workspace.left;
	const maxX = workspace.left + Math.max(0, workspace.width - keepX);
	const x = Math.round(clamp(bounds.x, minX, Math.max(minX, maxX)));

	// Vertically: the title bar stays inside from above; from below the window
	// may hang out only until the title bar plus the minimum content slice is
	// left visible.
	const minY = workspace.top;
	const maxY = workspace.top + Math.max(0, workspace.height - TITLEBAR_HEIGHT - MOVE_MIN_VISIBLE_BODY);
	const y = Math.round(clamp(bounds.y, minY, Math.max(minY, maxY)));

	return { x, y, w, h };
}

export function maximize(bounds: WindowBounds, workspace: Workspace): WindowBounds {
	void bounds;
	return {
		x: Math.round(workspace.left),
		y: Math.round(workspace.top),
		w: Math.round(workspace.width),
		h: Math.round(workspace.height)
	};
}

/**
 * Apply a pointer delta for one of the eight handles.
 *
 * `dx`/`dy` are the CUMULATIVE delta since the drag started (not the per-move
 * delta), because the store keeps one authoritative rectangle and the frame
 * replays it on every animation frame — accumulating per-move deltas in the
 * component drifts as soon as one frame is dropped.
 *
 * Moving the west or north edge changes the ORIGIN as well as the size: the
 * opposite edge stays put, which is what "resize from the left" means to a user.
 * The result is clamped, so a resize that would put the window off-screen stops
 * at the C5 limits instead of escaping.
 */
export function resizeWithin(
	bounds: WindowBounds,
	handle: ResizeHandle,
	dx: number,
	dy: number,
	workspace: Workspace,
	minSize: Size = MIN_WINDOW_SIZE
): WindowBounds {
	const start = clampBounds(bounds, workspace, minSize);
	const minW = Math.max(1, Math.round(minSize.w));
	const minH = Math.max(1, Math.round(minSize.h));

	let x = start.x;
	let y = start.y;
	let w = start.w;
	let h = start.h;

	if (handle.includes('e')) w = start.w + dx;
	if (handle.includes('w')) {
		// The right edge is fixed: grow/shrink to the left of it.
		const next = start.w - dx;
		w = next;
		x = start.x + (start.w - next);
	}
	if (handle.includes('s')) h = start.h + dy;
	if (handle.includes('n')) {
		// The bottom edge is fixed: grow/shrink upwards from it.
		const next = start.h - dy;
		h = next;
		y = start.y + (start.h - next);
	}

	// Clamp to the minimum *before* the workspace clamp, so the fixed edge stays
	// fixed: a west handle dragged past the minimum size must stop, not flip.
	if (w < minW) {
		if (handle.includes('w')) x = start.x + start.w - minW;
		w = minW;
	}
	if (h < minH) {
		if (handle.includes('n')) y = start.y + start.h - minH;
		h = minH;
	}

	return clampBounds({ x, y, w, h }, workspace, minSize);
}

/**
 * Snap a window to a workspace half, or to the whole workspace.
 *
 * Left/right halves are C5's tiling affordance; both are clamped afterwards, so
 * a workspace narrower than 640px gives a half-width window at the 320px minimum
 * and both snaps land inside the surface.
 */
export function snap(
	bounds: WindowBounds,
	workspace: Workspace,
	edge: SnapEdge,
	minSize: Size = MIN_WINDOW_SIZE
): WindowBounds {
	const base = clampBounds(bounds, workspace, minSize);
	if (edge === 'maximize') return maximize(base, workspace);
	const w = Math.max(minSize.w, Math.round(workspace.width / 2));
	const x = edge === 'left' ? workspace.left : workspace.left + workspace.width - w;
	return clampBounds({ x, y: workspace.top, w, h: workspace.height }, workspace, minSize);
}
