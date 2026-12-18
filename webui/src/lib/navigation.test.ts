import { beforeEach, describe, expect, test } from 'vitest';
import { i18n } from '$lib/i18n/i18n.svelte';

// Navigation labels are now locale-dependent, so a test that asserts English
// labels must pin the locale rather than inherit whatever another test file left
// in the singleton. Keep this the first hook so the whole file is English.
beforeEach(() => {
	i18n.set('en');
});
import {
	activeNavigationGroup,
	commonNavigation,
	currentNavigationItem,
	flattenNavigation,
	isNavGroup,
	LAUNCHER_NAV_ITEM,
	navIconForPageId,
	navigationForMode,
	resolveNavigation,
	searchNavigation
} from './navigation';

describe('navigation model', () => {
	test('preserves the full hierarchy and order', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		expect(entries.map((entry) => entry.label)).toEqual([
			'Dashboard', 'Desktop', 'Control Panel', 'Files & Media', 'Storage', 'Protection', 'Apps & Containers', 'Network & Connection', 'Compute & Virtualisation', 'Monitoring & Logs', 'System'
		]);
		const storage = entries.find((entry) => entry.id === 'storage');
		expect(storage && isNavGroup(storage) ? storage.children.map((item) => item.label) : [])
			.toEqual(['Filesystems', 'Subvolumes', 'Disks', 'Operations', 'Storage Analyzer']);
		expect(flattenNavigation(entries).map((entry) => entry.href)).toEqual([
			'/',
			'/desktop',
			'/control-panel',
			'/files', '/photos', '/downloads', '/sharing',
			'/filesystems', '/subvolumes', '/disks', '/operations', '/storage',
			'/backups', '/snapshots',
			'/apps', '/services',
			'/firewall', '/tls', '/ingress', '/vpn',
			'/vms', '/terminal',
			'/logs', '/scheduler', '/alerts',
			'/ups', '/hardware', '/update', '/users', '/settings'
		]);
	});

	test('uses unique stable IDs and routes', () => {
		const items = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' }));
		expect(new Set(items.map((entry) => entry.id)).size).toBe(items.length);
		expect(new Set(items.map((entry) => entry.href)).size).toBe(items.length);
	});

	test('gates VMs on KVM without changing Apps', () => {
		const withoutKvm = flattenNavigation(resolveNavigation({ kvmAvailable: false, role: 'admin' }));
		expect(withoutKvm.some((item) => item.href === '/vms')).toBe(false);
		expect(withoutKvm.some((item) => item.href === '/apps')).toBe(true);

		const withKvm = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' }));
		expect(withKvm.some((item) => item.href === '/vms')).toBe(true);
	});

	test('derives the existing Common menu order', () => {
		const common = commonNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' }));
		expect(common.map((item) => item.href)).toEqual([
			'/', '/filesystems', '/subvolumes', '/disks', '/files', '/apps', '/vms', '/backups', '/logs'
		]);
	});

	test('matches active items and their owning group', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		expect(currentNavigationItem('/subvolumes/details', entries).href).toBe('/subvolumes');
		expect(activeNavigationGroup('/subvolumes/details', entries)).toBe('storage');
		expect(activeNavigationGroup('/sharing', entries)).toBe('files-media');
		expect(currentNavigationItem('/menu', entries)).toBe(LAUNCHER_NAV_ITEM);
	});

	test('search uses item keywords and group labels', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		expect(searchNavigation(entries, 'copygc')).toEqual(new Set(['/operations']));
		expect(searchNavigation(entries, 'storage')).toEqual(new Set([
			'/filesystems', '/subvolumes', '/disks', '/operations', '/storage'
		]));
	});

	test('finds Disks by I/O scheduler terminology', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		// "scheduler" now names two things on purpose: the disk I/O scheduler and
		// the general task scheduler. The palette must offer both.
		expect(searchNavigation(entries, 'scheduler')).toEqual(new Set(['/disks', '/scheduler']));
		expect(searchNavigation(entries, 'elevator')).toEqual(new Set(['/disks']));
		// "cron" already belonged to /backups (profile schedules); the general
		// scheduler joins it.
		expect(searchNavigation(entries, 'cron')).toEqual(new Set(['/backups', '/scheduler']));
		expect(searchNavigation(entries, 'maintenance')).toEqual(new Set(['/scheduler']));
	});

	test('search cannot expose capability-gated entries', () => {
		const entries = resolveNavigation({ kvmAvailable: false, role: 'admin' });
		expect(searchNavigation(entries, 'virtual machine')).toEqual(new Set());
	});

	test('standard users cannot recover management links through any navigation mode', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'user' });
		expect(flattenNavigation(entries).map((item) => item.href)).toEqual(['/portal']);
		expect(flattenNavigation(navigationForMode(entries, 'full')).map((item) => item.href)).toEqual(['/portal']);
		expect(flattenNavigation(navigationForMode(entries, 'common')).map((item) => item.href)).toEqual([]);
		expect(searchNavigation(entries, 'filesystem')).toEqual(new Set());
		expect(searchNavigation(entries, 'access control')).toEqual(new Set());
		expect(currentNavigationItem('/menu', entries)).toBe(LAUNCHER_NAV_ITEM);
	});

	test('shows system logs only to admins', () => {
		for (const role of ['operator', 'readonly', 'user'] as const) {
			const items = flattenNavigation(resolveNavigation({ kvmAvailable: true, role }));
			expect(items.some((item) => item.href === '/logs')).toBe(false);
		}
		const adminItems = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' }));
		expect(adminItems.some((item) => item.href === '/logs')).toBe(true);
	});

	test('offers Photos directly after Files, with a translated label', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		const storage = entries.find((entry) => entry.id === 'files-media');
		const children = storage && isNavGroup(storage) ? storage.children : [];
		const photosAt = children.findIndex((item) => item.id === 'photos');

		expect(photosAt, 'Photos is not in the Files & Media group').toBeGreaterThan(-1);
		expect(children[photosAt].href).toBe('/photos');
		// Directly after Files: it is a read-only view of the same content.
		expect(children[photosAt - 1]?.id).toBe('files');
		// The label is translated (`nav.photos`), not the English source string.
		expect(children[photosAt].label).toBe('Photos');

		i18n.set('zh-CN');
		const zhPhotos = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' })).find(
			(item) => item.id === 'photos'
		);
		expect(zhPhotos?.label).toBe('照片');

		// Reachable from the command palette by the words people actually type.
		expect(searchNavigation(entries, 'gallery')).toEqual(new Set(['/photos']));
		expect(searchNavigation(entries, 'album')).toEqual(new Set(['/photos']));
		expect(searchNavigation(entries, 'photo')).toEqual(new Set(['/photos']));
	});

	test('offers Downloads after Photos, with a translated label', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'admin' });
		const storage = entries.find((entry) => entry.id === 'files-media');
		const children = storage && isNavGroup(storage) ? storage.children : [];
		const downloadsAt = children.findIndex((item) => item.id === 'downloads');

		expect(downloadsAt, 'Downloads is not in the Files & Media group').toBeGreaterThan(-1);
		expect(children[downloadsAt].href).toBe('/downloads');
		// It writes into a mounted filesystem, so it lives where Files lives.
		expect(children[downloadsAt - 1]?.id).toBe('photos');
		// The label is translated (`nav.downloads`), not the English source string.
		expect(children[downloadsAt].label).toBe('Downloads');

		i18n.set('zh-CN');
		const zhDownloads = flattenNavigation(
			resolveNavigation({ kvmAvailable: true, role: 'admin' })
		).find((item) => item.id === 'downloads');
		expect(zhDownloads?.label).toBe('下载');

		// Findable by "url", which appears only in this entry's keywords.
		expect(searchNavigation(entries, 'url')).toEqual(new Set(['/downloads']));
		expect(searchNavigation(entries, 'wget')).toEqual(new Set(['/downloads']));
	});

	// The desktop shell (DESKTOP.md R1) is a route, not a page policy: it sits
	// next to the dashboard because it is a second presentation of the same
	// pages. These two tests are the reason the entry exists in the shared data
	// rather than in a private table inside the desktop components.
	test('offers the desktop shell next to the dashboard, in both locales', () => {
		const entries = resolveNavigation({ kvmAvailable: true, role: 'operator' });
		const desktopEntry = entries.find((entry) => entry.id === 'desktop');
		expect(desktopEntry && !isNavGroup(desktopEntry) ? desktopEntry.href : null).toBe('/desktop');
		expect(desktopEntry?.label).toBe('Desktop');
		// Visible to every management role: the windows it hosts carry their own
		// gate, so the shell itself is not a restricted page.
		for (const role of ['admin', 'operator', 'readonly'] as const) {
			const items = flattenNavigation(resolveNavigation({ kvmAvailable: true, role }));
			expect(items.some((item) => item.href === '/desktop'), `desktop for ${role}`).toBe(true);
		}

		i18n.set('zh-CN');
		const zh = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' })).find(
			(item) => item.id === 'desktop'
		);
		expect(zh?.label).toBe('桌面');
	});

	test('navIconForPageId returns the navigation icon, so the desktop has no second icon list', () => {
		const items = flattenNavigation(resolveNavigation({ kvmAvailable: true, role: 'admin' }));
		for (const item of items) {
			expect(navIconForPageId(item.id), `no icon for ${item.id}`).toBe(item.icon);
		}
		// Pages that live in the top bar rather than the tree have no row.
		expect(navIconForPageId('welcome')).toBeNull();
		expect(navIconForPageId('not-a-page')).toBeNull();
	});
});
