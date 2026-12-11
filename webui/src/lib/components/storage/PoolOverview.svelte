<script lang="ts">
	/**
	 * The Storage window's overview strip (R2.1-04).
	 *
	 * Five KPI cards over the pool inventory: how many pools exist, how many are
	 * healthy / degraded / down, how much capacity is used out of usable, how much
	 * is free, and whether a scrub is running. Every number comes from
	 * `storageOverview()` in `$lib/storage-view-state.ts` — a pure function with
	 * its own test — so the strip cannot disagree with the pool cards below it.
	 *
	 * Presentation only: no RPC, no state, no click targets. The buttons that
	 * change anything live in the pool cards, where the action has a subject.
	 */
	import { Card, CardContent, CardDescription, CardTitle } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
	import type { StorageOverview } from '$lib/storage-view-state';

	let { overview }: { overview: StorageOverview } = $props();

	/** Degraded + faulted: the pools that will lose data on the next failure. */
	const unhealthy = $derived(overview.degraded + overview.faulted);
</script>

<div class="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-storage-overview>
	<Card>
		<CardContent class="pt-4">
			<CardDescription class="text-xs font-medium">{i18n.t('filesystems.overviewPools')}</CardDescription>
			<div class="mt-1 flex items-baseline gap-2">
				<CardTitle class="text-2xl">{overview.pools}</CardTitle>
				{#if unhealthy > 0}
					<Badge variant="destructive">{i18n.t('filesystems.overviewUnhealthy', { n: unhealthy })}</Badge>
				{:else}
					<Badge variant="secondary">{i18n.t('filesystems.healthOnline')}</Badge>
				{/if}
			</div>
			<p class="mt-1 text-xs text-muted-foreground">
				{overview.online}
				{i18n.t('filesystems.healthOnline')} ·
				{overview.degraded}
				{i18n.t('filesystems.healthDegraded')} ·
				{overview.unmounted}
				{i18n.t('filesystems.healthUnmounted')}
			</p>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="pt-4">
			<CardDescription class="text-xs font-medium">{i18n.t('filesystems.overviewCapacity')}</CardDescription>
			<div class="mt-1 flex items-baseline gap-2">
				<CardTitle class="text-2xl">{formatBytes(overview.usedBytes)}</CardTitle>
				<span class="text-sm text-muted-foreground">
					{i18n.t('filesystems.overviewOfTotal', { total: formatBytes(overview.usableBytes) })}
				</span>
			</div>
			<p class="mt-1 text-xs text-muted-foreground">
				{i18n.t('filesystems.overviewUsedPercent', { percent: overview.usedPercent })}
			</p>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="pt-4">
			<CardDescription class="text-xs font-medium">{i18n.t('filesystems.overviewFree')}</CardDescription>
			<div class="mt-1 flex items-baseline gap-2">
				<CardTitle class="text-2xl">{formatBytes(overview.availableBytes)}</CardTitle>
			</div>
			<p class="mt-1 text-xs text-muted-foreground">
				{i18n.t('filesystems.overviewRaw', { raw: formatBytes(overview.rawBytes) })}
			</p>
		</CardContent>
	</Card>

	<Card>
		<CardContent class="pt-4">
			<CardDescription class="text-xs font-medium">{i18n.t('filesystems.overviewScrub')}</CardDescription>
			<div class="mt-1 flex items-baseline gap-2">
				<CardTitle class="text-2xl">{overview.scrubbing}</CardTitle>
				{#if overview.scrubbing > 0}
					<Badge>{i18n.t('filesystems.overviewScrubRunning', { n: overview.scrubbing })}</Badge>
				{:else}
					<Badge variant="secondary">{i18n.t('filesystems.overviewScrubIdle')}</Badge>
				{/if}
			</div>
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.overviewScrubHint')}</p>
		</CardContent>
	</Card>
</div>
