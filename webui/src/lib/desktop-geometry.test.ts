/**
 * The geometry truth tables (DESKTOP.md R2 C5).
 *
 * This is REAL proof, not a structural guard: every rule the contract states
 * about a window's rectangle is a pure function here, so it is asserted without a
 * browser. What a browser must still prove, and this file cannot:
 *
 *   - that a pointer drag on the title bar DELIVERS `pointermove` events and
 *     keeps the page from scrolling (pure pointer behaviour);
 *   - that the frame applies the result on the animation frame and persists only
 *     on `pointerup`;
 *   - that the eight resize handles are actually hit-testable at the sizes above.
 */

import { describe, expect, it } from 'vitest';

import {
	CASCADE_OFFSET,
	DEFAULT_WORKSPACE,
	MIN_WINDOW_SIZE,
	TITLEBAR_HEIGHT,
	TITLEBAR_MIN_VISIBLE,
	WINDOW_BOTTOM_ROOM,
	clampBounds,
	clampMoveBounds,
	MOVE_MIN_VISIBLE_W,
	MOVE_MIN_VISIBLE_BODY,
	defaultBounds,
	isWindowBounds,
	isWindowState,
	maximize,
	resizeWithin,
	snap,
	snapEdgeAt,
	workspaceFromRect,
	type WindowBounds,
	type Workspace
} from './desktop-geometry';

const WS: Workspace = { left: 0, top: 0, width: 1024, height: 640 };

/** A rectangle that satisfies every rule for `WS`, used as the drag origin. */
const START: WindowBounds = { x: 200, y: 120, w: 480, h: 360 };

const right = (b: WindowBounds) => b.x + b.w;
const bottom = (b: WindowBounds) => b.y + b.h;

describe('isWindowBounds / isWindowState — what persistence may trust', () => {
	it('accepts four finite numbers at or above the minimum size', () => {
		expect(isWindowBounds(START)).toBe(true);
		expect(isWindowBounds({ x: -40, y: 0, w: MIN_WINDOW_SIZE.w, h: MIN_WINDOW_SIZE.h })).toBe(true);
	});

	it('rejects junk, negatives-in-size and undersized rectangles', () => {
		for (const value of [
			null,
			undefined,
			42,
			'{}',
			[],
			{},
			{ x: 0, y: 0, w: 319, h: 200 },
			{ x: 0, y: 0, w: 320, h: 199 },
			{ x: 0, y: 0, w: 0, h: 0 },
			{ x: '0', y: 0, w: 320, h: 200 },
			{ x: Number.NaN, y: 0, w: 320, h: 200 }
		]) {
			expect(isWindowBounds(value), JSON.stringify(value)).toBe(false);
		}
	});

	it('accepts exactly the three contract states', () => {
		expect(isWindowState('open')).toBe(true);
		expect(isWindowState('minimized')).toBe(true);
		expect(isWindowState('maximized')).toBe(true);
		for (const value of ['closed', 'OPEN', '', null, undefined, 1, {}]) {
			expect(isWindowState(value), String(value)).toBe(false);
		}
	});
});

describe('workspaceFromRect', () => {
	it('takes the measured size and anchors at zero', () => {
		expect(workspaceFromRect({ width: 1280, height: 720 })).toEqual({
			left: 0,
			top: 0,
			width: 1280,
			height: 720
		});
	});

	it('falls back to the documented default when nothing has been measured', () => {
		// A hidden tab or the server render measures zero; geometry must still be
		// deterministic rather than divide by nothing.
		expect(workspaceFromRect({ width: 0, height: 0 })).toEqual(DEFAULT_WORKSPACE);
		expect(workspaceFromRect({ width: Number.NaN, height: 500 })).toEqual(DEFAULT_WORKSPACE);
	});
});

describe('clampBounds — C5 as a truth table', () => {
	it('enforces the 320 x 200 minimum from either direction', () => {
		expect(clampBounds({ x: 100, y: 100, w: 10, h: 10 }, WS)).toEqual({
			x: 100,
			y: 100,
			w: MIN_WINDOW_SIZE.w,
			h: MIN_WINDOW_SIZE.h
		});
	});

	it('never caps below the minimum on a workspace smaller than the minimum', () => {
		const tiny: Workspace = { left: 0, top: 0, width: 200, height: 120 };
		const clamped = clampBounds(START, tiny);
		expect(clamped.w).toBe(MIN_WINDOW_SIZE.w);
		expect(clamped.h).toBe(MIN_WINDOW_SIZE.h);
		// The 96px rule still holds, and the title bar stays fully on screen.
		expect(tiny.width - clamped.x).toBeGreaterThanOrEqual(TITLEBAR_MIN_VISIBLE);
		expect(clamped.y).toBeLessThanOrEqual(tiny.top + tiny.height - TITLEBAR_HEIGHT);
	});

	it('pins to the workspace edge when even 96px does not fit', () => {
		// Unreachable with the real 320px minimum (192 <= workspace.width + 320
		// always holds), so this exercises the safety net with a small minimum.
		const tiny: Workspace = { left: 0, top: 0, width: 50, height: 50 };
		const clamped = clampBounds(START, tiny, { w: 100, h: 100 });
		expect(clamped.x).toBe(tiny.left);
		expect(clamped.w).toBe(100);
	});

	it('never lets the top edge rise above the workspace', () => {
		expect(clampBounds({ ...START, y: -500 }, WS).y).toBe(WS.top);
		expect(clampBounds({ ...START, y: 10_000 }, WS).y).toBeLessThanOrEqual(
			WS.top + WS.height - TITLEBAR_HEIGHT
		);
	});

	it('keeps the bottom edge inside the workspace, so the dock strip never covers it', () => {
		// The regression: the workspace is the row above the dock, the dock is a
		// flex item at --z-dock (above the frames), so a bottom edge hanging into
		// the strip is painted over AND hit-tests as the dock. Grabbing the `se`
		// handle there is impossible — A4 saw a resize gesture do nothing at all.
		const low = clampBounds({ ...START, y: 10_000 }, WS);
		expect(bottom(low)).toBeLessThanOrEqual(WS.top + WS.height);
		expect(low.y).toBe(WS.top + WS.height - low.h);
		// A rectangle restored/persisted under the strip is pulled back up whole:
		// the size is kept, only the position changes.
		const hanging = clampBounds(
			{ x: 40, y: 40, w: 840, h: 392 },
			{ left: 0, top: 0, width: 1190, height: 400 }
		);
		expect(hanging).toEqual({ x: 40, y: 8, w: 840, h: 392 });
		expect(bottom(hanging)).toBe(400);
	});

	it('keeps the bottom edge inside a workspace with a non-zero origin', () => {
		const inset: Workspace = { left: 40, top: 60, width: 800, height: 500 };
		const low = clampBounds({ x: 100, y: 10_000, w: 400, h: 300 }, inset);
		expect(bottom(low)).toBeLessThanOrEqual(inset.top + inset.height);
		expect(low.y).toBe(inset.top + inset.height - low.h);
	});

	it('keeps at least 96px of the title bar inside the workspace horizontally', () => {
		const farLeft = clampBounds({ ...START, x: -10_000 }, WS);
		expect(right(farLeft)).toBeGreaterThanOrEqual(TITLEBAR_MIN_VISIBLE);
		const farRight = clampBounds({ ...START, x: 10_000 }, WS);
		expect(farRight.x).toBeLessThanOrEqual(WS.left + WS.width - TITLEBAR_MIN_VISIBLE);
	});

	it('caps the size at the workspace, so a window is never bigger than its surface', () => {
		const huge = clampBounds({ x: 0, y: 0, w: 5000, h: 5000 }, WS);
		expect(huge).toMatchObject({ w: WS.width, h: WS.height, x: 0, y: 0 });
	});

	it('is idempotent: clamping an already-clamped rectangle changes nothing', () => {
		for (const candidate of [
			START,
			{ ...START, x: -900 },
			{ ...START, y: -900 },
			{ ...START, y: 900 },
			{ ...START, w: 2 },
			{ ...START, h: 9999 },
			{ x: 10_000, y: 10_000, w: 900, h: 700 }
		]) {
			const once = clampBounds(candidate, WS);
			expect(clampBounds(once, WS), JSON.stringify(candidate)).toEqual(once);
		}
	});

	it('honours a non-zero workspace origin (a future inset surface)', () => {
		const inset: Workspace = { left: 40, top: 60, width: 800, height: 500 };
		const clamped = clampBounds({ x: -10_000, y: -10_000, w: 400, h: 300 }, inset);
		expect(clamped.y).toBe(inset.top);
		expect(right(clamped)).toBeGreaterThanOrEqual(inset.left + TITLEBAR_MIN_VISIBLE);
		expect(clamped.x).toBeLessThanOrEqual(inset.left + inset.width - TITLEBAR_MIN_VISIBLE);
	});
});

describe('defaultBounds — a new window lands inside the workspace', () => {
	it('is inside the workspace and obeys the minimum on a normal surface', () => {
		const bounds = defaultBounds(WS, 0);
		expect(bounds.w).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.w);
		expect(bounds.h).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.h);
		expect(bounds.x).toBeGreaterThanOrEqual(WS.left);
		expect(bounds.y).toBeGreaterThanOrEqual(WS.top);
		expect(right(bounds)).toBeLessThanOrEqual(WS.left + WS.width);
		expect(bottom(bounds)).toBeLessThanOrEqual(WS.top + WS.height);
	});

	it('cascades: successive windows do not open exactly on top of each other', () => {
		const first = defaultBounds(WS, 0);
		const second = defaultBounds(WS, 1);
		const third = defaultBounds(WS, 2);
		expect(second.x - first.x).toBe(CASCADE_OFFSET);
		expect(second.y - first.y).toBe(CASCADE_OFFSET);
		expect(third.x - second.x).toBe(CASCADE_OFFSET);
		// ... and each result is itself a legal rectangle.
		for (const bounds of [second, third]) expect(clampBounds(bounds, WS)).toEqual(bounds);
	});

	it('wraps the cascade instead of marching a window off the surface', () => {
		const wrapped = defaultBounds(WS, 8);
		expect(wrapped).toEqual(defaultBounds(WS, 0));
		// A negative or fractional index is tolerated (input comes from a caller).
		expect(defaultBounds(WS, -1)).toEqual(defaultBounds(WS, 1));
		expect(defaultBounds(WS, 2.7)).toEqual(defaultBounds(WS, 2));
	});

	it('leaves work area below a new window, so it never opens bottom-flush', () => {
		// At 1440x900 the measured work area is only ~432px tall; without this the
		// default rectangle fills it exactly and the bottom edge is the dock's top
		// edge, leaving no room for a drag or resize to move down.
		const short: Workspace = { left: 0, top: 0, width: 1190, height: 432 };
		const bounds = defaultBounds(short, 0);
		expect(bottom(bounds)).toBe(432 - WINDOW_BOTTOM_ROOM);
		expect(clampBounds(bounds, short)).toEqual(bounds);
	});

	it('shrinks to fit a tiny workspace rather than overflowing it', () => {
		const tiny: Workspace = { left: 0, top: 0, width: 360, height: 260 };
		const bounds = defaultBounds(tiny, 3);
		expect(bounds.w).toBeGreaterThanOrEqual(MIN_WINDOW_SIZE.w);
		expect(right(bounds)).toBeLessThanOrEqual(tiny.width);
		expect(bottom(bounds)).toBeLessThanOrEqual(tiny.height);
	});
});

describe('maximize', () => {
	it('is exactly the workspace and does not touch the restore rectangle', () => {
		expect(maximize(START, WS)).toEqual({ x: 0, y: 0, w: 1024, h: 640 });
		// The caller keeps `START`: maximizing must be reversible, which is why the
		// descriptor keeps its bounds while its state says 'maximized'.
		expect(START).toEqual({ x: 200, y: 120, w: 480, h: 360 });
	});

	it('follows the workspace origin', () => {
		expect(maximize(START, { left: 8, top: 12, width: 400, height: 300 })).toEqual({
			x: 8,
			y: 12,
			w: 400,
			h: 300
		});
	});
});

describe('resizeWithin — eight handles, two fixed-edge rules', () => {
	it('east and south grow from the west/north edge', () => {
		const east = resizeWithin(START, 'e', 120, 0, WS);
		expect(east).toEqual({ x: START.x, y: START.y, w: START.w + 120, h: START.h });
		const south = resizeWithin(START, 's', 0, 60, WS);
		expect(south).toEqual({ x: START.x, y: START.y, w: START.w, h: START.h + 60 });
	});

	it('west and north keep the OPPOSITE edge fixed while moving the origin', () => {
		const west = resizeWithin(START, 'w', -100, 0, WS);
		expect(right(west)).toBe(right(START));
		expect(west.w).toBe(START.w + 100);
		expect(west.x).toBe(START.x - 100);
		const north = resizeWithin(START, 'n', 0, -80, WS);
		expect(bottom(north)).toBe(bottom(START));
		expect(north.h).toBe(START.h + 80);
		expect(north.y).toBe(START.y - 80);
	});

	it('corners combine both axes', () => {
		const se = resizeWithin(START, 'se', 40, 50, WS);
		expect(se).toEqual({ x: START.x, y: START.y, w: START.w + 40, h: START.h + 50 });
		const nw = resizeWithin(START, 'nw', -30, -40, WS);
		expect(right(nw)).toBe(right(START));
		expect(bottom(nw)).toBe(bottom(START));
		expect(nw.w).toBe(START.w + 30);
		expect(nw.h).toBe(START.h + 40);
	});

	it('stops at the minimum size instead of flipping the rectangle', () => {
		for (const handle of ['e', 'w', 'n', 's', 'ne', 'nw', 'se', 'sw'] as const) {
			const shrunk = resizeWithin(
				START,
				handle,
				handle.includes('e') ? -10_000 : 10_000,
				handle.includes('s') ? -10_000 : 10_000,
				WS
			);
			if (handle.includes('e') || handle.includes('w')) {
				expect(shrunk.w, handle).toBe(MIN_WINDOW_SIZE.w);
			}
			if (handle.includes('n') || handle.includes('s')) {
				expect(shrunk.h, handle).toBe(MIN_WINDOW_SIZE.h);
			}
		}
		// A west handle dragged far right keeps its right edge: it stops, not flips.
		const west = resizeWithin(START, 'w', 10_000, 0, WS);
		expect(west.w).toBe(MIN_WINDOW_SIZE.w);
		expect(right(west)).toBe(right(START));
	});

	it('never escapes the workspace limits', () => {
		for (const handle of ['e', 'w', 'n', 's', 'ne', 'nw', 'se', 'sw'] as const) {
			const grown = resizeWithin(START, handle, -20_000, -20_000, WS);
			expect(grown, handle).toEqual(clampBounds(grown, WS));
			expect(grown.y, handle).toBeGreaterThanOrEqual(WS.top);
			expect(grown.w, handle).toBeLessThanOrEqual(WS.width);
			expect(grown.h, handle).toBeLessThanOrEqual(WS.height);
		}
	});

	it('stops growing at the bottom edge instead of resizing under the dock', () => {
		const short: Workspace = { left: 0, top: 0, width: 1190, height: 432 };
		const grown = resizeWithin({ x: 40, y: 40, w: 840, h: 328 }, 's', 0, 10_000, short);
		expect(bottom(grown)).toBe(short.top + short.height);
		// A south-east drag from a window that already touches the bottom edge can
		// therefore never push the `se` handle out of the hit-testable area.
		const se = resizeWithin({ x: 40, y: 40, w: 840, h: 328 }, 'se', 120, 80, short);
		expect(bottom(se)).toBeLessThanOrEqual(short.top + short.height);
	});

	it('treats dx/dy as cumulative, so replaying the same delta is deterministic', () => {
		// This is the contract the frame relies on: it recomputes from the bounds
		// captured at pointerdown, never from the previous frame's result.
		const once = resizeWithin(START, 'se', 30, 30, WS);
		const twice = resizeWithin(START, 'se', 30, 30, WS);
		expect(twice).toEqual(once);
		// A bigger cumulative delta is a bigger window, not an accumulation.
		expect(resizeWithin(START, 'se', 60, 60, WS).w).toBe(once.w + 30);
	});
});

describe('snap — the tiling edges', () => {
	it('left and right fill a workspace half, full height', () => {
		const left = snap(START, WS, 'left');
		expect(left).toEqual({ x: 0, y: 0, w: WS.width / 2, h: WS.height });
		const rightSide = snap(START, WS, 'right');
		expect(rightSide).toEqual({ x: WS.width / 2, y: 0, w: WS.width / 2, h: WS.height });
		// The halves meet exactly, with no gap and no overlap.
		expect(right(left)).toBe(rightSide.x);
	});

	it("'maximize' is the full workspace (C5: maximized = the workspace)", () => {
		expect(snap(START, WS, 'maximize')).toEqual(maximize(START, WS));
	});

	it('still respects the minimum on a narrow workspace', () => {
		const narrow: Workspace = { left: 0, top: 0, width: 500, height: 400 };
		const left = snap(START, narrow, 'left');
		expect(left.w).toBe(Math.max(MIN_WINDOW_SIZE.w, Math.round(narrow.width / 2)));
		expect(snap(START, narrow, 'right').x).toBeGreaterThanOrEqual(
			narrow.width - TITLEBAR_MIN_VISIBLE - left.w + 1
		);
		expect(clampBounds(left, narrow)).toEqual(left);
	});
});

describe('snapEdgeAt (the edge-snap hit test)', () => {
	const WIDTH = 1440;

	it('snaps to a half near the left and right edges', () => {
		expect(snapEdgeAt(0, 500, WIDTH)).toBe('left');
		expect(snapEdgeAt(8, 500, WIDTH)).toBe('left');
		expect(snapEdgeAt(9, 500, WIDTH)).toBeNull();
		expect(snapEdgeAt(WIDTH, 500, WIDTH)).toBe('right');
		expect(snapEdgeAt(WIDTH - 8, 500, WIDTH)).toBe('right');
		expect(snapEdgeAt(WIDTH - 9, 500, WIDTH)).toBeNull();
	});

	it('treats the top edge as maximize', () => {
		expect(snapEdgeAt(700, 0, WIDTH)).toBe('maximize');
		expect(snapEdgeAt(700, 8, WIDTH)).toBe('maximize');
		expect(snapEdgeAt(700, 9, WIDTH)).toBeNull();
	});

	it('prefers maximize in the top-left corner', () => {
		// Both rules match at (0,0). Maximize is the deliberate winner: `snap` has
		// no quarter-tile geometry, so a corner must not silently mean "left".
		expect(snapEdgeAt(0, 0, WIDTH)).toBe('maximize');
	});

	it('honours a caller-supplied threshold', () => {
		expect(snapEdgeAt(20, 500, WIDTH, 24)).toBe('left');
		expect(snapEdgeAt(20, 500, WIDTH, 8)).toBeNull();
	});
});


describe('R55 — a dragged window may hang over an edge, but keeps title bar + content visible', () => {
	it('far right: at least MOVE_MIN_VISIBLE_W px of the window stays inside', () => {
		const b = clampMoveBounds({ ...START, x: 5000 }, WS);
		expect(b.x).toBe(WS.left + WS.width - MOVE_MIN_VISIBLE_W);
		expect(b.x + b.w - WS.left).toBeGreaterThanOrEqual(MOVE_MIN_VISIBLE_W);
	});
	it('far left: a floating window stops at the workspace left edge (traffic lights stay on screen)', () => {
		const b = clampMoveBounds({ ...START, x: -5000 }, WS);
		expect(b.x).toBe(WS.left);
		expect(b.w).toBe(START.w);
	});
	it('far down: title bar + MOVE_MIN_VISIBLE_BODY of content stay above the dock strip', () => {
		const b = clampMoveBounds({ ...START, y: 5000 }, WS);
		expect(b.y).toBe(WS.top + WS.height - TITLEBAR_HEIGHT - MOVE_MIN_VISIBLE_BODY);
		expect(WS.top + WS.height - b.y).toBeGreaterThanOrEqual(TITLEBAR_HEIGHT + MOVE_MIN_VISIBLE_BODY);
	});
	it('far up: the title bar may not leave the top edge', () => {
		expect(clampMoveBounds({ ...START, y: -5000 }, WS).y).toBe(WS.top);
	});
	it('a window wider than the keep rule still keeps the full width when it fits', () => {
		const b = clampMoveBounds({ ...START, x: 300 }, WS);
		expect(b.x).toBe(300);
		expect(b.w).toBe(START.w);
	});
});

describe('R55 — new-window cascade stays distinguishable even on a small workspace', () => {
	it('five cascaded windows at 768x560 are fully inside and all different', () => {
		const small: Workspace = { left: 0, top: 0, width: 768, height: 560 };
		const rects = [0, 1, 2, 3, 4].map((i) => defaultBounds(small, i));
		for (const r of rects) {
			expect(r.x).toBeGreaterThanOrEqual(small.left);
			expect(r.y).toBeGreaterThanOrEqual(small.top);
			expect(r.x + r.w).toBeLessThanOrEqual(small.left + small.width);
			expect(r.y + r.h).toBeLessThanOrEqual(small.top + small.height);
		}
		for (let i = 1; i < rects.length; i++) {
			expect(JSON.stringify(rects[i]), 'step ' + i).not.toBe(JSON.stringify(rects[i - 1]));
		}
		expect(new Set(rects.map((r) => JSON.stringify(r))).size).toBe(rects.length);
	});
});
