<script lang="ts">
	/**
	 * BrowseSnapshotDialog (v3.4 R186-work) — the snapshot tree browser,
	 * multi-select and bounded selective-restore form of BackupsView.
	 * Presentational split only: listing/selection/destination state, browse
	 * requests, restore start, polling and all RPC remain in BackupsView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Badge } from '$lib/components/ui/badge';
	import * as Dialog from '$lib/components/ui/dialog';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatDateTime } from '$lib/format';
	import {
		browseRowDetail,
		browseUp,
		filesLink,
		isRestoreActive,
		isSelected,
		restoreItemBadgeVariant,
		restoreItemLabelKey,
		restorePercent,
		restoreStateLabelKey,
		selectionCount
	} from '$lib/backup-restore';
	import { FolderOpen, RotateCcw } from '@lucide/svelte';
	import type { BackupListing, BackupBrowseRow } from '$lib/backup-restore';

	let {
		open,
		browseListing,
		browseLoading,
		browseError,
		browseSelected,
		browseDestination = $bindable(''),
		browseOverwrite = $bindable(false),
		browsePickerOpen = $bindable(false),
		browseRowsView,
		browseTrailView,
		browseLabelView,
		browseTargetsView,
		browseDestinationProblemView,
		browseCollision,
		browseCanRestore,
		restoreBusy,
		restoreJob,
		restoreError,
		restoreReport,
		browseProfileId,
		onClose,
		onBrowsePath,
		onToggleBrowseSelection,
		onActivateBrowseRow,
		onClearSelection,
		onStartSelectiveRestore
	}: {
		open: boolean;
		browseListing: BackupListing | null;
		browseLoading: boolean;
		browseError: string | null;
		browseSelected: string[];
		browseDestination?: string;
		browseOverwrite?: boolean;
		browsePickerOpen?: boolean;
		browseRowsView: BackupBrowseRow[];
		browseTrailView: { name: string; path: string }[];
		browseLabelView: string;
		browseTargetsView: { path: string; destination?: string }[];
		browseDestinationProblemView: string | null;
		browseCollision: boolean;
		browseCanRestore: boolean;
		restoreBusy: boolean;
		restoreJob: any;
		restoreError: string | null;
		restoreReport: any;
		browseProfileId: string | null;
		onClose: () => void;
		onBrowsePath: (path: string) => void;
		onToggleBrowseSelection: (path: string) => void;
		onActivateBrowseRow: (row: BackupBrowseRow) => void;
		onClearSelection: () => void;
		onStartSelectiveRestore: () => void;
	} = $props();
</script>

<!-- Browse-a-snapshot dialog: the tree, a multi-select, and a bounded restore -->
<Dialog.Root {open} onOpenChange={(next) => { if (!next) onClose(); }}>
	<Dialog.Content class="flex max-h-[88vh] w-[94vw] max-w-4xl flex-col gap-0 bg-card p-0">
		<Dialog.Header class="border-b border-border px-4 py-3 pr-12">
			<Dialog.Title class="text-sm">{i18n.t('backups.browseSnapshotTitle')}</Dialog.Title>
			<Dialog.Description class="text-xs">
				{#if browseListing}
					{i18n.t('backups.browseSnapshotDescription', { snapshot: browseLabelView })}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<div class="min-h-0 flex-1 space-y-3 overflow-auto p-4">
			<div class="flex flex-wrap items-center gap-1 font-mono text-xs">
				{#each browseTrailView as crumb, index (crumb.path)}
					{#if index > 0}<span class="text-muted-foreground">/</span>{/if}
					<Button
						size="xs"
						variant="ghost"
						disabled={crumb.path === (browseListing?.path ?? '') || browseLoading}
						onclick={() => onBrowsePath(crumb.path)}
					>
						{crumb.name}
					</Button>
				{/each}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<Button
					size="xs"
					variant="outline"
					disabled={!browseListing?.path || browseLoading}
					onclick={() => { if (browseListing) onBrowsePath(browseUp(browseListing)); }}
				>
					<FolderOpen size={12} class="mr-1" /> {i18n.t('backups.browseUp')}
				</Button>
				{#if browseLoading}
					<span class="text-xs text-muted-foreground">{i18n.t('backups.browseLoading')}</span>
				{/if}
				{#if browseListing?.truncated}
					<span class="text-xs text-muted-foreground">{i18n.t('backups.browseTruncated')}</span>
				{/if}
			</div>

			{#if browseError}
				<p class="break-words text-sm text-destructive-foreground" role="alert">
					{i18n.t('backups.browseError', { error: browseError })}
				</p>
			{/if}

			<div class="max-h-72 overflow-y-auto rounded-md border border-border">
				{#if browseRowsView.length === 0}
					<p class="p-3 text-sm text-muted-foreground">{i18n.t('backups.browseEmpty')}</p>
				{:else}
					<ul>
						{#each browseRowsView as row (row.path)}
							<li class="flex items-center gap-2 border-b border-border/40 px-2 py-1 last:border-0">
								<Button
									size="xs"
									variant={isSelected(browseSelected, row.path) ? 'default' : 'outline'}
									class="shrink-0"
									aria-pressed={isSelected(browseSelected, row.path)}
									onclick={() => onToggleBrowseSelection(row.path)}
								>
									{isSelected(browseSelected, row.path)
										? i18n.t('backups.selectionSelected')
										: i18n.t('backups.selectionSelect')}
								</Button>
								<Button
									variant="ghost"
									class="min-w-0 flex-1 justify-start"
									aria-label={row.is_dir
										? i18n.t('backups.browseOpenFolder', { name: row.name })
										: i18n.t('backups.selectionSelect')}
									onclick={() => onActivateBrowseRow(row)}
								>
									{#if row.is_dir}
										<FolderOpen size={14} class="mr-2 shrink-0" aria-hidden="true" />
									{/if}
									<span class="truncate font-mono text-xs">{row.name}</span>
									<span class="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
										{browseRowDetail(row, formatBytes, (seconds) =>
											formatDateTime(new Date(seconds * 1000))
										)}
									</span>
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<span class="text-xs text-muted-foreground">
					{i18n.t('backups.selectionCount', { count: selectionCount(browseSelected) })}
				</span>
				{#if browseSelected.length > 0}
					<Button size="xs" variant="outline" onclick={onClearSelection}>
						{i18n.t('backups.clearSelection')}
					</Button>
				{/if}
			</div>
			{#if browseSelected.length > 0}
				<ul class="flex flex-wrap gap-1">
					{#each browseSelected as path (path)}
						<li>
							<Button
								size="xs"
								variant="secondary"
								class="font-mono"
								title={i18n.t('backups.selectionRemove')}
								onclick={() => onToggleBrowseSelection(path)}
							>
								{path}
							</Button>
						</li>
					{/each}
				</ul>
			{/if}

			<div class="space-y-3 rounded-md border border-border p-3">
				<div>
					<Label for="browse-restore-destination">{i18n.t('backups.restoreDestinationLabel')}</Label>
					<div class="mt-1 flex flex-col gap-2 sm:flex-row">
						<Input
							id="browse-restore-destination"
							bind:value={browseDestination}
							placeholder="/fs/tank/restored"
							class="font-mono"
							disabled={restoreBusy}
							autocomplete="off"
							spellcheck="false"
						/>
						<Button variant="outline" disabled={restoreBusy} onclick={() => (browsePickerOpen = true)}>
							<FolderOpen size={14} class="mr-1" /> {i18n.t('backups.chooseDestination')}
						</Button>
					</div>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restoreDestinationHint')}</p>
					{#if browseTargetsView.length > 0 && browseDestination}
						<ul class="mt-1 space-y-0.5">
							{#each browseTargetsView as target (target.path)}
								<li class="truncate font-mono text-xs text-muted-foreground">
									{target.destination || target.path}
								</li>
							{/each}
						</ul>
					{/if}
					{#if browseDestinationProblemView}
						<p class="mt-1 text-xs text-destructive-foreground" role="alert">{browseDestinationProblemView}</p>
					{/if}
					{#if browseCollision}
						<p class="mt-1 text-xs text-destructive-foreground" role="alert">
							{i18n.t('backups.restoreSelectionCollision')}
						</p>
					{/if}
				</div>

				<div>
					<span class="text-sm font-medium">{i18n.t('backups.restoreOverwriteLegend')}</span>
					<div class="mt-1 flex flex-wrap gap-2">
						<Button
							size="sm"
							variant={browseOverwrite ? 'outline' : 'default'}
							disabled={restoreBusy}
							onclick={() => (browseOverwrite = false)}
						>
							{i18n.t('backups.overwriteKeep')}
						</Button>
						<Button
							size="sm"
							variant={browseOverwrite ? 'default' : 'outline'}
							disabled={restoreBusy}
							onclick={() => (browseOverwrite = true)}
						>
							{i18n.t('backups.overwriteReplace')}
						</Button>
					</div>
					<p class="mt-1 text-xs text-muted-foreground">{i18n.t('backups.restoreOverwriteHint')}</p>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<Button disabled={!browseCanRestore} onclick={onStartSelectiveRestore}>
						<RotateCcw size={14} class="mr-1" /> {i18n.t('backups.restoreSelected')}
					</Button>
					{#if browseSelected.length === 0}
						<span class="text-xs text-muted-foreground">{i18n.t('backups.restoreNoSelection')}</span>
					{/if}
				</div>
			</div>

			{#if restoreJob && restoreJob.profile_id === browseProfileId}
				<div class="space-y-2 rounded-md border border-border p-3">
					<div class="flex flex-wrap items-center gap-2">
						<Badge variant={restoreJob.state === 'failed' ? 'destructive' : 'secondary'}>
							{i18n.t(restoreStateLabelKey(restoreJob.state))}
						</Badge>
						{#if isRestoreActive(restoreJob)}
							<span class="text-xs text-muted-foreground">
								{i18n.t('backups.restoreProgress', { percent: restorePercent(restoreJob) })}
							</span>
						{/if}
					</div>
					{#if isRestoreActive(restoreJob)}
						<div class="bg-muted h-1.5 w-full overflow-hidden rounded">
							<div class="bg-primary h-full" style="width: {restorePercent(restoreJob)}%"></div>
						</div>
					{/if}
					{#if restoreJob.progress}
						<pre class="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{restoreJob.progress}</pre>
					{/if}
					{#if restoreError}
						<p class="break-words text-sm text-destructive-foreground" role="status">{restoreError}</p>
					{/if}
				</div>
			{/if}

			{#if restoreReport && restoreJob?.profile_id === browseProfileId}
				<div class="space-y-2 rounded-md border border-border p-3">
					<h3 class="text-sm font-semibold">{i18n.t('backups.restoreReportTitle')}</h3>
					<p class="break-words text-sm">{restoreReport.summary}</p>
					<p class="text-xs text-muted-foreground">
						{i18n.t('backups.restoreReportCounts', {
							restored: restoreReport.files_restored,
							planned: restoreReport.files_planned,
							skipped: restoreReport.files_skipped,
							failed: restoreReport.files_failed,
						})}
					</p>
					{#if restoreReport.partial}
						<p class="text-xs text-muted-foreground">
							{i18n.t('backups.restoreReportPartial', { bound: restoreReport.stopped })}
						</p>
					{/if}
					{#if restoreReport.items.length > 0}
						<ul class="space-y-1">
							{#each restoreReport.items as item (item.path)}
								<li class="flex flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-xs">
									<Badge variant={restoreItemBadgeVariant(item.state)}>
										{i18n.t(restoreItemLabelKey(item.state))}
									</Badge>
									<span class="break-all font-mono">{item.path}</span>
									<span class="break-words text-muted-foreground">{item.note}</span>
								</li>
							{/each}
						</ul>
					{/if}
					{#if restoreReport.files_failed === 0}
						<a class="text-sm underline" href={filesLink(restoreReport.destination)}>
							{i18n.t('backups.restoreOpenFiles')}
						</a>
					{/if}
				</div>
			{/if}
		</div>
	</Dialog.Content>
</Dialog.Root>
