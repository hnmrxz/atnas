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
	import { formatBytes, formatPercent, formatUptime } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { Filesystem, Operation, SystemInfo, SystemStats } from '$lib/types';

	const REFRESH_MS = 15_000;

	let filesystems = $state<Filesystem[] | null>(null);
	let info = $state<SystemInfo | null>(null);
	let stats = $state<SystemStats | null>(null);
	let operations = $state<Operation[] | null>(null);
	let failed = $state(false);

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
	const running = $derived(
		(operations ?? []).filter((op) => op.state === 'running' || op.state === 'active' || op.state === 'paused')
	);
	const loaded = $derived(filesystems !== null || info !== null || operations !== null);
	const memoryPercent = $derived(
		stats && stats.memory.total_bytes > 0
			? Math.round((stats.memory.used_bytes / stats.memory.total_bytes) * 100)
			: null
	);

	function poolState(fs: Filesystem): string {
		return fs.mounted
			? i18n.t('desktop.overview.mounted')
			: i18n.t('desktop.overview.unmounted');
	}
</script>

<section
	data-desktop-overview
	aria-label={i18n.t('desktop.overview.label')}
	class="hidden min-w-0 flex-1 xl:block"
>
	<div class="grid grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-3">
		<!-- ── Storage: the one hero figure on the desktop ─────────────────── -->
		<article data-desktop-overview-storage class="min-w-0 rounded-[10px] border border-border bg-card p-5">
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
		</article>

		<div class="flex min-w-0 flex-col gap-3">
			<!-- ── Running work: the only place progress is allowed to shout ── -->
			<article data-desktop-overview-tasks class="min-w-0 rounded-[10px] border border-border bg-card p-5">
				<div class="flex items-baseline justify-between gap-3">
					<h2 class="text-sm font-medium text-foreground">{i18n.t('desktop.overview.tasks')}</h2>
					<span class="text-xs tabular-nums text-muted-foreground">{running.length}</span>
				</div>
				{#if running.length > 0}
					<ul class="mt-2 divide-y divide-border border-t border-border">
						{#each running as op (op.kind + op.fs + (op.target ?? ''))}
							<li class="py-2">
								<div class="flex items-baseline justify-between gap-3 text-sm">
									<span class="min-w-0 truncate text-foreground">{op.kind} · {op.fs}</span>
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
			</article>

			<!-- ── This machine: three readouts, one line each ──────────────── -->
			<article data-desktop-overview-system class="min-w-0 rounded-[10px] border border-border bg-card p-5">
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
</section>
