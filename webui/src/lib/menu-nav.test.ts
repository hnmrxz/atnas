import { describe, expect, it } from 'vitest';
import { isMenuNavKey, nextMenuIndex } from './menu-nav';

// Real unit tests for the only non-trivial part of the top-bar menu keyboard
// model. The focus movement itself (does the browser actually move focus? does
// Escape restore it to the trigger?) cannot be proven here — this environment has
// no DOM. Those parts are guarded structurally in `topbar-menu.test.ts` and
// verified in a browser. What is proven here is the index arithmetic: wrap-around,
// Home/End, the empty menu and stale indices.

describe('nextMenuIndex', () => {
	it('has no target when the menu has no items', () => {
		for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End'] as const) {
			expect(nextMenuIndex(-1, 0, key), key).toBe(-1);
			expect(nextMenuIndex(0, 0, key), key).toBe(-1);
		}
	});

	it('enters the menu at the first item on ArrowDown when nothing is focused', () => {
		expect(nextMenuIndex(-1, 3, 'ArrowDown')).toBe(0);
	});

	it('enters the menu at the last item on ArrowUp when nothing is focused', () => {
		expect(nextMenuIndex(-1, 3, 'ArrowUp')).toBe(2);
	});

	it('walks down and wraps from the last item back to the first', () => {
		expect(nextMenuIndex(0, 3, 'ArrowDown')).toBe(1);
		expect(nextMenuIndex(1, 3, 'ArrowDown')).toBe(2);
		expect(nextMenuIndex(2, 3, 'ArrowDown')).toBe(0);
	});

	it('walks up and wraps from the first item back to the last', () => {
		expect(nextMenuIndex(2, 3, 'ArrowUp')).toBe(1);
		expect(nextMenuIndex(1, 3, 'ArrowUp')).toBe(0);
		expect(nextMenuIndex(0, 3, 'ArrowUp')).toBe(2);
	});

	it('jumps to the first and last item with Home and End, from anywhere', () => {
		for (const current of [-1, 0, 2, 4]) {
			expect(nextMenuIndex(current, 5, 'Home'), `Home from ${current}`).toBe(0);
			expect(nextMenuIndex(current, 5, 'End'), `End from ${current}`).toBe(4);
		}
	});

	it('treats an out-of-range index as "nothing focused" instead of landing off-list', () => {
		// A menu whose items changed under the focused index (an admin-only entry
		// appearing after a role refresh) must still land on a real item.
		expect(nextMenuIndex(9, 3, 'ArrowDown')).toBe(0);
		expect(nextMenuIndex(9, 3, 'ArrowUp')).toBe(2);
		expect(nextMenuIndex(9, 3, 'Home')).toBe(0);
		expect(nextMenuIndex(9, 3, 'End')).toBe(2);
	});

	it('never returns an index outside the item list', () => {
		for (const count of [1, 2, 3, 11]) {
			for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End'] as const) {
				for (const current of [-5, -1, 0, 1, count - 1, count, count + 5]) {
					const next = nextMenuIndex(current, count, key);
					expect(next, `count=${count} current=${current} ${key}`).toBeGreaterThanOrEqual(0);
					expect(next, `count=${count} current=${current} ${key}`).toBeLessThan(count);
				}
			}
		}
	});
});

describe('isMenuNavKey', () => {
	it('accepts exactly the four focus-moving keys', () => {
		expect(['ArrowDown', 'ArrowUp', 'Home', 'End'].every(isMenuNavKey)).toBe(true);
	});

	it('rejects the keys the caller handles itself or must not intercept', () => {
		for (const key of ['Escape', 'Tab', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'a', '']) {
			expect(isMenuNavKey(key), key).toBe(false);
		}
	});
});
