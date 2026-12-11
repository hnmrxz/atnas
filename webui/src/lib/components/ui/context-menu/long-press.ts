/**
 * Long-press → `contextmenu`, the touch half of the context-menu primitive.
 *
 * ## Why it is needed
 *
 * A context menu has two ways in: a right click (mouse) and the ContextMenu /
 * Shift+F10 key (keyboard) — both already handled by
 * `ui/context-menu/context-menu.svelte`. A touch screen has NEITHER: a finger
 * that rests on a row produces a `pointerdown`, maybe a `contextmenu` on some
 * platforms, and otherwise nothing. On a phone or a tablet that means the menu
 * is unreachable, which is exactly the "no affordance only reachable with a
 * second mouse button" failure the task book's touch section names.
 *
 * So this action turns a press-and-hold into the SAME `contextmenu` event the
 * other two paths produce, dispatched at the pressed coordinates. It does not
 * open, position or close anything: the menu primitive stays the only owner of
 * the panel, its focus loop and its Escape handling (see the wrapper's
 * docblock). One synthetic event, one existing open path.
 *
 * ## Rules that make it feel like a phone (and not like a stuck menu)
 *
 *   - **Touch/pen only.** A mouse that holds the button still gets the native
 *     right click; synthesising a second `contextmenu` from a slow click would
 *     make every deliberate mouse press open a menu.
 *   - **Movement cancels.** More than `moveTolerance` CSS px before the timer
 *     fires is a scroll or a drag, not a hold. Without this, every touch scroll
 *     would end in a menu.
 *   - **The release must not click.** When the hold fires, the `pointerup` is
 *     followed by a `click` on the same element — which would launch the app the
 *     operator was trying to open a menu about. A one-shot, capture-phase click
 *     suppressor swallows exactly the click that follows the fired hold (and
 *     only within `CLICK_SUPPRESS_MS`, so a genuinely late click still works).
 *   - **Coordinates are the press point.** `elementFromPoint(x, y)` re-targets
 *     the event to what is under the finger, so a menu is about the row that was
 *     actually pressed even if the element moved a pixel.
 *
 * ## What a Node test can prove
 *
 * `movementCancels()` and `isTouchPointer()` are pure and tested. That a hold
 * really opens the menu is a browser fact and is asserted in
 * `smoke-desktop.mjs` (`viewport-phone-model`) with real `Input.dispatchTouchEvent`
 * input — a synthetic `dispatchEvent` in a unit test would prove nothing about
 * the gesture.
 */

/** Default hold time. 500 ms is the platform convention on iOS and Android. */
export const LONG_PRESS_MS = 500;

/** A finger that drifts further than this before the timer fires is scrolling. */
export const LONG_PRESS_MOVE_TOLERANCE_PX = 10;

/**
 * How long after a fired hold a click is still treated as part of the gesture.
 * Comfortably longer than a normal `pointerup`→`click` gap (~10 ms) and shorter
 * than any deliberate second tap.
 */
export const CLICK_SUPPRESS_MS = 700;

/** Is this pointer a finger or a pen (the only kinds that long-press)? */
export function isTouchPointer(pointerType: string): boolean {
	return pointerType === 'touch' || pointerType === 'pen';
}

/** Did the finger drift far enough to be a scroll instead of a hold? */
export function movementCancels(
	dx: number,
	dy: number,
	tolerance: number = LONG_PRESS_MOVE_TOLERANCE_PX
): boolean {
	return Math.hypot(dx, dy) > tolerance;
}

export interface LongPressOptions {
	/** Turn the gesture off without removing the action (the desktop keeps it off). */
	enabled?: boolean;
	/** Hold time in ms. */
	delayMs?: number;
	/** Movement tolerance in px. */
	moveTolerance?: number;
}

/**
 * Svelte action: `use:longPress={{ enabled }}` on a region. The event is
 * dispatched from whatever element is under the finger, so the region can wrap
 * a whole grid and each press is still about the tile that was pressed.
 */
export function longPress(node: HTMLElement, options: LongPressOptions = {}) {
	let settings: LongPressOptions = { enabled: true, ...options };
	let timer: ReturnType<typeof setTimeout> | null = null;
	let startX = 0;
	let startY = 0;
	let pressTarget: Element | null = null;
	let suppressClickUntil = 0;

	function clear(): void {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	}

	function fire(): void {
		timer = null;
		const target = pressTarget ?? node;
		if (!target.isConnected) return;
		// The click that follows this release belongs to the menu gesture, not to
		// the element's own activation.
		suppressClickUntil = Date.now() + CLICK_SUPPRESS_MS;
		target.dispatchEvent(
			new MouseEvent('contextmenu', {
				bubbles: true,
				cancelable: true,
				composed: true,
				clientX: startX,
				clientY: startY,
				button: 2,
				buttons: 0
			})
		);
	}

	function onPointerDown(event: PointerEvent): void {
		if (settings.enabled === false) return;
		if (!isTouchPointer(event.pointerType)) return;
		// A second finger is a pinch/scroll, never a hold.
		if (event.isPrimary === false) return;
		clear();
		startX = event.clientX;
		startY = event.clientY;
		pressTarget =
			document.elementFromPoint(event.clientX, event.clientY) ??
			(event.target instanceof Element ? event.target : node);
		const delay = settings.delayMs ?? LONG_PRESS_MS;
		timer = setTimeout(fire, delay);
	}

	function onPointerMove(event: PointerEvent): void {
		if (timer === null) return;
		if (event.pointerId === undefined) return;
		const tolerance = settings.moveTolerance ?? LONG_PRESS_MOVE_TOLERANCE_PX;
		if (movementCancels(event.clientX - startX, event.clientY - startY, tolerance)) clear();
	}

	function onPointerEnd(): void {
		clear();
	}

	/**
	 * Capture phase, so the suppressor runs before the element's own click
	 * handler (which is where a tile would launch its app).
	 */
	function onClickCapture(event: MouseEvent): void {
		if (Date.now() > suppressClickUntil) return;
		suppressClickUntil = 0;
		event.preventDefault();
		event.stopPropagation();
	}

	function attach(): void {
		node.addEventListener('pointerdown', onPointerDown, { passive: true });
		node.addEventListener('pointermove', onPointerMove, { passive: true });
		node.addEventListener('pointerup', onPointerEnd, { passive: true });
		node.addEventListener('pointercancel', onPointerEnd, { passive: true });
		node.addEventListener('pointerleave', onPointerEnd, { passive: true });
		node.addEventListener('click', onClickCapture, true);
		// A finger that stops on a scrollable region must not open the platform's
		// own "copy/share" callout on top of our menu.
		node.style.setProperty('-webkit-touch-callout', 'none');
	}

	function detach(): void {
		clear();
		node.removeEventListener('pointerdown', onPointerDown);
		node.removeEventListener('pointermove', onPointerMove);
		node.removeEventListener('pointerup', onPointerEnd);
		node.removeEventListener('pointercancel', onPointerEnd);
		node.removeEventListener('pointerleave', onPointerEnd);
		node.removeEventListener('click', onClickCapture, true);
		node.style.removeProperty('-webkit-touch-callout');
	}

	attach();

	return {
		update(next: LongPressOptions = {}) {
			settings = { enabled: true, ...next };
			if (settings.enabled === false) clear();
		},
		destroy() {
			detach();
		}
	};
}
