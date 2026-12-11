<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import type { DockItem } from '$lib/appRegistry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The dock: a list of launch buttons for the pages this role may open.
	 *
	 * DESKTOP.md §4.3 (BLOCKER) — the items are NOT a second list. They arrive
	 * from `deriveDockItems(context)` in `$lib/appRegistry.ts`, which walks
	 * `resolveNavigation()` and then applies the window gate, so the dock can only
	 * ever show a subset of what the sidebar shows, filtered by the same policy.
	 * `appRegistry.test.ts` asserts that equality as a pure function, and
	 * `desktop-shell.test.ts` asserts the rendered subset per role.
	 *
	 * Accessibility: `<nav>` + `<ul>`/`<li>` + one `Button` per page. The buttons'
	 * accessible names are their visible labels — no `aria-label` duplicating them
	 * and no icon-only control without text.
	 */
	let { items, onopen }: {
		items: DockItem[];
		onopen: (pageId: DockItem['pageId']) => void;
	} = $props();
</script>

<nav
	data-desktop-dock
	aria-label={i18n.t('desktop.dockLabel')}
	class="{Z.dock} shrink-0 border-t border-border bg-background/70 px-2 py-1.5 backdrop-blur"
>
	<ul class="flex flex-wrap items-center gap-1">
		{#each items as item (item.pageId)}
			{@const Icon = item.icon}
			<li class="min-w-0">
				<Button
					variant="ghost"
					size="sm"
					data-desktop-app={item.pageId}
					onclick={() => onopen(item.pageId)}
					class="max-w-44 justify-start"
				>
					<Icon size={16} aria-hidden="true" />
					<span class="truncate">{item.label}</span>
				</Button>
			</li>
		{/each}
	</ul>
</nav>
