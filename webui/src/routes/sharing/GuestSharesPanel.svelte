<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { confirm } from '$lib/confirm.svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Link2, Lock, Ban, Trash2 } from '@lucide/svelte';
	import SortTh from '$lib/components/SortTh.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatDateTime } from '$lib/format';

	// Redacted management view; capability hashes and absolute server paths
	// never cross the RPC boundary.
	interface GuestShare {
		id: string;
		names: string[];
		created_by: string;
		created_at: number;
		expires_at: number | null;
		password_protected: boolean;
		max_downloads: number | null;
		downloads: number;
		views: number;
		revoked: boolean;
		hidden: boolean;
		note: string | null;
	}

	let shares = $state<GuestShare[] | null>(null);
	let loadError = $state<string | null>(null);
	let busyId = $state<string | null>(null);
	// Removed shares are kept (for audit/history) but hidden by default; the
	// toggle reveals them without a refetch since list() returns them all.
	let showRemoved = $state(false);

	const visibleShares = $derived(
		shares === null ? null : showRemoved ? shares : shares.filter((s) => !s.hidden)
	);
	const removedCount = $derived(shares?.filter((s) => s.hidden).length ?? 0);

	const nowSecs = () => Math.floor(Date.now() / 1000);

	function fmtDate(secs: number | null): string {
		if (!secs) return '—';
		return formatDateTime(secs * 1000);
	}

	function isExpired(s: GuestShare): boolean {
		return s.expires_at != null && s.expires_at <= nowSecs();
	}

	function isExhausted(s: GuestShare): boolean {
		return s.max_downloads != null && s.downloads >= s.max_downloads;
	}

	function statusLabel(s: GuestShare): string {
		if (s.hidden) return i18n.t('sharing.guests.statusRemoved');
		if (s.revoked) return i18n.t('sharing.guests.statusRevoked');
		if (isExpired(s)) return i18n.t('sharing.guests.statusExpired');
		if (isExhausted(s)) return i18n.t('sharing.guests.statusExhausted');
		return i18n.t('sharing.guests.statusActive');
	}

	// ── Column sorting ──────────────────────────────────────────────────
	type ShareSortKey = 'shared' | 'created_by' | 'created' | 'expires' | 'downloads' | 'views' | 'status';
	let shareSortKey = $state<ShareSortKey>('created');
	let shareSortDir = $state<'asc' | 'desc'>('desc');
	function toggleShareSort(key: ShareSortKey) {
		if (shareSortKey === key) shareSortDir = shareSortDir === 'asc' ? 'desc' : 'asc';
		else { shareSortKey = key; shareSortDir = key === 'created' ? 'desc' : 'asc'; }
	}
	const sortedShares = $derived.by(() => {
		if (!visibleShares) return [];
		const sign = shareSortDir === 'asc' ? 1 : -1;
		const sharedName = (s: GuestShare) => s.names.join(', ');
		return [...visibleShares].sort((a, b) => {
			let cmp = 0;
			switch (shareSortKey) {
				case 'shared': cmp = sharedName(a).localeCompare(sharedName(b), undefined, { numeric: true }); break;
				case 'created_by': cmp = a.created_by.localeCompare(b.created_by); break;
				case 'created': cmp = a.created_at - b.created_at; break;
				case 'expires': cmp = (a.expires_at ?? Infinity) - (b.expires_at ?? Infinity); break;
				case 'downloads': cmp = a.downloads - b.downloads; break;
				case 'views': cmp = a.views - b.views; break;
				case 'status': cmp = statusLabel(a).localeCompare(statusLabel(b)); break;
			}
			if (cmp === 0) cmp = b.created_at - a.created_at;
			return sign * cmp;
		});
	});

	async function load() {
		loadError = null;
		try {
			shares = (await getClient().call<GuestShare[]>('guestshare.list')) ?? [];
		} catch (error) {
			shares = [];
			loadError = error instanceof Error ? error.message : i18n.t('sharing.guests.loadFailed');
		}
	}

	async function revoke(s: GuestShare) {
		const names = s.names.join(', ');
		if (!(await confirm(i18n.t('sharing.guests.revokeTitle', { names }), i18n.t('sharing.guests.revokeBody')))) {
			return;
		}
		busyId = s.id;
		try {
			await withToast(() => getClient().call('guestshare.revoke', { id: s.id }), i18n.t('sharing.guests.revoked'));
			await load();
		} finally {
			busyId = null;
		}
	}

	// Remove only applies to already-revoked shares; the record is kept on
	// disk (and in the audit log) but hidden from the default list.
	async function remove(s: GuestShare) {
		const names = s.names.join(', ');
		if (!(await confirm(i18n.t('sharing.guests.removeTitle', { names }), i18n.t('sharing.guests.removeBody')))) {
			return;
		}
		busyId = s.id;
		try {
			await withToast(() => getClient().call('guestshare.remove', { id: s.id }), i18n.t('sharing.guests.removed'));
			await load();
		} finally {
			busyId = null;
		}
	}

	onMount(load);
</script>

<p class="mb-4 text-sm text-muted-foreground">
	{i18n.t('sharing.guests.introBefore')}<code>/fs</code>{i18n.t('sharing.guests.introMiddle')}<a href="/files" class="underline">{i18n.t('nav.files')}</a>{i18n.t('sharing.guests.introAfter')}
</p>

{#if !loadError && removedCount > 0}
		<label class="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
			<input type="checkbox" bind:checked={showRemoved} class="h-4 w-4" />
			{i18n.t('sharing.guests.showRemoved', { count: removedCount })}
		</label>
	{/if}

	{#if loadError}
		<p class="text-sm text-destructive-foreground">{loadError}</p>
	{:else if shares === null}
		<p class="text-muted-foreground">{i18n.t('sharing.panel.loading')}</p>
	{:else if visibleShares && visibleShares.length === 0}
		<p class="text-muted-foreground">
			{shares.length === 0 ? i18n.t('sharing.guests.noneYet') : i18n.t('sharing.guests.noneVisible')}
		</p>
	{:else}
		<div class="rwd-table-wrap">
		<table class="w-full text-sm rwd-table">
			<thead>
				<tr>
					<SortTh label={i18n.t('sharing.guests.colShared')} active={shareSortKey === 'shared'} dir={shareSortDir} onclick={() => toggleShareSort('shared')} />
					<SortTh label={i18n.t('sharing.guests.colCreatedBy')} active={shareSortKey === 'created_by'} dir={shareSortDir} onclick={() => toggleShareSort('created_by')} priority="low" />
					<SortTh label={i18n.t('sharing.guests.colCreated')} active={shareSortKey === 'created'} dir={shareSortDir} onclick={() => toggleShareSort('created')} priority="low" />
					<SortTh label={i18n.t('sharing.guests.colExpires')} active={shareSortKey === 'expires'} dir={shareSortDir} onclick={() => toggleShareSort('expires')} />
					<SortTh label={i18n.t('sharing.guests.colDownloads')} align="right" active={shareSortKey === 'downloads'} dir={shareSortDir} onclick={() => toggleShareSort('downloads')} />
					<SortTh label={i18n.t('sharing.guests.colViews')} align="right" active={shareSortKey === 'views'} dir={shareSortDir} onclick={() => toggleShareSort('views')} priority="low" />
					<SortTh label={i18n.t('sharing.panel.colStatus')} active={shareSortKey === 'status'} dir={shareSortDir} onclick={() => toggleShareSort('status')} />
					<th class="border-b-2 border-border p-3 text-right text-xs uppercase text-muted-foreground w-px whitespace-nowrap">{i18n.t('sharing.panel.colActions')}</th>
				</tr>
			</thead>
			<tbody>
				{#each sortedShares as s (s.id)}
					<tr class="border-b border-border {s.hidden ? 'opacity-50' : ''}" data-guest-share={s.id}>
						<td class="p-3" data-label={i18n.t('sharing.guests.colShared')}>
							<div class="flex items-center gap-2">
								<Link2 size={14} class="text-muted-foreground shrink-0" />
								<span class="font-medium">{s.names.join(', ')}</span>
								{#if s.password_protected}
									<Lock size={13} class="text-warning-foreground shrink-0" />
								{/if}
							</div>
							{#if s.note}
								<div class="text-xs text-muted-foreground">{s.note}</div>
							{/if}
							<div class="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
								<span>{s.password_protected ? i18n.t('sharing.guests.passwordRequired') : i18n.t('sharing.guests.passwordNone')}</span>
								<span>
									{s.max_downloads != null
										? i18n.t('sharing.guests.downloadsUsedOfMax', { used: s.downloads, max: s.max_downloads })
										: i18n.t('sharing.guests.downloadsUnlimited')}
								</span>
								<span>
									{s.expires_at
										? i18n.t('sharing.guests.expiresOn', { when: fmtDate(s.expires_at) })
										: i18n.t('sharing.guests.never')}
								</span>
							</div>
						</td>
						<td class="p-3" data-label={i18n.t('sharing.guests.colCreatedBy')} data-priority="low">{s.created_by}</td>
						<td class="p-3 text-muted-foreground text-xs tabular-nums" data-label={i18n.t('sharing.guests.colCreated')} data-priority="low">{fmtDate(s.created_at)}</td>
						<td class="p-3 text-xs tabular-nums {isExpired(s) ? 'text-destructive-foreground' : 'text-muted-foreground'}" data-label={i18n.t('sharing.guests.colExpires')}>
							{s.expires_at ? fmtDate(s.expires_at) : i18n.t('sharing.guests.never')}
						</td>
						<td class="p-3 text-right tabular-nums" data-label={i18n.t('sharing.guests.colDownloads')}>{s.downloads}{s.max_downloads != null ? ` / ${s.max_downloads}` : ''}</td>
						<td class="p-3 text-right tabular-nums text-muted-foreground" data-label={i18n.t('sharing.guests.colViews')} data-priority="low">{s.views}</td>
						<td class="p-3" data-label={i18n.t('sharing.panel.colStatus')}>
							{#if s.hidden}
								<Badge variant="secondary">{i18n.t('sharing.guests.statusRemoved')}</Badge>
							{:else if s.revoked}
								<Badge variant="secondary">{i18n.t('sharing.guests.statusRevoked')}</Badge>
							{:else if isExpired(s)}
								<Badge variant="secondary">{i18n.t('sharing.guests.statusExpired')}</Badge>
							{:else if isExhausted(s)}
								<Badge variant="secondary">{i18n.t('sharing.guests.statusExhausted')}</Badge>
							{:else}
								<Badge class="bg-success/15 text-success-foreground hover:bg-success/15">{i18n.t('sharing.guests.statusActive')}</Badge>
							{/if}
						</td>
						<td class="p-3 text-right" data-label={i18n.t('sharing.panel.colActions')}>
							{#if !s.revoked}
								<Button variant="ghost" size="sm" onclick={() => revoke(s)} disabled={busyId !== null} title={i18n.t('sharing.guests.revoke')}>
									<Ban size={14} class="mr-1" /> {i18n.t('sharing.guests.revoke')}
								</Button>
							{:else if !s.hidden}
								<Button variant="ghost" size="sm" onclick={() => remove(s)} disabled={busyId !== null} title={i18n.t('sharing.guests.removeButtonTitle')}>
									<Trash2 size={14} class="mr-1" /> {i18n.t('common.remove')}
								</Button>
							{:else}
								<span class="text-xs text-muted-foreground">—</span>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
		</div>
	{/if}
