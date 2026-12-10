<script lang="ts">
	/**
	 * Download manager — queue HTTP/HTTPS URLs into a directory on a mounted
	 * filesystem and watch them finish.
	 *
	 * The engine owns the state machine, the SSRF verdict and the limits
	 * (`engine/nasty-engine/src/router/downloads.rs`); this page is the form, the
	 * queue and two actions. Polling is deliberately conditional
	 * (`shouldKeepPolling`): every 3 s while something is in flight, and not at
	 * all once the list is terminal, because a static list does not need the
	 * engine's CPU.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { Download, FolderOpen, RefreshCw, X } from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes } from '$lib/format';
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
		shouldKeepPolling,
		sortedJobs,
		stateBadgeVariant,
		stateLabelKey,
		type DownloadJob
	} from '$lib/downloads';
	import type { AuthMe } from '$lib/types';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import ProgressBar from '$lib/components/ProgressBar.svelte';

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
	let url = $state('');
	let directory = $state('');
	let filename = $state('');
	let pickerOpen = $state(false);
	let submitting = $state(false);
	let pollTimer: ReturnType<typeof setTimeout> | null = null;

	const ordered = $derived(sortedJobs(jobs));
	const canMutate = $derived(canMutatePage(role, 'downloads', scoped));
	const denial = $derived(mutationDeniedReason(role, 'downloads', scoped));
	const canSubmit = $derived(
		canMutate && url.trim().length > 0 && directory.length > 0 && !submitting
	);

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

	/** Poll only while a transfer is queued or running; stops on its own. */
	function schedulePoll() {
		stopPolling();
		if (!shouldKeepPolling(jobs)) return;
		pollTimer = setTimeout(async () => {
			await load();
			schedulePoll();
		}, ACTIVE_POLL_MS);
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
	});

	onDestroy(stopPolling);

	async function startDownload() {
		if (!canSubmit) return;
		submitting = true;
		const name = filename.trim();
		const started = await withToast(
			() =>
				client.call<DownloadJob>('downloads.start', {
					url: url.trim(),
					directory,
					...(name ? { filename: name } : {})
				}),
			i18n.t('downloads.queuedToast')
		);
		submitting = false;
		if (started === undefined) return;
		url = '';
		filename = '';
		await load();
		schedulePoll();
	}

	async function cancelJob(job: DownloadJob) {
		busy = job.id;
		const cancelled = await withToast(
			() => client.call('downloads.cancel', { id: job.id }),
			i18n.t('downloads.cancelledToast', { name: job.filename })
		);
		busy = null;
		if (cancelled === undefined) return;
		await load();
		schedulePoll();
	}

	async function removeJob(job: DownloadJob) {
		busy = job.id;
		const removed = await withToast(
			() => client.call('downloads.remove', { id: job.id }),
			i18n.t('downloads.removedToast', { name: job.filename })
		);
		busy = null;
		if (removed === undefined) return;
		await load();
		schedulePoll();
	}
</script>

<div class="mx-auto max-w-5xl space-y-6 p-4 sm:p-6" aria-busy={loading}>
	<div>
		<h1 class="text-2xl font-semibold">{i18n.t('nav.downloads')}</h1>
		<p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
			<span>{i18n.t('downloads.subtitle')}</span>
			{#if loading}
				<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
				<span class="sr-only">{i18n.t('downloads.loading')}</span>
			{/if}
		</p>
	</div>

	<Card>
		<CardContent class="space-y-4 pt-6">
			<div class="space-y-2">
				<Label for="download-url">{i18n.t('downloads.urlLabel')}</Label>
				<Input
					id="download-url"
					bind:value={url}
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
				<Label for="download-directory">{i18n.t('downloads.directoryLabel')}</Label>
				<div class="flex flex-col gap-2 sm:flex-row">
					<Input
						id="download-directory"
						bind:value={directory}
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
							pickerOpen = true;
						}}
					>
						<FolderOpen class="h-4 w-4" aria-hidden="true" />
						{i18n.t('downloads.browse')}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">{i18n.t('downloads.directoryHint')}</p>
			</div>

			<div class="space-y-2">
				<Label for="download-filename">{i18n.t('downloads.filenameLabel')}</Label>
				<Input
					id="download-filename"
					bind:value={filename}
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
			<CardContent class="py-10 text-center text-sm text-muted-foreground">
				{i18n.t('downloads.empty')}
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
								<p class="text-xs text-destructive" role="status">{job.error}</p>
							{/if}
						</CardContent>
					</Card>
				</li>
			{/each}
		</ul>
	{/if}

	<PathPicker
		open={pickerOpen}
		title={i18n.t('downloads.pickDirectoryTitle')}
		onPick={(path) => {
			directory = path;
			pickerOpen = false;
		}}
		onClose={() => {
			pickerOpen = false;
		}}
	/>
</div>
