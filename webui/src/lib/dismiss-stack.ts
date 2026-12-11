/**
 * The dismiss stack — one arbiter for Escape.
 *
 * ## The defect this replaces
 *
 * The shell used to have several peer `document` keydown listeners, each with
 * its own idea of who owned Escape. "Only close a menu if the palette is not
 * open" was expressed as `if (paletteOpen) return;` inside the menu listener;
 * the palette had a third listener; the task centre a fourth. That shape cannot
 * be extended safely:
 *
 *  - every new surface needs a boolean in every other listener (or the same
 *    pairwise exception copied again), and the number of guards grows
 *    quadratically;
 *  - `stopPropagation` cannot stop a sibling listener on the SAME node
 *    (`document`), so the listeners cannot protect each other;
 *  - a surface closed by its own button (or by navigation) leaves the others'
 *    booleans stale, and a stale boolean is how a focus trap or a dead Escape
 *    key ships.
 *
 * ## The rule
 *
 * Surfaces register while they are open: `pushSurface(id, { kind })`. The last
 * one pushed is the owner. `dispatchEscape()` returns the topmost id (or null)
 * and the single document listener in `routes/+layout.svelte` closes only that
 * surface. Nothing else reads Escape.
 *
 * Pure state: no DOM, no timers, no callbacks. The caller decides what closing
 * `id` means, which is also what makes the precedence table unit-testable in a
 * Node test environment.
 *
 * ## Out-of-order closing (the invariant that keeps this honest)
 *
 * Surfaces do not always close in LIFO order: a navigation closes the drawer
 * while a menu is open, a session reset unmounts everything, an `$effect`
 * cleanup can run twice. Therefore:
 *
 *  - `popSurface(id)` removes that id wherever it sits, leaving the relative
 *    order of the rest untouched. A non-top pop does NOT change the owner.
 *  - `popSurface` of an unknown id is a no-op returning `false`. Cleanup may be
 *    idempotent; a double `popSurface` must never take a different surface down
 *    with it (an index-based `pop()` would).
 *  - Pushing an id that is already present updates its `kind` in place and does
 *    NOT move it to the top. A component whose `$effect` re-runs while it is
 *    open ("still open, different state") therefore cannot jump above a surface
 *    opened after it — which is exactly how a lower surface steals Escape.
 *  - `dispatchEscape()` never mutates the stack. The surface it names owns its
 *    own close (setting its `open` state), and its effect cleanup pops it. If
 *    the arbiter also popped, a surface that refused to close (e.g. a "are you
 *    sure?" step) would silently lose its claim on the next press.
 */

export interface SurfaceOptions {
	/**
	 * What kind of surface this is (`'palette'`, `'menu'`, `'drawer'`,
	 * `'task-center'`, `'window'`, …). Recorded and queryable via
	 * `ownerOf(kind)`; it does not affect precedence, which is push order.
	 */
	kind?: string;
}

export interface Surface {
	readonly id: string;
	readonly kind: string;
}

/** Registration order == dismiss order. Mutated only by this module. */
const stack: Surface[] = [];

/**
 * Register a surface as open, or update its kind if it is already registered.
 *
 * An empty id is a programming error (two surfaces would be indistinguishable
 * and `ownerOf`/`popSurface` could not be addressed), so it throws immediately
 * rather than creating a stack that silently never dismisses.
 */
export function pushSurface(id: string, options: SurfaceOptions = {}): Surface {
	if (typeof id !== 'string' || id.trim() === '') {
		throw new TypeError('pushSurface: a surface id must be a non-empty string');
	}
	const kind = options.kind ?? id;
	const existing = stack.find((surface) => surface.id === id);
	if (existing) {
		// Keep the position: re-registering an open surface is not "opening it
		// again" and must not lift it above a surface opened later.
		if (existing.kind !== kind) {
			const index = stack.indexOf(existing);
			stack[index] = { id, kind };
			return stack[index];
		}
		return existing;
	}
	const surface: Surface = { id, kind };
	stack.push(surface);
	return surface;
}

/**
 * Remove a surface by id, from wherever it sits in the stack.
 *
 * Returns `true` when it was present. Removing a surface that is not the top
 * leaves the owner unchanged; removing the top hands ownership to the next
 * lower surface. Unknown ids are ignored (cleanup may run more than once).
 */
export function popSurface(id: string): boolean {
	const index = stack.findIndex((surface) => surface.id === id);
	if (index < 0) return false;
	stack.splice(index, 1);
	return true;
}

/** The topmost surface, or null when nothing dismissable is open. */
export function topSurface(): Surface | null {
	return stack.length > 0 ? stack[stack.length - 1] : null;
}

/**
 * The id that currently owns Escape — the top of the stack.
 *
 * With a `kind`, returns the topmost surface of that kind instead: useful for
 * "is the palette open?" without re-deriving it from component state. Null when
 * there is no such surface.
 */
export function ownerOf(kind?: string): string | null {
	if (kind === undefined) return topSurface()?.id ?? null;
	for (let index = stack.length - 1; index >= 0; index -= 1) {
		if (stack[index].kind === kind) return stack[index].id;
	}
	return null;
}

/**
 * Decide who consumes one Escape press.
 *
 * Returns the id of the surface that should act, or null when nothing is open
 * (leave the key alone — the browser and page-level controls may still need it).
 * Deliberately does not mutate and does not take a KeyboardEvent: the only fact
 * the decision needs is the stack order, and keeping the DOM out is what makes
 * the precedence table testable without a browser.
 */
export function dispatchEscape(): string | null {
	return topSurface()?.id ?? null;
}

/** Is this id the current Escape owner? */
export function isTopSurface(id: string): boolean {
	return dispatchEscape() === id;
}

/** How many surfaces are registered (diagnostics/tests). */
export function depth(): number {
	return stack.length;
}

/**
 * Drop every registration. For session teardown (logout must not leave a
 * phantom owner behind) and for test isolation; never for an individual close,
 * which must use `popSurface` so a re-opened surface keeps its place.
 */
export function resetDismissStack(): number {
	const removed = stack.length;
	stack.length = 0;
	return removed;
}

/** A snapshot for diagnostics/tests — the stack is not otherwise observable. */
export function surfaceStack(): readonly Surface[] {
	return stack.map((surface) => ({ ...surface }));
}

/**
 * A component-owned registration handle — the only way `ui/` surfaces register.
 *
 * ## Why a handle instead of two call sites
 *
 * Every surface has the same three lifecycle edges and it is easy to get one
 * wrong: mount, the `open` flag flipping, and **unmount while still open**. The
 * third is the dangerous one — a `$effect` that pushed on open but never popped
 * on teardown leaves a phantom owner at the top of the stack, and Escape is then
 * swallowed forever (the shell keeps closing a surface that no longer exists).
 *
 * A lease makes the whole edge set one call:
 *
 * ```ts
 * const lease = surfaceLease(id, { kind: 'drawer' });
 * $effect(() => {
 *   lease.sync(open);        // open true → registered, false → not
 *   return () => lease.dispose();  // runs on re-run AND on unmount
 * });
 * ```
 *
 * `dispose()` is idempotent and `popSurface` is id-addressed, so the re-run
 * cleanup followed by a re-registration cannot take another surface down with
 * it, and a double dispose is a no-op.
 *
 * ## Ids
 *
 * `id` is the address `dispatchEscape()` returns. A surface that shares an id
 * with another one is unaddressable (the two would pop each other), so ids are
 * per-instance by convention — the primitives default to `drawer-<uid>` etc.
 * from `$props.id()` rather than to a fixed `'drawer'`, which would collide with
 * the shell's own mobile-drawer registration.
 */
export interface SurfaceLease {
	readonly id: string;
	/** Register while `isOpen`, unregister while `!isOpen`. Idempotent. */
	sync(isOpen: boolean): void;
	/**
	 * Unregister now. Idempotent, and safe to call after `sync(false)`: this is
	 * what the `$effect` cleanup calls on unmount, which is what makes a leaked
	 * registration impossible rather than unlikely.
	 */
	dispose(): void;
	/** Whether this lease currently holds a registration. */
	readonly registered: boolean;
}

/** Create a lease for `id`. Creating one does not register anything yet. */
export function surfaceLease(id: string, options: SurfaceOptions = {}): SurfaceLease {
	// Validate eagerly, and without touching the stack: a bad id must fail where
	// the surface is constructed, not on the first Escape press that never
	// arrives. (Calling pushSurface/popSurface for validation would make the
	// stack flicker for every mounted surface.)
	if (typeof id !== 'string' || id.trim() === '') {
		throw new TypeError('surfaceLease: a surface id must be a non-empty string');
	}
	let held = false;
	return {
		id,
		get registered() {
			return held;
		},
		sync(isOpen: boolean) {
			if (isOpen && !held) {
				pushSurface(id, options);
				held = true;
				return;
			}
			if (!isOpen && held) {
				popSurface(id);
				held = false;
			}
		},
		dispose() {
			if (!held) return;
			popSurface(id);
			held = false;
		}
	};
}
