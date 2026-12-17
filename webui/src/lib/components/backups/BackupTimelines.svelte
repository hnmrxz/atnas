<script lang="ts">
	/**
	 * BackupTimelines (v3.4 R187-work) — the two read-only timelines beside the
	 * backup profile list: run history (persisted last_run + engine job
	 * registry) and restore points (backup.snapshots). Presentational split
	 * only: refresh, pagination limits, browsing/restore/retry and all RPC
	 * remain owned by BackupsView.
	 */
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { History as HistoryIcon } from '@lucide/svelte';

	let {
		historyView,
		historyLimit,
		restorePointsView,
		restorePointLimit,
		jobKindLabelKey,
		formatUnixTimestamp,
		formatRunTimestamp,
		onRefresh,
		onBrowseHistory,
		onRetry,
		onShowMoreHistory,
		onOpenRestore,
		onBrowsePoint,
		onShowMoreRestorePoints
	}: {
		historyView: any[];
		historyLimit: number;
		restorePointsView: any[];
		restorePointLimit: number;
		jobKindLabelKey: (kind: any) => string | null;
		formatUnixTimestamp: (seconds: number) => string;
		formatRunTimestamp: (timestamp: string) => string;
		onRefresh: () => void;
		onBrowseHistory: (profileId: string, snapshotId: string) => void;
		onRetry: (profileId: string, kind: any) => void;
		onShowMoreHistory: () => void;
		onOpenRestore: (profileId: string, snapshot: any) => void;
		onBrowsePoint: (profileId: string, snapshotId: string) => void;
		onShowMoreRestorePoints: () => void;
	} = $props();
</script>

<!--
	The two timelines. Both are derived from data this view already
	reads: the persisted `last_run` + engine job registry for history,
	and `backup.snapshots` for restore points. No new RPC, no second
	scheduler.
-->
<aside class="space-y-4">
	<Card>
		<CardContent class="space-y-3 pt-4 pb-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="flex items-center gap-1.5 text-sm font-semibold">
					<HistoryIcon size={14} aria-hidden="true" />
					{i18n.t('backups.historySectionTitle')}
				</h2>
				<Button size="xs" variant="ghost" onclick={onRefresh}>{i18n.t('backups.refresh')}</Button>
			</div>
			{#if historyView.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.historyEmpty')}</p>
			{:else}
				<ol class="relative space-y-3 border-l border-border pl-4">
					{#each historyView.slice(0, historyLimit) as entry (entry.id)}
						<li class="relative space-y-1">
							<span
								class="absolute -left-[1.32rem] top-1.5 h-2 w-2 rounded-full {entry.status === 'failed' ? 'bg-destructive' : entry.status === 'ok' ? 'bg-primary' : 'bg-muted-foreground'}"
								aria-hidden="true"
							></span>
							<div class="flex flex-wrap items-center gap-2 text-xs">
								<span class="font-medium">{jobKindLabelKey(entry.kind) ? i18n.t(jobKindLabelKey(entry.kind) as string) : entry.kind}</span>
								<Badge variant={entry.status === 'failed' ? 'destructive' : entry.status === 'ok' ? 'secondary' : 'outline'}>
									{i18n.t(`backups.historyStatus.${entry.status}`)}
								</Badge>
							</div>
							<div class="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
								<span>{entry.profileName}</span>
								{#if entry.at > 0}<span>{formatUnixTimestamp(entry.at)}</span>{/if}
								{#if entry.durationSecs != null}<span>{i18n.t('backups.historyDuration', { secs: entry.durationSecs })}</span>{/if}
							</div>
							{#if entry.message}
								<p class="line-clamp-2 break-words text-xs text-muted-foreground">{entry.message}</p>
							{/if}
							{#if entry.snapshotId || entry.retry}
								<div class="flex flex-wrap gap-2 pt-0.5">
									{#if entry.snapshotId}
										<Button size="xs" variant="outline" onclick={() => onBrowseHistory(entry.profileId, entry.snapshotId as string)}>{i18n.t('backups.browse')}</Button>
									{/if}
									{#if entry.retry}
										<Button size="xs" variant="outline" onclick={() => onRetry(entry.profileId, entry.retry as any)}>{i18n.t('backups.retry')}</Button>
									{/if}
								</div>
							{/if}
						</li>
					{/each}
				</ol>
				{#if historyView.length > historyLimit}
					<Button size="xs" variant="ghost" onclick={onShowMoreHistory}>{i18n.t('backups.showMore')}</Button>
				{/if}
			{/if}
		</CardContent>
	</Card>

	<Card>
		<CardContent class="space-y-3 pt-4 pb-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="flex items-center gap-1.5 text-sm font-semibold">
					<HistoryIcon size={14} aria-hidden="true" />
					{i18n.t('backups.restorePointsTitle')}
				</h2>
				<p class="meta">{i18n.t('backups.restorePointsHint')}</p>
			</div>
			{#if restorePointsView.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('backups.noSnapshots')}</p>
			{:else}
				<ol class="relative space-y-3 border-l border-border pl-4">
					{#each restorePointsView.slice(0, restorePointLimit) as point (point.id)}
						<li class="relative space-y-1">
							<span class="absolute -left-[1.32rem] top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden="true"></span>
							<div class="flex flex-wrap items-center gap-2 text-xs">
								<span class="font-medium">{point.profileName}</span>
								<span class="text-muted-foreground">{formatRunTimestamp(point.time)}</span>
							</div>
							<div class="truncate font-mono text-xs text-muted-foreground" title={point.hostname}>{point.paths.join(', ')}</div>
							<div class="flex flex-wrap gap-2 pt-0.5">
								<Button size="xs" variant="secondary" onclick={() => onBrowsePoint(point.profileId, point.snapshotId)}>{i18n.t('backups.browse')}</Button>
								<Button size="xs" variant="outline" onclick={() => onOpenRestore(point.profileId, point.snapshot)}>{i18n.t('backups.restore')}</Button>
							</div>
						</li>
					{/each}
				</ol>
				{#if restorePointsView.length > restorePointLimit}
					<Button size="xs" variant="ghost" onclick={onShowMoreRestorePoints}>{i18n.t('backups.showMore')}</Button>
				{/if}
			{/if}
		</CardContent>
	</Card>
</aside>
