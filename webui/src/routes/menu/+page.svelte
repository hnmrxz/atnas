<script lang="ts">
	import { getContext, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { ChevronLeft, ChevronRight, Search } from '@lucide/svelte';
	import {
		flattenNavigation,
		isNavGroup,
		NAVIGATION_CONTEXT,
		navGroupLabel,
		navLabel,
		resolveNavigation,
		searchNavigation,
		type NavigationContext,
		type NavGroup
	} from '$lib/navigation';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import DomainGlyph from '$lib/components/DomainGlyph.svelte';
	import PageHeader from '$lib/components/ui/page-header.svelte';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import { appTileStyle } from '$lib/desktop-tones';

	const navigationContext = getContext<NavigationContext>(NAVIGATION_CONTEXT);
	let query = $state('');
	let launcherElement = $state<HTMLElement>();
	let backButton = $state<HTMLButtonElement>();

	let entries = $derived(resolveNavigation(navigationContext));
	let selectedGroupId = $derived(page.url.searchParams.get('group'));
	let selectedGroup = $derived.by((): NavGroup | null => {
		const match = entries.find((entry) => isNavGroup(entry) && entry.id === selectedGroupId);
		return match && isNavGroup(match) ? match : null;
	});
	let matches = $derived(searchNavigation(entries, query));
	let searchItems = $derived(flattenNavigation(entries).filter((entry) => matches.has(entry.href)));
	let isSearching = $derived(query.trim().length > 0);

	async function openGroup(id: string) {
		query = '';
		await goto(`/menu?group=${encodeURIComponent(id)}`, { reset: false });
		await tick();
		backButton?.focus();
	}

	async function closeGroup() {
		const id = selectedGroupId;
		await goto('/menu', { reset: false });
		await tick();
		if (id) launcherElement?.querySelector<HTMLButtonElement>(`[data-launcher-group="${id}"]`)?.focus();
	}

	// v3 (R74): the launcher cards carry the same macOS-style coloured app tiles
	// as the Dock / Control Panel instead of the v2 archive tone pastels.
	const GROUP_TILES: Record<string, string> = {
		'files-media': 'linear-gradient(135deg, #FFD60A, #FF9F0A)',
		storage: 'linear-gradient(135deg, #30D158, #0A8F5A)',
		protection: 'linear-gradient(135deg, #5AC8FA, #32ADE6)',
		apps: 'linear-gradient(135deg, #BF5AF2, #7B3FE4)',
		network: 'linear-gradient(135deg, #64D2FF, #0A84FF)',
		compute: 'linear-gradient(135deg, #5E5CE6, #3634D8)',
		monitor: 'linear-gradient(135deg, #8E8E93, #48484A)',
		system: 'linear-gradient(135deg, #FF6961, #FF3B30)'
	};

	function tileStyleFor(id: string): string {
		const gradient = GROUP_TILES[id];
		if (gradient) return `background-image: ${gradient}`;
		if (id === 'control-panel') return 'background-image: linear-gradient(135deg, #FF9F0A, #FF3B30)';
		return appTileStyle(id);
	}
</script>

<!--
	v3.3 (R138): the Launcher moved onto the ONE design system — PageHeader
	(title/subtitle/search action), EmptyState for "no match", tokens for surface
	and elevation, no hand-written hero, no blue-500, no sub-12px text. The
	interaction model is unchanged: tiles open groups in place (data-launcher-group
	/ ?group=), the back button restores focus, and search keeps its own clear.
-->
<div bind:this={launcherElement} class="mx-auto max-w-7xl" data-launcher-page>
	<PageHeader title={i18n.t('menu.title')} subtitle={i18n.t('menu.subtitle')}>
		{#snippet actions()}
			<label class="relative block w-full sm:w-72">
				<span class="sr-only">{i18n.t('menu.searchAria')}</span>
				<Search size={16} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
				<input
					type="search"
					bind:value={query}
					placeholder={i18n.t('menu.searchPlaceholder')}
					class="h-9 w-full rounded-[var(--radius-control)] border border-border bg-background/80 pl-9 pr-3 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
				/>
			</label>
		{/snippet}
	</PageHeader>

	{#if isSearching}
		<div class="mb-3 flex flex-wrap items-center justify-between gap-2">
			<div>
				<h2 class="text-base font-semibold">{i18n.t('menu.searchResults')}</h2>
				<p class="text-xs text-muted-foreground">
					{searchItems.length === 1
						? i18n.t('menu.pagesMatchedOne')
						: i18n.t('menu.pagesMatchedMany', { count: searchItems.length })}
				</p>
			</div>
			<button
				type="button"
				onclick={() => (query = '')}
				class="rounded-[var(--radius-control)] px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">{i18n.t('menu.clearSearch')}</button
			>
		</div>
		{#if searchItems.length > 0}
			<div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
				{#each searchItems as entry, i (entry.id)}
					<a
						href={entry.href}
						class="group flex items-center gap-3 rounded-[var(--radius-surface)] border border-border bg-card p-3 no-underline shadow-[var(--raised-shadow)] transition-colors hover:border-ring/60 hover:bg-accent/40"
					>
						<span
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
							style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={20} /></span
						>
						<span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{navLabel(entry)}</span>
						<ChevronRight size={15} class="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
					</a>
				{/each}
			</div>
		{:else}
			<EmptyState title={i18n.t('menu.noMatch', { query: query.trim() })} />
		{/if}
	{:else if selectedGroup}
		<div class="mb-4 flex items-center gap-3">
			<button
				bind:this={backButton}
				type="button"
				onclick={closeGroup}
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-card text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground"
				aria-label={i18n.t('menu.backAria')}
			>
				<ChevronLeft size={19} />
			</button>
			<span
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
				style={tileStyleFor(selectedGroup.id)}><DomainGlyph id={selectedGroup.id} size={21} /></span
			>
			<div class="min-w-0">
				<h2 class="truncate text-lg font-semibold">{navGroupLabel(selectedGroup)}</h2>
				<p class="text-xs text-muted-foreground">
					{selectedGroup.children.length === 1
						? i18n.t('menu.availablePagesOne')
						: i18n.t('menu.availablePagesMany', { count: selectedGroup.children.length })}
				</p>
			</div>
		</div>
		<div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
			{#each selectedGroup.children as child, i (child.id)}
				<a
					href={child.href}
					class="group flex items-center gap-3 rounded-[var(--radius-surface)] border border-border bg-card p-3 no-underline shadow-[var(--raised-shadow)] transition-colors hover:border-ring/60 hover:bg-accent/40"
				>
					<span
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
						style={tileStyleFor(child.id)}><DomainGlyph id={child.id} size={20} /></span
					>
					<span class="min-w-0 flex-1">
						<span class="block truncate text-sm font-medium text-foreground">{navLabel(child)}</span>
						<span class="mt-0.5 block truncate text-xs text-muted-foreground">{i18n.t('menu.open', { label: navLabel(child) })}</span>
					</span>
					<ChevronRight size={15} class="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
				</a>
			{/each}
		</div>
	{:else}
		<div class="mb-3">
			<h2 class="text-base font-semibold">{i18n.t('menu.categories')}</h2>
			<p class="text-xs text-muted-foreground">{i18n.t('menu.categoriesHelp')}</p>
		</div>
		<div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
			{#each entries as entry, i (entry.id)}
				{#if isNavGroup(entry)}
					<button
						type="button"
						onclick={() => openGroup(entry.id)}
						data-launcher-group={entry.id}
						class="group flex items-center gap-3 rounded-[var(--radius-surface)] border border-border bg-card p-3 text-left shadow-[var(--raised-shadow)] transition-colors hover:border-ring/60 hover:bg-accent/40"
					>
						<span
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
							style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={20} /></span
						>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium text-foreground">{navGroupLabel(entry)}</span>
							<span class="mt-0.5 block truncate text-xs text-muted-foreground">
								{entry.children.length === 1 ? i18n.t('menu.pagesOne') : i18n.t('menu.pagesMany', { count: entry.children.length })}
							</span>
						</span>
						<ChevronRight size={15} class="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
					</button>
				{:else}
					<a
						href={entry.href}
						class="group flex items-center gap-3 rounded-[var(--radius-surface)] border border-border bg-card p-3 no-underline shadow-[var(--raised-shadow)] transition-colors hover:border-ring/60 hover:bg-accent/40"
					>
						<span
							class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]"
							style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={20} /></span
						>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium text-foreground">{navLabel(entry)}</span>
							<span class="mt-0.5 block truncate text-xs text-muted-foreground">{i18n.t('menu.openPage')}</span>
						</span>
						<ChevronRight size={15} class="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
					</a>
				{/if}
			{/each}
		</div>
	{/if}
</div>
