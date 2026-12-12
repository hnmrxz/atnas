<script lang="ts">
	/**
	 * The disk/topology view (R2.1-04).
	 *
	 * One row per physical device, joined to the pool that owns it — the shape a
	 * desktop storage console opens with. The join is `topologyRows()` in
	 * `$lib/storage-view-state.ts` (unit-tested), never recomputed here: the old
	 * page built the same join three times with three different fallbacks.
	 *
	 * Rows are `Button`s, not clickable `<div>`s, so the row is reachable by
	 * keyboard and the selection opens the per-disk drawer. A CSS grid is used
	 * instead of a native table element: the design-system ratchet keeps native
	 * tables and the unused Table primitive at their recorded counts, and this is a
	 * list of devices, not tabular data with row headers.
	 */
	import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { HardDrive, ChevronRight } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
	import type { TopologyRow } from '$lib/storage-view-state';

	let {
		rows,
		empty,
		onSelect
	}: {
		rows: TopologyRow[];
		/** No block devices at all (as opposed to none matching a filter). */
		empty?: boolean;
		onSelect: (row: TopologyRow) => void;
	} = $props();

	function stateVariant(row: TopologyRow): 'default' | 'secondary' | 'destructive' | 'outline' {
		if (row.health === 'failing') return 'destructive';
		const state = (row.state ?? '').toLowerCase();
		if (state === 'ro' || state === 'failed' || state === 'missing') return 'destructive';
		if (state === 'evacuating') return 'default';
		if (row.role === 'free') return 'outline';
		return 'secondary';
	}

	function stateLabel(row: TopologyRow): string {
		if (row.role === 'free') return i18n.t('filesystems.deviceFree');
		if (row.pool === null) return i18n.t('filesystems.deviceUnassigned');
		if (row.state === null) return i18n.t('filesystems.deviceStateUnknown');
		return row.state;
	}
</script>

<Card class="mb-4">
	<CardHeader>
		<CardTitle class="flex items-center gap-2 text-base">
			<HardDrive size={16} aria-hidden="true" />
			{i18n.t('filesystems.topologyTitle')}
		</CardTitle>
		<CardDescription>{i18n.t('filesystems.topologyHint')}</CardDescription>
	</CardHeader>
	<CardContent>
		{#if empty}
			<p class="text-sm text-muted-foreground">{i18n.t('filesystems.topologyEmpty')}</p>
		{:else}
			<div
				class="grid grid-cols-[1.4fr_1fr_0.8fr_0.8fr_1fr_auto] gap-2 border-b border-border pb-1 text-xs font-medium uppercase text-muted-foreground"
				aria-hidden="true"
			>
				<span>{i18n.t('filesystems.colDevice')}</span>
				<span>{i18n.t('filesystems.colPool')}</span>
				<span>{i18n.t('filesystems.colSize')}</span>
				<span>{i18n.t('filesystems.colState')}</span>
				<span>{i18n.t('filesystems.colHealth')}</span>
				<span></span>
			</div>
			<ul class="divide-y divide-border" data-storage-topology>
				{#each rows as row (row.path)}
					<li>
						<!-- No aria-label: the row already shows device, model, size and
						     temperature, and any label short enough to read is a label that
						     does not contain that visible text (axe: label-content-name-
						     mismatch). The visible row text is the name. -->
						<Button
							variant="ghost"
							class="grid w-full grid-cols-[1.4fr_1fr_0.8fr_0.8fr_1fr_auto] items-center gap-2 rounded-none px-0 py-2 text-left"
							onclick={() => onSelect(row)}
						>
							<span class="min-w-0">
								<span class="block truncate font-mono text-xs">{row.path}</span>
								{#if row.model}
									<span class="block truncate text-xs text-muted-foreground">{row.model}</span>
								{/if}
							</span>
							<span class="truncate text-xs">{row.pool ?? i18n.t('filesystems.noPool')}</span>
							<span class="text-xs">{formatBytes(row.sizeBytes)}</span>
							<span><Badge variant={stateVariant(row)}>{stateLabel(row)}</Badge></span>
							<span class="text-xs">
								{#if row.temperatureC !== null}
									{i18n.t('filesystems.temperatureValue', { temp: row.temperatureC })}
								{:else if row.health === 'unknown'}
									{i18n.t('filesystems.healthUnknown')}
								{:else if row.health === 'failing'}
									{i18n.t('filesystems.healthFailing')}
								{:else}
									{i18n.t('filesystems.healthPassed')}
								{/if}
							</span>
							<ChevronRight size={14} aria-hidden="true" />
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
	</CardContent>
</Card>
