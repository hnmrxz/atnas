<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { nfs } from '$lib/sharing/nfs.svelte';
	import { smb } from '$lib/sharing/smb.svelte';
	import { iscsi } from '$lib/sharing/iscsi.svelte';
	import { nvme } from '$lib/sharing/nvmeof.svelte';

	type Protocol = 'nfs' | 'smb' | 'iscsi' | 'nvmeof' | 'guest';
	type Entry = {
		protocol: Exclude<Protocol, 'guest'>;
		label: string;
		enabled: boolean;
		access: string;
		detail?: string | null;
	};

	let {
		isAdmin,
		onopen,
		oncreate
	}: {
		isAdmin: boolean;
		onopen: (tab: Protocol) => void;
		oncreate: () => void;
	} = $props();

	// Every protocol is rendered under the storage path it exposes. This is
	// deliberately derived from the same real share lists the protocol panels
	// use; no extra summary data is invented. A path shared by SMB and NFS is
	// one row with both protocols, instead of two disconnected protocol tables.
	const grouped = $derived.by(() => {
		const byPath = new Map<string, Entry[]>();
		const add = (path: string, entry: Entry) => {
			if (!path) return;
			const list = byPath.get(path) ?? [];
			list.push(entry);
			byPath.set(path, list);
		};
		for (const share of nfs.shares) {
			add(share.path, {
				protocol: 'nfs',
				label: 'NFS',
				enabled: share.enabled,
				access: i18n.t(
					share.clients.length === 1 ? 'sharing.nfs.clientOne' : 'sharing.nfs.clientMany',
					{ count: share.clients.length }
				),
				detail: share.comment
			});
		}
		for (const share of smb.shares) {
			add(share.path, {
				protocol: 'smb',
				label: 'SMB',
				enabled: share.enabled,
				access: share.name,
				detail: share.comment
			});
		}
		for (const target of iscsi.targets) {
			for (const lun of target.luns) {
				add(lun.backstore_path, {
					protocol: 'iscsi',
					label: 'iSCSI',
					enabled: target.enabled,
					access: `${target.iqn} · LUN ${lun.lun_id}`
				});
			}
		}
		for (const subsystem of nvme.subsystems) {
			for (const namespace of subsystem.namespaces) {
				add(namespace.device_path, {
					protocol: 'nvmeof',
					label: 'NVMe-oF',
					enabled: subsystem.enabled,
					access: `${subsystem.nqn} · NS ${namespace.nsid}`
				});
			}
		}
		return [...byPath.entries()]
			.map(([path, items]) => ({ path, items }))
			.sort((a, b) => a.path.localeCompare(b.path));
	});
	const loading = $derived(nfs.loading || smb.loading || iscsi.loading || nvme.loading);
</script>

<section class="space-y-4" aria-label={i18n.t('sharing.paths.title')}>
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="min-w-0 max-w-3xl">
			<h2 class="text-base font-semibold">{i18n.t('sharing.paths.title')}</h2>
			<p class="mt-1 text-sm text-muted-foreground">{i18n.t('sharing.paths.body')}</p>
		</div>
		{#if isAdmin}
			<Button size="sm" onclick={oncreate}>{i18n.t('sharing.createShare')}</Button>
		{/if}
	</div>

	{#if loading}
		<p class="text-sm text-muted-foreground">{i18n.t('sharing.panel.loading')}</p>
	{:else if grouped.length === 0}
		<div class="rounded-lg border border-border bg-muted/20 p-5">
			<p class="text-sm text-muted-foreground">{i18n.t('sharing.paths.empty')}</p>
		</div>
	{:else}
		{#each grouped as group (group.path)}
			<div class="rounded-lg border border-border">
				<div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5">
					<code class="min-w-0 break-all text-sm font-medium">{group.path}</code>
					<span class="text-xs text-muted-foreground">
						{i18n.t('sharing.paths.protocols', { count: group.items.length })}
					</span>
				</div>
				{#each group.items as entry}
					<div class="flex flex-wrap items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
						<Badge variant={entry.enabled ? 'default' : 'secondary'}>{entry.label}</Badge>
						<div class="min-w-0 flex-1">
							<div class="break-all text-sm">{entry.access}</div>
							{#if entry.detail}
								<div class="mt-0.5 text-xs text-muted-foreground">{entry.detail}</div>
							{/if}
						</div>
						{#if isAdmin}
							<Button variant="secondary" size="xs" onclick={() => onopen(entry.protocol)}>
								{i18n.t('sharing.paths.configure')}
							</Button>
						{/if}
					</div>
				{/each}
			</div>
		{/each}
	{/if}

	<div class="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4">
		<Button variant="secondary" size="sm" onclick={() => onopen('guest')}>
			{i18n.t('sharing.paths.guest')}
		</Button>
		<p class="min-w-0 flex-1 text-xs text-muted-foreground">{i18n.t('sharing.paths.guestHint')}</p>
	</div>
</section>
