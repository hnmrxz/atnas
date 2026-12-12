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
	import { Z } from '$lib/z';
</script>

<Dialog
	open={confirmState.open}
	onOpenChange={(open) => {
		if (!open && confirmState.open) confirmRespond(false);
	}}
>
	<!-- A confirmation outranks the surface that asked for it. Both the drawer and
	     this dialog are modal (z-50 in the primitives), so whether the buttons are
	     clickable used to depend on which portal mounted last - opening the
	     uninstall confirmation from the app drawer put the dialog *under* the
	     drawer overlay and made it un-clickable (smoke-desktop A31). The palette
	     layer is 'above any drawer, below toasts', which is exactly this. -->
	<DialogContent class={`max-w-lg ${Z.palette}`} data-confirm-dialog="true">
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
