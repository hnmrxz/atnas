import { getClient, registerSessionReset } from '$lib/client';
import { withToast } from '$lib/toast.svelte';
import { i18n } from '$lib/i18n/i18n.svelte';
import type { RdmaStatus } from '$lib/types';

function initialRdmaState() {
	return { status: null as RdmaStatus | null, loading: false };
}

export const rdma = $state(initialRdmaState());

export function resetRdmaState() {
	Object.assign(rdma, initialRdmaState());
}

registerSessionReset(resetRdmaState);

export async function rdmaLoad() {
	rdma.loading = true;
	try {
		rdma.status = await getClient().call<RdmaStatus>('system.rdma.status');
	} catch {
		// Older engine without the RPC: hide the card instead of failing
		// the sharing page.
		rdma.status = null;
	}
	rdma.loading = false;
}

export async function rdmaSet(enabled: boolean) {
	const res = await withToast(
		() => getClient().call<RdmaStatus>('system.rdma.set', { enabled }),
		i18n.t(enabled ? 'sharing.toast.rdmaEnabled' : 'sharing.toast.rdmaDisabled'),
	);
	if (res) rdma.status = res;
}
