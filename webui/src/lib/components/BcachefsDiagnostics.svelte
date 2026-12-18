<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getClient } from '$lib/client';
	import { error as showError } from '$lib/toast.svelte';
	import { formatBytes, formatFixed } from '$lib/format';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { Filesystem, ScrubStatus } from '$lib/types';
	import { RefreshCw, SquareArrowOutUpRight } from '@lucide/svelte';

	type Tab = 'usage' | 'top' | 'timestats' | 'scrub' | 'reconcile';

	/**
	 * Tab labels stay the bcachefs subcommand names (`fs usage`, `fs top`,
	 * `fs timestats`, `scrub`, `reconcile`) in both languages — they are what the
	 * operator types on the console, not prose. The description under the tab bar
	 * is copy and is resolved through the catalog at render time, never at module
	 * load (I18N.md §4.2).
	 */
	const TAB_KEYS: Record<Tab, { label: string; descriptionKey: string }> = {
		usage: {
			label: 'fs usage',
			descriptionKey: 'components.bcachefsDiagnostics.tab.usage',
		},
		top: {
			label: 'fs top',
			descriptionKey: 'components.bcachefsDiagnostics.tab.top',
		},
		timestats: {
			label: 'fs timestats',
			descriptionKey: 'components.bcachefsDiagnostics.tab.timestats',
		},
		scrub: {
			label: 'scrub',
			descriptionKey: 'components.bcachefsDiagnostics.tab.scrub',
		},
		reconcile: {
			label: 'reconcile',
			descriptionKey: 'components.bcachefsDiagnostics.tab.reconcile',
		},
	};

	let filesystems: Filesystem[] = $state([]);
	let selectedFs = $state('');
	let activeTab: Tab = $state('usage');

	// usage tab state
	let usageOutput = $state('');
	let usageLoading = $state(false);
	let autoRefresh = $state(false);
	let intervalId: ReturnType<typeof setInterval> | null = null;

	// timestats tab state
	let timestatsData: any = $state(null);
	let timestatsLoading = $state(false);
	let timestatsAutoRefresh = $state(false);
	let timestatsIntervalId: ReturnType<typeof setInterval> | null = null;

	// top tab state
	let topOutput = $state('');
	let topLoading = $state(false);
	let topAutoRefresh = $state(false);
	let topIntervalId: ReturnType<typeof setInterval> | null = null;

	// scrub/reconcile tab state
	let scrubOutput = $state('');
	let scrubRunning = $state(false);
	let scrubLoading = $state(false);
	/** Full ScrubStatus from the engine — drives the progress bar,
	 * last-run summary, and outcome chip. The legacy `scrubOutput` /
	 * `scrubRunning` state above stays in sync for the existing
	 * `<pre>` render so the diff is additive rather than a rewrite. */
	let scrubFull: ScrubStatus | null = $state(null);
	let reconcileOutput = $state('');
	let reconcileLoading = $state(false);
	let reconcileAutoRefresh = $state(false);
	let reconcileIntervalId: ReturnType<typeof setInterval> | null = null;

	onMount(async () => {
		try {
			filesystems = await getClient().call('fs.list');
			const mounted = filesystems.filter(p => p.mounted);
			if (mounted.length > 0) {
				selectedFs = mounted[0].name;
				// Auto-load first tab
				await refreshUsage();
			}
		} catch (e) {
			showError(e instanceof Error ? e.message : i18n.t('components.bcachefsDiagnostics.loadFailed'));
		}
	});

	// scrub polling
	let scrubPollId: ReturnType<typeof setInterval> | null = null;

	function startScrubPolling() {
		if (scrubPollId) return;
		// 2s while a scrub is in flight so the streamed percent feels
		// live in the progress bar. scrub_status is cheap (in-memory
		// hashmap lookup + one pgrep), and a multi-TB scrub gives us
		// plenty of run-time to see the bar move at this cadence.
		scrubPollId = setInterval(async () => {
			await refreshScrub();
			if (!scrubRunning && scrubPollId) {
				clearInterval(scrubPollId);
				scrubPollId = null;
			}
		}, 2000);
	}

	function stopScrubPolling() {
		if (scrubPollId) { clearInterval(scrubPollId); scrubPollId = null; }
	}

	onDestroy(() => {
		stopAutoRefresh();
		stopTopAutoRefresh();
		stopTimestatsAutoRefresh();
		stopReconcileAutoRefresh();
		stopScrubPolling();
	});

	// ── Usage tab ──────────────────────────────────────────────

	async function refreshUsage() {
		if (!selectedFs) return;
		usageLoading = true;
		try {
			const result = await getClient().call('bcachefs.usage', { name: selectedFs });
			usageOutput = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
		} catch (e) {
			usageOutput = e instanceof Error ? e.message : String(e);
		} finally {
			usageLoading = false;
		}
	}

	function startAutoRefresh() {
		stopAutoRefresh();
		refreshUsage();
		intervalId = setInterval(refreshUsage, 5000);
	}

	function stopAutoRefresh() {
		if (intervalId !== null) { clearInterval(intervalId); intervalId = null; }
	}

	function toggleAutoRefresh() {
		autoRefresh = !autoRefresh;
		if (autoRefresh) startAutoRefresh(); else stopAutoRefresh();
	}

	// ── Timestats tab ──────────────────────────────────────────

	async function refreshTimestats() {
		if (!selectedFs) return;
		timestatsLoading = true;
		try {
			timestatsData = await getClient().call('bcachefs.timestats', { name: selectedFs });
		} catch (e) {
			timestatsData = null;
			showError(e instanceof Error ? e.message : String(e));
		} finally {
			timestatsLoading = false;
		}
	}

	function startTimestatsAutoRefresh() {
		stopTimestatsAutoRefresh();
		refreshTimestats();
		timestatsIntervalId = setInterval(refreshTimestats, 3000);
	}

	function stopTimestatsAutoRefresh() {
		if (timestatsIntervalId !== null) { clearInterval(timestatsIntervalId); timestatsIntervalId = null; }
	}

	function toggleTimestatsAutoRefresh() {
		timestatsAutoRefresh = !timestatsAutoRefresh;
		if (timestatsAutoRefresh) startTimestatsAutoRefresh(); else stopTimestatsAutoRefresh();
	}

	// ── Scrub tab ──────────────────────────────────────────────

	async function refreshScrub() {
		if (!selectedFs) return;
		scrubLoading = true;
		try {
			const result = await getClient().call<ScrubStatus>('fs.scrub.status', { name: selectedFs });
			scrubFull = result;
			// Never show the previous attempt's transcript under the active
			// attempt's run ID and versions.
			scrubOutput = result.running
				? result.raw
				: result.last_output || result.raw || i18n.t('components.bcachefsDiagnostics.noScrubDataShort');
			scrubRunning = result.running ?? false;
			if (scrubRunning) startScrubPolling();
			else stopScrubPolling();
		} catch (e) {
			scrubFull = null;
			scrubOutput = e instanceof Error ? e.message : String(e);
		} finally {
			scrubLoading = false;
		}
	}

	function formatScrubAgo(unixSecs: number | null | undefined): string {
		if (!unixSecs) return '';
		const delta = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
		if (delta < 60) return i18n.t('components.bcachefsDiagnostics.agoSeconds', { count: delta });
		if (delta < 3600) return i18n.t('components.bcachefsDiagnostics.agoMinutes', { count: Math.floor(delta / 60) });
		if (delta < 86400) return i18n.t('components.bcachefsDiagnostics.agoHours', { count: Math.floor(delta / 3600) });
		return i18n.t('components.bcachefsDiagnostics.agoDays', { count: Math.floor(delta / 86400) });
	}

	function formatScrubDuration(secs: number | null | undefined): string {
		if (!secs) return '';
		if (secs < 60) return i18n.t('components.bcachefsDiagnostics.durationSeconds', { count: secs });
		if (secs < 3600) return i18n.t('components.bcachefsDiagnostics.durationMinutes', { count: Math.floor(secs / 60) });
		const h = Math.floor(secs / 3600);
		const m = Math.floor((secs % 3600) / 60);
		return m
			? i18n.t('components.bcachefsDiagnostics.durationHoursMinutes', { hours: h, minutes: m })
			: i18n.t('components.bcachefsDiagnostics.durationHours', { count: h });
	}

	/**
	 * The scrub outcome sentence. The branches are the engine's `last_outcome`
	 * and `last_error_kind` values; only the wording is localized.
	 */
	function scrubOutcomeLabel(outcome: string, errorKind: string | null | undefined): string {
		if (outcome === 'ok') return i18n.t('components.bcachefsDiagnostics.outcomeOk');
		if (outcome === 'errors' && errorKind === 'corrected') return i18n.t('components.bcachefsDiagnostics.outcomeCorrected');
		if (outcome === 'errors' && errorKind === 'uncorrected') return i18n.t('components.bcachefsDiagnostics.outcomeUncorrected');
		if (outcome === 'errors') return i18n.t('components.bcachefsDiagnostics.outcomeErrors');
		if (outcome === 'failed' && errorKind === 'corrected') return i18n.t('components.bcachefsDiagnostics.outcomeFailedCorrected');
		if (outcome === 'failed' && errorKind === 'uncorrected') return i18n.t('components.bcachefsDiagnostics.outcomeFailedUncorrected');
		if (outcome === 'cancelled') return i18n.t('components.bcachefsDiagnostics.outcomeCancelled');
		return i18n.t('components.bcachefsDiagnostics.outcomeFailed');
	}

	// ── Reconcile tab ──────────────────────────────────────────

	async function refreshReconcile() {
		if (!selectedFs) return;
		reconcileLoading = true;
		try {
			const result = await getClient().call<{ raw: string; enabled: boolean }>('fs.reconcile.status', { name: selectedFs });
			reconcileOutput = result.raw || i18n.t('components.bcachefsDiagnostics.noReconcileData');
		} catch (e) {
			reconcileOutput = e instanceof Error ? e.message : String(e);
		} finally {
			reconcileLoading = false;
		}
	}

	function startReconcileAutoRefresh() {
		stopReconcileAutoRefresh();
		refreshReconcile();
		reconcileIntervalId = setInterval(refreshReconcile, 3000);
	}

	function stopReconcileAutoRefresh() {
		if (reconcileIntervalId !== null) { clearInterval(reconcileIntervalId); reconcileIntervalId = null; }
	}

	function toggleReconcileAutoRefresh() {
		reconcileAutoRefresh = !reconcileAutoRefresh;
		if (reconcileAutoRefresh) startReconcileAutoRefresh(); else stopReconcileAutoRefresh();
	}

	// ── Top tab ──────────────────────────────────────────────

	async function refreshTop() {
		if (!selectedFs) return;
		topLoading = true;
		try {
			const result = await getClient().call('bcachefs.top', { name: selectedFs });
			topOutput = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
		} catch (e) {
			topOutput = e instanceof Error ? e.message : String(e);
		} finally {
			topLoading = false;
		}
	}

	function startTopAutoRefresh() {
		stopTopAutoRefresh();
		refreshTop();
		topIntervalId = setInterval(refreshTop, 3000);
	}

	function stopTopAutoRefresh() {
		if (topIntervalId !== null) { clearInterval(topIntervalId); topIntervalId = null; }
	}

	function toggleTopAutoRefresh() {
		topAutoRefresh = !topAutoRefresh;
		if (topAutoRefresh) startTopAutoRefresh(); else stopTopAutoRefresh();
	}

	// Reset state on filesystem or tab change — auto-load data
	$effect(() => {
		const _fs = selectedFs;
		const _tab = activeTab;
		usageOutput = '';
		topOutput = '';
		timestatsData = null;
		scrubOutput = '';
		reconcileOutput = '';
		stopAutoRefresh();
		stopTopAutoRefresh();
		stopTimestatsAutoRefresh();
		stopReconcileAutoRefresh();
		// Reset the toggles too — a stopped interval with the button
		// still lit would claim a live view that isn't running.
		autoRefresh = false;
		topAutoRefresh = false;
		timestatsAutoRefresh = false;
		reconcileAutoRefresh = false;

		if (_fs) {
			if (_tab === 'usage') refreshUsage();
			else if (_tab === 'top') refreshTop();
			else if (_tab === 'timestats') refreshTimestats();
			else if (_tab === 'scrub') refreshScrub();
			else if (_tab === 'reconcile') refreshReconcile();
		}
	});

	// Format nanoseconds to human-readable duration
	function fmtNs(ns: number): string {
		if (ns === 0) return '0';
		if (ns < 1000) return `${ns}ns`;
		if (ns < 1_000_000) return `${formatFixed(ns / 1000, 1)}us`;
		if (ns < 1_000_000_000) return `${formatFixed(ns / 1_000_000, 1)}ms`;
		return `${formatFixed(ns / 1_000_000_000, 2)}s`;
	}

	// Parse timestats JSON: { device: { operation: { count, duration_ns: {min,max,total,mean,stddev}, duration_ewma_ns: {mean,stddev} } } }
	function timestatsEntries(section: any): { name: string; count: number; dur_min: string; dur_max: string; dur_total: string; mean: string; ewma_mean: string; stddev: string }[] {
		if (!section || typeof section !== 'object') return [];
		return Object.entries(section).map(([name, v]: [string, any]) => {
			const dur = v?.duration_ns ?? {};
			const ewma = v?.duration_ewma_ns ?? {};
			return {
				name,
				count: v?.count ?? 0,
				dur_min: fmtNs(dur.min ?? 0),
				dur_max: fmtNs(dur.max ?? 0),
				dur_total: fmtNs(dur.total ?? 0),
				mean: fmtNs(dur.mean ?? 0),
				ewma_mean: fmtNs(ewma.mean ?? 0),
				stddev: fmtNs(dur.stddev ?? 0),
			};
		}).filter(e => e.count > 0);
	}
</script>

<div class="space-y-4">
	<div>
		<h1 class="text-2xl font-bold">{i18n.t('components.bcachefsDiagnostics.title')}</h1>
		<p class="text-sm text-muted-foreground mt-0.5">{i18n.t('components.bcachefsDiagnostics.subtitle')}</p>
	</div>

	<!-- Filesystem selector -->
	<div class="flex items-center gap-3">
		<label for="fs-select" class="text-sm font-medium shrink-0">{i18n.t('components.bcachefsDiagnostics.filesystem')}</label>
		{#if filesystems.length === 0}
			<span class="text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noFilesystems')}</span>
		{:else}
			<select
				id="fs-select"
				bind:value={selectedFs}
				class="rounded-md border border-input bg-background px-3 py-1.5 text-sm"
			>
				{#each filesystems as fs}
					<option value={fs.name} disabled={!fs.mounted}>
						{fs.name}{fs.mounted ? '' : i18n.t('components.bcachefsDiagnostics.unmountedSuffix')}
					</option>
				{/each}
			</select>
		{/if}
	</div>

	<!-- atnas-top suggestion -->
	<div class="flex items-center gap-2 rounded-md border border-border bg-secondary/30 px-4 py-2 text-sm">
		<span class="text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.topSuggestion')}</span>
		<a
			href="/terminal?cmd=atnas-top"
			class="inline-flex items-center gap-1 font-mono font-medium text-primary hover:underline"
		>
			atnas-top
			<SquareArrowOutUpRight size={12} />
		</a>
	</div>

	<!-- Tab bar -->
	<div class="flex items-center gap-1 border-b border-border">
		{#each Object.entries(TAB_KEYS) as [tab, meta]}
			{@const t = tab as Tab}
			<button
				onclick={() => { activeTab = t; }}
				class="px-4 py-2 text-sm font-mono transition-colors border-b-2 -mb-px
					{activeTab === t
						? 'border-primary text-foreground'
						: 'border-transparent text-muted-foreground hover:text-foreground'}"
			>
				{meta.label}
			</button>
		{/each}

		<!-- usage tab controls -->
		{#if activeTab === 'usage'}
			<div class="ml-auto flex items-center gap-2 pb-1">
				<button
					onclick={refreshUsage}
					disabled={!selectedFs || usageLoading}
					class="flex items-center gap-1.5 rounded px-3 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
				>
					<RefreshCw size={12} class={usageLoading ? 'animate-spin' : ''} />
					{i18n.t('components.bcachefsDiagnostics.refresh')}
				</button>
				<button
					onclick={toggleAutoRefresh}
					disabled={!selectedFs}
					class="rounded px-3 py-1 text-xs disabled:opacity-50
						{autoRefresh ? 'bg-primary text-primary-foreground' : 'bg-secondary hover:bg-secondary/80'}"
				>
					{autoRefresh ? i18n.t('components.bcachefsDiagnostics.liveEvery', { seconds: 5 }) : i18n.t('components.bcachefsDiagnostics.live')}
				</button>
			</div>

		<!-- timestats tab controls -->
		{:else if activeTab === 'timestats'}
			<div class="ml-auto flex items-center gap-2 pb-1">
				<button
					onclick={refreshTimestats}
					disabled={!selectedFs || timestatsLoading}
					class="flex items-center gap-1.5 rounded px-3 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
				>
					<RefreshCw size={12} class={timestatsLoading ? 'animate-spin' : ''} />
					{i18n.t('components.bcachefsDiagnostics.refresh')}
				</button>
				<button
					onclick={toggleTimestatsAutoRefresh}
					disabled={!selectedFs}
					class="rounded px-3 py-1 text-xs disabled:opacity-50
						{timestatsAutoRefresh ? 'bg-primary text-primary-foreground' : 'bg-secondary hover:bg-secondary/80'}"
				>
					{timestatsAutoRefresh ? i18n.t('components.bcachefsDiagnostics.liveEvery', { seconds: 3 }) : i18n.t('components.bcachefsDiagnostics.live')}
				</button>
			</div>

		<!-- scrub tab controls -->
		{:else if activeTab === 'scrub'}
			<div class="ml-auto flex items-center gap-2 pb-1">
				<button
					onclick={refreshScrub}
					disabled={!selectedFs || scrubLoading}
					class="flex items-center gap-1.5 rounded px-3 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
				>
					<RefreshCw size={12} class={scrubLoading ? 'animate-spin' : ''} />
					{i18n.t('components.bcachefsDiagnostics.refresh')}
				</button>
			</div>

		<!-- reconcile tab controls -->
		{:else if activeTab === 'reconcile'}
			<div class="ml-auto flex items-center gap-2 pb-1">
				<button
					onclick={refreshReconcile}
					disabled={!selectedFs || reconcileLoading}
					class="flex items-center gap-1.5 rounded px-3 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
				>
					<RefreshCw size={12} class={reconcileLoading ? 'animate-spin' : ''} />
					{i18n.t('components.bcachefsDiagnostics.refresh')}
				</button>
				<button
					onclick={toggleReconcileAutoRefresh}
					disabled={!selectedFs}
					class="rounded px-3 py-1 text-xs disabled:opacity-50
						{reconcileAutoRefresh ? 'bg-primary text-primary-foreground' : 'bg-secondary hover:bg-secondary/80'}"
				>
					{reconcileAutoRefresh ? i18n.t('components.bcachefsDiagnostics.liveEvery', { seconds: 3 }) : i18n.t('components.bcachefsDiagnostics.live')}
				</button>
			</div>

		<!-- top tab controls -->
		{:else if activeTab === 'top'}
			<div class="ml-auto flex items-center gap-2 pb-1">
				<button
					onclick={refreshTop}
					disabled={!selectedFs || topLoading}
					class="flex items-center gap-1.5 rounded px-3 py-1 text-xs bg-secondary hover:bg-secondary/80 disabled:opacity-50"
				>
					<RefreshCw size={12} class={topLoading ? 'animate-spin' : ''} />
					{i18n.t('components.bcachefsDiagnostics.refresh')}
				</button>
				<button
					onclick={toggleTopAutoRefresh}
					disabled={!selectedFs}
					class="rounded px-3 py-1 text-xs disabled:opacity-50
						{topAutoRefresh ? 'bg-primary text-primary-foreground' : 'bg-secondary hover:bg-secondary/80'}"
				>
					{topAutoRefresh ? i18n.t('components.bcachefsDiagnostics.liveEvery', { seconds: 3 }) : i18n.t('components.bcachefsDiagnostics.live')}
				</button>
			</div>
		{/if}
	</div>

	<p class="text-xs text-muted-foreground">{i18n.t(TAB_KEYS[activeTab].descriptionKey)}</p>
	{#if activeTab === 'scrub'}
		<p class="text-xs text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.scrubHintLead')}<a href="/operations" class="underline">{i18n.t('nav.operations')}</a>{i18n.t('components.bcachefsDiagnostics.scrubHintTail')}</p>
	{:else if activeTab === 'reconcile'}
		<p class="text-xs text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.reconcileHintLead')}<a href="/operations" class="underline">{i18n.t('nav.operations')}</a>{i18n.t('components.bcachefsDiagnostics.reconcileHintTail')}</p>
	{/if}

	<!-- ═══ Usage output ═══ -->
	{#if activeTab === 'usage'}
		<div class="rounded-lg border border-border bg-card overflow-hidden">
			{#if !selectedFs}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.selectFsView')}</p>
			{:else if usageOutput === '' && usageLoading}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.loading')}</p>
			{:else if usageOutput === ''}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noData')}</p>
			{:else}
				<pre class="p-4 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed">{usageOutput}</pre>
			{/if}
		</div>

	<!-- ═══ Timestats output ═══ -->
	{:else if activeTab === 'timestats'}
		<div class="space-y-4">
			{#if !selectedFs}
				<div class="rounded-lg border border-border bg-card p-6">
					<p class="text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.selectFs')}</p>
				</div>
			{:else if !timestatsData && timestatsLoading}
				<div class="rounded-lg border border-border bg-card p-6">
					<p class="text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.loading')}</p>
				</div>
			{:else if !timestatsData}
				<div class="rounded-lg border border-border bg-card p-6">
					<p class="text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noData')}</p>
				</div>
			{:else}
				{#each Object.entries(timestatsData) as [sectionName, sectionData]}
					{@const entries = timestatsEntries(sectionData)}
					{#if entries.length > 0}
						<div class="rounded-lg border border-border bg-card overflow-hidden">
							<div class="px-4 py-2 border-b border-border bg-secondary/30">
								<h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{sectionName}</h3>
							</div>
							<div class="overflow-x-auto">
								<table class="w-full text-xs font-mono">
									<thead>
										<tr class="border-b border-border text-muted-foreground">
											<th class="px-3 py-2 text-left">{i18n.t('components.bcachefsDiagnostics.tableName')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableCount')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableMin')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableMax')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableTotal')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableMean')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableEwma')}</th>
											<th class="px-3 py-2 text-right">{i18n.t('components.bcachefsDiagnostics.tableStddev')}</th>
										</tr>
									</thead>
									<tbody>
										{#each entries as row}
											<tr class="border-b border-border/50 hover:bg-muted/20">
												<td class="px-3 py-1.5 text-foreground">{row.name}</td>
												<td class="px-3 py-1.5 text-right">{row.count}</td>
												<td class="px-3 py-1.5 text-right">{row.dur_min}</td>
												<td class="px-3 py-1.5 text-right">{row.dur_max}</td>
												<td class="px-3 py-1.5 text-right">{row.dur_total}</td>
												<td class="px-3 py-1.5 text-right">{row.mean}</td>
												<td class="px-3 py-1.5 text-right">{row.ewma_mean}</td>
												<td class="px-3 py-1.5 text-right">{row.stddev}</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						</div>
					{/if}
				{/each}
			{/if}
		</div>

	<!-- ═══ Scrub output ═══ -->
	{:else if activeTab === 'scrub'}
		<div class="rounded-lg border border-border bg-card overflow-hidden">
			{#if !selectedFs}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.selectFs')}</p>
			{:else if scrubOutput === '' && scrubLoading}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.loading')}</p>
			{:else if scrubOutput === ''}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noScrubData')}</p>
			{:else}
				<div class="p-4">
					{#if scrubRunning}
						<div class="mb-3 space-y-2">
							<div class="flex items-center gap-2">
								<span class="inline-block h-2 w-2 rounded-full bg-warning animate-pulse"></span>
								<span class="text-sm font-medium text-warning-foreground">
									{scrubFull?.cancel_requested ? i18n.t('components.bcachefsDiagnostics.cancellingScrub') : i18n.t('components.bcachefsDiagnostics.scrubInProgress')}{#if scrubFull?.started_at} · {i18n.t('components.bcachefsDiagnostics.scrubStarted', { ago: formatScrubAgo(scrubFull.started_at) })}{/if}
								</span>
							</div>
							{#if scrubFull?.progress_percent != null}
								<div class="space-y-1">
									<div class="h-2 w-full overflow-hidden rounded-full bg-secondary">
										<div
											class="h-full rounded-full bg-warning transition-[width] duration-500"
											style="width: {Math.min(100, Math.max(0, scrubFull.progress_percent))}%"
										></div>
									</div>
									<span class="text-xs text-muted-foreground font-mono">
										{formatFixed(scrubFull.progress_percent, scrubFull.progress_percent >= 10 ? 1 : 2)}%
									</span>
								</div>
							{/if}
						</div>
					{:else if scrubFull?.last_run_at}
						{@const outcome = scrubFull.last_outcome ?? 'ok'}
						{@const errorKind = scrubFull.last_error_kind}
						{@const cls = outcome === 'ok' ? 'text-success-foreground' : outcome === 'errors' && errorKind !== 'uncorrected' ? 'text-warning-foreground' : outcome === 'cancelled' ? 'text-muted-foreground' : 'text-destructive-foreground'}
						<div class="mb-3 flex items-center gap-2 text-sm">
							<span class="inline-block h-2 w-2 rounded-full {outcome === 'ok' ? 'bg-success' : outcome === 'errors' && errorKind !== 'uncorrected' ? 'bg-warning' : outcome === 'cancelled' ? 'bg-muted-foreground' : 'bg-destructive'}"></span>
							<span class="font-medium {cls}">{i18n.t('components.bcachefsDiagnostics.lastScrub', { state: scrubOutcomeLabel(outcome, errorKind) })}</span>
							<span class="text-muted-foreground">
								· {formatScrubAgo(scrubFull.last_run_at)}{#if scrubFull.last_duration_secs} · {i18n.t('components.bcachefsDiagnostics.took', { duration: formatScrubDuration(scrubFull.last_duration_secs) })}{/if}
							</span>
						</div>
					{/if}
					{#if !scrubRunning && (scrubFull?.last_corrected_bytes != null || scrubFull?.last_uncorrected_bytes != null)}
						<div class="mb-3 grid gap-2 sm:grid-cols-2">
							<div class="rounded-md border border-warning/25 bg-warning/5 px-3 py-2" title={i18n.t('components.bcachefsDiagnostics.sumTitle')}>
								<div class="text-xs text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.corrected')}</div>
								<div class="font-mono text-sm {scrubFull.last_corrected_bytes ? 'text-warning-foreground' : 'text-muted-foreground'}">{formatBytes(scrubFull.last_corrected_bytes ?? 0)}</div>
							</div>
							<div class="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2" title={i18n.t('components.bcachefsDiagnostics.sumTitle')}>
								<div class="text-xs text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.uncorrected')}</div>
								<div class="font-mono text-sm {scrubFull.last_uncorrected_bytes ? 'text-destructive-foreground' : 'text-muted-foreground'}">{formatBytes(scrubFull.last_uncorrected_bytes ?? 0)}</div>
							</div>
						</div>
					{/if}
					{#if scrubFull?.run_id}
						<div class="mb-3 grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
							<div>{i18n.t('components.bcachefsDiagnostics.run')} <span class="break-all font-mono text-foreground">{scrubFull.run_id}</span></div>
							<div>{i18n.t('components.bcachefsDiagnostics.exit')} <span class="font-mono text-foreground">{scrubRunning ? i18n.t('components.bcachefsDiagnostics.running') : scrubFull.last_exit_code ?? i18n.t('components.bcachefsDiagnostics.exitUnavailable')}</span></div>
							<div>{i18n.t('components.bcachefsDiagnostics.tools')} <span class="font-mono text-foreground">{scrubFull.bcachefs_tools_version ?? i18n.t('components.bcachefsDiagnostics.unknown')}</span></div>
							<div>{i18n.t('components.bcachefsDiagnostics.module')} <span class="font-mono text-foreground">{scrubFull.bcachefs_module_version ?? i18n.t('components.bcachefsDiagnostics.unknown')}</span></div>
							<div class="sm:col-span-2">{i18n.t('components.bcachefsDiagnostics.kernel')} <span class="font-mono text-foreground">{scrubFull.kernel_version ?? i18n.t('components.bcachefsDiagnostics.unknown')}</span></div>
						</div>
					{/if}
					<pre class="text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed">{scrubOutput}</pre>
				</div>
			{/if}
		</div>

	<!-- ═══ Reconcile output ═══ -->
	{:else if activeTab === 'reconcile'}
		<div class="rounded-lg border border-border bg-card overflow-hidden">
			{#if !selectedFs}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.selectFs')}</p>
			{:else if reconcileOutput === '' && reconcileLoading}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.loading')}</p>
			{:else if reconcileOutput === ''}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noReconcileData')}</p>
			{:else}
				<pre class="p-4 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed">{reconcileOutput}</pre>
			{/if}
		</div>

	<!-- ═══ Top output ═══ -->
	{:else if activeTab === 'top'}
		<div class="rounded-lg border border-border bg-card overflow-hidden">
			{#if !selectedFs}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.selectFs')}</p>
			{:else if topOutput === '' && topLoading}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.loading')}</p>
			{:else if topOutput === ''}
				<p class="p-6 text-sm text-muted-foreground">{i18n.t('components.bcachefsDiagnostics.noData')}</p>
			{:else}
				<pre class="p-4 text-xs font-mono overflow-x-auto whitespace-pre leading-relaxed">{topOutput}</pre>
			{/if}
		</div>
	{/if}
</div>
