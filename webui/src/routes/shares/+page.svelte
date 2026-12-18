<script lang="ts">
	import PageHeader from '$lib/components/ui/page-header.svelte';
	// Guest Shares moved into the Sharing page as a tab (alongside SMB/NFS/
	// iSCSI/NVMe-oF). This route is kept as a redirect so existing links and
	// bookmarks to /shares still land on the right place.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { i18n } from '$lib/i18n/i18n.svelte';

	onMount(() => {
		goto('/sharing#guest', { replaceState: true });
	});
</script>
<PageHeader title={i18n.t('shares.redirecting')} />


<p class="p-6 text-sm text-muted-foreground">{i18n.t('shares.redirecting')}</p>
