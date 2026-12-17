import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'svelte/server';

// SvelteKit's `$app/*` modules only exist inside `vite dev`/`build`. The view
// imports `goto` (it links to /disks from the wizards), so the render test needs
// the router stubbed; nothing here navigates.
vi.mock('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	beforeNavigate: () => () => {}
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('http://localhost/filesystems'), params: {}, route: { id: null } }
}));
import StorageView from './components/storage/StorageView.svelte';
import RiskPreview from './components/storage/RiskPreview.svelte';
import { catalogs } from './i18n/catalogs';
import { i18n } from './i18n/i18n.svelte';
import {
	createStorageViewState,
	dependentLines,
	destroyRiskFacts,
	evacuateRiskFacts,
	formatRiskFacts,
	forgetRiskFacts,
	isStorageTab,
	pollingAllowed,
	poolCapacity,
	poolHealth,
	previewUsableBytes,
	removeRiskFacts,
	redundancyImpact,
	riskMessage,
	smartForDevice,
	storageOverview,
	storageTabFromUrl,
	topologyRows
} from './storage-view-state';
import type { BlockDevice, DiskHealth, Filesystem, FsDependents } from './types';

// The Storage view's pure half (DESKTOP.md R2.1-04, C4/C8).
//
// What this CAN prove in Node, with no DOM: the per-instance state is a factory
// (two mounts cannot share a tab or a drawer), the C8 polling predicate, the
// capacity/health/overview arithmetic, the topology join, and — the point of the
// phase — that every destructive action's risk preview NAMES what disappears and
// carries the exact token the operator must type.
//
// What it CANNOT prove: that the drawer opens, that the wizard is modal, that the
// typed value gates the button. Those need a browser (`ConfirmDangerousDialog`
// owns the match logic, `ui/drawer`/`ui/dialog` own the focus contract).

function device(overrides: Partial<BlockDevice> = {}): BlockDevice {
	return {
		path: '/dev/sdb',
		size_bytes: 4_000_000_000_000,
		dev_type: 'disk',
		mount_point: null,
		fs_type: null,
		partition_table_type: 'gpt',
		parent_path: null,
		in_use: true,
		rotational: true,
		device_class: 'hdd',
		media: 'hdd',
		media_source: 'smart',
		native_interface: 'sata',
		interface_source: 'smart',
		...overrides
	} as BlockDevice;
}

function pool(overrides: Partial<Filesystem> = {}): Filesystem {
	return {
		name: 'tank',
		uuid: '11111111-2222-3333-4444-555555555555',
		devices: [
			{ path: '/dev/sdb', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, member_index: 0 },
			{ path: '/dev/sdc', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, member_index: 1 }
		],
		mount_point: '/fs/tank',
		mounted: true,
		total_bytes: 8_000_000_000_000,
		used_bytes: 2_000_000_000_000,
		available_bytes: 6_000_000_000_000,
		options: {},
		...overrides
	} as Filesystem;
}

function dependents(overrides: Partial<FsDependents> = {}): FsDependents {
	return {
		filesystem: 'tank',
		mounted: true,
		subvolumes: ['data', 'photos'],
		apps_storage: false,
		apps: ['jellyfin'],
		vms: [],
		backup_jobs: [],
		nfs_shares: ['media'],
		smb_shares: [],
		iscsi_targets: [],
		nvmeof_subsystems: [],
		state_errors: [],
		...overrides
	};
}

function replicaOptions(data: number | null, metadata: number | null): Filesystem['options'] {
	return { data_replicas: data, metadata_replicas: metadata } as Filesystem['options'];
}

describe('storage tabs and URL contract', () => {
	it('accepts only the two tabs it has', () => {
		expect(isStorageTab('manage')).toBe(true);
		expect(isStorageTab('diagnostics')).toBe(true);
		expect(isStorageTab('other')).toBe(false);
		expect(isStorageTab(null)).toBe(false);
		expect(isStorageTab(7)).toBe(false);
	});

	it('honours the historical hash first and then ?tab=', () => {
		expect(storageTabFromUrl('', '#diagnostics')).toBe('diagnostics');
		expect(storageTabFromUrl('?tab=diagnostics', '')).toBe('diagnostics');
		expect(storageTabFromUrl('?tab=diagnostics', '#manage')).toBe('manage');
		expect(storageTabFromUrl('', '')).toBe('manage');
		// An unknown value must not become a third tab.
		expect(storageTabFromUrl('?tab=nonsense', '')).toBe('manage');
	});
});

describe('per-instance state (C4)', () => {
	it('is a factory: two mounts do not share a tab or a drawer', () => {
		const a = createStorageViewState({ tab: 'diagnostics', wizardOpen: true });
		const b = createStorageViewState();
		expect(a).not.toBe(b);
		expect(a.tab).toBe('diagnostics');
		expect(b.tab).toBe('manage');
		expect(a.wizardOpen).toBe(true);
		expect(b.wizardOpen).toBe(false);
		a.detailDevice = '/dev/sdb';
		expect(b.detailDevice).toBeNull();
		a.tab = 'manage';
		expect(b.tab).toBe('manage');
	});

	it('starts on Manage with no drawer and no wizard by default', () => {
		const fresh = createStorageViewState();
		expect(fresh).toMatchObject({ tab: 'manage', detailDevice: null, wizardOpen: false, expandPool: null });
	});
});

describe('the C8 polling gate', () => {
	it('runs only while active AND visible', () => {
		expect(pollingAllowed(true, false)).toBe(true);
		expect(pollingAllowed(true, true)).toBe(false);
		expect(pollingAllowed(false, false)).toBe(false);
		expect(pollingAllowed(false, true)).toBe(false);
	});

	it('treats a missing flag as "do not poll"', () => {
		expect(pollingAllowed(undefined as unknown as boolean, false)).toBe(false);
		expect(pollingAllowed(true, undefined as unknown as boolean)).toBe(false);
	});
});

describe('capacity and health', () => {
	it('prefers the kernel total and falls back to member hardware', () => {
		const devices = [
			device({ path: '/dev/sdb' }),
			device({ path: '/dev/sdc' })
		];
		const mounted = poolCapacity(pool(), devices);
		expect(mounted.usableBytes).toBe(8_000_000_000_000);
		expect(mounted.usedBytes).toBe(2_000_000_000_000);
		expect(mounted.usedPercent).toBe(25);

		// Unmounted: the kernel reports zeros, so the raw sum is what is left.
		const down = poolCapacity(
			pool({ mounted: false, total_bytes: 0, used_bytes: 0, available_bytes: 0 }),
			devices
		);
		expect(down.usableBytes).toBe(8_000_000_000_000);
		expect(down.rawBytes).toBe(8_000_000_000_000);
		expect(down.usedPercent).toBe(0);
	});

	it('calls a pool with a troubled member degraded even while mounted', () => {
		expect(poolHealth(pool())).toBe('online');
		const missing = pool({
			devices: [{ path: '/dev/sdb', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, missing: true }]
		});
		expect(poolHealth(missing)).toBe('degraded');
		expect(poolHealth(pool({ mounted: false }))).toBe('unmounted');
		expect(
			poolHealth(
				pool({
					mounted: false,
					last_mount_error: {
						reason: 'missing_device',
						attempted_at: 0,
						message: 'missing',
						missing_devices: [{ path: '/dev/sdb' }],
						raw: ''
					}
				})
			)
		).toBe('faulted');
	});

	it('summarises the inventory it was given and nothing else', () => {
		const summary = storageOverview(
			[pool(), pool({ name: 'cold', mounted: false, used_bytes: 0, available_bytes: 0 })],
			{ tank: { running: true } as never },
			[device({ path: '/dev/sdb' }), device({ path: '/dev/sdc' })]
		);
		expect(summary.pools).toBe(2);
		expect(summary.online).toBe(1);
		expect(summary.unmounted).toBe(1);
		expect(summary.scrubbing).toBe(1);
		expect(summary.usedBytes).toBe(2_000_000_000_000);
	});

	it('re-exports the create preview formula instead of re-deriving it', () => {
		const devices = [device(), device({ path: '/dev/sdc' })];
		// 2 x 4 TB mirror = half the raw capacity.
		const mirrored = previewUsableBytes(devices, 2, false);
		const single = previewUsableBytes(devices, 1, false);
		expect(mirrored).toBeGreaterThan(0);
		expect(mirrored).toBeLessThan(single);
	});
});

describe('topology join', () => {
	it('lists a member once, under its pool, and unassigned disks separately', () => {
		const rows = topologyRows(
			[pool()],
			[
				device({ path: '/dev/sdb' }),
				device({ path: '/dev/sdc' }),
				device({ path: '/dev/sdd', in_use: false, fs_type: null })
			],
			[]
		);
		expect(rows.map((row) => row.path)).toEqual(['/dev/sdb', '/dev/sdc', '/dev/sdd']);
		expect(rows[0].pool).toBe('tank');
		expect(rows[0].memberIndex).toBe(0);
		expect(rows[2].pool).toBeNull();
		expect(rows[2].role).toBe('other');
	});

	it('matches SMART entries reported by bare device name', () => {
		const health = [{ device: 'sdb', model: 'WD40', serial: 'SN1', health_passed: false, temperature_c: 41 } as DiskHealth];
		const rows = topologyRows([pool()], [device({ path: '/dev/sdb' })], health);
		expect(rows[0].health).toBe('failing');
		expect(rows[0].model).toBe('WD40');
		expect(rows[0].temperatureC).toBe(41);
		expect(smartForDevice(health, '/dev/sdb')?.serial).toBe('SN1');
		expect(smartForDevice(health, '/dev/sdz')).toBeUndefined();
	});
});

describe('risk previews name what disappears', () => {
	const t = (key: string, params?: Record<string, string | number>): string => {
		// A stand-in translator that echoes the key and every parameter, so the test
		// proves the DATA reached the sentence without depending on catalog prose.
		const values = params ? Object.values(params).join(' ') : '';
		return `[${key}] ${values}`.trim();
	};

	it('destroy: token is the pool name and the message names devices, capacity and dependents', () => {
		const facts = destroyRiskFacts(pool(), [device({ path: '/dev/sdb' }), device({ path: '/dev/sdc' })], dependents());
		expect(facts.kind).toBe('destroy');
		expect(facts.token).toBe('tank');
		expect(facts.devices).toHaveLength(2);
		expect(facts.subvolumes).toEqual(['data', 'photos']);
		expect(facts.serverGuarded).toBe(true);

		const message = riskMessage(facts, t);
		expect(message).toContain('[filesystems.riskDestroyIntro]');
		expect(message).toContain('tank');
		expect(message).toContain('/dev/sdb');
		expect(message).toContain('/dev/sdc');
		expect(message).toContain('data, photos');
		expect(message).toContain('jellyfin');
		expect(message).toContain('[filesystems.riskServerGuard]');
		expect(message).toContain('[filesystems.confirmTypeName]');
	});

	it('destroy without dependents still names the pool and its disks', () => {
		const message = riskMessage(destroyRiskFacts(pool(), [device({ path: '/dev/sdb' })]), t);
		expect(message).toContain('tank');
		expect(message).toContain('/dev/sdb');
		expect(message).not.toContain('[filesystems.riskSubvolumes]');
	});

	it('forget: token is the name and the message carries the UUID', () => {
		const facts = forgetRiskFacts('cold', 'u-1', ['/dev/sdd'], dependents({ subvolumes: [] }));
		expect(facts.token).toBe('cold');
		const message = riskMessage(facts, t);
		expect(message).toContain('cold');
		expect(message).toContain('u-1');
	});

	it('remove and evacuate: token is the DEVICE PATH, not the pool name', () => {
		const remove = removeRiskFacts(pool(), '/dev/sdc', [device({ path: '/dev/sdc' })]);
		expect(remove.kind).toBe('remove');
		expect(remove.token).toBe('/dev/sdc');
		expect(riskMessage(remove, t)).toContain('/dev/sdc');

		const forced = removeRiskFacts(pool(), '/dev/sdc', [], { force: true });
		expect(forced.kind).toBe('force-remove');
		expect(riskMessage(forced, t)).toContain('[filesystems.riskForceRemoveIntro]');

		const evacuate = evacuateRiskFacts(pool(), '/dev/sdc', [device({ path: '/dev/sdc' })]);
		expect(evacuate.kind).toBe('evacuate');
		expect(evacuate.token).toBe('/dev/sdc');
		expect(riskMessage(evacuate, t)).toContain('[filesystems.riskEvacuateIntro]');
	});

	it('format: names every partition that the erase destroys', () => {
		const facts = formatRiskFacts(
			'first',
			[device({ path: '/dev/sdb', model: 'WD40' })],
			[
				{
					path: '/dev/sdb',
					identity: {},
					partition_table_type: 'gpt',
					fs_type: null,
					children: [
						['/dev/sdb1', {}, 'ext4'],
						['/dev/sdb2', {}, null]
					]
				}
			]
		);
		expect(facts.token).toBe('first');
		expect(facts.children).toEqual(['/dev/sdb1 (ext4)', '/dev/sdb2']);
		expect(facts.serverGuarded).toBe(true);
		const message = riskMessage(facts, t);
		expect(message).toContain('/dev/sdb1 (ext4)');
		expect(message).toContain('WD40');
	});

	it('collapses the engine dependents into readable lines', () => {
		expect(dependentLines(dependents())).toEqual([
			'subvolumes: data, photos',
			'apps: jellyfin',
			'nfs_shares: media'
		]);
		expect(dependentLines(null)).toEqual([]);
	});

	it('estimates fault tolerance before removing a member from reported replica targets', () => {
		const poolWithThree = pool({
			devices: [
				...pool().devices,
				{ path: '/dev/sdd', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, member_index: 2 }
			],
			options: replicaOptions(2, 2)
		});
		const impact = redundancyImpact(poolWithThree, '/dev/sdc');
		expect(impact).toMatchObject({
			status: 'degraded',
			requiredReplicas: 2,
			healthyBefore: 3,
			healthyAfter: 2,
			toleranceBefore: 1,
			toleranceAfter: 0
		});
		expect(removeRiskFacts(poolWithThree, '/dev/sdc').redundancy).toEqual(impact);
		expect(evacuateRiskFacts(poolWithThree, '/dev/sdc').redundancy).toEqual(impact);
	});

	it('flags an at-risk removal when remaining healthy members fall below the replica target', () => {
		const target = pool({ options: replicaOptions(2, 1) });
		expect(redundancyImpact(target, '/dev/sdc')).toMatchObject({
			status: 'at-risk',
			requiredReplicas: 2,
			healthyBefore: 2,
			healthyAfter: 1,
			toleranceBefore: 0,
			toleranceAfter: 0
		});
	});

	it('does not count missing or failed members as healthy and stays unknown without targets', () => {
		const degraded = pool({
			devices: [
				...pool().devices,
				{ path: '/dev/sdd', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, member_index: 2, missing: true },
				{ path: '/dev/sde', label: null, durability: 1, state: 'failed', data_allowed: null, has_data: null, discard: null, member_index: 3 }
			],
			options: replicaOptions(2, 2)
		});
		expect(redundancyImpact(degraded, '/dev/sdc')).toMatchObject({
			status: 'at-risk',
			healthyBefore: 2,
			healthyAfter: 1
		});
		expect(redundancyImpact(pool(), '/dev/sdc')).toMatchObject({
			status: 'unknown',
			requiredReplicas: null,
			toleranceBefore: null,
			toleranceAfter: null
		});
	});

	it('renders the estimate in the risk preview and stays honest for unknown targets', () => {
		const facts = removeRiskFacts(
			pool({
				devices: [
					...pool().devices,
					{ path: '/dev/sdd', label: null, durability: 1, state: 'rw', data_allowed: null, has_data: null, discard: null, member_index: 2 }
				],
				options: replicaOptions(2, 2)
			}),
			'/dev/sdc'
		);
		const body = render(RiskPreview, { props: { facts } }).body;
		expect(body).toContain('data-storage-redundancy="degraded"');
		expect(body).toContain(catalogs.en['filesystems.redundancyTitle']);
		expect(body).toContain('3 → 2');
		const unknown = removeRiskFacts(pool(), '/dev/sdc');
		const unknownBody = render(RiskPreview, { props: { facts: unknown } }).body;
		expect(unknownBody).toContain('data-storage-redundancy="unknown"');
		expect(unknownBody).toContain(catalogs.en['filesystems.redundancyUnknown']);
	});
});

// ─── The view itself, rendered server-side ──────────────────────────────────
//
// Proves the extracted view mounts in BOTH locales with the desktop surfaces
// present, that it carries a real <h1> (the route lost its own heading when it
// became an adapter), and that no destructive action is reachable without the
// typed-name dialog. It does NOT prove the drawer opens or the dialog gates the
// button — that is a browser contract.

const SRC = join(process.cwd(), 'src');
const VIEW = readFileSync(join(SRC, 'lib', 'components', 'storage', 'StorageView.svelte'), 'utf8');
/** Comments are prose; the assertions below are about CODE. */
const VIEW_CODE = VIEW
	.replace(/<!--[\s\S]*?-->/g, '')
	.replace(/\/\*[\s\S]*?\*\//g, '')
	.replace(/^\s*\/\/.*$/gm, '');

describe('StorageView structure', () => {
	it('reads the host context and never the URL (C4)', () => {
		expect(VIEW_CODE).toContain('APP_HOST_CONTEXT');
		expect(VIEW_CODE).toContain('routeHost');
		expect(VIEW_CODE).not.toContain('window.location.search');
		expect(VIEW_CODE).not.toContain('window.location.hash');
		expect(VIEW_CODE).not.toContain('history.replaceState');
	});

	it('gates every poller on the shared predicate (C8) and cleans up on destroy', () => {
		expect(VIEW).toContain('pollingAllowed');
		expect(VIEW).toContain('visibilitychange');
		expect(VIEW).toContain('stopPollers');
		// Three timers, all cleared on destroy.
		expect(VIEW).toContain('clearInterval(scrubPoll)');
		expect(VIEW).toContain('clearInterval(fsckPoll)');
		expect(VIEW).toContain('clearInterval(evacuationPoll)');
	});

	it('sends all five destructive actions through the typed-name dialog', () => {
		const typed = (VIEW.match(/confirmDangerous\(/g) ?? []).length;
		// format, destroy, forget, remove, force-remove, missing-remove, evacuate
		expect(typed).toBeGreaterThanOrEqual(7);
		// and never through the single-click confirm()
		expect(VIEW).not.toMatch(/confirm\(\s*i18n\.t\('filesystems\.(removeConfirm|evacuateConfirm|forceRemoveMissingConfirm)'/);
	});

	it('renders both locales with a real heading', () => {
		const en = render(StorageView, { props: { initialTab: 'manage' } }).body;
		expect(en).toContain('<h1');
		expect(en).toContain(catalogs.en['nav.filesystems']);
		expect(en).toContain(catalogs.en['filesystems.overviewPools']);
		expect(en).toContain('data-storage-overview');
		expect(en).toContain('data-storage-topology');

		i18n.set('zh-CN');
		try {
			const zh = render(StorageView, { props: { initialTab: 'manage' } }).body;
			expect(zh).toContain(catalogs['zh-CN']['nav.filesystems']);
			expect(zh).toContain(catalogs['zh-CN']['filesystems.overviewPools']);
		} finally {
			i18n.set('en');
		}
	});
});
