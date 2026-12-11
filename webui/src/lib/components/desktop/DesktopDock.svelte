<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { windowTitle, type DockItem } from '$lib/appRegistry';
	import { desktop } from '$lib/desktop.svelte';
	import { moveEntry, orderByPreference } from '$lib/desktop-preferences';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import { DOCK_DRAG_TYPE, acceptDrop, readDragPayload, setDragPayload } from './drag';
	import { desktopPreferences } from './preferences.svelte';

	/**
	 * The dock: FAVOURITES and RUNNING windows, in two separate groups.
	 *
	 * ## Visibility is still derived, never re-listed (DESKTOP.md §4.3 BLOCKER)
	 *
	 * The favourites are `items` — exactly what `deriveDockItems()` produced from
	 * `resolveNavigation()` — reordered by the per-user preference document. Order
	 * is a permutation of that set and nothing else: an id the derivation dropped
	 * is not rendered even if the document still mentions it, and a page the
	 * derivation offers is rendered even if the document has never heard of it. The
	 * acceptance gate's `dock` flow asserts the dock's app set EQUALS the role's
	 * windowable navigation pages, and that assertion still holds because reordering
	 * does not change membership.
	 *
	 * ## Two groups, two meanings
	 *
	 *   favourites   an app the role may open. Click = open (or focus the existing
	 *                `single` instance) — the R1 semantics, unchanged, because the
	 *                gate clicks `[data-desktop-app]` here to open windows.
	 *   running      ONE ENTRY PER WINDOW INSTANCE (`data-dock-window`), so two
	 *                `/files` windows are two entries, each labelled with its own
	 *                directory by `windowTitle()`. Click = focus an open window, or
	 *                restore a minimized one (the store does the un-suspend; a
	 *                minimized window is unmounted, so restoring it is a fresh
	 *                mount, §4.7).
	 *
	 * The running group marks a minimized window with a dot AND an `sr-only` word
	 * (a dot alone is a colour-only signal), and publishes
	 * `data-dock-window-state` so the state is inspectable without reading styles.
	 *
	 * ## The strip's HEIGHT must not depend on how many windows are open
	 *
	 * The favourites section is `flex-initial`, not `flex-1`. With `flex-1` the
	 * two groups split the row 50/50, so the moment the first window existed the
	 * running group appeared, squeezed the favourites to half the width, made them
	 * wrap onto a second row, and the dock grew ~32px taller. That growth happens
	 * in the same commit as the new window, i.e. AFTER the store computed the
	 * window's rectangle against the taller work area it had a moment earlier, so
	 * the window kept its size and its bottom edge ended up under the dock — the
	 * `se` handle stopped responding (A4) and low controls inside the window
	 * became unclickable (A10).
	 *
	 * `flex-initial` makes the favourites take the width they need (they still
	 * SHRINK and wrap when the viewport is narrow — `shrink` is 1) and gives the
	 * remaining width to the running group. Opening the first window therefore
	 * adds a chip without changing the dock's height, and the measured workspace
	 * stays stable. Once the running group itself has to wrap (several windows on a
	 * narrow viewport) the strip can still grow. The geometry clamp is the second
	 * line of defence for that case: no window can ever be left with its bottom
	 * edge in the dock strip, whatever the strip's height is.
	 *
	 * ## Drag-to-reorder favourites
	 *
	 * HTML5 drag on the `<li>` (a native button does not start a drag on its own
	 * in Chromium): dropping favourite A onto favourite B moves A to B's position
	 * and persists the whole order. Keyboard equivalence is the surface menu's
	 * "Move earlier / Move later" on the app tile, which calls the same
	 * `setDockOrder`.
	 *
	 * What a NODE test can prove here is the ordering arithmetic
	 * (`moveEntry`/`orderByPreference` in `desktop-preferences.test.ts`); whether a
	 * real drag fires `dragstart`/`drop` is a browser claim.
	 */
	let { items, onopen }: {
		items: DockItem[];
		onopen: (pageId: DockItem['pageId']) => void;
	} = $props();

	const favourites = $derived(
		orderByPreference(items, desktopPreferences.dockOrder, (item) => item.pageId)
	);

	/** One entry per open WINDOW INSTANCE, in stack order (bottom → top). */
	const running = $derived(desktop.windows);

	function activate(windowId: string): void {
		const win = desktop.window(windowId);
		if (!win) return;
		if (win.state === 'minimized') desktop.restoreWindow(windowId);
		else desktop.focusWindow(windowId);
	}

	function startFavouriteDrag(event: DragEvent, item: DockItem): void {
		setDragPayload(event, DOCK_DRAG_TYPE, item.pageId);
	}

	function dropOnFavourite(event: DragEvent, target: DockItem): void {
		const source = readDragPayload(event, DOCK_DRAG_TYPE);
		if (!source || source === (target.pageId as string)) return;
		event.preventDefault();
		const order = favourites.map((item) => item.pageId as string);
		const from = order.indexOf(source);
		const to = order.indexOf(target.pageId as string);
		if (from < 0 || to < 0) return;
		desktopPreferences.setDockOrder(moveEntry(order, from, to));
	}

	/**
	 * A right-click on the dock belongs to the dock, not to the desktop: without
	 * this the surface menu would open over a dock button (`DesktopShell`'s trigger
	 * is an ancestor of this element).
	 */
	function stopContextMenu(event: MouseEvent): void {
		event.stopPropagation();
	}
</script>

<!--
	The dock strip is a FLEX ITEM of the desktop column, not a floating layer.

	That is load-bearing (PR #34 / A4): `[data-desktop-windows]` is the flex sibling
	above this row, so the measured work area ENDS where the strip begins and a
	window whose bottom edge is clamped inside it can never be painted under the
	dock — the dock sits at `--z-dock`, so anything beneath it is unclickable. The
	strip is therefore transparent and content-sized, and the pill below is only a
	painted surface inside it.

	Both lists are `flex-nowrap`: a wrapping list would make the strip's height a
	function of how many windows are open, which resizes the work area AFTER a
	window was placed against the old height — the exact failure their
	`flex-initial` favourites section prevents from the other side.
-->
<div class="flex shrink-0 justify-center px-3 pb-2 pt-1">
	<nav
		data-desktop-dock
		aria-label={i18n.t('desktop.dockLabel')}
		oncontextmenu={stopContextMenu}
		class="{Z.dock} flex w-fit max-w-full items-end gap-2 rounded-2xl border border-border/70 bg-card/85 px-2 py-1.5 shadow-[var(--raised-shadow)] backdrop-blur-md"
	>
		<section data-desktop-dock-favourites aria-label={i18n.t('desktop.dockFavourites')} class="min-w-0 flex-initial">
			<h2 class="sr-only">{i18n.t('desktop.dockFavourites')}</h2>
			<ul class="flex flex-nowrap items-start gap-0.5 overflow-x-auto" ondragover={acceptDrop}>
				{#each favourites as item (item.pageId)}
					{@const Icon = item.icon}
					<li
						class="min-w-0"
						draggable="true"
						data-dock-favourite-item={item.pageId}
						ondragstart={(event) => startFavouriteDrag(event, item)}
						ondragover={acceptDrop}
						ondrop={(event) => dropOnFavourite(event, item)}
					>
						<Button
							variant="ghost"
							size="sm"
							draggable="true"
							data-desktop-app={item.pageId}
							data-dock-favourite={item.pageId}
							onclick={() => onopen(item.pageId)}
							class="desk-touch h-auto w-16 flex-col gap-1 rounded-lg px-0.5 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<Icon size={18} aria-hidden="true" />
							<span class="w-full truncate text-center text-xs font-medium leading-tight">{item.label}</span>
						</Button>
					</li>
				{/each}
			</ul>
		</section>

		{#if running.length > 0}
			<section
				data-desktop-dock-running
				aria-label={i18n.t('desktop.dockRunning')}
				class="min-w-0 flex-initial max-w-56 border-l border-border/70 pl-1.5"
			>
				<h2 class="sr-only">{i18n.t('desktop.dockRunning')}</h2>
				<ul class="flex flex-nowrap items-start gap-1 overflow-x-auto">
					{#each running as win (win.windowId)}
						{@const active = desktop.isWindowFocused(win.windowId)}
						<li class="min-w-0">
							<Button
								variant={active ? 'secondary' : 'ghost'}
								size="xs"
								data-dock-window={win.windowId}
								data-dock-window-app={win.appId}
								data-dock-window-state={win.state}
								data-dock-window-active={active ? 'true' : 'false'}
								aria-pressed={active}
								onclick={() => activate(win.windowId)}
								class="desk-touch desktop-chip-enter max-w-40 justify-start"
							>
								<span class="truncate">{windowTitle(win)}</span>
								{#if win.state === 'minimized'}
									<span class="size-1.5 rounded-full bg-muted-foreground" aria-hidden="true"
									></span>
									<span class="sr-only">{i18n.t('desktop.minimized')}</span>
								{/if}
							</Button>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</nav>
</div>
