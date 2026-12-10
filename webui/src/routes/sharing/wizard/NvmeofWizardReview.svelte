<script lang="ts">
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		fallbackName: string;
		addr: string;
		port: string;
		prefix: string;
	}
	let { name, fallbackName, addr, port, prefix }: Props = $props();
</script>

<span class="text-muted-foreground">{i18n.t('sharing.nvmeof.reviewSubsystem')}</span>
<span class="font-mono text-xs">{prefix}:{name || fallbackName}</span>
<span class="text-muted-foreground">{i18n.t('sharing.nvmeof.reviewListen')}</span>
<span>{addr}:{port}</span>
