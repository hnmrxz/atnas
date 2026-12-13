<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { hasRootEquivalentAccess } from '$lib/access';
	import type { AuthMe } from '$lib/types';
	import { listenerUrl, onListener, validListenerPorts, type ListenerState } from '$lib/webui-listeners';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Button } from '$lib/components/ui/button';
	let listenerState = $state<ListenerState | null>(null);
	let https = $state(443);
	let http = $state(80);
	let httpEnabled = $state(true);
	let busy = $state(false);
	let clock = $state(Date.now());
	let currentUrl = $state('');
	let permitted = $state(false);
	const pending = $derived(listenerState?.pending);
	const proposedUrl = $derived(currentUrl && validListenerPorts(https, httpEnabled ? http : null) ? listenerUrl(currentUrl, https) : '');
	const nextUrl = $derived(currentUrl && pending ? listenerUrl(currentUrl, pending.ports.https_port) : '');
	const canConfirm = $derived(!!pending && !!currentUrl && onListener(currentUrl, pending.ports.https_port));
	async function refresh() {
		const value = await getClient().call<ListenerState>('system.webui.get');
		if (!listenerState) {
			const ports = value.pending?.ports ?? value.confirmed;
			https = ports.https_port; http = ports.http_port ?? 80; httpEnabled = ports.http_port !== null;
		}
		listenerState = value;
	}
	onMount(() => {
		let disposed = false;
		currentUrl = window.location.href;
		void withToast(async () => {
			const me = await getClient().call<AuthMe>('auth.me');
			if (disposed || !hasRootEquivalentAccess(me.role, me.scoped)) return;
			permitted = true;
			await refresh();
		});
		const timer = setInterval(() => {
			clock = Date.now();
			if (permitted && !busy) void refresh().catch(() => { /* Connection can drop during a port change. */ });
		}, 2000);
		return () => { disposed = true; clearInterval(timer); };
	});
	async function apply() {
		if (!validListenerPorts(https, httpEnabled ? http : null)) return;
		if (!await confirm(i18n.t('components.webuiListeners.confirmTitle'), i18n.t('components.webuiListeners.confirmBody'))) return;
		busy = true;
		await withToast(async () => {
			listenerState = await getClient().call<ListenerState>('system.webui.update', { https_port: https, http_port: httpEnabled ? http : null });
		});
		busy = false;
	}
	async function finish(method: 'confirm' | 'rollback') {
		busy = true;
		await withToast(async () => {
			listenerState = await getClient().call<ListenerState>(`system.webui.${method}`, method === 'confirm' ? { txn_id: pending?.txn_id } : {});
		}, method === 'confirm' ? i18n.t('components.webuiListeners.confirmedToast') : i18n.t('components.webuiListeners.restoredToast'));
		busy = false;
	}
</script>

{#if permitted}
	<section class="rounded-lg border border-border p-4 space-y-3">
		<h3 class="text-sm font-semibold">{i18n.t('components.webuiListeners.title')}</h3>
		<p class="text-xs text-muted-foreground">{i18n.t('components.webuiListeners.intro')}</p>
		{#if listenerState}
			<p class="text-xs">{i18n.t('components.webuiListeners.confirmed', { https: listenerState.confirmed.https_port, http: listenerState.confirmed.http_port ?? i18n.t('components.webuiListeners.disabledHttp') })}</p>
			<div class="flex flex-wrap items-center gap-3">
				<label class="text-sm">{i18n.t('components.webuiListeners.httpsLabel')} <input aria-label={i18n.t('components.webuiListeners.httpsAria')} type="number" min="1" max="65535" bind:value={https} disabled={busy || !!pending} class="ml-2 w-24 rounded border border-input bg-transparent px-2 py-1" /></label>
				<label class="text-sm"><input type="checkbox" bind:checked={httpEnabled} disabled={busy || !!pending} /> {i18n.t('components.webuiListeners.enableHttp')}</label>
				{#if httpEnabled}<label class="text-sm">{i18n.t('components.webuiListeners.httpLabel')} <input aria-label={i18n.t('components.webuiListeners.httpAria')} type="number" min="1" max="65535" bind:value={http} disabled={busy || !!pending} class="ml-2 w-24 rounded border border-input bg-transparent px-2 py-1" /></label>{/if}
				<Button size="sm" disabled={busy || !!pending || !validListenerPorts(https, httpEnabled ? http : null)} onclick={apply}>{i18n.t('components.webuiListeners.apply')}</Button>
			</div>
			{#if proposedUrl}<p class="text-xs">{i18n.t('components.webuiListeners.rollbackHintLead')}<a href={proposedUrl} target="_blank" rel="noopener noreferrer" class="underline">{proposedUrl}</a>{i18n.t('components.webuiListeners.rollbackHintTail')}</p>{/if}
			{#if !validListenerPorts(https, httpEnabled ? http : null)}<p class="text-xs text-destructive-foreground">{i18n.t('components.webuiListeners.invalidPorts')}</p>{/if}
			{#if pending}
				<p class="text-sm text-warning-foreground">{i18n.t('components.webuiListeners.pendingRollback', { seconds: Math.max(0, Math.ceil(pending.deadline - clock / 1000)) })}</p>
				<a href={nextUrl} target="_blank" rel="noopener noreferrer" class="text-sm underline">{i18n.t('components.webuiListeners.openNewUrl', { url: nextUrl })}</a>
				<div class="flex gap-2"><Button size="sm" disabled={busy || !canConfirm} onclick={() => finish('confirm')}>{i18n.t('components.webuiListeners.confirmPorts')}</Button><Button size="sm" variant="outline" disabled={busy} onclick={() => finish('rollback')}>{i18n.t('components.webuiListeners.rollbackNow')}</Button></div>
				{#if !canConfirm}<p class="text-xs text-muted-foreground">{i18n.t('components.webuiListeners.confirmHint')}</p>{/if}
			{/if}
			{#if listenerState.last_error}<p class="text-xs text-destructive-foreground">{listenerState.last_error}</p>{/if}
		{:else}<p class="text-xs text-muted-foreground">{i18n.t('components.webuiListeners.unavailable')}</p>{/if}
		<p class="text-xs text-muted-foreground">{i18n.t('components.webuiListeners.footerNote')}</p>
	</section>
{/if}
