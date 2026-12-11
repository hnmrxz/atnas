/**
 * Shortcut presentation helpers, shared by the desktop-items strip and the
 * folder panel.
 *
 * They live here rather than in the components because the same shortcut is
 * rendered in two places (loose on the desktop, and inside a folder panel) and
 * two copies of "what is this tile called" is how a tile's label and its
 * accessible name drift apart. Nothing here touches the DOM: it is a name, an
 * icon and a parameter, all derived from the document plus the registry.
 */

import { Pin } from '@lucide/svelte';
import type { Component } from 'svelte';
import { desktopPageTitle, isDesktopPageId, type DockItem } from '$lib/appRegistry';
import type { DesktopShortcut } from '$lib/desktop-preferences';

/**
 * The parameter a shortcut pins, if any (a directory, a file, an app, a template).
 *
 * This is what makes a shortcut a different thing from an app tile: the Files app
 * tile opens Files; a Files shortcut opens the directory it was pinned from.
 */
export function shortcutDetail(shortcut: DesktopShortcut): string | null {
	const initial = shortcut.initial;
	return initial.path ?? initial.file ?? initial.app ?? initial.template ?? null;
}

/** The tile's visible label AND its accessible name: one string, no aria-label. */
export function shortcutLabel(shortcut: DesktopShortcut): string {
	const base = isDesktopPageId(shortcut.appId)
		? desktopPageTitle(shortcut.appId)
		: shortcut.appId;
	const detail = shortcutDetail(shortcut);
	return detail ? `${base} — ${detail}` : base;
}

/** The app's own navigation icon; `Pin` only for something the registry lost. */
export function shortcutIcon(shortcut: DesktopShortcut, items: readonly DockItem[]): Component {
	return items.find((item) => item.pageId === shortcut.appId)?.icon ?? Pin;
}

/**
 * May this shortcut be rendered at all?
 *
 * Two independent checks, both required: the app id must be in the registry
 * (a hand-edited document cannot invent a page) and the live role must be able to
 * open it (a persisted admin shortcut must not become a read-only control).
 */
export function shortcutIsAvailable(
	shortcut: DesktopShortcut,
	items: readonly DockItem[],
	canOpen: (pageId: string) => boolean
): boolean {
	if (!isDesktopPageId(shortcut.appId)) return false;
	if (!items.some((item) => item.pageId === shortcut.appId)) return false;
	return canOpen(shortcut.appId);
}
