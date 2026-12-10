<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Check, File, FileText, Film, FolderOpen, Image, Music, SquareCheck } from '@lucide/svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { fileCategory, formatSize, type FileEntry } from '$lib/files-view';
	import {
		nextImageStage,
		thumbnailFromContentUrl,
		tileImageSource,
		THUMBNAIL_SIZE,
		type TileImageStage
	} from '$lib/thumbnails';

	// Grid view for the Files page (UI-BENCHMARK #7).
	//
	// Every tile is a real `Button` that opens the entry, with a separate
	// focusable selection toggle as a sibling (not nested — one button inside
	// another is invalid HTML). That mirrors the list view's two tab stops per
	// row: the select checkbox, then the name.
	//
	// Images are thumbnailed by the engine: the page's authenticated content URL
	// is turned into the engine's thumbnail route (see `$lib/thumbnails.ts`), so
	// a tile downloads a few kilobytes instead of the original. If that fails —
	// an expired session, a deleted file, a format the engine will not decode, or
	// an older engine without the route — the tile retries the original bytes
	// once and only then falls back to the type icon. `loading="lazy"` keeps
	// off-screen tiles from asking at all.
	//
	// Drag-to-move is not reimplemented here: the page owns those handlers and
	// passes them in, so a grid tile behaves exactly like a list row.

	interface Props {
		entries: FileEntry[];
		selected: ReadonlySet<string>;
		/** False at `/fs` root, matching the list's hidden checkbox column. */
		selectable: boolean;
		/** Every listed entry is selected (drives the select-all toggle state). */
		allSelected: boolean;
		/** Toggles the whole visible selection, same as the list header checkbox. */
		onToggleSelectAll: () => void;
		/** Where the page allows a drag-to-move (not snapshots / external drives). */
		canMove: boolean;
		/** Folder currently highlighted as a move target. */
		folderDropTarget: string | null;
		/** Builds a thumbnail/content URL for an entry. */
		contentUrl: (entry: FileEntry) => string;
		onOpen: (entry: FileEntry) => void;
		onToggleSelected: (name: string) => void;
		/**
		 * Right-click (and its keyboard equivalents, see `onMenuKey`) on a tile.
		 * The page owns the menu; the tile only reports which entry it was on, so
		 * the grid never grows a second action vocabulary next to the list's.
		 * Optional: the grid renders without a menu where no page supplies one.
		 */
		onContextMenu?: (event: MouseEvent, entry: FileEntry) => void;
		/** ContextMenu key / Shift+F10 on a focused tile. */
		onMenuKey?: (event: KeyboardEvent, entry: FileEntry) => void;
		onDragStart: (event: DragEvent, entry: FileEntry) => void;
		onDragEnd: () => void;
		onDragOver: (event: DragEvent, entry: FileEntry) => void;
		onDragLeave: (event: DragEvent, entry: FileEntry) => void;
		onDrop: (event: DragEvent, entry: FileEntry) => void;
	}

	let {
		entries,
		selected,
		selectable,
		allSelected,
		onToggleSelectAll,
		canMove,
		folderDropTarget,
		contentUrl,
		onOpen,
		onToggleSelected,
		onContextMenu,
		onMenuKey,
		onDragStart,
		onDragEnd,
		onDragOver,
		onDragLeave,
		onDrop
	}: Props = $props();

	// A thumbnail can fail for reasons unrelated to the listing (permission,
	// deleted since the browse, a file the engine will not decode, an engine
	// without the route). Each tile walks thumbnail → original → type icon, once.
	// The page keys this component on the directory, so a navigation starts clean.
	let stages = $state<Record<string, TileImageStage>>({});

	function stageFor(name: string, hasThumbnail: boolean): TileImageStage {
		return stages[name] ?? (hasThumbnail ? 'thumbnail' : 'original');
	}

	function advance(name: string, hasThumbnail: boolean) {
		stages = { ...stages, [name]: nextImageStage(stageFor(name, hasThumbnail)) };
	}
</script>

<div>
	{#if selectable}
		<!-- The list keeps select-all in its table header; the grid has no header,
		     so the same toggle sits above the tiles. `aria-pressed` mirrors the
		     list's checkbox state (partly selected reads as not pressed). -->
		<div class="mb-2 flex items-center justify-end">
			<Button
				variant="ghost"
				size="sm"
				aria-pressed={allSelected}
				aria-label={i18n.t('files.selectAll')}
				onclick={onToggleSelectAll}>
				<SquareCheck class="size-3.5" />
				{i18n.t('files.selectAll')}
			</Button>
		</div>
	{/if}
	<ul
		class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6"
		aria-label={i18n.t('files.grid.label')}>
		{#each entries as entry (entry.name)}
			{@const cat = fileCategory(entry.name)}
			{@const isSelected = selected.has(entry.name)}
			{@const thumbnail =
				cat === 'image'
					? thumbnailFromContentUrl(contentUrl(entry), THUMBNAIL_SIZE, entry.modified)
					: null}
			{@const stage = stageFor(entry.name, thumbnail !== null)}
			{@const src = tileImageSource(stage, thumbnail, contentUrl(entry))}
			<li class="relative min-w-0">
				{#if selectable}
					<!-- Selection is a toggle button rather than a native checkbox so
					     it adds no undecorated native form control to the ratchet, and
					     so the whole tile can stay one large tap target. `aria-pressed`
					     carries the checkbox semantics to assistive tech. -->
					<Button
						variant={isSelected ? 'default' : 'outline'}
						size="icon-sm"
						class="absolute left-1.5 top-1.5 z-10 bg-background/80 shadow-sm backdrop-blur-sm hover:bg-accent"
						aria-pressed={isSelected}
						aria-label={i18n.t('files.selectEntry', { name: entry.name })}
						onclick={() => onToggleSelected(entry.name)}>
						{#if isSelected}<Check class="size-3" />{/if}
					</Button>
				{/if}
				<Button
					variant="ghost"
					class="files-grid-tile h-auto w-full flex-col items-stretch justify-start gap-0 rounded-lg border border-border p-0 text-left font-normal whitespace-normal {isSelected ? 'border-primary bg-primary/5' : ''}"
					title={entry.name}
					aria-label={i18n.t('files.openEntryAria', { name: entry.name })}
					draggable={canMove}
					onclick={() => onOpen(entry)}
					oncontextmenu={(event) => onContextMenu?.(event, entry)}
					onkeydown={(event) => onMenuKey?.(event, entry)}
					ondragstart={(event) => onDragStart(event, entry)}
					ondragend={onDragEnd}
					ondragover={(event) => onDragOver(event, entry)}
					ondragleave={(event) => onDragLeave(event, entry)}
					ondrop={(event) => onDrop(event, entry)}>
					<span
						class="flex aspect-square w-full items-center justify-center overflow-hidden rounded-t-lg bg-muted/30">
						{#if cat === 'image' && src !== null}
							<img
								{src}
								alt=""
								loading="lazy"
								decoding="async"
								class="h-full w-full object-cover"
								onerror={() => advance(entry.name, thumbnail !== null)} />
						{:else if entry.is_dir}
							<FolderOpen class="size-8 text-primary" />
						{:else if cat === 'image'}
							<Image class="size-8 text-muted-foreground" />
						{:else if cat === 'video'}
							<Film class="size-8 text-muted-foreground" />
						{:else if cat === 'audio'}
							<Music class="size-8 text-muted-foreground" />
						{:else if cat === 'pdf' || cat === 'text'}
							<FileText class="size-8 text-muted-foreground" />
						{:else}
							<File class="size-8 text-muted-foreground" />
						{/if}
					</span>
					<span class="w-full min-w-0 truncate px-2 pt-1.5 text-xs font-medium">{entry.name}</span>
					<span class="w-full min-w-0 truncate px-2 pb-1.5 text-xs text-muted-foreground">
						{entry.is_dir ? i18n.t('files.grid.folder') : formatSize(entry.size)}
					</span>
				</Button>
				{#if folderDropTarget === entry.name}
					<!-- `pointer-events-none` is load-bearing: this overlay sits on top
					     of the tile while dragging, and must not intercept the drop. -->
					<span
						class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-primary bg-primary/10 p-2 text-center text-xs font-medium text-primary">
						{i18n.t('files.drop.moveHere', { folder: entry.name })}
					</span>
				{/if}
			</li>
		{/each}
		</ul>
</div>
