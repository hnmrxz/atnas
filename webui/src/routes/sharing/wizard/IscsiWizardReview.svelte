<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		fallbackName: string;
		prefix: string;
	}
	let { name, fallbackName, prefix }: Props = $props();
</script>

<span class="text-muted-foreground">{i18n.t('sharing.iscsi.reviewTarget')}</span>
<span class="font-mono text-xs">{prefix}:{(name || fallbackName).toLowerCase()}</span>
