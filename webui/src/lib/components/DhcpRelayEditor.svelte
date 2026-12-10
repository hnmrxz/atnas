<script lang="ts">
	import type { DhcpRelayConfig, NetworkState } from '$lib/types';
	import { i18n } from '$lib/i18n/i18n.svelte';
	interface Props {
		value?: DhcpRelayConfig | null;
		networkState: NetworkState | null;
		bridgeName: string;
		onchange?: () => void;
	}
	let { value = $bindable(null), networkState, bridgeName, onchange }: Props = $props();
	const upstreams = $derived(networkState?.interfaces.filter(i =>
		i.name !== bridgeName && i.name !== 'lo' && i.kind !== 'bridge' && i.ipv4_addresses.length > 0 &&
		!networkState?.config.bridges.some(b => b.members.includes(i.name)) &&
		!networkState?.config.bonds.some(b => b.members.includes(i.name))
	) ?? []);
</script>

<div class="space-y-2 rounded-md border border-input p-3">
	<label class="flex items-center gap-2 text-sm">
		<input type="checkbox" checked={value != null} onchange={(event) => {
			value = event.currentTarget.checked ? { server: '', upstream: upstreams[0]?.name ?? '' } : null;
			onchange?.();
		}} />
		{i18n.t('components.dhcpRelay.enable')}
	</label>
	{#if value}
		<label class="block text-xs text-muted-foreground">{i18n.t('components.dhcpRelay.serverLabel')}
			<input bind:value={value.server} oninput={() => onchange?.()} placeholder="10.10.20.97" class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
		</label>
		<label class="block text-xs text-muted-foreground">{i18n.t('components.dhcpRelay.upstreamLabel')}
			<select bind:value={value.upstream} onchange={() => onchange?.()} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm">
				<option value="">{i18n.t('components.dhcpRelay.selectInterface')}</option>
				{#each upstreams as iface}
					<option value={iface.name}>{iface.name}</option>
				{/each}
			</select>
		</label>
		<p class="text-xs text-muted-foreground">{i18n.t('components.dhcpRelay.note')}</p>
	{/if}
</div>
