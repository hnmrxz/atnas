<script lang="ts">
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { i18n } from '$lib/i18n/i18n.svelte';

	interface Props {
		name: string;
		prefix: string;
	}
	let { name = $bindable(), prefix }: Props = $props();
</script>

<div class="mb-4">
	<Label>{i18n.t('sharing.iscsi.targetName')}</Label>
	<Input bind:value={name} placeholder="dbserver" class="mt-1" />
	<p class="mt-1 text-xs text-muted-foreground">IQN: {prefix}:{name.toLowerCase() || '...'}</p>
</div>
