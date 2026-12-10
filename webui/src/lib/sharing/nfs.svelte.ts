/** NFS share state + handlers.
 *
 * Lives in a module so the sharing page and `<NfsPanel>` view both
 * read from a single source of truth (vs. inline state on the page
 * with the `<NfsPanel>` reaching back into props). The page hits
 * `nfsRefresh()` on event broadcasts and from the cross-protocol
 * create wizard; the panel reads `nfs.shares` directly and dispatches
 * its own per-share actions through the exported handlers.
 *
 * Pattern: `$state` on a plain object so nested fields are reactive
 * across module boundaries — bare `let nfsLoading = $state(true)`
 * inside a module wouldn't survive import. */

import { getClient, registerSessionReset } from '$lib/client';
import { withToast } from '$lib/toast.svelte';
import { confirm } from '$lib/confirm.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { NfsShare, ProtocolStatus } from '$lib/types';

export type NfsSortKey = 'path' | 'status';

function initialNfsState() {
	return {
		shares: [] as NfsShare[],
		loading: true,
		protocol: null as ProtocolStatus | null,
		expanded: {} as Record<string, boolean>,
		addClientShare: null as string | null,
		addClientHost: '',
		addClientOptions: 'rw,sync,no_subtree_check',
		search: '',
		sortKey: null as NfsSortKey | null,
		sortDir: 'asc' as 'asc' | 'desc',
	};
}

export const nfs = $state(initialNfsState());

export function resetNfsState() {
	Object.assign(nfs, initialNfsState());
}

registerSessionReset(resetNfsState);

export function nfsToggleSort(key: NfsSortKey) {
	if (nfs.sortKey === key) {
		nfs.sortDir = nfs.sortDir === 'asc' ? 'desc' : 'asc';
	} else {
		nfs.sortKey = key;
		nfs.sortDir = 'asc';
	}
}

export async function nfsRefresh() {
	await withToast(async () => { nfs.shares = await getClient().call<NfsShare[]>('share.nfs.list'); });
}

export async function nfsLoadProtocol() {
	try {
		const all = await getClient().call<ProtocolStatus[]>('service.protocol.list');
		nfs.protocol = all.find(p => p.name === 'nfs') ?? null;
	} catch { /* ignore */ }
}

export async function nfsToggleEnabled(share: NfsShare) {
	await withToast(
		() => getClient().call('share.nfs.update', { id: share.id, enabled: !share.enabled }),
		i18n.t(share.enabled ? 'sharing.toast.shareDisabled' : 'sharing.toast.shareEnabled')
	);
	await nfsRefresh();
}

export async function nfsRemove(id: string) {
	if (!await confirm(i18n.t('sharing.confirm.deleteNfsShare'))) return;
	await withToast(
		() => getClient().call('share.nfs.delete', { id }),
		i18n.t('sharing.toast.nfsShareDeleted')
	);
	await nfsRefresh();
}

export async function nfsRemoveClient(share: NfsShare, host: string) {
	const clients = share.clients.filter(c => c.host !== host);
	await withToast(
		() => getClient().call('share.nfs.update', { id: share.id, clients }),
		i18n.t('sharing.toast.nfsClientRemoved')
	);
	await nfsRefresh();
}

export async function nfsAddClient(share: NfsShare) {
	if (!nfs.addClientHost) return;
	const clients = [...share.clients, { host: nfs.addClientHost, options: nfs.addClientOptions }];
	const ok = await withToast(
		() => getClient().call('share.nfs.update', { id: share.id, clients }),
		i18n.t('sharing.toast.nfsClientAdded')
	);
	if (ok !== undefined) {
		nfs.addClientShare = null;
		nfs.addClientHost = '';
		nfs.addClientOptions = 'rw,sync,no_subtree_check';
	}
	await nfsRefresh();
}
