<script lang="ts">
	import { ChevronRight } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { deriveLauncherItems, type DockItem } from '$lib/appRegistry';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import type { NavigationContext } from '$lib/navigation';
	import { Z } from '$lib/z';

	/**
	 * The application list: every page this role may open in a window, plus the
	 * link out to `/menu` for the pages R1 cannot window yet (Files, Apps,
	 * Settings, ... — R2 and later).
	 *
	 * DESKTOP.md §4.3: this must NOT be a second icon list. `deriveLauncherItems`
	 * is the same derivation the dock uses, which walks the shell's
	 * `resolveNavigation()` — so the launcher, the dock, the icon grid, the
	 * sidebar and the command palette are five renderings of one visibility
	 * decision, and `/desktop` inherits the shell's page policy by construction.
	 *
	 * Dismissal: no Escape handler and no `role="dialog"`. An overlay with neither
	 * a focus trap nor an inert backdrop must not claim to be modal (§4.4), so it
	 * is a labelled region closed by its own close button and by the backdrop
	 * button — both real buttons, so dismissal is reachable by keyboard.
	 *
	 * Escape is deliberately absent rather than half-wired: the shell's single
	 * Escape arbiter (`$lib/dismiss-stack.ts`, dispatching from `+layout.svelte`)
	 * has cases for the drawer, the top-bar menus, the palette and the task
	 * centre, and none for a desktop surface. Registering here would make Escape
	 * PREVENT the default and then do nothing, because the arbiter would have no
	 * way to close this overlay. Adding that case means editing `+layout.svelte`,
	 * which this phase does not own, so the ladder stays R2 work — see
	 * `desktop.svelte.ts` for the same decision on windows.
	 */
	let { open, context, onopen, onclose }: {
		open: boolean;
		context: NavigationContext;
		onopen: (pageId: DockItem['pageId']) => void;
		onclose: () => void;
	} = $props();

	const items = $derived(deriveLauncherItems(context));
</script>

{#if open}
	<div class="absolute inset-0 {Z.overlay}">
		<!-- Backdrop: a labelled button rather than a click-handling div, so closing
		     is a keyboard-reachable control and not a pointer-only trap. -->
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
			class="absolute inset-x-1 bottom-1 top-8 overflow-auto rounded-lg border border-border bg-popover p-3 shadow-2xl"
		>
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="text-sm font-semibold">{i18n.t('desktop.launcherTitle')}</h2>
				<Button variant="ghost" size="sm" onclick={onclose}>
					{i18n.t('common.close')}
				</Button>
			</div>
			{#if items.length === 0}
				<p class="text-sm text-muted-foreground">{i18n.t('desktop.noApps')}</p>
			{:else}
				<ul class="grid grid-cols-1 gap-1 sm:grid-cols-2">
					{#each items as item (item.pageId)}
						{@const Icon = item.icon}
						<li>
							<Button
								variant="ghost"
								data-desktop-app={item.pageId}
								onclick={() => onopen(item.pageId)}
								class="h-auto w-full items-center justify-start gap-2 py-2"
							>
								<Icon size={18} aria-hidden="true" />
								<span class="min-w-0 flex-1 truncate text-left">{item.label}</span>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
			<!-- The rest of the shell: unchanged routes, unchanged sidebar metaphor. -->
			<Button variant="outline" size="sm" href="/menu" class="mt-3 w-full">
				{i18n.t('desktop.allPages')}
			</Button>
		</div>
	</div>
{/if}
