import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Structural gate for edge snapping (V7 in docs/desktop-consolidation-plan.md):
// `snapWindow` existed in the store, with unit tests, and **no caller**. Wiring
// it is a three-line change that is easy to unwire again, so the wiring itself
// is pinned:
//
//   * the desktop page passes `onsnap`;
//   * only a *move* gesture snaps — a resize that ends near an edge means "make
//     it this big", not "tile it";
//   * the snapped call does not also write `onbounds`, or two layout decisions
//     would race for the same window.

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, 'src', ...path.split('/')), 'utf8');

const PAGE = read('routes/desktop/+page.svelte');
const WORKSPACE = read('lib/components/desktop/DesktopWorkspace.svelte');
const FRAME = read('lib/components/desktop/WindowFrame.svelte');
const GEOMETRY = read('lib/desktop-geometry.ts');

describe('edge snapping is wired, not inert', () => {
	it('passes onsnap from the desktop workspace to the window frame', () => {
		// The window layer moved into DesktopWorkspace (P0 of the consolidation
		// plan); the page still owns the store, but the frames and their callbacks
		// live one level down.
		expect(WORKSPACE).toContain('onsnap={(edge) => desktop.snapWindow(win.windowId, edge)}');
		expect(PAGE).not.toContain('snapWindow');
	});

	it('only snaps a move gesture, never a resize', () => {
		expect(FRAME).toContain('current.handle === null && event');
		// The snapped branch must return before the commit line.
		const snapBranch = FRAME.slice(FRAME.indexOf('if (edge && onsnap)'), FRAME.indexOf('onbounds(nextBounds(current), true)'));
		expect(snapBranch).toContain('return;');
	});

	it('keeps the hit test in the testable geometry module', () => {
		expect(GEOMETRY).toContain('export function snapEdgeAt(');
		expect(FRAME).toContain('snapEdgeAt(clientX, clientY, window.innerWidth)');
	});
});
