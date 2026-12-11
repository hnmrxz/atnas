import type { Component } from 'svelte';

/**
 * One entry of a unified context menu.
 *
 * ## Why `enabled` and not the HTML `disabled` attribute
 *
 * The Files menu learned this the hard way and this type carries the lesson: a
 * native `disabled` control is skipped by the keyboard and by the screen reader
 * *exactly when it has something to say*. A context-menu entry that is refused
 * because the share is still pending, or because the volume is not mounted, must
 * stay focusable so the operator can hear — and read — why. So the entry is
 * `aria-disabled="true"` (the primitive's `disabled` prop, which emits
 * `aria-disabled` + `data-disabled`, not the attribute that removes it from the
 * interaction model) and `reasonKey` is rendered inline next to the label.
 *
 * Nothing here is a string: `labelKey` / `reasonKey` are i18n keys, resolved at
 * render time so the menu follows a locale switch while it is open.
 */
export interface ContextMenuEntry {
	/** Stable id handed back to `onPick`. */
	id: string;
	/** i18n key of the visible label. */
	labelKey: string;
	/** i18n key of the reason this entry is unavailable; shown inline. */
	reasonKey?: string;
	/** Omitted or `true` = available. */
	enabled?: boolean;
	/** Optional leading icon (a lucide-svelte component). */
	icon?: Component;
	/** Draw the entry in the destructive colour (delete, stop, remove). */
	danger?: boolean;
}

/** What `ContextMenu` calls when the operator picks an entry. */
export type ContextMenuPick = (id: string) => void;
