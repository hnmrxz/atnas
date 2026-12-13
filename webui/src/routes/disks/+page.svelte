<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { hasRootEquivalentAccess } from '$lib/access';
	import { formatBytes, formatNumber } from '$lib/format';
	import { formatTemp } from '$lib/temperature.svelte';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import type { AuthMe, BlockDevice, DiskPreparation, DiskHealth, ProtocolStatus, SmartAttribute } from '$lib/types';
	import { ataAttributeMetadata } from '$lib/smart_attribute_metadata';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Card, CardContent } from '$lib/components/ui/card';

	type DisksTab = 'devices' | 'smart' | 'topology';

	let activeTab: DisksTab = $state('devices');
	let blockDevices: BlockDevice[] = $state([]);
	let disks: DiskHealth[] = $state([]);
	let smartProtocol: ProtocolStatus | null = $state(null);
	let loading = $state(true);
	let expandedDisk = $state<string | null>(null);
	let isVirtual = $state(false);
	let pollInterval: ReturnType<typeof setInterval> | null = null;
	let schedulerValues = $state<Record<string, string>>({});
	let schedulerPending = $state<Record<string, boolean>>({});
	let wipePending = $state<Record<string, boolean>>({});
	let hasRootAccess = $state(false);

	const client = getClient();

	onMount(async () => {
		await Promise.all([loadBlockDevices(), loadSmartProtocol(), loadVmStatus(), loadIdentity()]);
		loading = false;
		pollInterval = setInterval(refresh, 30000);
	});

	onDestroy(() => {
		if (pollInterval) clearInterval(pollInterval);
	});

	async function loadBlockDevices() {
		await withToast(async () => {
			const fresh = await client.call<BlockDevice[]>('device.list');
			blockDevices = fresh;
			const nextValues = Object.fromEntries(
				fresh
					.filter((dev) => dev.io_scheduler)
					.map((dev) => [dev.path, dev.io_scheduler?.configured ?? ''])
			);
			for (const dev of fresh) {
				if (dev.io_scheduler && schedulerPending[dev.path]) {
					nextValues[dev.path] = schedulerValues[dev.path] ?? '';
				}
			}
			schedulerValues = nextValues;
		});
	}

	async function loadIdentity() {
		try {
			const identity = await client.call<AuthMe>('auth.me');
			hasRootAccess = hasRootEquivalentAccess(identity.role, identity.scoped);
		} catch {
			hasRootAccess = false;
		}
	}

	async function loadVmStatus() {
		try {
			const info = await client.call<{ is_virtual: boolean }>('system.info');
			isVirtual = info.is_virtual;
		} catch { /* ignore */ }
	}

	async function loadSmartProtocol() {
		await withToast(async () => {
			const protocols = await client.call<ProtocolStatus[]>('service.protocol.list');
			smartProtocol = protocols.find(p => p.name === 'smart') ?? null;
			if (smartProtocol?.enabled) await loadSmartDisks();
		});
	}

	async function loadSmartDisks() {
		await withToast(async () => {
			disks = await client.call<DiskHealth[]>('system.disks');
		});
	}

	async function refresh() {
		await loadBlockDevices();
		if (smartProtocol?.enabled) await loadSmartDisks();
	}

	async function toggleSmart() {
		if (!smartProtocol) return;
		const action = smartProtocol.enabled ? 'disable' : 'enable';
		const ok = await withToast(
			() => client.call(`service.protocol.${action}`, { name: 'smart' }),
			i18n.t(smartProtocol.enabled ? 'disks.smartDisabled' : 'disks.smartEnabled')
		);
		if (ok !== undefined) {
			await loadSmartProtocol();
			if (!smartProtocol?.enabled) disks = [];
		}
	}

	async function wipe(dev: BlockDevice) {
		if (wipePending[dev.path]) return;
		wipePending[dev.path] = true;
		let attempted = false;
		try {
			const fresh = await withToast(() => client.call<BlockDevice[]>('device.list'));
			if (!fresh) return;
			const current = fresh.find(device => device.path === dev.path);
			if (!current || current.in_use || current.dev_type !== dev.dev_type) {
				blockDevices = fresh;
				return;
			}
			const expected = dev.dev_type === 'disk'
				? await withToast(() => client.call<DiskPreparation[]>('device.prepare.inspect', { paths: [dev.path] }))
				: undefined;
			if (dev.dev_type === 'disk' && !expected?.[0]) return;
			const identity = [current.path, current.model, current.serial && i18n.t('disks.serialShort', { serial: current.serial }), formatBytes(current.size_bytes)].filter(Boolean).join(' · ');
			const partitions = expected?.[0].children.map(([path, , fsType]) => `${path}${fsType ? ` (${fsType})` : ''}`).join(', ');
			const description = dev.dev_type === 'disk'
				? i18n.t('disks.wipeDiskBody', { identity, partitions: partitions || i18n.t('disks.none') })
				: i18n.t('disks.clearSignaturesBody', { path: dev.path });
			if (!await confirm(dev.dev_type === 'disk' ? i18n.t('disks.wipeDiskConfirm') : i18n.t('disks.clearSignaturesConfirm'), description, { confirmLabel: dev.dev_type === 'disk' ? i18n.t('disks.wipeDisk') : i18n.t('disks.clearSignatures') })) return;
			attempted = true;
			await withToast(
				() => client.call('device.wipe', { path: dev.path, expected: expected?.[0] }),
				i18n.t('disks.prepared', { path: dev.path })
			);
		} finally {
			delete wipePending[dev.path];
			if (attempted) await loadBlockDevices();
		}
	}

	// Manual media override (#552): for VMs where lsblk's rotational
	// bit is wrong. 'auto' clears the override without changing interface.
	async function setDiskType(dev: BlockDevice, deviceClass: string) {
		const ok = await withToast(
			() => client.call('device.set_type', { path: dev.path, device_class: deviceClass }),
			deviceClass === 'auto'
				? i18n.t('disks.typeReset', { path: dev.path })
				: i18n.t('disks.typeSet', { path: dev.path, type: deviceClass.toUpperCase() })
		);
		if (ok !== undefined) await loadBlockDevices();
	}

	async function setIoScheduler(dev: BlockDevice, scheduler: string) {
		const previous = schedulerValues[dev.path] ?? dev.io_scheduler?.configured ?? '';
		schedulerValues[dev.path] = scheduler;
		schedulerPending[dev.path] = true;
		try {
			const ok = await withToast(
				() => client.call('device.set_io_scheduler', {
					path: dev.path,
					scheduler: scheduler || null,
				}),
				scheduler
					? i18n.t('disks.ioSchedulerSet', { path: dev.path, scheduler })
					: i18n.t('disks.ioSchedulerUnmanagedToast', { path: dev.path })
			);
			if (ok === undefined) {
				schedulerValues[dev.path] = previous;
			}
		} finally {
			delete schedulerPending[dev.path];
			await loadBlockDevices();
		}
	}

	// Human note about how durable an override on this disk is.
	function idKindNote(kind: string | undefined): string {
		if (kind === 'hardware') return i18n.t('disks.idKindHardware');
		if (kind === 'slot') return i18n.t('disks.idKindSlot');
		return i18n.t('disks.idKindVolatile');
	}

	function formatHours(hours: number): string {
		const days = Math.floor(hours / 24);
		const years = Math.floor(days / 365);
		if (years > 0) return `${years}y ${days % 365}d`;
		if (days > 0) return `${days}d ${hours % 24}h`;
		return `${hours}h`;
	}

	// NVMe "data units" are 1000 × 512-byte LBAs per spec (512,000 bytes
	// per unit). Most consumer drives still report in this fixed unit
	// regardless of formatted_lba_size, so the multiplication is safe.
	const NVME_DATA_UNIT_BYTES = 512_000;
	function formatNvmeDataUnits(units: number): string {
		return formatBytes(units * NVME_DATA_UNIT_BYTES);
	}

	function formatMinutes(minutes: number): string {
		if (minutes === 0) return '0';
		const days = Math.floor(minutes / 1440);
		const hours = Math.floor((minutes % 1440) / 60);
		if (days > 0) return `${days}d ${hours}h`;
		if (hours > 0) return `${hours}h ${minutes % 60}m`;
		return `${minutes}m`;
	}

	function deviceClassBadge(cls: string): string {
		switch (cls) {
			case 'nvme': return 'bg-purple-950 text-purple-400';
			case 'ssd': return 'bg-info/15 text-info-foreground';
			case 'mmc': return 'bg-warning/15 text-warning-foreground';
			case 'hdd': return 'bg-success/15 text-success-foreground';
			default: return 'bg-secondary text-muted-foreground';
		}
	}

	// "Critical" attribute flagging comes from `ATA_ATTRIBUTE_METADATA`
	// — Scrutiny's table backed by Backblaze drive-stats failure-rate
	// analysis. Helium_Level (id 22) is deliberately NOT in the set
	// despite being failure-relevant: helium drift is gradual and
	// detectable months ahead, and the dedicated Helium tile in the
	// ATA panel does threshold-aware coloring; the row-highlight here
	// is reserved for the attributes Backblaze's data shows are
	// statistical predictors of imminent failure.

	// A small subset of SMART attribute IDs we surface as ATA-panel
	// tiles. The numbers are vendor-stable enough that picking by ID
	// rather than scraping by name avoids vendor naming drift
	// ("Reallocated_Sector_Ct" vs "Reallocated Sector Count" vs ...).
	const ATA_TILE_IDS = {
		reallocated: 5,
		spinRetry: 10,
		helium: 22,
		pendingSector: 197,
		offlineUncorrectable: 198,
		crcErrors: 199,
	} as const;

	function findAttr(disk: DiskHealth, id: number): SmartAttribute | undefined {
		return disk.attributes.find(a => a.id === id);
	}

	function smartFor(dev: BlockDevice): DiskHealth | undefined {
		return disks.find(d => d.device === dev.path || dev.path.startsWith(d.device));
	}

	// Identity for expand/collapse and Svelte keying. A block-device path
	// is no longer unique because RAID-tunneled drives share /dev/sda;
	// the (device, transport) pair is the physical-drive key.
	function diskKey(d: DiskHealth): string {
		return d.transport ? `${d.device}@${d.transport}` : d.device;
	}

	// Display label matching smartctl's own `info_name` convention so
	// operators see the same string they'd see running smartctl by hand.
	function diskLabel(d: DiskHealth): string {
		return d.transport ? `${d.device} [${d.transport}]` : d.device;
	}

	// Group disks by controller for Topology tab
	interface ControllerGroup {
		pci: string;
		name: string;
		pcieLink?: import('$lib/types').PcieLink;
		disks: DiskHealth[];
	}

	function groupByController(diskList: DiskHealth[]): ControllerGroup[] {
		const groups = new Map<string, ControllerGroup>();
		for (const disk of diskList) {
			const pci = disk.controller_pci ?? 'unknown';
			const name = disk.controller_name ?? i18n.t('disks.unknownController');
			if (!groups.has(pci)) {
				// PCIe link state is per-controller; every disk on the
				// same controller carries the same value, so the first
				// non-null wins.
				groups.set(pci, { pci, name, pcieLink: disk.pcie_link, disks: [] });
			}
			groups.get(pci)!.disks.push(disk);
		}
		// Sort groups: known controllers first, then by PCI address
		return [...groups.values()].sort((a, b) => a.pci.localeCompare(b.pci));
	}

	// PCIe per-lane bandwidth lookup. Values are the spec's effective
	// data rates (after 128b/130b for gen3+ and 8b/10b for gen1/2),
	// rounded to whole MB/s. Matches what `lspci -vv` reports as
	// "LnkSta:" bandwidth and what operators see on every PCIe-spec
	// reference page.
	function pcieLaneMbps(speedStr: string): number | null {
		// Kernel emits forms like "8.0 GT/s PCIe" or "8 GT/s" — take
		// the leading number, ignore the unit + suffix.
		const m = speedStr.match(/^([\d.]+)/);
		if (!m) return null;
		const gtps = parseFloat(m[1]);
		// Gen 1: 2.5 GT/s, 2: 5.0, 3: 8.0, 4: 16.0, 5: 32.0, 6: 64.0
		// Effective MB/s per lane (rounded): 250, 500, 985, 1969, 3938, 7877
		const table: Record<number, number> = {
			2.5: 250, 5: 500, 8: 985, 16: 1969, 32: 3938, 64: 7877,
		};
		return table[gtps] ?? null;
	}

	function formatPcieLink(link: import('$lib/types').PcieLink): string {
		// Show generation if we can derive it ("PCIe 3.0 x2"), else
		// fall back to the raw kernel string. PCIe 3.0 = 8 GT/s, etc.
		const m = link.current_speed.match(/^([\d.]+)/);
		const gtps = m ? parseFloat(m[1]) : null;
		const genTable: Record<number, string> = {
			2.5: '1.0', 5: '2.0', 8: '3.0', 16: '4.0', 32: '5.0', 64: '6.0',
		};
		const gen = gtps != null ? genTable[gtps] : null;
		const speed = gen ? `PCIe ${gen}` : link.current_speed;
		return `${speed} x${link.current_width}`;
	}

	function pcieTotalMbps(link: import('$lib/types').PcieLink): number | null {
		const perLane = pcieLaneMbps(link.current_speed);
		return perLane != null ? perLane * link.current_width : null;
	}

	function pcieLinkDowngraded(link: import('$lib/types').PcieLink): boolean {
		return link.current_speed !== link.max_speed || link.current_width !== link.max_width;
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.disks')}</h1>



{#if loading}
	<p class="text-muted-foreground">{i18n.t('disks.loading')}</p>
{:else}
	<!-- Tab bar -->
	<div class="mb-6 flex items-center border-b border-border">
		{#each [['devices', 'disks.tabDevices'], ['smart', 'disks.tabSmart'], ['topology', 'disks.tabTopology']] as [tab, key]}
			<button
				onclick={() => { activeTab = tab as DisksTab; }}
				class="px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px
					{activeTab === tab
						? 'border-primary text-foreground'
						: 'border-transparent text-muted-foreground hover:text-foreground'}"
			>
				{i18n.t(key)}
			</button>
		{/each}
		<div class="ml-auto pb-1">
			<Button size="sm" variant="secondary" onclick={refresh}>{i18n.t('common.reload')}</Button>
		</div>
	</div>

	<!-- Devices tab -->
	{#if activeTab === 'devices'}
		<div class="overflow-x-auto">
		<table class="min-w-[900px] w-full text-sm">
			<thead>
				<tr>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colDevice')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colSize')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colMedia')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colInterface')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colScheduler')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colFilesystem')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colStatus')}</th>
					<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('disks.colActions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each blockDevices as dev}
					{@const children = blockDevices.filter(child => child.parent_path === dev.path && child.dev_type === 'part')}
					{@const needsPreparation = dev.dev_type === 'disk' && (!!dev.partition_table_type || children.length > 0 || !!dev.fs_type)}
					<tr
						class="border-b border-border {dev.dev_type === 'part' ? 'bg-muted/10' : ''} {schedulerPending[dev.path] ? 'pointer-events-none opacity-50' : ''}"
						aria-busy={schedulerPending[dev.path] || undefined}
					>
						<td class="p-3 font-mono text-sm {dev.dev_type === 'part' ? 'pl-8' : ''}">{dev.path}</td>
						<td class="p-3">{formatBytes(dev.size_bytes)}</td>
						<td class="p-3">
							{#if dev.dev_type === 'disk'}
								<div class="flex items-center gap-2">
									<span class="rounded px-1.5 py-0.5 text-xs font-semibold {deviceClassBadge(dev.media ?? '')}" title={i18n.t('disks.mediaSource', { source: String(dev.media_source ?? '') })}>
										{dev.media?.toUpperCase() ?? i18n.t('disks.unknown')}
									</span>
									<select
										class="rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
										value={dev.type_source === 'manual' ? dev.media ?? 'auto' : 'auto'}
										title={i18n.t('disks.mediaOverrideTitle')}
										onchange={(e) => setDiskType(dev, e.currentTarget.value)}
										disabled={schedulerPending[dev.path]}
									>
										<option value="auto">{i18n.t('disks.auto')}</option>
										<option value="ssd">SSD</option>
										<option value="hdd">HDD</option>
									</select>
									{#if dev.type_source === 'manual'}
										<span class="text-xs text-warning-foreground" title={idKindNote(dev.id_kind)}>
											{i18n.t('disks.manualLabel')}{dev.id_kind === 'volatile' ? ' ⚠' : ''}
										</span>
									{/if}
								</div>
							{/if}
						</td>
						<td class="p-3 text-xs">
							{#if dev.dev_type === 'disk'}
								<span class="font-semibold uppercase" title={i18n.t('disks.interfaceSource', { source: String(dev.interface_source ?? '') })}>{dev.native_interface ?? i18n.t('disks.unknown')}</span>
								{#if dev.transport && dev.transport.toLowerCase() !== dev.native_interface}
									<span class="ml-1 text-muted-foreground">{i18n.t('disks.via', { transport: dev.transport.toUpperCase() })}</span>
								{/if}
							{/if}
						</td>
						<td class="min-w-48 p-3">
							{#if dev.dev_type === 'disk' && dev.io_scheduler}
								<select
									class="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
									value={schedulerValues[dev.path] ?? dev.io_scheduler.configured ?? ''}
									onchange={(e) => setIoScheduler(dev, e.currentTarget.value)}
									disabled={schedulerPending[dev.path] || !hasRootAccess}
									aria-label={i18n.t('disks.ioSchedulerAria', { path: dev.path })}
									title={hasRootAccess ? i18n.t('disks.ioSchedulerPersistTitle') : i18n.t('disks.ioSchedulerDeniedTitle')}
								>
									<option value="">{i18n.t('disks.ioSchedulerUnmanaged')}</option>
									{#if dev.io_scheduler.configured && !dev.io_scheduler.available.includes(dev.io_scheduler.configured)}
										<option value={dev.io_scheduler.configured} disabled>{i18n.t('disks.unavailableScheduler', { scheduler: dev.io_scheduler.configured })}</option>
									{/if}
									{#each dev.io_scheduler.available as scheduler (scheduler)}
										<option value={scheduler}>{scheduler}</option>
									{/each}
								</select>
								<div class="mt-1 text-xs text-muted-foreground">{i18n.t('disks.activeScheduler', { scheduler: dev.io_scheduler.active })}</div>
							{:else}
								<span class="text-muted-foreground">—</span>
							{/if}
						</td>
						<td class="p-3 font-mono text-xs text-muted-foreground">{dev.fs_type ?? '—'}</td>
						<td class="p-3">
							{#if dev.in_use}
								<Badge variant="default">{i18n.t('disks.inUse')}</Badge>
							{:else}
								<Badge variant="secondary">{needsPreparation ? i18n.t('disks.needsPreparation') : i18n.t('disks.free')}</Badge>
								{#if dev.fs_type && !needsPreparation}
									<Badge variant="outline" class="ml-1 border-amber-700 text-warning-foreground">{i18n.t('disks.hasSignatures')}</Badge>
								{/if}
							{/if}
						</td>
						<td class="p-3 w-px whitespace-nowrap">
							{#if !dev.in_use && (needsPreparation || (dev.dev_type === 'part' && dev.fs_type))}
								<Button variant="destructive" size="xs" onclick={() => wipe(dev)} disabled={schedulerPending[dev.path] || wipePending[dev.path] || !hasRootAccess}>
									{wipePending[dev.path] ? i18n.t('disks.working') : dev.dev_type === 'disk' ? i18n.t('disks.wipeDisk') : i18n.t('disks.clearSignatures')}
								</Button>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
		</div>

	<!-- SMART Health tab -->
	{:else if activeTab === 'smart'}
		{#if isVirtual}
			<p class="mb-4 text-sm text-muted-foreground">{i18n.t('disks.virtualNote')}</p>
		{/if}
		<div class="mb-4 flex items-center gap-4">
			{#if smartProtocol}
				<Badge variant={smartProtocol.enabled ? 'default' : 'secondary'}>
					{smartProtocol.enabled ? i18n.t('disks.enabled') : i18n.t('disks.disabled')}
				</Badge>
				<Button variant="secondary" size="xs" onclick={toggleSmart} disabled={!hasRootAccess} title={hasRootAccess ? i18n.t('disks.smartToggleTitle', { action: smartProtocol.enabled ? i18n.t('disks.disable') : i18n.t('disks.enable') }) : i18n.t('disks.smartToggleDeniedTitle')}>
					{smartProtocol.enabled ? i18n.t('disks.disable') : i18n.t('disks.enable')}
				</Button>
			{/if}
		</div>

		{#if !smartProtocol?.enabled}
			<p class="text-sm text-muted-foreground">{i18n.t('disks.smartEnableHint')}</p>
		{:else if disks.length === 0}
			<p class="text-sm text-muted-foreground">{i18n.t('disks.noDisks')}</p>
		{:else}
			{#each disks as disk (diskKey(disk))}
				{@const unavailable = disk.smart_status === 'UNAVAILABLE'}
				{@const key = diskKey(disk)}
				<Card class="mb-4 {!disk.health_passed && !unavailable ? 'border-destructive/15' : ''}">
					<CardContent class="pt-5">
						<div class="mb-4 flex items-center gap-4">
							<span class="rounded px-2.5 py-1 text-xs font-bold
								{unavailable
									? 'bg-muted text-muted-foreground'
									: disk.health_passed
										? 'bg-success/15 text-success-foreground'
										: 'bg-destructive/15 text-destructive-foreground'}">
								{disk.smart_status}
							</span>
							<div class="flex flex-1 items-baseline gap-3">
								<strong class="font-mono">{disk.device}</strong>
								{#if disk.transport}
									<span class="rounded bg-muted px-1.5 py-0.5 text-xs font-mono text-muted-foreground" title={i18n.t('disks.transportTitle')}>{disk.transport}</span>
								{/if}
								{#if disk.ata_port}
									<span class="rounded bg-muted px-1.5 py-0.5 text-xs font-mono text-muted-foreground">{disk.ata_port}</span>
								{/if}
								<span class="text-sm text-muted-foreground">{disk.model}</span>
							</div>
							<Button variant="secondary" size="xs" onclick={() => expandedDisk = expandedDisk === key ? null : key}>
								{expandedDisk === key ? i18n.t('disks.hide') : i18n.t('common.details')}
							</Button>
						</div>

						<div class="flex flex-wrap gap-6">
							<div class="flex flex-col">
								<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.capacity')}</span>
								<span class="text-sm font-semibold">{formatBytes(disk.capacity_bytes)}</span>
							</div>
							<div class="flex flex-col">
								<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.serial')}</span>
								<span class="font-mono text-sm font-semibold">{disk.serial}</span>
							</div>
							<div class="flex flex-col">
								<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.firmware')}</span>
								<span class="font-mono text-sm font-semibold">{disk.firmware}</span>
							</div>
							{#if disk.temperature_c != null}
								<div class="flex flex-col">
									<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.temperature')}</span>
									<span class="text-sm font-semibold {disk.temperature_c > 55 ? 'text-destructive-foreground' : disk.temperature_c > 45 ? 'text-warning-foreground' : ''}">
										{formatTemp(disk.temperature_c)}
									</span>
								</div>
							{/if}
							{#if disk.power_on_hours != null}
								<div class="flex flex-col">
									<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.powerOn')}</span>
									<span class="text-sm font-semibold">{formatHours(disk.power_on_hours)}</span>
								</div>
							{/if}
						</div>

						{#if expandedDisk === key && disk.attributes.length > 0}
							{@const reallocated = findAttr(disk, ATA_TILE_IDS.reallocated)}
							{@const pending = findAttr(disk, ATA_TILE_IDS.pendingSector)}
							{@const offlineUnc = findAttr(disk, ATA_TILE_IDS.offlineUncorrectable)}
							{@const crc = findAttr(disk, ATA_TILE_IDS.crcErrors)}
							{@const spinRetry = findAttr(disk, ATA_TILE_IDS.spinRetry)}
							{@const helium = findAttr(disk, ATA_TILE_IDS.helium)}
							{@const speedDowngraded = disk.ata?.interface_speed_current
								&& disk.ata?.interface_speed_max
								&& disk.ata.interface_speed_current !== disk.ata.interface_speed_max}
							<div class="mt-5 border-t border-border pt-4">
								<h4 class="mb-3 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('disks.ataHealth')}</h4>
								<div class="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3 lg:grid-cols-4">
									{#if disk.ata?.interface_speed_current}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.interfaceSpeed')}</span>
											<span class="text-sm font-semibold {speedDowngraded ? 'text-warning-foreground' : ''}" title={speedDowngraded ? i18n.t('disks.speedDowngradedTitle') : ''}>
												{disk.ata.interface_speed_current}{#if disk.ata.interface_speed_max && speedDowngraded}<span class="text-xs text-muted-foreground">  / {i18n.t('disks.maxValue', { value: disk.ata.interface_speed_max })}</span>{/if}
											</span>
										</div>
									{/if}
									{#if disk.ata?.endurance_used_percent != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.enduranceUsed')}</span>
											<span class="text-sm font-semibold {disk.ata.endurance_used_percent >= 100 ? 'text-destructive-foreground' : disk.ata.endurance_used_percent >= 80 ? 'text-warning-foreground' : ''}" title={i18n.t('disks.enduranceTitle')}>
												{disk.ata.endurance_used_percent}%
											</span>
										</div>
									{/if}
									{#if reallocated}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.reallocated')}</span>
											<span class="text-sm font-semibold {reallocated.raw_value > 0 ? 'text-destructive-foreground' : ''}">{formatNumber(reallocated.raw_value)}</span>
										</div>
									{/if}
									{#if pending}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.pendingSectors')}</span>
											<span class="text-sm font-semibold {pending.raw_value > 0 ? 'text-warning-foreground' : ''}">{formatNumber(pending.raw_value)}</span>
										</div>
									{/if}
									{#if offlineUnc}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.offlineUncorrectable')}</span>
											<span class="text-sm font-semibold {offlineUnc.raw_value > 0 ? 'text-destructive-foreground' : ''}">{formatNumber(offlineUnc.raw_value)}</span>
										</div>
									{/if}
									{#if crc}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.crcErrors')}</span>
											<span class="text-sm font-semibold {crc.raw_value > 0 ? 'text-warning-foreground' : ''}" title={i18n.t('disks.crcTitle')}>{formatNumber(crc.raw_value)}</span>
										</div>
									{/if}
									{#if spinRetry && spinRetry.raw_value > 0}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.spinRetry')}</span>
											<span class="text-sm font-semibold text-warning-foreground">{formatNumber(spinRetry.raw_value)}</span>
										</div>
									{/if}
									{#if helium}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.heliumLevel')}</span>
											<span class="text-sm font-semibold {helium.value < helium.threshold ? 'text-destructive-foreground' : helium.value < helium.threshold * 1.5 ? 'text-warning-foreground' : ''}" title={i18n.t('disks.heliumTitle')}>
												{helium.value}% <span class="text-xs text-muted-foreground">{i18n.t('disks.threshold', { value: helium.threshold })}</span>
											</span>
										</div>
									{/if}
								</div>
							</div>

							<div class="mt-5 border-t border-border pt-4">
								<h4 class="mb-3 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('disks.smartAttributes')}</h4>
								<table class="w-full text-xs">
									<thead>
										<tr>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colId')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colAttribute')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colValue')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colWorst')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colThresh')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colRaw')}</th>
											<th class="p-2 text-left text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.colStatus')}</th>
										</tr>
									</thead>
									<tbody>
										{#each disk.attributes as attr}
											{@const meta = ataAttributeMetadata(attr.id, attr.name)}
											{@const tooltip = meta.description + (meta.ideal === 'low' ? i18n.t('disks.attributeHigher') : meta.ideal === 'high' ? i18n.t('disks.attributeLower') : '')}
											<tr class="{meta.critical ? 'bg-amber-500/5' : ''} {attr.failing ? 'bg-red-400/10' : ''}">
												<td class="p-2 font-mono">{attr.id}</td>
												<td class="p-2" title={tooltip}>{meta.name}</td>
												<td class="p-2">{attr.value}</td>
												<td class="p-2">{attr.worst}</td>
												<td class="p-2">{attr.threshold}</td>
												<td class="p-2 font-mono">
													{attr.raw_value}{#if meta.ideal === 'low'}<span class="ml-1 text-[0.65rem] text-muted-foreground" title={i18n.t('disks.higherDegradation')}>↑✗</span>{:else if meta.ideal === 'high'}<span class="ml-1 text-[0.65rem] text-muted-foreground" title={i18n.t('disks.lowerDegradation')}>↓✗</span>{/if}
												</td>
												<td class="p-2">
													{#if attr.failing}
														<span class="rounded bg-destructive/15 px-1.5 py-0.5 text-[0.7rem] font-bold text-destructive-foreground">{i18n.t('disks.fail')}</span>
													{:else if attr.value <= attr.threshold && attr.threshold > 0}
														<span class="text-[0.7rem] font-semibold text-warning-foreground">{i18n.t('disks.warn')}</span>
													{:else}
														<span class="text-[0.7rem] font-semibold text-success-foreground">{i18n.t('disks.ok')}</span>
													{/if}
												</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						{:else if expandedDisk === key && disk.nvme}
							{@const n = disk.nvme}
							{@const spareLow = n.available_spare_percent <= n.available_spare_threshold_percent}
							<div class="mt-5 border-t border-border pt-4">
								<h4 class="mb-3 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('disks.nvmeHealth')}</h4>
								<div class="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3 lg:grid-cols-4">
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.enduranceUsed')}</span>
										<span class="text-sm font-semibold {n.percentage_used >= 100 ? 'text-destructive-foreground' : n.percentage_used >= 80 ? 'text-warning-foreground' : ''}">
											{n.percentage_used}%
										</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.availableSpare')}</span>
										<span class="text-sm font-semibold {spareLow ? 'text-destructive-foreground' : ''}">
											{n.available_spare_percent}% <span class="text-xs text-muted-foreground">{i18n.t('disks.threshold', { value: n.available_spare_threshold_percent })}</span>
										</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.criticalWarning')}</span>
										<span class="text-sm font-semibold {n.critical_warning !== 0 ? 'text-destructive-foreground' : 'text-success-foreground'}">
											{n.critical_warning === 0 ? i18n.t('disks.none') : `0x${n.critical_warning.toString(16).padStart(2, '0')}`}
										</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.mediaErrors')}</span>
										<span class="text-sm font-semibold {n.media_errors > 0 ? 'text-destructive-foreground' : ''}">{n.media_errors}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.dataWritten')}</span>
										<span class="text-sm font-semibold">{formatNvmeDataUnits(n.data_units_written)}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.dataRead')}</span>
										<span class="text-sm font-semibold">{formatNvmeDataUnits(n.data_units_read)}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.powerCycles')}</span>
										<span class="text-sm font-semibold">{formatNumber(n.power_cycles)}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.unsafeShutdowns')}</span>
										<span class="text-sm font-semibold">{formatNumber(n.unsafe_shutdowns)}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.controllerBusy')}</span>
										<span class="text-sm font-semibold">{formatMinutes(n.controller_busy_minutes)}</span>
									</div>
									<div class="flex flex-col">
										<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.errorLogEntries')}</span>
										<span class="text-sm font-semibold {n.num_err_log_entries > 0 ? 'text-warning-foreground' : ''}">{formatNumber(n.num_err_log_entries)}</span>
										{#if n.most_recent_error}
											<span class="text-xs text-muted-foreground" title={i18n.t('disks.errorLogTitle')}>{n.most_recent_error}</span>
										{/if}
									</div>
									{#if n.warning_temp_minutes > 0}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.aboveWarningTemp')}</span>
											<span class="text-sm font-semibold text-warning-foreground">{formatMinutes(n.warning_temp_minutes)}</span>
										</div>
									{/if}
									{#if n.critical_comp_minutes > 0}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.aboveCriticalTemp')}</span>
											<span class="text-sm font-semibold text-destructive-foreground">{formatMinutes(n.critical_comp_minutes)}</span>
										</div>
									{/if}
									{#if n.temperature_sensors_c.length > 1}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.sensors')}</span>
											<span class="text-sm font-semibold">
												{n.temperature_sensors_c.map((t, i) => t == null ? `S${i + 1}: —` : `S${i + 1}: ${formatTemp(t)}`).join('  ')}
											</span>
										</div>
									{/if}
								</div>
							</div>
						{:else if expandedDisk === key && disk.scsi}
							{@const s = disk.scsi}
							{@const anyUncorrected = s.read_errors.uncorrected_total + s.write_errors.uncorrected_total + s.verify_errors.uncorrected_total > 0}
							<div class="mt-5 border-t border-border pt-4">
								<h4 class="mb-3 text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('disks.scsiHealth')}</h4>
								<div class="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3 lg:grid-cols-4">
									{#if s.transport_protocol}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.transport')}</span>
											<span class="text-sm font-semibold">{s.transport_protocol}</span>
										</div>
									{/if}
									{#if s.scsi_version}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.scsiVersion')}</span>
											<span class="text-sm font-semibold">{s.scsi_version}</span>
										</div>
									{/if}
									{#if s.rotation_rate != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.rotation')}</span>
											<span class="text-sm font-semibold">{s.rotation_rate === 0 ? 'SSD' : `${formatNumber(s.rotation_rate)} RPM`}</span>
										</div>
									{/if}
									{#if s.form_factor}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.formFactor')}</span>
											<span class="text-sm font-semibold">{s.form_factor}</span>
										</div>
									{/if}
									{#if s.drive_trip_temp_c != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.driveTripTemp')}</span>
											<span class="text-sm font-semibold">{formatTemp(s.drive_trip_temp_c)}</span>
										</div>
									{/if}
									{#if s.year_of_manufacture}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.manufactured')}</span>
											<span class="text-sm font-semibold">{s.year_of_manufacture}{s.week_of_manufacture ? ` ${i18n.t('disks.manufactureWeek', { week: s.week_of_manufacture })}` : ''}</span>
										</div>
									{/if}
									{#if s.grown_defect_list != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.grownDefects')}</span>
											<span class="text-sm font-semibold {s.grown_defect_list > 10 ? 'text-destructive-foreground' : s.grown_defect_list > 0 ? 'text-warning-foreground' : ''}" title={i18n.t('disks.grownDefectsTitle')}>{formatNumber(s.grown_defect_list)}</span>
										</div>
									{/if}
									{#if s.power_on_minutes_since_format != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.hoursSinceFormat')}</span>
											<span class="text-sm font-semibold">{formatNumber(Math.floor(s.power_on_minutes_since_format / 60))}h</span>
										</div>
									{/if}
									{#if s.start_stop_cycles != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.startStopCycles')}</span>
											<span class="text-sm font-semibold">
												{formatNumber(s.start_stop_cycles)}{#if s.start_stop_cycles_designed}<span class="text-xs text-muted-foreground"> / {formatNumber(s.start_stop_cycles_designed)}</span>{/if}
											</span>
										</div>
									{/if}
									{#if s.load_unload_cycles != null}
										<div class="flex flex-col">
											<span class="text-[0.7rem] uppercase text-muted-foreground">{i18n.t('disks.loadUnloadCycles')}</span>
											<span class="text-sm font-semibold">
												{formatNumber(s.load_unload_cycles)}{#if s.load_unload_cycles_designed}<span class="text-xs text-muted-foreground"> / {formatNumber(s.load_unload_cycles_designed)}</span>{/if}
											</span>
										</div>
									{/if}
								</div>

								<h5 class="mt-5 mb-2 text-[0.7rem] uppercase tracking-wide text-muted-foreground">{i18n.t('disks.ioErrorCounters')} {#if anyUncorrected}<span class="ml-2 rounded bg-destructive/15 px-1.5 py-0.5 text-[0.65rem] font-bold text-destructive-foreground">{i18n.t('disks.uncorrectedErrors')}</span>{/if}</h5>
								<table class="w-full text-xs">
									<thead>
										<tr>
											<th class="p-2 text-left text-[0.65rem] uppercase text-muted-foreground"></th>
											<th class="p-2 text-right text-[0.65rem] uppercase text-muted-foreground">{i18n.t('disks.colUncorrected')}</th>
											<th class="p-2 text-right text-[0.65rem] uppercase text-muted-foreground">{i18n.t('disks.colCorrected')}</th>
											<th class="p-2 text-right text-[0.65rem] uppercase text-muted-foreground">{i18n.t('disks.colGbProcessed')}</th>
										</tr>
									</thead>
									<tbody>
										{#each [{ label: i18n.t('disks.read'), e: s.read_errors }, { label: i18n.t('disks.write'), e: s.write_errors }, { label: i18n.t('disks.verify'), e: s.verify_errors }] as row}
											<tr class="border-t border-border/30">
												<td class="p-2 font-semibold">{row.label}</td>
												<td class="p-2 text-right font-mono {row.e.uncorrected_total > 0 ? 'font-bold text-destructive-foreground' : ''}">{formatNumber(row.e.uncorrected_total)}</td>
												<td class="p-2 text-right font-mono text-muted-foreground">{formatNumber(row.e.corrected_total)}</td>
												<td class="p-2 text-right font-mono text-muted-foreground">{formatNumber(row.e.gigabytes_processed, { maximumFractionDigits: 1 })}</td>
											</tr>
										{/each}
									</tbody>
								</table>

								{#if s.last_self_test}
									{@const t = s.last_self_test}
									<h5 class="mt-5 mb-2 text-[0.7rem] uppercase tracking-wide text-muted-foreground">{i18n.t('disks.selfTestHistory', { count: s.self_test_count })}</h5>
									<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
										<span class="font-semibold">{t.code}</span>
										<span class="rounded px-1.5 py-0.5 text-[0.7rem] font-bold {t.in_progress ? 'bg-info/15 text-info-foreground' : t.passed ? 'bg-success/15 text-success-foreground' : 'bg-warning/15 text-warning-foreground'}">
											{t.in_progress ? i18n.t('disks.inProgress') : t.passed ? i18n.t('disks.passed') : i18n.t('disks.aborted')}
										</span>
										<span class="text-xs text-muted-foreground">{t.result}</span>
										{#if t.power_on_hours != null && disk.power_on_hours != null}
											<span class="text-xs text-muted-foreground">
												— {i18n.t('disks.hoursAgo', { hours: formatNumber(disk.power_on_hours - t.power_on_hours) })}
											</span>
										{/if}
									</div>
								{/if}
							</div>
						{:else if expandedDisk === key}
							<p class="mt-4 text-sm text-muted-foreground">{i18n.t('disks.noSmartDetail')}</p>
						{/if}
					</CardContent>
				</Card>
			{/each}
		{/if}

	<!-- Topology tab -->
	{:else if activeTab === 'topology'}
		{#if smartProtocol?.enabled && disks.length > 0}
			{#each groupByController(disks) as group}
				{@const link = group.pcieLink}
				{@const linkMbps = link ? pcieTotalMbps(link) : null}
				{@const linkDowngraded = link ? pcieLinkDowngraded(link) : false}
				{@const chipsetIntegrated = !link && group.pci !== 'unknown'}
				<div class="mb-6">
					<div class="mb-3 flex items-baseline gap-3">
						<h3 class="text-sm font-semibold text-foreground">{group.name}</h3>
						<span class="rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">PCI {group.pci}</span>
						{#if link}
							<span
								class="rounded px-2 py-0.5 font-mono text-xs {linkDowngraded ? 'bg-warning/15 text-warning-foreground' : 'bg-muted text-muted-foreground'}"
								title={linkDowngraded
									? i18n.t('disks.linkDowngradedTitle', { speed: link.max_speed, width: link.max_width })
									: i18n.t('disks.linkTitle')}
							>
								{formatPcieLink(link)}{#if linkMbps != null} ({formatNumber(linkMbps)} MB/s){/if}
							</span>
						{:else if chipsetIntegrated}
							<span
								class="rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground italic"
								title={i18n.t('disks.chipsetTitle')}
							>
															{i18n.t('disks.chipsetIntegrated')}
						</span>
						{/if}
					</div>
					<table class="w-full text-sm">
						<thead>
							<tr>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colPort')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colDevice')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colModel')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colSerial')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.capacity')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colTemp')}</th>
								<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colHealth')}</th>
							</tr>
						</thead>
						<tbody>
							{#each group.disks as disk (diskKey(disk))}
								<tr class="border-b border-border">
									<td class="p-3 font-mono text-sm font-semibold">{disk.ata_port ?? '—'}</td>
									<td class="p-3 font-mono text-sm">{diskLabel(disk)}</td>
									<td class="p-3 text-sm">{disk.model}</td>
									<td class="p-3 font-mono text-xs text-muted-foreground">{disk.serial}</td>
									<td class="p-3 text-sm">{formatBytes(disk.capacity_bytes)}</td>
									<td class="p-3 text-sm {disk.temperature_c != null && disk.temperature_c > 55 ? 'text-destructive-foreground' : disk.temperature_c != null && disk.temperature_c > 45 ? 'text-warning-foreground' : ''}">
										{formatTemp(disk.temperature_c) ?? '—'}
									</td>
									<td class="p-3">
										<span class="rounded px-2 py-0.5 text-xs font-bold
											{disk.smart_status === 'UNAVAILABLE'
												? 'bg-muted text-muted-foreground'
												: disk.health_passed
													? 'bg-success/15 text-success-foreground'
													: 'bg-destructive/15 text-destructive-foreground'}">
											{disk.smart_status}
										</span>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/each}
		{:else}
			<!-- Show basic topology from block devices (no SMART needed) -->
			{@const wholeDiskDevices = blockDevices.filter(d => !d.path.match(/\d+$/) || d.dev_type === 'disk')}
			{#if wholeDiskDevices.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('disks.noDiskDevices')}</p>
			{:else}
				<table class="w-full text-sm">
					<thead>
						<tr>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colDevice')}</th>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colMedia')}</th>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colInterface')}</th>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.capacity')}</th>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.colFilesystem')}</th>
							<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('disks.mount')}</th>
						</tr>
					</thead>
					<tbody>
						{#each blockDevices as dev}
							<tr class="border-b border-border">
								<td class="p-3 font-mono text-sm">{dev.path}</td>
								<td class="p-3">{#if dev.dev_type === 'disk'}<Badge variant="secondary" class={deviceClassBadge(dev.media ?? '')}>{dev.media?.toUpperCase() ?? i18n.t('disks.unknown')}</Badge>{/if}</td>
								<td class="p-3 text-xs">{#if dev.dev_type === 'disk'}{dev.native_interface?.toUpperCase() ?? 'Unknown'}{#if dev.transport && dev.transport.toLowerCase() !== dev.native_interface}<span class="ml-1 text-muted-foreground">{i18n.t('disks.via', { transport: dev.transport.toUpperCase() })}</span>{/if}{/if}</td>
								<td class="p-3 text-sm">{formatBytes(dev.size_bytes)}</td>
								<td class="p-3 font-mono text-xs text-muted-foreground">{dev.fs_type ?? '—'}</td>
								<td class="p-3 font-mono text-xs text-muted-foreground">{dev.mount_point ?? '—'}</td>
							</tr>
						{/each}
					</tbody>
				</table>
				{#if !smartProtocol?.enabled}
					<p class="mt-3 text-xs text-muted-foreground">{i18n.t('disks.topologyHint')}</p>
				{/if}
			{/if}
		{/if}
	{/if}
{/if}
