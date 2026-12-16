<script lang="ts">
	/**
	 * FilesSelectionBar (v3.4 R168) — the bulk-selection action bar of FilesView:
	 * how many entries are selected and the actions offered for them
	 * (copy / move / restore / compress / extract / batch rename / delete / clear).
	 *
	 * Presentational only: FilesView remains the single owner of the selection
	 * set, the selected entries, every dialog/busy flag and the RPC/undo logic.
	 * This component renders the bar and reports intent through callbacks.
	 */
	import { Archive, Copy, FolderInput, PackageOpen, Pencil, RotateCcw, Trash2 } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		visible,
		selectedCount,
		inExternal,
		inSnapshot,
		busy,
		zipExtractable,
		oncopy,
		onmove,
		onrestore,
		oncompress,
		onextract,
		onbatchrename,
		ondelete,
		onclear
	}: {
		visible: boolean;
		selectedCount: number;
		inExternal: boolean;
		inSnapshot: boolean;
		busy: boolean;
		zipExtractable: boolean;
		oncopy: () => void;
		onmove: () => void;
		onrestore: () => void;
		oncompress: () => void;
		onextract: () => void;
		onbatchrename: () => void;
		ondelete: () => void;
		onclear: () => void;
	} = $props();
</script>

{#if visible}
	<div class="mb-3 flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
		<span class="text-sm font-medium">{i18n.t('files.selectedCount', { count: selectedCount })}</span>
		<div class="ml-auto flex items-center gap-2">
			{#if inExternal}
				<Button size="sm" variant="outline" onclick={oncopy} disabled={busy}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
			{:else if inSnapshot}
				<Button size="sm" onclick={onrestore} disabled={busy}>
					<RotateCcw size={14} class="mr-1" /> {i18n.t('files.restore')}
				</Button>
				<Button size="sm" variant="outline" onclick={oncopy} disabled={busy}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
			{:else}
				<Button size="sm" variant="outline" onclick={oncopy} disabled={busy}>
					<Copy size={14} class="mr-1" /> {i18n.t('files.copy')}
				</Button>
				<Button size="sm" variant="outline" onclick={onmove} disabled={busy}>
					<FolderInput size={14} class="mr-1" /> {i18n.t('files.move')}
				</Button>
				<!-- Compress writes into the folder being viewed, so it is offered
				only where a file may be created: not on a read-only external
				drive or inside a snapshot (the branches above). -->
				<Button size="sm" variant="outline" class="gap-1" onclick={oncompress} disabled={busy}>
					<Archive size={14} /> {i18n.t('files.archive.action')}
				</Button>
				{#if zipExtractable}
					<Button size="sm" variant="outline" class="gap-1" onclick={onextract} disabled={busy}>
						<PackageOpen size={14} /> {i18n.t('files.extract.action')}
					</Button>
				{/if}
				{#if selectedCount >= 2}
					<Button size="sm" variant="outline" class="gap-1" onclick={onbatchrename} disabled={busy}>
						<Pencil size={14} /> {i18n.t('files.batchRename.action')}
					</Button>
				{/if}
				<Button size="sm" variant="destructive" onclick={ondelete} disabled={busy}>
					<Trash2 size={14} class="mr-1" /> {i18n.t('common.delete')}
				</Button>
			{/if}
			<Button size="sm" variant="ghost" onclick={onclear} disabled={busy}>
				{i18n.t('files.clear')}
			</Button>
		</div>
	</div>
{/if}
