<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import type { DockItem } from '$lib/appRegistry';
import { pageGlyphTone } from '$lib/desktop-tones';
	import { desktop } from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { APP_DRAG_TYPE, setDragPayload } from './drag';

	/**
	 * One desktop icon: the button that launches (or focuses) a page.
	 *
	 * R2.1-03 turns it into the unified tile the desktop uses everywhere: the same
	 * radius, the same icon plate, the same label metrics as a shortcut tile and a
	 * folder tile. What it deliberately does NOT gain is a second click path — the
	 * `onopen` callback is still the page's own gated `openApp`, so an icon can never
	 * bypass `canOpenDesktopPage()`.
	 *
	 * It uses the `Button` primitive, never a native control — the design-system
	 * ratchet counts native elements and has zero headroom, which
	 * `desktop-shell.test.ts` re-checks against this file's own source.
	 *
	 * The accessible name is the page label the sidebar already prints (the same
	 * `resolveNavigation()` value), so an icon's name and its sidebar entry cannot
	 * diverge in either locale. No `aria-label` duplicates it: the visible text IS
	 * the name, which keeps "what you see" and "what is announced" identical.
	 *
	 * ## The running dot
	 *
	 * The tile reads the window store and shows a dot when at least one window of
	 * this app is open — the same fact the dock's running group shows, from the same
	 * source, so the grid and the dock cannot disagree. It is `aria-hidden` and
	 * paired with an `sr-only` word: a dot alone would be a colour-only signal
	 * (WCAG 1.4.1).
	 *
	 * ## Dragging an app out
	 *
	 * `draggable` + `ondragstart` publish the app id under a private MIME type. The
	 * desktop-items strip accepts that drop and pins a shortcut — so "drag an app
	 * to the desktop" is a real gesture, and the app grid itself stays derived (no
	 * reordering of the registered-app list, which is not the user's to reorder).
	 * A private type (not `text/plain`) keeps a file drag from being mistaken for an
	 * app drag.
	 */
	let { item, onopen }: { item: DockItem; onopen: (pageId: DockItem['pageId']) => void } = $props();

	// `$derived`, not a plain `const`: a plain read of a prop at the top level is
	// the "only captures the initial value" warning, and this entry can be
	// re-rendered when the dock list is re-derived for another role or locale.
	const Icon = $derived(item.icon);
	const running = $derived(desktop.windows.some((win) => win.appId === item.pageId));

	/** The MIME type the desktop-items strip listens for (see the docblock). */
	function handleDragStart(event: DragEvent): void {
		setDragPayload(event, APP_DRAG_TYPE, item.pageId);
	}
</script>

<Button
	variant="ghost"
	draggable="true"
	data-desktop-app={item.pageId}
	data-desktop-app-running={running ? 'true' : 'false'}
	ondragstart={handleDragStart}
	onclick={() => onopen(item.pageId)}
	class="h-auto w-full flex-col gap-2 rounded-lg border border-transparent px-1 py-2 text-muted-foreground hover:border-border/60 hover:bg-accent/70 hover:text-foreground active:bg-accent focus-visible:border-ring"
>
	<span
		class="relative flex size-10 items-center justify-center"
		aria-hidden="true"
	>
		<!-- v2 icon weight: 1.6 on a 22px glyph. Lucide's default 2 at this size
		     reads as a wireframe; the thinner stroke is what makes a desktop glyph
		     look drawn rather than drafted (02-controls.md §Icons). -->
		<Icon size={22} strokeWidth={1.6} class={pageGlyphTone(item.pageId)} />
		{#if running}
			<span data-desktop-app-dot class="absolute -bottom-0.5 size-1.5 rounded-full bg-primary ring-2 ring-card"></span>
		{/if}
	</span>
	<!--
		Two lines, and the full label in `title`: at 5.5rem "Storage Analyzer" and
		"Access Control" were truncated to "Storage A…", which is the one piece of
		text a user needs to tell two apps apart. `line-clamp-2` keeps the grid
		even; the title is the complete nav label, so nothing is lost.
	-->
	<span class="line-clamp-2 w-full text-center text-xs font-medium leading-tight" title={item.label}>{item.label}</span>
	{#if running}
		<span class="sr-only">{i18n.t('desktop.appRunning')}</span>
	{/if}
</Button>
