<script lang="ts">
	/**
	 * FilesPreviewDialog (v3.4 R184-work) — the media/text preview modal of
	 * FilesView. Presentational split only: preview loading, edit buffer RPC,
	 * guard/close policy and file state remain owned by FilesView.
	 */
	import { Button } from '$lib/components/ui/button';
	import MediaPreview from '$lib/components/MediaPreview.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Download, Pencil } from '@lucide/svelte';
	import type { FileEntry } from '$lib/files-view';

	let {
		previewFile,
		editing,
		editSaving,
		editBuffer = $bindable(''),
		previewText,
		previewImageFailed = $bindable(false),
		isRoot,
		inExternal,
		fileCategory,
		contentUrl,
		onClose,
		onStartEdit,
		onCancelEdit,
		onSaveEdit
	}: {
		previewFile: FileEntry | null;
		editing: boolean;
		editSaving: boolean;
		editBuffer?: string;
		previewText: string;
		previewImageFailed?: boolean;
		isRoot: boolean;
		inExternal: boolean;
		fileCategory: (name: string) => string;
		contentUrl: (entry: FileEntry) => string;
		onClose: () => void;
		onStartEdit: () => void;
		onCancelEdit: () => void;
		onSaveEdit: () => void;
	} = $props();
</script>

{#if previewFile}
	{@const cat = fileCategory(previewFile.name)}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]" role="button" tabindex="-1" onclick={() => { if (!editing) onClose(); }} onkeydown={(e) => { if (e.key === 'Escape' && !editing) onClose(); }}>
		<div class="relative flex flex-col max-w-[90vw] max-h-[90vh] rounded-lg border border-border bg-[#0f1117] shadow-2xl" role="presentation" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
			<!-- Header -->
			<div class="shrink-0 flex items-center justify-between px-4 py-2 border-b border-border">
				<span class="text-sm font-semibold text-white font-mono">{previewFile.name}{editing ? i18n.t('files.preview.editing') : ''}</span>
				<div class="flex items-center gap-2">
					{#if cat === 'text' && !isRoot && !inExternal}
						{#if editing}
							<Button size="xs" onclick={onSaveEdit} disabled={editSaving}>
								{editSaving ? i18n.t('files.preview.saving') : i18n.t('common.save')}
							</Button>
							<Button variant="ghost" size="xs" onclick={onCancelEdit} disabled={editSaving} class="text-white hover:text-white/80">
								{i18n.t('common.cancel')}
							</Button>
						{:else}
							<button
								class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
								onclick={onStartEdit}
								title={i18n.t('files.preview.editTitle')}>
								<Pencil size={12} /> {i18n.t('files.preview.edit')}
							</button>
						{/if}
					{/if}
					<a
						href={contentUrl(previewFile)}
						download={previewFile.name}
						class="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground transition-colors">
						<Download size={12} /> {i18n.t('files.download')}
					</a>
					<Button variant="ghost" size="xs" onclick={() => { if (!editing) onClose(); }} disabled={editing} class="text-white hover:text-white/80">
						{i18n.t('common.close')}
					</Button>
				</div>
			</div>

			<!-- Content -->
			<!-- Tall media properties must start at the scroll origin, not above it. -->
			<div class="flex-1 overflow-auto p-4 {cat === 'video' || cat === 'audio' ? 'min-h-0' : 'flex items-center justify-center min-h-[200px]'}">
				{#if cat === 'image'}
					{#if previewImageFailed}
						<!-- HEIC/HEIF arrive here today: the engine reads their capture date
						     but cannot decode them (no licence-compatible HEVC decoder), so an
						     <img> can only fail. Say so and offer the file, rather than
						     showing a broken image. -->
						<div class="text-center" role="status">
							<p class="text-sm text-muted-foreground">{i18n.t('files.preview.cannotPreview')}</p>
							<a
								class="mt-2 inline-block text-sm underline"
								href={contentUrl(previewFile)}
								download={previewFile.name}
							>
								{i18n.t('files.preview.download')}
							</a>
						</div>
					{:else}
						<img
							src={contentUrl(previewFile)}
							alt={previewFile.name}
							class="max-w-full max-h-[80vh] object-contain"
							onerror={() => (previewImageFailed = true)}
						/>
					{/if}
				{:else if cat === 'video' || cat === 'audio'}
					{#key contentUrl(previewFile)}
						<div class="dark w-[80vw] max-w-4xl text-foreground"><MediaPreview url={contentUrl(previewFile)} name={previewFile.name} mediaKind={cat} /></div>
					{/key}
				{:else if cat === 'pdf'}
					<iframe src={contentUrl(previewFile)} class="w-full h-[80vh]" title={previewFile.name}></iframe>
				{:else if cat === 'text'}
					{#if editing}
						<textarea
							bind:value={editBuffer}
							spellcheck="false"
							class="w-[80vw] max-w-3xl h-[70vh] resize-none rounded-md border border-input bg-background p-3 text-xs text-foreground font-mono"
							disabled={editSaving}
						></textarea>
					{:else}
						<pre class="w-full max-h-[80vh] overflow-auto text-xs text-success-foreground font-mono whitespace-pre-wrap p-4">{previewText || i18n.t('files.loading')}</pre>
					{/if}
				{/if}
			</div>
		</div>
	</div>
{/if}
