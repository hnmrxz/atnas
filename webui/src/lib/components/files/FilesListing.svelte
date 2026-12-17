<script lang="ts">
	/**
	 * FilesListing (v3.4 R179-work) — the presentational list/grid surface of
	 * FilesView, including the drag-and-drop drop target overlay and the
	 * empty/loading states. All selection, keyboard, DND, navigation, preview,
	 * clipboard, share, permission, rename and delete behaviour remains owned
	 * by FilesView and arrives through props/callbacks.
	 */
	import { Button } from '$lib/components/ui/button';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import SortTh from '$lib/components/SortTh.svelte';
	import FilesGrid from '$lib/components/FilesGrid.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { FileEntry } from '$lib/files-view';
	import {
		FolderOpen,
		Upload,
		SearchX,
		Image,
		Film,
		Music,
		FileText,
		File,
		Loader2,
		Calculator,
		Download,
		PackageOpen,
		Share2,
		ShieldCheck,
		Pencil,
		Copy,
		FolderInput,
		Trash2
	} from '@lucide/svelte';

	type ListEntry = FileEntry & { path?: string };
	type SortKey = 'name' | 'size' | 'modified';

	let {
		view,
		loading,
		entries,
		searching,
		dropZoneVisible,
		isRoot,
		inExternal,
		inSnapshot,
		canMoveEntries,
		canCreateGuestShares,
		folderDropTarget,
		folderSizes,
		listHost = $bindable<HTMLTableElement | null>(null),
		gridHost = $bindable<HTMLElement | null>(null),
		rowTabIndex,
		fileCategory,
		isPreviewable,
		entryFolder,
		contentUrl,
		isZipArchive,
		formatSize,
		formatDate,
		onListDragOver,
		onListDragLeave,
		onListDrop,
		onClearSearch,
		onGotoFilesystems,
		onToggleSelectAll,
		onToggleSort,
		onIsSelected,
		onRowFocus,
		onRowClick,
		onRowContextMenu,
		onRowKeydown,
		onRowMenuKey,
		onRowDragStart,
		onResetDragState,
		onRowDragOver,
		onRowDragLeave,
		onRowDrop,
		onNavigate,
		onOpenPreview,
		onCalcFolderSize,
		onExtract,
		onShare,
		onOpenPermissions,
		onStartRename,
		onOpenPicker,
		onDelete,
		onToggleSelected,
		onGridKeydown,
		onGridContextMenu,
		onGridMenuKey
	}: {
		view: any;
		loading: boolean;
		entries: ListEntry[];
		searching: boolean;
		dropZoneVisible: boolean;
		isRoot: boolean;
		inExternal: boolean;
		inSnapshot: boolean;
		canMoveEntries: boolean;
		canCreateGuestShares: boolean;
		folderDropTarget: string | null;
		folderSizes: Record<string, number | 'loading' | 'error'>;
		listHost?: HTMLTableElement | null;
		gridHost?: HTMLElement | null;
		rowTabIndex: (index: number, focus: number, length: number) => number;
		fileCategory: (name: string) => string;
		isPreviewable: (entry: ListEntry) => boolean;
		entryFolder: (entry: ListEntry) => string;
		contentUrl: (entry: ListEntry) => string;
		isZipArchive: (name: string) => boolean;
		formatSize: (bytes: number) => string;
		formatDate: (epoch: number) => string;
		onListDragOver: (e: DragEvent) => void;
		onListDragLeave: (e: DragEvent) => void;
		onListDrop: (e: DragEvent) => void;
		onClearSearch: () => void;
		onGotoFilesystems: () => void;
		onToggleSelectAll: () => void;
		onToggleSort: (key: SortKey) => void;
		onIsSelected: (name: string) => boolean;
		onRowFocus: (index: number) => void;
		onRowClick: (e: MouseEvent, index: number) => void;
		onRowContextMenu: (e: MouseEvent, entry: ListEntry) => void;
		onRowKeydown: (e: KeyboardEvent, index: number) => void;
		onRowMenuKey: (e: KeyboardEvent, entry: ListEntry) => void;
		onRowDragStart: (e: DragEvent, entry: ListEntry) => void;
		onResetDragState: () => void;
		onRowDragOver: (e: DragEvent, entry: ListEntry) => void;
		onRowDragLeave: (e: DragEvent, entry: ListEntry) => void;
		onRowDrop: (e: DragEvent, entry: ListEntry) => void;
		onNavigate: (entry: ListEntry) => void;
		onOpenPreview: (entry: ListEntry) => void;
		onCalcFolderSize: (entry: ListEntry) => void;
		onExtract: (entry: ListEntry) => void;
		onShare: (entry: ListEntry) => void;
		onOpenPermissions: (entry: ListEntry) => void;
		onStartRename: (entry: ListEntry) => void;
		onOpenPicker: (targets: FileEntry[], mode: 'copy' | 'move') => void;
		onDelete: (entry: ListEntry) => void;
		onToggleSelected: (name: string) => void;
		onGridKeydown: (e: KeyboardEvent) => void;
		onGridContextMenu: (e: MouseEvent, entry: ListEntry) => void;
		onGridMenuKey: (e: KeyboardEvent, entry: ListEntry) => void;
	} = $props();
</script>

<!-- File listing (also the drag-and-drop drop target) -->
<div
	class="surface relative min-h-24"
	role="region"
	aria-label={i18n.t('files.drop.listAria')}
	ondragover={onListDragOver}
	ondragleave={onListDragLeave}
	ondrop={onListDrop}>
	{#if dropZoneVisible}
		<div
			class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/80"
			aria-hidden="true">
			<div class="flex items-center gap-2 rounded-md border border-border bg-card px-4 py-3 text-sm font-medium shadow-lg">
				<Upload size={18} class="shrink-0 text-primary" />
				<span>{i18n.t('files.drop.uploadHere', { path: view.path || '/fs' })}</span>
			</div>
		</div>
	{/if}
	{#if loading}
		<p class="text-muted-foreground">{i18n.t('files.loading')}</p>
	{:else if entries.length === 0 && searching}
		<EmptyState
			icon={SearchX}
			title={i18n.t('files.search.none', { query: view.searchQuery.trim() })}
			actionLabel={i18n.t('files.search.clear')}
			onaction={onClearSearch}
		/>
	{:else if entries.length === 0}
		<EmptyState
			icon={FolderOpen}
			title={view.path ? i18n.t('files.emptyDirectory') : i18n.t('files.noFilesystems')}
			actionLabel={view.path ? undefined : i18n.t('nav.filesystems')}
			onaction={view.path ? undefined : onGotoFilesystems}
		/>
	{:else if view.viewMode === 'list'}
		<table
			class="w-full text-sm"
			role="grid"
			aria-multiselectable={isRoot ? 'false' : 'true'}
			aria-label={i18n.t('files.drop.listAria')}
			bind:this={listHost}>
			<thead>
				<tr>
					{#if !isRoot}
						<th class="w-10 border-b border-border px-3 py-2">
							<input
								type="checkbox"
								class="h-3.5 w-3.5"
								aria-label={i18n.t('files.selectAll')}
								checked={view.selection.selected.size > 0 && view.selection.selected.size === entries.length}
								indeterminate={view.selection.selected.size > 0 && view.selection.selected.size < entries.length}
								onchange={onToggleSelectAll} />
						</th>
					{/if}
					<SortTh label={i18n.t('files.col.name')} active={view.sortKey === 'name'} dir={view.sortDir} onclick={() => onToggleSort('name')} />
					<SortTh label={i18n.t('files.col.size')} active={view.sortKey === 'size'} dir={view.sortDir} onclick={() => onToggleSort('size')} align="right" />
					<SortTh label={i18n.t('files.col.modified')} active={view.sortKey === 'modified'} dir={view.sortDir} onclick={() => onToggleSort('modified')} align="right" />
					{#if !isRoot}
						<th class="w-10 border-b border-border px-3 py-2"></th>
					{/if}
				</tr>
			</thead>
			<tbody>
				{#each entries as entry, index}
					<tr
						data-file-index={index}
						tabindex={rowTabIndex(index, view.focusIndex, entries.length)}
						aria-selected={onIsSelected(entry.name) ? 'true' : 'false'}
						class="border-b border-border/70 outline-none transition-colors group hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring {onIsSelected(entry.name) ? 'bg-muted/20' : ''} {index === view.focusIndex ? 'ring-2 ring-inset ring-ring' : ''} {folderDropTarget === entry.name ? 'bg-primary/10' : ''}"
						onfocus={() => onRowFocus(index)}
						onclick={(e) => onRowClick(e, index)}
						draggable={canMoveEntries}
						oncontextmenu={(e) => onRowContextMenu(e, entry)}
						onkeydown={(e) => { onRowKeydown(e, index); onRowMenuKey(e, entry); }}
						ondragstart={(e) => onRowDragStart(e, entry)}
						ondragend={onResetDragState}
						ondragover={(e) => onRowDragOver(e, entry)}
						ondragleave={(e) => onRowDragLeave(e, entry)}
						ondrop={(e) => onRowDrop(e, entry)}>
						{#if !isRoot}
							<td class="px-3 py-2">
								<input
									type="checkbox"
									class="h-3.5 w-3.5"
									tabindex="-1"
									aria-label={i18n.t('files.selectEntry', { name: entry.name })}
									checked={onIsSelected(entry.name)}
									onchange={() => onToggleSelected(entry.name)} />
							</td>
						{/if}
						<td class="px-3 py-2">
							{#if entry.is_dir}
								<button class="flex items-center gap-2 hover:text-primary transition-colors" tabindex="-1" onclick={() => onNavigate(entry)}>
									<FolderOpen size={16} class="text-[var(--tone-ochre-ink)] shrink-0" />
									<span class="font-medium">{entry.name}</span>
								</button>
								{#if folderDropTarget === entry.name}
									<span class="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
										{i18n.t('files.drop.moveHere', { folder: entry.name })}
									</span>
								{/if}
							{:else}
								{@const cat = fileCategory(entry.name)}
								<button class="flex items-center gap-2 hover:text-primary transition-colors text-left" tabindex="-1" onclick={() => onOpenPreview(entry)}>
									{#if cat === 'image'}
										<Image size={16} class="text-[var(--tone-sage-ink)] shrink-0" />
									{:else if cat === 'video'}
										<Film size={16} class="text-[var(--tone-plum-ink)] shrink-0" />
									{:else if cat === 'audio'}
										<Music size={16} class="text-[var(--tone-indigo-ink)] shrink-0" />
									{:else if cat === 'pdf' || cat === 'text'}
										<FileText size={16} class="text-[var(--tone-clay-ink)] shrink-0" />
									{:else}
										<File size={16} class="text-muted-foreground shrink-0" />
									{/if}
									<span class={isPreviewable(entry) ? '' : 'text-foreground'}>{entry.name}</span>
								</button>
							{/if}
							{#if searching}
								<!-- The containing folder, so two hits with the same name are
								     distinguishable and the row's location is explicit. -->
								<span class="ml-2 truncate font-mono text-xs text-muted-foreground" title={entryFolder(entry)}>
									{entryFolder(entry)}
								</span>
							{/if}
						</td>
						<td class="px-3 py-2 text-right text-sm text-muted-foreground tabular-nums">
							{#if !entry.is_dir}
								{formatSize(entry.size)}
							{:else if typeof folderSizes[entry.name] === 'number'}
								{folderSizes[entry.name] === 0 ? i18n.t('files.emptyFolder') : formatSize(folderSizes[entry.name] as number)}
							{:else if folderSizes[entry.name] === 'loading'}
								<Loader2 size={14} class="inline animate-spin" />
							{:else}
								—
							{/if}
						</td>
						<td class="px-3 py-2 text-right text-xs text-muted-foreground tabular-nums">{formatDate(entry.modified)}</td>
						{#if !isRoot}
							<td class="px-3 py-2 text-right">
								<div class="file-row-actions flex items-center justify-end gap-2 transition-opacity">
									{#if entry.is_dir}
										<button
											class="text-muted-foreground hover:text-foreground transition-colors"
											tabindex="-1"
											onclick={() => onCalcFolderSize(entry)}
											disabled={folderSizes[entry.name] === 'loading'}
											aria-label={i18n.t('files.calcSizeAria', { name: entry.name })}
											title={i18n.t('files.calcSize')}>
											<Calculator size={14} />
										</button>
									{/if}
									{#if !entry.is_dir}
										<a
											href={contentUrl(entry)}
											download={entry.name}
											tabindex="-1"
											class="text-muted-foreground hover:text-foreground transition-colors"
											aria-label={i18n.t('files.downloadAria', { name: entry.name })}
											title={i18n.t('files.download')}>
											<Download size={14} />
										</a>
									{/if}
									{#if !entry.is_dir && isZipArchive(entry.name) && !inExternal && !inSnapshot}
										<!-- Extract next to the archive: the destination is the
										     folder being viewed, the same rule Compress follows. -->
										<Button
											variant="ghost"
											size="xs"
											class="h-5 px-1 text-muted-foreground hover:text-foreground"
											tabindex={-1}
											onclick={() => onExtract(entry)}
											aria-label={i18n.t('files.extract.aria', { name: entry.name })}
											title={i18n.t('files.extract.action')}>
											<PackageOpen size={14} />
										</Button>
									{/if}
									{#if canCreateGuestShares && !inExternal}
										<button
											class="text-muted-foreground hover:text-foreground transition-colors"
											tabindex="-1"
											onclick={() => onShare(entry)}
											aria-label={i18n.t('files.shareCreateAria', { name: entry.name })}
											title={i18n.t('files.shareCreateTitle')}>
											<Share2 size={14} />
										</button>
									{/if}
									{#if !inExternal && !inSnapshot}
										<!-- Snapshot trees and external drives are read-only, so
										     the mode editor is not offered there. -->
										<Button
											variant="ghost"
											size="xs"
											class="h-5 px-1 text-muted-foreground hover:text-foreground"
											tabindex={-1}
											onclick={() => onOpenPermissions(entry)}
											aria-label={i18n.t('files.perm.aria', { name: entry.name })}
											title={i18n.t('files.perm.action')}>
											<ShieldCheck size={14} />
										</Button>
									{/if}
									{#if !inExternal}
										<button
											class="text-muted-foreground hover:text-foreground transition-colors"
											tabindex="-1"
											onclick={() => onStartRename(entry)}
											aria-label={i18n.t('files.renameAria', { name: entry.name })}
											title={i18n.t('files.rename')}>
											<Pencil size={14} />
										</button>
									{/if}
									<button
										class="text-muted-foreground hover:text-foreground transition-colors"
										tabindex="-1"
										onclick={() => onOpenPicker([entry], 'copy')}
										aria-label={i18n.t('files.copyAria', { name: entry.name })}
										title={i18n.t('files.copyTo')}>
										<Copy size={14} />
									</button>
									{#if !inExternal}
										<button
											class="text-muted-foreground hover:text-foreground transition-colors"
											tabindex="-1"
											onclick={() => onOpenPicker([entry], 'move')}
											aria-label={i18n.t('files.moveAria', { name: entry.name })}
											title={i18n.t('files.moveTo')}>
											<FolderInput size={14} />
										</button>
										<button
											class="text-muted-foreground hover:text-destructive-foreground transition-colors"
											tabindex="-1"
											onclick={() => onDelete(entry)}
											aria-label={i18n.t('files.deleteAria', { name: entry.name })}
											title={i18n.t('common.delete')}>
											<Trash2 size={14} />
										</button>
									{/if}
								</div>
							</td>
						{/if}
					</tr>
				{/each}
			</tbody>
		</table>
	{:else}
		<!-- Grid view (UI-BENCHMARK #7). Keyed on the directory so the grid's
		     failed-thumbnail fallback set starts clean on navigation.
		     The wrapper owns the keyboard handler and the roving tabindex; the
		     tiles themselves are drawn by FilesGrid, which this workstream does
		     not own. See the report: tile-level role/aria-selected needs a
		     FilesGrid prop. `role="group"` is deliberate — claiming role="grid"
		     without the per-tile roles would describe a widget that is not
		     really there. -->
		<!-- role="group" is not interactive by role, but every event that
		     reaches this handler originated on a real tile button element; the
		     wrapper only listens so movement survives a tile re-render. -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="min-w-0"
			role="group"
			aria-label={i18n.t('files.grid.label')}
			bind:this={gridHost}
			onkeydown={onGridKeydown}>
			{#key view.path}
				<FilesGrid
					entries={entries}
					selected={view.selection.selected}
					selectable={!isRoot}
					allSelected={view.selection.selected.size > 0 && view.selection.selected.size === entries.length}
					onToggleSelectAll={onToggleSelectAll}
					canMove={canMoveEntries}
					folderDropTarget={folderDropTarget}
					contentUrl={contentUrl}
					onOpen={(entry: ListEntry) => (entry.is_dir ? onNavigate(entry) : onOpenPreview(entry))}
					onToggleSelected={onToggleSelected}
					onContextMenu={onGridContextMenu}
					onMenuKey={onGridMenuKey}
					onDragStart={onRowDragStart}
					onDragEnd={onResetDragState}
					onDragOver={onRowDragOver}
					onDragLeave={onRowDragLeave}
					onDrop={onRowDrop} />
			{/key}
		</div>
	{/if}
</div>

<style>
	@media (hover: hover) and (pointer: fine) and (min-width: 768px) {
		.group .file-row-actions {
			opacity: 0;
		}

		.group:hover .file-row-actions,
		.group:focus-within .file-row-actions {
			opacity: 1;
		}
	}
</style>
