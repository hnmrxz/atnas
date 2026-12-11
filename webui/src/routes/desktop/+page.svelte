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
	import { desktop, zIndexOf } from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { NAVIGATION_CONTEXT, type NavigationContext } from '$lib/navigation';

	/**
	 * `/desktop` — the desktop shell (DESKTOP.md phase R1).
	 *
	 * A NEW route that renders the shell's own pages as icons and maximized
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
	 */
	const navigationContext: NavigationContext =
		getContext<NavigationContext>(NAVIGATION_CONTEXT) ?? { kvmAvailable: false, role: null };

	let launcherOpen = $state(false);

	const capabilities = $derived({ kvmAvailable: navigationContext.kvmAvailable });
	const dockItems = $derived(deriveDockItems(navigationContext));
	const windows = $derived(desktop.windows);

	function canOpen(pageId: DesktopPageId): boolean {
		return canOpenDesktopPage(navigationContext.role, pageId, capabilities);
	}

	/**
	 * The only path from a click to a window: registry id + live gate + store.
	 * There is no component-path or URL-derived entry point.
	 */
	function openPage(pageId: DesktopPageId): void {
		if (!isDesktopPageId(pageId)) return;
		if (!canOpen(pageId)) return;
		desktop.openWindow({ pageId });
		launcherOpen = false;
	}

	/** Taskbar click: restore a suspended window, or raise an open one. */
	function activateWindow(id: string): void {
		const win = desktop.windows.find((candidate) => candidate.id === id);
		if (!win) return;
		if (win.minimized) desktop.restoreWindow(id);
		else desktop.focusWindow(id);
	}

	onMount(() => {
		// Apply the persisted set once. Every persisted id is re-validated against
		// the registry AND the live role (see `parsePersistedWindows`), so a window
		// restored from an admin session cannot appear for a read-only one.
		desktop.hydrate({
			allowed: (pageId) => canOpenDesktopPage(navigationContext.role, pageId, capabilities)
		});
		// Deep link: `/desktop?app=<pageId>`. R1 opens AT MOST ONE window this way
		// (DESKTOP.md §4.6: a deep link is global input; the per-window `initial`
		// parameter that makes two windows of one page safe is R2). An id the role
		// may not open is ignored silently — the dock and the launcher are the
		// discoverable surfaces, and a refusal notice for a hand-typed parameter is
		// noise, not information.
		const requested = page.url.searchParams.get('app');
		if (isDesktopPageId(requested)) openPage(requested);
	});
</script>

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
			Maximized route hosts, stacked bottom→top in the order the store keeps.
			A minimized window is NOT rendered at all: `{#if !win.minimized}` is what
			makes "minimize" a suspend (the hosted page unmounts, its `onDestroy`
			runs, its timers and sockets stop) instead of a CSS hide (DESKTOP.md §4.7).
		-->
		{#if windows.length > 0}
			<div data-desktop-windows class="absolute inset-0">
				{#each windows as win (win.id)}
					{#if !win.minimized}
						<WindowFrame
							win={win}
							active={desktop.isWindowFocused(win.id)}
							z={zIndexOf(windows, win.id)}
							canOpen={canOpen(win.pageId)}
							onfocus={() => desktop.focusWindow(win.id)}
							onminimize={() => desktop.minimizeWindow(win.id)}
							onclose={() => desktop.closeWindow(win.id)}
						/>
					{/if}
				{/each}
			</div>
		{/if}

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
