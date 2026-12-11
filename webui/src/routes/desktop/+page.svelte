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
	import DesktopLauncher from '$lib/components/desktop/DesktopLauncher.svelte';
	import DesktopShell from '$lib/components/desktop/DesktopShell.svelte';
	import DesktopTaskbar from '$lib/components/desktop/DesktopTaskbar.svelte';
	import WindowFrame from '$lib/components/desktop/WindowFrame.svelte';
	import { sanitizeInitial, type AppInitial } from '$lib/components/desktop/context';
	import { desktop, zIndexOf, type WindowBounds } from '$lib/desktop.svelte';
	import { workspaceFromRect } from '$lib/desktop-geometry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';

	/**
	 * `/desktop` — the desktop shell (DESKTOP.md phase R2).
	 *
	 * A NEW route that renders the shell's own pages as icons, dock items and real
	 * windows. It does not replace `+layout.svelte` and does not touch any other
	 * route: the two existing browser gates (86 + 75 assertions) encode the
	 * sidebar metaphor and stay green, unchanged, because the desktop is additive
	 * (DESKTOP.md §3). Making it the default home is a later phase, with the gates
	 * updated in the same change.
	 *
	 * Role and host capability come from the shell's own navigation context
	 * (`NAVIGATION_CONTEXT`), the same object `/menu` reads — not from a second
	 * fetch. When the context is missing (a component rendered outside the shell,
	 * or the server render in a unit test) the role is `null`, and a `null` role
	 * opens NOTHING: `canOpenDesktopPage()` denies it (DESKTOP.md §4.1).
	 *
	 * What this page owns in R2:
	 *
	 *   - the workspace: the window layer is measured with a `ResizeObserver` and
	 *     handed to the store, which re-clamps every window when the surface
	 *     changes (C5). Measuring the LAYER rather than the viewport is what makes
	 *     the desktop a panel inside the shell instead of a full-screen takeover;
	 *   - the frame stack, in store order (C1's `order`), with minimized windows
	 *     left OUT of the DOM so the hosted page actually unmounts (§4.7);
	 *   - the key map of C7: `Ctrl/Cmd+W` closes the focused window. `Escape` is
	 *     deliberately NOT handled here — windows are not on the dismiss stack, so
	 *     Escape keeps closing only the top palette/drawer/popover.
	 */
	const navigationContext: NavigationContext =
		getContext<NavigationContext>(NAVIGATION_CONTEXT) ?? { kvmAvailable: false, role: null };

	let launcherOpen = $state(false);
	/** The layer the windows are painted in; also what the workspace is measured from. */
	let windowsLayer = $state<HTMLDivElement | undefined>(undefined);

	const capabilities = $derived({ kvmAvailable: navigationContext.kvmAvailable });
	const dockItems = $derived(deriveDockItems(navigationContext));
	const windows = $derived(desktop.windows);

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

	/** Taskbar click: restore a suspended window, or raise an open one. */
	function activateWindow(windowId: string): void {
		const win = desktop.window(windowId);
		if (!win) return;
		if (win.state === 'minimized') desktop.restoreWindow(windowId);
		else desktop.focusWindow(windowId);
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
	 * `Escape` is absent ON PURPOSE: windows do not register on the dismiss stack,
	 * and the shell's single document listener keeps closing only the top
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
		<div class="min-h-0 flex-1 overflow-auto p-3">
			<h2 class="sr-only">{i18n.t('desktop.gridLabel')}</h2>
			{#if dockItems.length === 0}
				<p data-desktop-empty class="m-4 text-sm text-muted-foreground">
					{i18n.t('desktop.noApps')}
				</p>
			{:else}
				<ul class="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4">
					{#each dockItems as item (item.pageId)}
						<li class="min-w-0">
							<DesktopIcon {item} onopen={openPage} />
						</li>
					{/each}
				</ul>
			{/if}
		</div>

		<!--
			The window layer. It is always mounted (even with zero windows) because
			it is the element the workspace is measured from; `pointer-events-none`
			keeps an empty layer from swallowing clicks meant for the icon grid, and
			each frame turns pointer events back on for its own box.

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

		<DesktopLauncher
			open={launcherOpen}
			context={navigationContext}
			onopen={openPage}
			onclose={() => (launcherOpen = false)}
		/>
	</div>

	<DesktopDock items={dockItems} onopen={openPage} />

	<DesktopTaskbar
		windows={windows}
		focusedId={desktop.focusedId}
		onactivate={activateWindow}
		onlauncher={() => (launcherOpen = !launcherOpen)}
		oncloseall={() => desktop.closeAllWindows()}
	/>
</DesktopShell>
