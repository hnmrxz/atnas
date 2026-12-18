<script lang="ts">
	/**
	 * InstalledAppsPanel (v3.4 R163) — the "Installed apps" strip pinned above the
	 * catalogue in AppsView. Presentational only: it receives the already-filtered
	 * rows plus the small pieces of filter state and reports intent back to
	 * AppsView, which remains the single owner of the apps list, the search view
	 * state, the state filter and the drawer/RPC side effects.
	 */
	import { Lock } from '@lucide/svelte';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import AppIcon from '$lib/components/AppIcon.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { formatBytes, formatFixed } from '$lib/format';

	type InstalledState = 'all' | 'running' | 'stopped';

	let {
		strip,
		stripRows,
		countsAll,
		countsRunning,
		countsStopped,
		installedState,
		search,
		appStats,
		lockedFsByApp,
		cardId,
		onstate,
		onsearch,
		onopen
	}: {
		strip: { total: number };
		countsAll: number;
		countsRunning: number;
		countsStopped: number;
		stripRows: any[];
		installedState: InstalledState;
		search: string;
		appStats: Record<string, any>;
		lockedFsByApp: ReadonlyMap<string, string>;
		cardId: (name: string) => string;
		onstate: (state: InstalledState) => void;
		onsearch: (value: string) => void;
		onopen: (name: string) => void;
	} = $props();
</script>

<!-- Installed apps, pinned above the catalogue: what you HAVE first. -->
<section class="mb-6" aria-labelledby="installed-heading">
	<div class="mb-2 flex items-center justify-between gap-3">
		<h3 id="installed-heading" class="text-[0.9375rem] font-semibold tracking-tight">{i18n.t('apps.installedApps')}</h3>
		{#if strip.total > 0}
			<span class="meta">
				{i18n.t('apps.installedCount', { count: strip.total })}
			</span>
		{/if}
	</div>
	{#if strip.total > 0}
		<div class="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={i18n.t('apps.installedStateLabel')}>
			<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'all'} onclick={() => onstate('all')}>{i18n.t('apps.installedStateAll')} ({countsAll})</Button>
			<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'running'} onclick={() => onstate('running')}>{i18n.t('apps.installedStateRunning')} ({countsRunning})</Button>
			<Button size="xs" variant="ghost" class="seg-item" aria-pressed={installedState === 'stopped'} onclick={() => onstate('stopped')}>{i18n.t('apps.installedStateStopped')} ({countsStopped})</Button>
		</div>
	{/if}
	{#if strip.total === 0}
		<EmptyState title={i18n.t('apps.noAppsInstalled')} body={i18n.t('apps.installedHint')} />
	{:else if stripRows.length === 0}
		<div class="flex items-center gap-2 rounded-md border border-border px-4 py-3">
			<p class="flex-1 text-sm text-muted-foreground">{search.trim() ? i18n.t('apps.searchNoMatch', { query: search.trim() }) : i18n.t('apps.installedStateEmpty')}</p>
			<Button size="xs" variant="outline" onclick={() => { onsearch(''); onstate('all'); }}>{i18n.t('apps.installedStateAll')}</Button>
		</div>
	{:else}
		<ul class="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
			{#each stripRows as app (app.name)}
				{@const stats = appStats[app.name]}
				{@const lockedFs = lockedFsByApp.get(app.name)}
				<li class="min-w-0" id={cardId(app.name)}>
					<Button
						variant="ghost"
						class="surface h-auto w-full flex-col items-stretch gap-2 whitespace-normal px-3 py-2.5 text-left hover:bg-accent/40"
						onclick={() => onopen(app.name)}
					>
						<span class="flex items-center gap-2">
							<AppIcon {app} size={28} />
							<span class="min-w-0 flex-1 truncate text-sm font-semibold">{app.name}</span>
							<Badge variant={app.status === 'running' ? 'default' : 'secondary'}>{app.status}</Badge>
						</span>
						<span class="flex flex-wrap items-center gap-1">
							<Badge variant="outline">{app.kind}</Badge>
							{#if app.unsafe_mode}
								<Badge class="border-warning/40 bg-warning/15 text-warning-foreground" variant="outline">
									{i18n.t('apps.unsafeBadge')}
								</Badge>
							{/if}
							{#if lockedFs}
								<Badge class="border-warning/40 bg-warning/15 text-warning-foreground" variant="outline">
									<Lock size={10} aria-hidden="true" />
									{i18n.t('apps.onFs', { fs: lockedFs })}
								</Badge>
							{/if}
						</span>
						<span class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
							<span class="font-mono">
								{#if stats}
									CPU {formatFixed(stats.cpu_percent, 1)}% · {formatBytes(stats.memory_bytes)}
								{:else}
									CPU —
								{/if}
							</span>
							<span class="min-w-0 truncate font-mono" title={app.image}>{app.image}</span>
						</span>
					</Button>
				</li>
			{/each}
		</ul>
	{/if}
</section>
