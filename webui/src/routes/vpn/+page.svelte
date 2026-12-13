<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast, error as toastError } from '$lib/toast.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import { Button } from '$lib/components/ui/button';
	import type { TailscaleStatus } from '$lib/types';
	import { i18n } from '$lib/i18n/i18n.svelte';

	const client = getClient();

	// Tailscale writes are admin-only server-side. ReadOnly may inspect the
	// tunnel but must not be able to expose the box by connecting it.
	let vpnRole = $state<string | null>(null);
	let vpnScoped = $state(false);
	const canMutate = $derived(canMutatePage(vpnRole, 'vpn', vpnScoped));
	const mutateReason = $derived(
		mutationDeniedReason(vpnRole, 'vpn', vpnScoped) ?? undefined
	);

	function deniedByRole(): boolean {
		if (canMutate) return false;
		toastError(mutateReason ?? i18n.t('vpn.deniedToast'));
		return true;
	}

	let tsStatus: TailscaleStatus | null = $state(null);
	let tsAuthKey = $state('');
	let tsAcceptRoutes = $state(false);
	let tsLoading = $state(false);

	onMount(async () => {
		try {
			const identity = await client.call<{ role: string; scoped: boolean }>('auth.me');
			vpnRole = identity.role;
			vpnScoped = identity.scoped === true;
		} catch {
			vpnRole = null;
		}
		try {
			tsStatus = await client.call<TailscaleStatus>('system.tailscale.get');
			tsAcceptRoutes = tsStatus.accept_routes;
		} catch { /* tailscale module may not be enabled */ }
	});

	async function saveAcceptRoutes() {
		if (deniedByRole()) return;
		tsLoading = true;
		const result = await withToast(
			() => client.call<TailscaleStatus>('system.tailscale.set_accept_routes', { accept_routes: tsAcceptRoutes }),
			tsAcceptRoutes ? i18n.t('vpn.routesEnabledToast') : i18n.t('vpn.routesDisabledToast')
		);
		if (result) tsStatus = result;
		tsAcceptRoutes = tsStatus?.accept_routes ?? false;
		tsLoading = false;
	}
</script>
<!-- Heading level 1 for this route: the shell repeats the same text in the top
     bar, but a screen-reader user needs a heading landmark on the page itself. -->
	<h1 class="sr-only">{i18n.t('nav.vpn')}</h1>


<div>
	<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('vpn.subtitle')}</p>
</div>

<div class="mt-6 max-w-xl space-y-6">
	<div>
		<h3 class="text-lg font-semibold mb-1">{i18n.t('vpn.title')}</h3>
		<p class="text-sm text-muted-foreground">{i18n.t('vpn.description')}</p>
		<p class="mt-2 text-xs text-muted-foreground">
			{i18n.t('vpn.nixosManaged')}
			{i18n.t('vpn.refreshLead')}<a href="/update#version" class="underline">{i18n.t('vpn.refreshLink')}</a>{i18n.t('vpn.refreshTail')}
		</p>
	</div>

	{#if tsStatus}
		<div class="rounded-lg border p-4 space-y-2">
			<label class="flex items-center gap-2 text-sm">
				<input type="checkbox" bind:checked={tsAcceptRoutes} onchange={saveAcceptRoutes} disabled={tsLoading} />
				{i18n.t('vpn.acceptRoutes')}
			</label>
			<p class="text-xs text-warning-foreground">{i18n.t('vpn.acceptRoutesWarning')}</p>
		</div>
	{/if}

	{#if !tsStatus}
		<p class="text-muted-foreground">{i18n.t('vpn.loading')}</p>
	{:else if tsStatus.connected}
		<!-- Connected state -->
		<div class="rounded-lg border border-green-500/30 bg-green-500/5 p-4 space-y-2">
			<div class="flex items-center gap-2">
				<span class="w-2 h-2 rounded-full bg-green-500"></span>
				<span class="text-sm font-medium text-success-foreground">{i18n.t('vpn.connected')}</span>
			</div>
			{#if tsStatus.ip}
				<div class="text-sm"><span class="text-muted-foreground">{i18n.t('vpn.ipLabel')}</span> <span class="font-mono">{tsStatus.ip}</span></div>
			{/if}
			{#if tsStatus.hostname}
				<div class="text-sm"><span class="text-muted-foreground">{i18n.t('vpn.hostnameLabel')}</span> {tsStatus.hostname}</div>
			{/if}
			{#if tsStatus.version}
				<div class="text-sm"><span class="text-muted-foreground">{i18n.t('vpn.versionLabel')}</span> {tsStatus.version}</div>
			{/if}
		</div>

		<Button
			disabled={tsLoading}
			variant="destructive"
			onclick={async () => {
				if (deniedByRole()) return;
				tsLoading = true;
				const result = await withToast(
					() => client.call('system.tailscale.disconnect'),
					i18n.t('vpn.disconnectedToast')
				);
				if (result) {
					tsStatus = result as TailscaleStatus;
					tsAuthKey = '';
				}
				tsLoading = false;
			}}
		>
			{tsLoading ? i18n.t('vpn.disconnecting') : i18n.t('vpn.disconnect')}
		</Button>
	{:else}
		<!-- Disconnected state -->
		<div class="rounded-lg border p-4">
			<div class="flex items-center gap-2">
				<span class="w-2 h-2 rounded-full bg-muted-foreground"></span>
				<span class="text-sm text-muted-foreground">{i18n.t('vpn.notConnected')}</span>
			</div>
		</div>

		<div class="space-y-4">
			{#if tsStatus?.has_auth_key}
				<p class="text-xs text-muted-foreground">{i18n.t('vpn.storedKey')}</p>
				<Button
					disabled={tsLoading}
					onclick={async () => {
				if (deniedByRole()) return;
						tsLoading = true;
						const result = await withToast(
							() => client.call('system.tailscale.connect', { auth_key: '', accept_routes: tsAcceptRoutes }),
							i18n.t('vpn.connectedToast')
						);
						if (result) tsStatus = result as TailscaleStatus;
						tsLoading = false;
					}}
				>
					{tsLoading ? i18n.t('vpn.connecting') : i18n.t('vpn.reconnect')}
				</Button>
			{/if}

			<div>
				<label for="ts-authkey" class="block text-sm font-medium mb-1">{tsStatus?.has_auth_key ? i18n.t('vpn.newAuthKey') : i18n.t('vpn.authKey')}</label>
				<input
					id="ts-authkey"
					type="password"
					bind:value={tsAuthKey}
					placeholder="tskey-auth-..."
					class="w-full max-w-md rounded-md border bg-background px-3 py-2 text-sm"
				/>
				<p class="text-xs text-muted-foreground mt-1">
					{i18n.t('vpn.adminConsoleLead')}<a href="https://login.tailscale.com/admin/settings/keys" target="_blank" class="underline">{i18n.t('vpn.adminConsoleLink')}</a>{i18n.t('vpn.adminConsoleTail')}
				</p>
			</div>

			<Button
				disabled={!tsAuthKey || tsLoading}
				onclick={async () => {
				if (deniedByRole()) return;
					tsLoading = true;
					const result = await withToast(
						() => client.call('system.tailscale.connect', { auth_key: tsAuthKey, accept_routes: tsAcceptRoutes }),
						i18n.t('vpn.connectedToast')
					);
					if (result) {
						tsStatus = result as TailscaleStatus;
						tsAuthKey = '';
					}
					tsLoading = false;
				}}
			>
				{tsLoading ? i18n.t('vpn.connecting') : i18n.t('vpn.connectWithKey')}
			</Button>
		</div>
	{/if}
</div>
