<script lang="ts">
	/**
	 * FilesArchiveDialogs (v3.4 R180-work) — the compress, extract and batch
	 * rename dialogs of FilesView. Presentational split only: validation,
	 * debounced dry-run preview, unsaved guard, job watching, error mapping
	 * and every /api/files call remain owned by FilesView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import FileDialog from './FileDialog.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { requiredFieldCls } from '$lib/utils';
	import { Check, Loader2 } from '@lucide/svelte';
	import type { FileEntry } from '$lib/files-view';
	import type {
		BatchRenameReport,
		NameProblem,
		PlannedRenameRow
	} from '$lib/files-archive';

	type BatchRow = { path: string; name: string; newName: string };

	let {
		instanceId,
		archiveTargets,
		archiveName = $bindable(''),
		archiveProblem,
		archiveTried,
		archiveBusy,
		archiveError,
		extractTarget = $bindable<FileEntry | null>(null),
		extractOverwrite = $bindable(false),
		extractBusy,
		extractError,
		batchOpen = $bindable(false),
		batchRows,
		batchReport,
		batchPreviewing,
		batchApplying,
		batchError,
		batchConfirmable,
		onArchiveInput,
		onCloseCompress,
		onStartCompress,
		onCancelExtract,
		onStartExtract,
		onBeforeCloseBatch,
		onBatchOpenChange,
		onRequestCloseBatch,
		onScheduleBatchPreview,
		onApplyBatchRename,
		batchRowReport,
		batchRowStatus,
		batchRowReason,
		batchLocalProblem,
		batchRenamePlanCount
	}: {
		instanceId: string;
		archiveTargets: FileEntry[];
		archiveName?: string;
		archiveProblem: NameProblem | null;
		archiveTried: boolean;
		archiveBusy: boolean;
		archiveError: string;
		extractTarget?: FileEntry | null;
		extractOverwrite?: boolean;
		extractBusy: boolean;
		extractError: string;
		batchOpen?: boolean;
		batchRows: BatchRow[];
		batchReport: BatchRenameReport | null;
		batchPreviewing: boolean;
		batchApplying: boolean;
		batchError: string;
		batchConfirmable: boolean;
		onArchiveInput: () => void;
		onCloseCompress: () => void;
		onStartCompress: () => void;
		onCancelExtract: () => void;
		onStartExtract: () => void;
		onBeforeCloseBatch: () => boolean;
		onBatchOpenChange: (next: boolean) => void;
		onRequestCloseBatch: () => void;
		onScheduleBatchPreview: () => void;
		onApplyBatchRename: () => void;
		batchRowReport: (index: number) => PlannedRenameRow | null;
		batchRowStatus: (index: number) => string;
		batchRowReason: (index: number) => string;
		batchLocalProblem: (row: { newName: string }) => string;
		batchRenamePlanCount: (report: BatchRenameReport | null) => number;
	} = $props();
</script>

<!-- Compress (ZIP) dialog. The destination is the folder being viewed, which
     the body states: the operator cannot see it from the name alone. -->
{#if archiveTargets.length > 0}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">
					{archiveTargets.length === 1
						? i18n.t('files.archive.titleOne')
						: i18n.t('files.archive.titleMany', { count: archiveTargets.length })}
				</h3>
				<p class="mb-3 text-sm text-muted-foreground">{i18n.t('files.archive.body')}</p>
				<label for="files-archive-name-{instanceId}" class="text-sm font-medium">{i18n.t('files.archive.name')}</label>
				<Input
					id="files-archive-name-{instanceId}"
					bind:value={archiveName}
					class="mt-1 font-mono {requiredFieldCls(archiveProblem !== null, archiveTried)}"
					oninput={onArchiveInput}
					onkeydown={(e) => { if (e.key === 'Enter') onStartCompress(); if (e.key === 'Escape') onCloseCompress(); }} />
				{#if archiveTried && archiveProblem}
					<p class="mt-1 text-xs text-destructive-foreground" role="alert">
						{i18n.t(`files.batchRename.problem.${archiveProblem}`)}
					</p>
				{/if}
				{#if archiveError}
					<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{archiveError}</p>
				{/if}
				<div class="mt-4 flex justify-end gap-2">
					<Button variant="secondary" onclick={onCloseCompress} disabled={archiveBusy}>{i18n.t('common.cancel')}</Button>
					<Button onclick={onStartCompress} disabled={archiveBusy}>
						{archiveBusy ? i18n.t('files.archive.starting') : i18n.t('files.archive.action')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Extract dialog. Overwrite is a toggle rather than a checkbox so the state
     is one control with a visible pressed state on a phone too. -->
{#if extractTarget}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
		<Card class="w-full max-w-md">
			<CardContent class="pt-6">
				<h3 class="mb-2 text-lg font-semibold">{i18n.t('files.extract.title')}</h3>
				<p class="mb-3 text-sm text-muted-foreground">
					{i18n.t('files.extract.body', { name: extractTarget.name })}
				</p>
				<Button
					variant={extractOverwrite ? 'secondary' : 'outline'}
					size="sm"
					class="gap-1"
					aria-pressed={extractOverwrite}
					onclick={() => (extractOverwrite = !extractOverwrite)}>
					{#if extractOverwrite}<Check size={14} />{/if}
					{i18n.t('files.extract.overwrite')}
				</Button>
				<p class="mt-1 text-xs text-muted-foreground">{i18n.t('files.extract.overwriteHint')}</p>
				{#if extractError}
					<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{extractError}</p>
				{/if}
				<div class="mt-4 flex justify-end gap-2">
					<Button variant="secondary" onclick={onCancelExtract} disabled={extractBusy}>{i18n.t('common.cancel')}</Button>
					<Button onclick={onStartExtract} disabled={extractBusy}>
						{extractBusy ? i18n.t('files.extract.starting') : i18n.t('files.extract.action')}
					</Button>
				</div>
			</CardContent>
		</Card>
	</div>
{/if}

<!-- Batch rename. The preview is always the engine's dry run, so what the rows
     say is exactly what the confirmation would do. It is the third surface moved
     onto `FileDialog` (the task book's "rename uses a Modal" covers the batch
     form too): same focus restore, same Escape ladder, same unsaved guard. -->
<FileDialog
	bind:open={batchOpen}
	title={batchRows.length === 1
		? i18n.t('files.batchRename.titleOne')
		: i18n.t('files.batchRename.titleMany', { count: batchRows.length })}
	description={i18n.t('files.batchRename.body')}
	class="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
	showCloseButton={!batchApplying}
	onBeforeClose={onBeforeCloseBatch}
	onOpenChange={(next) => {
		if (!next) onBatchOpenChange(next);
	}}>
	<div class="min-h-0">
		<ul class="max-h-[55vh] divide-y divide-border overflow-auto">
			{#each batchRows as row, index (row.path)}
				{@const report = batchRowReport(index)}
				{@const local = batchLocalProblem(row)}
				<li class="grid grid-cols-1 gap-2 py-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
					<div class="min-w-0">
						<div class="text-xs text-muted-foreground">{i18n.t('files.batchRename.columnOld')}</div>
						<div class="truncate font-mono text-sm" title={row.name}>{row.name}</div>
					</div>
					<div class="min-w-0">
						<label class="text-xs text-muted-foreground" for="files-batch-name-{instanceId}-{index}">
							{i18n.t('files.batchRename.columnNew')}
						</label>
						<Input
							id="files-batch-name-{instanceId}-{index}"
							bind:value={row.newName}
							class="font-mono {requiredFieldCls(!!local, true)}"
							oninput={onScheduleBatchPreview} />
					</div>
					<div class="min-w-0 text-xs sm:text-right">
						{#if local}
							<span class="text-destructive-foreground">{local}</span>
						{:else if report}
							<span
								class={report.status === 'ok'
									? 'text-primary'
									: report.status === 'noop'
										? 'text-muted-foreground'
										: 'text-destructive-foreground'}>
								{batchRowStatus(index)}
							</span>
							{#if batchRowReason(index)}
								<div class="text-muted-foreground">{batchRowReason(index)}</div>
							{/if}
						{/if}
					</div>
				</li>
			{/each}
		</ul>
		<div class="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status">
			{#if batchPreviewing}
				<Loader2 size={13} class="animate-spin" /> {i18n.t('files.batchRename.previewing')}
			{:else if batchReport}
				{i18n.t('files.batchRename.summary', {
					ok: batchReport.summary.ok,
					noop: batchReport.summary.noop,
					invalid: batchReport.summary.invalid,
					conflict: batchReport.summary.conflict
				})}
			{:else}
				{i18n.t('files.batchRename.none')}
			{/if}
		</div>
		{#if batchError}
			<p class="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">{batchError}</p>
		{/if}
	</div>
	{#snippet footer()}
		<Button variant="secondary" onclick={onRequestCloseBatch} disabled={batchApplying}>
			{i18n.t('common.cancel')}
		</Button>
		<Button onclick={onApplyBatchRename} disabled={!batchConfirmable}>
			{batchApplying
				? i18n.t('files.working')
				: i18n.t('files.batchRename.confirm', { count: batchRenamePlanCount(batchReport) })}
		</Button>
	{/snippet}
</FileDialog>
