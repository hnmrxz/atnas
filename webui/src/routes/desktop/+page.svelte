<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		canOpenDesktopPage,
		deriveDockItems,
		isDesktopPageId,
		type DesktopPageId
	} from '$lib/appRegistry';
	import DesktopDock from '$lib/components/desktop/DesktopDock.svelte';
	import DesktopIcon from '$lib/components/desktop/DesktopIcon.svelte';
	import DesktopNoticeCenter from '$lib/components/desktop/DesktopNoticeCenter.svelte';
	import DesktopShell from '$lib/components/desktop/DesktopShell.svelte';
	import DesktopTaskbar from '$lib/components/desktop/DesktopTaskbar.svelte';
	import WindowFrame from '$lib/components/desktop/WindowFrame.svelte';
	import { acceptDrop, APP_DRAG_TYPE, readDragPayload, setDragPayload } from '$lib/components/desktop/drag';
	import { desktopPreferences } from '$lib/components/desktop/preferences.svelte';
	import { sanitizeInitial, type AppInitial } from '$lib/components/desktop/context';
	import {
		CLASSIC_HOME,
		SHELL_STATUS_CONTEXT,
		desktopCatalogue,
		type DesktopCatalogueItem,
		type ShellStatusContext
	} from '$lib/desktop-entry';
	import { moveEntry, orderByPreference } from '$lib/desktop-preferences';
	import { desktop, zIndexOf, type WindowBounds } from '$lib/desktop.svelte';
	import { workspaceFromRect } from '$lib/desktop-geometry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';
	import { Z } from '$lib/z';
	import { Button } from '$lib/components/ui/button';
	import { ChevronRight, LayoutDashboard } from '@lucide/svelte';

	/**
	 * `/desktop` — the desktop shell (DESKTOP.md R2, default entry since R2-08).
	 *
	 * A route that renders the shell's own pages as icons, dock items and real
	 * windows. It does not replace `+layout.svelte` and does not touch any other
	 * route: the two browser gates that encode the sidebar metaphor (86 + 75
	 * assertions) stay green, unchanged, because `/` still renders the classic
	 * dashboard and the desktop is additive. What R2-08 changes is only WHO GETS
	 * HERE AFTER LOGGING IN (`$lib/desktop-entry.ts`), not what any route is.
	 *
	 * Role and host capability come from the shell's own navigation context
	 * (`NAVIGATION_CONTEXT`), the same object `/menu` reads — not from a second
	 * fetch. When the context is missing (a component rendered outside the shell,
	 * or the server render in a unit test) the role is `null`, and a `null` role
	 * opens NOTHING: `canOpenDesktopPage()` denies it (DESKTOP.md §4.1).
	 *
	 * What this page owns:
	 *
	 *   - the workspace: the window layer is measured with a `ResizeObserver` and
	 *     handed to the store, which re-clamps every window when the surface
	 *     changes (C5). Measuring the LAYER rather than the viewport is what makes
	 *     the desktop a panel inside the shell instead of a full-screen takeover;
	 *   - the status bar: the entry points the sidebar's status band used to
	 *     carry, rendered from the SAME snapshot through `SHELL_STATUS_CONTEXT`
	 *     (no second `system.status` poller), the persistent-notice indicator, and
	 *     the mode switch back to the classic console;
	 *   - the icon area: every windowable app, in the operator's own order,
	 *     draggable to reorder (one gesture, one persisted order) and the drop
	 *     source for "pin to the desktop";
	 *   - the launcher: the FULL application catalogue, grouped by the navigation's
	 *     own categories (R2-08). Windowable pages open a window, everything else
	 *     links to its classic route — one `resolveNavigation()` derivation, no
	 *     second icon list;
	 *   - the frame stack, in store order (C1's `order`), with minimized windows
	 *     left OUT of the DOM so the hosted page actually unmounts (§4.7);
	 *   - the key map of C7: `Ctrl/Cmd+W` closes the focused window. The browser's
	 *     own close-tab key is deliberately not handled here — windows are not on
	 *     the dismiss stack, so the topmost palette/drawer/popover keeps it.
	 */
	const navigationContext: NavigationContext =
		getContext<NavigationContext>(NAVIGATION_CONTEXT) ?? { kvmAvailable: false, role: null };

	/**
	 * The shell's live `system.status` snapshot (the sidebar band's source). This
	 * page renders the same data in its top bar instead of polling the RPC again:
	 * one poller, two renderings, no way for the two to disagree.
	 */
	const statusContext = getContext<ShellStatusContext>(SHELL_STATUS_CONTEXT);
	const shellStatus = $derived(statusContext?.status ?? null);

	let launcherOpen = $state(false);
	/** The layer the windows are painted in; also what the workspace is measured from. */
	let windowsLayer = $state<HTMLDivElement | undefined>(undefined);

	const capabilities = $derived({ kvmAvailable: navigationContext.kvmAvailable });
	const derivedItems = $derived(deriveDockItems(navigationContext));
	/**
	 * The icon area's order: the operator's own (`dockOrder`), then the derived
	 * order. One list, so arranging the grid and reordering the dock cannot
	 * disagree about what order the apps are in.
	 */
	const gridItems = $derived(
		orderByPreference(
			derivedItems,
			desktopPreferences.dockOrder,
			(item) => item.pageId as string
		)
	);
	/** The whole application catalogue, by category, for the launcher (R2-08). */
	const catalogue = $derived(
		desktopCatalogue(navigationContext, {
			// The window gate is the registry's, not this page's: `isDesktopPageId`
			// says the host knows how to mount the page, `canOpenDesktopPage` says
			// this role may. Both must agree before a row becomes a window.
			canWindow: (pageId) =>
				isDesktopPageId(pageId) &&
				canOpenDesktopPage(navigationContext.role, pageId, capabilities)
		})
	);
	const windows = $derived(desktop.windows);

	/**
	 * Status colours by semantic token, not by palette class: the exact hue is the
	 * visual system's business, and the design-system ratchet counts hard-coded
	 * palette utilities.
	 */
	const statusDot = $derived(
		shellStatus?.level === 'critical'
			? 'bg-destructive'
			: shellStatus?.level === 'activity'
				? 'bg-primary'
				: 'bg-primary/50'
	);
	const problemCount = $derived(
		(shellStatus?.critical_count ?? 0) + (shellStatus?.warning_count ?? 0)
	);

	function canOpen(pageId: DesktopPageId): boolean {
		return canOpenDesktopPage(navigationContext.role, pageId, capabilities);
	}

	/**
	 * The only path from a click (or a hosted view) to a window: registry id +
	 * live gate + store. There is no component-path or URL-derived entry point.
	 *
	 * `initial` reaches `openWindow` explicitly, which is what makes two `/files`
	 * windows with different directories safe (C4): neither reads the URL.
	 */
	function openApp(appId: string, initial?: AppInitial): string | null {
		if (!isDesktopPageId(appId)) return null;
		if (!canOpen(appId)) return null;
		const windowId = desktop.openWindow(appId, initial);
		launcherOpen = false;
		return windowId;
	}

	/** Dock/icon/launcher click: the page id is already a registry id. */
	function openPage(pageId: DesktopPageId): void {
		openApp(pageId);
	}

	/**
	 * One catalogue row was activated.
	 *
	 * A windowable row opens a window; every other row is a link to its classic
	 * route and navigates there (the component renders it as an anchor, so this
	 * is only the window half). A row whose page turned out not to be windowable
	 * between render and click does nothing rather than guessing.
	 */
	function openCatalogueItem(item: DesktopCatalogueItem): void {
		if (!item.windowed || !isDesktopPageId(item.pageId)) return;
		openPage(item.pageId);
	}

	/**
	 * Reorder the icon area: dropping tile A onto tile B means "A takes B's
	 * place". The payload is the same app id the tile publishes for "pin to the
	 * desktop"; only the drop TARGET decides whether it means reorder (a grid tile)
	 * or pin (the desktop-items strip).
	 *
	 * The whole resulting order is written, so a later role change cannot leave a
	 * half-applied permutation behind; `orderByPreference` then keeps unmentioned
	 * apps in derived order, i.e. an app that arrives in a future release lands at
	 * the end instead of jumping to the front.
	 */
	function reorderIconTo(targetId: string, event: DragEvent): void {
		const sourceId = readDragPayload(event, APP_DRAG_TYPE);
		if (!sourceId || sourceId === targetId) return;
		event.preventDefault();
		const order = gridItems.map((item) => item.pageId as string);
		const from = order.indexOf(sourceId);
		const to = order.indexOf(targetId);
		if (from < 0 || to < 0) return;
		desktopPreferences.setDockOrder(moveEntry(order, from, to));
	}

	/**
	 * One gesture = two store operations, but ONE persistence write: the resize is
	 * applied with `persist: false` and only the final `move` (or the final frame
	 * of the gesture) writes. This keeps `localStorage` out of the animation loop
	 * (C5: persist on pointerup).
	 */
	function applyBounds(windowId: string, bounds: WindowBounds, persist: boolean): void {
		desktop.resizeWindow(windowId, bounds.w, bounds.h, { persist: false });
		desktop.moveWindow(windowId, bounds.x, bounds.y, { persist });
	}

	/**
	 * C7's key map, the only part of it a window manager owns here.
	 *
	 * `Ctrl/Cmd+W` closes the FOCUSED window. There is no dirty-state tracking in
	 * the hosted pages yet, so "confirm when there are unsaved changes" has nothing
	 * to consult; closing is immediate, exactly like the window's close button.
	 *
	 * The dismiss key is absent ON PURPOSE: windows do not register on the dismiss
	 * stack, and the shell's single document listener keeps closing only the top
	 * palette/drawer/popover. Note that a browser may reserve `Ctrl+W` (it closes
	 * the tab in Chrome), so this handler is best-effort by nature; `preventDefault`
	 * is what we can do.
	 */
	function handleKeydown(event: KeyboardEvent): void {
		if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
		if (event.key.toLowerCase() !== 'w') return;
		const focused = desktop.focusedId;
		if (!focused) return;
		event.preventDefault();
		desktop.closeWindow(focused);
	}

	/** `/desktop?app=files&path=first` — the URL is read ONCE, as a launch seed. */
	function initialFromQuery(): AppInitial {
		const params = page.url.searchParams;
		return sanitizeInitial({
			path: params.get('path') ?? undefined,
			file: params.get('file') ?? undefined,
			template: params.get('template') ?? undefined
		});
	}

	function measureWorkspace(): void {
		const node = windowsLayer;
		if (!node) return;
		desktop.setWorkspace(workspaceFromRect({ width: node.clientWidth, height: node.clientHeight }));
	}

	onMount(() => {
		// Measure FIRST: the persisted rectangles are clamped against the real
		// surface, not against the default one, so a window restored on a smaller
		// screen is already inside it by the time it renders.
		measureWorkspace();
		// Apply the persisted set once. Every persisted window is re-validated
		// against the registry AND the live role (see `parsePersistedWindows`), so
		// a window restored from an admin session cannot appear for a read-only one.
		// The gate is re-evaluated on every hydrate, which is what makes a role
		// change drop the windows it revoked after the next reload.
		desktop.hydrate({
			allowed: (pageId) => canOpenDesktopPage(navigationContext.role, pageId, capabilities)
		});
		// Deep link: `/desktop?app=<appId>`. A `multi` app (files) opens a NEW
		// instance each time; a `single` app focuses the existing one. An id the
		// role may not open is ignored silently — the dock and the launcher are the
		// discoverable surfaces, and a refusal notice for a hand-typed parameter is
		// noise, not information.
		const requested = page.url.searchParams.get('app');
		if (isDesktopPageId(requested)) openApp(requested, initialFromQuery());

		const node = windowsLayer;
		if (!node) return;
		const observer = new ResizeObserver(() => measureWorkspace());
		observer.observe(node);
		return () => observer.disconnect();
	});
</script>

<!-- C7: `Ctrl/Cmd+W` closes the focused window. Nothing else here listens for keys. -->
<svelte:window onkeydown={handleKeydown} />

<!--
	The desktop's own heading. `sr-only`: a desktop surface has no place for a
	visible page title, but every route page must carry an `<h1>` (the
	design-system ratchet counts the ones that do not, and it is at its ceiling).
-->
<h1 class="sr-only">{i18n.t('desktop.title')}</h1>

<DesktopShell>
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
				class="flex min-w-0 items-center gap-1.5 rounded-full border border-border/70 bg-card/70 px-2 py-0.5 text-xs leading-none text-muted-foreground no-underline backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
			>
				<span class="h-2 w-2 shrink-0 rounded-full {statusDot}" aria-hidden="true"></span>
				<span class="truncate">{shellStatus?.headline ?? i18n.t('nav.operations')}</span>
			</a>
			{#if problemCount > 0 && shellStatus}
				<a
					href="/alerts"
					data-desktop-problems
					class="rounded-full border border-border/70 bg-card/70 px-2 py-0.5 text-xs leading-none text-muted-foreground no-underline backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
				>
					{i18n.t('status.counts', {
						critical: shellStatus.critical_count,
						warning: shellStatus.warning_count
					})}
				</a>
			{/if}
			<div class="ml-auto flex items-center gap-1.5">
				<DesktopNoticeCenter />
				<Button variant="ghost-border" size="xs" href={CLASSIC_HOME} data-desktop-classic-mode>
					<LayoutDashboard size={14} aria-hidden="true" />
					{i18n.t('desktop.classicMode')}
				</Button>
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
		-->
		<div
			class="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-1"
			data-desktop-icon-area
		>
			<div class="mb-1.5 flex w-fit max-w-full items-baseline gap-3 px-1">
				<h2 class="shrink-0 text-xs font-medium text-muted-foreground">{i18n.t('desktop.gridLabel')}</h2>
				<p data-desktop-arrange-hint class="truncate text-xs text-muted-foreground/70">
					{i18n.t('desktop.arrangeHint')}
				</p>
			</div>
			{#if gridItems.length === 0}
				<p data-desktop-empty class="m-4 text-sm text-muted-foreground">
					{i18n.t('desktop.noApps')}
				</p>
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

		<!--
			The empty-desk hint. It is the workspace's empty state, not a caption on
			the bar: centred in the icon area, subtle, inert, and GONE the moment a
			window exists (a desktop with windows does not need to be told how to
			start).
		-->
		{#if windows.length === 0 && gridItems.length > 0}
			<p
				data-desktop-workspace-hint
				class="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-muted-foreground/70"
			>
				{i18n.t('desktop.emptyDesk')}
			</p>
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
			(DESKTOP.md §4.7).
		-->
		<div
			data-desktop-windows
			bind:this={windowsLayer}
			class="pointer-events-none absolute inset-0"
		>
			{#each windows as win (win.windowId)}
				{#if win.state !== 'minimized'}
					<WindowFrame
						{win}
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
						onopen={(appId, initial) => openApp(appId, initial)}
						ontitle={(title) => desktop.setWindowTitle(win.windowId, title)}
					/>
				{/if}
			{/each}
		</div>

		<!--
			The application list (R2-08): the FULL catalogue this role may open,
			grouped by the navigation's own categories, from `$lib/appRegistry`'s
			single derivation (`resolveNavigation()` ∩ `canOpenPage`). A row that the
			registry can host opens a WINDOW; every other row is an anchor to its
			classic route, so the desktop is not a curated subset of the product any
			more. The previous component listed only the six windowable apps.

			Dismissal stays what it was: a labelled region, closed by its own button
			and by the backdrop — both real controls. The dismiss key is left to the
			shell's single arbiter (`$lib/dismiss-stack.ts`), which has no desktop
			case by design (§4.4 / C7).
		-->
		{#if launcherOpen}
			<div data-desktop-launcher-overlay class="absolute inset-0 {Z.overlay}">
				<Button
					variant="ghost"
					aria-label={i18n.t('desktop.launcherClose')}
					onclick={() => (launcherOpen = false)}
					class="absolute inset-0 h-full w-full rounded-none bg-foreground/20 hover:bg-foreground/25"
				></Button>
				<div
					data-desktop-launcher
					role="region"
					aria-label={i18n.t('desktop.launcherTitle')}
					class="absolute inset-x-6 bottom-6 top-14 overflow-auto rounded-xl border border-border bg-popover/95 p-4 shadow-[var(--raised-shadow)] backdrop-blur-md"
				>
					<div class="mb-2 flex items-center justify-between gap-2">
						<h2 class="text-sm font-semibold">{i18n.t('desktop.launcherTitle')}</h2>
						<Button variant="ghost" size="sm" onclick={() => (launcherOpen = false)}>
							{i18n.t('common.close')}
						</Button>
					</div>
					{#if catalogue.length === 0}
						<p class="text-sm text-muted-foreground">{i18n.t('desktop.noApps')}</p>
					{:else}
						{#each catalogue as section (section.id)}
							<section class="mb-2" data-desktop-launcher-section={section.id}>
								{#if section.label}
									<h3 class="px-1 pb-1 text-xs font-medium text-muted-foreground">{section.label}</h3>
								{/if}
								<ul class="grid grid-cols-1 gap-0.5 sm:grid-cols-2 lg:grid-cols-3">
									{#each section.items as item (item.href)}
										{@const Icon = item.icon}
										<li class="min-w-0">
											{#if item.windowed && isDesktopPageId(item.pageId)}
												<Button
													variant="ghost"
													data-desktop-app={item.pageId}
													onclick={() => openCatalogueItem(item)}
													class="h-auto w-full items-center justify-start gap-2 py-2"
												>
													<Icon size={18} aria-hidden="true" />
													<span class="min-w-0 flex-1 truncate text-left">{item.label}</span>
													<ChevronRight size={14} aria-hidden="true" />
												</Button>
											{:else}
												<Button
													variant="ghost"
													href={item.href}
													data-desktop-app={item.id}
													data-desktop-classic-route
													class="h-auto w-full items-center justify-start gap-2 py-2"
												>
													<Icon size={18} aria-hidden="true" />
													<span class="min-w-0 flex-1 truncate text-left">{item.label}</span>
													<ChevronRight size={14} aria-hidden="true" />
												</Button>
											{/if}
										</li>
									{/each}
								</ul>
							</section>
						{/each}
					{/if}
					<!-- The classic full-page launcher, unchanged and still reachable. -->
					<Button variant="outline" size="sm" href="/menu" class="mt-3 w-full">
						{i18n.t('desktop.allPages')}
					</Button>
				</div>
			</div>
		{/if}
	</div>

	<!--
		ONE bottom bar: the application-list trigger, the dock (favourites + the
		folded rest + running windows, one entry per window instance) and "close
		all". The old split — a dock pill above a second, taller strip whose only
		content was the launcher and an empty-state sentence — drew the same window
		list twice and left a bar that read as empty.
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
</DesktopShell>
