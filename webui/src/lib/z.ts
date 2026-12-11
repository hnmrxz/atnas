/**
 * The z-index scale, as class strings.
 *
 * The tokens themselves live in `src/app.css` (`--z-base` … `--z-toast`); this
 * module is the only place allowed to spell a stacking utility. A component
 * writes `class="fixed {Z.overlay} …"` and gets the layer by name, so no file
 * outside this one contains a number that another layer can out-rank by
 * accident.
 *
 * Why not `z-50` in the component: Tailwind emits z utilities in source order
 * at the same specificity, and two arbitrary `z-[…]` values in different files
 * have no declared relationship at all — the defect DESKTOP.md §4.4 calls out.
 * The custom properties make the ordering inspectable (`--z-overlay: 50`) and
 * testable without a browser, and the ratchet in
 * `lib/design-system.ratchet.test.ts` fails a new raw `z-<number>`.
 *
 * Tailwind v4 scans `.ts` sources, so the `z-[var(--z-…)]` literals below are
 * what generates the CSS; `Z.<layer>` is therefore a real utility class, not a
 * string that only happens to look like one.
 *
 * Paint order (bottom → top): base, window, dock, popover, overlay, palette,
 * toast. The overview and the reasons for the values are in `src/app.css`.
 */

export const Z = {
	/** In-flow page content. The default layer; explicit only when it matters. */
	base: 'z-[var(--z-base)]',
	/** A desktop window (R1). Above the base, below every piece of shell chrome. */
	window: 'z-[var(--z-window)]',
	/** Dock / taskbar / the fixed sidebar. Above windows, below modal overlays. */
	dock: 'z-[var(--z-dock)]',
	/** Menus, popovers and context menus. Above the dock. */
	popover: 'z-[var(--z-popover)]',
	/** Modal overlays and blocking backdrops. Above the shell's popovers. */
	overlay: 'z-[var(--z-overlay)]',
	/** The command palette: the topmost modal surface. */
	palette: 'z-[var(--z-palette)]',
	/** Toasts: above everything. */
	toast: 'z-[var(--z-toast)]'
} as const;

export type ZLayer = keyof typeof Z;

/** The layers in paint order, bottom to top — the order `src/app.css` declares. */
export const Z_ORDER: readonly ZLayer[] = [
	'base',
	'window',
	'dock',
	'popover',
	'overlay',
	'palette',
	'toast'
];
