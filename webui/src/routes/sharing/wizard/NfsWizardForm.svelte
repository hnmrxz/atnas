<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		host: string;
		options: string;
	}
	let { host = $bindable(), options = $bindable() }: Props = $props();
</script>

<div class="mb-4">
	<Label>{i18n.t('sharing.nfs.allowedNetwork')}</Label>
	<Input bind:value={host} placeholder={i18n.t('sharing.nfs.networkPlaceholder')} class="mt-1" />
</div>
<div class="mb-4">
	<Label>{i18n.t('sharing.nfs.exportOptions')}</Label>
	<Input bind:value={options} class="mt-1" />
</div>
