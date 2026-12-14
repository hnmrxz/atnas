<!--
	The v2 «档案台» workspace overview.

	What it is: the answer to "what is this machine doing right now", sitting in
	the empty part of the desktop beside the pinned-icon column. It is NOT a
	second dashboard page: the classic `/` dashboard still exists and owns the
	deep links; this reads the same RPC methods (`fs.list`, `system.info`,
	`system.stats`, `system.operations.list`) into one glanceable surface.

	Why its own fetches: the shell context (`SHELL_STATUS_CONTEXT`) carries only
	`system.status` (level / headline / counts) — the desktop route never needed
	capacity, load or operation progress before. Rather than widening a frozen
	context, this component polls the four read-only methods it needs, rests
	while the tab is hidden, and tears its timer down on destroy (a minimized or
	closed desktop must not keep polling).

	Design contract (v2, 01-tokens.md / 03-ia.md §1):
	  - four-level surfaces only: card on the grain canvas, hairline separators
	    inside the card, no shadow in flow, no gradient, no glow;
	  - the big number is the ONLY display-size figure on the desktop;
	  - one row per pool / per running operation, tabular digits, right-aligned
	    values; colour is state only (a 6px dot), never a filled block.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { getClient } from '$lib/client';
	import { formatBytes, formatDate, formatDateTime, formatPercent, formatUptime } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { operationDetail, operationKindLabel } from '$lib/operations';
	import { isMediaEntry } from '$lib/photo-media';
	import { thumbnailUrl } from '$lib/thumbnails';
	import type { FileEntry } from '$lib/files-view';
	import type { Filesystem, Operation, SystemInfo, SystemStats } from '$lib/types';

	const REFRESH_MS = 15_000;

	/**
	 * A bounded walk for the "recent photos" strip: the desktop must not run the
	 * full Photos scan (40 listings, 200 images) on every 15s tick. Same rules as
	 * the wall — media entries only, skip dot-directories, ≤ 3 levels, ≤ 24
	 * listings — but it keeps only the newest six by mtime.
	 */
	const RECENT_LIMIT = 6;
	const RECENT_MAX_DIRS = 24;
	const RECENT_MAX_DEPTH = 3;

	interface RecentPhoto {
		path: string;
		name: string;
		modified: number;
	}

	let recentPhotos = $state<RecentPhoto[] | null>(null);
	let recentFiles = $state<{ path: string; name: string; modified: number; dir: string }[] | null>(null);

	function browseEntries(payload: unknown): FileEntry[] {
		if (typeof payload !== 'object' || payload === null) return [];
		const entries = (payload as { entries?: unknown }).entries;
		if (!Array.isArray(entries)) return [];
		return entries.filter(
			(entry): entry is FileEntry =>
				typeof entry === 'object' &&
				entry !== null &&
				typeof (entry as FileEntry).name === 'string' &&
				typeof (entry as FileEntry).is_dir === 'boolean'
		);
	}

	async function loadRecentPhotos(roots: string[]): Promise<void> {
		const queue: { path: string; depth: number }[] = roots.map((path) => ({ path, depth: 0 }));
		const found: RecentPhoto[] = [];
		const files: { path: string; name: string; modified: number; dir: string }[] = [];
		let listings = 0;
		while (queue.length > 0 && listings < RECENT_MAX_DIRS) {
			const batch = queue.splice(0, 4);
			listings += batch.length;
			const results = await Promise.all(
				batch.map(async (item) => {
					try {
						const res = await fetch('/api/files/browse?path=' + encodeURIComponent(item.path));
						if (!res.ok) return { item, entries: [] as FileEntry[] };
						return { item, entries: browseEntries(await res.json().catch(() => null)) };
					} catch {
						return { item, entries: [] as FileEntry[] };
					}
				})
			);
			for (const { item, entries } of results) {
				for (const entry of entries) {
					if (entry.is_dir) {
						if (item.depth < RECENT_MAX_DEPTH && !entry.name.startsWith('.')) {
							queue.push({ path: item.path + '/' + entry.name, depth: item.depth + 1 });
						}
					} else {
						if (!entry.name.startsWith('.')) {
							files.push({
								path: item.path + '/' + entry.name,
								name: entry.name,
								modified: entry.modified ?? 0,
								dir: item.path.replace(/^[^/]+\/?/, '') || '/'
							});
						}
						if (isMediaEntry(entry)) {
							found.push({
								path: item.path + '/' + entry.name,
								name: entry.name,
								modified: entry.modified ?? 0
							});
						}
					}
				}
			}
		}
		found.sort((a, b) => b.modified - a.modified);
		recentPhotos = found.slice(0, RECENT_LIMIT);
		files.sort((a, b) => b.modified - a.modified);
		// App/container internals are not "your files": skip apps/** and lost+found.
		recentFiles = files
			.filter((f) => !f.dir.startsWith('apps') && !f.dir.startsWith('lost+found'))
			.slice(0, 3);
	}

	let filesystems = $state<Filesystem[] | null>(null);
	let info = $state<SystemInfo | null>(null);
	let stats = $state<SystemStats | null>(null);
	let operations = $state<Operation[] | null>(null);
	let failed = $state(false);

	/**
	 * The write-rate history behind the storage sparkline.
	 *
	 * `system.stats.disk_io` reports CUMULATIVE bytes, so the only honest way to
	 * show "what this machine is doing" is to difference two samples against the
	 * wall clock. The first sample has no predecessor and therefore contributes
	 * no bar; a gap longer than 4× the interval (a sleeping laptop, a reload)
	 * restarts the series instead of drawing one giant bar.
	 */
	const RATE_SAMPLES = 24;
	let writeRates = $state<number[]>([]);
	let lastWriteBytes: number | null = null;
	let lastWriteAt = 0;

	function totalWriteBytes(next: SystemStats): number {
		return next.disk_io.reduce((sum, disk) => sum + disk.write_bytes, 0);
	}

	function recordWriteRate(next: SystemStats): void {
		const now = Date.now();
		const total = totalWriteBytes(next);
		if (lastWriteBytes !== null) {
			const seconds = (now - lastWriteAt) / 1000;
			if (seconds > 0 && seconds < (REFRESH_MS / 1000) * 4) {
				const rate = Math.max(0, (total - lastWriteBytes) / seconds);
				writeRates = [...writeRates, rate].slice(-RATE_SAMPLES);
			} else {
				writeRates = [];
			}
		}
		lastWriteBytes = total;
		lastWriteAt = now;
	}

	async function load(): Promise<void> {
		const client = getClient();
		try {
			const [fs, system, systemStats, ops] = await Promise.all([
				client.call<Filesystem[]>('fs.list'),
				client.call<SystemInfo>('system.info'),
				client.call<SystemStats>('system.stats'),
				client.call<Operation[]>('system.operations.list')
			]);
			filesystems = fs;
			info = system;
			stats = systemStats;
			operations = ops;
			failed = false;
			recordWriteRate(systemStats);
			void loadRecentPhotos(fs.map((f) => f.name));
		} catch {
			// Keep the last good numbers on screen; only the freshness mark flips.
			failed = true;
		}
	}

	onMount(() => {
		void load();
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') void load();
		}, REFRESH_MS);
		return () => clearInterval(timer);
	});

	const totalBytes = $derived((filesystems ?? []).reduce((sum, fs) => sum + fs.total_bytes, 0));
	const usedBytes = $derived((filesystems ?? []).reduce((sum, fs) => sum + fs.used_bytes, 0));
	// Sum the pools' own `available_bytes` rather than total − used: bcachefs
	// reserves overhead, so the two differ (91.2 − 0.5% vs "89.4 GiB available").
	// The hero and the per-pool rows must show the SAME quantity.
	const availableBytes = $derived(
		(filesystems ?? []).reduce((sum, fs) => sum + fs.available_bytes, 0)
	);
	const usedPercent = $derived(totalBytes > 0 ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0);

	/** Finished/idle operations with a last run, newest first. */
	const recentRuns = $derived(
		(operations ?? [])
			.filter((op) => op.last_run_at != null && op.last_run_at > 0 && op.state !== 'running' && op.state !== 'active')
			.sort((a, b) => (b.last_run_at ?? 0) - (a.last_run_at ?? 0))
			.slice(0, 3)
	);
	const running = $derived(
		(operations ?? []).filter((op) => op.state === 'running' || op.state === 'active' || op.state === 'paused')
	);
	const loaded = $derived(filesystems !== null || info !== null || operations !== null);
	const memoryPercent = $derived(
		stats && stats.memory.total_bytes > 0
			? Math.round((stats.memory.used_bytes / stats.memory.total_bytes) * 100)
			: null
	);
	const peakRate = $derived(Math.max(1, ...writeRates));
	const currentRate = $derived(writeRates.length > 0 ? writeRates[writeRates.length - 1] : null);
	/**
	 * Right-aligned series padded with zero slots, so the chart shows its full
	 * time window from the first second instead of looking like an empty box
	 * with a label. An empty slot is a 2px baseline tick, not nothing.
	 */
	const chartBars = $derived([
		...Array.from({ length: Math.max(0, RATE_SAMPLES - writeRates.length) }, () => 0),
		...writeRates
	]);

	function poolState(fs: Filesystem): string {
		return fs.mounted
			? i18n.t('desktop.overview.mounted')
			: i18n.t('desktop.overview.unmounted');
	}
</script>

<section
	data-desktop-overview
	aria-label={i18n.t('desktop.overview.label')}
	class="min-w-0 w-full flex-1"
>
	<!-- lg (1024–1279): one column, stacked — still a workspace, not an empty wall.
	     xl and up: the two-column 1.15 / 0.85 split the prototype draws. -->
	<div class="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
		<!-- ── Storage: the one hero figure on the desktop ─────────────────── -->
		<article data-desktop-overview-storage class="min-w-0 rounded-[10px] border border-border bg-card p-4">
			<div class="flex items-baseline justify-between gap-3">
				<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.storage')}</h2>
				<span class="text-xs text-muted-foreground">
					{#if loaded && totalBytes > 0}
						{i18n.t('desktop.overview.capacity', {
							total: formatBytes(totalBytes, i18n.locale),
							percent: formatPercent(usedBytes, totalBytes, i18n.locale)
						})}
					{:else}
						{i18n.t('desktop.overview.reading')}
					{/if}
				</span>
			</div>

			{#if loaded && totalBytes > 0}
				<p class="mt-3 flex items-baseline gap-2">
					<span class="text-[44px] leading-[48px] font-semibold tracking-tight tabular-nums text-foreground">
						{formatBytes(availableBytes, i18n.locale)}
					</span>
					<span class="text-xs text-muted-foreground">{i18n.t('desktop.overview.available')}</span>
				</p>

				<div
					class="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted"
					role="img"
					aria-label={i18n.t('desktop.overview.usedBar', {
						percent: formatPercent(usedBytes, totalBytes, i18n.locale)
					})}
				>
					<div class="h-full rounded-full bg-primary" style="width:{usedPercent}%"></div>
				</div>

				<ul class="mt-4 divide-y divide-border border-t border-border" data-desktop-overview-pools>
					{#each filesystems ?? [] as fs (fs.uuid)}
						<li class="flex min-w-0 items-center gap-3 py-2 text-sm">
							<span
								class="size-1.5 shrink-0 rounded-full {fs.mounted ? 'bg-primary' : 'bg-muted-foreground'}"
								aria-hidden="true"
							></span>
							<span class="min-w-0 flex-1 truncate font-medium text-foreground">{fs.name}</span>
							<span class="shrink-0 text-xs text-muted-foreground">{poolState(fs)}</span>
							<span class="w-24 shrink-0 text-right tabular-nums text-muted-foreground">
								{formatBytes(fs.available_bytes, i18n.locale)}
							</span>
						</li>
					{/each}
				</ul>
			{:else if loaded}
				<p class="mt-4 text-sm text-muted-foreground">{i18n.t('desktop.overview.noPools')}</p>
			{:else}
				<p class="mt-4 text-sm text-muted-foreground" data-desktop-overview-loading>
					{i18n.t('desktop.overview.reading')}
				</p>
			{/if}

			<!-- Write-rate sparkline: the "is anything happening" question that a
			     capacity number cannot answer. Pure CSS bars, no chart dependency,
			     one token colour. -->
			<div class="mt-4 border-t border-border pt-3" data-desktop-overview-io>
				<div class="flex items-baseline justify-between gap-3 text-xs">
					<span class="text-muted-foreground">{i18n.t('desktop.overview.writeRate')}</span>
					<span class="tabular-nums text-foreground">
						{currentRate !== null
							? i18n.t('desktop.overview.perSecond', {
									value: formatBytes(currentRate, i18n.locale)
								})
							: '—'}
					</span>
				</div>
				<div
					class="mt-2 flex h-10 items-end gap-[3px]"
					role="img"
					aria-label={i18n.t('desktop.overview.writeRateAria', { count: writeRates.length })}
				>
					{#each chartBars as rate, index (index)}
						<span
							class="min-w-0 flex-1 rounded-[1px] {rate > 0 ? 'bg-primary/60' : 'bg-border'}"
							style="height:{rate > 0 ? Math.max(8, Math.round((rate / peakRate) * 100)) : 4}%"
						></span>
					{/each}
				</div>
			</div>
		</article>

		<div class="flex min-w-0 flex-col gap-3">
			<!-- ── Running work: the only place progress is allowed to shout ── -->
			<article data-desktop-overview-tasks class="min-w-0 rounded-[10px] border border-border bg-card p-4">
				<div class="flex items-baseline justify-between gap-3">
					<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.tasks')}</h2>
					<span class="text-xs tabular-nums text-muted-foreground">{running.length}</span>
				</div>
				{#if running.length > 0}
					<ul class="mt-2 divide-y divide-border border-t border-border">
						{#each running as op (op.kind + op.fs + (op.target ?? ''))}
							<li class="py-2">
								<div class="flex items-baseline justify-between gap-3 text-sm">
									<span class="min-w-0 truncate text-foreground">{operationKindLabel(op.kind)} · {op.fs}</span>
									<span class="shrink-0 tabular-nums text-xs text-muted-foreground">
										{op.progress_percent != null ? formatPercent(op.progress_percent, 100, i18n.locale) : ''}
									</span>
								</div>
								<div class="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
									<div
										class="h-full rounded-full bg-primary"
										style="width:{Math.min(100, Math.max(0, op.progress_percent ?? 0))}%"
									></div>
								</div>
								{#if op.detail}
									<p class="mt-1 truncate text-xs text-muted-foreground">{op.detail}</p>
								{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground" data-desktop-overview-idle>
						{i18n.t('desktop.overview.noTasks')}
					</p>
				{/if}
			{#if recentRuns.length > 0}
				<div class="mt-2 border-t border-border pt-2">
					<p class="text-xs text-muted-foreground">{i18n.t('desktop.overview.recentRuns')}</p>
					<ul class="mt-1 space-y-1">
						{#each recentRuns as op (op.kind + op.fs + (op.target ?? ''))}
							<li class="min-w-0">
	<div class="flex min-w-0 items-baseline gap-3 text-xs">
		<span class="min-w-0 flex-1 truncate text-foreground">{operationKindLabel(op.kind)} · {op.fs}</span>
		<span class="shrink-0 tabular-nums text-muted-foreground">{formatDateTime((op.last_run_at ?? 0) * 1000, { dateStyle: 'short', timeStyle: 'short' }, i18n.locale)}</span>
	</div>
	<p class="mt-0.5 truncate text-xs text-muted-foreground">{operationDetail(op)}</p>
</li>
						{/each}
					</ul>
				</div>
			{/if}
			</article>

			<!-- ── This machine: three readouts, one line each ──────────────── -->
			<article data-desktop-overview-system class="min-w-0 rounded-[10px] border border-border bg-card p-4">
				<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.system')}</h2>
				{#if info}
					<dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
						<dt class="text-muted-foreground">{i18n.t('desktop.overview.host')}</dt>
						<dd class="truncate text-right font-medium text-foreground">{info.hostname}</dd>
						<dt class="text-muted-foreground">{i18n.t('desktop.overview.uptime')}</dt>
						<dd class="text-right tabular-nums text-foreground">{formatUptime(info.uptime_seconds, i18n.locale)}</dd>
						{#if stats}
							<dt class="text-muted-foreground">{i18n.t('desktop.overview.load')}</dt>
							<dd class="text-right tabular-nums text-foreground">{stats.cpu.load_1.toFixed(2)}</dd>
							{#if memoryPercent !== null}
								<dt class="text-muted-foreground">{i18n.t('desktop.overview.memory')}</dt>
								<dd class="text-right tabular-nums text-foreground">{memoryPercent}%</dd>
							{/if}
						{/if}
					</dl>
				{:else}
					<p class="mt-3 text-sm text-muted-foreground">
						{failed ? i18n.t('desktop.overview.unavailable') : i18n.t('desktop.overview.reading')}
					</p>
				{/if}
			</article>
		</div>
	</div>

	{#if recentPhotos && recentPhotos.length > 0}
		<article
			data-desktop-overview-recent
			class="mt-3 min-w-0 rounded-[10px] border border-border bg-card p-4"
		>
			<div class="flex items-baseline justify-between gap-3">
				<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.recentPhotos')}</h2>
				<a
					href="/photos"
					class="text-xs text-muted-foreground no-underline transition-colors hover:text-foreground"
				>
					{i18n.t('desktop.overview.allPhotos')}
				</a>
			</div>
			<ul class="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
				{#each recentPhotos as photo (photo.path)}
					<li class="min-w-0">
						<a href="/photos" class="block overflow-hidden rounded-[6px]" title={photo.name}>
							<img
								src={thumbnailUrl(photo.path, 256, photo.modified)}
								alt={photo.name}
								loading="lazy"
								class="aspect-[16/9] w-full object-cover"
							/>
						</a>
					</li>
				{/each}
			</ul>
		</article>
	{/if}

	{#if recentFiles && recentFiles.length > 0}
		<article
			data-desktop-overview-recent-files
			class="mt-3 min-w-0 rounded-[10px] border border-border bg-card p-4"
		>
			<div class="flex items-baseline justify-between gap-3">
				<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.recentFiles')}</h2>
				<a
					href="/files"
					class="text-xs text-muted-foreground no-underline transition-colors hover:text-foreground"
				>
					{i18n.t('desktop.overview.allFiles')}
				</a>
			</div>
			<ul class="mt-2 divide-y divide-border border-t border-border">
				{#each recentFiles as file (file.path)}
					<li class="flex min-w-0 items-baseline gap-3 py-2 text-sm">
						<span class="min-w-0 flex-1 truncate text-foreground" title={file.path}>{file.name}</span>
						<span class="hidden max-w-40 truncate text-xs text-muted-foreground sm:inline">{file.dir}</span>
						<span class="shrink-0 text-xs tabular-nums text-muted-foreground">
							{file.modified > 0 ? formatDate(file.modified * 1000, {}, i18n.locale) : ''}
						</span>
					</li>
				{/each}
			</ul>
		</article>
	{/if}
</section>
