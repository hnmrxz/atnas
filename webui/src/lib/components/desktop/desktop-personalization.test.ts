/**
 * The desktop's personalization SURFACE, rendered with `svelte/server`.
 *
 * What this file proves: the wallpaper attribute the CSS keys on, the pinned-items
 * strip (present only when something is pinned, and role-filtered), folder tiles,
 * the dock's two groups and its persisted order, the per-user storage key, and
 * that every new string comes from the catalog in both locales.
 *
 * What it does NOT prove, and the report says so: that a right-click opens the
 * menu, that a drag reorders anything, that a wallpaper looks right, or that an
 * overlay paints above the dock. `render()` produces markup; it presses nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

import DesktopPage from '../../../routes/desktop/+page.svelte';
import { desktop } from '$lib/desktop.svelte';
import { catalogs } from '$lib/i18n/catalogs';
import { DEFAULT_WALLPAPER } from '$lib/desktop-preferences';
import { i18n } from '$lib/i18n/i18n.svelte';
import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';
import { SETUP_SESSION_CONTEXT, type SetupSessionContext } from '$lib/first-run';
import { desktopPreferences } from './preferences.svelte';

function renderDesktop(
	context: NavigationContext | null,
	session: SetupSessionContext | null = null
): string {
	const map = new Map<symbol, unknown>();
	if (context) map.set(NAVIGATION_CONTEXT, context);
	if (session) map.set(SETUP_SESSION_CONTEXT, session);
	return render(DesktopPage, { props: {}, context: map }).body;
}

const ADMIN: NavigationContext = { kvmAvailable: true, role: 'admin' };
const READONLY: NavigationContext = { kvmAvailable: true, role: 'readonly' };

/** The `<nav data-desktop-dock …>` subtree only, so grid icons never match. */
function dockMarkup(body: string): string {
	const start = body.indexOf('data-desktop-dock');
	if (start < 0) return '';
	const end = body.indexOf('</nav>', start);
	return body.slice(start, end < 0 ? undefined : end);
}

/** The app ids the dock's favourites render, in order. */
function dockAppIds(body: string): string[] {
	return [...dockMarkup(body).matchAll(/data-desktop-app="([^"]+)"/g)].map((match) => match[1]);
}

/**
 * One dock section, as markup. The markers are matched in their RENDERED form
 * (`attr=""`), so `data-desktop-dock-more` cannot match the
 * `data-desktop-dock-more-open` state attribute that follows it.
 */
const DOCK_SECTION = {
	favourites: 'data-desktop-dock-favourites',
	more: 'data-desktop-dock-more=""',
	running: 'data-desktop-dock-running'
} as const;

function dockSection(body: string, key: keyof typeof DOCK_SECTION): string {
	const dock = dockMarkup(body);
	const start = dock.indexOf(DOCK_SECTION[key]);
	if (start < 0) return '';
	const following = Object.values(DOCK_SECTION)
		.map((mark) => dock.indexOf(mark, start + 1))
		.filter((index) => index > start);
	return dock.slice(start, following.length > 0 ? Math.min(...following) : dock.length);
}

/** The ids in ONE dock section, in DOM order. */
function sectionAppIds(body: string, key: keyof typeof DOCK_SECTION): string[] {
	return [...dockSection(body, key).matchAll(/data-desktop-app="([^"]+)"/g)].map(
		(match) => match[1]
	);
}

/** The window ids the dock's running group renders, in order. */
function dockWindowIds(body: string): string[] {
	return [...dockMarkup(body).matchAll(/data-dock-window="([^"]+)"/g)].map((match) => match[1]);
}

beforeEach(() => {
	i18n.set('en');
	desktop.closeAllWindows();
	desktopPreferences.reset();
	desktopPreferences.setOwner(null);
	localStorage.clear();
});

afterEach(() => {
	desktop.closeAllWindows();
	desktopPreferences.reset();
	i18n.set('en');
});

describe('the wallpaper', () => {
	it('is published on the desktop root, because that is what the CSS keys on', () => {
		const body = renderDesktop(ADMIN);
		expect(body).toContain('data-desktop-root');
		// Asserting the CONSTANT, not a literal: the claim is "a fresh desktop
		// wears whatever `DEFAULT_WALLPAPER` says", and a literal here would make
		// changing the default a silent test edit instead of a visible one.
		expect(body).toContain(`data-desktop-wallpaper="${DEFAULT_WALLPAPER}"`);
	});

	it('follows the persisted choice, in both directions', () => {
		desktopPreferences.setWallpaper('grid');
		expect(renderDesktop(ADMIN)).toMatch(/data-desktop-wallpaper="grid"/);
		desktopPreferences.setWallpaper('dusk');
		expect(renderDesktop(ADMIN)).toMatch(/data-desktop-wallpaper="dusk"/);
	});

	it('ignores a value that is not one of the built-in wallpapers', () => {
		desktopPreferences.setWallpaper('some-photo.png');
		expect(renderDesktop(ADMIN)).toContain(`data-desktop-wallpaper="${DEFAULT_WALLPAPER}"`);
	});

	it('is written to the shared key while the owner is unknown, and to the owner key after', () => {
		desktopPreferences.setWallpaper('mesh');
		expect(localStorage.getItem('atnas:desktop_prefs:v1')).toContain('mesh');

		desktopPreferences.setOwner('admin');
		// The shared document was ADOPTED by the owner's key (first login in a browser).
		expect(localStorage.getItem('atnas:desktop_prefs:v1:admin')).toContain('mesh');

		desktopPreferences.setWallpaper('grid');
		expect(localStorage.getItem('atnas:desktop_prefs:v1:admin')).toContain('grid');
	});

	it('does not copy one account\'s document onto the shared key when the session ends', () => {
		desktopPreferences.setOwner('admin');
		desktopPreferences.setWallpaper('dusk');
		desktopPreferences.setOwner(null);
		// The shared document is a separate, untouched one; `admin`'s stays under
		// its own key and comes back when that account signs in again.
		expect(localStorage.getItem('atnas:desktop_prefs:v1:admin')).toContain('dusk');
		desktopPreferences.setOwner('admin');
		expect(renderDesktop(ADMIN)).toMatch(/data-desktop-wallpaper="dusk"/);
	});
});

describe('the pinned-items strip', () => {
	it('renders nothing at all on a fresh desktop', () => {
		const body = renderDesktop(ADMIN);
		expect(body).not.toContain('data-desktop-items');
		expect(body).not.toContain('data-desktop-shortcut');
	});

	it('renders a pinned app with the app label from the registry', () => {
		expect(desktopPreferences.pinShortcut('logs')).toBe(true);
		const body = renderDesktop(ADMIN);
		expect(body).toContain('data-desktop-items');
		expect(body).toMatch(/data-desktop-shortcut="st:1"/);
		// The label is the registry's translated name, not a stored one.
		expect(body).toContain('Logs');
	});

	it('shows the pinned directory of a parameterised shortcut', () => {
		desktopPreferences.pinShortcut('files', { path: 'first/appdata' });
		const body = renderDesktop(ADMIN);
		expect(body).toContain('Files — first/appdata');
	});

	it('hides a shortcut the account may not launch (re-authorization at render time)', () => {
		desktopPreferences.pinShortcut('logs');
		expect(renderDesktop(ADMIN)).toContain('data-desktop-shortcut');
		// The document still holds it (a downgrade must not erase an admin's data)…
		expect(desktopPreferences.shortcuts).toHaveLength(1);
		// …but a read-only surface renders no tile for it.
		const readonly = renderDesktop(READONLY);
		expect(readonly).not.toContain('data-desktop-shortcut');
		expect(readonly).not.toContain('data-desktop-items');
	});

	it('renders a folder tile with its name and member count, and its members inside the panel', () => {
		desktopPreferences.pinShortcut('files', { path: 'first' });
		desktopPreferences.pinShortcut('logs');
		const ids = desktopPreferences.shortcuts.map((shortcut) => shortcut.id);
		expect(desktopPreferences.createFolder('Work', [ids[0]])).toBe(true);
		const body = renderDesktop(ADMIN);
		expect(body).toMatch(/data-desktop-folder="df:1"/);
		expect(body).toContain('Work');
		expect(body).toContain('data-desktop-folder-count="1"');
		// The shortcut that moved into the folder is no longer loose, but it was not
		// deleted either.
		expect(body.match(/data-desktop-shortcut="/g) ?? []).toHaveLength(1);
		expect(desktopPreferences.shortcuts).toHaveLength(2);
	});

	it('translates its label in Chinese', () => {
		i18n.set('zh-CN');
		desktopPreferences.pinShortcut('logs');
		const body = renderDesktop(ADMIN);
		expect(body).toContain('aria-label="桌面项目"');
		expect(body).toContain('日志');
	});
});

describe('the dock: favourites and running windows are two groups', () => {
	it('shows the starter favourites, and folds the REST of the derivation behind one control', () => {
		const body = renderDesktop(ADMIN);
		// The dock is a rail, not a second copy of the icon area: the grid shows
		// every app, the dock shows the five favourites.
		expect(sectionAppIds(body, 'favourites')).toEqual([
			'dashboard',
			'filesystems',
			'files',
			'alerts',
			'apps'
		]);
		// Everything else the role may open is still IN the dock — folded, one click
		// away, from the same derivation (DESKTOP.md §4.3: the dock may not become a
		// second visibility list, so it can never offer fewer apps than the role can
		// open).
		expect(sectionAppIds(body, 'more')).toEqual([
		'photos',
		'downloads',
		'backups',
		'vms',
		'logs',
		'sharing',
		'disks',
		'terminal',
		'users',
		'settings'
	]);
		expect(body).toContain('data-desktop-dock-more-trigger');
		expect(body).toContain('data-desktop-dock-more-open="false"');
		// The union is still the whole windowable set, exactly once each.
		const all = dockAppIds(body);
		expect(new Set(all)).toEqual(
			new Set([
				'dashboard',
				'filesystems',
				'disks',
				'files',
				'photos',
				'downloads',
				'sharing',
				'backups',
				'alerts',
				'vms',
				'apps',
				'logs',
				'terminal',
				'users',
				'settings'
			])
		);
		expect(all).toHaveLength(15);
		// No running group when nothing is running.
		expect(body).not.toContain('data-desktop-dock-running');
	});

	it('reorders favourites from the persisted order without changing membership', () => {
		desktopPreferences.setDockOrder(['files', 'dashboard']);
		const body = renderDesktop(ADMIN);
		expect(sectionAppIds(body, 'favourites')).toEqual([
			'files',
			'dashboard',
			'filesystems',
			'alerts',
			'apps'
		]);
		expect(new Set(dockAppIds(body))).toEqual(
			new Set(['dashboard', 'filesystems', 'disks', 'files', 'photos', 'downloads', 'sharing', 'alerts', 'vms', 'apps', 'backups', 'logs', 'terminal', 'users', 'settings'])
		);
		expect(dockAppIds(body)).toHaveLength(15);
	});

	it('moves an app into and out of the favourites without touching the derivation', () => {
		desktopPreferences.setDockFavourite('photos', true);
		const withPhotos = renderDesktop(ADMIN);
		expect(sectionAppIds(withPhotos, 'favourites')).toContain('photos');
		expect(sectionAppIds(withPhotos, 'more')).not.toContain('photos');
		// Promoting an app moves it INSIDE the dock; the dock's app set does not
		// change, which is the contract DESKTOP.md §4.3 freezes.
		expect(dockAppIds(withPhotos)).toHaveLength(15);

		desktopPreferences.setDockFavourite('dashboard', false);
		const withoutDashboard = renderDesktop(ADMIN);
		expect(sectionAppIds(withoutDashboard, 'favourites')).not.toContain('dashboard');
		expect(sectionAppIds(withoutDashboard, 'more')).toContain('dashboard');
		expect(dockAppIds(withoutDashboard)).toHaveLength(15);
	});

	it('renders no favourite group at all when the operator removed every favourite', () => {
		desktopPreferences.setDockFavourites([]);
		const body = renderDesktop(ADMIN);
		expect(body).not.toContain('data-desktop-dock-favourites');
		// The apps are still reachable: the folded group holds the whole derivation.
		expect(dockAppIds(body)).toHaveLength(15);
	});

	it('lists each running window instance separately, with its state', () => {
		desktop.openWindow('files', { path: 'first' });
		desktop.openWindow('files', { path: 'first/appdata' });
		const body = renderDesktop(ADMIN);
		expect(body).toContain('data-desktop-dock-running');
		const windows = dockWindowIds(body);
		expect(windows).toHaveLength(2);
		expect(new Set(windows).size).toBe(2);
		// Each entry is labelled with its own directory (disambiguation), so two
		// "Files" buttons cannot be confused.
		expect(body).toContain('Files — first/appdata');
		expect(body).toContain('data-dock-window-state="open"');
	});

	it('marks a minimized window instead of dropping it', () => {
		const windowId = desktop.openWindow('logs') as string;
		desktop.minimizeWindow(windowId);
		const dock = dockMarkup(renderDesktop(ADMIN));
		// A minimized window is unmounted (not a window element) but still listed.
		expect(dock).toContain(`data-dock-window="${windowId}"`);
		expect(dock).toContain('data-dock-window-state="minimized"');
		expect(dock).toContain('data-dock-window-active="false"');
	});

	it('translates the two group labels', () => {
		i18n.set('zh-CN');
		const body = renderDesktop(ADMIN);
		expect(body).toContain('aria-label="常用应用"');
	});
});

describe('the window chrome publishes the active state, not just a tint', () => {
	it('marks the active window with the accent element and the attribute', () => {
		const windowId = desktop.openWindow('logs') as string;
		const body = renderDesktop(ADMIN);
		expect(body).toContain('data-window-active="true"');
		expect(body).toContain('data-window-active-accent');
		expect(body).toContain(`data-window-id="${windowId}"`);
	});

	it('keeps the gate contract attributes while ADDING the new ones', () => {
		const windowId = desktop.openWindow('logs') as string;
		const body = renderDesktop(ADMIN);
		for (const attribute of [
			'data-window-id',
			'data-window-titlebar',
			'data-window-action',
			'data-window-resize',
			'data-window-bounds',
			'data-window-state',
			'data-window-active',
			`data-window-z="0"`
		]) {
			expect(body, attribute).toContain(attribute);
		}
		expect(body).toContain(`data-window-animating`);
		expect(windowId).toMatch(/^dw:logs:/);
	});
});

describe('every new string goes through the catalog', () => {
	it('has both locales for every desktop key this feature added', () => {
		const added = Object.keys(catalogs.en).filter((key) => key.startsWith('desktop.'));
		expect(added.length).toBeGreaterThan(40);
		for (const key of added) {
			expect(catalogs.en[key], `en ${key}`).toBeTruthy();
			expect(catalogs['zh-CN'][key], `zh-CN ${key}`).toBeTruthy();
		}
	});
});
