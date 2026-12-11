/**
 * The desktop's breakpoint contract — the ONE module that decides what a
 * viewport width means (DESKTOP.md R2.1-07).
 *
 * ## Why this file exists
 *
 * The task book's rule is "不能把 PC 桌面直接缩小到手机" — a phone must not be a
 * shrunken multi-window desktop. That is only enforceable if there is exactly
 * one place that maps a width to a MODE, and exactly one place that says what
 * each mode allows. Before this module every surface would have grown its own
 * `window.innerWidth < 768` and its own idea of when the dock becomes a bottom
 * bar; the geometry (which window rectangle is painted) and the affordances
 * (which hit target is big enough, whether a drag exists) would then be free to
 * disagree — e.g. a window laid out as a phone app while still offering resize
 * handles.
 *
 * So:
 *
 *   - `layoutMode(width)` is PURE: `phone | tablet | desktop`, with the
 *     boundaries of the task book (< 640 · 640–1024 · > 1024).
 *   - `layoutRules(mode)` is PURE: what that mode allows — how windows are
 *     presented, whether a title bar drags, whether a resize handle exists,
 *     whether there is a bottom navigation, an app switcher, a dock, a
 *     taskbar, long-press context menus, hover-only affordances, and the
 *     minimum hit-target size. Components ASK; they never re-derive.
 *   - `tiledSlots()` / `phoneBounds()` are PURE geometry. The window store
 *     keeps its own rectangles (C1); a mode-specific presentation is a
 *     PROJECTION of them, so switching modes can never corrupt a window's
 *     remembered desktop rectangle. That is why nothing here mutates the store.
 *   - `layout` is the single reactive read: `layout.mode` / `layout.rules`.
 *     `startLayoutTracking()` is called once by the shell (`+layout.svelte`),
 *     which owns the viewport, and is reference-counted so a second caller (or
 *     a remount) cannot stack listeners.
 *
 * ## Why the phone is not a small tablet
 *
 * `phone` is not "tablet with narrower slots": it has NO free geometry at all.
 * One app is on screen, full-bleed, and opening another pushes it onto a stack
 * (the existing window list IS the stack; its top non-minimized entry is what
 * the phone renders). The rest of the stack is UNMOUNTED, so the same rule that
 * makes minimize a suspend (DESKTOP.md §4.7) makes "another app is on top" a
 * suspend too: one timer, one socket, one poller. The dock of a desktop becomes
 * a thumb-reachable bottom bar, the taskbar becomes an app-switcher sheet, and
 * a long press is how a context menu opens without a second mouse button.
 *
 * ## Why the tablet keeps the desktop but tiles it
 *
 * At 640–1024 a free-floating window that the operator can drag half off-screen
 * is worse than a tiled one: the pointer precision a resize needs is exactly
 * what a fingertip does not have. Tablet therefore keeps the whole desktop —
 * wallpaper, icon grid, dock, taskbar, the same window frames — and replaces
 * free geometry with a SLOT layout (`tiledSlots`): one window is the workspace,
 * two windows are the split view, three and four are the familiar grid. The
 * frames keep their chrome and their close/minimize affordances, at a 44px hit
 * target instead of 32px. Nothing about the window STORE changes, so a window
 * tiled on a tablet is still the same window when the browser is widened to a
 * desktop, back at its remembered floating rectangle.
 *
 * ## Purity
 *
 * Everything except `layout` / `setViewportWidth` / `startLayoutTracking` is a
 * pure function of its arguments and is asserted in `desktop-layout.test.ts`
 * (vitest runs in Node with no DOM, which is the point: the contract must be
 * provable without a browser).
 */

import type { WindowBounds, Workspace } from './desktop-geometry';

/**
 * Re-exported so a consumer of the layout contract does not also have to import
 * the geometry module to name the rectangles it returns.
 */
export type { WindowBounds, Workspace } from './desktop-geometry';

/** The three shapes of the same product. */
export type LayoutMode = 'phone' | 'tablet' | 'desktop';

/**
 * The task book's boundaries, named once.
 *
 *   width <  phoneMax            → phone   (a phone in portrait, either width
 *                                            the book names: 375 and 430)
 *   phoneMax ≤ width ≤ tabletMax → tablet  (640–1024)
 *   width >  tabletMax           → desktop (> 1024; 1440 is the reference)
 */
export const LAYOUT_BREAKPOINTS = {
	/** Below this the phone model replaces the desktop. `640` itself is a tablet. */
	phoneMax: 640,
	/** At or below this the desktop is tiled. `1024` itself is still a tablet. */
	tabletMax: 1024,
	/** 375 and 430 are the book's phone viewports. */
	phoneReferenceWidths: [375, 430] as const
} as const;

/**
 * The width a desktop assumes before it has measured the real one.
 *
 * `+layout.ts` sets `ssr = false`, so this is only ever the value of a module
 * imported by a Node test or by a very early client frame; the shell's
 * `startLayoutTracking()` replaces it on mount. It is deliberately the DESKTOP
 * width, because assuming the phone model and then re-rendering is a visible
 * flash of the wrong product, while a desktop that briefly measures 1440 on a
 * phone is one frame of over-wide chrome that nothing can act on.
 */
export const ASSUMED_DESKTOP_WIDTH = 1440;

/** The mode for a viewport width. Non-finite input is a phone (fail small). */
export function layoutMode(width: number): LayoutMode {
	if (!Number.isFinite(width)) return 'phone';
	if (width < LAYOUT_BREAKPOINTS.phoneMax) return 'phone';
	if (width <= LAYOUT_BREAKPOINTS.tabletMax) return 'tablet';
	return 'desktop';
}

/**
 * How windows are presented in a mode.
 *
 *   fullscreen  one app on screen, full-bleed, stack + back (phone)
 *   tiled       every open window gets a slot of the work area (tablet)
 *   floating    free rectangles the operator moves and resizes (desktop)
 */
export type WindowPresentation = 'fullscreen' | 'tiled' | 'floating';

/** Everything a mode allows. Components read this instead of inventing rules. */
export interface LayoutRules {
	mode: LayoutMode;
	/** How windows are laid out. */
	windows: WindowPresentation;
	/** Exactly one app is on screen; opening another pushes onto the stack. */
	singleApp: boolean;
	/** A title bar drags the window. */
	dragWindows: boolean;
	/** The eight resize handles exist. */
	resizeWindows: boolean;
	/** A bottom navigation of the primary destinations. */
	bottomNav: boolean;
	/** A touch app switcher (a sheet listing every open instance). */
	appSwitcher: boolean;
	/** The dock (primary destinations) is rendered: a strip, or the phone's bottom bar. */
	dock: boolean;
	/** The desktop taskbar row (running instances + the application list). */
	taskbar: boolean;
	/** Context menus open on a long press as well as on a right click. */
	longPress: boolean;
	/** Affordances may be revealed/operated by hover alone. */
	hover: boolean;
	/** Minimum hit-target edge, in CSS px. */
	minTarget: number;
	/**
	 * How many primary destinations a bottom navigation can show before the rest
	 * move into the application list. `0` = no limit (the strip scrolls).
	 */
	navLimit: number;
}

/**
 * The table. `desktop` is the pre-R2.1 behaviour byte for byte (floating,
 * drag, resize, dock, taskbar, hover); `phone` is the separate application
 * model the task book asks for; `tablet` is the desktop made finger-sized.
 */
const RULES: Record<LayoutMode, LayoutRules> = {
	phone: {
		mode: 'phone',
		windows: 'fullscreen',
		singleApp: true,
		dragWindows: false,
		resizeWindows: false,
		bottomNav: true,
		appSwitcher: true,
		dock: true,
		taskbar: false,
		longPress: true,
		hover: false,
		minTarget: 44,
		navLimit: 3
	},
	tablet: {
		mode: 'tablet',
		windows: 'tiled',
		singleApp: false,
		dragWindows: false,
		resizeWindows: false,
		bottomNav: false,
		appSwitcher: false,
		dock: true,
		taskbar: true,
		longPress: true,
		hover: false,
		minTarget: 44,
		navLimit: 0
	},
	desktop: {
		mode: 'desktop',
		windows: 'floating',
		singleApp: false,
		dragWindows: true,
		resizeWindows: true,
		bottomNav: false,
		appSwitcher: false,
		dock: true,
		taskbar: true,
		longPress: false,
		hover: true,
		minTarget: 32,
		navLimit: 0
	}
};

/** The rules for a mode. A frozen copy, so a component cannot mutate the table. */
export function layoutRules(mode: LayoutMode): LayoutRules {
	return { ...RULES[mode] };
}

/** The rules for a width (the two pure functions composed, for callers). */
export function rulesForWidth(width: number): LayoutRules {
	return layoutRules(layoutMode(width));
}

/**
 * The phone's rectangle: the whole work area, always.
 *
 * A phone app has no remembered geometry — there is nowhere to remember it to —
 * so this is not "maximize", it is the only rectangle the model has.
 */
export function phoneBounds(workspace: Workspace): WindowBounds {
	return {
		x: Math.round(workspace.left),
		y: Math.round(workspace.top),
		w: Math.round(workspace.width),
		h: Math.round(workspace.height)
	};
}

function splitHalf(total: number): number {
	return Math.round(total / 2);
}

/**
 * The tablet's slot rectangles, in stack order.
 *
 *   count 1    the work area
 *   count 2    the SPLIT VIEW: two full-height columns
 *   count 3    two columns on top, then one full-width row below
 *   count 4    the familiar 2×2
 *   count > 4  two columns, as many equal rows as needed
 *
 * Slots are adjacent (no gutter) because the window frame already draws its own
 * 1px border, and every rectangle is inside the work area by construction. The
 * caller still runs each one through `clampBounds`, which is the C5 authority;
 * this function only decides the shape.
 */
export function tiledSlots(count: number, workspace: Workspace): WindowBounds[] {
	const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
	if (n === 0) return [];
	const x = Math.round(workspace.left);
	const y = Math.round(workspace.top);
	const w = Math.round(workspace.width);
	const h = Math.round(workspace.height);
	const halfW = splitHalf(w);
	const halfH = splitHalf(h);

	if (n === 1) return [{ x, y, w, h }];
	if (n === 2) {
		return [
			{ x, y, w: halfW, h },
			{ x: x + halfW, y, w: w - halfW, h }
		];
	}
	if (n === 3) {
		return [
			{ x, y, w: halfW, h: halfH },
			{ x: x + halfW, y, w: w - halfW, h: halfH },
			{ x, y: y + halfH, w, h: h - halfH }
		];
	}
	if (n === 4) {
		return [
			{ x, y, w: halfW, h: halfH },
			{ x: x + halfW, y, w: w - halfW, h: halfH },
			{ x, y: y + halfH, w: halfW, h: h - halfH },
			{ x: x + halfW, y: y + halfH, w: w - halfW, h: h - halfH }
		];
	}

	const rows = Math.ceil(n / 2);
	const rowHeight = Math.round(h / rows);
	const slots: WindowBounds[] = [];
	for (let index = 0; index < n; index += 1) {
		const column = index % 2;
		const row = Math.floor(index / 2);
		const isLastRow = row === rows - 1;
		slots.push({
			x: column === 0 ? x : x + halfW,
			y: y + row * rowHeight,
			w: column === 0 ? halfW : w - halfW,
			h: isLastRow ? y + h - (y + row * rowHeight) : rowHeight
		});
	}
	return slots;
}

/**
 * The slot for one window, by its stack index.
 *
 * An index past the end (a stale order during a close) gets the LAST slot
 * rather than an invented rectangle: the next render fixes the stack, and a
 * window painted on top of another for one frame is recoverable in a way an
 * off-screen window is not.
 */
export function tiledBounds(index: number, count: number, workspace: Workspace): WindowBounds {
	const slots = tiledSlots(count, workspace);
	if (slots.length === 0) return phoneBounds(workspace);
	const safeIndex = Math.min(Math.max(0, Math.floor(index)), slots.length - 1);
	return slots[safeIndex];
}

/**
 * The window a width-mode presentation of a stack should paint.
 *
 * The phone paints ONE app: the top of the stack that is not suspended
 * (minimized). The browser gate asserts this — two open apps at 375 must not be
 * two visible windows. Called with the store's own list (bottom → top, C1
 * invariant 3), so it is the same "focused" rule the taskbar uses.
 */
export function topVisible<T extends { state: string }>(windows: readonly T[]): T | null {
	for (let index = windows.length - 1; index >= 0; index -= 1) {
		if (windows[index].state !== 'minimized') return windows[index];
	}
	return null;
}

/**
 * The reactive read. Components use `layout.mode` / `layout.rules`; they must
 * not read `window.innerWidth` themselves (that would be a second contract).
 */
let viewportWidth = $state(
	typeof window === 'undefined' ? ASSUMED_DESKTOP_WIDTH : window.innerWidth
);

export const layout = {
	/** The measured viewport width, in CSS px. */
	get width(): number {
		return viewportWidth;
	},
	get mode(): LayoutMode {
		return layoutMode(viewportWidth);
	},
	get rules(): LayoutRules {
		return layoutRules(layout.mode);
	}
};

/**
 * Publish a width. The shell's resize listener and the tests are the only
 * callers; non-finite and non-positive values are ignored so a bad measurement
 * cannot flip the product into the phone model.
 */
export function setViewportWidth(width: number): void {
	if (!Number.isFinite(width) || width <= 0) return;
	const next = Math.round(width);
	if (next !== viewportWidth) viewportWidth = next;
}

let tracking = 0;
let detach: (() => void) | null = null;

/**
 * Start following the viewport. Returns an idempotent stop function.
 *
 * Reference-counted because the shell that owns the listener may remount (a
 * navigation back to `/desktop`) while a page that also asked for tracking is
 * still alive; a naive `addEventListener` per call would leak one listener per
 * mount and each one would write the same state.
 */
export function startLayoutTracking(): () => void {
	if (typeof window === 'undefined') return () => {};
	tracking += 1;
	if (!detach) {
		const update = () => setViewportWidth(window.innerWidth);
		update();
		window.addEventListener('resize', update, { passive: true });
		window.addEventListener('orientationchange', update, { passive: true });
		detach = () => {
			window.removeEventListener('resize', update);
			window.removeEventListener('orientationchange', update);
		};
	}
	let stopped = false;
	return () => {
		if (stopped) return;
		stopped = true;
		tracking = Math.max(0, tracking - 1);
		if (tracking === 0 && detach) {
			detach();
			detach = null;
		}
	};
}
