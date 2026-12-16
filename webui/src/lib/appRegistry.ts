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
 * R2 scope: the four R1 pages plus `/files` (multi-instance, C2) and `/apps` (the
 * app centre, now a thin adapter around `AppsView`). R2.1 adds the media
 * surfaces — `/photos`, `/downloads` and `/vms` — each a thin adapter around one
 * view. VMs registers only because its consoles load `@xterm/xterm` and
 * `@novnc/novnc` on demand: a module-scope import of either package breaks the
 * Node test suite the moment the registry (and every desktop test with it)
 * imports this file. `/settings` is still out: it is a 4,000+ line page with its
 * own overlays and deep-link reads, and windowing it is a later phase rather
 * than something to half-wire here.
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
import AppsPage from '../routes/apps/+page.svelte';
import BackupsPage from '../routes/backups/+page.svelte';
import DownloadsPage from '../routes/downloads/+page.svelte';
import FilesPage from '../routes/files/+page.svelte';
import FilesystemsPage from '../routes/filesystems/+page.svelte';
import LogsPage from '../routes/logs/+page.svelte';
import PhotosPage from '../routes/photos/+page.svelte';
import VmsPage from '../routes/vms/+page.svelte';
import SettingsPage from '../routes/settings/+page.svelte';
import UsersPage from '../routes/users/+page.svelte';
import SharingPage from '../routes/sharing/+page.svelte';
import DisksPage from '../routes/disks/+page.svelte';
import TerminalPage from '../routes/terminal/+page.svelte';
import { i18n } from './i18n/i18n.svelte';
import type { AppInitial } from './components/desktop/context';
import {
	flattenNavigation,
	navIconForPageId,
	resolveNavigation,
	type NavIcon,
	type NavigationContext
} from './navigation';
import { canOpenPage, pageIdForPath, type PageId } from './permissions';

/**
 * Pages a window may host. Every member is a real `PageId` (asserted in
 * `appRegistry.test.ts`, so this cannot drift into a component path).
 */
export type DesktopPageId = Extract<
	PageId,
	'dashboard' | 'filesystems' | 'alerts' | 'logs' | 'files' | 'apps' | 'backups' | 'photos' | 'downloads' | 'vms' | 'settings' | 'users' | 'sharing' | 'disks' | 'terminal'
>;

/**
 * How many instances of an app may exist at once (DESKTOP.md R2 C2).
 *
 *   `'single'`  re-opening focuses the existing window (a second Dashboard would
 *               be the same read-only overview twice).
 *   `'multi'`   every open creates a NEW instance. `/files` is the case that
 *               forces this: two directory windows side by side is the feature,
 *               and it is only safe because each window carries its own `initial`
 *               (`ctx.initial.path`) instead of reading `window.location.search`.
 */
export type InstancePolicy = 'single' | 'multi';

export interface DesktopPageEntry {
	/** The page's `PageId` — the ONLY key that may open a window. */
	pageId: DesktopPageId;
	/** The existing route component, hosted directly. Never an iframe. */
	component: Component;
	/** Catalog key for the icon/window label. Reuses `nav.*`: no second copy. */
	titleKey: string;
	/** Icon from the navigation table (`navIconForPageId`), not a second list. */
	icon: NavIcon;
	/** C2: required from R2 on. `multi` = one window per open. */
	instances: InstancePolicy;
}

/** C2's name for the registry entry. */
export type DesktopApp = DesktopPageEntry;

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
	dashboard: withNavIcon({
		pageId: 'dashboard',
		component: DashboardPage,
		titleKey: 'nav.dashboard',
		instances: 'single'
	}),
	filesystems: withNavIcon({
		pageId: 'filesystems',
		component: FilesystemsPage,
		titleKey: 'nav.filesystems',
		instances: 'single'
	}),
	// C2: `/files` is the one multi-instance app — each window keeps its own
	// directory in `initial.path`, so opening it again is a new window rather than
	// a focus of the first one.
	files: withNavIcon({
		pageId: 'files',
		component: FilesPage,
		titleKey: 'nav.files',
		instances: 'multi'
	}),
	alerts: withNavIcon({
		pageId: 'alerts',
		component: AlertsPage,
		titleKey: 'nav.alerts',
		instances: 'single'
	}),
	// The app centre joined the window set in R2: its route is now a thin adapter
	// around `AppsView` (C4), so it runs unchanged as a route and as a window. It
	// is `single` — two copies of the installed-app catalogue would just disagree
	// about which drawer is open.
	apps: withNavIcon({
		pageId: 'apps',
		component: AppsPage,
		titleKey: 'nav.apps',
		instances: 'single'
	}),
	// R2.1-05: the backup centre is a thin adapter around `BackupsView` (C4). `single`
	// because the view owns live restore panels and job polling: two copies would show
	// the same engine jobs twice.
	backups: withNavIcon({
		pageId: 'backups',
		component: BackupsPage,
		titleKey: 'nav.backups',
		instances: 'single'
	}),
	logs: withNavIcon({ pageId: 'logs', component: LogsPage, titleKey: 'nav.logs', instances: 'single' }),
	// R2.1: the media surfaces. Each route is now a thin adapter around ONE view
	// (`PhotosView`, then `DownloadsView` / `VmsView` as they land), so the route
	// and the window cannot drift apart. All of them are `single`: none has a
	// per-instance parameter today — Photos scans one root per instance but
	// nothing selects that root from outside the view, Downloads has no view of a
	// single task, and the VM console is a drawer over the list, not a second
	// window. A second instance would therefore be the same surface twice, with
	// independent selections and independent polling (`single` focuses the
	// existing window instead, C2).
	photos: withNavIcon({
		pageId: 'photos',
		component: PhotosPage,
		titleKey: 'nav.photos',
		instances: 'single'
	}),
	// Downloads joined in the same batch, for the same reason: its route is a
	// thin adapter around `DownloadsView`, whose poll timer now obeys C8 through
	// the host's `active` flag. `single` — the queue is one list, and a second
	// window would only show the same transfers with its own poll timer.
	downloads: withNavIcon({
		pageId: 'downloads',
		component: DownloadsPage,
		titleKey: 'nav.downloads',
		instances: 'single'
	}),
	// KVM-gated in `PAGE_POLICY`: the window gate re-checks `canOpenPage` with the
	// capability fact, so a host without /dev/kvm cannot open it (§4.1). `single` —
	// the console and the device panel are drawers over ONE list; a second window
	// would be the same list with its own console.
	vms: withNavIcon({
		pageId: 'vms',
		component: VmsPage,
		titleKey: 'nav.vms',
		instances: 'single'
	})
,
	// v3.3 (R142): high-frequency management pages joined the windowable registry.
	settings: withNavIcon({ pageId: 'settings', component: SettingsPage, titleKey: 'nav.settings', instances: 'single' }),
	users: withNavIcon({ pageId: 'users', component: UsersPage, titleKey: 'nav.users', instances: 'single' }),
	sharing: withNavIcon({ pageId: 'sharing', component: SharingPage, titleKey: 'nav.sharing', instances: 'single' }),
	disks: withNavIcon({ pageId: 'disks', component: DisksPage, titleKey: 'nav.disks', instances: 'single' }),
	// v3.3 (R143): terminal now lazily imports xterm, so it can be windowed too.
	terminal: withNavIcon({ pageId: 'terminal', component: TerminalPage, titleKey: 'nav.terminal', instances: 'single' }),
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

/** C2's instance policy for an app. There is no default: every entry declares one. */
export function appInstances(pageId: DesktopPageId): InstancePolicy {
	return desktopPageEntry(pageId).instances;
}

/**
 * The title a window shows.
 *
 * An explicit override wins (a view may set it through `ctx.setTitle`), otherwise
 * the page's catalog name. A multi-instance window is DISAMBIGUATED by its own
 * parameters: `/files` windows are labelled with the directory they were opened
 * for, because three buttons reading "Files" in a taskbar are not usable. This is
 * display-only — the parameters themselves come from `initial`, never from the
 * URL (C4).
 *
 * Structural parameter (not a `DesktopWindow`) so this module stays free of
 * `desktop.svelte.ts` — that file imports the registry, and the dependency runs
 * one way only.
 */
export function windowTitle(win: {
	pageId: DesktopPageId;
	title?: string;
	initial?: AppInitial;
}): string {
	if (win.title) return win.title;
	const base = desktopPageTitle(win.pageId);
	const path = win.initial?.path;
	return path ? `${base} — ${path}` : base;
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
/**
 * v3 (R73): the DSM 8-domain navigation grouping is not the dock order.
 * The dock's starter order stays the one designed in R1 — dashboard,
 * filesystems, files, photos, downloads, backups, alerts, vms, apps, logs —
 * independent of where the Main Menu files each page. Items not listed here
 * fall back to the role-filtered navigation order after it.
 */
const DOCK_PREFERENCE: readonly string[] = [
	'dashboard',
	'filesystems',
	'files',
	'photos',
	'downloads',
	'backups',
	'alerts',
	'vms',
	'apps',
	'logs'
];

export function deriveDockItems(context: NavigationContext): DockItem[] {
	const capabilities = { kvmAvailable: context.kvmAvailable };
	const items = flattenNavigation(resolveNavigation(context)).flatMap((item, order): (DockItem & { order: number })[] => {
		const pageId = pageIdForPath(item.href);
		if (!isDesktopPageId(pageId)) return [];
		if (!canOpenDesktopPage(context.role, pageId, capabilities)) return [];
		return [{ pageId, href: item.href, label: item.label, icon: item.icon, order }];
	});
	const rank = (item: DockItem & { order: number }): number => {
		const preferred = DOCK_PREFERENCE.indexOf(item.pageId);
		return preferred >= 0 ? preferred : DOCK_PREFERENCE.length + item.order;
	};
	return items
		.sort((left, right) => rank(left) - rank(right))
		.map(({ order: _order, ...item }) => item);
}

/**
 * The launcher lists exactly what the dock lists — one derivation, so the two
 * cannot disagree — and the shell's link out to `/menu` (the full grouped page
 * list) is what covers every page R1 cannot window yet.
 */
export function deriveLauncherItems(context: NavigationContext): DockItem[] {
	return deriveDockItems(context);
}
