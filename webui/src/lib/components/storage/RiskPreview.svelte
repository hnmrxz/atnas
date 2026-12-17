<script lang="ts">
	/**
	 * The risk preview shared by every destructive Storage action (R2.1-04).
	 *
	 * This component renders the DATA half of a confirmation: `RiskFacts` from
	 * `$lib/storage-view-state.ts` (pool, member devices, capacity, subvolumes,
	 * engine-enumerated dependents, partitions that will be erased). It exists so
	 * the operator can read what disappears BEFORE the typed-name dialog appears,
	 * and so the same facts feed both surfaces instead of being re-derived.
	 *
	 * It is presentation only. It never authorizes anything; the `serverGuarded`
	 * note is rendered verbatim so the UI cannot imply that this panel — or the
	 * dialog — is the safety boundary.
	 */
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
	import type { RiskFacts } from '$lib/storage-view-state';

	let { facts }: { facts: RiskFacts } = $props();

	const introKey = $derived(
		facts.kind === 'format'
			? 'filesystems.riskFormatIntro'
			: facts.kind === 'destroy'
				? 'filesystems.riskDestroyIntro'
				: facts.kind === 'forget'
					? 'filesystems.riskForgetIntro'
					: facts.kind === 'remove'
						? 'filesystems.riskRemoveIntro'
						: facts.kind === 'force-remove'
							? 'filesystems.riskForceRemoveIntro'
							: 'filesystems.riskEvacuateIntro'
	);
</script>

<div
	class="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"
	data-storage-risk={facts.kind}
>
	<p class="font-medium text-destructive-foreground">{i18n.t('filesystems.riskTitle')}</p>
	<p class="mt-1 text-muted-foreground">{i18n.t(introKey, { pool: facts.pool ?? '' })}</p>
	<ul class="mt-2 space-y-1 text-xs text-muted-foreground">
		{#each facts.devices as device (device.path)}
			<li class="font-mono">
				{device.path}
				{#if device.size}&middot; {device.size}{/if}
				{#if device.model}&middot; {device.model}{/if}
			</li>
		{/each}
		{#if facts.capacity && facts.capacity.usedBytes > 0}
			<li>
				{i18n.t('filesystems.riskCapacity', {
					used: formatBytes(facts.capacity.usedBytes),
					total: formatBytes(facts.capacity.usableBytes)
				})}
			</li>
		{/if}
		{#if facts.subvolumes.length > 0}
			<li>{i18n.t('filesystems.riskSubvolumes', { names: facts.subvolumes.join(', ') })}</li>
		{/if}
		{#each facts.dependents as line (line)}
			<li class="font-mono">{line}</li>
		{/each}
		{#if facts.children.length > 0}
			<li>{i18n.t('filesystems.riskChildren', { children: facts.children.join(', ') })}</li>
		{/if}
	</ul>
	{#if facts.redundancy}
		<div
			class="mt-3 rounded-md border border-border bg-background/70 p-2.5"
			data-storage-redundancy={facts.redundancy.status}>
			<p class="text-xs font-semibold">{i18n.t('filesystems.redundancyTitle')}</p>
			{#if facts.redundancy.status === 'unknown'}
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('filesystems.redundancyUnknown')}</p>
			{:else}
				<p class="mt-1 text-xs text-muted-foreground">
					{i18n.t('filesystems.redundancyLine', {
						before: facts.redundancy.healthyBefore,
						after: facts.redundancy.healthyAfter,
						replicas: facts.redundancy.requiredReplicas ?? 0
					})}
				</p>
				<p class="mt-0.5 text-xs text-muted-foreground">
					{i18n.t('filesystems.redundancyTolerance', {
						before: facts.redundancy.toleranceBefore ?? 0,
						after: facts.redundancy.toleranceAfter ?? 0
					})}
				</p>
				<p class="mt-1 text-xs {facts.redundancy.status === 'at-risk' ? 'font-semibold text-destructive-foreground' : 'text-foreground'}">
					{i18n.t(
						facts.redundancy.status === 'at-risk'
							? 'filesystems.redundancyAtRisk'
							: facts.redundancy.status === 'degraded'
								? 'filesystems.redundancyDegraded'
								: 'filesystems.redundancyUnchanged'
					)}
				</p>
			{/if}
			<p class="mt-1 text-[0.6875rem] text-muted-foreground">{i18n.t('filesystems.redundancyBasis')}</p>
		</div>
	{/if}
	<p class="mt-2 text-xs text-muted-foreground">{i18n.t('filesystems.riskServerGuard')}</p>
	<p class="mt-1 text-xs">
		{i18n.t('filesystems.riskTypeToConfirm', { token: facts.token })}
	</p>
</div>
