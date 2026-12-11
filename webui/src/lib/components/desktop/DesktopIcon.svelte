<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import type { DockItem } from '$lib/appRegistry';

	/**
	 * One desktop icon: the button that launches (or focuses) a page.
	 *
	 * It uses the `Button` primitive, never a native control — the design-system
	 * ratchet counts native elements and has zero headroom (ceiling 231), which
	 * `desktop-shell.test.ts` re-checks against this file's own source.
	 *
	 * The accessible name is the page label the sidebar already prints (the same
	 * `resolveNavigation()` value), so an icon's name and its sidebar entry cannot
	 * diverge in either locale. No `aria-label` duplicates it: the visible text IS
	 * the name, which keeps "what you see" and "what is announced" identical.
	 */
	let { item, onopen }: { item: DockItem; onopen: (pageId: DockItem['pageId']) => void } = $props();

	// `$derived`, not a plain `const`: a plain read of a prop at the top level is
	// the "only captures the initial value" warning, and this entry can be
	// re-rendered when the dock list is re-derived for another role or locale.
	const Icon = $derived(item.icon);
</script>

<Button
	variant="ghost"
	data-desktop-app={item.pageId}
	onclick={() => onopen(item.pageId)}
	class="h-auto w-full flex-col gap-2 rounded-lg border border-transparent px-2 py-3 hover:border-border hover:bg-accent/60"
>
	<span
		class="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-foreground"
		aria-hidden="true"
	>
		<Icon size={22} />
	</span>
	<span class="w-full truncate text-center text-xs font-medium">{item.label}</span>
</Button>
