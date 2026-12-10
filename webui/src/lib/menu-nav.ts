/**
 * Keyboard navigation for the shell's non-modal `role="menu"` popovers.
 *
 * Kept out of `+layout.svelte` so the index arithmetic can be unit-tested in the
 * `node` environment: the Svelte component can only be checked structurally
 * (no DOM/layout engine in this test setup), but the part that decides *which*
 * item receives focus is ordinary pure logic and is tested for real.
 *
 * The model is the WAI-ARIA "menu button" pattern for a vertical menu:
 *   - ArrowDown / ArrowUp move by one and wrap at the ends,
 *   - Home / End jump to the first / last item,
 *   - Tab is not handled here at all — a non-modal menu must never trap focus.
 */

/** Keys that move focus between menu items. Escape/Tab are handled by the caller. */
export type MenuNavKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

const NAV_KEYS: readonly string[] = ['ArrowDown', 'ArrowUp', 'Home', 'End'];

export function isMenuNavKey(key: string): key is MenuNavKey {
	return NAV_KEYS.includes(key);
}

/**
 * Index of the item that should receive focus after `key` is pressed.
 *
 * @param current index of the currently focused item, or -1 when the menu was
 *   just opened and no item has focus yet. Out-of-range values (stale index
 *   after the menu contents changed) are treated as "no item focused".
 * @param count number of focusable items in the menu
 * @returns the next index, or -1 when the menu has no items
 *
 * `ArrowDown` from "nothing focused" means the first item, `ArrowUp` means the
 * last one — that is how a user who opened the menu with the trigger key
 * expects the first press to behave.
 */
export function nextMenuIndex(current: number, count: number, key: MenuNavKey): number {
	if (count <= 0) return -1;
	if (key === 'Home') return 0;
	if (key === 'End') return count - 1;
	if (key === 'ArrowUp') {
		return current <= 0 || current >= count ? count - 1 : current - 1;
	}
	return current < 0 || current >= count - 1 ? 0 : current + 1;
}
