<script lang="ts">
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import type { DiskHealth, Filesystem, FilesystemDevice, FsDeviceUsage, FsUsage } from '$lib/types';
	import { formatBytes, formatPercent } from '$lib/format';
	import { formatTemp } from '$lib/temperature.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Card, CardContent, CardHeader, CardTitle } from '$lib/components/ui/card';
	import { Database, TriangleAlert } from '@lucide/svelte';

	type DiskRate = { readRate: number; writeRate: number };
	let { filesystems, loaded = true, usages, health, rates, density }: {
		filesystems: Filesystem[];
		loaded?: boolean;
		usages: Record<string, FsUsage>;
		health: DiskHealth[];
		rates: Map<string, DiskRate>;
		density: DashboardDensity;
	} = $props();

	function deviceName(path: string): string {
		return path.split('/').filter(Boolean).at(-1) ?? path;
	}

	function usageFor(filesystem: Filesystem, device: FilesystemDevice): FsDeviceUsage | undefined {
		return usages[filesystem.name]?.devices.find((usage) =>
			usage.path === device.path || deviceName(usage.path) === deviceName(device.path)
		);
	}

	function healthEntriesFor(device: FilesystemDevice): DiskHealth[] {
		return health.filter((disk) => disk.device === device.path || deviceName(disk.device) === deviceName(device.path));
	}

	function healthFor(device: FilesystemDevice): DiskHealth | undefined {
		const matches = healthEntriesFor(device);
		return matches.length === 1 ? matches[0] : undefined;
	}

	function smartFailed(device: FilesystemDevice): boolean {
		return healthEntriesFor(device).some((disk) => disk.smart_status !== 'UNAVAILABLE' && !disk.health_passed);
	}

	function smartUnavailable(device: FilesystemDevice): boolean {
		const matches = healthEntriesFor(device);
		return matches.length > 0 && matches.every((disk) => disk.smart_status === 'UNAVAILABLE');
	}

	function standby(device: FilesystemDevice): boolean {
		const matches = healthEntriesFor(device);
		return matches.length > 0 && matches.every((disk) => disk.standby);
	}

	function rateFor(device: FilesystemDevice): DiskRate | undefined {
		return rates.get(deviceName(device.path));
	}

	function filesystemState(filesystem: Filesystem): { label: string; className: string } {
		if (filesystem.devices.some((device) => device.missing)) return { label: i18n.t('dashboard.storage.state.missingMember'), className: 'text-destructive-foreground' };
		if (!filesystem.mounted) return { label: i18n.t('dashboard.storage.state.unmounted'), className: 'text-warning-foreground' };
		if (filesystem.devices.some((device) => device.state === 'failed' || smartFailed(device))) return { label: i18n.t('dashboard.storage.state.failedMember'), className: 'text-destructive-foreground' };
		if (filesystem.devices.some((device) => device.state === 'ro')) return { label: i18n.t('dashboard.storage.state.readOnlyMember'), className: 'text-warning-foreground' };
		if (filesystem.devices.some((device) => device.state === 'evacuating')) return { label: i18n.t('dashboard.storage.state.evacuating'), className: 'text-warning-foreground' };
		if (filesystem.devices.some((device) => (device.read_errors ?? 0) + (device.write_errors ?? 0) + (device.checksum_errors ?? 0) > 0)) return { label: i18n.t('dashboard.storage.state.errorsRecorded'), className: 'text-warning-foreground' };
		if (filesystem.used_bytes + filesystem.available_bytes <= 0) return { label: i18n.t('dashboard.storage.state.capacityUnavailable'), className: 'text-warning-foreground' };
		return { label: i18n.t('dashboard.storage.state.healthy'), className: 'text-success-foreground' };
	}

	function deviceState(device: FilesystemDevice): { label: string; className: string } {
		if (device.missing) return { label: i18n.t('dashboard.storage.device.missing'), className: 'border-destructive/15 bg-destructive/15 text-destructive-foreground' };
		if (smartFailed(device)) return { label: i18n.t('dashboard.storage.device.smartFailed'), className: 'border-destructive/15 bg-destructive/15 text-destructive-foreground' };
		if (device.state === 'failed') return { label: i18n.t('dashboard.storage.device.failed'), className: 'border-destructive/15 bg-destructive/15 text-destructive-foreground' };
		if (device.state === 'evacuating') return { label: i18n.t('dashboard.storage.device.evacuating'), className: 'border-amber-700 bg-warning/15 text-warning-foreground' };
		if (device.state === 'ro') return { label: i18n.t('dashboard.storage.device.readOnly'), className: 'border-amber-700 bg-warning/15 text-warning-foreground' };
		if (standby(device)) return { label: i18n.t('dashboard.storage.device.standby'), className: 'border-info/15 bg-info/15 text-info-foreground' };
		if (smartUnavailable(device)) return { label: i18n.t('dashboard.storage.device.smartUnavailable'), className: 'border-border bg-muted text-muted-foreground' };
		return { label: device.state ?? i18n.t('dashboard.storage.device.online'), className: 'border-success/15 bg-success/15 text-success-foreground' };
	}

	function policy(filesystem: Filesystem): string {
		const data = filesystem.options.erasure_code
			? i18n.t('dashboard.storage.policyEc')
			: i18n.t('dashboard.storage.policyData', { count: filesystem.options.data_replicas ?? 1 });
		return `${data} - ${i18n.t('dashboard.storage.policyMetadata', { count: filesystem.options.metadata_replicas ?? 1 })}`;
	}

	function barColor(percent: number): string {
		if (percent > 90) return 'bg-red-500';
		if (percent > 75) return 'bg-amber-500';
		return 'bg-emerald-500';
	}
</script>

<Card class="overflow-hidden">
	<CardHeader class={density === 'compact' ? 'px-4 py-2.5' : 'pb-2'}>
		<CardTitle class="flex items-center justify-between gap-3 text-xs uppercase tracking-wide text-muted-foreground">
			<span class="flex items-center gap-2"><Database class="h-4 w-4" /> {i18n.t('dashboard.widget.storage')}</span>
			<a href="/filesystems" class="normal-case tracking-normal text-primary hover:underline">{i18n.t('dashboard.storage.manage')}</a>
		</CardTitle>
	</CardHeader>
	<CardContent class="p-0">
		{#if !loaded && filesystems.length === 0}
			<div class="px-4 pb-4 text-sm text-muted-foreground">{i18n.t('dashboard.storage.unavailable')}</div>
		{:else if filesystems.length === 0}
			<div class="px-4 pb-4 text-sm text-muted-foreground">{i18n.t('dashboard.storage.none')}</div>
		{:else}
			<div class="divide-y divide-border">
				{#each filesystems as filesystem (filesystem.uuid)}
					{@const state = filesystemState(filesystem)}
					{@const userCapacity = filesystem.used_bytes + filesystem.available_bytes}
					{@const usedPercent = userCapacity > 0 ? filesystem.used_bytes / userCapacity * 100 : 0}
					<section>
						<div class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-muted/35 px-4 py-2.5">
							<div class="min-w-36"><div class="flex items-center gap-2"><a href="/filesystems" class="font-semibold hover:text-primary">{filesystem.name}</a>{#if state.label !== i18n.t('dashboard.storage.state.healthy')}<TriangleAlert class="h-3.5 w-3.5 text-warning-foreground" />{/if}</div><div class="text-[0.68rem] text-muted-foreground">{policy(filesystem)}</div></div>
							<div class="min-w-48 flex-1">
								{#if userCapacity > 0}
									<div class="mb-1 flex justify-between text-xs tabular-nums"><span>{i18n.t('dashboard.storage.used', { size: formatBytes(filesystem.used_bytes) })}</span><span class="text-muted-foreground">{i18n.t('dashboard.storage.available', { size: formatBytes(filesystem.available_bytes), percent: formatPercent(filesystem.used_bytes, userCapacity) })}</span></div><div class="h-1.5 overflow-hidden rounded-full bg-secondary"><div class="h-full rounded-full {barColor(usedPercent)}" style="width: {Math.min(100, usedPercent)}%"></div></div>
								{:else}
									<div class="text-xs text-muted-foreground">{i18n.t('dashboard.storage.capacityUnavailable')}</div>
								{/if}
							</div>
							<span class="text-xs font-medium {state.className}">{state.label}</span>
						</div>
						<div class="overflow-x-auto">
							<table class="w-full min-w-[760px] text-left text-xs">
								<caption class="sr-only">{i18n.t('dashboard.storage.membersCaption', { name: filesystem.name })}</caption>
								<thead class="text-[0.65rem] uppercase tracking-wide text-muted-foreground"><tr><th class="px-4 py-1.5 font-medium">{i18n.t('dashboard.storage.col.device')}</th><th class="px-3 py-1.5 font-medium">{i18n.t('dashboard.storage.col.state')}</th><th class="px-3 py-1.5 text-right font-medium">{i18n.t('dashboard.storage.col.rawSize')}</th><th class="px-3 py-1.5 text-right font-medium">{i18n.t('dashboard.storage.col.allocation')}</th><th class="px-3 py-1.5 text-right font-medium">{i18n.t('dashboard.storage.col.unallocated')}</th><th class="px-3 py-1.5 text-right font-medium">{i18n.t('dashboard.storage.col.readWrite')}</th><th class="px-4 py-1.5 text-right font-medium">{i18n.t('dashboard.storage.col.temp')}</th></tr></thead>
								<tbody class="divide-y divide-border/70">
									{#each filesystem.devices as device (device.uuid ?? device.path)}
										{@const usage = usageFor(filesystem, device)}
										{@const disk = healthFor(device)}
										{@const rate = rateFor(device)}
										{@const memberState = deviceState(device)}
										{@const allocationPercent = usage && usage.total_bytes > 0 ? usage.used_bytes / usage.total_bytes * 100 : 0}
										<tr class="hover:bg-muted/20">
											<td class={density === 'compact' ? 'px-4 py-1.5' : 'px-4 py-2.5'}><div class="flex items-center gap-2"><span class="font-mono font-semibold">{device.path}</span>{#if device.label}<span class="rounded bg-primary/10 px-1.5 py-0.5 text-[0.65rem] text-primary">{device.label}</span>{/if}</div><div class="mt-0.5 text-[0.65rem] text-muted-foreground">{i18n.t('dashboard.storage.member', { index: device.member_index ?? '-' })}{device.durability === 0 ? i18n.t('dashboard.storage.cacheDurability') : ''}</div></td>
											<td class="px-3"><span class="rounded border px-1.5 py-0.5 text-[0.65rem] {memberState.className}">{memberState.label}</span></td>
											<td class="px-3 text-right tabular-nums">{usage ? formatBytes(usage.total_bytes) : disk ? formatBytes(disk.capacity_bytes) : '-'}</td>
											<td class="px-3 text-right"><div class="tabular-nums">{usage ? formatBytes(usage.used_bytes) : '-'}</div>{#if usage}<div class="ml-auto mt-1 h-1 w-20 overflow-hidden rounded-full bg-secondary"><div class="h-full rounded-full {barColor(allocationPercent)}" style="width: {Math.min(100, allocationPercent)}%"></div></div>{/if}</td>
											<td class="px-3 text-right tabular-nums text-muted-foreground">{usage ? formatBytes(usage.free_bytes) : '-'}</td>
											<td class="px-3 text-right tabular-nums"><span class="text-info-foreground">{rate ? formatBytes(rate.readRate) + '/s' : '-'}</span><span class="mx-1 text-muted-foreground">/</span><span class="text-violet-400">{rate ? formatBytes(rate.writeRate) + '/s' : '-'}</span></td>
											<td title={disk?.standby ? i18n.t('dashboard.storage.lastReading') : undefined} class="px-4 text-right font-medium {smartFailed(device) ? 'text-destructive-foreground' : disk?.standby ? 'text-muted-foreground' : disk?.temperature_c != null && disk.temperature_c >= 50 ? 'text-warning-foreground' : disk?.temperature_c != null ? 'text-success-foreground' : 'text-muted-foreground'}">{formatTemp(disk?.temperature_c ?? null) ?? '-'}</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					</section>
				{/each}
			</div>
		{/if}
	</CardContent>
</Card>
