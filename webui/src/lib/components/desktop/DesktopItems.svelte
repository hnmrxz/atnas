<script lang="ts">
	import { Folder as FolderIcon } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { isDesktopPageId, type DockItem } from '$lib/appRegistry';
	import type { AppInitial } from './context';
	import {
		APP_DRAG_TYPE,
		FOLDER_DRAG_TYPE,
		SHORTCUT_DRAG_TYPE,
		acceptDrop,
		readDragPayload,
		setDragPayload
	} from './drag';
	import {
		folderOf,
		shortcutsInFolder,
		visibleShortcuts,
		type DesktopFolder,
		type DesktopShortcut
	} from '$lib/desktop-preferences';
	import { shortcutIcon, shortcutLabel } from './items';
	import { desktopPreferences } from './preferences.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';

	/**
	 * The desktop-items strip: pinned shortcuts and desktop folders.
	 *
	 * ## Why this is a strip above the app grid, not the app grid itself
	 *
	 * The registered-app tiles are rendered by `routes/desktop/+page.svelte`, which
	 * this change does not own (routing/entry is being reworked in the same round).
	 * So the *user-authored* items — shortcuts with parameters, and folders — are
	 * rendered here, with the same column template, tile size and tile component as
	 * the app grid above it, and with zero height when there is nothing pinned. A
	 * fresh desktop therefore looks exactly like the R2 desktop, and a customized
	 * one reads as the same grid with extra rows.
	 *
	 * ## What is real here
	 *
	 *  - **Add**: drag an app tile out of the grid and drop it here (`APP_DRAG_TYPE`),
	 *    or use the surface menu's "Add to the desktop". A shortcut is an app *plus*
	 *    explicit parameters, so "pin this Files window" is a different thing from
	 *    the Files app tile, not a duplicate of it.
	 *  - **Remove**: the surface menu, target-aware (see `DesktopShell`).
	 *  - **Folders**: a named group of shortcuts, persisted in the same document.
	 *    Dropping a shortcut onto a folder tile moves it in; dropping a folder onto
	 *    another reorders folders.
	 *  - **Reorder**: drag one shortcut onto another (drop-onto = take its place).
	 *
	 * All of that is HTML5 drag-and-drop, which is a *browser* claim: no Node test
	 * may say a drag works (DESKTOP.md §5). What Node CAN check is the ordering and
	 * membership arithmetic, which lives in `$lib/desktop-preferences.ts`.
	 *
	 * ## Re-authorization
	 *
	 * Every shortcut is filtered against the live role (`canOpen`) before it is
	 * rendered, so a persisted shortcut for an admin-only page cannot become a
	 * control on a read-only surface — and the app id is re-checked against the
	 * registry, so a hand-edited document cannot invent a page.
	 */
	let { items, canOpen, onlaunch, onopenfolder }: {
		/** The derived app set, for a shortcut's label and icon (never for a gate). */
		items: DockItem[];
		/** Live authorization, the same predicate the dock and the window host use. */
		canOpen: (pageId: string) => boolean;
		onlaunch: (appId: string, initial?: AppInitial) => void;
		onopenfolder: (folderId: string) => void;
	} = $props();

	/** App id → the derived tile, or undefined when the registry/role lost it. */
	const byId = $derived(new Map(items.map((item) => [item.pageId as string, item])));

	const visible = $derived(
		visibleShortcuts(desktopPreferences.current, (appId) => byId.has(appId) && canOpen(appId))
	);

	const loose = $derived(
		visible.filter((shortcut) => folderOf(desktopPreferences.current, shortcut.id) === null)
	);

	const folders = $derived(desktopPreferences.folders);

	function iconOf(shortcut: DesktopShortcut) {
		return shortcutIcon(shortcut, items);
	}

	function memberCount(folder: DesktopFolder): number {
		return shortcutsInFolder(desktopPreferences.current, folder.id).filter((shortcut) =>
			visible.some((entry) => entry.id === shortcut.id)
		).length;
	}

	// ── drag and drop ──────────────────────────────────────────────────────────

	function startShortcutDrag(event: DragEvent, shortcut: DesktopShortcut): void {
		setDragPayload(event, SHORTCUT_DRAG_TYPE, shortcut.id);
	}

	function startFolderDrag(event: DragEvent, folder: DesktopFolder): void {
		setDragPayload(event, FOLDER_DRAG_TYPE, folder.id);
	}

	/** Dropping on the strip itself pins an app; nothing else happens there. */
	function dropOnStrip(event: DragEvent): void {
		const appId = readDragPayload(event, APP_DRAG_TYPE);
		if (!appId) return;
		event.preventDefault();
		if (!isDesktopPageId(appId) || !canOpen(appId)) return;
		desktopPreferences.pinShortcut(appId);
	}

	/** Dropping one shortcut onto another means "take its place". */
	function dropOnShortcut(event: DragEvent, target: DesktopShortcut): void {
		const source = readDragPayload(event, SHORTCUT_DRAG_TYPE);
		const appId = readDragPayload(event, APP_DRAG_TYPE);
		if (source && source !== target.id) {
			event.preventDefault();
			desktopPreferences.reorderLooseShortcut(source, target.id);
			return;
		}
		if (appId) {
			event.preventDefault();
			if (!isDesktopPageId(appId) || !canOpen(appId)) return;
			desktopPreferences.pinShortcut(appId);
		}
	}

	/** Dropping onto a folder puts the shortcut in it; a folder reorders folders. */
	function dropOnFolder(event: DragEvent, folder: DesktopFolder): void {
		const shortcutId = readDragPayload(event, SHORTCUT_DRAG_TYPE);
		if (shortcutId) {
			event.preventDefault();
			desktopPreferences.moveShortcutToFolder(shortcutId, folder.id);
			return;
		}
		const appId = readDragPayload(event, APP_DRAG_TYPE);
		if (appId) {
			event.preventDefault();
			if (!isDesktopPageId(appId) || !canOpen(appId)) return;
			desktopPreferences.pinShortcut(appId);
			return;
		}
		const folderId = readDragPayload(event, FOLDER_DRAG_TYPE);
		if (folderId && folderId !== folder.id) {
			event.preventDefault();
			desktopPreferences.reorderFolder(folderId, folder.id);
		}
	}
</script>

{#if loose.length > 0 || folders.length > 0}
	<section
		data-desktop-items
		aria-label={i18n.t('desktop.itemsLabel')}
		class="shrink-0 px-3 pt-1"
		ondragover={acceptDrop}
		ondrop={dropOnStrip}
	>
		<h2 class="sr-only">{i18n.t('desktop.itemsLabel')}</h2>
		<ul class="grid grid-cols-[repeat(auto-fill,5.4rem)] content-start justify-start gap-1">
			{#each loose as shortcut (shortcut.id)}
				{@const Icon = iconOf(shortcut)}
				<li class="min-w-0">
					<Button
						variant="ghost"
						draggable="true"
						data-desktop-shortcut={shortcut.id}
						ondragstart={(event) => startShortcutDrag(event, shortcut)}
						ondragover={acceptDrop}
						ondrop={(event) => dropOnShortcut(event, shortcut)}
						onclick={() => onlaunch(shortcut.appId, shortcut.initial)}
						class="desktop-chip-enter h-auto w-full flex-col gap-2 rounded-lg border border-transparent px-1 py-2 text-muted-foreground hover:border-border/60 hover:bg-accent/70 hover:text-foreground focus-visible:border-ring"
					>
						<span
							class="flex size-11 items-center justify-center rounded-[0.875rem] bg-gradient-to-br from-primary/15 to-primary/5 text-foreground ring-1 ring-inset ring-border/60"
							aria-hidden="true"
						>
							<Icon size={20} />
						</span>
						<span class="w-full truncate text-center text-xs font-medium">{shortcutLabel(shortcut)}</span>
					</Button>
				</li>
			{/each}
			{#each folders as folder (folder.id)}
				{@const count = memberCount(folder)}
				<li class="min-w-0">
					<Button
						variant="ghost"
						draggable="true"
						data-desktop-folder={folder.id}
						ondragstart={(event) => startFolderDrag(event, folder)}
						ondragover={acceptDrop}
						ondrop={(event) => dropOnFolder(event, folder)}
						onclick={() => onopenfolder(folder.id)}
						class="desktop-chip-enter h-auto w-full flex-col gap-2 rounded-lg border border-transparent px-1 py-2 text-muted-foreground hover:border-border/60 hover:bg-accent/70 hover:text-foreground focus-visible:border-ring"
					>
						<span
							class="relative flex size-11 items-center justify-center rounded-[0.875rem] bg-secondary text-foreground ring-1 ring-inset ring-border/60"
							aria-hidden="true"
						>
							<FolderIcon size={20} />
							<span
								data-desktop-folder-count={count}
								class="absolute -bottom-1 rounded-full bg-primary px-1 text-xs font-medium text-primary-foreground"
							>
								{count}
							</span>
						</span>
						<span class="w-full truncate text-center text-xs font-medium">{folder.name}</span>
					</Button>
				</li>
			{/each}
		</ul>
	</section>
{/if}
