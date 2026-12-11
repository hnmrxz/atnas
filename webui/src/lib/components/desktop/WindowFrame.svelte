<script lang="ts">
	import { Minus, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { desktopPageEntry, windowTitle } from '$lib/appRegistry';
	import {
		DESKTOP_WINDOW_CONTEXT,
		desktopWindowId,
		type DesktopWindow,
		type DesktopWindowContext
	} from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import { setContext } from 'svelte';

	/**
	 * One window: a title bar (title, minimize, close) around the HOSTED page.
	 *
	 * R1 windows are maximized route hosts — no move, no resize, no geometry
	 * state. DESKTOP.md §5 is explicit that any dragging/resizing conclusion has
	 * to come from the browser gate (which needs the CDP `mouseDrag` helper from
	 * R0), so R1 ships no geometry claim at all. Windows are stacked bottom→top
	 * and the top one covers the others; the taskbar and the dock switch between
	 * them.
	 *
	 * `role="region"`, NOT `role="dialog"`: a dialog role promises modality, and
	 * §4.4 warns that a false `aria-modal` makes the other visible windows inert
	 * to assistive technology. Making siblings inert would mean owning the
	 * dismiss stack and focus trap (R0/R2 work), so the honest choice for a
	 * non-modal surface is a labelled region — it is discoverable as a landmark
	 * and announces its page name.
	 *
	 * The hosted component is rendered directly (never an iframe) and receives no
	 * props in R1: `initial` is carried by the store for R2, because the pages
	 * here take their parameters from the global URL and passing an unknown prop
	 * to a component that does not declare it is not a supported way to pass data.
	 */
	let {
		win,
		active,
		z,
		canOpen,
		onfocus,
		onminimize,
		onclose
	}: {
		win: DesktopWindow;
		/** True for the window on screen (the top of the stack). */
		active: boolean;
		/** Stack position, from `zIndexOf()` — the frame never invents its own. */
		z: number;
		/** Live authorization, re-checked at mount time (DESKTOP.md §4.1). */
		canOpen: boolean;
		onfocus: () => void;
		onminimize: () => void;
		onclose: () => void;
	} = $props();

	const entry = $derived(desktopPageEntry(win.pageId));
	const title = $derived(windowTitle(win));
	const Icon = $derived(entry.icon);

	// The suspend contract a hosted page may read (DESKTOP.md §4.7). Getters keep
	// it live: a page that starts asking `active` before R2 lands still sees the
	// truth instead of a value captured at mount.
	setContext<DesktopWindowContext>(DESKTOP_WINDOW_CONTEXT, {
		get windowId() {
			return desktopWindowId(win.pageId);
		},
		get active() {
			return !win.minimized;
		}
	});

	// A title bar is not a scroll surface. The browser defaults to scroll-dragging and
	// text-selecting when you drag across ordinary content, so a title-bar drag scrolled
	// the page under the window by ~60 px instead of doing nothing. The desktop gate
	// caught this on its first run against the deployed build; no unit test could, because
	// it is pure pointer behaviour. R1 ships no window geometry, so the correct behaviour
	// for a drag here is: the window does not move AND the page does not move.
	function handleTitlebarMouseDown(event: MouseEvent) {
		// Left button only: leave middle-click (new tab) and right-click (menu) alone.
		if (event.button !== 0) return;
		event.preventDefault();
		onfocus();
	}

	function preventDragStart(event: DragEvent) {
		event.preventDefault();
	}
</script>

<!--
	Stacking: one `Z.window` layer for every window, and the store's order is the
	DOM order — equal z-index means the later sibling paints on top, which is
	exactly "raise moves to the end". The scale itself lives in `$lib/z.ts` and
	`app.css` (R0 owns it); nothing here spells a number. `data-window-z` publishes
	the pure stack position (`zIndexOf`) for the browser gate and for R2 geometry.

	`role="region"` is explicit rather than inherited from a `<section>`: the
	attribute is then deterministic in the markup (and in the browser gate), and it
	is what `aria-label` names. Never `role="dialog"`/`aria-modal` without making
	the siblings inert — see the component docblock.
-->
<div
	role="region"
	aria-label={title}
	data-window-id={win.id}
	data-window-page={win.pageId}
	data-window-state={win.minimized ? 'minimized' : 'open'}
	data-window-active={active ? 'true' : 'false'}
	data-window-z={z}
	class="{Z.window} absolute inset-1 flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-xl"
>
	<div
		data-window-titlebar
		role="presentation"
		class="flex shrink-0 touch-none select-none items-center gap-1 border-b border-border bg-card px-2 py-1"
		onmousedown={handleTitlebarMouseDown}
		ondragstart={preventDragStart}
	>
		<Button
			variant="ghost"
			size="sm"
			onclick={onfocus}
			aria-label={i18n.t('desktop.windowFocus', { title })}
			class="min-w-0 flex-1 justify-start"
		>
			<Icon size={14} aria-hidden="true" />
			<span data-window-title class="truncate font-medium">{title}</span>
		</Button>
		<Button
			data-window-action="minimize"
			variant="ghost"
			size="icon-sm"
			aria-label={i18n.t('desktop.windowMinimize', { title })}
			onclick={onminimize}
		>
			<Minus size={14} aria-hidden="true" />
		</Button>
		<Button
			data-window-action="close"
			variant="ghost"
			size="icon-sm"
			aria-label={i18n.t('desktop.windowClose', { title })}
			onclick={onclose}
		>
			<X size={14} aria-hidden="true" />
		</Button>
	</div>

	<div data-window-body class="min-h-0 flex-1 overflow-auto p-4">
		{#if canOpen}
			{@const Hosted = entry.component}
			<Hosted />
		{:else}
			<!--
				Defense in depth: the page is gated before the window is opened and
				`parsePersistedWindows` re-validates the restored set, so reaching
				this branch means the session changed under a mounted window. It
				renders a refusal, never the page.
			-->
			<p data-window-denied class="text-sm text-muted-foreground">
				{i18n.t('desktop.windowDenied', { title })}
			</p>
		{/if}
	</div>
</div>
