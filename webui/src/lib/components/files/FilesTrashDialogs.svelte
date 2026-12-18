<script lang="ts">
	/**
	 * FilesTrashDialogs (v3.4 R185-work) — the recycle bin, empty-trash
	 * confirmation and named permanent-delete confirmation of FilesView.
	 * Presentational split only: trash state, selection, confirmation targets,
	 * API calls, toasts and refresh decisions remain owned by FilesView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { File, FolderOpen, RotateCcw, Square, SquareCheck, Trash2 } from '@lucide/svelte';

	let {
		trashOpen,
		trashEntries,
		trashSelected,
		trashLoading,
		trashError,
		trashBusy,
		trashTruncated,
		trashAllSelected,
		viewPath,
		emptyTrashConfirm,
		purgeConfirmation,
		formatDate,
		formatSize,
		onLoadTrash,
		onOpenEmptyTrashConfirm,
		onCloseTrash,
		onToggleAllTrash,
		onRestoreSelectedTrash,
		onAskPurgeSelected,
		onToggleTrashEntry,
		onRestoreTrashEntry,
		onAskPurgeEntry,
		onEmptyTrash,
		onCancelEmptyTrash,
		onRunPurge,
		onCancelPurge
	}: {
		trashOpen: boolean;
		trashEntries: any[];
		trashSelected: Set<string>;
		trashLoading: boolean;
		trashError: string;
		trashBusy: boolean;
		trashTruncated: boolean;
		trashAllSelected: boolean;
		viewPath: string;
		emptyTrashConfirm: boolean;
		purgeConfirmation: any;
		formatDate: (epoch: number) => string;
		formatSize: (bytes: number) => string;
		onLoadTrash: () => void;
		onOpenEmptyTrashConfirm: () => void;
		onCloseTrash: () => void;
		onToggleAllTrash: () => void;
		onRestoreSelectedTrash: () => void;
		onAskPurgeSelected: () => void;
		onToggleTrashEntry: (id: string) => void;
		onRestoreTrashEntry: (entry: any) => void;
		onAskPurgeEntry: (entry: any) => void;
		onEmptyTrash: () => void;
		onCancelEmptyTrash: () => void;
		onRunPurge: () => void;
		onCancelPurge: () => void;
	} = $props();
</script>

<!-- Recycle bin. A page-level list rather than a folder in the listing: the
     entries live inside `<mount>/.atnas-trash/`, which browsing and search both
     hide, and restoring needs the original path from the bin's metadata. -->
{#if trashOpen}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
		<Card class="flex max-h-[85vh] w-full max-w-2xl flex-col">
			<CardContent class="flex min-h-0 flex-col pt-6">
				<div class="mb-1 flex items-center justify-between gap-2">
					<h3 class="text-lg font-semibold">{i18n.t('files.trash.title')}</h3>
					<div class="flex items-center gap-2">
						<Button variant="outline" size="sm" onclick={onLoadTrash} disabled={trashLoading || trashBusy}>
							{i18n.t('common.reload')}
						</Button>
						<Button
							variant="destructive"
							size="sm"
							class="gap-1"
							onclick={onOpenEmptyTrashConfirm}
							disabled={trashLoading || trashBusy || trashEntries.length === 0}>
							<Trash2 class="size-3.5" /> {i18n.t('files.trash.empty')}
						</Button>
					</div>
				</div>
				<p class="mb-3 text-xs text-muted-foreground">
					{i18n.t('files.trash.hint', { path: viewPath ? `/${viewPath}` : '/fs' })}
				</p>

				{#if trashEntries.length > 0 && !trashLoading}
					<div class="mb-3 flex flex-wrap items-center gap-2">
						<Button
							variant="ghost"
							size="sm"
							onclick={onToggleAllTrash}
							disabled={trashBusy}>
							{trashAllSelected ? i18n.t('files.trash.clearSelection') : i18n.t('files.trash.selectAll')}
						</Button>
						{#if trashSelected.size > 0}
							<span class="text-xs text-muted-foreground" role="status">
								{i18n.t('files.trash.selectedCount', { count: trashSelected.size })}
							</span>
							<Button
								variant="outline"
								size="sm"
								class="gap-1"
								onclick={onRestoreSelectedTrash}
								disabled={trashBusy}>
								<RotateCcw class="size-3.5" /> {i18n.t('files.trash.restoreSelected')}
							</Button>
							<Button
								variant="destructive"
								size="sm"
								class="gap-1"
								onclick={onAskPurgeSelected}
								disabled={trashBusy}>
								<Trash2 class="size-3.5" /> {i18n.t('files.trash.deleteForeverSelected')}
							</Button>
						{/if}
					</div>
				{/if}

				{#if trashLoading}
					<p class="py-6 text-center text-sm text-muted-foreground" role="status">{i18n.t('files.trash.loading')}</p>
				{:else if trashError}
					<p class="mb-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{trashError}</p>
				{:else if trashEntries.length === 0}
					<EmptyState title={i18n.t('files.trash.emptyState')} compact />
				{:else}
					<ul class="min-h-0 flex-1 divide-y divide-border overflow-auto" aria-label={i18n.t('files.trash.title')}>
						{#each trashEntries as entry (entry.id)}
							<li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
								<Button
									variant="ghost"
									size="icon-sm"
									class="shrink-0"
									aria-pressed={trashSelected.has(entry.id)}
									aria-label={trashSelected.has(entry.id)
										? i18n.t('files.trash.deselectAria', { name: entry.name })
										: i18n.t('files.trash.selectAria', { name: entry.name })}
									onclick={() => onToggleTrashEntry(entry.id)}
									disabled={trashBusy}>
									{#if trashSelected.has(entry.id)}
										<SquareCheck class="size-4" />
									{:else}
										<Square class="size-4" />
									{/if}
								</Button>
								<div class="flex min-w-0 flex-1 items-start gap-2">
									{#if entry.is_dir}
										<FolderOpen class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									{:else}
										<File class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
									{/if}
									<div class="min-w-0">
										<div class="truncate text-sm font-medium">{entry.name}</div>
										<div class="truncate font-mono text-xs text-muted-foreground" title={entry.original_path}>{entry.original_path}</div>
										<div class="text-xs text-muted-foreground">
											{i18n.t('files.trash.deletedAt', { when: formatDate(entry.deleted_at) })}
											{#if entry.deleted_by}
												· {i18n.t('files.trash.deletedBy', { user: entry.deleted_by })}
											{/if}
										</div>
									</div>
								</div>
								<span class="shrink-0 text-xs tabular-nums text-muted-foreground">
									{entry.is_dir ? i18n.t('files.trash.kindFolder') : formatSize(entry.size)}
								</span>
								<Button
									size="sm"
									variant="outline"
									class="gap-1"
									onclick={() => onRestoreTrashEntry(entry)}
									disabled={trashBusy}
									aria-label={i18n.t('files.trash.restoreAria', { name: entry.name })}>
									<RotateCcw class="size-3.5" /> {i18n.t('files.restore')}
								</Button>
								<Button
									size="sm"
									variant="destructive"
									class="gap-1"
									onclick={() => onAskPurgeEntry(entry)}
									disabled={trashBusy}
									aria-label={i18n.t('files.trash.deleteForeverAria', { name: entry.name })}>
									<Trash2 class="size-3.5" /> {i18n.t('files.trash.deleteForever')}
								</Button>
							</li>
						{/each}
					</ul>
				{/if}

				{#if trashTruncated}
					<p class="mt-2 text-xs text-muted-foreground">{i18n.t('files.trash.truncated', { count: trashEntries.length })}</p>
				{/if}
				<div class="mt-4 flex justify-end">
					<Button variant="secondary" onclick={onCloseTrash}>{i18n.t('common.close')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

{#if emptyTrashConfirm}
	<div class="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--scrim)]">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.trash.emptyTitle')}</h3>
				<p class="mb-4 text-sm text-muted-foreground">{i18n.t('files.trash.emptyBody')}</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={onEmptyTrash} disabled={trashBusy}>{i18n.t('files.trash.emptyAction')}</Button>
					<Button variant="secondary" onclick={onCancelEmptyTrash}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Named "delete forever" confirmation: one row is named in the title, a
     batch is counted and listed. The body states that this is permanent. -->
{#if purgeConfirmation}
	<div class="fixed inset-0 z-[60] flex items-center justify-center bg-[var(--scrim)] p-4">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">
					{i18n.t(purgeConfirmation.titleKey, purgeConfirmation.titleVars)}
				</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{i18n.t(purgeConfirmation.bodyKey, purgeConfirmation.bodyVars)}
				</p>
				{#if purgeConfirmation.ids.length > 1}
					<ul class="mb-4 max-h-40 overflow-auto rounded-md border border-border px-3 py-2 text-sm">
						{#each purgeConfirmation.shownNames as name, index (index)}
							<li class="truncate font-medium">{name}</li>
						{/each}
						{#if purgeConfirmation.hiddenCount > 0}
							<li class="text-xs text-muted-foreground">
								{i18n.t('files.trash.deleteForeverMore', { count: purgeConfirmation.hiddenCount })}
							</li>
						{/if}
					</ul>
				{/if}
				<div class="flex gap-2">
					<Button variant="destructive" onclick={onRunPurge} disabled={trashBusy}>
						{i18n.t('files.trash.deleteForeverAction')}
					</Button>
					<Button variant="secondary" onclick={onCancelPurge}>
						{i18n.t('common.cancel')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}
