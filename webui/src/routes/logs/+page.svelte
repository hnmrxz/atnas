<script lang="ts">
	import { onMount, onDestroy, tick } from 'svelte';
	import { getClient } from '$lib/client';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';

	import PageHeader from '$lib/components/ui/page-header.svelte';
	const client = getClient();

	let units: string[] = $state([]);
	let selectedUnit = $state('atnas-engine');
	let content = $state('');
	let loading = $state(false);
	let lines = $state(100);
	/**
	 * The failure from the last `load()`, kept as the raw value instead of a
	 * rendered sentence: the pane derives the localized lead-in at render time,
	 * so switching language re-labels an error that is already on screen rather
	 * than leaving it in the language it was raised in (I18N.md §4.2).
	 */
	let loadError = $state<string | null>(null);

	// Server-side grep
	let grepPattern = $state('');

	// Client-side search
	let searchQuery = $state('');

	// v3.4 (R193): client-side KEYWORD filter (text scan of journalctl lines).
	// journalctl's text output carries no structured severity here, so this is
	// deliberately not called an error level; the labels say "keyword" too.
	type KeywordFilter = 'all' | 'err' | 'warn' | 'info';
	let keywordFilter = $state<KeywordFilter>('all');
	function keywordClassOf(line: string): 'err' | 'warn' | 'info' {
		const l = line.toLowerCase();
		if (/\b(error|err|crit|emerg|alert|fatal|panic|failed|failure)\b/.test(l)) return 'err';
		if (/\bwarn(ing)?\b/.test(l)) return 'warn';
		return 'info';
	}

	// Follow mode
	let following = $state(false);
	let followWs: WebSocket | null = null;
	let followLines: string[] = $state([]);

	let logEl: HTMLPreElement | undefined = $state();

	onMount(async () => {
		try { units = await client.call<string[]>('system.logs.units'); } catch { /* ignore */ }
	});

	onDestroy(() => {
		stopFollow();
	});

	async function load() {
		stopFollow();
		loading = true;
		try {
			const params: Record<string, unknown> = { unit: selectedUnit, lines };
			if (grepPattern.trim()) params.grep = grepPattern.trim();
			content = await client.call<string>('system.logs', params);
			loadError = null;
		} catch (e) {
			// The log pane shows engine text verbatim; only this client-made
			// "Error:" lead-in is UI copy, so it is derived (below) instead of
			// being baked into `content`.
			content = '';
			loadError = String(e);
		}
		loading = false;
	}

	function startFollow() {
		stopFollow();
		following = true;
		loadError = null;
		followLines = content ? content.split('\n') : [];

		const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
		const ws = new WebSocket(`${proto}//${location.host}/ws/system/logs`);
		followWs = ws;

		ws.onopen = () => {
			// Cookie auth — token is carried by the WS upgrade itself.
			ws.send(JSON.stringify({
				unit: selectedUnit,
				lines: content ? 0 : lines,
				grep: grepPattern.trim() || undefined,
			}));
		};

		ws.onmessage = async (e) => {
			try {
				const msg = JSON.parse(e.data);
				if (msg.type === 'line') {
					followLines = [...followLines, msg.data];
					// Keep max 5000 lines in memory
					if (followLines.length > 5000) {
						followLines = followLines.slice(-5000);
					}
					await tick();
					if (logEl) {
						logEl.scrollTop = logEl.scrollHeight;
					}
				} else if (msg.type === 'error') {
					followLines = [...followLines, `[error] ${msg.data}`];
				}
			} catch { /* ignore parse errors */ }
		};

		ws.onclose = () => {
			if (following) {
				following = false;
			}
		};
	}

	function stopFollow() {
		following = false;
		if (followWs) {
			followWs.close();
			followWs = null;
		}
		if (followLines.length > 0) {
			content = followLines.join('\n');
			followLines = [];
		}
	}

	function toggleFollow() {
		if (following) {
			stopFollow();
		} else {
			startFollow();
		}
	}

	// Displayed lines with client-side search highlighting
	const displayContent = $derived.by(() => {
		if (loadError) return i18n.t('logs.errorPrefix', { error: loadError });
		const raw = following ? followLines.join('\n') : content;
		if (!raw) return '';
		if (!searchQuery.trim()) return raw;
		return raw;
	});

	const matchCount = $derived.by(() => {
		if (!searchQuery.trim() || !displayContent) return 0;
		const q = searchQuery.toLowerCase();
		let count = 0;
		for (const line of displayContent.split('\n')) {
			if (line.toLowerCase().includes(q)) count++;
		}
		return count;
	});

	const filteredContent = $derived.by(() => {
		let out = displayContent;
		if (loadError) return out;
		if (searchQuery.trim() && out) {
			const q = searchQuery.toLowerCase();
			out = out.split('\n').filter((line) => line.toLowerCase().includes(q)).join('\n');
		}
		if (keywordFilter !== 'all' && out) {
			out = out.split('\n').filter((line) => keywordClassOf(line) === keywordFilter).join('\n');
		}
		return out;
	});
	const filteredOut = $derived(
		!loadError && displayContent.length > 0 && filteredContent.length === 0
	);
	const hasActiveFilter = $derived(!!searchQuery.trim() || keywordFilter !== 'all');

	function clearLogFilters() {
		searchQuery = '';
		keywordFilter = 'all';
	}
</script>
<PageHeader title={i18n.t('nav.logs')} subtitle={i18n.t('logs.subtitle')} />

<div class="mt-4 flex flex-wrap items-center gap-2">
	<select
		aria-label={i18n.t('logs.selectUnit')}
		bind:value={selectedUnit}
		onchange={() => { if (content || following) { stopFollow(); load(); } }}
		class="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
		disabled={following}
	>
		{#if units.length === 0}
			<option value="atnas-engine">atnas-engine</option>
		{/if}
		{#each units as unit}
			<option value={unit}>{unit}</option>
		{/each}
	</select>
	<select
		aria-label={i18n.t('logs.selectLines')}
		bind:value={lines}
		onchange={() => { if (content && !following) load(); }}
		class="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
		disabled={following}
	>
		<option value={50}>{i18n.t('logs.lineCount', { count: 50 })}</option>
		<option value={100}>{i18n.t('logs.lineCount', { count: 100 })}</option>
		<option value={200}>{i18n.t('logs.lineCount', { count: 200 })}</option>
		<option value={500}>{i18n.t('logs.lineCount', { count: 500 })}</option>
		<option value={1000}>{i18n.t('logs.lineCount', { count: 1000 })}</option>
	</select>
	<input
		type="text"
		bind:value={grepPattern}
		placeholder={i18n.t('logs.grepPlaceholder')}
		class="h-8 w-36 rounded-md border border-input bg-transparent px-2 text-sm font-mono"
		disabled={following}
		onkeydown={(e) => { if (e.key === 'Enter') load(); }}
	/>
	<Button size="sm" onclick={load} disabled={loading || following}>
		{loading ? i18n.t('logs.loading') : i18n.t('logs.load')}
	</Button>
	<Button
		size="sm"
		variant={following ? 'destructive' : 'secondary'}
		onclick={toggleFollow}
		disabled={loading}
	>
		{following ? i18n.t('logs.stop') : i18n.t('logs.follow')}
	</Button>
</div>

{#if content || following || loadError}
	<div class="mt-3 flex items-center gap-2">
		<Input
			type="text"
			bind:value={searchQuery}
			placeholder={i18n.t('logs.searchPlaceholder')}
			class="h-7 max-w-xs text-sm font-mono"
		/>
		{#if searchQuery.trim()}
			<span class="text-xs text-muted-foreground">
				{i18n.t(matchCount === 1 ? 'logs.matchOne' : 'logs.matchMany', { count: matchCount })}
			</span>
		{/if}
		<div class="ml-auto flex items-center gap-1" role="group" aria-label={i18n.t('logs.levelLabel')} title={i18n.t('logs.keywordFilterNote')}>
			{#each [['all', 'logs.levelAll'], ['err', 'logs.levelError'], ['warn', 'logs.levelWarn'], ['info', 'logs.levelInfo']] as const as [value, key]}
				<Button
					size="xs"
					variant={keywordFilter === value ? 'secondary' : 'ghost'}
					aria-pressed={keywordFilter === value}
					onclick={() => (keywordFilter = value as KeywordFilter)}>{i18n.t(key)}</Button
				>
			{/each}
		</div>
	</div>
	<p class="mt-1 text-xs text-muted-foreground">{i18n.t('logs.keywordFilterNote')}</p>

	{#if filteredOut}
		<div class="mt-2 rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground" role="status" data-logs-filtered-empty>
			<span>{i18n.t('logs.noMatch')}</span>
			{#if hasActiveFilter}
				<Button size="xs" variant="secondary" class="ml-2" onclick={clearLogFilters}>{i18n.t('logs.clearFilters')}</Button>
			{/if}
		</div>
	{:else}
		<pre
			bind:this={logEl}
			class="mt-2 max-h-[calc(100vh-260px)] overflow-auto rounded-lg bg-[#0f1117] p-3 text-xs text-success-foreground font-mono whitespace-pre-wrap"
		>{filteredContent}</pre>
	{/if}
{:else}
	<p class="mt-4 text-sm text-muted-foreground">{i18n.t('logs.empty')}</p>
{/if}
