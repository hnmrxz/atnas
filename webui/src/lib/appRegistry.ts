/**
 * The desktop shell's application registry — the whitelist and the gate.
 *
 * DESKTOP.md §4.1 (BLOCKER) says two things, and this file is both of them:
 *
 *   1. A window host must decide at MOUNT time, with `canOpenPage(role, pageId,
 *      caps)`, whether the page may open. It must NOT derive the id from a
 *      component path.
 *   2. `pageId` must be a WHITELIST, and an unknown/empty role must DENY. (The
 *      existing shell gate in `+layout.svelte` fails open when the role is
 *      empty, which is acceptable there because the login screen renders
 *      instead; a window has no such backstop — nothing unmounts it when the
 *      session goes away other than `registerSessionReset`.)
 *
 * So: no page can be opened by constructing a component or a URL. The only way
 * in is a `DesktopPageId` that is a key of `APPS`, passed through
 * `canOpenDesktopPage()`, which is false for anything else — an unknown id, an
 * empty role, the `user` role, or a page this role's policy refuses.
 *
 * R1 scope: four small, overlay-free pages. `/files`, `/apps` and `/settings`
 * are 4,000+ line pages with their own overlays and deep-link reads
 * (`window.location.search`) — windowing them is R2 (DESKTOP.md §4.6), so they
 * are deliberately absent here rather than half-wired.
 *
 * Authorization note: `permissions.ts` gained `canOpenPage()` (DESKTOP.md R0)
 * while this file was being written, so the gate calls it directly instead of
 * rebuilding it from `canSeePageWithCapabilities()`. That is the intended
 * direction: one fail-closed predicate for "may this page be MOUNTED", shared by
 * the shell's route gate and every window host, so the two cannot disagree.
 * `canOpenPage` denies an unknown/empty role, a role the policy refuses, a page
 * id that is not in `PAGE_POLICY`, and a capability-gated page with no proven
 * capability.
 */

import type { Component } from 'svelte';
import DashboardPage from '../routes/+page.svelte';
import AlertsPage from '../routes/alerts/+page.svelte';
import FilesystemsPage from '../routes/filesystems/+page.svelte';
import LogsPage from '../routes/logs/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import {
	flattenNavigation,
	navIconForPageId,
	resolveNavigation,
	type NavIcon,
	type NavigationContext
} from './navigation';
import { canOpenPage, pageIdForPath, type PageId } from './permissions';

/**
 * Pages a window may host in R1. Every member is a real `PageId` (asserted in
 * `appRegistry.test.ts`, so this cannot drift into a component path).
 */
export type DesktopPageId = Extract<PageId, 'dashboard' | 'filesystems' | 'alerts' | 'logs'>;

export interface DesktopPageEntry {
	/** The page's `PageId` — the ONLY key that may open a window. */
	pageId: DesktopPageId;
	/** The existing route component, hosted directly. Never an iframe. */
	component: Component;
	/** Catalog key for the icon/window label. Reuses `nav.*`: no second copy. */
	titleKey: string;
	/** Icon from the navigation table (`navIconForPageId`), not a second list. */
	icon: NavIcon;
}

type DesktopPageDefinition = Omit<DesktopPageEntry, 'icon'>;

/**
 * Attach the icon from the navigation table at module load.
 *
 * Failing loudly beats falling back to a placeholder: an app whose page has no
 * navigation row would otherwise grow the second icon list DESKTOP.md §4.3
 * (BLOCKER) forbids — the dock, the icon grid and the window chrome all use the
 * navigation's own icon for that page.
 */
function withNavIcon(entry: DesktopPageDefinition): DesktopPageEntry {
	const icon = navIconForPageId(entry.pageId);
	if (!icon) throw new Error(`desktop app "${entry.pageId}" has no navigation icon`);
	return { ...entry, icon };
}

/** The whitelist. If it is not a key here, it cannot be opened. */
const APPS: Record<DesktopPageId, DesktopPageEntry> = {
	dashboard: withNavIcon({ pageId: 'dashboard', component: DashboardPage, titleKey: 'nav.dashboard' }),
	filesystems: withNavIcon({
		pageId: 'filesystems',
		component: FilesystemsPage,
		titleKey: 'nav.filesystems'
	}),
	alerts: withNavIcon({ pageId: 'alerts', component: AlertsPage, titleKey: 'nav.alerts' }),
	logs: withNavIcon({ pageId: 'logs', component: LogsPage, titleKey: 'nav.logs' })
};

/** Every registered page id, in registration order. */
export const DESKTOP_PAGE_IDS = Object.keys(APPS) as DesktopPageId[];

/**
 * Is this value a registered desktop app?
 *
 * Deliberately takes `unknown`: ids arrive from persisted storage and from the
 * `?app=` query parameter, i.e. from input a caller does not control. The
 * `Object.hasOwn` check is the point — inherited keys (`toString`, `__proto__`)
 * must not pass.
 */
export function isDesktopPageId(value: unknown): value is DesktopPageId {
	return typeof value === 'string' && Object.hasOwn(APPS, value);
}

/** The registry entry for a page that is known to be registered. */
export function desktopPageEntry(pageId: DesktopPageId): DesktopPageEntry {
	return APPS[pageId];
}

/** Localized title for a window, an icon or a taskbar button (both locales). */
export function desktopPageTitle(pageId: DesktopPageId): string {
	return i18n.t(desktopPageEntry(pageId).titleKey);
}

/**
 * The title a window shows: an explicit override when the opener supplied one,
 * otherwise the page's catalog name.
 *
 * Structural parameter (not a `DesktopWindow`) so this module stays free of
 * `desktop.svelte.ts` — that file imports the registry, and the dependency runs
 * one way only.
 */
export function windowTitle(win: { pageId: DesktopPageId; title?: string }): string {
	return win.title ?? desktopPageTitle(win.pageId);
}

/**
 * The one authorization entry point for a window.
 *
 * `role` is `string | null | undefined` on purpose: the answer for an unknown
 * role, an empty string, `null` and `undefined` is FALSE, and that is asserted
 * as a truth table in `appRegistry.test.ts`. The page id is re-checked here even
 * though TypeScript already narrows it at most call sites, because the persisted
 * window set and the `?app=` parameter bypass types by construction.
 */
export function canOpenDesktopPage(
	role: string | null | undefined,
	pageId: unknown,
	capabilities: { kvmAvailable: boolean } = { kvmAvailable: false }
): boolean {
	if (!isDesktopPageId(pageId)) return false;
	// `canOpenPage`'s capability argument is `{ kvm }` and it is fail-closed: no
	// capability data means a KVM-gated page is refused. None of the R1 apps is
	// KVM-gated, but passing the fact through keeps the two gates identical.
	return canOpenPage(role, pageId, { kvm: capabilities.kvmAvailable });
}

/** A page as the desktop draws it: dock entry, desktop icon and launcher row. */
export interface DockItem {
	pageId: DesktopPageId;
	href: string;
	/** Already-localized label, taken from `resolveNavigation()`. */
	label: string;
	icon: NavIcon;
}

/**
 * Dock / icon-grid / launcher items, DERIVED from the shell's own navigation.
 *
 * DESKTOP.md §4.3 (BLOCKER): the dock must not become a second source of
 * visibility. So this walks `resolveNavigation(context)` — the same call the
 * sidebar, the launcher and the command palette make — and keeps only entries
 * that are (a) a route the navigation already shows and (b) a registered app
 * this role may actually open.
 *
 * The second filter is not redundant. `resolveNavigation()` fails OPEN on a
 * missing role (`isVisible` returns true), which is fine for a sidebar behind a
 * login screen but not for a window host, so `canOpenDesktopPage()` closes that
 * hole here: with no role, the dock is empty.
 */
export function deriveDockItems(context: NavigationContext): DockItem[] {
	const capabilities = { kvmAvailable: context.kvmAvailable };
	return flattenNavigation(resolveNavigation(context)).flatMap((item): DockItem[] => {
		const pageId = pageIdForPath(item.href);
		if (!isDesktopPageId(pageId)) return [];
		if (!canOpenDesktopPage(context.role, pageId, capabilities)) return [];
		return [{ pageId, href: item.href, label: item.label, icon: item.icon }];
	});
}

/**
 * The launcher lists exactly what the dock lists — one derivation, so the two
 * cannot disagree — and the shell's link out to `/menu` (the full grouped page
 * list) is what covers every page R1 cannot window yet.
 */
export function deriveLauncherItems(context: NavigationContext): DockItem[] {
	return deriveDockItems(context);
}
