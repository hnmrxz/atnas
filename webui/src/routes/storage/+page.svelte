<script lang="ts">
	/**
	 * Storage Analyzer — where the space went on one filesystem.
	 *
	 * The engine (`engine/nasty-engine/src/router/storage_report.rs`) does the
	 * walking and owns every bound; this page is the form that starts a scan, the
	 * progress view while it runs, and the report once it ends:
	 *
	 *   - a proportional breakdown of one folder (a share bar plus one row per
	 *     folder, largest first), which can be drilled into without another RPC —
	 *     the whole bounded tree is already in the report;
	 *   - the largest files, each linking to the folder that holds it;
	 *   - an explicit notice when the answer is partial, naming the bound that
	 *     stopped the walk (or how many folders could not be read) instead of
	 *     presenting a lower bound as the truth.
	 *
	 * Why a bar list and not a treemap: the repository has one chart primitive
	 * (`$lib/components/ui/chart`) built on layerchart, which is the wrong tool for
	 * a tree of proportions, and a treemap widget would be a second charting
	 * library for one page. A stacked share bar plus a proportional row per folder
	 * is built from theme tokens (`bg-chart-N`), reads at phone width, is navigable
	 * as ordinary links and buttons, and its arithmetic is tested in
	 * `$lib/storage-report.test.ts`.
	 *
	 * Why the pickers are buttons and not dropdowns: the design-system ratchet
	 * (`$lib/design-system.ratchet.test.ts`) holds native controls at their current
	 * count, and the Select primitive has deliberately never been adopted. Both
	 * choices here are short lists, so they are rendered as buttons carrying
	 * `aria-pressed` — which is also a better target on a phone than a dropdown.
	 *
	 * Nothing English is hardcoded: every sentence is a catalog key in
	 * `$lib/i18n/catalogs/storage-report.ts`.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { ArrowUp, ChartPie, FolderOpen, Play, RefreshCw } from '@lucide/svelte';
	import { getClient } from '$lib/client';
	import { withToast } from '$lib/toast.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatNumber } from '$lib/format';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Card, CardContent } from '$lib/components/ui/card';
	import PathPicker from '$lib/components/PathPicker.svelte';
	import ProgressBar from '$lib/components/ProgressBar.svelte';
	import type { Filesystem } from '$lib/types';
	import {
		ACTIVE_POLL_MS,
		ancestors,
		breakdown,
		boundsText,
		containingDirectoryHref,
		DEFAULT_DEPTH,
		DEPTH_CHOICES,
		directoryHref,
		findNode,
		hardlinkNotice,
		partialNotice,
		progressText,
		shouldKeepPolling,
		sizeText,
		summaryText,
		type LargestFiles,
		type ScanStatus
	} from '$lib/storage-report';

	const client = getClient();

	// `i18n.t` reads the reactive locale; the pure formatters in
	// `$lib/storage-report.ts` take the translator and the numbering functions in,
	// so they can be tested without a locale.
	const t = (key: string, params?: Record<string, string | number>) => i18n.t(key, params);
	const bytes = (value: number) => formatBytes(value);
	const elapsed = (seconds: number) => formatDuration(seconds);
	const numbers = (value: number) => formatNumber(value);

	/** Folders named in the breakdown; the rest are summed into one row. */
	const BREAKDOWN_LIMIT = 8;

	/** Static class names, because Tailwind cannot see `bg-chart-${n}`. */
	const CHART_CLASSES: Record<number, string> = {
		1: 'bg-chart-1',
		2: 'bg-chart-2',
		3: 'bg-chart-3',
		4: 'bg-chart-4',
		5: 'bg-chart-5'
	};

	function barClass(color: number): string {
		return CHART_CLASSES[color] ?? 'bg-muted-foreground';
	}

	let filesystems = $state<Filesystem[]>([]);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let selectedFilesystem = $state('');
	/** The folder to scan instead of the whole filesystem, `/fs`-relative. */
	let folder = $state('');
	let depth = $state<number>(DEFAULT_DEPTH);
	let pickerOpen = $state(false);
	let starting = $state(false);
	let status = $state<ScanStatus | null>(null);
	let statusError = $state<string | null>(null);
	/** The folder the breakdown is showing; `null` means the report's root. */
	let selectedPath = $state<string | null>(null);
	let pollTimer: ReturnType<typeof setTimeout> | null = null;

	const mounted = $derived(filesystems.filter((entry) => entry.mounted));
	const report = $derived(status?.report ?? null);
	const scanning = $derived(status?.running === true);
	const selected = $derived.by(() => {
		const tree = status?.report;
		if (!tree) return null;
		return findNode(tree.root, selectedPath ?? tree.root.path) ?? tree.root;
	});
	const trail = $derived.by(() => {
		const tree = status?.report;
		if (!tree || !selected) return [];
		return ancestors(tree.root, selected.path);
	});
	const rows = $derived(selected ? breakdown(selected, BREAKDOWN_LIMIT) : []);
	const largest = $derived(status?.report?.largest_files ?? []);

	function stopPolling() {
		if (pollTimer) {
			clearTimeout(pollTimer);
			pollTimer = null;
		}
	}

	/** Poll while the scan runs; a finished report is static until rescanned. */
	function schedulePoll(jobId: string) {
		stopPolling();
		pollTimer = setTimeout(() => {
			void poll(jobId);
		}, ACTIVE_POLL_MS);
	}

	async function poll(jobId: string) {
		try {
			const next = await client.call<ScanStatus>('storage_report.status', { job_id: jobId });
			status = next;
			statusError = null;
			if (shouldKeepPolling(next)) schedulePoll(jobId);
		} catch (error) {
			// A transient poll failure keeps the last good progress on screen.
			statusError = error instanceof Error ? error.message : String(error);
		}
	}

	/**
	 * Show the most recent scan of a filesystem, if there is one.
	 *
	 * `storage_report.largest` names the newest scan (running or finished) for a
	 * filesystem, so opening the page — or switching filesystem — resumes a scan
	 * another tab (or an earlier visit) started, instead of pretending no scan
	 * exists.
	 */
	async function attach(name: string) {
		stopPolling();
		status = null;
		statusError = null;
		selectedPath = null;
		if (!name) return;
		try {
			const latest = await client.call<LargestFiles>('storage_report.largest', {
				filesystem: name,
				limit: 1
			});
			if (!latest.job_id) return;
			const next = await client.call<ScanStatus>('storage_report.status', {
				job_id: latest.job_id
			});
			status = next;
			if (shouldKeepPolling(next)) schedulePoll(next.job_id);
		} catch {
			// Nothing to resume: the page is still usable, and starting a scan
			// surfaces its own error.
		}
	}

	onMount(async () => {
		try {
			filesystems = await client.call<Filesystem[]>('fs.list');
			loadError = null;
		} catch (error) {
			loadError = error instanceof Error ? error.message : String(error);
		}
		loading = false;
		const mountedNow = filesystems.filter((entry) => entry.mounted);
		// One filesystem is not a choice: preselect it and show its last scan.
		if (mountedNow.length === 1) {
			selectedFilesystem = mountedNow[0].name;
			await attach(selectedFilesystem);
		}
	});

	onDestroy(stopPolling);

	function chooseFilesystem(name: string) {
		if (name === selectedFilesystem) return;
		selectedFilesystem = name;
		folder = '';
		void attach(name);
	}

	async function startScan() {
		if (!selectedFilesystem || starting) return;
		starting = true;
		statusError = null;
		const scope = folder || selectedFilesystem;
		const started = await withToast(
			() =>
				client.call<ScanStatus>('storage_report.start', {
					filesystem: selectedFilesystem,
					...(folder ? { path: folder } : {}),
					max_depth: depth
				}),
			t('storage.startedToast', { path: scope })
		);
		starting = false;
		if (started === undefined) return;
		status = started;
		selectedPath = null;
		schedulePoll(started.job_id);
	}
</script>

<div class="mx-auto max-w-5xl space-y-6 p-4 sm:p-6" aria-busy={loading || starting}>
	<div>
		<h1 class="flex items-center gap-2 text-2xl font-semibold">
			<ChartPie class="h-6 w-6 text-muted-foreground" aria-hidden="true" />
			{t('nav.storage')}
		</h1>
		<p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
			<span>{t('storage.subtitle')}</span>
			{#if loading}
				<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
				<span class="sr-only">{t('storage.loading')}</span>
			{/if}
		</p>
	</div>

	{#if loadError}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{t('storage.loadError', { error: loadError })}
			</CardContent>
		</Card>
	{/if}

	{#if !loading && mounted.length === 0}
		<Card>
			<CardContent class="flex flex-col items-center py-10 text-center text-sm text-muted-foreground">
				<span class="font-medium">{t('storage.noFilesystems')}</span>
				<span class="mt-1">{t('storage.noFilesystemsHint')}</span>
			</CardContent>
		</Card>
	{:else if mounted.length > 0}
		<Card>
			<CardContent class="space-y-5 pt-6">
				<div class="space-y-2">
					<span class="text-xs font-medium">{t('storage.filesystemLabel')}</span>
					<div class="flex flex-wrap gap-2" role="group" aria-label={t('storage.filesystemLabel')}>
						{#each mounted as entry (entry.name)}
							<Button
								variant={selectedFilesystem === entry.name ? 'default' : 'outline'}
								size="sm"
								disabled={starting}
								aria-pressed={selectedFilesystem === entry.name}
								onclick={() => chooseFilesystem(entry.name)}
							>
								{entry.name}
							</Button>
						{/each}
					</div>
					<p class="text-xs text-muted-foreground">{t('storage.filesystemHint')}</p>
				</div>

				<div class="space-y-2">
					<span class="text-xs font-medium">{t('storage.folderLabel')}</span>
					<div class="flex flex-wrap items-center gap-2">
						<span class="min-w-0 break-all font-mono text-xs text-muted-foreground">
							{folder || t('storage.wholeFilesystem')}
						</span>
						<Button
							variant="outline"
							size="xs"
							disabled={!selectedFilesystem || starting}
							onclick={() => {
								pickerOpen = true;
							}}
						>
							<FolderOpen class="h-4 w-4" aria-hidden="true" />
							{t('storage.chooseFolder')}
						</Button>
						{#if folder}
							<Button
								variant="ghost"
								size="xs"
								disabled={starting}
								onclick={() => {
									folder = '';
								}}
							>
								{t('storage.clearFolder')}
							</Button>
						{/if}
					</div>
				</div>

				<div class="space-y-2">
					<span class="text-xs font-medium">{t('storage.depthLabel')}</span>
					<div class="flex flex-wrap gap-1" role="group" aria-label={t('storage.depthLabel')}>
						{#each DEPTH_CHOICES as choice (choice)}
							<Button
								variant={depth === choice ? 'default' : 'outline'}
								size="xs"
								disabled={starting}
								aria-pressed={depth === choice}
								onclick={() => {
									depth = choice;
								}}
							>
								{t('storage.depthOption', { depth: choice })}
							</Button>
						{/each}
					</div>
					<p class="text-xs text-muted-foreground">{t('storage.depthHint')}</p>
				</div>

				<div class="flex justify-end">
					<Button disabled={!selectedFilesystem || starting} onclick={startScan}>
						{#if starting}
							<RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />
						{:else}
							<Play class="h-4 w-4" aria-hidden="true" />
						{/if}
						{starting ? t('storage.starting') : status ? t('storage.rescan') : t('storage.start')}
					</Button>
				</div>
			</CardContent>
		</Card>
	{/if}

	{#if statusError}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{t('storage.scanFailed', { error: statusError })}
			</CardContent>
		</Card>
	{/if}

	{#if status?.error}
		<Card>
			<CardContent class="py-4 text-sm text-muted-foreground" role="alert">
				{t('storage.scanFailed', { error: status.error })}
			</CardContent>
		</Card>
	{/if}

	{#if scanning && status}
		<Card>
			<CardContent class="space-y-3 pt-6">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<span class="text-sm font-medium">{t('storage.scanProgressHeading')}</span>
					<Badge variant="outline">{t('storage.scanOf', { path: status.path })}</Badge>
				</div>
				<ProgressBar
					value={null}
					label={t('storage.progressLabel', { path: status.path })}
					valueText={progressText(status, t, bytes, elapsed, numbers)}
				/>
				<p class="text-xs text-muted-foreground">
					{progressText(status, t, bytes, elapsed, numbers)}
				</p>
			</CardContent>
		</Card>
	{/if}

	{#if status?.errors && status.errors.length > 0}
		<Card>
			<CardContent class="space-y-1 py-4 text-xs text-muted-foreground">
				<span class="font-medium">{t('storage.jobErrors')}</span>
				<ul class="list-disc space-y-0.5 pl-5">
					{#each status.errors.slice(0, 5) as message, index (index)}
						<li class="break-words">{message}</li>
					{/each}
				</ul>
			</CardContent>
		</Card>
	{/if}

	{#if !loading && !status && mounted.length > 0}
		<Card>
			<CardContent class="flex flex-col items-center py-10 text-center text-sm text-muted-foreground">
				<span class="font-medium">{t('storage.empty')}</span>
				<span class="mt-1">{t('storage.emptyHint')}</span>
			</CardContent>
		</Card>
	{/if}

	{#if report && !scanning}
		<Card>
			<CardContent class="space-y-2 pt-6">
				<div class="flex flex-wrap items-center gap-2">
					<span class="text-sm font-medium">
						{t('storage.scanOf', { path: status?.path ?? report.root.path })}
					</span>
					{#if !report.complete}
						<Badge variant="outline">{t('storage.partial')}</Badge>
					{/if}
				</div>
				<p class="text-sm">{summaryText(report, t, bytes, elapsed, numbers)}</p>
				<p class="text-xs text-muted-foreground">{boundsText(report.bounds, t, numbers)}</p>
				{#if partialNotice(report, t)}
					<p class="text-xs text-muted-foreground" role="status">{partialNotice(report, t)}</p>
				{/if}
				{#if hardlinkNotice(report, t, bytes)}
					<p class="text-xs text-muted-foreground">{hardlinkNotice(report, t, bytes)}</p>
				{/if}
			</CardContent>
		</Card>
	{/if}

	{#if report && selected && !scanning}
		<Card>
			<CardContent class="space-y-4 pt-6">
				<div class="flex flex-wrap items-center gap-2">
					<span class="text-sm font-medium">{t('storage.breakdownTitle')}</span>
					<span class="text-xs text-muted-foreground">{sizeText(selected.bytes)}</span>
					{#if selected.truncated}
						<Badge variant="outline">{t('storage.truncated')}</Badge>
					{/if}
				</div>

				{#if trail.length > 1}
					<nav class="flex flex-wrap items-center gap-1" aria-label={t('storage.breadcrumbLabel')}>
						{#each trail as crumb, index (crumb.path)}
							{#if index > 0}
								<span class="text-xs text-muted-foreground/50">/</span>
							{/if}
							<Button
								variant="ghost"
								size="xs"
								class="font-mono text-muted-foreground"
								onclick={() => {
									selectedPath = crumb.path;
								}}
							>
								{crumb.name}
							</Button>
						{/each}
						<Button
							variant="ghost"
							size="xs"
							class="ml-1"
							onclick={() => {
								const parent = trail.length > 1 ? trail[trail.length - 2] : null;
								selectedPath = parent ? parent.path : null;
							}}
						>
							<ArrowUp class="h-3 w-3" aria-hidden="true" />
							{t('storage.upOneLevel')}
						</Button>
					</nav>
				{/if}

				{#if rows.length === 0}
					<p class="text-sm text-muted-foreground">{t('storage.breakdownEmpty')}</p>
				{:else}
					<!-- One share bar for the whole folder; every number is in the list
					     below, so the bar itself is decorative. -->
					<div class="flex h-3 w-full overflow-hidden rounded bg-muted" aria-hidden="true">
						{#each rows as row (row.kind === 'other' ? '__other' : row.path)}
							<div class={barClass(row.color)} style={`width: ${row.share * 100}%`}></div>
						{/each}
					</div>

					<ul class="space-y-2">
						{#each rows as row (row.kind === 'other' ? '__other' : row.path)}
							<li class="space-y-1">
								<div class="flex flex-wrap items-baseline justify-between gap-2">
									<div class="flex min-w-0 items-center gap-2">
										{#if row.kind === 'dir'}
											<Button
												variant="link"
												size="xs"
												class="max-w-full justify-start truncate px-0 font-mono"
												title={row.path}
												aria-label={t('storage.openFolder', { name: row.name })}
												onclick={() => {
													selectedPath = row.path;
												}}
											>
												{row.name}
											</Button>
											{#if row.truncated}
												<Badge variant="outline">{t('storage.truncated')}</Badge>
											{/if}
										{:else}
											<span class="font-mono text-xs text-muted-foreground">
												{t('storage.breakdownOther', { count: row.count })}
											</span>
										{/if}
									</div>
									<div class="flex items-center gap-2 text-xs text-muted-foreground">
										<span>{sizeText(row.bytes)}</span>
										<span aria-hidden="true">·</span>
										<span>{t('storage.percentOf', { percent: Math.round(row.share * 100) })}</span>
										{#if row.kind === 'dir'}
											<Button
												variant="link"
												size="xs"
												href={directoryHref(row.path)}
												class="shrink-0 text-xs"
												title={row.path}
											>
												{t('storage.showInFiles')}
											</Button>
										{/if}
									</div>
								</div>
								<div class="h-1.5 w-full overflow-hidden rounded bg-muted" role="presentation">
									<div class={barClass(row.color)} style={`width: ${row.relative * 100}%`}></div>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</CardContent>
		</Card>
	{/if}

	{#if report && !scanning}
		<Card>
			<CardContent class="space-y-3 pt-6">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<span class="text-sm font-medium">{t('storage.largestTitle')}</span>
					<span class="text-xs text-muted-foreground">
						{t('storage.largestCount', { count: largest.length })}
					</span>
				</div>
				{#if largest.length === 0}
					<p class="text-sm text-muted-foreground">{t('storage.largestEmpty')}</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each largest as file (file.path)}
							<li class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5">
								<span class="min-w-0 flex-1 truncate font-mono text-sm" title={file.path}>
									{file.name}
								</span>
								<span class="whitespace-nowrap text-xs">{sizeText(file.size)}</span>
								{#if file.modified > 0}
									<span class="hidden whitespace-nowrap text-xs text-muted-foreground sm:inline">
										{formatDateTime(file.modified * 1000)}
									</span>
								{/if}
								<Button
									variant="link"
									size="xs"
									href={containingDirectoryHref(file.path)}
									class="shrink-0 text-xs"
								>
									{t('storage.showInFiles')}
								</Button>
							</li>
						{/each}
					</ul>
				{/if}
				<p class="text-xs text-muted-foreground">{t('storage.largestHint')}</p>
			</CardContent>
		</Card>
	{/if}
</div>

<PathPicker
	open={pickerOpen}
	initialPath={folder || selectedFilesystem}
	title={t('storage.folderLabel')}
	onPick={(path) => {
		folder = path.replace(/^\/fs\/?/, '');
		pickerOpen = false;
	}}
	onClose={() => {
		pickerOpen = false;
	}}
/>
