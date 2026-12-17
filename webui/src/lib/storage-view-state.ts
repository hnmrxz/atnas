/**
 * The Storage view's per-INSTANCE state and its pure decision logic
 * (DESKTOP.md R2.1-04, contracts C4 and C8).
 *
 * `routes/filesystems/+page.svelte` used to be a page: one mount, one set of
 * fields, one `window.location`. The desktop now hosts the same view inside a
 * window, so two things have to move out of the component:
 *
 *  1. **Everything that describes where this surface is.** "Which tab am I on"
 *     and "which disk detail is open" are per-instance, exactly like the Files
 *     view's directory (`$lib/files-view-state.ts`). A module-level default
 *     would leak one window's tab into the other.
 *  2. **Every decision worth asserting.** Capacity arithmetic, pool health,
 *     topology rows, the polling gate (C8) and — most importantly — the RISK
 *     PREVIEW for a destructive action. Those are put here as pure functions so
 *     Node (no DOM) can prove them; the component only renders the result.
 *
 * Why risk previews are data rather than a sentence: the WebUI is bilingual, so
 * a preview must be built from catalog keys at render time. `riskMessage()`
 * therefore takes the translator as an argument, which keeps it pure and
 * testable while still producing the exact sentence the operator reads and types
 * against. The typed token is part of the data, not the prose, so it cannot
 * drift from what the engine is told (`confirm_name` / `device`).
 */

import { estimateUsableBytes, formatBytes } from './format';
import type {
	BlockDevice,
	DiskHealth,
	DiskPreparation,
	Filesystem,
	FsDependents,
	ScrubStatus
} from './types';

// ─── Tabs, instance state, polling ─────────────────────────────────────────

/** The two surfaces `/filesystems` has always had. */
export type StorageTab = 'manage' | 'diagnostics';

export function isStorageTab(value: unknown): value is StorageTab {
	return value === 'manage' || value === 'diagnostics';
}

/**
 * Which tab a URL asks for.
 *
 * Route mode is the only mode allowed to read the URL (C4), and the adapter in
 * `routes/filesystems/+page.svelte` calls this. The page's historical contract
 * was the hash (`#diagnostics`, written back with `history.replaceState`), so
 * that is honoured first and `?tab=` is accepted as the serialisable spelling a
 * window can carry later.
 */
export function storageTabFromUrl(search: string, hash: string): StorageTab {
	const hashed = hash.replace(/^#/, '');
	if (isStorageTab(hashed)) return hashed;
	const tab = new URLSearchParams(search).get('tab');
	return isStorageTab(tab) ? tab : 'manage';
}

/** The per-instance state of one mounted Storage view. Plain data only. */
export interface StorageViewState {
	/** manage = pools and devices, diagnostics = the bcachefs panel. */
	tab: StorageTab;
	/**
	 * The device whose detail drawer is open, keyed by block path
	 * (`/dev/sdb`). `null` = no drawer. Per instance so two windows can
	 * inspect two disks.
	 */
	detailDevice: string | null;
	/** Show the create wizard. */
	wizardOpen: boolean;
	/** Show the add-device (expand) wizard for this pool. */
	expandPool: string | null;
}

export interface StorageViewStateInit {
	tab?: StorageTab;
	/** `?create` asked for the wizard on arrival (route mode only). */
	wizardOpen?: boolean;
}

/**
 * Build a fresh per-instance state object. Nothing is module-level: two calls
 * produce two independent objects (asserted in `storage-view-state.test.ts`).
 */
export function createStorageViewState(init: StorageViewStateInit = {}): StorageViewState {
	return {
		tab: init.tab ?? 'manage',
		detailDevice: null,
		wizardOpen: init.wizardOpen === true,
		expandPool: null
	};
}

/**
 * C8: high-frequency polling runs only while the surface is ACTIVE and the tab
 * is VISIBLE. `active` is the host context's "topmost and not minimized"; in
 * route mode it is always true. Minimizing unmounts the view, which also clears
 * timers — this function is the second half of that guarantee, not a substitute
 * for it.
 */
export function pollingAllowed(active: boolean, documentHidden: boolean): boolean {
	// Strict equality on BOTH halves: an absent `active` (no host context yet) or
	// an absent `documentHidden` must deny, not fail open. A caller that cannot
	// prove the surface is active does not get a timer.
	return active === true && documentHidden === false;
}

// ─── Capacity and health ───────────────────────────────────────────────────

export interface PoolCapacity {
	/** Sum of member device sizes, before bcachefs overhead. */
	rawBytes: number;
	/** What the kernel reports as the pool's total. */
	usableBytes: number;
	usedBytes: number;
	availableBytes: number;
	/** 0-100, one decimal; 0 when the pool never reported a size. */
	usedPercent: number;
}

/**
 * Capacity of one pool.
 *
 * `total_bytes` comes from the kernel and is authoritative when it is non-zero;
 * a pool that is unmounted or unavailable reports zeros, and for those we fall
 * back to the sum of members so the card can still say how much hardware is
 * sitting there. The fallback is never presented as "usable free space" — the
 * caller labels it (see `PoolOverview.svelte`).
 */
export function poolCapacity(pool: Filesystem, devices: BlockDevice[] = []): PoolCapacity {
	const rawBytes = pool.devices.reduce((sum, member) => {
		const block = devices.find((candidate) => candidate.path === member.path);
		const bytes = Number(block?.size_bytes ?? 0);
		return sum + (Number.isFinite(bytes) ? bytes : 0);
	}, 0);
	const usable = Number(pool.total_bytes ?? 0);
	const used = Number(pool.used_bytes ?? 0);
	const available = Number(pool.available_bytes ?? 0);
	const denominator = usable > 0 ? usable : used + available;
	return {
		rawBytes,
		usableBytes: usable > 0 ? usable : rawBytes,
		usedBytes: used,
		availableBytes: available,
		usedPercent: denominator > 0 ? Math.round((used / denominator) * 1000) / 10 : 0
	};
}

/** What the pool card's health badge says. */
export type PoolHealth = 'online' | 'degraded' | 'unmounted' | 'faulted';

/**
 * Health of one pool, in the order the operator cares about.
 *
 * A member that is missing, offline, read-only or evacuating is a DEGRADED
 * pool even while it is mounted and answering: that is the state where a second
 * failure loses data, so it must not read as "healthy" on the overview.
 */
export function poolHealth(pool: Filesystem): PoolHealth {
	if (pool.last_mount_error) return 'faulted';
	const troubled = pool.devices.some((device) => {
		if (device.missing === true) return true;
		const state = (device.state ?? '').toLowerCase();
		return state === 'ro' || state === 'offline' || state === 'evacuating' || state === 'failed';
	});
	if (!pool.mounted) return troubled ? 'faulted' : 'unmounted';
	return troubled ? 'degraded' : 'online';
}

export interface StorageOverview {
	pools: number;
	online: number;
	degraded: number;
	unmounted: number;
	faulted: number;
	/** Pools whose scrub is running right now. */
	scrubbing: number;
	rawBytes: number;
	usableBytes: number;
	usedBytes: number;
	availableBytes: number;
	usedPercent: number;
}

/**
 * The numbers on the overview strip. Derived, never stored, so it cannot go
 * stale relative to the pool list it summarises.
 */
export function storageOverview(
	pools: Filesystem[],
	scrub: Record<string, ScrubStatus | undefined> = {},
	devices: BlockDevice[] = []
): StorageOverview {
	const summary: StorageOverview = {
		pools: pools.length,
		online: 0,
		degraded: 0,
		unmounted: 0,
		faulted: 0,
		scrubbing: 0,
		rawBytes: 0,
		usableBytes: 0,
		usedBytes: 0,
		availableBytes: 0,
		usedPercent: 0
	};
	for (const pool of pools) {
		summary[poolHealth(pool)] += 1;
		const capacity = poolCapacity(pool, devices);
		summary.rawBytes += capacity.rawBytes;
		summary.usableBytes += capacity.usableBytes;
		summary.usedBytes += capacity.usedBytes;
		summary.availableBytes += capacity.availableBytes;
		if (scrub[pool.name]?.running === true) summary.scrubbing += 1;
	}
	const denominator = summary.usedBytes + summary.availableBytes;
	summary.usedPercent =
		denominator > 0 ? Math.round((summary.usedBytes / denominator) * 1000) / 10 : 0;
	return summary;
}

/**
 * Usable capacity a create attempt would produce, for the wizard's pre-create
 * summary. Re-exported here so the summary and its test share one formula
 * instead of the component re-deriving it.
 */
export function previewUsableBytes(
	devices: BlockDevice[],
	replicas: number,
	erasureCode: boolean
): number {
	const raw = devices.reduce((sum, device) => sum + Math.max(0, device.size_bytes ?? 0), 0);
	return estimateUsableBytes(raw, devices.length, Math.max(1, replicas), erasureCode);
}

// ─── Topology ──────────────────────────────────────────────────────────────

/** One row of the disk/topology view: a physical device seen from the pool side. */
export interface TopologyRow {
	/** Block path (`/dev/sdb`) or the `:free` pseudo path for unallocated space. */
	path: string;
	/** Pool this device backs, or `null` when nothing owns it. */
	pool: string | null;
	/** Member slot, when the pool reports one. */
	memberIndex: number | null;
	/** bcachefs member state (`rw`, `ro`, `evacuating`, `missing`, …). */
	state: string | null;
	role: 'member' | 'free' | 'other';
	sizeBytes: number;
	model: string | null;
	serial: string | null;
	deviceClass: string | null;
	health: 'passed' | 'failing' | 'unknown';
	temperatureC: number | null;
}

/**
 * Join the pool inventory with the block inventory and SMART health.
 *
 * The page needs this join in three places (create-step device list, add-device
 * candidates, the per-disk drawer) and it was previously written three times
 * with three different fallbacks. One function, one answer: a device that is a
 * member of a pool appears ONCE, under that pool.
 */
export function topologyRows(
	pools: Filesystem[],
	devices: BlockDevice[],
	health: DiskHealth[] = []
): TopologyRow[] {
	const healthByPath = new Map<string, DiskHealth>();
	for (const entry of health) healthByPath.set(healthKey(entry.device), entry);

	const memberPaths = new Set<string>();
	const rows: TopologyRow[] = [];
	for (const pool of pools) {
		for (const device of pool.devices) {
			memberPaths.add(device.path);
			const block = devices.find((candidate) => candidate.path === device.path);
			const smart = healthByPath.get(healthKey(device.path));
			rows.push({
				path: device.path,
				pool: pool.name,
				memberIndex: device.member_index ?? null,
				state: device.state ?? null,
				role: 'member',
				sizeBytes: block?.size_bytes ?? 0,
				model: block?.model ?? smart?.model ?? null,
				serial: block?.serial ?? smart?.serial ?? null,
				deviceClass: block?.device_class ?? null,
				health: smart ? (smart.health_passed ? 'passed' : 'failing') : 'unknown',
				temperatureC: smart?.temperature_c ?? null
			});
		}
	}
	for (const device of devices) {
		if (memberPaths.has(device.path)) continue;
		const smart = healthByPath.get(healthKey(device.path));
		const free = device.path.endsWith(':free');
		rows.push({
			path: device.path,
			pool: null,
			memberIndex: null,
			state: device.in_use ? 'in-use' : null,
			role: free ? 'free' : 'other',
			sizeBytes: device.size_bytes ?? 0,
			model: device.model ?? smart?.model ?? null,
			serial: device.serial ?? smart?.serial ?? null,
			deviceClass: device.device_class ?? null,
			health: smart ? (smart.health_passed ? 'passed' : 'failing') : 'unknown',
			temperatureC: smart?.temperature_c ?? null
		});
	}
	// Pools first, then physical order; the operator reads "what is in a pool"
	// before "what is not".
	return rows.sort((a, b) => {
		if (a.pool !== b.pool) return a.pool === null ? 1 : b.pool === null ? -1 : a.pool.localeCompare(b.pool);
		return a.path.localeCompare(b.path, undefined, { numeric: true });
	});
}

/** SMART entries carry a bare device name (`sdb`), topology rows carry `/dev/sdb`. */
function healthKey(device: string): string {
	return device.replace(/^\/dev\//, '');
}

/**
 * SMART detail for one block path, matching the engine's bare-device key
 * (`sdb`) against the `/dev/sdb` spelling the storage inventory uses.
 */
export function smartForDevice(health: DiskHealth[], path: string): DiskHealth | undefined {
	const key = healthKey(path);
	return health.find((entry) => healthKey(entry.device) === key);
}

// ─── Risk previews (the point of this phase) ────────────────────────────────

/** What kind of destructive action a preview describes. */
export type RiskKind = 'format' | 'destroy' | 'forget' | 'remove' | 'force-remove' | 'evacuate';

export interface RiskDevice {
	path: string;
	/** Human size, pre-formatted so the preview never re-derives it. */
	size: string;
	model?: string | null;
}

export type RedundancyStatus = 'at-risk' | 'degraded' | 'unchanged' | 'unknown';

/**
 * Pre-action fault-tolerance estimate for removing/evacuating one member.
 *
 * Derived only from fields the engine already reports: the healthy (present,
 * non-failed) member count and the configured data/metadata replica targets.
 * It deliberately does not claim to inspect extent placement; erasure-coded
 * pools and pools without reported replica targets return `unknown` rather
 * than inventing a tolerance number. The engine remains the safety boundary.
 */
export interface RedundancyImpact {
	status: RedundancyStatus;
	requiredReplicas: number | null;
	healthyBefore: number;
	healthyAfter: number;
	toleranceBefore: number | null;
	toleranceAfter: number | null;
}

/**
 * Everything a destructive confirmation must NAME.
 *
 * This is the data half of "show a risk preview naming exactly what data
 * disappears": the renderer turns it into a sentence, and the test asserts the
 * sentence contains the pool, every device, every dependent and the typed token.
 */
export interface RiskFacts {
	kind: RiskKind;
	/** The exact string the operator must type. Never derived at render time. */
	token: string;
	pool: string | null;
	devices: RiskDevice[];
	/** Dependents the engine enumerated (`fs.dependents`), verbatim summaries. */
	dependents: string[];
	/** Subvolume names that live on the pool and die with it. */
	subvolumes: string[];
	/** Partitions/children that a format would erase. */
	children: string[];
	/** Capacity that disappears, when the action destroys a pool. */
	capacity: PoolCapacity | null;
	/** True when the server's own guard is what will actually refuse a mistake. */
	serverGuarded: boolean;
	/** Whole-device fault-tolerance estimate for member-removal actions. */
	redundancy: RedundancyImpact | null;
}

export function redundancyImpact(pool: Filesystem, removing: string): RedundancyImpact {
	const healthy = (device: Filesystem['devices'][number]) =>
		!device.missing && device.state !== 'failed';
	const healthyBefore = pool.devices.filter(healthy).length;
	const healthyAfter = pool.devices.filter((device) => healthy(device) && device.path !== removing).length;
	const positive = (value: number | null | undefined): number | null =>
		typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
	const data = positive(pool.options?.data_replicas);
	const metadata = positive(pool.options?.metadata_replicas);
	const requiredReplicas =
		data === null && metadata === null ? null : Math.max(data ?? 0, metadata ?? 0);
	if (requiredReplicas === null || pool.options?.erasure_code === true) {
		return {
			status: 'unknown',
			requiredReplicas: requiredReplicas,
			healthyBefore,
			healthyAfter,
			toleranceBefore: null,
			toleranceAfter: null
		};
	}
	const toleranceBefore = Math.max(0, healthyBefore - requiredReplicas);
	const toleranceAfter = Math.max(0, healthyAfter - requiredReplicas);
	const status: RedundancyStatus =
		healthyAfter < requiredReplicas
			? 'at-risk'
			: toleranceAfter < toleranceBefore
				? 'degraded'
				: 'unchanged';
	return {
		status,
		requiredReplicas,
		healthyBefore,
		healthyAfter,
		toleranceBefore,
		toleranceAfter
	};
}

function riskDevicesOf(pool: Filesystem, devices: BlockDevice[]): RiskDevice[] {
	return pool.devices.map((device) => {
		const block = devices.find((candidate) => candidate.path === device.path);
		const bytes = block?.size_bytes ?? 0;
		return {
			path: device.path,
			size: formatBytes(bytes),
			model: block?.model ?? null
		};
	});
}

/** Every dependent list the engine enumerated, flattened to readable lines. */
export function dependentLines(dependents: FsDependents | null | undefined): string[] {
	if (!dependents) return [];
	const groups: Array<[string, string[] | undefined]> = [
		['subvolumes', dependents.subvolumes],
		['apps', dependents.apps],
		['vms', dependents.vms],
		['backup_jobs', dependents.backup_jobs],
		['nfs_shares', dependents.nfs_shares],
		['smb_shares', dependents.smb_shares],
		['iscsi_targets', dependents.iscsi_targets],
		['nvmeof_subsystems', dependents.nvmeof_subsystems]
	];
	const lines: string[] = [];
	for (const [group, names] of groups) {
		if (!names || names.length === 0) continue;
		lines.push(`${group}: ${names.join(', ')}`);
	}
	return lines;
}

/** Destroy a pool: `fs.destroy` requires `confirm_name === name` server-side. */
export function destroyRiskFacts(
	pool: Filesystem,
	devices: BlockDevice[],
	dependents?: FsDependents | null
): RiskFacts {
	return {
		kind: 'destroy',
		token: pool.name,
		pool: pool.name,
		devices: riskDevicesOf(pool, devices),
		dependents: dependentLines(dependents),
		subvolumes: dependents?.subvolumes ? [...dependents.subvolumes] : [],
		children: [],
		capacity: poolCapacity(pool, devices),
		serverGuarded: true,
		redundancy: null
	};
}

/** Forget an unavailable pool: `fs.forget` needs `confirm_name` AND `expected_uuid`. */
export function forgetRiskFacts(
	name: string,
	uuid: string,
	devicePaths: string[],
	dependents?: FsDependents | null
): RiskFacts {
	return {
		kind: 'forget',
		token: name,
		pool: name,
		devices: devicePaths.map((path) => ({ path, size: '' })),
		dependents: [...dependentLines(dependents), `uuid: ${uuid}`],
		subvolumes: [],
		children: [],
		capacity: null,
		// The engine re-checks that this UUID is still the persisted one.
		serverGuarded: true,
		redundancy: null
	};
}

/** Remove one device from a mounted pool. */
export function removeRiskFacts(
	pool: Filesystem,
	device: string,
	devices: BlockDevice[] = [],
	options: { force?: boolean } = {}
): RiskFacts {
	const block = devices.find((candidate) => candidate.path === device);
	const bytes = block?.size_bytes ?? 0;
	return {
		kind: options.force ? 'force-remove' : 'remove',
		token: device,
		pool: pool.name,
		devices: [
			{
				path: device,
				size: formatBytes(bytes),
				model: block?.model ?? null
			}
		],
		dependents: [],
		subvolumes: [],
		children: [],
		capacity: null,
		// No typed confirmation exists engine-side for removal: the server's
		// guards are "mounted + is a member" (fs.rs device_remove_preflight).
		serverGuarded: true,
		redundancy: redundancyImpact(pool, device)
	};
}

/** Evacuate one device: data moves to the remaining members. */
export function evacuateRiskFacts(
	pool: Filesystem,
	device: string,
	devices: BlockDevice[] = []
): RiskFacts {
	const facts = removeRiskFacts(pool, device, devices);
	return { ...facts, kind: 'evacuate', serverGuarded: true };
}

/**
 * Format (create over) whole disks. The engine demands an inspected snapshot
 * (`device.prepare.inspect` → `prepare_disks`) per whole disk, so the typed token
 * here mirrors `confirm_name`-style intent but the REAL gate is that snapshot.
 */
export function formatRiskFacts(
	pool: string,
	disks: BlockDevice[],
	preparations: DiskPreparation[] = []
): RiskFacts {
	const children: string[] = [];
	for (const prep of preparations) {
		for (const [path, , fsType] of prep.children) {
			children.push(fsType ? `${path} (${fsType})` : path);
		}
	}
	return {
		kind: 'format',
		token: pool,
		pool,
		devices: disks.map((disk) => ({
			path: disk.path,
			size: formatBytes(disk.size_bytes ?? 0),
			model: disk.model ?? null
		})),
		dependents: [],
		subvolumes: [],
		children,
		capacity: null,
		// checked_preparation() refuses unless the snapshot still matches.
		serverGuarded: true,
		redundancy: null
	};
}

/**
 * The sentence the operator reads before typing. Pure: `t` is injected.
 *
 * The last clause always names the typed token AND who enforces the action, so
 * the copy can never imply the dialog is the safety boundary.
 */
export function riskMessage(
	facts: RiskFacts,
	t: (key: string, params?: Record<string, string | number>) => string
): string {
	const parts: string[] = [];
	const pool = facts.pool ?? '';
	switch (facts.kind) {
		case 'format':
			parts.push(t('filesystems.riskFormatIntro', { pool }));
			break;
		case 'destroy':
			parts.push(t('filesystems.riskDestroyIntro', { pool }));
			break;
		case 'forget':
			parts.push(t('filesystems.riskForgetIntro', { pool }));
			break;
		case 'remove':
			parts.push(t('filesystems.riskRemoveIntro', { pool }));
			break;
		case 'force-remove':
			parts.push(t('filesystems.riskForceRemoveIntro', { pool }));
			break;
		case 'evacuate':
			parts.push(t('filesystems.riskEvacuateIntro', { pool }));
			break;
	}
	if (facts.devices.length > 0) {
		parts.push(
			t('filesystems.riskDevices', {
				count: facts.devices.length,
				devices: facts.devices
					.map((device) => (device.model ? `${device.path} (${device.model}, ${device.size})` : `${device.path} (${device.size})`))
					.join(', ')
			})
		);
	}
	if (facts.capacity && facts.capacity.usedBytes > 0) {
		parts.push(
			t('filesystems.riskCapacity', {
				used: formatBytes(facts.capacity.usedBytes),
				total: formatBytes(facts.capacity.usableBytes)
			})
		);
	}
	if (facts.subvolumes.length > 0) {
		parts.push(t('filesystems.riskSubvolumes', { names: facts.subvolumes.join(', ') }));
	}
	if (facts.dependents.length > 0) {
		parts.push(t('filesystems.riskDependents', { dependents: facts.dependents.join('; ') }));
	}
	if (facts.children.length > 0) {
		parts.push(t('filesystems.riskChildren', { children: facts.children.join(', ') }));
	}
	parts.push(t('filesystems.riskServerGuard'));
	parts.push(t('filesystems.confirmTypeName'));
	return parts.join(' ');
}
