<script lang="ts">
	import type { Snippet } from 'svelte';

	/**
	 * The desktop surface: wallpaper, and the positioning context every other
	 * desktop component is laid out in.
	 *
	 * It is deliberately a plain surface with no state and no clock. R1 renders
	 * inside the existing shell (`<aside>` + `<main>`), so this is a panel inside
	 * the content area rather than a full-viewport takeover — DESKTOP.md §3 keeps
	 * the sidebar metaphor and its two browser gates (86 + 75 assertions) intact
	 * until the default-home flip, which is a later phase with updated gates.
	 *
	 * Colours are semantic tokens only (`bg-card`, `border-border`,
	 * `text-foreground`, `text-muted-foreground`): the design-system ratchet has
	 * no headroom for a second palette, and an arbitrary gradient is used for the
	 * wallpaper rather than a hard-coded colour.
	 */
	let { children }: { children: Snippet } = $props();
</script>

<div
	data-desktop-root
	class="relative flex min-h-[32rem] flex-col overflow-hidden rounded-xl border border-border bg-card"
>
	<!-- Wallpaper. Decorative only, and behind everything: `aria-hidden` keeps it
	     out of the accessibility tree, and pointer-events-none keeps it from
	     swallowing a click meant for an icon. -->
	<div
		aria-hidden="true"
		class="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_0%,rgba(96,165,250,0.16),transparent_55%),radial-gradient(circle_at_85%_100%,rgba(59,130,246,0.12),transparent_50%)]"
	></div>
	<div class="relative flex min-h-0 flex-1 flex-col">
		{@render children()}
	</div>
</div>
