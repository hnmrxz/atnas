/**
 * Command-palette logic: what it lists, what a query matches, how the active
 * row moves, and when a keypress is allowed to open it at all.
 *
 * Why this is a separate module: the palette's component can only be checked
 * structurally in this test setup (no DOM, no layout engine), but the four
 * decisions below are ordinary pure functions and are tested for real in
 * `command-palette.test.ts`. Same split as `lib/menu-nav.ts` for the shell's
 * `role="menu"` popovers.
 *
 * Gating is NOT re-implemented here. The palette lists exactly what
 * `resolveNavigation()` returned, so `lib/permissions.ts` remains the single
 * authority for which role may open which page — a standard user's palette can
 * therefore only ever contain the files portal, and VMs disappear when the host
 * has no `/dev/kvm`.
 */

import { catalogs } from './i18n/catalogs';
import { nextMenuIndex, type MenuNavKey } from './menu-nav';
import {
	isNavGroup,
	navGroupLabel,
	navLabel,
	type NavEntry,
	type NavItem
} from './navigation';

/** One selectable page in the palette. */
export interface PaletteItem {
	/** Nav id (`files`, `settings`, …), also used to build the option's DOM id. */
	id: string;
	href: string;
	/** Label in the locale that was active when the list was built. */
	label: string;
	/** Owning nav group, translated, for the right-hand hint. */
	groupLabel?: string;
	/**
	 * Every locale's label for this page plus the English source label.
	 * Filtering runs over all of them, so a Chinese operator typing 文件 and an
	 * English one typing "files" both find /files without switching the UI
	 * language first.
	 */
	labels: string[];
	/** English search keywords already declared on the nav item. */
	keywords: string[];
}

/**
 * Flatten the (already permission-filtered) navigation into palette entries.
 *
 * Pass `resolveNavigation(context)` straight in: this function adds nothing to
 * the visibility rules and cannot widen them.
 */
export function paletteItems(entries: readonly NavEntry[]): PaletteItem[] {
	const out: PaletteItem[] = [];
	for (const entry of entries) {
		if (isNavGroup(entry)) {
			const groupLabel = navGroupLabel(entry);
			for (const child of entry.children) out.push(toPaletteItem(child, groupLabel));
		} else {
			out.push(toPaletteItem(entry));
		}
	}
	return out;
}

function toPaletteItem(item: NavItem, groupLabel?: string): PaletteItem {
	const key = `nav.${item.id}`;
	const labels = new Set<string>();
	for (const candidate of [navLabel(item), item.label, catalogs.en[key], catalogs['zh-CN'][key]]) {
		if (typeof candidate === 'string' && candidate.trim() !== '') labels.add(candidate);
	}
	return {
		id: item.id,
		href: item.href,
		label: navLabel(item),
		groupLabel,
		labels: [...labels],
		keywords: item.keywords
	};
}

/**
 * Filter and rank the palette list for `query`.
 *
 * An empty query keeps the navigation order (grouped, the way the sidebar
 * shows it). A non-empty query is matched case-insensitively against every
 * locale's label, then the English keyword list, then the href. Ranking puts
 * a prefix hit on the current-locale label first so typing "f" offers Files
 * ahead of Firewall, while a keyword-only hit ("nftables") still finds the
 * page. Ties keep their original order (`Array#sort` is stable), so results
 * never shuffle between keystrokes that do not change the set.
 */
export function filterPaletteItems(items: readonly PaletteItem[], query: string): PaletteItem[] {
	const normalized = query.trim().toLowerCase();
	if (normalized === '') return [...items];

	const scored: { item: PaletteItem; score: number }[] = [];
	for (const item of items) {
		const score = matchScore(item, normalized);
		if (score !== null) scored.push({ item, score });
	}
	scored.sort((a, b) => a.score - b.score);
	return scored.map((entry) => entry.item);
}

/** 0 = current-label prefix, 1 = other-locale prefix, 2 = label substring,
 *  3 = keyword, 4 = href; null = no match. */
function matchScore(item: PaletteItem, query: string): number | null {
	const current = item.label.toLowerCase();
	const labels = item.labels.map((label) => label.toLowerCase());

	if (current.startsWith(query)) return 0;
	if (labels.some((label) => label.startsWith(query))) return 1;
	if (labels.some((label) => label.includes(query))) return 2;
	if (item.keywords.some((keyword) => keyword.toLowerCase().includes(query))) return 3;
	if (item.href.toLowerCase().includes(query)) return 4;
	return null;
}

/**
 * Keep the active row inside a list that just shrank (the operator typed a
 * narrower query), so Enter can never activate a row that is no longer shown.
 */
export function clampPaletteIndex(index: number, count: number): number {
	if (count <= 0) return 0;
	if (!Number.isFinite(index) || index < 0) return 0;
	return Math.min(Math.floor(index), count - 1);
}

/**
 * Index of the row that should become active after `key`.
 *
 * The arithmetic is the shell's existing, already-tested `nextMenuIndex`
 * (ArrowUp/ArrowDown wrap, Home/End jump) — reused rather than copied — with
 * the active index clamped to the *current* filtered result set first.
 */
export function nextPaletteIndex(current: number, count: number, key: MenuNavKey): number {
	return nextMenuIndex(clampPaletteIndex(current, count), count, key);
}

/** The palette's own keys; anything else is left to the browser. */
export type PaletteIntent = 'toggle' | 'open' | 'shortcuts' | 'close';

/**
 * One row of the shortcut list.
 *
 * `chords` is a list of alternatives, each chord a list of keys pressed
 * together, so "↑ or ↓" is never rendered as "↑ + ↓". Key *names* are not
 * prose and are not translated; `labelKey` is a catalog key in both locales.
 */
export interface ShortcutRow {
	labelKey: string;
	chords: string[][];
}

/**
 * The shortcut list shown inside the palette.
 *
 * Deliberately short and complete: every binding the app claims is documented
 * here (there are no hidden global shortcuts), and none of them is destructive
 * — the only key that *does* something is Enter, and it navigates to a page.
 * Restart / shut down / format / delete live behind the top-bar menus and
 * explicit confirmation dialogs, never behind a chord.
 */
export const PALETTE_SHORTCUTS: ShortcutRow[] = [
	{ chords: [['Ctrl/⌘', 'K']], labelKey: 'palette.shortcut.palette' },
	{ chords: [['/']], labelKey: 'palette.shortcut.quickOpen' },
	{ chords: [['?'], ['Ctrl/⌘', '/']], labelKey: 'palette.shortcut.help' },
	{ chords: [['↑'], ['↓']], labelKey: 'palette.shortcut.move' },
	{ chords: [['Home'], ['End']], labelKey: 'palette.shortcut.jump' },
	{ chords: [['Enter']], labelKey: 'palette.shortcut.activate' },
	{ chords: [['Esc']], labelKey: 'palette.shortcut.close' }
];

/** The subset of `KeyboardEvent` the decision depends on (pure, testable). */
export interface KeyDescriptor {
	key: string;
	ctrlKey?: boolean;
	metaKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
	/** An IME composition session owns this key (Chinese/Japanese input). */
	isComposing?: boolean;
	/** Focus sits in a text-entry control — see `isEditableTarget`. */
	typingInField?: boolean;
	/** The palette is already open. */
	open?: boolean;
}

/**
 * Decide what a keydown means for the palette, or null when the palette must
 * keep its hands off it.
 *
 * Decisions worth stating:
 *
 * - **Ctrl+K / Cmd+K toggles from anywhere, including inside a text field.**
 *   That is the palette's own toggle, not a page shortcut, so the
 *   "never hijack typing" rule does not apply to it — a user halfway through
 *   filling a form should still be able to jump to another page. Ctrl+Shift+K
 *   is *not* taken: Chrome and Firefox open the console with it.
 * - **`/` and `?` are only taken when focus is not in a text field**, so that
 *   typing a path, a shell command or a search term never opens an overlay.
 * - **Nothing else is intercepted.** The predicate matches exactly four keys
 *   (k, /, ?, Escape), so no browser-reserved combination (Ctrl+R/T/W/L/S/F,
 *   Cmd+Q, F5, …) can be swallowed by construction — we cannot need a deny-list
 *   because we never claim a key we did not name.
 * - **AltGr is not Ctrl.** On Windows and some Linux layouts AltGr arrives as
 *   Ctrl+Alt, so every Ctrl combination also requires `!altKey`.
 * - **An IME composition wins.** While composing, keys belong to the input
 *   method; taking them would corrupt Chinese/Japanese entry.
 * - **Escape only acts when the palette is open**, so it is never stolen from a
 *   dialog, a menu or the page.
 */
export function paletteIntent(descriptor: KeyDescriptor): PaletteIntent | null {
	if (descriptor.isComposing) return null;

	const primary = descriptor.ctrlKey === true || descriptor.metaKey === true;
	const noAlt = descriptor.altKey !== true;
	const noShift = descriptor.shiftKey !== true;
	const plain = !primary && noAlt;

	if (descriptor.key === 'Escape') return descriptor.open ? 'close' : null;
	if (primary && noAlt && noShift && (descriptor.key === 'k' || descriptor.key === 'K')) {
		return 'toggle';
	}
	if (descriptor.typingInField) return null;
	if (primary && noAlt && noShift && descriptor.key === '/') return 'shortcuts';
	if (plain && descriptor.key === '/') return 'open';
	if (plain && descriptor.key === '?') return 'shortcuts';
	return null;
}

/** Anything with these members is treated as a text-entry control. */
export interface EditableTargetLike {
	tagName?: string;
	getAttribute?: (name: string) => string | null;
	isContentEditable?: boolean;
}

const TEXT_ENTRY_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Is the keydown target somewhere the user is typing?
 *
 * Deliberately literal: any text-entry element counts (an `input` element of
 * any type, a textarea, a select, a contenteditable region), not just the
 * textual input types. A focused checkbox is not a text field, but the cost of
 * guessing wrong in that direction (a palette flashing open over a form) is
 * worse than `/` being unavailable while a checkbox has focus — and Ctrl+K
 * works there regardless.
 */
export function isEditableTarget(target: EditableTargetLike | null | undefined): boolean {
	if (!target) return false;
	const tag = (target.tagName ?? '').toUpperCase();
	if (TEXT_ENTRY_TAGS.has(tag)) return true;
	if (target.isContentEditable === true) return true;
	const editable = target.getAttribute?.('contenteditable');
	return editable !== null && editable !== undefined && editable !== 'false';
}
