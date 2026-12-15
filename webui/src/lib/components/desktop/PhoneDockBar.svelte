<script lang="ts">
	import { LayoutGrid, Layers } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import type { DockItem } from '$lib/appRegistry';
import { pageGlyphTone } from '$lib/desktop-tones';
	import { orderByPreference } from '$lib/desktop-preferences';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';
	import { desktopPreferences } from './preferences.svelte';

	/**
	 * The phone's bottom navigation — the SAME dock, in its thumb form.
	 *
	 * ## Why it is the dock and not a second navigation
	 *
	 * DESKTOP.md §4.3 (BLOCKER) forbids a second source of visibility: the dock
	 * items come from `deriveDockItems()` (one `resolveNavigation()` derivation),
	 * and the browser gate's `dock` flow asserts that set EQUALS the role's
	 * windowable pages. A phone-only navigation built from its own list would be
	 * exactly the drift that rule exists to prevent. So this component consumes the
	 * same `items` the desktop strip consumes, applies the same per-user order, and
	 * publishes the same contract attributes:
	 *
	 *   `[data-desktop-dock]`          the primary-destination strip
	 *   `[data-desktop-app="<pageId>"]` one launchable destination
	 *
	 * The gate therefore keeps working in the phone model: "the dock is reachable
	 * at 375px" is still a true sentence, it is just a bottom bar now.
	 *
	 * ## Why `limit` comes from the layout contract
	 *
	 * A bottom bar is a fixed number of thumb-sized slots, not a scrolling list: a
	 * tab you have to scroll to find is a tab you cannot reach with a thumb. The
	 * contract supplies `navLimit` (3 on a phone, chosen so every label fits at
	 * 375px rather than truncating) and every other destination stays
	 * reachable through the application list (the "Apps" button), which is the
	 * phone's own answer to "more than fits".
	 *
	 * ## The two trailing buttons
	 *
	 *   Apps      opens the launcher: the FULL catalogue this role may open, grouped
	 *             by the navigation's own categories (no second list).
	 *   Apps open opens the switcher: one row per open instance, with a close button
	 *             each. That is the touch app switcher; a dot on the icon shows the
	 *             count so "something is running behind this app" is visible without
	 *             opening the sheet.
	 *
	 * Both are `Button` primitives (no native control: the ratchet has no headroom)
	 * and both carry `.desk-touch` so `app.css` gives them a 44px box.
	 */
	let {
		items,
		limit,
		runningCount,
		activePageId,
		onopen,
		onlauncher,
		onswitcher
	}: {
		/** The derived dock set — the same array `DesktopDock` receives. */
		items: DockItem[];
		/** How many destinations fit a phone bar, from `layout.rules.navLimit`. */
		limit: number;
		/** How many app instances are open (the switcher badge). */
		runningCount: number;
		/** The page shown full-bleed right now, so its tab reads as selected. */
		activePageId: string | null;
		onopen: (pageId: DockItem['pageId']) => void;
		onlauncher: () => void;
		onswitcher: () => void;
	} = $props();

	/**
	 * v3 (R77): the phone's bottom navigation is the four-tab model the direction
	 * names — 首页 / 照片 / 文件 / 更多 (the "更多" slot is the existing launcher
	 * button below). The tabs stay INSIDE the same derived set: they are looked up
	 * in the role/KVM-filtered `items` — no second visibility list. A role that
	 * cannot see one of those pages simply gets the previous preference order.
	 */
	const PHONE_TABS = ['dashboard', 'photos', 'files'] as const;
	const favourites = $derived.by(() => {
		const byId = new Map(items.map((item) => [item.pageId, item]));
		const tabs = PHONE_TABS.map((id) => byId.get(id)).filter((item): item is DockItem => item !== undefined);
		if (tabs.length > 0) return tabs;
		return orderByPreference(items, desktopPreferences.dockOrder, (item: DockItem) => item.pageId).slice(
			0,
			Math.max(1, limit)
		);
	});
</script>

<nav
	data-desktop-dock
	data-phone-nav
	aria-label={i18n.t('desktop.dockLabel')}
	class="{Z.dock} flex shrink-0 items-stretch gap-1 border-t border-border/70 bg-card px-1 pt-1"
>
	<ul class="flex min-w-0 flex-1 items-stretch justify-around gap-0.5">
		{#each favourites as item (item.pageId)}
			{@const Icon = item.icon}
			{@const active = activePageId === item.pageId}
			<li class="flex min-w-0 flex-1">
				<Button
					variant={active ? 'secondary' : 'ghost'}
					data-desktop-app={item.pageId}
					data-phone-nav-item={item.pageId}
					data-phone-nav-active={active ? 'true' : 'false'}
					aria-pressed={active}
					onclick={() => onopen(item.pageId)}
					class="desk-touch h-auto w-full flex-col gap-0.5 rounded-lg px-1 py-1.5 text-muted-foreground"
				>
					<Icon size={20} class={pageGlyphTone(item.pageId)} aria-hidden="true" />
					<span class="w-full truncate text-center text-xs font-medium leading-tight">{item.pageId === 'dashboard' ? i18n.t('desktop.phone.home') : item.label}</span>
				</Button>
			</li>
		{/each}
	</ul>

	<div class="flex shrink-0 items-stretch gap-0.5 border-l border-border/70 pl-1">
		<Button
			data-phone-launcher
			variant="ghost"
			class="desk-touch h-auto flex-col gap-0.5 rounded-lg px-1 py-1.5 text-muted-foreground"
			aria-label={i18n.t('desktop.launcherOpen')}
			onclick={onlauncher}
		>
			<LayoutGrid size={20} aria-hidden="true" />
			<span class="w-full truncate text-center text-xs font-medium leading-tight">{i18n.t('desktop.phone.more')}</span>
		</Button>
		<Button
			data-phone-switcher-trigger
			variant="ghost"
			class="desk-touch relative h-auto flex-col gap-0.5 rounded-lg px-1 py-1.5 text-muted-foreground"
			aria-label={i18n.t('desktop.phone.openApps', { count: runningCount })}
			onclick={onswitcher}
		>
			<Layers size={20} aria-hidden="true" />
			<span class="w-full truncate text-center text-xs font-medium leading-tight">{i18n.t('desktop.phone.windows')}</span>
			{#if runningCount > 0}
				<span
					data-phone-switcher-count={runningCount}
					aria-hidden="true"
					class="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold leading-4 text-primary-foreground"
				>
					{runningCount}
				</span>
			{/if}
		</Button>
	</div>
</nav>
