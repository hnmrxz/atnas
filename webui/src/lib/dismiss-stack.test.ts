/**
 * The dismiss stack (constraint 4.4): pure precedence + the structural removal
 * of the peer Escape listeners.
 *
 * The behaviour is testable here because the module is pure state. What is NOT
 * proven here — that a real Escape key reaches the single listener, that focus
 * lands back on the right trigger, that nothing paints above a modal — needs a
 * browser; the desktop smoke gate owns that.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	depth,
	dispatchEscape,
	isTopSurface,
	ownerOf,
	popSurface,
	pushSurface,
	resetDismissStack,
	surfaceLease,
	surfaceStack,
	topSurface
} from './dismiss-stack';

const SRC = join(process.cwd(), 'src');

afterEach(() => {
	resetDismissStack();
});

describe('dismiss stack: LIFO ownership', () => {
	it('has no owner while nothing is open, so Escape is left alone', () => {
		expect(topSurface()).toBeNull();
		expect(ownerOf()).toBeNull();
		expect(dispatchEscape()).toBeNull();
	});

	it('the last surface pushed consumes Escape', () => {
		pushSurface('drawer', { kind: 'drawer' });
		pushSurface('topbar-menu', { kind: 'menu' });
		expect(dispatchEscape()).toBe('topbar-menu');
		expect(topSurface()?.kind).toBe('menu');
		expect(isTopSurface('topbar-menu')).toBe(true);
		expect(isTopSurface('drawer')).toBe(false);
	});

	it('kinds are recorded but never re-order precedence', () => {
		pushSurface('a', { kind: 'palette' });
		pushSurface('b', { kind: 'drawer' });
		// A palette opened before a drawer is still underneath it: precedence is
		// what opened last, not a static kind ladder.
		expect(dispatchEscape()).toBe('b');
		expect(ownerOf('palette')).toBe('a');
		expect(ownerOf('drawer')).toBe('b');
		expect(ownerOf('window')).toBeNull();
		// `kind` defaults to the id when omitted.
		pushSurface('c');
		expect(topSurface()).toEqual({ id: 'c', kind: 'c' });
	});

	it('pops in LIFO order and hands ownership down one surface at a time', () => {
		pushSurface('drawer');
		pushSurface('menu');
		pushSurface('palette');
		expect(popSurface('palette')).toBe(true);
		expect(dispatchEscape()).toBe('menu');
		expect(popSurface('menu')).toBe(true);
		expect(dispatchEscape()).toBe('drawer');
		expect(popSurface('drawer')).toBe(true);
		expect(dispatchEscape()).toBeNull();
		expect(depth()).toBe(0);
	});
});

describe('dismiss stack: closing out of order cannot corrupt it', () => {
	it('removing a middle surface keeps the owner and the relative order', () => {
		pushSurface('a');
		pushSurface('b');
		pushSurface('c');
		expect(popSurface('b')).toBe(true);
		expect(surfaceStack().map((s) => s.id)).toEqual(['a', 'c']);
		// `b` was not the owner, so `c` still is.
		expect(dispatchEscape()).toBe('c');
		expect(popSurface('c')).toBe(true);
		expect(dispatchEscape()).toBe('a');
	});

	it('removing the bottom of the stack does not disturb the top', () => {
		pushSurface('drawer');
		pushSurface('palette');
		expect(popSurface('drawer')).toBe(true);
		expect(dispatchEscape()).toBe('palette');
	});

	it('popping an unknown id is a no-op (cleanup may run twice)', () => {
		pushSurface('a');
		pushSurface('b');
		expect(popSurface('b')).toBe(true);
		expect(popSurface('b')).toBe(false);
		expect(popSurface('never-pushed')).toBe(false);
		expect(surfaceStack().map((s) => s.id)).toEqual(['a']);
		expect(dispatchEscape()).toBe('a');
	});

	it('re-pushing an open id updates the kind in place and never raises it', () => {
		pushSurface('drawer', { kind: 'drawer' });
		pushSurface('palette', { kind: 'palette' });
		// A component effect re-running while it is open must not steal Escape
		// from the surface opened after it.
		pushSurface('drawer', { kind: 'drawer' });
		expect(surfaceStack().map((s) => s.id)).toEqual(['drawer', 'palette']);
		expect(dispatchEscape()).toBe('palette');
		// The update is a real update, not a second registration.
		pushSurface('drawer', { kind: 'navigation' });
		expect(depth()).toBe(2);
		expect(surfaceStack()[0].kind).toBe('navigation');
	});

	it('dispatchEscape does not mutate: the owner decides, then pops itself', () => {
		pushSurface('menu');
		expect(dispatchEscape()).toBe('menu');
		expect(dispatchEscape()).toBe('menu');
		expect(depth()).toBe(1);
		popSurface('menu');
		expect(dispatchEscape()).toBeNull();
	});

	it('rejects an empty id instead of creating an unaddressable surface', () => {
		expect(() => pushSurface('')).toThrow(TypeError);
		expect(() => pushSurface('   ')).toThrow(TypeError);
		expect(depth()).toBe(0);
	});

	it('resetDismissStack clears every registration and reports the count', () => {
		pushSurface('a');
		pushSurface('b');
		expect(resetDismissStack()).toBe(2);
		expect(depth()).toBe(0);
		expect(dispatchEscape()).toBeNull();
	});
});

/**
 * The lease is the shape every `ui/` surface uses: one object that covers mount,
 * the `open` flag flipping, and **unmount while still open**. The last one is the
 * leak this exists to prevent — a surface that registers on open and never
 * unregisters leaves a phantom owner on top of the stack, and Escape then goes to
 * a component that is gone.
 *
 * The browser half of the same property (a real Escape press reaching the single
 * document listener, focus returning to the trigger) is the smoke gate's.
 */
describe('dismiss stack: surface leases', () => {
	it('registers while open and unregisters while closed, idempotently', () => {
		const lease = surfaceLease('drawer-a', { kind: 'drawer' });
		expect(lease.registered).toBe(false);
		expect(depth()).toBe(0);

		lease.sync(true);
		expect(depth()).toBe(1);
		expect(dispatchEscape()).toBe('drawer-a');
		expect(surfaceStack()).toEqual([{ id: 'drawer-a', kind: 'drawer' }]);

		// Re-entering `open === true` (an effect re-running) must not add a second
		// registration — that would make one surface pop another.
		lease.sync(true);
		expect(depth()).toBe(1);

		lease.sync(false);
		expect(depth()).toBe(0);
		expect(lease.registered).toBe(false);
		lease.sync(false);
		expect(depth()).toBe(0);
	});

	it('unmount while open unregisters — the leak that swallows Escape forever', () => {
		const lease = surfaceLease('popover-1', { kind: 'popover' });
		lease.sync(true);
		expect(dispatchEscape()).toBe('popover-1');

		// A component torn down with the surface still open: the `$effect` cleanup
		// calls `dispose()`, and nothing is left behind.
		lease.dispose();
		expect(depth()).toBe(0);
		expect(dispatchEscape()).toBeNull();
		expect(lease.registered).toBe(false);

		// A double dispose (cleanup running twice, or dispose after a close) is a
		// no-op rather than taking a different surface down with it.
		lease.dispose();
		expect(depth()).toBe(0);
	});

	it('disposing a lower surface leaves the owner alone', () => {
		const drawer = surfaceLease('drawer-a', { kind: 'drawer' });
		const popover = surfaceLease('popover-a', { kind: 'popover' });
		drawer.sync(true);
		popover.sync(true);
		expect(dispatchEscape()).toBe('popover-a');

		drawer.dispose();
		expect(surfaceStack().map((surface) => surface.id)).toEqual(['popover-a']);
		expect(dispatchEscape(), 'the popover still owns the key').toBe('popover-a');
	});

	it('a lease can be reused after dispose (a remount)', () => {
		const lease = surfaceLease('context-menu-a', { kind: 'context-menu' });
		lease.sync(true);
		lease.dispose();
		lease.sync(true);
		expect(dispatchEscape()).toBe('context-menu-a');
		lease.dispose();
		expect(depth()).toBe(0);
	});

	it('rejects an empty id at construction instead of at the first Escape', () => {
		expect(() => surfaceLease('')).toThrow(TypeError);
		expect(() => surfaceLease('   ')).toThrow(TypeError);
		// Validation must not touch the stack: creating a lease is not opening one.
		expect(depth()).toBe(0);
	});

	it('two surfaces never share an id by default (the shell owns "drawer")', () => {
		// The primitives default to `drawer-<uid>` / `popover-<uid>` /
		// `context-menu-<uid>`; the shell's own mobile drawer is the literal
		// 'drawer', so a shared id would make one Escape close both.
		pushSurface('drawer', { kind: 'shell' });
		const lease = surfaceLease('drawer-a', { kind: 'drawer' });
		lease.sync(true);
		expect(depth()).toBe(2);
		lease.dispose();
		expect(ownerOf()).toBe('drawer');
	});
});

/**
 * The acceptance scenario from the brief, expressed against the real stack:
 * drawer + palette open, one Escape closes only the palette.
 *
 * The close action is the shell's one-line contract — close the id
 * `dispatchEscape()` named, and nothing else.
 */
describe('dismiss stack: one Escape closes only the top surface', () => {
	it('drawer + palette open: the first press closes only the palette', () => {
		const closed: string[] = [];
		pushSurface('drawer', { kind: 'drawer' });
		pushSurface('command-palette', { kind: 'palette' });

		const owner = dispatchEscape();
		if (owner) {
			closed.push(owner);
			popSurface(owner);
		}

		expect(closed).toEqual(['command-palette']);
		expect(ownerOf('drawer'), 'the drawer must still be open').toBe('drawer');
		expect(depth()).toBe(1);

		// The second press is the drawer's, one surface at a time.
		const second = dispatchEscape();
		if (second) {
			closed.push(second);
			popSurface(second);
		}
		expect(closed).toEqual(['command-palette', 'drawer']);
		expect(depth()).toBe(0);
	});

	it("a menu under the palette never sees the palette's press", () => {
		pushSurface('topbar-menu', { kind: 'menu' });
		pushSurface('command-palette', { kind: 'palette' });
		expect(dispatchEscape()).toBe('command-palette');
		// The menu is still open and still owns its own close path.
		expect(ownerOf('menu')).toBe('topbar-menu');
	});
});

/**
 * Structural guards — the defect was the WIRING, and the pure module above
 * cannot prove which listeners exist in the tree. These read the sources, the
 * established style for this no-DOM environment: they fail loudly if a peer
 * document-level Escape listener returns, which is the regression this feature
 * exists to prevent.
 */
describe('dismiss stack: the shell has exactly one Escape listener', () => {
	const layout = readFileSync(join(SRC, 'routes', '+layout.svelte'), 'utf8');
	const palette = readFileSync(join(SRC, 'lib', 'components', 'CommandPalette.svelte'), 'utf8');
	const taskCenter = readFileSync(join(SRC, 'lib', 'components', 'TaskCenter.svelte'), 'utf8');
	/** Strip comments so prose that NAMES the old guard cannot fail the guard. */
	const codeOnly = (source: string) =>
		source
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '');

	it('installs one document-level keydown listener and consults the stack', () => {
		const listeners = layout.match(/document\.addEventListener\('keydown'/g) ?? [];
		expect(listeners).toHaveLength(1);
		expect(layout).toContain('dispatchEscape()');
		// The old pairwise exception is gone: the stack decides, not a boolean.
		expect(codeOnly(layout)).not.toMatch(/if \(paletteOpen\) return;/);
	});

	it('the shell closes exactly the owner it was given, one branch per surface', () => {
		// The pure test above proves the stack names exactly one id; this proves
		// the handler acts on that id alone. Without it, a `case 'command-palette'`
		// that also called `closeMobileSidebar()` would still pass the stack test.
		const source = codeOnly(layout);
		const start = source.indexOf('switch (owner)');
		expect(start, 'the dismiss switch is gone').toBeGreaterThan(-1);
		let depth = 0;
		let bodyStart = -1;
		let bodyEnd = -1;
		for (let index = start; index < source.length; index += 1) {
			if (source[index] === '{') {
				depth += 1;
				if (depth === 1) bodyStart = index + 1;
			} else if (source[index] === '}') {
				depth -= 1;
				if (depth === 0) {
					bodyEnd = index;
					break;
				}
			}
		}
		expect(bodyEnd).toBeGreaterThan(bodyStart);
		const branches = source
			.slice(bodyStart, bodyEnd)
			.split("case '")
			.slice(1)
			.map((chunk) => {
				const [id, ...rest] = chunk.split("':");
				return { id, code: rest.join("':") };
			});
		expect(branches.map((branch) => branch.id)).toEqual([
			'topbar-menu',
			'drawer',
			'command-palette',
			'task-center'
		]);
		const branch = (id: string) => branches.find((candidate) => candidate.id === id)?.code ?? '';
		// Each branch closes its own surface and names no other surface's state.
		expect(branch('drawer')).toContain('closeMobileSidebar()');
		expect(branch('drawer')).not.toContain('paletteOpen');
		expect(branch('command-palette')).toContain('paletteOpen = false');
		expect(branch('command-palette')).not.toContain('closeMobileSidebar');
		expect(branch('task-center')).toContain('taskCenterOpen = false');
		expect(branch('task-center')).not.toContain('paletteOpen');
		expect(branch('topbar-menu')).toContain('closeTopbarMenu(open)');
		expect(branch('topbar-menu')).not.toContain('paletteOpen');
	});

	it('registers and unregisters every shell surface it owns', () => {
		for (const id of ['drawer', 'topbar-menu']) {
			expect(layout, `${id} is never pushed`).toContain(`pushSurface('${id}'`);
			expect(layout, `${id} is never popped`).toContain(`popSurface('${id}')`);
		}
	});

	it('the palette registers with the stack and refuses to claim Escape', () => {
		expect(palette).toContain("pushSurface('command-palette'");
		expect(palette).toContain("popSurface('command-palette')");
		// Its document listener still owns Ctrl+K/`/`/`?`, but Escape is the
		// arbiter's: the intent is dropped instead of closing the palette here.
		expect(palette).toContain("if (intent === 'close') return;");
	});

	it('the task centre has no Escape listener of its own left', () => {
		expect(taskCenter).not.toContain("document.addEventListener('keydown'");
		expect(taskCenter).not.toContain('onDocumentKeydown');
		expect(taskCenter).not.toContain("event.key !== 'Escape'");
		expect(taskCenter).toContain("pushSurface('task-center'");
		expect(taskCenter).toContain("popSurface('task-center')");
	});
});
