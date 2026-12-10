<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		addr: string;
		port: string;
		prefix: string;
	}
	let { name = $bindable(), addr = $bindable(), port = $bindable(), prefix }: Props = $props();
</script>

<div class="mb-4">
	<Label>{i18n.t('sharing.nvmeof.subsystemName')}</Label>
	<Input bind:value={name} placeholder="storage-vol" class="mt-1" />
	<p class="mt-1 text-xs text-muted-foreground">NQN: {prefix}:{name || '...'}</p>
</div>
<div class="grid grid-cols-2 gap-4 mb-4">
	<div>
		<Label>{i18n.t('sharing.panel.listenAddress')}</Label>
		<Input bind:value={addr} placeholder="0.0.0.0" class="mt-1" />
	</div>
	<div>
		<Label>{i18n.t('sharing.panel.port')}</Label>
		<Input bind:value={port} placeholder="4420" class="mt-1" />
	</div>
</div>
