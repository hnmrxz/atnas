/**
 * The breakpoint contract, asserted without a browser.
 *
 * This is the gate that makes `desktop-layout.svelte.ts` the only place a
 * viewport width decides anything: the truth table of the task book's
 * boundaries, the capability table per mode, and the pure geometry of the
 * phone/tablet presentations.
 *
 * What this file deliberately does NOT claim: that a bottom bar is reachable by
 * a thumb, that a long press opens a menu, that tiled windows paint side by
 * side. Those are browser facts and are asserted in
 * `atnas/scripts/smoke-desktop.mjs` (`viewport-phone-model`,
 * `viewport-tablet-split`) — a Node test that "proves" a touch gesture would be
 * the exact dishonesty DESKTOP.md §5 warns about.
 */

import { describe, expect, it, afterEach } from 'vitest';
import {
	ASSUMED_DESKTOP_WIDTH,
	LAYOUT_BREAKPOINTS,
	layout,
	layoutMode,
	layoutRules,
	phoneBounds,
	rulesForWidth,
	setViewportWidth,
	startLayoutTracking,
	tiledBounds,
	tiledSlots,
	topVisible,
	type LayoutMode,
	type WindowBounds,
	type Workspace
} from './desktop-layout.svelte';

const WORKSPACE: Workspace = { left: 0, top: 0, width: 820, height: 900 };

/** Every rectangle must be inside the work area (the C5 recoverability rule). */
function insideWorkspace(rect: WindowBounds, workspace: Workspace): boolean {
	return (
		rect.x >= workspace.left &&
		rect.y >= workspace.top &&
		rect.x + rect.w <= workspace.left + workspace.width &&
		rect.y + rect.h <= workspace.top + workspace.height &&
		rect.w > 0 &&
		rect.h > 0
	);
}

/** True when two rectangles share any area (edges touching is not a clash). */
function overlaps(a: WindowBounds, b: WindowBounds): boolean {
	return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe('layoutMode — the task book’s boundaries', () => {
	it('names the boundaries it is built on', () => {
		expect(LAYOUT_BREAKPOINTS.phoneMax).toBe(640);
		expect(LAYOUT_BREAKPOINTS.tabletMax).toBe(1024);
		expect([...LAYOUT_BREAKPOINTS.phoneReferenceWidths]).toEqual([375, 430]);
	});

	it('phone is strictly below 640', () => {
		expect(layoutMode(320)).toBe('phone');
		expect(layoutMode(375)).toBe('phone');
		expect(layoutMode(430)).toBe('phone');
		expect(layoutMode(639)).toBe('phone');
	});

	it('tablet is 640 through 1024 INCLUSIVE (both endpoints belong to it)', () => {
		expect(layoutMode(640)).toBe('tablet');
		expect(layoutMode(768)).toBe('tablet');
		expect(layoutMode(820)).toBe('tablet');
		expect(layoutMode(1024)).toBe('tablet');
	});

	it('desktop is strictly above 1024', () => {
		expect(layoutMode(1025)).toBe('desktop');
		expect(layoutMode(1440)).toBe('desktop');
		expect(layoutMode(2560)).toBe('desktop');
	});

	it('the five viewports the task book names map to the expected modes', () => {
		expect([375, 430, 820, 1024, 1440].map((w) => layoutMode(w))).toEqual([
			'phone',
			'phone',
			'tablet',
			'tablet',
			'desktop'
		]);
	});

	it('a non-finite width fails to the phone model, not to the desktop', () => {
		// A measurement that never arrived must not hand a phone a floating desktop.
		expect(layoutMode(Number.NaN)).toBe('phone');
		expect(layoutMode(-1)).toBe('phone');
		expect(layoutMode(Number.POSITIVE_INFINITY)).toBe('phone');
	});
});

describe('layoutRules — what each mode allows', () => {
	const MODES: LayoutMode[] = ['phone', 'tablet', 'desktop'];

	it('returns a fresh object, so a consumer cannot mutate the table', () => {
		const rules = layoutRules('phone');
		rules.minTarget = 1;
		expect(layoutRules('phone').minTarget).toBe(44);
	});

	it('keeps the desktop exactly as it was (no regression by construction)', () => {
		expect(layoutRules('desktop')).toMatchObject({
			mode: 'desktop',
			windows: 'floating',
			dragWindows: true,
			resizeWindows: true,
			dock: true,
			taskbar: true,
			bottomNav: false,
			appSwitcher: false,
			singleApp: false,
			hover: true,
			minTarget: 32
		});
	});

	it('the phone is a separate application model, not a shrunken desktop', () => {
		expect(layoutRules('phone')).toMatchObject({
			mode: 'phone',
			windows: 'fullscreen',
			singleApp: true,
			dragWindows: false,
			resizeWindows: false,
			dock: true,
			taskbar: false,
			bottomNav: true,
			appSwitcher: true,
			longPress: true,
			hover: false,
			minTarget: 44,
			navLimit: 3
		});
	});

	it('the tablet keeps the desktop but tiles it and enlarges every target', () => {
		expect(layoutRules('tablet')).toMatchObject({
			mode: 'tablet',
			windows: 'tiled',
			singleApp: false,
			dragWindows: false,
			resizeWindows: false,
			dock: true,
			taskbar: true,
			bottomNav: false,
			appSwitcher: false,
			longPress: true,
			hover: false,
			minTarget: 44
		});
	});

	it('every mode pins at least one navigation surface', () => {
		for (const mode of MODES) {
			const rules = layoutRules(mode);
			const navs = [rules.dock, rules.bottomNav].filter(Boolean).length;
			expect(navs, `${mode} has no primary navigation`).toBeGreaterThanOrEqual(1);
		}
	});

	it('touch modes never rely on hover and never allow free resize', () => {
		for (const mode of ['phone', 'tablet'] as const) {
			const rules = layoutRules(mode);
			expect(rules.hover, `${mode} relies on hover`).toBe(false);
			expect(rules.resizeWindows, `${mode} allows free resize`).toBe(false);
			expect(rules.longPress, `${mode} has no long-press menu`).toBe(true);
			expect(rules.minTarget).toBeGreaterThanOrEqual(44);
		}
	});

	it('a single breakpoint module agrees mode and rules for every width', () => {
		for (const width of [320, 375, 430, 639, 640, 820, 1024, 1025, 1440]) {
			expect(rulesForWidth(width)).toEqual(layoutRules(layoutMode(width)));
		}
	});
});

describe('phoneBounds — one app, the whole work area', () => {
	it('is exactly the workspace', () => {
		expect(phoneBounds(WORKSPACE)).toEqual({ x: 0, y: 0, w: 820, h: 900 });
		const inset: Workspace = { left: 12, top: 8, width: 375, height: 700 };
		expect(phoneBounds(inset)).toEqual({ x: 12, y: 8, w: 375, h: 700 });
		expect(insideWorkspace(phoneBounds(inset), inset)).toBe(true);
	});
});

describe('tiledSlots — the tablet split view', () => {
	it('no windows, no slots', () => {
		expect(tiledSlots(0, WORKSPACE)).toEqual([]);
		expect(tiledSlots(-3, WORKSPACE)).toEqual([]);
	});

	it('one window is the whole work area', () => {
		const slots = tiledSlots(1, WORKSPACE);
		expect(slots).toHaveLength(1);
		expect(slots[0]).toEqual({ x: 0, y: 0, w: 820, h: 900 });
	});

	it('two windows are a SPLIT VIEW: equal full-height columns, no overlap', () => {
		const [left, right] = tiledSlots(2, WORKSPACE);
		expect(left.x).toBe(0);
		expect(left.w).toBe(410);
		expect(right.x).toBe(410);
		expect(right.w).toBe(410);
		expect(left.h).toBe(900);
		expect(right.h).toBe(900);
		expect(overlaps(left, right)).toBe(false);
		expect(insideWorkspace(left, WORKSPACE) && insideWorkspace(right, WORKSPACE)).toBe(true);
	});

	it('three windows are two on top and one full-width below', () => {
		const slots = tiledSlots(3, WORKSPACE);
		expect(slots).toHaveLength(3);
		expect(slots[2]).toMatchObject({ x: 0, y: 450, w: 820, h: 450 });
		expect(slots[2].w).toBe(WORKSPACE.width);
		for (let i = 0; i < slots.length; i += 1) {
			for (let j = i + 1; j < slots.length; j += 1) {
				expect(overlaps(slots[i], slots[j]), `slot ${i} overlaps ${j}`).toBe(false);
			}
		}
	});

	it('four windows are the 2x2 grid', () => {
		const slots = tiledSlots(4, WORKSPACE);
		expect(slots).toHaveLength(4);
		expect(slots.map((slot) => [slot.x, slot.y, slot.w, slot.h])).toEqual([
			[0, 0, 410, 450],
			[410, 0, 410, 450],
			[0, 450, 410, 450],
			[410, 450, 410, 450]
		]);
	});

	it('more than four become two columns of equal rows, still tiling the area', () => {
		for (const count of [5, 6, 7, 8]) {
			const slots = tiledSlots(count, WORKSPACE);
			expect(slots).toHaveLength(count);
			for (const slot of slots) expect(insideWorkspace(slot, WORKSPACE)).toBe(true);
			for (let i = 0; i < slots.length; i += 1) {
				for (let j = i + 1; j < slots.length; j += 1) {
					expect(overlaps(slots[i], slots[j]), `${count}: ${i} overlaps ${j}`).toBe(false);
				}
			}
			// The slot grid covers the area; an odd count leaves exactly one empty
			// half-cell (the last row's second column), never an overlapping one.
			const rows = Math.ceil(count / 2);
			const area = slots.reduce((sum, slot) => sum + slot.w * slot.h, 0);
			expect(area, `${count} windows do not fill their slot grid`).toBe(
				Math.round((WORKSPACE.width * WORKSPACE.height * count) / (rows * 2))
			);
		}
	});

	it('works in a narrow tablet work area without leaving the surface', () => {
		const narrow: Workspace = { left: 0, top: 0, width: 640, height: 1000 };
		const slots = tiledSlots(2, narrow);
		expect(slots[0].w).toBe(320);
		expect(slots[1].w).toBe(320);
		for (const slot of slots) expect(insideWorkspace(slot, narrow)).toBe(true);
	});
});

describe('tiledBounds — assigning a window to its slot', () => {
	it('index selects the slot', () => {
		expect(tiledBounds(0, 2, WORKSPACE).x).toBe(0);
		expect(tiledBounds(1, 2, WORKSPACE).x).toBe(410);
	});

	it('a stale index (past the end) gets the last slot, never an off-surface rectangle', () => {
		const slot = tiledBounds(9, 2, WORKSPACE);
		expect(slot.x + slot.w).toBeLessThanOrEqual(WORKSPACE.width);
		expect(slot).toEqual(tiledSlots(2, WORKSPACE)[1]);
		expect(tiledBounds(-1, 2, WORKSPACE)).toEqual(tiledSlots(2, WORKSPACE)[0]);
	});

	it('no windows at all still returns the work area (defensive)', () => {
		expect(tiledBounds(0, 0, WORKSPACE)).toEqual({ x: 0, y: 0, w: 820, h: 900 });
	});
});

describe('topVisible — the one app a phone paints', () => {
	it('picks the top of the stack', () => {
		expect(topVisible([{ state: 'open' }, { state: 'open' }])).toEqual({ state: 'open' });
	});

	it('skips suspended (minimized) windows', () => {
		const windows = [{ state: 'open' }, { state: 'minimized' }];
		expect(topVisible(windows)).toEqual({ state: 'open' });
	});

	it('an all-minimized stack paints nothing', () => {
		expect(topVisible([{ state: 'minimized' }, { state: 'minimized' }])).toBeNull();
	});

	it('an empty stack paints nothing', () => {
		expect(topVisible([])).toBeNull();
	});
});

describe('the reactive read', () => {
	afterEach(() => {
		setViewportWidth(ASSUMED_DESKTOP_WIDTH);
	});

	it('assumes a desktop before the shell has measured a viewport', () => {
		expect(ASSUMED_DESKTOP_WIDTH).toBeGreaterThan(LAYOUT_BREAKPOINTS.tabletMax);
	});

	it('follows setViewportWidth, and the rules follow the mode', () => {
		setViewportWidth(375);
		expect(layout.width).toBe(375);
		expect(layout.mode).toBe('phone');
		expect(layout.rules.windows).toBe('fullscreen');

		setViewportWidth(820);
		expect(layout.mode).toBe('tablet');
		expect(layout.rules.windows).toBe('tiled');

		setViewportWidth(1440);
		expect(layout.mode).toBe('desktop');
		expect(layout.rules.windows).toBe('floating');
	});

	it('ignores a measurement that could not be real', () => {
		setViewportWidth(900);
		setViewportWidth(Number.NaN);
		setViewportWidth(0);
		setViewportWidth(-20);
		expect(layout.width).toBe(900);
	});

	it('rounds a fractional width, so a zoomed viewport cannot sit between modes', () => {
		setViewportWidth(639.4);
		expect(layout.width).toBe(639);
		expect(layout.mode).toBe('phone');
		setViewportWidth(640.6);
		expect(layout.width).toBe(641);
		expect(layout.mode).toBe('tablet');
	});

	it('tracking is reference-counted and stops cleanly without a DOM', () => {
		// No `window` in this environment: the function must be a no-op that still
		// returns an idempotent stop, so importing it cannot crash Node.
		const stop = startLayoutTracking();
		expect(typeof stop).toBe('function');
		stop();
		stop();
	});
});
