<script lang="ts">
	/**
	 * Per-disk detail (R2.1-04) — a `ui/drawer` panel, not a page and not a
	 * second dialog implementation.
	 *
	 * What it shows for one physical device: which pool owns it and in which member
	 * slot, its bcachefs state, model / serial / firmware, size, and the SMART
	 * health the engine reports (status, temperature, power-on hours, the failing
	 * attributes). The destructive actions offered here are Remove and Evacuate;
	 * each renders its `RiskFacts` first and then opens the typed-name dialog via
	 * the callback the view passes, so the SAME `confirmDangerous` primitive gates
	 * them as everywhere else (no second modal).
	 *
	 * Why a drawer rather than an expanded row: the page's old inline expansion
	 * pushed every other pool off screen and could only show one device at a time.
	 * `Drawer` brings the focus trap, scroll lock, Escape-through-the-dismiss-stack
	 * and focus restore for free — DESKTOP.md §4.4's "one arbiter" rule.
	 */
	import { Drawer } from '$lib/components/ui/drawer';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
	import RiskPreview from './RiskPreview.svelte';
	import type { DiskHealth } from '$lib/types';
	import type { RiskFacts, TopologyRow } from '$lib/storage-view-state';

	let {
		open = $bindable(false),
		row,
		poolName,
		health,
		risk,
		canMutate,
		onClose,
		onRemove,
		onEvacuate
	}: {
		open?: boolean;
		row: TopologyRow | null;
		poolName: string | null;
		/** SMART detail for this device, when the engine reported any. */
		health: DiskHealth | null;
		/** The preview for the action that is currently reachable. */
		risk: RiskFacts | null;
		canMutate: boolean;
		/** Every close path (Escape, backdrop, the X) funnels here. */
		onClose: () => void;
		onRemove: () => void;
		onEvacuate: () => void;
	} = $props();

	/** The eight attributes worth reading first; SMART tables are ~30 rows. */
	const ATTRIBUTES = [5, 187, 188, 194, 196, 197, 198, 199];

	let showAllAttributes = $state(false);
	const allAttributes = $derived(health?.attributes ?? []);
	const keyAttributes = $derived(
		allAttributes.filter((attribute) => ATTRIBUTES.includes(attribute.id)).slice(0, 8)
	);
	const shownAttributes = $derived(
		showAllAttributes ? allAttributes : keyAttributes
	);
	const hasMoreAttributes = $derived(allAttributes.length > keyAttributes.length);

	const removable = $derived(
		row !== null && row.role === 'member' && row.state !== 'evacuating' && poolName !== null
	);
</script>

<Drawer
	bind:open
	title={i18n.t('filesystems.diskDetailTitle', { device: row?.path ?? '' })}
	description={i18n.t('filesystems.diskDetailHint')}
	onOpenChange={(next) => {
		// One close path: the view owns `detailDevice`, so Escape / the backdrop /
		// the X must clear it rather than leaving a panel the parent thinks is shut.
		if (!next) onClose();
	}}
>
	{#if row}
		<dl class="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
			<dt class="text-muted-foreground">{i18n.t('filesystems.colPool')}</dt>
			<dd>{poolName ?? i18n.t('filesystems.noPool')}</dd>

			{#if row.memberIndex !== null}
				<dt class="text-muted-foreground">{i18n.t('filesystems.memberSlot')}</dt>
				<dd>{row.memberIndex}</dd>
			{/if}

			<dt class="text-muted-foreground">{i18n.t('filesystems.colState')}</dt>
			<dd>{row.state ?? i18n.t('filesystems.deviceStateUnknown')}</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.colSize')}</dt>
			<dd>{formatBytes(row.sizeBytes)}</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.model')}</dt>
			<dd>{row.model ?? health?.model ?? i18n.t('filesystems.unknownValue')}</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.serial')}</dt>
			<dd class="font-mono text-xs">{row.serial ?? health?.serial ?? i18n.t('filesystems.unknownValue')}</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.firmware')}</dt>
			<dd class="font-mono text-xs">{health ? (health.firmware || i18n.t('filesystems.unknownValue')) : i18n.t('filesystems.notReported')}</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.smartStatus')}</dt>
			<dd>
				{#if health}
					<Badge variant={health.health_passed ? 'secondary' : 'destructive'}>
						{health.smart_status || (health.health_passed ? i18n.t('filesystems.healthPassed') : i18n.t('filesystems.healthFailing'))}
					</Badge>
				{:else}
					<Badge variant="outline">{i18n.t('filesystems.smartUnavailable')}</Badge>
				{/if}
			</dd>

			<dt class="text-muted-foreground">{i18n.t('filesystems.temperature')}</dt>
			<dd>
				{#if health && health.temperature_c !== null}
					{i18n.t('filesystems.temperatureValue', { temp: health.temperature_c })}
				{:else}
					{i18n.t('filesystems.temperatureUnavailable')}
				{/if}
			</dd>

			{#if health}
				{#if health.power_on_hours !== null}
					<dt class="text-muted-foreground">{i18n.t('filesystems.powerOnHours')}</dt>
					<dd>{i18n.t('filesystems.powerOnHoursValue', { hours: health.power_on_hours })}</dd>
				{/if}
			{/if}
		</dl>

		{#if allAttributes.length > 0}
			<div class="mt-4">
				<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
					<h3 class="text-sm font-medium">{i18n.t('filesystems.smartAttributes')}</h3>
					{#if hasMoreAttributes}
						<Button size="xs" variant="ghost" onclick={() => (showAllAttributes = !showAllAttributes)}>
							{showAllAttributes
								? i18n.t('filesystems.showKeySmart')
								: i18n.t('filesystems.showAllSmart', { count: allAttributes.length })}
						</Button>
					{/if}
				</div>
				<ul class="space-y-1 text-xs" data-storage-smart>
					{#each shownAttributes as attribute (attribute.id)}
						<li class="grid grid-cols-[1.6fr_0.6fr_0.6fr_0.6fr] gap-2 border-b border-border py-1">
							<span class="truncate">{attribute.name}</span>
							<span>{attribute.value}</span>
							<span>{attribute.worst}</span>
							<span class={attribute.failing ? 'text-destructive-foreground' : 'text-muted-foreground'}>
								{attribute.failing ? i18n.t('filesystems.healthFailing') : i18n.t('filesystems.healthPassed')}
							</span>
						</li>
					{/each}
				</ul>
			</div>
		{:else}
			<div class="mt-4">
				<h3 class="mb-2 text-sm font-medium">{i18n.t('filesystems.smartAttributes')}</h3>
				<p class="text-xs text-muted-foreground" data-storage-smart-unavailable>
					{i18n.t('filesystems.smartAttributesUnavailable')}
				</p>
			</div>
		{/if}

		{#if risk}
			<div class="mt-4">
				<RiskPreview facts={risk} />
			</div>
		{/if}

		{#if removable}
			<div class="mt-4 flex flex-wrap gap-2">
				<Button size="sm" variant="secondary" disabled={!canMutate} onclick={onEvacuate}>
					{i18n.t('filesystems.evacuate')}
				</Button>
				<Button size="sm" variant="destructive" disabled={!canMutate} onclick={onRemove}>
					{i18n.t('filesystems.removeDevice')}
				</Button>
			</div>
			{#if !canMutate}
				<p class="mt-2 text-xs text-muted-foreground">{i18n.t('filesystems.cannotChange')}</p>
			{/if}
		{/if}
	{/if}
</Drawer>
