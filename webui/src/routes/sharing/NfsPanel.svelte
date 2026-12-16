<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import SortTh from '$lib/components/SortTh.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { validateNfsHost } from '$lib/network';
	import {
		nfs,
		nfsToggleSort,
		nfsToggleEnabled,
		nfsRemove,
		nfsAddClient,
		nfsRemoveClient,
	} from '$lib/sharing/nfs.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';

	/** Per-panel "tried Add" flag — defers the amber required-field
	 * decoration until the operator has clicked Add at least once
	 * with the host field empty. Reset when the Add Client panel
	 * collapses (showAddClientShare is cleared elsewhere). */
	let addClientTried = $state(false);

	const addClientHostError = $derived(validateNfsHost(nfs.addClientHost));
	async function nfsAddClickHost(share: Parameters<typeof nfsAddClient>[0]) {
		if (!nfs.addClientHost || addClientHostError) { addClientTried = true; return; }
		addClientTried = false;
		await nfsAddClient(share);
	}

	const nfsFiltered = $derived(
		nfs.search.trim()
			? nfs.shares.filter(s =>
				s.path.toLowerCase().includes(nfs.search.toLowerCase()) ||
				s.comment?.toLowerCase().includes(nfs.search.toLowerCase()) ||
				s.clients.some(c => c.host.includes(nfs.search)))
			: nfs.shares
	);

	const nfsSorted = $derived.by(() => {
		if (!nfs.sortKey) return nfsFiltered;
		return [...nfsFiltered].sort((a, b) => {
			let cmp = 0;
			if (nfs.sortKey === 'path') cmp = a.path.localeCompare(b.path);
			else if (nfs.sortKey === 'status') cmp = Number(b.enabled) - Number(a.enabled);
			return nfs.sortDir === 'asc' ? cmp : -cmp;
		});
	});
</script>

<div class="mb-4 flex items-center gap-3">
	<Input bind:value={nfs.search} placeholder={i18n.t('common.search')} class="h-9 w-48" />
</div>

{#if nfs.loading}
	<p class="text-muted-foreground">{i18n.t('sharing.panel.loading')}</p>
{:else if nfs.shares.length === 0}
	<p class="text-muted-foreground">{i18n.t('sharing.panel.noShares')}</p>
{:else}
	<table class="w-full text-sm">
		<thead>
			<tr>
				<SortTh label={i18n.t('sharing.panel.colPath')} active={nfs.sortKey === 'path'} dir={nfs.sortDir} onclick={() => nfsToggleSort('path')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground">{i18n.t('sharing.nfs.colClients')}</th>
				<SortTh label={i18n.t('sharing.panel.colStatus')} active={nfs.sortKey === 'status'} dir={nfs.sortDir} onclick={() => nfsToggleSort('status')} />
				<th class="border-b-2 border-border p-3 text-left text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('sharing.panel.colActions')}</th>
			</tr>
		</thead>
		<tbody>
			{#each nfsSorted as share}
				<tr
					class="border-b border-border cursor-pointer hover:bg-muted/30 transition-colors"
					onclick={() => nfs.expanded[share.id] = !nfs.expanded[share.id]}
				>
					<td class="p-3">
						<span class="font-mono text-sm">{share.path}</span>
						{#if share.comment}<br /><span class="text-xs text-muted-foreground">{share.comment}</span>{/if}
					</td>
					<td class="p-3 text-xs text-muted-foreground">
						{i18n.t(share.clients.length !== 1 ? 'sharing.nfs.clientMany' : 'sharing.nfs.clientOne', { count: share.clients.length })}
					</td>
					<td class="p-3">
						<Badge variant={share.enabled ? 'default' : 'secondary'}>
							{share.enabled ? i18n.t('sharing.panel.enabled') : i18n.t('sharing.panel.disabled')}
						</Badge>
					</td>
					<td class="p-3" onclick={(e) => e.stopPropagation()}>
						<div class="flex gap-2">
							<Button variant="secondary" size="xs" onclick={() => nfs.expanded[share.id] = !nfs.expanded[share.id]}>
								{nfs.expanded[share.id] ? i18n.t('sharing.panel.hide') : i18n.t('common.details')}
							</Button>
							<Button variant="secondary" size="xs" onclick={() => nfsToggleEnabled(share)}>
								{share.enabled ? i18n.t('sharing.disable') : i18n.t('sharing.enable')}
							</Button>
							<Button variant="destructive" size="xs" onclick={() => nfsRemove(share.id)}>{i18n.t('common.delete')}</Button>
						</div>
					</td>
				</tr>
				{#if nfs.expanded[share.id]}
					<tr class="border-b border-border bg-muted/20">
						<td colspan="4" class="px-6 py-4">
							<p class="mb-2 text-xs font-semibold uppercase text-muted-foreground">{i18n.t('sharing.nfs.allowedClients')}</p>
							{#if share.clients.length === 0}
								<p class="mb-3 text-xs text-muted-foreground">{i18n.t('sharing.nfs.noClients')}</p>
							{:else}
								<div class="mb-3 space-y-1.5">
									{#each share.clients as c}
										<div class="flex items-center gap-3">
											<code class="text-xs">{c.host}</code>
											<span class="text-xs text-muted-foreground">({c.options})</span>
											{#if c.options.includes('no_root_squash')}
												<span class="text-xs text-warning-foreground" title={i18n.t('sharing.nfs.quotaBadgeTitle')}>{i18n.t('sharing.nfs.quotaBadge')}</span>
											{/if}
											<Button variant="destructive" size="xs" onclick={() => nfsRemoveClient(share, c.host)}>{i18n.t('common.remove')}</Button>
										</div>
									{/each}
								</div>
							{/if}
							{#if nfs.addClientShare === share.id}
								<div class="flex items-end gap-2">
									<div>
										<Label class="text-xs">{i18n.t('sharing.nfs.hostLabel')} {#if !nfs.addClientHost && addClientTried}<span class="text-warning-foreground">{i18n.t('sharing.panel.required')}</span>{/if}</Label>
										<Input
											bind:value={nfs.addClientHost}
											placeholder={i18n.t('sharing.nfs.hostPlaceholder')}
											class="mt-1 h-8 w-72 text-xs {requiredFieldCls(!nfs.addClientHost, addClientTried)} {addClientHostError ? 'border-destructive/40' : ''}"
										/>
										{#if addClientHostError}
											<p class="mt-1 text-xs text-destructive-foreground">{addClientHostError}</p>
										{/if}
									</div>
									<div>
										<Label class="text-xs">{i18n.t('common.options')}</Label>
										<Input bind:value={nfs.addClientOptions} class="mt-1 h-8 w-56 text-xs" />
									</div>
									<Button size="xs" onclick={() => nfsAddClickHost(share)}>{i18n.t('sharing.panel.add')}</Button>
									<Button variant="secondary" size="xs" onclick={() => { nfs.addClientShare = null; nfs.addClientHost = ''; addClientTried = false; }}>{i18n.t('common.cancel')}</Button>
								</div>
								{#if nfs.addClientOptions.includes('no_root_squash')}
									<p class="mt-1 text-xs text-warning-foreground">{i18n.t('sharing.nfs.noRootSquashWarningPrefix')}<code>no_root_squash</code>{i18n.t('sharing.nfs.noRootSquashWarningSuffix')}</p>
								{/if}
							{:else}
								<Button variant="secondary" size="xs" onclick={() => { nfs.addClientShare = share.id; nfs.addClientHost = ''; nfs.addClientOptions = 'rw,sync,no_subtree_check'; }}>
									{i18n.t('sharing.nfs.addClient')}
								</Button>
							{/if}
						</td>
					</tr>
				{/if}
			{/each}
		</tbody>
	</table>
{/if}
