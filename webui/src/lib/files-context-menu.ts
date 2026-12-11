/**
 * Context-menu rules for the Files page.
 *
 * A right-click menu is easy to draw and hard to get right: which entries exist
 * for a *folder* versus a *zip* versus a *selection of three*, and what to do
 * when the current tree is read-only. Those decisions live here, as data, so
 * they can be asserted without a DOM — the component only renders the rows and
 * the page only executes the chosen id.
 *
 * Two kinds of "not available", kept deliberately distinct:
 *
 *   - **Omitted** when the action cannot mean anything for this target. A
 *     directory has nothing to extract; "Open" has no single subject when three
 *     rows are selected. Listing it greyed out would be noise on every single
 *     right-click.
 *   - **Disabled with a reason** when the action does apply to the target but
 *     this session or this folder refuses it — renaming inside a snapshot, for
 *     instance. The entry keeps its place so the menu does not change shape
 *     between folders, and the reason is rendered next to it, so the operator
 *     learns *why* instead of watching an action do nothing.
 *
 * A disabled entry is `aria-disabled`, never the native `disabled` attribute:
 * a menu item that cannot be focused cannot be read, and the reason is the
 * whole point of keeping it. Every rendered entry therefore stays in the
 * keyboard rotation, which is why the focus arithmetic below counts all of
 * them.
 */

import { nextMenuIndex, type MenuNavKey } from './menu-nav';

export type FileMenuActionId =
	| 'open'
	| 'download'
	| 'properties'
	| 'rename'
	| 'batchRename'
	| 'copy'
	| 'move'
	| 'compress'
	| 'extract'
	| 'share'
	| 'permissions'
	| 'delete';

/** What a single row is, as far as the menu cares. */
export interface MenuEntryFacts {
	isDir: boolean;
	isZip: boolean;
}

/** The rows the menu would act on. `single` is null unless exactly one is selected. */
export interface MenuTarget {
	count: number;
	single: MenuEntryFacts | null;
}

export interface MenuView {
	target: MenuTarget;
	/** At `/fs` the rows are filesystems; the page offers no row actions there. */
	atRoot: boolean;
	/** An external drive: mounted read-only, and shares of it are not offered. */
	external: boolean;
	/** A snapshot tree: read-only, but its files can still be shared. */
	snapshot: boolean;
	/** The session may mint guest share links (admin/operator, unscoped). */
	canShare: boolean;
}

export interface ContextMenuItem {
	id: FileMenuActionId;
	labelKey: string;
	/** False means the entry renders `aria-disabled` and refuses activation. */
	enabled: boolean;
	/** Translated reason rendered next to a disabled entry; never on an enabled one. */
	reasonKey?: string;
}

/** One reason key covers every mutation a read-only tree refuses. */
export const MENU_READ_ONLY_REASON = 'files.menu.readOnly';

/**
 * The entries for one right-click, in render order.
 *
 * Order is by proximity to the target: what opens it, what copies it out, what
 * changes it, and the destructive entry last where it cannot be hit by muscle
 * memory aimed at "Rename".
 */
export function contextMenuItems(view: MenuView): ContextMenuItem[] {
	const { target, atRoot, external, snapshot, canShare } = view;
	// No target, no menu. This is what the page relies on for "no menu on empty
	// space": its rows are the only thing that ever builds a target, and an
	// empty one produces nothing at all rather than a menu of file actions with
	// nothing to act on.
	if (target.count <= 0) return [];
	const single = target.count === 1 ? target.single : null;
	const readOnly = external || snapshot;

	// At the filesystem root every row is a storage root. The page shows no
	// row actions there (they are refused by the engine, which protects
	// filesystem and subvolume roots), so the menu offers only what the row
	// name still does.
	if (atRoot) {
		return single && single.isDir ? [{ id: 'open', labelKey: 'files.open', enabled: true }] : [];
	}

	const items: ContextMenuItem[] = [];
	/** Push a mutating entry, disabled with the read-only reason where it applies. */
	const mutating = (id: FileMenuActionId, labelKey: string) => {
		items.push(
			readOnly
				? { id, labelKey, enabled: false, reasonKey: MENU_READ_ONLY_REASON }
				: { id, labelKey, enabled: true }
		);
	};

	if (single) items.push({ id: 'open', labelKey: 'files.open', enabled: true });
	// Download reads the bytes, so it is offered wherever the row is.
	if (single && !single.isDir) items.push({ id: 'download', labelKey: 'files.download', enabled: true });

	// Properties is a READ: it inspects the entry (name, path, kind, size, mtime,
	// and the POSIX mode/owner the stat endpoint reports) in a drawer. It is
	// enabled in a read-only tree for the same reason Open is, and it sits here —
	// next to Open/Download, above the mutating entries and above the permissions
	// EDITOR — because "what is this?" comes before "change it". The editor keeps
	// its own entry (`files.perm.action`) below.
	if (single) items.push({ id: 'properties', labelKey: 'files.properties.action', enabled: true });

	if (single) mutating('rename', 'files.rename');
	if (target.count > 1) mutating('batchRename', 'files.batchRename.action');

	// Copy always reads its source; only Move relocates it. Both write at the
	// destination, which the picker validates, so neither is read-only gated
	// beyond the source tree: copying *out of* a snapshot is the whole point of
	// the snapshot banner.
	items.push({ id: 'copy', labelKey: 'files.copyTo', enabled: true });
	mutating('move', 'files.moveTo');

	mutating('compress', 'files.archive.action');
	// A directory has nothing to extract, and a non-zip file is not an archive:
	// omitted rather than shown disabled, because the entry would be wrong, not
	// merely refused.
	if (single && !single.isDir && single.isZip) mutating('extract', 'files.extract.action');

	// Sharing a snapshot file is allowed (it is a read); an external drive is
	// not offered at all, matching the page's own row action.
	if (single && canShare && !external) {
		items.push({ id: 'share', labelKey: 'files.share.action', enabled: true });
	}

	if (single) mutating('permissions', 'files.perm.action');

	mutating('delete', 'common.delete');

	return items;
}

/** The ids a click or Enter would actually run, in order. */
export function enabledMenuIds(items: readonly ContextMenuItem[]): FileMenuActionId[] {
	return items.filter((item) => item.enabled).map((item) => item.id);
}

/**
 * Index of the entry that should receive focus after a navigation key.
 *
 * Every *rendered* entry counts, disabled ones included: they stay focusable
 * (see the file header) so their reason can be read. The arithmetic itself is
 * the shell's `nextMenuIndex`, reused rather than reimplemented — one menu-key
 * model for the whole application.
 */
export function nextMenuFocusIndex(
	current: number,
	items: readonly ContextMenuItem[],
	key: MenuNavKey
): number {
	return nextMenuIndex(current, items.length, key);
}

/**
 * Which rows a right-click acts on.
 *
 * The standard rule, spelled out because it is the part users notice when it is
 * wrong: right-clicking a row *inside* the current selection keeps the whole
 * selection and acts on all of it; right-clicking a row *outside* the selection
 * replaces the selection with just that row. Anything else (merging, or always
 * acting on the single row) makes multi-select feel like it forgot what you
 * did.
 */
export function resolveContextSelection(
	clicked: string,
	selected: ReadonlySet<string>
): { names: string[]; replaceSelection: boolean } {
	if (selected.has(clicked)) return { names: [...selected], replaceSelection: false };
	return { names: [clicked], replaceSelection: true };
}

/**
 * Whether a `contextmenu` event should open our menu.
 *
 * Long-press on a touch screen also fires `contextmenu`. The mobile layout has
 * its own bottom action bar for selection actions, and a long-press that
 * competes with text selection and drag-to-move is worse than no menu, so touch
 * keeps the browser's native behaviour. Firefox omits `pointerType`; a
 * right-click there is a mouse, so only an explicit `'touch'` is skipped.
 */
export function shouldOpenContextMenu(event: { pointerType?: string }): boolean {
	return event.pointerType !== 'touch';
}

/** The two keyboard ways to ask for a row's context menu (WAI-ARIA APG). */
export function isContextMenuKey(key: string, shiftKey: boolean): boolean {
	return key === 'ContextMenu' || (shiftKey && key === 'F10');
}

/** Rendered width/height of the panel, so placement needs no measurement pass. */
export const MENU_WIDTH = 240;
/** One `h-8` (32px) entry. */
export const MENU_ITEM_HEIGHT = 32;
/** The panel's own vertical padding (`py-1`). */
export const MENU_PADDING = 8;

export function menuHeight(itemCount: number): number {
	return itemCount * MENU_ITEM_HEIGHT + MENU_PADDING;
}

export interface MenuPlacementInput {
	x: number;
	y: number;
	width: number;
	height: number;
	viewportWidth: number;
	viewportHeight: number;
	/** Gap kept from each viewport edge. */
	margin?: number;
}

/**
 * Keep the panel inside the viewport.
 *
 * A context menu opened 12px from the bottom-right corner must open up and to
 * the left of the pointer, not past the edge where its destructive entry is
 * unreachable. Deterministic rather than measured: the panel has a fixed width
 * and its height is a function of the item count, so this can be tested
 * without a layout engine.
 */
export function clampMenuPosition(input: MenuPlacementInput): { left: number; top: number } {
	const margin = input.margin ?? 8;
	// `Math.max` after `Math.min` handles a viewport smaller than the panel:
	// it pins to the top/left margin rather than off-screen.
	const left = Math.max(
		margin,
		Math.min(input.x, input.viewportWidth - input.width - margin)
	);
	const top = Math.max(
		margin,
		Math.min(input.y, input.viewportHeight - input.height - margin)
	);
	return { left, top };
}
