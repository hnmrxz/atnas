/**
 * The unified surface set (R2-06): `ui/drawer`, `ui/popover`, `ui/context-menu`.
 *
 * Two kinds of assertion live here, and the split matters:
 *
 *   - **Pure behaviour** (register / unregister / Escape ownership) is exercised
 *     against the real dismiss stack. There is no DOM in this environment, so the
 *     *component* cannot be mounted; what is proven is the state machine the
 *     component drives, plus the wiring that connects them.
 *   - **Wiring** is asserted by reading the sources, the established style in this
 *     repository for a no-DOM environment (see `dismiss-stack.test.ts`). A test
 *     that only imported the module could not tell whether the component ever
 *     calls it.
 *
 * What this file deliberately does NOT claim: that an Escape keypress reaches the
 * handler, that the focus trap traps, that focus returns to the trigger, or that
 * a panel paints above a desktop window. Those are browser facts and belong to
 * `smoke-desktop.mjs`; vitest here is Node with no DOM.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	depth,
	dispatchEscape,
	isTopSurface,
	ownerOf,
	resetDismissStack,
	surfaceLease
} from './dismiss-stack';

const SRC = join(process.cwd(), 'src');
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8');

/** Comments are stripped so prose that NAMES an API cannot satisfy a `toContain`. */
function codeOnly(source: string): string {
	return source
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/^\s*\/\/.*$/gm, '');
}

const DRAWER = read('lib', 'components', 'ui', 'drawer', 'drawer.svelte');
const POPOVER = read('lib', 'components', 'ui', 'popover', 'popover.svelte');
const CONTEXT_MENU = read('lib', 'components', 'ui', 'context-menu', 'context-menu.svelte');

afterEach(() => {
	resetDismissStack();
});

describe('unified surfaces: the dismiss stack decides Escape', () => {
	it('the surface that opened last owns the key; a lower one refuses it', () => {
		// The exact shape each primitive implements: `isTopSurface(id)` gates its
		// close. A drawer with a confirm prompt above it is not the owner.
		const drawer = surfaceLease('drawer-a', { kind: 'drawer' });
		const confirm = surfaceLease('drawer-a:confirm', { kind: 'confirm' });
		drawer.sync(true);
		confirm.sync(true);

		expect(isTopSurface('drawer-a'), 'the drawer must refuse Escape').toBe(false);
		expect(isTopSurface('drawer-a:confirm')).toBe(true);
		expect(dispatchEscape()).toBe('drawer-a:confirm');

		confirm.sync(false);
		expect(isTopSurface('drawer-a'), 'asking is over, the drawer owns it again').toBe(true);
	});

	it('three surfaces close one at a time, bottom-up', () => {
		const drawer = surfaceLease('drawer-a', { kind: 'drawer' });
		const popover = surfaceLease('popover-a', { kind: 'popover' });
		const menu = surfaceLease('menu-a', { kind: 'context-menu' });
		for (const surface of [drawer, popover, menu]) surface.sync(true);

		const closed: string[] = [];
		// Each press: the arbiter names ONE surface, that surface closes itself and
		// its cleanup unregisters it. Three presses, three surfaces, in LIFO order.
		for (const surface of [menu, popover, drawer]) {
			const owner = dispatchEscape();
			expect(owner).toBe(surface.id);
			if (!owner) break;
			closed.push(owner);
			surface.sync(false);
		}
		expect(closed).toEqual(['menu-a', 'popover-a', 'drawer-a']);
		expect(depth()).toBe(0);
	});

	it('a popover opened from a window above a drawer never steals the drawer close', () => {
		const drawer = surfaceLease('drawer-a', { kind: 'drawer' });
		const popover = surfaceLease('popover-a', { kind: 'popover' });
		drawer.sync(true);
		popover.sync(true);
		// Escape while both are open: only the popover answers.
		expect(ownerOf()).toBe('popover-a');
		popover.sync(false);
		expect(ownerOf()).toBe('drawer-a');
	});
});

describe('unified surfaces: registration cannot leak', () => {
	it('every primitive registers through a lease and disposes from the effect cleanup', () => {
		for (const [name, source] of Object.entries({
			Drawer: DRAWER,
			Popover: POPOVER,
			'ContextMenu': CONTEXT_MENU
		})) {
			const code = codeOnly(source);
			// Registered through the lease, not by a bare push.
			expect(code, `${name} does not use a surface lease`).toContain('surfaceLease(');
			expect(code, `${name} mutates the stack directly`).not.toMatch(
				/pushSurface\(|popSurface\(/
			);
			// Registered from an effect that re-runs with `open`, and the SAME effect
			// returns the cleanup. Returning the cleanup from the effect is what makes
			// unmount run it — a separate `$effect` that only pushes would leak.
			expect(code, `${name} does not sync on open`).toContain('lease.sync(open)');
			expect(code, `${name} does not dispose on cleanup`).toContain(
				'return () => lease.dispose()'
			);
		}
	});

	it('each lease lives inside the effect, so a re-run cannot double-register', () => {
		for (const [name, source] of Object.entries({ Drawer: DRAWER, Popover: POPOVER })) {
			const effect = codeOnly(source).slice(codeOnly(source).indexOf('$effect'));
			expect(effect, `${name} creates its lease outside the effect`).toContain(
				'const lease = surfaceLease('
			);
		}
	});

	it('default ids are per-instance and never collide with the shell surfaces', () => {
		// The shell registers the literal ids 'drawer', 'topbar-menu',
		// 'command-palette' and 'task-center' and closes exactly those. A primitive
		// sharing one of them would be closed by the shell's branch (and vice versa).
		const shellIds = ['drawer', 'topbar-menu', 'command-palette', 'task-center'];
		const expectations: [string, string, string][] = [
			['Drawer', DRAWER, 'drawer-${uid}'],
			['Popover', POPOVER, 'popover-${uid}'],
			['ContextMenu', CONTEXT_MENU, 'context-menu-${uid}']
		];
		for (const [name, source, template] of expectations) {
			const code = codeOnly(source);
			expect(code, `${name} does not derive a per-instance id`).toContain(template);
			for (const id of shellIds) {
				expect(code, `${name} defaults to the shell id '${id}'`).not.toContain(
					`id = '${id}'`
				);
			}
		}
	});

	it('every primitive gates its close on the stack instead of a peer listener', () => {
		for (const [name, source] of Object.entries({
			Drawer: DRAWER,
			Popover: POPOVER,
			'ContextMenu': CONTEXT_MENU
		})) {
			const code = codeOnly(source);
			expect(code, `${name} does not consult the stack`).toContain('isTopSurface(');
			// The defect being replaced: a surface with its own document listener,
			// which cannot be ordered against a sibling listener on the same node.
			expect(code, `${name} installs its own document keydown listener`).not.toContain(
				"document.addEventListener('keydown'"
			);
			expect(code, `${name} uses svelte:window for keys`).not.toContain('<svelte:window');
			// `preventDefault()` on the primitive's escaped event is how a bits-ui
			// layer declines to close; that must be the gate's mechanism.
			expect(code, `${name} never prevents the primitive's close`).toContain(
				'event.preventDefault()'
			);
		}
	});
});

describe('unified surfaces: the primitives compose bits-ui, not a hand-rolled trap', () => {
	it('the drawer composes bits-ui Dialog (no drawer exists in bits-ui)', () => {
		const code = codeOnly(DRAWER);
		expect(code).toContain("from 'bits-ui'");
		expect(code).toContain('DialogPrimitive.');
		// It must NOT write its own focus loop: no manual Tab handling, no
		// hand-rolled focus capture.
		expect(code, 'the drawer re-implements focus management').not.toMatch(
			/Tab'|tabbable|querySelectorAll<HTMLElement>|document\.activeElement/
		);
		// It must not re-implement the dismiss stack's listener either.
		expect(code).not.toContain("addEventListener('pointerdown'");
	});

	it('the popover composes bits-ui Popover and leaves focus restore to it', () => {
		const code = codeOnly(POPOVER);
		expect(code).toContain('PopoverPrimitive.');
		expect(code, 'the popover hand-rolls focus restore').not.toContain('document.activeElement');
		// `trapFocus={false}`: a non-modal popover must let Tab leave.
		expect(code).toContain('trapFocus={false}');
		// `aria-expanded` / `aria-controls` / the trigger id come from the
		// primitive's trigger props, not from hand-written attributes that could
		// drift from the open state. The wrapper only supplies the name.
		expect(code).toContain('PopoverPrimitive.Trigger');
		expect(code).toContain('aria-label={label}');
		expect(code, 'the popover writes aria-expanded by hand').not.toContain('aria-expanded');
	});

	it('the context menu composes bits-ui ContextMenu and opens from the keyboard', () => {
		const code = codeOnly(CONTEXT_MENU);
		expect(code).toContain('ContextMenuPrimitive.');
		// Role/arrow keys/Home/End/type-ahead are the primitive's; what this wrapper
		// adds is the keyboard OPEN (the ContextMenu key and Shift+F10), because the
		// browser fires that event at (0,0).
		expect(code).toContain("event.key !== 'ContextMenu'");
		expect(code).toContain("event.key === 'F10'");
		expect(code).toContain("new MouseEvent('contextmenu'");
		// A refused entry keeps `aria-disabled` (the primitive's `disabled` prop maps
		// to it) and shows the reason, instead of being natively disabled.
		expect(code).toContain('disabled={entry.enabled === false}');
		expect(code).toContain('entry.reasonKey');
		expect(code, 'a natively disabled menu entry hides its own reason').not.toContain(
			'disabled={true}'
		);
	});
});

describe('unified surfaces: the migrations are real usage', () => {
	it('PathPicker renders through the Drawer primitive, not its own overlay', () => {
		const code = codeOnly(read('lib', 'components', 'PathPicker.svelte'));
		expect(code).toContain("from '$lib/components/ui/drawer'");
		expect(code).toContain('<Drawer');
		expect(code, 'PathPicker still carries an ad-hoc backdrop').not.toContain('fixed inset-0');
		// The old backdrop was the second close path (`onclick={onClose}` on the
		// fixed layer with a blur). Both are the primitive's job now.
		expect(code).not.toContain('backdrop-blur');
		expect(code).not.toContain('role="button"');
	});

	it('PhotoLightbox renders through the Drawer primitive and owns no Escape listener', () => {
		const code = codeOnly(read('lib', 'components', 'PhotoLightbox.svelte'));
		expect(code).toContain("from '$lib/components/ui/drawer'");
		expect(code).toContain('<Drawer');
		expect(code).not.toContain('fixed inset-0');
		// Both old listeners are gone: the window listener and the backdrop branch.
		expect(code).not.toContain('<svelte:window');
		expect(code).toContain("if (action === 'close') {");
	});
});
