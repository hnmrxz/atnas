<script lang="ts">
	import { ChevronRight } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import type { DesktopCatalogueItem, DesktopCatalogueSection } from '$lib/desktop-entry';
	import { isDesktopPageId } from '$lib/appRegistry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The application list: the FULL catalogue this role may open, grouped by the
	 * navigation's own categories (R2-08).
	 *
	 * A row the registry can host opens a WINDOW; every other row is an anchor to
	 * its classic route, so the desktop is not a curated subset of the product any
	 * more. The derivation lives in `$lib/desktop-entry` (`desktopCatalogue`),
	 * which walks `resolveNavigation()` — this component renders, it does not
	 * decide what exists (DESKTOP.md §4.3).
	 *
	 * Dismissal stays what it was: a labelled region, closed by its own button and
	 * by the backdrop — both real controls. The dismiss key is left to the shell's
	 * single arbiter (`$lib/dismiss-stack.ts`), which has no desktop case by
	 * design (§4.4 / C7).
	 *
	 * Shared by the desktop/tablet surface and the phone's "Apps" button (R2.1-07):
	 * one list, two entry points, no second catalogue to drift.
	 */
	let {
		open,
		sections,
		onopen,
		onclose
	}: {
		open: boolean;
		sections: DesktopCatalogueSection[];
		onopen: (item: DesktopCatalogueItem) => void;
		onclose: () => void;
	} = $props();
</script>

{#if open}
	<div data-desktop-launcher-overlay class="absolute inset-0 {Z.overlay}">
		<Button
			variant="ghost"
			aria-label={i18n.t('desktop.launcherClose')}
			onclick={onclose}
			class="absolute inset-0 h-full w-full rounded-none bg-foreground/20 hover:bg-foreground/25"
		></Button>
		<div
			data-desktop-launcher
			role="region"
			aria-label={i18n.t('desktop.launcherTitle')}
			class="absolute inset-x-2 bottom-2 top-2 overflow-auto rounded-xl border border-border bg-popover/95 p-3 shadow-[var(--raised-shadow)] backdrop-blur-md sm:inset-x-6 sm:bottom-6 sm:top-14 sm:p-4"
		>
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="text-sm font-semibold">{i18n.t('desktop.launcherTitle')}</h2>
				<Button variant="ghost" size="sm" class="desk-touch" onclick={onclose}>
					{i18n.t('common.close')}
				</Button>
			</div>
			{#if sections.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('desktop.noApps')}</p>
			{:else}
				{#each sections as section (section.id)}
					<section class="mb-2" data-desktop-launcher-section={section.id}>
						{#if section.label}
							<h3 class="px-1 pb-1 text-xs font-medium text-muted-foreground">{section.label}</h3>
						{/if}
						<ul class="grid grid-cols-1 gap-0.5 sm:grid-cols-2 lg:grid-cols-3">
							{#each section.items as item (item.href)}
								{@const Icon = item.icon}
								<li class="min-w-0">
									{#if item.windowed && isDesktopPageId(item.pageId)}
										<Button
											variant="ghost"
											data-desktop-app={item.pageId}
											onclick={() => onopen(item)}
											class="desk-touch h-auto w-full items-center justify-start gap-2 py-2"
										>
											<Icon size={18} aria-hidden="true" />
											<span class="min-w-0 flex-1 truncate text-left">{item.label}</span>
											<ChevronRight size={14} aria-hidden="true" />
										</Button>
									{:else}
										<Button
											variant="ghost"
											href={item.href}
											data-desktop-app={item.id}
											data-desktop-classic-route
											class="desk-touch h-auto w-full items-center justify-start gap-2 py-2"
										>
											<Icon size={18} aria-hidden="true" />
											<span class="min-w-0 flex-1 truncate text-left">{item.label}</span>
											<ChevronRight size={14} aria-hidden="true" />
										</Button>
									{/if}
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			{/if}
			<!-- The classic full-page launcher, unchanged and still reachable. -->
			<Button variant="outline" size="sm" href="/menu" class="mt-3 w-full">
				{i18n.t('desktop.allPages')}
			</Button>
		</div>
	</div>
{/if}
