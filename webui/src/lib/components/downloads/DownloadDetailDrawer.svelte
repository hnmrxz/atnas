<script lang="ts">
	/**
	 * Per-task detail drawer for one download (DESKTOP.md R2-06).
	 *
	 * The queue row can show a name, a state badge and a progress bar; it has no
	 * room for the full URL, the destination directory, both byte counters, the
	 * engine's own error text and the reason a button is unavailable. That is
	 * what this drawer is for. It shows the SAME facts the row derives — state,
	 * percent, progress text — through the same \`$lib/downloads\` functions, so
	 * the two surfaces cannot disagree about one transfer.
	 *
	 * Presentation only: it renders what it is given and calls back for actions,
	 * so the component is mountable in the Node test suite with no engine.
	 */
	import { Drawer } from '$lib/components/ui/drawer';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import { formatBytes, formatDateTime } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import {
		canCancel,
		canRemove,
		downloadPercent,
		progressLabel,
		progressValueText,
		stateBadgeVariant,
		stateLabelKey,
		isCancelling,
		type DownloadJob
	} from '$lib/downloads';
	import { canRetry } from '$lib/downloads-view-state';

	interface Props {
		/** The task this drawer describes; \`null\` keeps it closed. */
		job: DownloadJob | null;
		/** The same role gate the queue uses; false hides every action. */
		canMutate: boolean;
		/** The id of a mutation in flight, or \`null\`. */
		busy: string | null;
		onRetry: (job: DownloadJob) => void;
		onCancel: (job: DownloadJob) => void;
		onRemove: (job: DownloadJob) => void;
		onClose: () => void;
	}

	let { job, canMutate, busy, onRetry, onCancel, onRemove, onClose }: Props = $props();

	const open = $derived(job !== null);
	const disabled = $derived(job !== null && busy === job.id);
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
	const bytes = (value: number) => formatBytes(value);
</script>

<Drawer
	{open}
	side="right"
	id="download-detail"
	title={i18n.t('downloads.detail.title')}
	description={job?.filename ?? ''}
	onOpenChange={(next) => {
		if (!next) onClose();
	}}
>
	{#if job}
		<div class="space-y-4 text-sm">
			<div class="flex items-center gap-2">
				<Badge variant={stateBadgeVariant(job.state)}>{i18n.t(stateLabelKey(job.state))}</Badge>
				{#if isCancelling(job)}
					<span class="text-xs text-muted-foreground">{i18n.t('downloads.cancelling')}</span>
				{/if}
			</div>

			<dl class="space-y-1">
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">
						{i18n.t('downloads.detail.filename')}
					</dt>
					<dd class="min-w-0 break-words font-medium">{job.filename}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">
						{i18n.t('downloads.detail.url')}
					</dt>
					<dd class="min-w-0 break-words font-mono text-xs">{job.url}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">
						{i18n.t('downloads.detail.directory')}
					</dt>
					<dd class="min-w-0 break-words font-mono text-xs">{job.directory}</dd>
				</div>
				<div class="flex gap-2">
					<dt class="w-28 shrink-0 text-xs text-muted-foreground">
						{i18n.t('downloads.detail.started')}
					</dt>
					<dd class="min-w-0">{formatDateTime(job.started_at)}</dd>
				</div>
				{#if job.finished_at !== null}
					<div class="flex gap-2">
						<dt class="w-28 shrink-0 text-xs text-muted-foreground">
							{i18n.t('downloads.detail.finished')}
						</dt>
						<dd class="min-w-0">{formatDateTime(job.finished_at)}</dd>
					</div>
				{/if}
			</dl>

			<div class="space-y-1">
				<ProgressBar
					value={downloadPercent(job)}
					label={progressLabel(job, t)}
					valueText={progressValueText(job, t, bytes)} />
				<p class="text-xs tabular-nums text-muted-foreground">
					{progressValueText(job, t, bytes)}
				</p>
			</div>

			{#if job.error}
				<p class="text-xs text-destructive-foreground" role="alert">{job.error}</p>
			{/if}

			{#if canMutate}
				<div class="flex flex-wrap gap-2 border-t border-border pt-3">
					{#if canRetry(job)}
						<Button size="sm" disabled={disabled} onclick={() => onRetry(job)}>
							{i18n.t('downloads.retry')}
						</Button>
					{/if}
					{#if canCancel(job)}
						<Button size="sm" variant="outline" disabled={disabled} onclick={() => onCancel(job)}>
							{i18n.t('downloads.cancel')}
						</Button>
					{/if}
					{#if canRemove(job)}
						<Button size="sm" variant="ghost" disabled={disabled} onclick={() => onRemove(job)}>
							{i18n.t('downloads.remove')}
						</Button>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</Drawer>
