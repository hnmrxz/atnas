<script lang="ts">
	import { ChevronDown, ChevronUp } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { windowTitle, type DockItem } from '$lib/appRegistry';
import { appTileStyle } from '$lib/desktop-tones';
	import DomainGlyph from '$lib/components/DomainGlyph.svelte';
	import { desktop } from '$lib/desktop.svelte';
	import { moveEntry, orderByPreference } from '$lib/desktop-preferences';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import { DOCK_DRAG_TYPE, acceptDrop, readDragPayload, setDragPayload } from './drag';
	import { desktopPreferences } from './preferences.svelte';

	/**
	 * The dock: FAVOURITES + RUNNING windows, plus the folded rest of the app set.
	 *
	 * ## The rule (this is the answer to "the dock duplicates the icon grid")
	 *
	 *   desktop grid   every windowable app the role may open, in the operator's
	 *                  own order (`dockOrder`), draggable to reorder and as the
	 *                  drop source for "pin to the desktop".
	 *   dock           the FAVOURITES rail (`dockFavourites`), the RUNNING windows,
	 *                  and — folded behind one labelled control — every other app
	 *                  the role may open.
	 *
	 * That is the difference between "the same nine apps twice" and two surfaces
	 * with two jobs: the grid is the workspace area, the dock is the always-visible
	 * rail. It is deliberately NOT solved by removing apps from the dock:
	 * DESKTOP.md §4.3 (BLOCKER) makes the dock a *view* of `resolveNavigation()`,
	 * never a second visibility list, and the acceptance gate asserts that the
	 * dock's app set EQUALS the role's windowable set (flow `dock`). So the dock
	 * keeps every app in its DOM — the non-favourites are simply collapsed into
	 * `data-desktop-dock-more`, which is one click away and is what keeps the rail
	 * short on a fresh profile. Nothing here re-lists an app: favourites, the more
	 * group and the grid all come from the same `deriveDockItems()` output.
	 *
	 * ## Two groups, two meanings
	 *
	 *   favourites   an app the operator keeps in the dock. Click = open (or focus
	 *                the existing `single` instance). Drag to reorder; the context
	 *                menu on an app tile adds/removes the membership.
	 *   running      ONE ENTRY PER WINDOW INSTANCE (`data-dock-window`), so two
	 *                `/files` windows are two entries, each labelled with its own
	 *                directory by `windowTitle()`. Click = focus an open window, or
	 *                restore a minimized one. These entries also carry the
	 *                taskbar contract (`data-taskbar-window` + `data-window-state`)
	 *                because the taskbar and the dock used to draw the same list
	 *                twice; the running group is now the one list.
	 *
	 * The running group marks a minimized window with a dot AND an `sr-only` word
	 * (a dot alone is a colour-only signal) and publishes
	 * `data-dock-window-state`/`data-window-state` so the state is inspectable
	 * without reading styles.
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
	 * `flex-initial` makes the favourites take the width they need and gives the
	 * remaining width to the running group. Opening the first window therefore
	 * adds a chip without changing the dock's height, and the measured workspace
	 * stays stable.
	 *
	 * ## Touch (R2.1-07), merged with the rule above
	 *
	 * Every launchable / focusable control carries `.desk-touch`, so on a tablet
	 * (where this same rail is the bottom navigation) it is a 44px target instead
	 * of a mouse-sized one. `app.css` gates that rule on `data-layout-mode`, i.e.
	 * on the ONE layout contract, not on a media query: at 1440px the dock is
	 * exactly the desktop rail it was, and `desk-touch` changes nothing.
	 *
	 * ## Drag-to-reorder favourites
	 *
	 * HTML5 drag on the `<li>`: dropping favourite A onto favourite B moves A to
	 * B's position and persists the whole favourite order. Keyboard equivalence is
	 * the app tile's context menu. What a NODE test can prove is the ordering
	 * arithmetic (`moveEntry`/`orderByPreference`); whether a real drag fires
	 * `dragstart`/`drop` is a browser claim.
	 */
	let { items, onopen }: {
		items: DockItem[];
		onopen: (pageId: DockItem['pageId']) => void;
	} = $props();

	let moreOpen = $state(false);

	/**
	 * The favourite membership, restricted to what the derivation still offers.
	 *
	 * A stored id the role may no longer open is simply not rendered — the dock
	 * cannot resurrect a page the derivation dropped (§4.3). An EMPTY membership
	 * is legal and renders no favourite group at all.
	 */
	const favouriteIds = $derived(new Set(desktopPreferences.dockFavourites));

	const favourites = $derived(
		orderByPreference(
			items.filter((item) => favouriteIds.has(item.pageId as string)),
			desktopPreferences.dockOrder,
			(item) => item.pageId
		)
	);

	/** Every app the derivation offers that is not a favourite: the folded group. */
	const more = $derived(
		orderByPreference(
			items.filter((item) => !favouriteIds.has(item.pageId as string)),
			desktopPreferences.dockOrder,
			(item) => item.pageId
		)
	);

	/**
	 * The app icon by page id, for the running chips.
	 *
	 * A running window is labelled with its own directory (`windowTitle`), which
	 * for a `files` window is the only way to tell two of them apart — but the
	 * icon is what makes the chip scannable at a glance and what ties it to the
	 * favourite/desktop tile of the same app. It comes from the same derivation
	 * (no second icon list) and is `aria-hidden`: the name is the text.
	 */
	const iconByPage = $derived(new Map(items.map((item) => [item.pageId as string, item.icon])));

	const favouriteCount = $derived(favourites.length);
	const moreCount = $derived(more.length);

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
	The dock strip is a FLEX ITEM of the bottom bar, not a floating layer.

	That is load-bearing (PR #34 / A4): `[data-desktop-windows]` is the flex sibling
	above this row, so the measured work area ENDS where the strip begins and a
	window whose bottom edge is clamped inside it can never be painted under the
	dock — the dock sits at `--z-dock`, so anything beneath it is unclickable. The
	strip is therefore transparent and content-sized, and the pill below is only a
	painted surface inside it.

	Both lists are `flex-nowrap`: a wrapping list would make the strip's height a
	function of how many windows are open, which resizes the work area AFTER a
	window was placed against the old height.
-->
<nav
	data-desktop-dock
	aria-label={i18n.t('desktop.dockLabel')}
	oncontextmenu={stopContextMenu}
	class="{Z.dock} flex w-fit max-w-full items-center gap-2 px-1 py-0.5"
>
	{#if favouriteCount > 0}
		<section data-desktop-dock-favourites aria-label={i18n.t('desktop.dockFavourites')} class="shrink-0">
			<h2 class="sr-only">{i18n.t('desktop.dockFavourites')}</h2>
			<ul class="flex flex-nowrap items-start gap-0.5" ondragover={acceptDrop}>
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
							class="desk-touch h-12 w-12 flex-col gap-0.5 rounded-[8px] px-1 text-muted-foreground hover:bg-accent hover:text-foreground lg:w-24"
							title={item.label}
						>
							<span class="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" style={appTileStyle(item.pageId)} aria-hidden="true">
								<DomainGlyph id={item.pageId} size={14} />
							</span>
							<!--
								v2 «档案台» §Dock: the system five carry their name, the app area
								does not. Five monochrome glyphs at 19px are not distinguishable
								enough to be the only label a household has for "Files" versus
								"Filesystems"; the name costs 12px of a 68px bar.
							-->
							<span class="hidden max-w-full truncate text-xs leading-none lg:inline">{item.label}</span>
						</Button>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if moreCount > 0}
		<!--
			The folded remainder of the derivation: same apps, same labels, same
			source — collapsed so the dock stays a rail rather than a second copy of
			the grid. The toggle is a real control in the dock; the group is present
			in the DOM either way, which is what keeps "the dock offers every app
			the role may open" true at every level of the stack.
		-->
		<section
			data-desktop-dock-more
			data-desktop-dock-more-open={moreOpen ? 'true' : 'false'}
			aria-label={i18n.t('desktop.dockMoreLabel')}
			class="flex shrink-0 items-center gap-0.5 border-l border-border/70 pl-1.5"
		>
			<h2 class="sr-only">{i18n.t('desktop.dockMoreLabel')}</h2>
			<ul
				class="{(moreOpen ? 'flex' : 'hidden')} dock-noscrollbar flex-nowrap items-center gap-0.5 overflow-x-auto"
				ondragover={acceptDrop}
			>
				{#each more as item (item.pageId)}
					{@const Icon = item.icon}
					<li class="min-w-0">
						<Button
							variant="ghost"
							size="sm"
							data-desktop-app={item.pageId}
							data-dock-more-item={item.pageId}
							onclick={() => onopen(item.pageId)}
							class="desk-touch size-10 rounded-[8px] text-muted-foreground hover:bg-accent hover:text-foreground"
							title={item.label}
						>
							<span class="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" style={appTileStyle(item.pageId)} aria-hidden="true">
								<DomainGlyph id={item.pageId} size={14} />
							</span>
							<span class="sr-only">{item.label}</span>
						</Button>
					</li>
				{/each}
			</ul>
			<Button
				variant="ghost"
				size="icon-sm"
				data-desktop-dock-more-trigger
				aria-expanded={moreOpen}
				aria-label={i18n.t('desktop.dockMore', { count: moreCount })}
				title={i18n.t('desktop.dockMore', { count: moreCount })}
				onclick={() => (moreOpen = !moreOpen)}
				class="desk-touch text-muted-foreground hover:bg-accent hover:text-foreground"
			>
				{#if moreOpen}
					<ChevronDown size={16} aria-hidden="true" />
				{:else}
					<ChevronUp size={16} aria-hidden="true" />
				{/if}
			</Button>
		</section>
	{/if}

	{#if running.length > 0}
		<section
			data-desktop-dock-running
			aria-label={i18n.t('desktop.dockRunning')}
			class="min-w-0 flex-1 border-l border-border/70 pl-2"
		>
			<h2 class="sr-only">{i18n.t('desktop.dockRunning')}</h2>
			<div class="flex min-w-0 items-center gap-1.5">
				<span aria-hidden="true" class="shrink-0 select-none text-xs font-medium text-muted-foreground">{i18n.t('desktop.dockWindows')}</span>
				<ul class="dock-noscrollbar flex flex-nowrap items-center gap-1 overflow-x-auto">
				{#each running as win (win.windowId)}
					{@const active = desktop.isWindowFocused(win.windowId)}
					{@const AppIcon = iconByPage.get(win.pageId as string)}
					<li class="min-w-0">
						<Button
							variant="ghost"
							size="xs"
							data-taskbar-window={win.windowId}
							data-taskbar-app={win.appId}
							data-window-state={win.state}
							data-taskbar-active={active ? 'true' : 'false'}
							data-dock-window={win.windowId}
							data-dock-window-app={win.appId}
							data-dock-window-state={win.state}
							data-dock-window-active={active ? 'true' : 'false'}
							aria-pressed={active}
							onclick={() => activate(win.windowId)}
							class="desk-touch desktop-chip-enter relative flex size-9 shrink-0 items-center justify-center rounded-full border {active ? 'border-ring bg-ring/15 text-ring' : 'border-border/80 bg-card text-muted-foreground hover:border-ring/50 hover:text-foreground'}"
								title={windowTitle(win)}
						>
							{#if AppIcon}
								<AppIcon size={13} aria-hidden="true" />
							{/if}
							<span class="sr-only">{windowTitle(win)}</span>
							{#if active}
								<span class="absolute -bottom-0.5 left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-ring" aria-hidden="true"></span>
							{/if}
							{#if win.state === 'minimized'}
								<span class="size-1.5 rounded-full bg-muted-foreground" aria-hidden="true"></span>
								<span class="sr-only">{i18n.t('desktop.minimized')}</span>
							{/if}
						</Button>
					</li>
				{/each}
				</ul>
					<details class="relative shrink-0" data-dock-window-switcher>
						<summary
							class="desk-touch flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-full text-muted-foreground marker:hidden hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							aria-label={i18n.t('desktop.dockWindows')}
							title={i18n.t('desktop.dockWindows')}
						>
							<span aria-hidden="true" class="text-base leading-none">⋯</span>
						</summary>
						<div
							class="absolute bottom-full right-0 mb-2 w-64 rounded-xl border border-border bg-popover p-1 text-sm text-popover-foreground shadow-[var(--raised-shadow)]"
						>
							<ul class="dock-noscrollbar max-h-72 overflow-y-auto">
								{#each running as win (win.windowId)}
									<li>
										<Button
											variant="ghost"
											size="sm"
											class="w-full justify-between gap-2"
											onclick={() => activate(win.windowId)}
										>
											<span class="min-w-0 flex-1 truncate">{windowTitle(win)}</span>
											<span class="shrink-0 text-xs text-muted-foreground">{win.state}</span>
										</Button>
									</li>
								{/each}
							</ul>
						</div>
					</details>
			</div>
		</section>
	{/if}
</nav>
