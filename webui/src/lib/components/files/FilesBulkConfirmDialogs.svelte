<script lang="ts">
	/**
	 * FilesBulkConfirmDialogs (v3.4 R184-work) — the batch restore and batch
	 * delete confirmation cards of FilesView. Presentational only: selection
	 * size, confirmation state, RPC calls and undo remain owned by FilesView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		selectedCount,
		restoreConfirm,
		bulkDeleteConfirm,
		onRunRestore,
		onCloseRestore,
		onRunBulkDelete,
		onCloseBulkDelete
	}: {
		selectedCount: number;
		restoreConfirm: boolean;
		bulkDeleteConfirm: boolean;
		onRunRestore: () => void;
		onCloseRestore: () => void;
		onRunBulkDelete: () => void;
		onCloseBulkDelete: () => void;
	} = $props();
</script>

<!-- Bulk delete confirm modal -->
{#if restoreConfirm}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{selectedCount === 1 ? i18n.t('files.restoreTitleOne') : i18n.t('files.restoreTitleMany', { count: selectedCount })}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{selectedCount === 1 ? i18n.t('files.restoreBodyLeadOne') : i18n.t('files.restoreBodyLeadMany')}<span class="font-medium text-foreground">{i18n.t('files.restoreBodyDanger')}</span>{i18n.t('files.restoreBodyTail')}
				</p>
				<div class="flex gap-2">
					<Button onclick={onRunRestore}>{i18n.t('files.restoreAction', { count: selectedCount })}</Button>
					<Button variant="secondary" onclick={onCloseRestore}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

{#if bulkDeleteConfirm}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)]">
		<Card class="w-full max-w-sm">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{selectedCount === 1 ? i18n.t('files.bulkDeleteTitleOne') : i18n.t('files.bulkDeleteTitleMany', { count: selectedCount })}</h3>
				<p class="mb-4 text-sm text-muted-foreground">
					{i18n.t('files.bulkDeleteBody')}
				</p>
				<div class="flex gap-2">
					<Button variant="destructive" onclick={onRunBulkDelete}>{i18n.t('files.bulkDeleteAction', { count: selectedCount })}</Button>
					<Button variant="secondary" onclick={onCloseBulkDelete}>{i18n.t('common.cancel')}</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}
