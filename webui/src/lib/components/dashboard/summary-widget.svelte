<script lang="ts">
	import type { DashboardDensity } from '$lib/dashboard.svelte';
	import type { Filesystem, SystemStats } from '$lib/types';
	import { formatBytes, formatFixed, formatPercent } from '$lib/format';
	import { formatTemp, tempUnit } from '$lib/temperature.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Card, CardContent } from '$lib/components/ui/card';

	let { kind, stats = null, filesystems = [], filesystemsLoaded = true, density }: {
		kind: 'cpu_load' | 'memory_usage' | 'cpu_status' | 'storage_summary';
		stats?: SystemStats | null;
		filesystems?: Filesystem[];
		filesystemsLoaded?: boolean;
		density: DashboardDensity;
	} = $props();

	function cpuPercent(): number {
		return stats ? Math.min(100, (stats.cpu.load_1 / stats.cpu.count) * 100) : 0;
	}

	function memoryPercent(): number {
		return stats && stats.memory.total_bytes > 0 ? (stats.memory.used_bytes / stats.memory.total_bytes) * 100 : 0;
	}

	function cpuTemperatureScale(): number {
		return stats?.cpu.temp_c == null ? 0 : Math.min(100, Math.max(0, stats.cpu.temp_c));
	}

	function cpuTemperatureScaleLabel(): string {
		return tempUnit.current === 'fahrenheit'
			? i18n.t('dashboard.summary.cpuScaleF')
			: i18n.t('dashboard.summary.cpuScaleC');
	}

	function totalStorage(): { used: number; total: number; unknown: number } {
		return filesystems.reduce((total, filesystem) => {
			const capacity = Math.max(0, filesystem.used_bytes + filesystem.available_bytes);
			const known = filesystem.mounted && capacity > 0;
			return {
				used: total.used + (known ? Math.max(0, filesystem.used_bytes) : 0),
				total: total.total + (known ? capacity : 0),
				unknown: total.unknown + (known ? 0 : 1),
			};
		}, { used: 0, total: 0, unknown: 0 });
	}

	function barColor(percent: number): string {
		if (percent > 90) return 'bg-red-500';
		if (percent > 75) return 'bg-amber-500';
		return 'bg-primary';
	}

	let storage = $derived(totalStorage());

	function filesystemSummary(): string {
		const base = filesystems.length === 1
			? i18n.t('dashboard.summary.fsCountOne')
			: i18n.t('dashboard.summary.fsCountMany', { count: filesystems.length });
		return storage.unknown > 0 ? base + i18n.t('dashboard.summary.unknownCount', { count: storage.unknown }) : base;
	}
</script>

<Card class="h-full {density === 'compact' ? 'gap-0 py-0' : ''}">
	<CardContent class={density === 'compact' ? 'px-4 py-3' : 'pt-4 pb-3'}>
		{#if kind === 'cpu_load'}
			<div class="text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.summary.cpuLoad')}</div>
			{#if stats}
				<div class="mt-1 flex items-baseline gap-2"><span class="text-2xl font-bold">{formatFixed(stats.cpu.load_1, 2)}</span><span class="text-xs text-muted-foreground">{i18n.t('dashboard.summary.cores', { count: stats.cpu.count })}</span></div>
				<div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"><div class="h-full rounded-full {barColor(cpuPercent())}" style="width: {cpuPercent()}%"></div></div>
				<div class="mt-1.5 flex justify-between text-xs tabular-nums text-muted-foreground"><span>5m {formatFixed(stats.cpu.load_5, 2)}</span><span>15m {formatFixed(stats.cpu.load_15, 2)}</span></div>
			{:else}
				<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.unavailable')}</div>
			{/if}
		{:else if kind === 'memory_usage'}
			<div class="text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.summary.memory')}</div>
			{#if stats}
				<div class="mt-1 flex flex-wrap items-baseline gap-x-2"><span class="text-2xl font-bold">{formatPercent(stats.memory.used_bytes, stats.memory.total_bytes)}</span><span class="text-xs text-muted-foreground">{formatBytes(stats.memory.used_bytes)} / {formatBytes(stats.memory.total_bytes)}</span></div>
				<div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"><div class="h-full rounded-full {barColor(memoryPercent())}" style="width: {memoryPercent()}%"></div></div>
				{#if stats.memory.bcachefs_btree_cache_bytes != null}<div class="mt-1.5 truncate text-xs text-muted-foreground" title={i18n.t('dashboard.summary.btreeCacheTitle')}>{i18n.t('dashboard.summary.btreeCache', { size: formatBytes(stats.memory.bcachefs_btree_cache_bytes) })}</div>{/if}
			{:else}
				<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.unavailable')}</div>
			{/if}
		{:else if kind === 'cpu_status'}
			<div class="text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.summary.cpu')}</div>
			{#if stats && (stats.cpu.temp_c != null || stats.cpu.freq_mhz != null)}
				<div class="mt-1 text-2xl font-bold">{formatTemp(stats.cpu.temp_c) ?? '-'}</div>
				{#if stats.cpu.temp_c != null}<div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary" aria-hidden="true"><div class="h-full rounded-full bg-primary" style="width: {cpuTemperatureScale()}%"></div></div>{/if}
				<div class="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
					<span class="min-w-0 truncate">{stats.cpu.freq_mhz != null ? (stats.cpu.freq_mhz >= 1000 ? formatFixed(stats.cpu.freq_mhz / 1000, 1) + ' GHz' : stats.cpu.freq_mhz + ' MHz') : ''}{stats.cpu.governor ? ` - ${stats.cpu.governor}` : ''}</span>
					{#if stats.cpu.temp_c != null}<span class="shrink-0 text-[0.6rem] uppercase">{cpuTemperatureScaleLabel()}</span>{/if}
				</div>
			{:else}
				<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.unavailable')}</div>
				<div class="mt-2 text-xs text-muted-foreground">{i18n.t('dashboard.summary.cpuDetail')}</div>
			{/if}
		{:else}
			<div class="text-xs uppercase tracking-wide text-muted-foreground">{i18n.t('dashboard.summary.storage')}</div>
			{#if !filesystemsLoaded}
				<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.unavailable')}</div>
				<div class="mt-2 text-xs text-muted-foreground">{i18n.t('dashboard.summary.fsInventoryUnavailable')}</div>
			{:else if filesystems.length > 0}
				{#if storage.total > 0}
					<div class="mt-1 flex flex-wrap items-baseline gap-x-2"><span class="text-2xl font-bold">{formatPercent(storage.used, storage.total)}</span><span class="text-xs text-muted-foreground">{formatBytes(storage.used)} / {formatBytes(storage.total)}</span></div>
					<div class="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"><div class="h-full rounded-full {barColor(storage.used / storage.total * 100)}" style="width: {storage.used / storage.total * 100}%"></div></div>
				{:else}
					<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.unavailable')}</div>
				{/if}
				<div class="mt-1.5 text-xs text-muted-foreground">{filesystemSummary()}</div>
			{:else}
				<div class="mt-1 text-2xl font-bold text-muted-foreground">{i18n.t('dashboard.summary.noFilesystems')}</div>
				<div class="mt-2 text-xs text-muted-foreground">{i18n.t('dashboard.summary.storageHint')}</div>
			{/if}
		{/if}
	</CardContent>
</Card>
