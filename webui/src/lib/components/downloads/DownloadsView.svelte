<script lang="ts">
	/**
	 * The download manager — ONE implementation, mounted two ways (DESKTOP.md R2
	 * C4/C8).
	 *
	 * Route mode: `src/routes/downloads/+page.svelte` builds a route host and
	 * mounts this component. Window mode: the desktop frame installs
	 * `APP_HOST_CONTEXT` and this view talks to that host instead, so `active`
	 * can go false when the window is covered and the poll timer can stop.
	 *
	 * The engine owns the state machine, the SSRF verdict and the limits
	 * (`engine/atnas-engine/src/router/downloads.rs`); this view is the form, the
	 * queue, the per-task detail drawer and three actions.
	 *
	 * POLLING (C8). The old page polled every 3 s while something was in flight.
	 * The chain now also requires `active && !document.hidden` (the shared
	 * `$lib/view-lifecycle` rule), and a `visibilitychange` listener re-arms it
	 * when the tab comes back — so a covered window or a background tab stops
	 * asking the engine for a list nobody is looking at. `onDestroy` removes the
	 * listener and the timer; a minimized window is unmounted outright.
	 *
	 * RETRY. The engine has no retry RPC, so "retry" is exactly the request the
	 * failed job carried, re-issued through `downloads.start` — same URL, same
	 * directory, same name. No new method, no second downloader.
	 */
	import { getContext, onDestroy, onMount } from 'svelte';
	import { Download, FolderOpen, RefreshCw, X } from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import { canMutatePage, mutationDeniedReason } from '$lib/permissions';
	import {
		ACTIVE_POLL_MS,
		canCancel,
		canRemove,
		downloadPercent,
		isActive,
		isCancelling,
		progressLabel,
		progressValueText,
		sortedJobs,
		stateBadgeVariant,
		stateLabelKey,
		type DownloadJob
	} from '$lib/downloads';
	import {
		canRetry,
		clearStartedFields,
		closeDetail as closeDetailState,
		createDownloadsViewState,
		detailJob,
		pollWhilePending,
		retryRequest
	} from '$lib/downloads-view-state';
	import { confirmDangerous } from '$lib/confirm-dangerous.svelte';
	import type { AuthMe } from '$lib/types';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import DownloadDetailDrawer from './DownloadDetailDrawer.svelte';
	import { APP_HOST_CONTEXT, routeHost, type AppHostContext } from '$lib/components/desktop/context';
	import { pickAppHost } from '$lib/components/apps/host-mode';

	/**
	 * The host this instance talks to (C4). The route adapter passes a route
	 * host; a window frame installs a window host, and `pickAppHost` lets the
	 * window win whichever channel carried it — the registry hosts the ROUTE
	 * ADAPTER inside the frame, so a route host must never outrank it.
	 */
	let { host: hostProp }: { host?: AppHostContext } = $props();
	const contextHost = getContext<AppHostContext | undefined>(APP_HOST_CONTEXT);
	const fallbackHost = routeHost({ initial: {} });
	const host: AppHostContext = $derived(
		pickAppHost({ prop: hostProp, context: contextHost, fallback: fallbackHost })
	);

	/** Per-instance form/overlay state (C4): two instances never share a draft URL. */
	let view = $state(createDownloadsViewState());

	const client = getClient();

	// `i18n.t` is a method that reads `this.locale`; the pure formatters take the
	// translator as an argument, so hand them a bound wrapper rather than the
	// unbound method.
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
	const bytes = (value: number) => formatBytes(value);

	let jobs = $state<DownloadJob[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let busy = $state<string | null>(null);
	let role = $state<string | null>(null);
	let scoped = $state(false);
	let submitting = $state(false);
	let pollTimer: ReturnType<typeof setTimeout> | null = null;

	const ordered = $derived(sortedJobs(jobs));
	const canMutate = $derived(canMutatePage(role, 'downloads', scoped));
	const denial = $derived(mutationDeniedReason(role, 'downloads', scoped));
	const canSubmit = $derived(
		canMutate && view.url.trim().length > 0 && view.directory.length > 0 && !submitting
	);
	/** The task the detail drawer describes, resolved against the live list. */
	const activeDetail = $derived(detailJob(view, jobs));

	async function load() {
		try {
			jobs = await client.call<DownloadJob[]>('downloads.list');
			loadError = null;
		} catch (error) {
			// Keep the last good rows during a transient poll failure.
			loadError = error instanceof Error ? error.message : String(error);
		} finally {
			loading = false;
		}
	}

	function stopPolling() {
		if (pollTimer) {
			clearTimeout(pollTimer);
			pollTimer = null;
		}
	}

	/**
	 * Poll only while a transfer is queued or running AND this surface may run
	 * (C8): active, tab visible. Arms one timer at a time; every path that could
	 * make the condition true again re-arms it.
	 */
	function schedulePoll() {
		stopPolling();
		if (!pollWhilePending(jobs, { active: host.active, documentHidden: document.hidden })) return;
		pollTimer = setTimeout(async () => {
			await load();
			schedulePoll();
		}, ACTIVE_POLL_MS);
	}

	/** The tab came back (or went away): re-arm or stand down. */
	function onVisibilityChange() {
		schedulePoll();
	}

	onMount(async () => {
		await Promise.all([
			load(),
			client
				.call<AuthMe>('auth.me')
				.then((identity) => {
					role = identity.role;
					scoped = identity.scoped;
				})
				.catch(() => {
					role = null;
					scoped = false;
				})
		]);
		schedulePoll();
		if (typeof document !== 'undefined') {
			document.addEventListener('visibilitychange', onVisibilityChange);
		}
	});

	onDestroy(() => {
		stopPolling();
		if (typeof document !== 'undefined') {
			document.removeEventListener('visibilitychange', onVisibilityChange);
		}
	});

	async function refreshAndPoll() {
		await load();
		schedulePoll();
	}

	async function startDownload() {
		if (!canSubmit) return;
		submitting = true;
		const name = view.filename.trim();
		const started = await withToast(
			() =>
				client.call<DownloadJob>('downloads.start', {
					url: view.url.trim(),
					directory: view.directory,
					...(name ? { filename: name } : {})
				}),
			i18n.t('downloads.queuedToast')
		);
		submitting = false;
		if (started === undefined) return;
		clearStartedFields(view);
		await refreshAndPoll();
	}

	async function cancelJob(job: DownloadJob) {
		busy = job.id;
		const cancelled = await withToast(
			() => client.call('downloads.cancel', { id: job.id }),
			i18n.t('downloads.cancelledToast', { name: job.filename })
		);
		busy = null;
		if (cancelled === undefined) return;
		await refreshAndPoll();
	}

	/**
	 * Retry a failed transfer by re-issuing the SAME request. No new RPC: the job
	 * already carries the url, the directory and the name, and `downloads.start`
	 * is the only way to queue one.
	 */
	async function retryJob(job: DownloadJob) {
		if (busy || !canRetry(job)) return;
		busy = job.id;
		const restarted = await withToast(
			() => client.call<DownloadJob>('downloads.start', retryRequest(job)),
			i18n.t('downloads.retriedToast', { name: job.filename })
		);
		busy = null;
		if (restarted === undefined) return;
		await refreshAndPoll();
	}

	/**
	 * Forget a finished task. The engine deletes the row (and, for a completed
	 * transfer, the file it wrote), so this is a typed-name confirmation rather
	 * than a single click — the same strength the album delete uses.
	 */
	async function removeJob(job: DownloadJob) {
		if (busy) return;
		const confirmed = await confirmDangerous(
			i18n.t('downloads.deleteConfirmTitle'),
			i18n.t('downloads.deleteConfirmMessage', { name: job.filename }),
			job.filename,
			{ confirmLabel: i18n.t('downloads.remove') }
		);
		if (!confirmed) return;
		busy = job.id;
		const removed = await withToast(
			() => client.call('downloads.remove', { id: job.id }),
			i18n.t('downloads.removedToast', { name: job.filename })
		);
		busy = null;
		if (removed === undefined) return;
		if (view.detailJobId === job.id) closeDetailState(view);
		await refreshAndPoll();
	}

	function openDetail(job: DownloadJob) {
		view.detailJobId = job.id;
	}
</script>

<div class="mx-auto max-w-5xl space-y-6 p-4 sm:p-6" aria-busy={loading}>
	<PageHeader title={i18n.t('nav.downloads')} subtitle={i18n.t('downloads.subtitle')}>
		{#snippet actions()}
			{#if loading}
				<RefreshCw class="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
				<span class="sr-only">{i18n.t('downloads.loading')}</span>
			{/if}
		{/snippet}
	</PageHeader>

	<Card>
		<CardContent class="space-y-4 pt-6">
			<div class="space-y-2">
				<Label for="download-view.url">{i18n.t('downloads.urlLabel')}</Label>
				<Input
					id="download-view.url"
					bind:value={view.url}
					disabled={!canMutate || submitting}
					placeholder={i18n.t('downloads.urlPlaceholder')}
					autocomplete="off"
					spellcheck="false"
					class="font-mono"
					onkeydown={(event) => {
						if (event.key === 'Enter') startDownload();
					}}
				/>
				<p class="text-xs text-muted-foreground">{i18n.t('downloads.urlHint')}</p>
			</div>

			<div class="space-y-2">
				<Label for="download-view.directory">{i18n.t('downloads.directoryLabel')}</Label>
				<div class="flex flex-col gap-2 sm:flex-row">
					<Input
						id="download-view.directory"
						bind:value={view.directory}
						disabled={!canMutate || submitting}
						placeholder={i18n.t('downloads.directoryPlaceholder')}
						autocomplete="off"
						spellcheck="false"
						class="font-mono"
					/>
					<Button
						variant="outline"
						disabled={!canMutate || submitting}
						onclick={() => {
							view.pickerOpen = true;
						}}
					>
						<FolderOpen class="h-4 w-4" aria-hidden="true" />
						{i18n.t('downloads.browse')}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('downloads.directoryHint')}</p>
			</div>

			<div class="space-y-2">
				<Label for="download-view.filename">{i18n.t('downloads.filenameLabel')}</Label>
				<Input
					id="download-view.filename"
					bind:value={view.filename}
					disabled={!canMutate || submitting}
					placeholder={i18n.t('downloads.filenamePlaceholder')}
					autocomplete="off"
					spellcheck="false"
					class="font-mono"
				/>
			</div>

			<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<p class="text-xs text-muted-foreground">{i18n.t('downloads.limits')}</p>
				<div class="flex items-center gap-2">
					{#if role && denial}
						<span class="text-xs text-muted-foreground">{denial}</span>
					{/if}
					<Button disabled={!canSubmit} onclick={startDownload}>
						<Download class="h-4 w-4" aria-hidden="true" />
						{submitting ? i18n.t('downloads.starting') : i18n.t('downloads.start')}
					</Button>
				</div>
			</div>
		</CardContent>
	</Card>

	{#if loadError}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{i18n.t('downloads.loadError', { error: loadError ?? '' })}
				<Button size="sm" variant="outline" class="ml-2" onclick={() => void load()}>
					{i18n.t('common.retry')}
				</Button>
			</CardContent>
		</Card>
	{/if}

	{#if !loading && ordered.length === 0}
		<Card>
			<CardContent class="py-4">
				<EmptyState compact title={i18n.t('downloads.empty')} />
			</CardContent>
		</Card>
	{:else}
		<ul class="space-y-3">
			{#each ordered as job (job.id)}
				<li>
					<Card>
						<CardContent class="space-y-3 pt-6" aria-busy={busy === job.id}>
							<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1">
									<div class="truncate font-medium" title={job.filename}>{job.filename}</div>
									<div class="truncate font-mono text-xs text-muted-foreground" title={job.url}>
										{job.url}
									</div>
									<div class="truncate font-mono text-xs text-muted-foreground" title={job.directory}>
										{job.directory}
									</div>
								</div>
								<div class="flex shrink-0 items-center gap-2">
									<Badge variant={stateBadgeVariant(job.state)}>
										{i18n.t(stateLabelKey(job.state))}
									</Badge>
									{#if isCancelling(job)}
										<span class="text-xs text-muted-foreground">{i18n.t('downloads.cancelling')}</span>
									{/if}
									{#if canMutate && canCancel(job)}
										<Button
											size="sm"
											variant="outline"
											disabled={busy === job.id}
											onclick={() => cancelJob(job)}
										>
											<X class="h-4 w-4" aria-hidden="true" />
											{i18n.t('downloads.cancel')}
										</Button>
									{/if}
									<Button
										size="sm"
										variant="ghost"
										aria-label={i18n.t('downloads.detail.show', { name: job.filename })}
										onclick={() => openDetail(job)}>
										{i18n.t('downloads.detail.action')}
									</Button>
									{#if canMutate && canRemove(job)}
										<Button
											size="sm"
											variant="ghost"
											disabled={busy === job.id}
											onclick={() => removeJob(job)}
										>
											{i18n.t('downloads.remove')}
										</Button>
									{/if}
								</div>
							</div>

							<div class="space-y-1">
								{#if isActive(job) || job.state === 'done'}
									<ProgressBar
										value={downloadPercent(job)}
										label={progressLabel(job, t)}
										valueText={progressValueText(job, t, bytes)}
									/>
								{/if}
								<div class="text-xs text-muted-foreground">
									{progressValueText(job, t, bytes)}
								</div>
							</div>

							{#if job.error}
								<p class="text-xs text-destructive-foreground" role="status">{job.error}</p>
							{/if}
						</CardContent>
					</Card>
				</li>
			{/each}
		</ul>
	{/if}

	<!-- The per-task detail drawer: the one place with room for the URL, the
	     destination, both byte counters and the engine's error, plus the two
	     actions that belong to a single task (retry a failure, forget it). -->
	<DownloadDetailDrawer
		job={activeDetail}
		{canMutate}
		busy={busy}
		onRetry={(job) => void retryJob(job)}
		onCancel={(job) => void cancelJob(job)}
		onRemove={(job) => void removeJob(job)}
		onClose={() => closeDetailState(view)} />

	<PathPicker
		open={view.pickerOpen}
		title={i18n.t('downloads.pickDirectoryTitle')}
		onPick={(path) => {
			view.directory = path;
			view.pickerOpen = false;
		}}
		onClose={() => {
			view.pickerOpen = false;
		}}
	/>
</div>
