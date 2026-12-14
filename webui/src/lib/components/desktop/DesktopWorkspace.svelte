<!--
	The desktop workspace: the status strip, the icon area, the window layer and
	the one bottom bar. Extracted from routes/desktop/+page.svelte so a route can
	host the SAME workspace (P0 of docs/desktop-consolidation-plan.md).

	The page still OWNS the state and the derivations (`windows`, `gridItems`,
	`openPage`, `applyBounds` …) and passes them in, so there is exactly one
	implementation of every rule. The markup here is byte-for-byte the markup that
	used to live in the page: the `data-desktop-*` contract the browser gates
	assert on did not move, which is the whole reason this extraction is safe.
-->
<script lang="ts">
	import { LayoutGrid } from '@lucide/svelte';
	import EmptyState from '$lib/components/ui/empty-state.svelte';
	import { Button } from '$lib/components/ui/button';
	import DesktopAppList from '$lib/components/desktop/DesktopAppList.svelte';
	import DesktopDock from '$lib/components/desktop/DesktopDock.svelte';
	import DesktopIcon from '$lib/components/desktop/DesktopIcon.svelte';
	import DesktopNoticeCenter from '$lib/components/desktop/DesktopNoticeCenter.svelte';
	import DesktopOverview from '$lib/components/desktop/DesktopOverview.svelte';
	import DesktopTaskbar from '$lib/components/desktop/DesktopTaskbar.svelte';
	import WindowFrame from '$lib/components/desktop/WindowFrame.svelte';
	import { acceptDrop, APP_DRAG_TYPE, setDragPayload } from '$lib/components/desktop/drag';
	import type { AppInitial } from '$lib/components/desktop/context';
	import {
		type DesktopCatalogueItem,
		type DesktopCatalogueSection
	} from '$lib/desktop-entry';
	import type { SystemStatus } from '$lib/types';
	import { desktop, zIndexOf, type DesktopWindow, type WindowBounds } from '$lib/desktop.svelte';
	import type { DesktopPageId, DockItem } from '$lib/appRegistry';
	import { i18n } from '$lib/i18n/i18n.svelte';

	let {
		shellStatus,
		problemCount,
		statusDot,
		gridItems,
		windows,
		paintedWindows,
		tiled,
		slotFor,
		canOpen,
		applyBounds,
		openPage,
		openApp,
		reorderIconTo,
		catalogue,
		openCatalogueItem,
		derivedItems,
		noPinned = false,
		launcherOpen = $bindable(false),
		windowsLayer = $bindable(undefined)
	}: {
		shellStatus: SystemStatus | null;
		problemCount: number;
		statusDot: string;
		gridItems: DockItem[];
		windows: DesktopWindow[];
		paintedWindows: DesktopWindow[];
		tiled: boolean;
		slotFor: (index: number, count: number) => WindowBounds;
		canOpen: (pageId: DesktopPageId) => boolean;
		applyBounds: (windowId: string, bounds: WindowBounds, persist: boolean) => void;
		openPage: (pageId: DesktopPageId) => void;
		openApp: (appId: string, initial?: AppInitial) => string | null;
		reorderIconTo: (targetId: string, event: DragEvent) => void;
		catalogue: DesktopCatalogueSection[];
		openCatalogueItem: (item: DesktopCatalogueItem) => void;
		derivedItems: DockItem[];
		/** True when nothing is pinned yet: the icon area then invites instead of apologising. */
		noPinned?: boolean;
		launcherOpen?: boolean;
		windowsLayer?: HTMLDivElement | undefined;
	} = $props();

</script>

		<div class="relative flex min-h-0 flex-1 flex-col">
			<!--
				The status bar (R2-08). The classic sidebar carried the system status
				band, the clock and the version footer; on the desktop those entry
				points live here. This is a LINK to the surfaces that own the detail, not
				a second implementation of them: `system.status` is the shell's single
				poller, delivered through `SHELL_STATUS_CONTEXT`, and clicking through
				goes to `/operations` and `/alerts`, which own the real pages.

				The persistent notices are NOT rendered here as rows (they used to float
				over the wallpaper at `bottom-28 right-3`): the strip carries one compact
				indicator with the count, and `DesktopNoticeCenter` opens the list.
			-->
			<div
				data-desktop-topbar
				role="group"
				aria-label={i18n.t('desktop.topbarLabel')}
				class="flex h-9 shrink-0 items-center gap-1.5 px-3"
			>
				<a
					href="/operations"
					data-desktop-status
					data-visual-volatile
					class="flex min-w-0 items-center gap-1.5 px-1 py-0.5 text-xs leading-none text-muted-foreground no-underline transition-colors hover:text-foreground"
				>
					<span class="h-2 w-2 shrink-0 rounded-full {statusDot}" aria-hidden="true"></span>
					<span class="truncate">{shellStatus?.headline ?? i18n.t('nav.operations')}</span>
				</a>
				{#if problemCount > 0 && shellStatus}
					<a
						href="/alerts"
						data-desktop-problems
						data-visual-volatile
						class="px-1 py-0.5 text-xs leading-none text-muted-foreground no-underline transition-colors hover:text-foreground"
					>
						{i18n.t('status.counts', {
							critical: shellStatus.critical_count,
							warning: shellStatus.warning_count
						})}
					</a>
				{/if}
				<div class="ml-auto flex items-center gap-1.5">
					<DesktopNoticeCenter />
				</div>
			</div>

			<!--
				The icon area: EVERY windowable app this role may open, in the operator's
				own order, laid out as a desktop icon area — a column of five that grows
				rightwards — instead of one long row pinned to the top-left corner.

				Arranging is a real gesture (drop tile A on tile B) and a real preference
				(`dockOrder`), not a hidden capability: the hint line above the tiles says
				so, and the tiles carry `cursor-grab`. Dropping a tile on the desktop-items
				strip above pins it instead — same payload, different drop target.

				It is also the empty state of the desk: with nothing open the surface is
				the grid, and the icon area is what the operator clicks through.
			-->
			<div
				class="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-1"
				data-desktop-icon-area
			>
				<div class="flex min-h-full min-w-0 items-start gap-5">
				<div class="w-fit max-w-full shrink-0">
				<div class="mb-2 w-fit max-w-full space-y-0.5 px-1">
					<h2 class="text-xs font-medium text-foreground/80">{i18n.t('desktop.gridLabel')}</h2>
					<p data-desktop-arrange-hint class="text-xs text-muted-foreground">
						{i18n.t('desktop.arrangeHint')}
					</p>
				</div>
				{#if gridItems.length === 0}
					<!--
						Two different empty states, because they mean different things:
						"this role may open nothing" is a permissions fact, while "you
						have pinned nothing" is an invitation. The second one is what a
						fresh install shows now that the icon area lists PINNED apps
						instead of every app (docs/ui-design-system.md §2, D2).
					-->
					<div data-desktop-empty class="m-4 space-y-2">
						{#if noPinned}
							<p data-desktop-pin-empty class="text-sm font-medium text-foreground">{i18n.t('desktop.pinEmpty.title')}</p>
							<p class="text-sm text-muted-foreground">{i18n.t('desktop.pinEmpty.body')}</p>
							<Button variant="outline" size="sm" onclick={() => (launcherOpen = true)}>
								{i18n.t('desktop.pinEmpty.action')}
							</Button>
						{:else}
							<p class="text-sm text-muted-foreground">{i18n.t('desktop.noApps')}</p>
						{/if}
					</div>
				{:else}
					<ul
						class="grid w-fit grid-flow-col grid-rows-5 auto-cols-[5.5rem] content-start justify-start gap-x-2 gap-y-1.5"
					>
						{#each gridItems as item (item.pageId)}
							<li
								class="min-w-0 cursor-grab active:cursor-grabbing"
								data-desktop-grid-item={item.pageId}
								draggable="true"
								ondragstart={(event) => setDragPayload(event, APP_DRAG_TYPE, item.pageId as string)}
								ondragover={acceptDrop}
								ondrop={(event) => reorderIconTo(item.pageId as string, event)}
							>
								<DesktopIcon {item} onopen={openPage} />
							</li>
						{/each}
					</ul>
				{/if}
				</div>
				{#if windows.length === 0}
					<DesktopOverview />
				{/if}
				</div>
			</div>

			<!--
				The empty-desk hint. It is the workspace's empty state, not a caption on
				the bar: centred in the icon area, subtle, inert, and GONE the moment a
				window exists (a desktop with windows does not need to be told how to
				start).
			-->
			{#if windows.length === 0 && gridItems.length > 0}
				<div
					data-desktop-workspace-hint
					class="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 px-6 md:hidden"
				>
					<EmptyState
						icon={LayoutGrid}
						title={i18n.t('desktop.emptyDeskTitle')}
						body={i18n.t('desktop.emptyDesk')}
					/>
				</div>
			{/if}

			<!--
				The window layer. It is always mounted (even with zero windows) because
				it is the element the workspace is measured from; `pointer-events-none`
				keeps an empty layer from swallowing clicks meant for the icon grid, and
				each frame turns pointer events back on for its own box.

				It is also the WORK AREA: it is a flex child (`flex-1`) of the column
				that ends where the bottom bar begins, so the measured workspace is the
				row ABOVE the bar and never includes it. That is the only reason the dock
				can be painted at `--z-dock` (above the frames) without stealing window
				clicks — and it only holds because `clampBounds` keeps every window's
				bottom edge inside this box (`WINDOW_BOTTOM_ROOM` leaves a new window room
				below). Anything that lets the bar's height depend on how many windows are
				open would resize this box after a window was placed in it; the dock
				therefore keeps its lists on one row.

				Minimized windows are NOT rendered at all: `{#if win.state !== 'minimized'}`
				is what makes "minimize" a suspend (the hosted page unmounts, its
				`onDestroy` runs, its timers and sockets stop) instead of a CSS hide
				(DESKTOP.md §4.7). The `paintedWindows` derivation above is the same rule
				expressed as data: a suspended window is not in the list at all.

				On a TABLET (R2.1-07) every window is handed a slot rectangle:
				`clampBounds(tiledBounds(index, count, workspace))`. Two windows are
				the split view. The frame draws no drag and no resize handles for a
				layout-owned rectangle, so there is no free-form geometry to fight a
				finger with — the same desktop, tiled.
			-->
			<div
				data-desktop-windows
				bind:this={windowsLayer}
				class="pointer-events-none absolute inset-0"
			>
				{#each paintedWindows as win, index (win.windowId)}
					<WindowFrame
						{win}
						rect={tiled ? slotFor(index, paintedWindows.length) : null}
						active={desktop.isWindowFocused(win.windowId)}
						z={zIndexOf(windows, win.windowId)}
						canOpen={canOpen(win.pageId)}
						workspace={desktop.workspace}
						onfocus={() => desktop.focusWindow(win.windowId)}
						onminimize={() => desktop.minimizeWindow(win.windowId)}
						onclose={() => desktop.closeWindow(win.windowId)}
						onmaximize={() => desktop.maximizeWindow(win.windowId)}
						onrestore={() => desktop.restoreSize(win.windowId)}
						onbounds={(bounds, persist) => applyBounds(win.windowId, bounds, persist)}
						onsnap={(edge) => desktop.snapWindow(win.windowId, edge)}
						onopen={(appId, initial) => openApp(appId, initial)}
						ontitle={(title) => desktop.setWindowTitle(win.windowId, title)}
					/>
				{/each}
			</div>

			<!--
				The application list (R2-08): the FULL catalogue this role may open,
				grouped by the navigation's own categories, from `$lib/appRegistry`'s
				single derivation (`resolveNavigation()` ∩ `canOpenPage`). A row that the
				registry can host opens a WINDOW; every other row is an anchor to its
				classic route, so the desktop is not a curated subset of the product any
				more.

				Dismissal stays what it was: a labelled region, closed by its own button
				and by the backdrop — both real controls. The dismiss key is left to the
				shell's single arbiter (`$lib/dismiss-stack.ts`), which has no desktop
				case by design (§4.4 / C7).

				The SAME component is the phone's "Apps" sheet (one list, two entry
				points), so the catalogue cannot drift between the widths.
			-->
			<DesktopAppList
				open={launcherOpen}
				sections={catalogue}
				onopen={openCatalogueItem}
				onclose={() => (launcherOpen = false)}
			/>
		</div>

		<!--
			ONE bottom bar: the application-list trigger, the dock (favourites + the
			folded rest + running windows, one entry per window instance) and "close
			all". The old split — a dock pill above a second, taller strip whose only
			content was the launcher and an empty-state sentence — drew the same window
			list twice and left a bar that read as empty.

			This is the desktop/tablet presentation; the phone draws the same dock as
			a thumb bar (`PhoneDockBar`) because a 375px screen has room for
			`navLimit` destinations and no room for a "more apps" fold. Same contract,
			same derivation, one model — a presentation per width, not a second bar.
		-->
		<DesktopTaskbar
			{windows}
			onlauncher={() => (launcherOpen = !launcherOpen)}
			oncloseall={() => desktop.closeAllWindows()}
		>
			{#snippet dock()}
				<DesktopDock items={derivedItems} onopen={openPage} />
			{/snippet}
		</DesktopTaskbar>
