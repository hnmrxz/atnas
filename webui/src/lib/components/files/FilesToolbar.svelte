<script lang="ts">
	/**
	 * FilesToolbar (v3.4 R164) — the Files page toolbar: breadcrumb navigation,
	 * list/grid toggle, Up / Trash / Upload / New Folder / Show-hidden actions,
	 * the name-search row and the search status banners.
	 *
	 * Presentational only: FilesView remains the single owner of the directory
	 * listing, breadcrumb derivation, search scheduling, upload/trash/new-folder
	 * flows and every RPC. The toolbar reads the state it is given and reports
	 * user intent through the callbacks.
	 */
	import { ArrowUp, ChevronRight, CircleAlert, FolderPlus, LayoutGrid, ListIcon, Loader2, Search, Trash2, Upload, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		breadcrumbNav,
		view,
		toolbar,
		searching,
		searchBusy,
		searchError,
		uploading,
		inExternal,
		searchTruncated,
		searchScanned,
		visibleCount,
		onbrowse,
		onviewmode,
		onup,
		ontrash,
		onupload,
		onnewfolder,
		onshowhidden,
		onsearchinput,
		onclearsearch
	}: {
		breadcrumbNav: { visible: { label: string; path: string }[]; collapsedCount: number };
		view: { viewMode: 'list' | 'grid'; searchQuery: string; showHidden: boolean };
		toolbar: { up?: boolean; upload?: boolean; newFolder?: boolean; showHidden?: boolean };
		searching: boolean;
		searchBusy: boolean;
		searchError: string;
		uploading: boolean;
		inExternal: boolean;
		searchTruncated: boolean;
		searchScanned: number;
		visibleCount: number;
		onbrowse: (path: string) => void;
		onviewmode: (mode: 'list' | 'grid') => void;
		onup: () => void;
		ontrash: () => void;
		onupload: () => void;
		onnewfolder: () => void;
		onshowhidden: (value: boolean) => void;
		onsearchinput: (event: Event) => void;
		onclearsearch: () => void;
	} = $props();
</script>

<div class="mb-4 flex items-center justify-between gap-2 sm:gap-4">
	<nav class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-sm" aria-label={i18n.t('files.breadcrumbs')}>
		<!-- v2: the root stays monospaced because it is a mount path (`/fs`), not a
		name; every segment after it is a directory NAME and is set in the UI
		face. The last segment is the current location and carries the weight. -->
		<button class="shrink-0 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground" onclick={() => onbrowse('')}>
			/fs
		</button>
		{#if breadcrumbNav.collapsedCount > 0}
			<!-- Truncation, not scrolling: the hidden ancestors are one Up press
			away, and the current directory always stays visible. -->
			<ChevronRight class="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />
			<span class="shrink-0 text-muted-foreground" aria-hidden="true">…</span>
			<span class="sr-only">{i18n.t('files.breadcrumbsHidden', { count: breadcrumbNav.collapsedCount })}</span>
		{/if}
		{#each breadcrumbNav.visible as crumb, index (crumb.path)}
			<ChevronRight class="size-3 shrink-0 text-muted-foreground/60" aria-hidden="true" />
			<button
				class="min-w-0 truncate transition-colors {index === breadcrumbNav.visible.length - 1 ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}"
				title={crumb.label}
				onclick={() => onbrowse(crumb.path)}>
				{crumb.label}
			</button>
		{/each}
	</nav>
	<div class="flex shrink-0 items-center gap-2">
		<!-- List / grid toggle. `aria-pressed` makes each button a real toggle
		control in the accessibility tree; the text label is dropped on the
		narrowest screens to keep the row from overflowing, but the
		aria-label always names the target view. -->
		<div
			class="flex items-center rounded-md border border-border bg-card p-0.5"
			role="group"
			aria-label={i18n.t('files.view.label')}>
			<Button
				variant={view.viewMode === 'list' ? 'secondary' : 'ghost'}
				size="sm"
				class="gap-1 px-1.5"
				aria-pressed={view.viewMode === 'list'}
				aria-label={i18n.t('files.view.listAria')}
				onclick={() => onviewmode('list')}>
				<ListIcon class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.view.list')}</span>
			</Button>
			<Button
				variant={view.viewMode === 'grid' ? 'secondary' : 'ghost'}
				size="sm"
				class="gap-1 px-1.5"
				aria-pressed={view.viewMode === 'grid'}
				aria-label={i18n.t('files.view.gridAria')}
				onclick={() => onviewmode('grid')}>
				<LayoutGrid class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.view.grid')}</span>
			</Button>
		</div>
		{#if toolbar.up}
			<Button variant="outline" size="sm" onclick={onup}>
				<ArrowUp size={14} class="mr-1" /> {i18n.t('files.up')}
			</Button>
		{/if}
		<!-- The recycle bin is a page-level view, not a folder: it is reachable
		from anywhere, including the top level where deletions land in one
		bin per filesystem. External drives are read-only (nothing is ever
		deleted into a bin there), so the entry point is not offered. -->
		{#if !inExternal}
			<Button
				variant="outline"
				size="sm"
				class="gap-1"
				aria-label={i18n.t('files.trash.open')}
				title={i18n.t('files.trash.open')}
				onclick={ontrash}>
				<Trash2 class="size-3.5" />
				<span class="hidden sm:inline">{i18n.t('files.trash.open')}</span>
			</Button>
		{/if}
		{#if toolbar.upload}
			<Button size="sm" onclick={onupload} disabled={uploading}>
				<Upload size={14} class="mr-1" /> {i18n.t('files.upload')}
			</Button>
			<span class="hidden text-xs text-muted-foreground lg:inline">{i18n.t('files.drop.hint')}</span>
		{/if}
		{#if toolbar.newFolder}
			<!-- `data-files-new-folder` is the acceptance gate's preferred hook
			(smoke-desktop A8); the visible label stays the fallback. -->
			<Button variant="outline" size="sm" data-files-new-folder onclick={onnewfolder}>
				<FolderPlus size={14} class="mr-1" /> {i18n.t('files.newFolder')}
			</Button>
		{/if}
		{#if toolbar.showHidden}
			<label class="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
				<input type="checkbox" checked={view.showHidden} onchange={(event) => onshowhidden((event.currentTarget as HTMLInputElement).checked)} class="h-3.5 w-3.5" />
				{i18n.t('files.showHidden')}
			</label>
		{/if}
	</div>
</div>

<!-- Name search. It gets its own row rather than a slot in the toolbar: the
toolbar is already at its 375px budget, and a search that replaces the
listing needs room for its own status line. -->
<div class="mb-4 flex flex-wrap items-center gap-2">
	<div class="relative min-w-0 flex-1 sm:max-w-md">
		<Search size={14} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
		<Input
			value={view.searchQuery}
			class="pl-8"
			type="search"
			autocomplete="off"
			spellcheck="false"
			aria-label={i18n.t('files.search.label')}
			placeholder={i18n.t('files.search.placeholder')}
			oninput={onsearchinput}
			onkeydown={(event) => { if (event.key === 'Escape') onclearsearch(); }} />
	</div>
	{#if searching}
		<Button variant="ghost" size="sm" class="gap-1" onclick={onclearsearch}>
			<X class="size-3.5" /> {i18n.t('files.search.clear')}
		</Button>
	{/if}
	{#if searchBusy}
		<span class="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
			<Loader2 size={13} class="animate-spin" /> {i18n.t('files.search.busy')}
		</span>
	{:else if searching && !searchError}
		<span class="text-xs text-muted-foreground" role="status">
			{visibleCount === 1
				? i18n.t('files.search.resultsOne')
				: i18n.t('files.search.resultsMany', { count: visibleCount })}
		</span>
	{/if}
</div>

{#if searching && searchTruncated}
	<div class="mb-4 flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" role="status">
		<CircleAlert size={14} class="mt-0.5 shrink-0" />
		<span>{i18n.t('files.search.truncated', { count: visibleCount, scanned: searchScanned })}</span>
	</div>
{/if}

{#if searching && searchError}
	<div class="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-foreground" role="alert">
		{searchError}
	</div>
{/if}
