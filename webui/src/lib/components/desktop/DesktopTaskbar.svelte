<script lang="ts">
	import type { Snippet } from 'svelte';
	import { LayoutGrid, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import type { DesktopWindow } from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The bottom bar — ONE strip, not two.
	 *
	 * It used to be `dock` + `taskbar`: the dock pill (favourites + running) sat
	 * above a second, 36px-tall full-width strip whose only content was the
	 * launcher button and, with nothing open, the sentence "Open an application
	 * from the dock to start." That strip read as an empty bar under the dock, and
	 * its window list duplicated the dock's running group button for button.
	 *
	 * So there is one strip now:
	 *
	 *   left    the application-list trigger (every page, including the classic
	 *           routes that cannot be windowed — the one control that must never
	 *           scroll away), then the dock (`data-desktop-dock`), passed in as a
	 *           snippet because the bar owns the LAYOUT while the dock owns the
	 *           apps;
	 *   right   "close all", only while something is open.
	 *
	 * The window list moved into the dock's running group (one entry per window
	 * INSTANCE, still `data-taskbar-window`, still carrying `data-window-state`),
	 * so "which windows are open" has exactly one drawing.
	 *
	 * The hint that used to live here moved into the workspace, centred and inert:
	 * it is the empty state of the desk, not a permanent caption under it, and it
	 * disappears with the first window.
	 *
	 * ## Height stability
	 *
	 * The bar is content-sized, and every list inside it is `flex-nowrap` with
	 * `overflow-x-auto`, so opening the first window adds a chip instead of
	 * growing the strip. This is load-bearing for the window geometry (see
	 * `DesktopDock`): the workspace is measured above this bar, so a bar that
	 * grew when a window opened would leave that window's bottom edge under it.
	 *
	 * ## Touch (R2.1-07)
	 *
	 * The two controls the bar owns carry `.desk-touch`: on a tablet this bar is
	 * the bottom navigation and a 28px icon button is a guess, not a target. The
	 * 44px box comes from `app.css` gated on `data-layout-mode`, so at 1440px the
	 * bar is bit-for-bit the mouse-sized strip it was. The dock's own controls
	 * carry the same class in `DesktopDock.svelte`.
	 *
	 * `{windows}` stays a prop (not read from the store here) because "close all"
	 * is the bar's action, while the LIST of windows is the dock's.
	 */
	let { windows, onlauncher, oncloseall, dock, autohide = false }: {
		/** Open windows, bottom → top (used for "close all" only; the dock lists them). */
		windows: DesktopWindow[];
		onlauncher: () => void;
		oncloseall: () => void;
		/** The dock itself, rendered inside the bar so there is one bottom strip. */
		dock: Snippet;
		/** v3 R56 review A2: computed by the host — only a FOCUSED maximized window in floating desktop layout. */
		autohide?: boolean;
	} = $props();

	// v3 (A2): the host decides. Auto-hide only applies while the FOCUSED window is
	// maximized in the floating desktop layout — never on the tiled tablet (touch
	// has no hover) and never when focus moved to a normal window.
</script>

<div
	data-desktop-taskbar
	aria-label={i18n.t('desktop.taskbarLabel')}
	role="group"
	oncontextmenu={(event) => event.stopPropagation()}
	data-desktop-taskbar-autohide={autohide ? 'true' : 'false'}
	class="{Z.dock} flex shrink-0 items-center gap-1.5 border-t border-border/70 bg-background/70 px-2 py-1 backdrop-blur-xl transition-transform {autohide ? 'translate-y-[calc(100%-10px)] hover:translate-y-0 focus-within:translate-y-0' : ''}"
>
	<Button
		data-desktop-launcher-trigger
		variant="ghost"
		size="icon-sm"
		class="desk-touch"
		aria-label={i18n.t('desktop.launcherOpen')}
		title={i18n.t('desktop.launcherOpen')}
		onclick={onlauncher}
	>
		<LayoutGrid size={15} aria-hidden="true" />
	</Button>

	<div class="flex min-w-0 items-center">
		{@render dock()}
	</div>

	{#if windows.length > 0}
		<Button
			data-desktop-close-all
			variant="ghost"
			size="icon-sm"
			class="desk-touch ml-auto"
			aria-label={i18n.t('desktop.closeAll')}
			title={i18n.t('desktop.closeAll')}
			onclick={oncloseall}
		>
			<X size={15} aria-hidden="true" />
		</Button>
	{/if}
</div>
