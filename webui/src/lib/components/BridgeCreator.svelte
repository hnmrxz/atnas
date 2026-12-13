<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { applyNetworkUpdate } from '$lib/rollbackState.svelte';
	import type { NetworkState, NetworkConfig, DhcpRelayConfig } from '$lib/types';
	import DhcpRelayEditor from './DhcpRelayEditor.svelte';
	import { bridgeIpv4 } from '$lib/network';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		networkState: NetworkState | null;
		/** Called after a successful create with the new bridge's name. The
		 * caller is responsible for re-fetching network state. */
		onCreated?: (bridgeName: string) => void | Promise<void>;
		/** Called when the user clicks Cancel. */
		onCancel?: () => void;
	}

	let { networkState, onCreated, onCancel }: Props = $props();

	let bridgeName = $state('br0');
	let bridgeMembers: string[] = $state([]);
	let bridgeMtu = $state('');
	let ipMethod: 'inherit' | 'static' = $state('inherit');
	let ipAddress = $state('');
	let ipGateway = $state('');
	let dhcpRelay = $state<DhcpRelayConfig | null>(null);
	// Inverted UI flag (checked = NM generates a random MAC). Default
	// unchecked: bridges adopt the primary member's MAC so DHCP keeps
	// handing out the same lease and the user's WebUI session survives
	// the enslave step.
	let bridgeNoInheritMac = $state(false);
	let busy = $state(false);

	function parseMtu(v: unknown): number | null {
		if (v === null || v === undefined || v === '') return null;
		const n = typeof v === 'number' ? v : parseInt(String(v), 10);
		return Number.isFinite(n) && n > 0 ? n : null;
	}

	async function create() {
		if (!bridgeName || !networkState) return;
		busy = true;
		try {
			const network = networkState.config;
			const mtu = parseMtu(bridgeMtu);
			const payload: NetworkConfig = {
				interfaces: network.interfaces || [],
				dns: network.dns || [],
				bonds: network.bonds || [],
				vlans: network.vlans || [],
				bridges: [
					...(network.bridges || []),
					{
						name: bridgeName,
						members: bridgeMembers,
						ipv4: bridgeIpv4(ipMethod, ipAddress, ipGateway),
						dhcp_relay: dhcpRelay,
						ipv6: { method: 'inherit', addresses: [], gateway: null },
						mtu,
						inherit_member_mac: !bridgeNoInheritMac,
					},
				],
			};
			const res = await applyNetworkUpdate(payload, i18n.t('components.bridgeCreator.createdToast', { name: bridgeName }));
			if (res !== undefined) {
				const created = bridgeName;
				bridgeName = 'br0';
				bridgeMembers = [];
				bridgeMtu = '';
				ipMethod = 'inherit';
				ipAddress = '';
				ipGateway = '';
				dhcpRelay = null;
				bridgeNoInheritMac = false;
				await onCreated?.(created);
			}
		} finally {
			busy = false;
		}
	}
</script>

<div class="rounded-lg border border-border bg-secondary/20 p-4 space-y-3">
	<div class="text-sm font-medium">{i18n.t('components.bridgeCreator.title')}</div>
	<p class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.blurb')}</p>
	<div>
		<label for="bridge-name" class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.name')}</label>
		<input id="bridge-name" bind:value={bridgeName} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
	</div>
	<div>
		<label for="bridge-ip-method" class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.ipv4Config')}</label>
		<select id="bridge-ip-method" bind:value={ipMethod} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm">
			<option value="inherit">{i18n.t('components.bridgeCreator.inherit')}</option>
			<option value="static">{i18n.t('components.bridgeCreator.static')}</option>
		</select>
	</div>
	{#if ipMethod === 'static'}
		<div>
			<label for="bridge-ip-address" class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.addressPrefix')}</label>
			<input id="bridge-ip-address" bind:value={ipAddress} placeholder="10.10.30.1/24" class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
		</div>
		<div>
			<label for="bridge-ip-gateway" class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.gateway')}</label>
			<input id="bridge-ip-gateway" bind:value={ipGateway} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
			<p class="mt-1 text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.gatewayHint')}</p>
		</div>
	{/if}
	<div>
		<div class="text-xs text-muted-foreground mb-1">{i18n.t('components.bridgeCreator.members')}</div>
		{#if networkState}
			<div class="flex flex-wrap gap-2">
				{#each networkState.interfaces.filter(i => i.kind === 'physical' || i.kind === 'bond') as iface}
					<label class="flex items-center gap-1.5 text-sm">
						<input type="checkbox" checked={bridgeMembers.includes(iface.name)}
							onchange={() => { bridgeMembers = bridgeMembers.includes(iface.name) ? bridgeMembers.filter(m => m !== iface.name) : [...bridgeMembers, iface.name]; }} />
						{iface.name}
					</label>
				{/each}
			</div>
		{/if}
	</div>
	<div>
		<DhcpRelayEditor bind:value={dhcpRelay} {networkState} {bridgeName} />
		<label for="bridge-mtu" class="text-xs text-muted-foreground">{i18n.t('components.bridgeCreator.mtu')}</label>
		<input id="bridge-mtu" type="number" min="68" max="65535" bind:value={bridgeMtu} placeholder={i18n.t('components.bridgeCreator.mtuPlaceholder')} class="mt-1 w-full rounded-md border border-input bg-background px-2 py-1 text-sm font-mono" />
	</div>
	<div>
		<label class="flex items-start gap-2 text-xs">
			<input type="checkbox" bind:checked={bridgeNoInheritMac} class="mt-0.5" />
			<span>
				<span class="text-foreground">{i18n.t('components.bridgeCreator.inheritMacLabel')}</span>
				<span class="block text-muted-foreground mt-0.5">{i18n.t('components.bridgeCreator.inheritMacHelp')}</span>
			</span>
		</label>
	</div>
	{#if networkState?.mgmt_iface && bridgeMembers.includes(networkState.mgmt_iface)}
		<div class="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-warning-foreground space-y-1">
			<div class="font-medium">{i18n.t('components.bridgeCreator.mgmtTitle')}</div>
			<p>{i18n.t('components.bridgeCreator.mgmtBodyLead')}<span class="font-mono">{networkState.mgmt_iface}</span>{i18n.t('components.bridgeCreator.mgmtBodyTail')}</p>
			{#if bridgeMembers.length > 1}
				<p>{i18n.t('components.bridgeCreator.mgmtMembersLead')}<span class="font-mono">{networkState.mgmt_iface}</span>{i18n.t('components.bridgeCreator.mgmtMembersTail')}</p>
			{/if}
			{#if bridgeNoInheritMac}
				<p class="font-medium">{i18n.t('components.bridgeCreator.mgmtWarnMac')}</p>
			{/if}
		</div>
	{/if}
	<div class="flex gap-2">
		<Button size="sm" onclick={create} disabled={!bridgeName || busy || (ipMethod === 'static' && !ipAddress.trim())}>{busy ? i18n.t('components.bridgeCreator.creating') : i18n.t('components.bridgeCreator.create')}</Button>
		{#if onCancel}
			<Button size="sm" variant="ghost" onclick={onCancel} disabled={busy}>{i18n.t('common.cancel')}</Button>
		{/if}
	</div>
</div>
