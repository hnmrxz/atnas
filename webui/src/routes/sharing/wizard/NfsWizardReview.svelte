<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		host: string;
		options: string;
	}
	let { host, options }: Props = $props();
</script>

<span class="text-muted-foreground">{i18n.t('sharing.nfs.reviewAllowed')}</span>
<span>{host || '*'}</span>
<span class="text-muted-foreground">{i18n.t('common.options')}</span>
<span class="text-xs">{options}</span>
