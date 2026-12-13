<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		canOpenDesktopPage,
		deriveDockItems,
		isDesktopPageId,
		type DesktopPageId
	} from '$lib/appRegistry';
	import DesktopAppList from '$lib/components/desktop/DesktopAppList.svelte';
	import DesktopDock from '$lib/components/desktop/DesktopDock.svelte';
	import DesktopIcon from '$lib/components/desktop/DesktopIcon.svelte';
	import DesktopNoticeCenter from '$lib/components/desktop/DesktopNoticeCenter.svelte';
	import DesktopShell from '$lib/components/desktop/DesktopShell.svelte';
	import DesktopTaskbar from '$lib/components/desktop/DesktopTaskbar.svelte';
	import PhoneDockBar from '$lib/components/desktop/PhoneDockBar.svelte';
	import PhoneSwitcher from '$lib/components/desktop/PhoneSwitcher.svelte';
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
	import {
		layout,
		phoneBounds,
		tiledBounds,
		topVisible
	} from '$lib/desktop-layout.svelte';
	import { clampBounds, workspaceFromRect } from '$lib/desktop-geometry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';
	import { Button } from '$lib/components/ui/button';
	import { LayoutDashboard } from '@lucide/svelte';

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
	 *
	 * ## R2.1-07: three presentations of ONE application model
	 *
	 * The task book's rule is "不能把 PC 桌面直接缩小到手机" — a phone must not be a
	 * shrunken multi-window desktop. Everything mode-specific in this file is a
	 * PROJECTION of `$lib/desktop-layout.svelte`; there is no `window.innerWidth`
	 * here, and no breakpoint is re-invented:
	 *
	 *   desktop (> 1024)   floating windows, dock strip, taskbar. Unchanged.
	 *   tablet (640–1024)  the same desktop, TILED: each window gets a slot of the
	 *                      work area (`tiledBounds`), two windows are a split view,
	 *                      no drag and no resize handles (a fingertip cannot aim
	 *                      them), 44px chrome. Dock and taskbar stay.
	 *   phone (< 640)      a separate, full-screen application model: the window
	 *                      LAYER paints ONE app — the top of the stack — full-bleed
	 *                      with a back affordance; the dock becomes a bottom bar of
	 *                      primary destinations; running instances live in a
	 *                      touch app switcher (a Drawer bottom sheet); the desktop
	 *                      status bar is not rendered at all.
	 *
	 * The window STORE does not change for any of this. A window keeps its
	 * remembered floating rectangle even while a phone paints it full-bleed, so
	 * widening the browser restores the desktop exactly as it was (C1's `bounds`
	 * is never rewritten by a presentation).
	 *
	 * ## WHAT is shown is not decided here (the #40 half of this file)
	 *
	 * The presentation above is the mobile half. The other half is the second UI
	 * pass, and it is about CONTENT: the dock is favourites + running (never a
	 * second copy of the grid), the grid is a real icon area with one persisted
	 * order, and the persistent notices are a compact indicator in the status
	 * strip rather than amber cards over the work area. Those rules hold at every
	 * width; the phone does not get a second notice list, it gets the same
	 * indicator inside the surface it renders instead of the status strip (the
	 * strip itself is not drawn below 640).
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
	/** The phone's app switcher sheet (R2.1-07). */
	let switcherOpen = $state(false);
	/** The layer the windows are painted in; also what the workspace is measured from. */
	let windowsLayer = $state<HTMLDivElement | undefined>(undefined);

	const capabilities = $derived({ kvmAvailable: navigationContext.kvmAvailable });
	/** The derived dock set: the dock splits it into favourites / more / running. */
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

	/** The ONE layout contract: `phone | tablet | desktop`, plus what each allows. */
	const mode = $derived(layout.mode);
	const rules = $derived(layout.rules);
	const phone = $derived(mode === 'phone');
	const tiled = $derived(mode === 'tablet');

	/**
	 * The phone's one app: the top of the stack that is not suspended.
	 *
	 * The stack itself is the store's window list (bottom → top, C1 invariant 3),
	 * so "open another app" pushes and "back" pops — no second stack to keep in
	 * sync. Every other window is UNMOUNTED by the `{#if}` below, which is the
	 * same rule that makes minimize a suspend (§4.7): one app on screen means one
	 * poller, one socket, one timer.
	 */
	const appWindow = $derived(phone ? topVisible(windows) : null);

	/** What the frame layer paints: one app on a phone, the whole stack elsewhere. */
	const visibleWindows = $derived(appWindow ? [appWindow] : windows);

	/**
	 * The windows that are actually PAINTED — a suspended (minimized) window is
	 * unmounted (§4.7), so it must not consume a tablet slot either: the tiled
	 * layout has to count what is on screen, or minimizing one of two windows
	 * would leave the other in half the surface with an empty half beside it.
	 */
	const paintedWindows = $derived(visibleWindows.filter((win) => win.state !== 'minimized'));

	/** The phone app's rectangle: the whole work area above the bottom bar. */
	const phoneRect = $derived(phoneBounds(desktop.workspace));

	/**
	 * The tablet slot for a window, clamped by the C5 authority.
	 *
	 * The slot comes from the pure `tiledBounds()` (layout contract), and
	 * `clampBounds` is applied here so a tiny work area can never produce a
	 * rectangle outside the surface — the same rule a floating window obeys.
	 */
	function slotFor(index: number, count: number): WindowBounds {
		return clampBounds(tiledBounds(index, count, desktop.workspace), desktop.workspace);
	}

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
	 * The phone's back affordance: close the app on screen, which reveals the
	 * previous one, or the home screen when the stack empties.
	 *
	 * This is the platform gesture, not a history pop: opening an app never
	 * navigates the browser, so there is no history entry to go back to. The
	 * stack is the store's own list and it survives a reload (C6).
	 */
	function phoneBack(): void {
		const current = appWindow;
		if (!current) return;
		desktop.closeWindow(current.windowId);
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

<DesktopShell itemsVisible={!appWindow}>
	{#if phone}
		<!--
			The phone application model (R2.1-07). One column: the app (or the home
			grid) fills the work area, and the bottom bar is a flex SIBLING below the
			measured window layer — the same load-bearing relationship the dock has on
			the desktop (PR #34 / A4), so a full-bleed app can never be painted under
			the bar and the bar always wins the hit test.

			The desktop's status bar is NOT rendered here: on a phone it would cost a
			row of a 812px screen to repeat what the shell's own top bar already
			shows. Its unique actions do not disappear with it: "Classic console" and
			"Close all" move into the switcher sheet, and the persistent notices stay
			one tap away as the SAME compact indicator (Home carries it), because a
			notice that only exists in a bar this width does not draw is a notice the
			operator never sees.
		-->
		<div class="relative flex min-h-0 flex-1 flex-col" data-phone-desktop>
			<!--
				The STAGE: everything above the bottom bar. It is its own flex row so
				the bar is always the LAST in-flow child — with the app frame absolutely
				positioned, an unconditional `flex-1` wrapper is what keeps the bar at
				the bottom whether or not an app is open. (Without it the bar becomes
				the first in-flow child the moment the home grid unmounts, and jumps to
				the top, on top of the app's own title bar.)
			-->
			<div class="relative min-h-0 flex-1" data-phone-stage>
				{#if !appWindow}
					<div data-phone-home class="absolute inset-0 overflow-y-auto px-3 pb-3 pt-2">
						<!-- The same indicator the desktop status strip carries (one
						     inventory, `$lib/shell-notices.ts`), not a second notice list. -->
						<div class="mb-1 flex items-center justify-end">
							<DesktopNoticeCenter />
						</div>
						<h2 class="sr-only">{i18n.t('desktop.gridLabel')}</h2>
						{#if gridItems.length === 0}
							<p data-desktop-empty class="m-4 text-sm text-muted-foreground">
								{i18n.t('desktop.noApps')}
							</p>
						{:else}
							<ul class="grid grid-cols-[repeat(auto-fill,5.4rem)] content-start justify-start gap-1">
								{#each gridItems as item (item.pageId)}
									<li class="min-w-0">
										<DesktopIcon {item} onopen={openPage} />
									</li>
								{/each}
							</ul>
							<p class="mt-3 px-1 text-xs leading-relaxed text-muted-foreground">
								{i18n.t('desktop.phone.homeHint')}
							</p>
						{/if}
					</div>
				{/if}

				<!--
					The window layer, exactly as on the desktop: `absolute inset-0` inside
					the STAGE (the column that ends where the bottom bar begins). On a
					phone it paints ONE app — the top of the stack — full-bleed.
				-->
				<div
					data-desktop-windows
					bind:this={windowsLayer}
					class="pointer-events-none absolute inset-0"
				>
					{#each visibleWindows as win (win.windowId)}
						<WindowFrame
							{win}
							appMode
							rect={phoneRect}
							active={desktop.isWindowFocused(win.windowId)}
							z={zIndexOf(windows, win.windowId)}
							canOpen={canOpen(win.pageId)}
							workspace={desktop.workspace}
							onback={phoneBack}
							onfocus={() => desktop.focusWindow(win.windowId)}
							onminimize={() => desktop.minimizeWindow(win.windowId)}
							onclose={() => desktop.closeWindow(win.windowId)}
							onmaximize={() => desktop.maximizeWindow(win.windowId)}
							onrestore={() => desktop.restoreSize(win.windowId)}
							onbounds={(bounds, persist) => applyBounds(win.windowId, bounds, persist)}
							onopen={(appId, initial) => openApp(appId, initial)}
							ontitle={(title) => desktop.setWindowTitle(win.windowId, title)}
						/>
					{/each}
				</div>

				<DesktopAppList
					open={launcherOpen}
					sections={catalogue}
					onopen={openCatalogueItem}
					onclose={() => (launcherOpen = false)}
				/>
			</div>

			<!--
				The phone's presentation of the SAME dock, not a second bottom bar:
				`PhoneDockBar` takes the same `deriveDockItems()` output, applies the
				same per-user order and publishes the same `data-desktop-dock` /
				`data-desktop-app` contract, so "the dock is reachable" is a true
				sentence at 375px too. How many destinations fit is
				`layout.rules.navLimit`; the rest stay one tap away in the launcher.
			-->
			<PhoneDockBar
				items={derivedItems}
				limit={rules.navLimit}
				runningCount={windows.length}
				activePageId={appWindow?.pageId ?? null}
				onopen={openPage}
				onlauncher={() => (launcherOpen = true)}
				onswitcher={() => (switcherOpen = true)}
			/>

			<PhoneSwitcher
				bind:open={switcherOpen}
				windows={windows}
				focusedId={desktop.focusedId}
				onfocus={(windowId) => desktop.focusWindow(windowId)}
				onclose={(windowId) => desktop.closeWindow(windowId)}
				oncloseall={() => desktop.closeAllWindows()}
				onlauncher={() => (launcherOpen = true)}
			/>
		</div>
	{:else}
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

				It is also the empty state of the desk: with nothing open the surface is
				the grid, and the icon area is what the operator clicks through.
			-->
			<div
				class="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-1"
				data-desktop-icon-area
			>
				<div class="mb-1.5 flex w-fit max-w-full items-baseline gap-3 px-1">
					<h2 class="shrink-0 text-xs font-medium text-muted-foreground">{i18n.t('desktop.gridLabel')}</h2>
					<p data-desktop-arrange-hint class="truncate text-xs text-muted-foreground">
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
					class="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center text-sm text-muted-foreground"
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
	{/if}
</DesktopShell>
