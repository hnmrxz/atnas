<script lang="ts">
	/**
	 * RestoreJobPanel (v3.4 R169) — the floating restore-progress workspace of
	 * BackupsView (expanded card or minimised pill).
	 *
	 * Presentational only: BackupsView remains the single owner of the restore
	 * job state, its polling, the restore request, retry and dismiss logic and
	 * every RPC. Closing/minimising this panel never cancels an Engine job —
	 * the panel only reports the user's display intent through callbacks.
	 */
	import { Activity, ChevronUp, EyeOff, Minus, X } from '@lucide/svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	let {
		job,
		minimised,
		percent,
		profileName,
		stateLabel,
		active,
		errorHint,
		errorRaw,
		retryEnabled,
		report,
		reportHref,
		onminimise,
		onexpand,
		onhide,
		ondismiss,
		onretry
	}: {
		job: any;
		minimised: boolean;
		percent: number;
		profileName: string;
		stateLabel: string;
		active: boolean;
		errorHint: string;
		errorRaw: string;
		retryEnabled: boolean;
		report: any;
		reportHref: string;
		onminimise: () => void;
		onexpand: () => void;
		onhide: () => void;
		ondismiss: () => void;
		onretry: () => void;
	} = $props();
</script>

{#if minimised}
	<div
		class="fixed bottom-4 right-4 {Z.popover} flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 shadow-lg"
		data-restore-progress="minimised">
		<Activity size={14} aria-hidden="true" />
		<span class="text-xs font-medium">{i18n.t('backups.restorePanelMinimised')}</span>
		{#if active}
			<span class="text-xs text-muted-foreground">{percent}%</span>
		{/if}
		<Button
			size="icon-sm"
			variant="ghost"
			aria-label={i18n.t('backups.restorePanelExpand')}
			title={i18n.t('backups.restorePanelExpand')}
			onclick={onexpand}>
			<ChevronUp size={14} aria-hidden="true" />
		</Button>
	</div>
{:else}
	<section
		class="fixed bottom-4 right-4 w-[22rem] max-w-[calc(100vw-2rem)] {Z.popover} overflow-hidden rounded-lg border border-border bg-card shadow-xl"
		aria-labelledby="bk-restore-panel-title"
		data-restore-progress="expanded">
		<header class="flex items-start justify-between gap-2 border-b border-border px-3 py-2">
			<div class="min-w-0">
				<h2 id="bk-restore-panel-title" class="text-sm font-semibold">{i18n.t('backups.restorePanelTitle')}</h2>
				<p class="truncate text-xs text-muted-foreground">{profileName}</p>
			</div>
			<div class="flex shrink-0 gap-1">
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={i18n.t('backups.restorePanelMinimise')}
					title={i18n.t('backups.restorePanelMinimise')}
					onclick={onminimise}>
					<Minus size={14} aria-hidden="true" />
				</Button>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={i18n.t('backups.restorePanelHide')}
					title={i18n.t('backups.restorePanelHide')}
					onclick={onhide}>
					<EyeOff size={14} aria-hidden="true" />
				</Button>
				{#if !active}
					<!-- Dismiss the finished panel's DISPLAY only. A running job has no
					close affordance at all: there is no cancel RPC, and a close
					that looked like one would be a lie. -->
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label={i18n.t('backups.restorePanelDismiss')}
						title={i18n.t('backups.restorePanelDismiss')}
						onclick={ondismiss}>
						<X size={14} aria-hidden="true" />
					</Button>
				{/if}
			</div>
		</header>
		<div class="max-h-[60vh] space-y-2 overflow-auto p-3">
			<div class="flex flex-wrap items-center gap-2">
				<Badge variant={job.state === 'failed' ? 'destructive' : job.state === 'succeeded' ? 'secondary' : 'outline'}>
					{stateLabel}
				</Badge>
				{#if active}
					<span class="text-xs text-muted-foreground">{i18n.t('backups.jobPercent', { percent })}</span>
				{/if}
			</div>
			{#if active}
				<div class="bg-muted h-1.5 w-full overflow-hidden rounded" aria-hidden="true">
					<div class="bg-primary h-full" style="width: {percent}%"></div>
				</div>
			{/if}
			{#if job.progress}
				<pre class="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs text-muted-foreground">{job.progress}</pre>
			{/if}
			{#if errorRaw}
				<div class="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2">
					<div class="text-xs font-semibold text-destructive-foreground">{i18n.t('backups.failureTitle')}</div>
					<p class="text-xs text-muted-foreground">{errorHint}</p>
					<pre class="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{errorRaw}</pre>
					{#if retryEnabled}
						<Button size="xs" variant="outline" onclick={onretry}>{i18n.t('backups.retry')}</Button>
					{/if}
				</div>
			{/if}
			{#if report}
				<div class="space-y-1 rounded-md border border-border p-2">
					<p class="text-xs font-medium">{i18n.t('backups.restoreReportTitle')}</p>
					<p class="break-words text-xs text-muted-foreground">{report.summary}</p>
					<p class="text-xs text-muted-foreground">
						{i18n.t('backups.restoreReportCounts', {
							restored: report.files_restored,
							planned: report.files_planned,
							skipped: report.files_skipped,
							failed: report.files_failed
						})}
					</p>
					{#if report.files_failed === 0}
						<a class="text-xs underline" href={reportHref}>{i18n.t('backups.restoreOpenFiles')}</a>
					{/if}
				</div>
			{/if}
		</div>
		<p class="border-t border-border px-3 py-2 text-xs text-muted-foreground">{i18n.t('backups.restorePanelNote')}</p>
	</section>
{/if}
