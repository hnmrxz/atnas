<script lang="ts">
	import { getContext, type Component, type Snippet } from 'svelte';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import {
		ArrowLeft,
		ArrowRight,
		ExternalLink,
		Folder as FolderIcon,
		FolderPlus,
		Image,
		Pencil,
		Pin,
		Trash2
	} from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import {
		canOpenDesktopPage,
		deriveDockItems,
		isDesktopPageId,
		type DockItem
	} from '$lib/appRegistry';
	import { desktop } from '$lib/desktop.svelte';
	import { layout } from '$lib/desktop-layout.svelte';
	import { maximize } from '$lib/desktop-geometry';
	import {
		looseShortcuts,
		orderByPreference,
		type DesktopShortcut
	} from '$lib/desktop-preferences';
	import { isTopSurface, surfaceLease } from '$lib/dismiss-stack';
	import { SETUP_SESSION_CONTEXT, type SetupSessionContext } from '$lib/first-run';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';
	import { Z } from '$lib/z';
	import type { AppInitial } from './context';
	import DesktopFolderDialog from './DesktopFolderDialog.svelte';
	import DesktopFolderPanel from './DesktopFolderPanel.svelte';
	import DesktopItems from './DesktopItems.svelte';
	import DesktopWallpaperPicker from './DesktopWallpaperPicker.svelte';
	import { desktopPreferences } from './preferences.svelte';
	import { longPress } from '$lib/components/ui/context-menu/long-press';

	/**
	 * The desktop surface: wallpaper, personalization surfaces, the surface menu,
	 * the pinned-items strip, the exit ghosts, and the positioning context every
	 * other desktop component is laid out in.
	 *
	 * R2.1-03 gives it three jobs beyond "a panel with a gradient":
	 *
	 *  1. **Wallpaper** — `data-desktop-wallpaper` is the persisted choice
	 *     (`nasty:desktop_prefs:v1`), painted by four CSS-only definitions in
	 *     `src/app.css` that are built from semantic tokens, so light/dark and
	 *     reduced-motion are inherited rather than duplicated.
	 *
	 *  2. **The surface context menu** — ONE `bits-ui` context menu whose entries
	 *     depend on what was right-clicked (app tile / shortcut / folder / empty
	 *     desktop). A single target-aware menu, not a nested menu per tile: an inner
	 *     menu would compete with the surface menu for the same event, and the
	 *     browser has exactly one `contextmenu` per right-click.
	 *
	 *     The target is recorded in the CAPTURE phase (`oncontextmenucapture`) so it
	 *     is already correct when the primitive's own trigger opens the menu in the
	 *     bubble phase. Capturing only *records*: it does not stop propagation, so a
	 *     hosted page's own context menu (a Files row) still works — the window
	 *     frame stops propagation only after its contents have handled the event.
	 *
	 *  3. **Exit ghosts** — a window is UNMOUNTED on close and on minimize (§4.7:
	 *     minimizing must run the hosted page's `onDestroy`), so the frame itself
	 *     can never animate its exit. The surface remembers the last painted
	 *     rectangle of every open window and paints a short-lived, inert ghost at
	 *     that rectangle when the window goes away. That is what "close/minimize
	 *     transitions" means here, and the ghost is `aria-hidden` with no
	 *     `data-window-id`: it is a picture, never a window.
	 *
	 * The R2 contract is unchanged: the surface still renders `children` inside the
	 * same `relative flex min-h-0 flex-1 flex-col` box, so the window layer keeps
	 * measuring the same workspace, and `[data-desktop-root]` is still the root.
	 *
	 * ## R2.1-07: the touch adaptations, all decided elsewhere
	 *
	 * This component owns three touch hooks and no breakpoint of its own:
	 *
	 *  - `data-layout-mode` publishes the mode from the ONE layout contract
	 *    (`$lib/desktop-layout.svelte`). `src/app.css` uses it to give every
	 *    `.desk-touch` control a 44px hit box on phone/tablet without touching the
	 *    desktop's 28–32px chrome.
	 *  - `itemsVisible` lets the phone hide the shortcut strip while an app is
	 *    full-bleed: on a phone the strip is part of the HOME screen, and a home
	 *    screen element above a running app is a shrunken desktop, which is the
	 *    thing this round exists to avoid.
	 *  - `use:longPress` on the surface trigger is the touch path to the surface
	 *    menu (see the inline comment at the trigger).
	 *
	 * ## Why the surface menu is not `ui/context-menu`
	 *
	 * That wrapper owns the trigger element (a classless `<div>`), and its trigger
	 * here must BE the desktop's own flex column — wrapping it in a second block box
	 * would change the flex chain the workspace is measured through. Everything the
	 * wrapper does that matters (`role`/`menuitem`, roving focus, Escape transport
	 * gated by the dismiss stack) is reproduced below, with the same `surfaceLease`
	 * and `isTopSurface` rules, which is the R0 arbiter's contract rather than a
	 * second one.
	 */
	let { children, itemsVisible = true }: { children: Snippet; itemsVisible?: boolean } = $props();

	const uid = $props.id();

	// The shell's own navigation context (the same object the sidebar, the command
	// palette and `/menu` read). Missing context = null role = nothing opens.
	const navigation: NavigationContext =
		getContext<NavigationContext>(NAVIGATION_CONTEXT) ?? { kvmAvailable: false, role: null };

	// The signed-in account, for the per-user preference key. `SETUP_SESSION_CONTEXT`
	// is the shell's own context (not a second fetch), and its getters stay live as
	// the session resolves.
	const setupSession = getContext<SetupSessionContext | undefined>(SETUP_SESSION_CONTEXT);

	$effect(() => {
		desktopPreferences.setOwner(setupSession?.username ?? null);
	});

	const capabilities = $derived({ kvmAvailable: navigation.kvmAvailable });

	/** The derived app set — the strip's labels and icons, never a second list. */
	const apps = $derived(deriveDockItems(navigation));

	function canOpen(pageId: string): boolean {
		return isDesktopPageId(pageId) && canOpenDesktopPage(navigation.role, pageId, capabilities);
	}

	/** Every launch on this surface goes through the same registry + role gate. */
	function launch(appId: string, initial?: AppInitial): void {
		if (!isDesktopPageId(appId)) return;
		if (!canOpen(appId)) return;
		desktop.openWindow(appId, initial);
	}

	// ── the surface menu ───────────────────────────────────────────────────────

	type MenuTarget =
		| { kind: 'surface' }
		| { kind: 'app'; pageId: string }
		| { kind: 'shortcut'; id: string }
		| { kind: 'folder'; id: string };

	interface MenuEntry {
		id: string;
		label: string;
		icon?: Component;
	}

	let menuTarget = $state<MenuTarget>({ kind: 'surface' });
	let menuOpen = $state(false);

	/**
	 * Record what the right-click landed on. Capture phase, because the primitive's
	 * trigger listens in the bubble phase and the entries must already be correct
	 * when it opens.
	 */
	function captureMenuTarget(event: MouseEvent): void {
		const target = event.target instanceof Element ? event.target : null;
		if (!target) {
			menuTarget = { kind: 'surface' };
			return;
		}
		const shortcut = target.closest('[data-desktop-shortcut]');
		if (shortcut) {
			menuTarget = { kind: 'shortcut', id: shortcut.getAttribute('data-desktop-shortcut') ?? '' };
			return;
		}
		const folder = target.closest('[data-desktop-folder]');
		if (folder) {
			menuTarget = { kind: 'folder', id: folder.getAttribute('data-desktop-folder') ?? '' };
			return;
		}
		const app = target.closest('[data-desktop-app]');
		if (app) {
			menuTarget = { kind: 'app', pageId: app.getAttribute('data-desktop-app') ?? '' };
			return;
		}
		menuTarget = { kind: 'surface' };
	}

	/** The dock order the operator currently sees (preference merged with derivation). */
	const effectiveDockOrder = $derived(
		orderByPreference(apps, desktopPreferences.dockOrder, (item: DockItem) => item.pageId).map(
			(item) => item.pageId as string
		)
	);

	const menuEntries = $derived(buildMenuEntries(menuTarget));

	function buildMenuEntries(target: MenuTarget): MenuEntry[] {
		if (target.kind === 'app') {
			if (!isDesktopPageId(target.pageId)) return surfaceEntries();
			const isFavourite = desktopPreferences.dockFavourites.includes(target.pageId);
			const entries: MenuEntry[] = [
				{ id: 'open', label: i18n.t('desktop.menu.open'), icon: ExternalLink },
				{ id: 'pin', label: i18n.t('desktop.menu.pin'), icon: Pin },
				// The dock is favourites + running, so membership is a decision the
				// operator makes here rather than a list of every app (that is what
				// the icon area is for).
				isFavourite
					? { id: 'dock-remove', label: i18n.t('desktop.menu.dockRemove'), icon: Pin }
					: { id: 'dock-add', label: i18n.t('desktop.menu.dockAdd'), icon: Pin },
				{ id: 'earlier', label: i18n.t('desktop.menu.moveEarlier'), icon: ArrowLeft },
				{ id: 'later', label: i18n.t('desktop.menu.moveLater'), icon: ArrowRight }
			];
			return entries;
		}
		if (target.kind === 'shortcut') {
			const shortcut = desktopPreferences.shortcuts.find((entry) => entry.id === target.id);
			if (!shortcut) return surfaceEntries();
			const entries: MenuEntry[] = [
				{ id: 'open', label: i18n.t('desktop.menu.open'), icon: ExternalLink },
				{ id: 'unpin', label: i18n.t('desktop.menu.unpin'), icon: Trash2 }
			];
			const looseIds = looseShortcuts(desktopPreferences.current).map((entry) => entry.id);
			if (looseIds.includes(shortcut.id)) {
				entries.push(
					{ id: 'earlier', label: i18n.t('desktop.menu.moveEarlier'), icon: ArrowLeft },
					{ id: 'later', label: i18n.t('desktop.menu.moveLater'), icon: ArrowRight }
				);
			}
			for (const folder of desktopPreferences.folders) {
				entries.push({
					id: `into:${folder.id}`,
					label: i18n.t('desktop.menu.moveInto', { name: folder.name }),
					icon: FolderIcon
				});
			}
			if (desktopPreferences.folders.some((folder) => folder.shortcutIds.includes(shortcut.id))) {
				entries.push({ id: 'takeout', label: i18n.t('desktop.menu.takeOut'), icon: FolderIcon });
			}
			return entries;
		}
		if (target.kind === 'folder') {
			return [
				{ id: 'folder-open', label: i18n.t('desktop.menu.folderOpen'), icon: FolderIcon },
				{ id: 'folder-rename', label: i18n.t('desktop.menu.renameFolder'), icon: Pencil },
				{ id: 'folder-delete', label: i18n.t('desktop.menu.deleteFolder'), icon: Trash2 }
			];
		}
		return surfaceEntries();
	}

	function surfaceEntries(): MenuEntry[] {
		return [
			{ id: 'wallpaper', label: i18n.t('desktop.menu.chooseWallpaper'), icon: Image },
			{ id: 'new-folder', label: i18n.t('desktop.menu.newFolder'), icon: FolderPlus }
		];
	}

	/** Move one app by one position in the dock's favourites order. */
	function moveDockApp(pageId: string, direction: -1 | 1): void {
		const order = [...effectiveDockOrder];
		const index = order.indexOf(pageId);
		if (index < 0) return;
		const to = index + direction;
		if (to < 0 || to >= order.length) return;
		const [moved] = order.splice(index, 1);
		order.splice(to, 0, moved);
		desktopPreferences.setDockOrder(order);
	}

	/** Move one loose shortcut by one position (the keyboard path to drag-reorder). */
	function moveLooseShortcut(shortcutId: string, direction: -1 | 1): void {
		const loose = looseShortcuts(desktopPreferences.current);
		const index = loose.findIndex((entry) => entry.id === shortcutId);
		if (index < 0) return;
		const neighbour = loose[index + direction];
		if (!neighbour) return;
		desktopPreferences.reorderLooseShortcut(shortcutId, neighbour.id);
	}

	function pickEntry(entryId: string): void {
		const target = menuTarget;
		if (target.kind === 'app') {
			if (!isDesktopPageId(target.pageId)) return;
			if (entryId === 'open') launch(target.pageId);
			else if (entryId === 'pin') desktopPreferences.pinShortcut(target.pageId);
			else if (entryId === 'dock-add') desktopPreferences.setDockFavourite(target.pageId, true);
			else if (entryId === 'dock-remove') desktopPreferences.setDockFavourite(target.pageId, false);
			else if (entryId === 'earlier') moveDockApp(target.pageId, -1);
			else if (entryId === 'later') moveDockApp(target.pageId, 1);
			return;
		}
		if (target.kind === 'shortcut') {
			const shortcut = desktopPreferences.shortcuts.find((entry) => entry.id === target.id);
			if (!shortcut) return;
			if (entryId === 'open') {
				launch(shortcut.appId, shortcut.initial);
				return;
			}
			if (entryId === 'unpin') {
				desktopPreferences.removeShortcut(shortcut.id);
				return;
			}
			if (entryId === 'earlier') {
				moveLooseShortcut(shortcut.id, -1);
				return;
			}
			if (entryId === 'later') {
				moveLooseShortcut(shortcut.id, 1);
				return;
			}
			if (entryId === 'takeout') {
				desktopPreferences.moveShortcutToFolder(shortcut.id, null);
				return;
			}
			if (entryId.startsWith('into:')) {
				desktopPreferences.moveShortcutToFolder(shortcut.id, entryId.slice('into:'.length));
			}
			return;
		}
		if (target.kind === 'folder') {
			if (entryId === 'folder-open') openFolderId = target.id;
			else if (entryId === 'folder-rename') startRename(target.id);
			else if (entryId === 'folder-delete') {
				desktopPreferences.deleteFolder(target.id);
				if (openFolderId === target.id) openFolderId = null;
			}
			return;
		}
		if (entryId === 'wallpaper') wallpaperOpen = true;
		else if (entryId === 'new-folder') startCreate();
	}

	// Escape: close only while this menu owns the dismiss stack (R0's rule).
	const menuSurfaceId = `desktop-menu-${uid}`;
	$effect(() => {
		const lease = surfaceLease(menuSurfaceId, { kind: 'context-menu' });
		lease.sync(menuOpen);
		return () => lease.dispose();
	});

	function handleMenuEscape(event: KeyboardEvent): void {
		if (!isTopSurface(menuSurfaceId)) event.preventDefault();
	}

	// ── personalization surfaces ───────────────────────────────────────────────

	let wallpaperOpen = $state(false);
	let openFolderId = $state<string | null>(null);
	let folderDialog = $state<{ mode: 'create' | 'rename'; folderId?: string; name: string } | null>(
		null
	);

	function startCreate(): void {
		// An EMPTY field, not a pre-filled default: a pre-filled name plus typing
		// produces "FolderMy work" (the fallback name with the answer appended),
		// which the probes caught the first time they drove this dialog with real
		// keystrokes. The catalog word is the placeholder instead.
		folderDialog = { mode: 'create', name: '' };
	}

	function startRename(folderId: string): void {
		const folder = desktopPreferences.folders.find((entry) => entry.id === folderId);
		if (!folder) return;
		folderDialog = { mode: 'rename', folderId, name: folder.name };
	}

	function submitFolder(name: string): void {
		const dialog = folderDialog;
		folderDialog = null;
		if (!dialog) return;
		if (dialog.mode === 'create') desktopPreferences.createFolder(name);
		else if (dialog.folderId) desktopPreferences.renameFolder(dialog.folderId, name);
	}

	function launchShortcut(shortcut: DesktopShortcut): void {
		launch(shortcut.appId, shortcut.initial);
		openFolderId = null;
	}

	// ── exit ghosts (close / minimize transitions) ─────────────────────────────

	interface Ghost {
		key: string;
		x: number;
		y: number;
		w: number;
		h: number;
	}

	let ghosts = $state<Ghost[]>([]);
	/** Last painted rectangle per open window; not reactive on purpose. */
	let lastRects = new Map<string, { x: number; y: number; w: number; h: number }>();

	function prefersReducedMotion(): boolean {
		return (
			typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	$effect(() => {
		const next = new Map<string, { x: number; y: number; w: number; h: number }>();
		for (const win of desktop.windows) {
			if (win.state === 'minimized') continue;
			const rect = win.state === 'maximized' ? maximize(win.bounds, desktop.workspace) : win.bounds;
			next.set(win.windowId, { x: rect.x, y: rect.y, w: rect.w, h: rect.h });
		}
		const previous = lastRects;
		lastRects = next;
		if (previous.size === 0 || prefersReducedMotion()) return;
		const departed: Ghost[] = [];
		for (const [windowId, rect] of previous) {
			if (next.has(windowId)) continue;
			departed.push({ key: `${windowId}:${Date.now()}:${departed.length}`, ...rect });
		}
		if (departed.length === 0) return;
		ghosts = [...ghosts, ...departed];
		const keys = new Set(departed.map((ghost) => ghost.key));
		setTimeout(() => {
			ghosts = ghosts.filter((ghost) => !keys.has(ghost.key));
		}, 200);
	});
</script>

<!--
	Wallpaper: the root carries `data-desktop-wallpaper`, whose four CSS
	definitions live in `src/app.css` (CSS-only: no binary asset, no external URL).
	Painting it on the root instead of on a separate absolutely-positioned layer
	keeps one box model: the dock's translucent background and the window layer's
	workspace both measure the same element the gradient is drawn on.
-->
<div
	data-desktop-root
	data-desktop-wallpaper={desktopPreferences.wallpaper}
	data-layout-mode={layout.mode}
	class="relative flex h-full min-h-0 flex-col overflow-hidden bg-card"
>

	<div class="relative flex min-h-0 flex-1 flex-col" oncontextmenucapture={captureMenuTarget}>
		<ContextMenuPrimitive.Root open={menuOpen} onOpenChange={(next) => (menuOpen = next)}>
			<ContextMenuPrimitive.Trigger>
				{#snippet child({ props })}
					<!--
						The surface: the icon grid, the shortcut strip and the page's own
						children. `use:longPress` is the touch path to this menu (R2.1-07):
						a finger has no right button, and a context menu nothing can open
						on a phone is not a feature. It is enabled by the ONE layout
						contract (`layout.rules.longPress`), not by a local width check, and
						it only synthesises the SAME `contextmenu` this trigger already
						handles — so a right click, Shift+F10 and a hold all end in one
						open path, and a press inside a window still belongs to that
						window (its frame stops propagation).
					-->
					<div
						{...props}
						class="relative flex min-h-0 flex-1 flex-col"
						use:longPress={{ enabled: layout.rules.longPress }}
					>
						{#if itemsVisible}
							<DesktopItems
								items={apps}
								canOpen={canOpen}
								onlaunch={launch}
								onopenfolder={(folderId) => (openFolderId = folderId)}
							/>
						{/if}
						{@render children()}
					</div>
				{/snippet}
			</ContextMenuPrimitive.Trigger>
			<ContextMenuPrimitive.Portal>
				<ContextMenuPrimitive.Content
					data-slot="desktop-context-menu"
					id={menuSurfaceId}
					preventScroll={false}
					aria-label={i18n.t('desktop.menuLabel')}
					onEscapeKeydown={handleMenuEscape}
					class={[
						Z.popover,
						'min-w-48 rounded-md border border-border bg-card py-1 shadow-lg outline-hidden',
						'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'
					].join(' ')}
				>
					{#each menuEntries as entry (entry.id)}
						{@const Icon = entry.icon}
						<ContextMenuPrimitive.Item onSelect={() => pickEntry(entry.id)}>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="sm"
									data-desktop-menu-entry={entry.id}
									class="h-8 w-full justify-start gap-2 rounded-none px-2.5 text-xs font-normal"
								>
									{#if Icon}
										<Icon class="size-3.5 shrink-0" aria-hidden="true" />
									{/if}
									<span class="min-w-0 flex-1 truncate text-left">{entry.label}</span>
								</Button>
							{/snippet}
						</ContextMenuPrimitive.Item>
					{/each}
				</ContextMenuPrimitive.Content>
			</ContextMenuPrimitive.Portal>
		</ContextMenuPrimitive.Root>

		<DesktopWallpaperPicker
			open={wallpaperOpen}
			current={desktopPreferences.wallpaper}
			onpick={(wallpaper) => desktopPreferences.setWallpaper(wallpaper)}
			onclose={() => (wallpaperOpen = false)}
		/>

		<DesktopFolderPanel
			open={openFolderId !== null}
			folderId={openFolderId}
			items={apps}
			canOpen={canOpen}
			onlaunch={launchShortcut}
			onclose={() => (openFolderId = null)}
		/>

		<!-- Exit ghosts: inert pictures of the rectangles that just went away. -->
		{#if ghosts.length > 0}
			<div aria-hidden="true" class="pointer-events-none absolute inset-0">
				{#each ghosts as ghost (ghost.key)}
					<div
						data-desktop-ghost
			class="desktop-ghost-exit absolute rounded-[10px] border border-border bg-card shadow-lg"
						style="left:{ghost.x}px;top:{ghost.y}px;width:{ghost.w}px;height:{ghost.h}px"
					></div>
				{/each}
			</div>
		{/if}
	</div>

	{#if folderDialog}
		<DesktopFolderDialog
			open={folderDialog !== null}
			mode={folderDialog.mode}
			initialName={folderDialog.name}
			onsubmit={submitFolder}
			onclose={() => (folderDialog = null)}
		/>
	{/if}
</div>
