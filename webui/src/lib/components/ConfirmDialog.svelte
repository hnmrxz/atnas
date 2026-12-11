<script lang="ts">
	import { confirmState, confirmRespond } from '$lib/confirm.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		Dialog,
		DialogContent,
		DialogHeader,
		DialogTitle,
		DialogDescription,
		DialogFooter,
	} from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
</script>

<Dialog
	open={confirmState.open}
	onOpenChange={(open) => {
		if (!open && confirmState.open) confirmRespond(false);
	}}
>
	<DialogContent class="max-w-lg">
		<DialogHeader>
			<DialogTitle>{confirmState.title}</DialogTitle>
			{#if confirmState.message}
				<!-- whitespace-pre-line preserves embedded `\n` as line breaks
				     while collapsing other whitespace runs. Lets callers pass
				     multi-line messages (e.g. the FS-dependents impact preview)
				     without having to switch to a richer dialog component. -->
				<DialogDescription class="whitespace-pre-line"
					>{confirmState.message}</DialogDescription
				>
			{/if}
		</DialogHeader>
		<DialogFooter class="gap-2">
			<!-- Defaults resolved here, not in the store: the store is a module
			     singleton and resolving at import would freeze the language. -->
			<Button variant="outline" onclick={() => confirmRespond(false)}>{confirmState.cancelLabel ?? i18n.t('common.cancel')}</Button>
			<Button variant="destructive" onclick={() => confirmRespond(true)}>{confirmState.confirmLabel ?? i18n.t('common.confirm')}</Button>
		</DialogFooter>
	</DialogContent>
</Dialog>
