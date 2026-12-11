<script lang="ts">
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import { MAX_FOLDER_NAME, normalizeFolderName } from '$lib/desktop-preferences';
	import { i18n } from '$lib/i18n/i18n.svelte';

	/**
	 * Create/rename a desktop folder.
	 *
	 * This is the ONLY place the desktop asks for text, and it uses the `Input`
	 * primitive, never a bare native text field: the design-system ratchet counts
	 * native inputs and has exactly zero headroom (226/226), so a new one would be
	 * a regression by definition. A folder *name* is a legitimate free-text field —
	 * everything else on the desktop is a choice.
	 *
	 * The dialog is a real `Dialog` (portalled, focus-trapped, Escape-closing via
	 * bits-ui + the dismiss stack), which is also what makes it the honest test of
	 * the R2 review's defect 4.4: a modal opened from the desktop must sit above
	 * every window and above the dock.
	 *
	 * `normalizeFolderName` is the same function the document uses, so what the
	 * input shows, what is saved and what the duplicate check compares are one
	 * string — no whitespace-only folder can exist.
	 */
	let { open = $bindable(false), mode, initialName = '', onsubmit, onclose }: {
		open: boolean;
		mode: 'create' | 'rename';
		initialName?: string;
		/** Receives the normalized name. Called only when it is non-empty. */
		onsubmit: (name: string) => void;
		onclose: () => void;
	} = $props();

	const uid = $props.id();
	const fieldId = `desktop-folder-name-${uid}`;

	let name = $state('');

	// Re-seed on every open, so "New folder" never inherits the previous name and
	// "Rename" always starts from the folder's current one.
	$effect(() => {
		if (!open) return;
		name = initialName;
	});

	const normalized = $derived(normalizeFolderName(name));
	const title = $derived(
		mode === 'create' ? i18n.t('desktop.folderCreateTitle') : i18n.t('desktop.folderRenameTitle')
	);

	function submit(): void {
		if (normalized.length === 0) return;
		onsubmit(normalized);
	}
</script>

<Dialog.Root bind:open onOpenChange={(next) => (next ? undefined : onclose())}>
	<Dialog.Content data-desktop-folder-dialog={mode}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
		</Dialog.Header>
		<form
			onsubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			class="flex flex-col gap-3"
		>
			<label class="text-xs font-medium text-muted-foreground" for={fieldId}>
				{i18n.t('desktop.folderName')}
			</label>
			<Input
				id={fieldId}
				bind:value={name}
				placeholder={mode === 'create' ? i18n.t('desktop.folderFallback') : undefined}
				maxlength={MAX_FOLDER_NAME}
				autocomplete="off"
				class="text-sm"
			/>
			<Dialog.Footer>
				<Button variant="ghost" onclick={onclose}>{i18n.t('common.cancel')}</Button>
				<Button type="submit" disabled={normalized.length === 0}>
					{mode === 'create' ? i18n.t('common.create') : i18n.t('common.save')}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
