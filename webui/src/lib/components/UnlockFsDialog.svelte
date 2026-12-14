<script lang="ts">
	import { unlockFsState, unlockFsRespond } from '$lib/unlock-fs.svelte';
	import { Z } from '$lib/z';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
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

	let passphrase = $state('');
	let submitting = $state(false);

	async function submit() {
		if (!passphrase || submitting) return;
		const name = unlockFsState.fsName;
		submitting = true;
		const result = await withToast(
			() => getClient().call('fs.unlock', { name, passphrase }),
			i18n.t('components.unlockFs.unlockedToast', { name }),
		);
		submitting = false;
		passphrase = '';
		// `withToast` resolves to undefined on RPC failure (the
		// toast renders the error). Either way the dialog closes —
		// the caller decides what to do next based on the boolean.
		unlockFsRespond(result !== undefined);
	}

	function cancel() {
		passphrase = '';
		unlockFsRespond(false);
	}

	// Wipe the passphrase whenever the dialog opens or closes so session
	// reset cannot leave a typed secret in this persistent component.
	$effect(() => {
		void unlockFsState.open;
		passphrase = '';
		submitting = false;
	});
</script>

<Dialog
	open={unlockFsState.open}
	onOpenChange={(v) => {
		if (!v) cancel();
	}}
>
	<DialogContent class={`max-w-sm ${Z.palette}`}>
		<DialogHeader>
			<DialogTitle>{i18n.t('components.unlockFs.title', { name: unlockFsState.fsName })}</DialogTitle>
			<DialogDescription>
				{i18n.t('components.unlockFs.description')}
			</DialogDescription>
		</DialogHeader>
		<input
			type="password"
			bind:value={passphrase}
			class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
			placeholder={i18n.t('components.unlockFs.passphrase')}
			onkeydown={(e) => {
				if (e.key === 'Enter') submit();
			}}
			disabled={submitting}
		/>
		<DialogFooter class="gap-2">
			<Button variant="outline" onclick={cancel} disabled={submitting}>{i18n.t('common.cancel')}</Button>
			<Button onclick={submit} disabled={!passphrase || submitting}>
				{submitting ? i18n.t('components.unlockFs.unlocking') : i18n.t('components.unlockFs.unlock')}
			</Button>
		</DialogFooter>
	</DialogContent>
</Dialog>
