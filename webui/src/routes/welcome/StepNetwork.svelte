<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';

	/**
	 * Step 3 — read-only view of the addresses this box currently has.
	 *
	 * There is deliberately no control here: network changes are destructive
	 * (they can cut the session that is showing the wizard) and belong to the
	 * Settings page, which owns the confirm-or-rollback transaction.
	 */
	let {
		addresses = null
	}: {
		/** `"eth0: 192.168.1.10/24"` lines; `null` while `system.network.get` is in flight. */
		addresses?: string[] | null;
	} = $props();
</script>

<div class="space-y-4">
	<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.network.body')}</p>

	{#if addresses === null}
		<p class="text-sm text-muted-foreground" aria-busy="true">{i18n.t('welcome.step.network.loading')}</p>
	{:else if addresses.length === 0}
		<p class="text-sm text-muted-foreground">{i18n.t('welcome.step.network.none')}</p>
	{:else}
		<h3 class="text-sm font-medium">{i18n.t('welcome.step.network.addressesHeading')}</h3>
		<ul class="space-y-1">
			{#each addresses as address (address)}
				<li class="rounded-md border border-border px-3 py-1.5 font-mono text-sm">{address}</li>
			{/each}
		</ul>
	{/if}

	<div>
		<Button href="/settings" variant="outline" size="sm">{i18n.t('welcome.step.network.manage')}</Button>
	</div>
</div>
