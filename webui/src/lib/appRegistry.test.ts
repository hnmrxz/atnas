/**
 * The application registry: the whitelist, the role gate, and the derivation the
 * dock/icon-grid/launcher all share.
 *
 * This is DESKTOP.md §4.1 + §4.3 as tests. Everything here is a pure function, so
 * it is real proof (not a structural guard) — but it proves the MODEL: which ids
 * may be opened and by whom. What a browser gate still has to prove is that a
 * click on the rendered dock cannot reach a page the model refuses (the rendered
 * subset per role is asserted from the server render in
 * `components/desktop/desktop-shell.test.ts`).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// `$lib/appRegistry` imports the real route components (windows host the pages,
// they do not copy them) and the route adapters import SvelteKit's virtual
// modules, which only exist inside a SvelteKit build.
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://atnas.test/desktop'), params: {}, data: {} }
}));

import {
	appInstances,
	canOpenDesktopPage,
	DESKTOP_PAGE_IDS,
	deriveDockItems,
	deriveLauncherItems,
	desktopPageEntry,
	desktopPageTitle,
	isDesktopPageId,
	windowTitle,
	type DesktopPageId
} from './appRegistry';
import { i18n } from './i18n/i18n.svelte';
import {
	flattenNavigation,
	navIconForPageId,
	resolveNavigation,
	type NavigationContext
} from './navigation';
import {
	canOpenPage,
	canSeePageWithCapabilities,
	isManagementRole,
	PAGE_IDS
} from './permissions';

beforeEach(() => {
	i18n.set('en');
});

const KVM: NavigationContext = { kvmAvailable: true, role: 'admin' };

describe('the whitelist (DESKTOP.md §4.1)', () => {
	it('every registered id is a real PageId and a real route', () => {
		for (const pageId of DESKTOP_PAGE_IDS) {
			expect(PAGE_IDS as string[], pageId).toContain(pageId);
			expect(desktopPageEntry(pageId).pageId).toBe(pageId);
		}
	});

	it('only accepts ids the registry owns — inherited keys and paths do not pass', () => {
		for (const pageId of DESKTOP_PAGE_IDS) expect(isDesktopPageId(pageId)).toBe(true);
		for (const value of [
			undefined,
			null,
			42,
			{},
			[],
			'',
			'toString',
			'constructor',
			'__proto__',
			'/filesystems',
			'filesystems/+page.svelte',
			'../routes/+page.svelte',
			'storage'
		]) {
			expect(isDesktopPageId(value), `isDesktopPageId(${String(value)})`).toBe(false);
		}
	});

	it('an unregistered id cannot be opened, even by an admin', () => {
		// v3.3 (R142): settings/users/sharing/disks joined the windowable registry.
		// `storage` is still a REAL page that `canOpenPage` allows for an admin and
		// the registry is what refuses (not windowable). v3.3 (R143): terminal is in.
		expect(canOpenPage('admin', 'storage', { kvm: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'storage', { kvmAvailable: true })).toBe(false);
		expect(canOpenDesktopPage('admin', 'not-a-page', { kvmAvailable: true })).toBe(false);
		// ... while the R2 apps and the R142 additions are openable for an admin.
		expect(canOpenDesktopPage('admin', 'files', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'apps', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'settings', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'users', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'sharing', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'disks', { kvmAvailable: true })).toBe(true);
		// ... and the policy still gates the additions.
		expect(canOpenDesktopPage('readonly', 'users', { kvmAvailable: true })).toBe(false);
		expect(canOpenDesktopPage('readonly', 'settings', { kvmAvailable: true })).toBe(false);
		expect(canOpenDesktopPage('readonly', 'sharing', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('readonly', 'disks', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('admin', 'terminal', { kvmAvailable: true })).toBe(true);
		expect(canOpenDesktopPage('readonly', 'terminal', { kvmAvailable: true })).toBe(false);
	});
});

describe('authorization is fail-closed', () => {
	it('truth table: every registered id x every role, with and without KVM', () => {
		const roles: (string | null | undefined)[] = [
			'readonly',
			'operator',
			'admin',
			'user',
			'',
			'ADMIN',
			'owner',
			null,
			undefined
		];
		for (const pageId of DESKTOP_PAGE_IDS) {
			for (const role of roles) {
				// The registry must agree with the shell's own page gate for every
				// role it knows, and deny every role it does not.
				const expected =
					isManagementRole(role) &&
					canSeePageWithCapabilities(role, pageId, { kvmAvailable: true });
				expect(canOpenDesktopPage(role, pageId, { kvmAvailable: true }), `${pageId}/${String(role)}`)
					.toBe(expected);
			}
			// With no capability data the gate must still answer, and never open
			// something the policy refuses. `/vms` is KVM-gated, so no proven
			// capability means refused; every other registered page stays open.
			expect(canOpenDesktopPage('admin', pageId)).toBe(
				canSeePageWithCapabilities('admin', pageId, { kvmAvailable: false })
			);
		}
	});

	it('an unknown or empty role opens NOTHING (the shell gate fails open; this one does not)', () => {
		for (const role of [undefined, null, '', 'user', 'nobody']) {
			for (const pageId of DESKTOP_PAGE_IDS) {
				expect(canOpenDesktopPage(role, pageId, { kvmAvailable: true }), `${String(role)}/${pageId}`)
					.toBe(false);
			}
		}
	});

	it('a readonly session cannot open an admin-only page', () => {
		// /logs is admin-only in PAGE_POLICY. This is the exact hole §4.1 describes:
		// the shell gate only covers `{@render children()}`, and a window is not in it.
		expect(canOpenDesktopPage('readonly', 'logs', { kvmAvailable: true })).toBe(false);
		expect(canOpenDesktopPage('operator', 'logs', { kvmAvailable: true })).toBe(false);
		expect(canOpenDesktopPage('admin', 'logs', { kvmAvailable: true })).toBe(true);
		// ... while the read-only pages stay open for a read-only session.
		for (const pageId of ['dashboard', 'filesystems', 'alerts'] as const) {
			expect(canOpenDesktopPage('readonly', pageId, { kvmAvailable: true }), pageId).toBe(true);
		}
	});
});

describe('dock derivation is the navigation (DESKTOP.md §4.3)', () => {
	/**
	 * What the dock must equal: the shell's navigation, reduced to the pages that
	 * are registered apps. Written out independently of `deriveDockItems` so the
	 * assertion is not the implementation restated.
	 */
	function expectedItems(context: NavigationContext): string[] {
		// v3 (R73): the Main Menu is now grouped into the eight DSM domains, so the
		// navigation's flat order no longer equals the dock's designed starter order.
		// Membership still comes from the role/KVM-filtered navigation; the order is
		// the dock's own stable preference list (dashboard → filesystems → files →
		// photos → downloads → backups → alerts → vms → apps → logs).
		const starterOrder = [
			'/',
			'/filesystems',
			'/files',
			'/photos',
			'/downloads',
			'/backups',
			'/alerts',
			'/vms',
			'/apps',
			'/logs'
		];
		const fromNavigation = flattenNavigation(resolveNavigation(context))
			.filter((entry) => {
				const pageId = entry.href === '/' ? 'dashboard' : entry.href.slice(1);
				return (DESKTOP_PAGE_IDS as string[]).includes(pageId);
			})
			.map((entry) => entry.href);
		// v3.3 (R142): pages outside the starter preference sort AFTER it, in navigation
	// order — the same rank rule deriveDockItems uses.
	const rank = (href: string): number => {
		const preferred = starterOrder.indexOf(href);
		return preferred >= 0 ? preferred : starterOrder.length + fromNavigation.indexOf(href);
	};
	return fromNavigation.sort((left, right) => rank(left) - rank(right));
	}

	it('covers exactly the registered pages resolveNavigation() offers, in the dock starter order', () => {
		for (const role of ['admin', 'operator', 'readonly'] as const) {
			for (const kvmAvailable of [true, false]) {
				const context: NavigationContext = { kvmAvailable, role };
				expect(
					deriveDockItems(context).map((item) => item.href),
					`${role}/kvm=${kvmAvailable}`
				).toEqual(expectedItems(context));
			}
		}
	});

	it('shows exactly the registered pages an admin may open', () => {
		expect(deriveDockItems(KVM).map((item) => item.pageId)).toEqual([
		'dashboard',
		'filesystems',
		'files',
		'photos',
		'downloads',
		'backups',
		'alerts',
		'vms',
		'apps',
		'logs',
		'sharing',
		'disks',
		'terminal',
		'users',
		'settings'
	]);
	});

	it('drops the admin-only page from a readonly / operator dock', () => {
		for (const role of ['readonly', 'operator'] as const) {
			const items = deriveDockItems({ kvmAvailable: true, role });
			expect(items.map((item) => item.pageId)).toEqual([
				'dashboard',
				'filesystems',
				'files',
				'photos',
				'downloads',
				'backups',
				'alerts',
				'vms',
				'apps',
				'sharing',
				'disks'
			]);
			expect(items.some((item) => item.pageId === 'logs')).toBe(false);
			expect(items.some((item) => item.pageId === 'settings' || item.pageId === 'users')).toBe(false);
			expect(items.some((item) => item.pageId === 'disks' || item.pageId === 'sharing')).toBe(true);
		}
	});

	it('is EMPTY when the role is unknown, even though the navigation fails open', () => {
		// `resolveNavigation` deliberately shows everything to an unknown role
		// (the sidebar sits behind a login screen). The dock must not inherit that:
		// DESKTOP.md §4.1 — unknown role = deny.
		const open = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: null }));
		expect(open.length).toBeGreaterThan(5);
		expect(deriveDockItems({ kvmAvailable: true, role: null })).toEqual([]);
		expect(deriveDockItems({ kvmAvailable: true, role: undefined })).toEqual([]);
	});

	it('is empty for the standard-user role (the shell redirects it to /portal)', () => {
		expect(deriveDockItems({ kvmAvailable: true, role: 'user' })).toEqual([]);
	});

	it('labels and icons come from the navigation, never from a second table', () => {
		const nav = flattenNavigation(resolveNavigation(KVM));
		for (const item of deriveDockItems(KVM)) {
			const source = nav.find((entry) => entry.href === item.href);
			expect(source, `no nav entry for ${item.href}`).toBeTruthy();
			expect(item.label).toBe(source?.label);
			// Same icon OBJECT: the registry attaches `navIconForPageId(id)`, which
			// reads the navigation table.
			expect(item.icon).toBe(source?.icon);
			expect(desktopPageEntry(item.pageId).icon).toBe(source?.icon);
			expect(navIconForPageId(item.pageId)).toBe(source?.icon);
		}
	});

	it('the launcher lists the same set as the dock (one derivation)', () => {
		for (const role of ['admin', 'readonly', 'user', null] as const) {
			const context: NavigationContext = { kvmAvailable: true, role };
			expect(deriveLauncherItems(context).map((item) => item.pageId)).toEqual(
				deriveDockItems(context).map((item) => item.pageId)
			);
		}
	});

	it('titles are localized page names, so a window title matches its sidebar entry', () => {
		expect(desktopPageTitle('dashboard')).toBe('Dashboard');
		expect(desktopPageTitle('logs')).toBe('Logs');
		i18n.set('zh-CN');
		expect(desktopPageTitle('dashboard')).toBe('总览');
		expect(desktopPageTitle('logs')).toBe('日志');
		// An opener may override the title; without one the catalog name is used.
		expect(windowTitle({ pageId: 'logs' })).toBe('日志');
		expect(windowTitle({ pageId: 'logs', title: 'tank — journal' })).toBe('tank — journal');
	});

	it('a multi-instance window is labelled with its own directory (C2 display rule)', () => {
		expect(windowTitle({ pageId: 'files', initial: { path: 'first/appdata' } })).toBe(
			'Files — first/appdata'
		);
		// No parameters, no suffix: a single window is still just the page name.
		expect(windowTitle({ pageId: 'files', initial: {} })).toBe('Files');
		// An explicit title (ctx.setTitle) wins over the derived one.
		expect(
			windowTitle({ pageId: 'files', initial: { path: 'a' }, title: 'junk drawer' })
		).toBe('junk drawer');
	});

	it('instance policy: only /files is multi, everything else is single (C2)', () => {
		for (const pageId of DESKTOP_PAGE_IDS) {
			// Every entry declares a policy: there is no default to forget about.
			expect(['single', 'multi'], pageId).toContain(appInstances(pageId));
		}
		expect(appInstances('files')).toBe('multi');
		expect(DESKTOP_PAGE_IDS.filter((pageId) => appInstances(pageId) === 'multi')).toEqual(['files']);
	});

	it('a registered id is never a page the window may not host', () => {
		// Belt and braces: `canOpenDesktopPage` must never be true for an id the
		// type system cannot see (the SSR attribute, a persisted set).
		const cast = (value: string) => value as DesktopPageId;
		expect(canOpenDesktopPage('admin', cast('__proto__'))).toBe(false);
	});
});
