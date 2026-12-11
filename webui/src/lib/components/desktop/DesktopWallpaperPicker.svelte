<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { WALLPAPERS, type WallpaperId } from '$lib/desktop-preferences';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The wallpaper picker: a labelled region over the desktop surface.
	 *
	 * ## Why a region and not a dialog
	 *
	 * The launcher's reasoning applies unchanged (`DesktopLauncher.svelte`): the
	 * shell's single Escape arbiter (`$lib/dismiss-stack.ts`, dispatched from
	 * `+layout.svelte`) has no case for a desktop surface, and registering here
	 * would make Escape PREVENT the default and then close nothing. A surface with
	 * neither a focus trap nor an inert backdrop must not claim `role="dialog"`
	 * (§4.4), so this is a labelled region closed by two real buttons: the backdrop
	 * and the close button. Both are `Button` primitives, so dismissal is
	 * keyboard-reachable without a synthetic handler.
	 *
	 * ## The swatches ARE the wallpapers
	 *
	 * Each swatch carries `data-desktop-wallpaper="<id>"`, so the same CSS in
	 * `src/app.css` paints the preview and the real thing. A hand-painted preview
	 * would be a second definition of the wallpaper that drifts the first time a
	 * token changes — and it would let the picker lie about what it will do.
	 *
	 * `aria-pressed` + a visible check mark carry the current choice; the check is
	 * `aria-hidden` and the state is repeated as an `sr-only` word, because a tick
	 * alone is a colour/shape-only signal (WCAG 1.4.1).
	 */
	let { open, current, onpick, onclose }: {
		open: boolean;
		current: WallpaperId;
		onpick: (wallpaper: WallpaperId) => void;
		onclose: () => void;
	} = $props();
</script>

{#if open}
	<div class="absolute inset-0 {Z.overlay}">
		<Button
			variant="ghost"
			aria-label={i18n.t('desktop.wallpaperClose')}
			onclick={onclose}
			class="absolute inset-0 h-full w-full rounded-none bg-foreground/20 hover:bg-foreground/25"
		></Button>
		<div
			data-desktop-wallpaper-picker
			role="region"
			aria-label={i18n.t('desktop.wallpaperTitle')}
			class="desktop-surface-enter absolute inset-x-3 bottom-3 top-10 overflow-auto rounded-xl border border-border bg-popover p-3 shadow-2xl"
		>
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="text-sm font-semibold">{i18n.t('desktop.wallpaperTitle')}</h2>
				<Button variant="ghost" size="sm" onclick={onclose}>
					{i18n.t('common.close')}
				</Button>
			</div>
			<ul class="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{#each WALLPAPERS as option (option.id)}
					{@const selected = option.id === current}
					<li class="min-w-0">
						<Button
							variant={selected ? 'secondary' : 'ghost'}
							data-desktop-wallpaper-option={option.id}
							aria-pressed={selected}
							onclick={() => onpick(option.id)}
							class="h-auto w-full flex-col items-stretch gap-1.5 rounded-lg border border-border p-2"
						>
							<span
								data-desktop-wallpaper={option.id}
								class="block h-14 w-full rounded-md border border-border"
								aria-hidden="true"
							></span>
							<span class="flex items-center justify-center gap-1 text-xs font-medium">
								{#if selected}
									<Check size={12} aria-hidden="true" />
								{/if}
								{i18n.t(option.labelKey)}
							</span>
							{#if selected}
								<span class="sr-only">{i18n.t('desktop.wallpaperSelected')}</span>
							{/if}
						</Button>
					</li>
				{/each}
			</ul>
		</div>
	</div>
{/if}
