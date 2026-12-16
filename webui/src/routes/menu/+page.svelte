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
import { appTileStyle } from '$lib/desktop-tones';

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

<div bind:this={launcherElement} class="mx-auto max-w-7xl">
	<section class="relative mb-6 overflow-hidden rounded-2xl border border-border bg-card px-5 py-6 sm:px-7 sm:py-8">
		<div class="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(10,132,255,0.10),transparent_45%)]"></div>
		<div class="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
			<div>
				<p class="mb-2 font-mono text-xs uppercase tracking-[0.28em] text-primary">{i18n.t('menu.kicker')}</p>
				<h1 class="text-2xl font-semibold tracking-tight sm:text-3xl">{i18n.t('menu.title')}</h1>
				<p class="mt-2 max-w-2xl text-sm text-muted-foreground">{i18n.t('menu.subtitle')}</p>
			</div>
			<label class="relative block w-full lg:max-w-sm">
				<span class="sr-only">{i18n.t('menu.searchAria')}</span>
				<Search size={17} class="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
				<input
					type="search"
					bind:value={query}
					placeholder={i18n.t('menu.searchPlaceholder')}
					class="h-11 w-full rounded-xl border border-border bg-background/80 pl-10 pr-4 text-sm outline-none transition focus:border-ring focus:ring-2 focus:ring-ring/30"
				/>
			</label>
		</div>
	</section>

	{#if isSearching}
		<div class="mb-4 flex items-center justify-between">
			<div>
				<h2 class="text-lg font-semibold">{i18n.t('menu.searchResults')}</h2>
				<p class="text-xs text-muted-foreground">{searchItems.length === 1 ? i18n.t('menu.pagesMatchedOne') : i18n.t('menu.pagesMatchedMany', { count: searchItems.length })}</p>
			</div>
			<button onclick={() => { query = ''; }} class="rounded-md px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">{i18n.t('menu.clearSearch')}</button>
		</div>
		{#if searchItems.length > 0}
			<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
				{#each searchItems as entry, i (entry.id)}
					<a href={entry.href} class="group flex min-h-32 flex-col justify-between rounded-xl border border-border bg-card p-4 no-underline transition-all hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-[0_10px_24px_rgba(0,0,0,0.12)]">
						<span class="flex h-11 w-11 items-center justify-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-transform group-hover:scale-105" style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={23} /></span>
						<span class="mt-5 flex items-center justify-between gap-3">
							<span class="font-medium text-foreground">{navLabel(entry)}</span>
							<ChevronRight size={15} class="text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
						</span>
					</a>
				{/each}
			</div>
		{:else}
			<div class="rounded-xl border border-dashed border-border px-6 py-12 text-center text-sm text-muted-foreground">{i18n.t('menu.noMatch', { query: query.trim() })}</div>
		{/if}
	{:else if selectedGroup}
		<div class="mb-5 flex items-center gap-3">
			<button
				bind:this={backButton}
				onclick={closeGroup}
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground"
				aria-label={i18n.t('menu.backAria')}
			>
				<ChevronLeft size={19} />
			</button>
			<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" style={tileStyleFor(selectedGroup.id)}><DomainGlyph id={selectedGroup.id} size={21} /></span>
			<div>
				<h2 class="text-xl font-semibold">{navGroupLabel(selectedGroup)}</h2>
				<p class="text-xs text-muted-foreground">{selectedGroup.children.length === 1 ? i18n.t('menu.availablePagesOne') : i18n.t('menu.availablePagesMany', { count: selectedGroup.children.length })}</p>
			</div>
		</div>
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
			{#each selectedGroup.children as child, i (child.id)}
				<a href={child.href} class="group flex min-h-40 flex-col justify-between rounded-xl border border-border bg-card p-5 no-underline transition-all hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-[0_10px_24px_rgba(0,0,0,0.12)]">
					<span class="flex h-12 w-12 items-center justify-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-transform group-hover:scale-105" style={tileStyleFor(child.id)}><DomainGlyph id={child.id} size={25} /></span>
					<span class="mt-7 flex items-end justify-between gap-3">
						<span>
							<span class="block text-base font-semibold text-foreground">{navLabel(child)}</span>
							<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('menu.open', { label: navLabel(child) })}</span>
						</span>
						<ChevronRight size={17} class="mb-0.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
					</span>
				</a>
			{/each}
		</div>
	{:else}
		<div class="mb-4">
			<h2 class="text-lg font-semibold">{i18n.t('menu.categories')}</h2>
			<p class="text-xs text-muted-foreground">{i18n.t('menu.categoriesHelp')}</p>
		</div>
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
			{#each entries as entry, i (entry.id)}
				{#if isNavGroup(entry)}
					<button
						onclick={() => openGroup(entry.id)}
						data-launcher-group={entry.id}
						class="group relative flex min-h-44 flex-col justify-between overflow-hidden rounded-xl border border-border bg-card p-5 text-left transition-all hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-[0_10px_24px_rgba(0,0,0,0.12)]"
					>
						<span class="absolute inset-y-0 left-0 w-0.5 bg-primary/40 opacity-0 transition-opacity group-hover:opacity-100"></span>
						<span class="flex h-12 w-12 items-center justify-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-transform group-hover:scale-105" style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={25} /></span>
						<span class="mt-7 flex w-full items-end justify-between gap-3">
							<span>
								<span class="block text-base font-semibold text-foreground">{navGroupLabel(entry)}</span>
								<span class="mt-1 block text-xs text-muted-foreground">{entry.children.length === 1 ? i18n.t('menu.pagesOne') : i18n.t('menu.pagesMany', { count: entry.children.length })}</span>
							</span>
							<ChevronRight size={17} class="mb-0.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
						</span>
					</button>
				{:else}
					<a href={entry.href} class="group relative flex min-h-44 flex-col justify-between overflow-hidden rounded-xl border border-border bg-card p-5 no-underline transition-all hover:-translate-y-0.5 hover:border-ring/60 hover:shadow-[0_10px_24px_rgba(0,0,0,0.12)]">
						<span class="absolute inset-y-0 left-0 w-0.5 bg-primary/40 opacity-0 transition-opacity group-hover:opacity-100"></span>
						<span class="flex h-12 w-12 items-center justify-center rounded-xl text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-transform group-hover:scale-105" style={tileStyleFor(entry.id)}><DomainGlyph id={entry.id} size={25} /></span>
						<span class="mt-7 flex items-end justify-between gap-3">
							<span>
								<span class="block text-base font-semibold text-foreground">{navLabel(entry)}</span>
								<span class="mt-1 block text-xs text-muted-foreground">{i18n.t('menu.openPage')}</span>
							</span>
							<ChevronRight size={17} class="mb-0.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
						</span>
					</a>
				{/if}
			{/each}
		</div>
	{/if}
</div>
