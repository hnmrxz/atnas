<script lang="ts">
	import { LayoutGrid, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { windowTitle } from '$lib/appRegistry';
	import type { DesktopWindow } from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The taskbar: one button per open window (closing the gap a maximized window
	 * leaves — the window you are NOT looking at is still open), plus the
	 * application-list trigger and "close all".
	 *
	 * It is the R1 way to switch windows: with maximized hosts the top window
	 * covers the others, so the taskbar is how a focus/raise is performed with a
	 * pointer, and `aria-pressed` tells assistive technology which window is on
	 * screen. A minimized window stays listed (that is what "suspended, not
	 * closed" means, DESKTOP.md §4.7) and clicking it restores it.
	 */
	let { windows, focusedId, onactivate, onlauncher, oncloseall }: {
		/** Bottom → top, straight from the store (this component never re-sorts). */
		windows: DesktopWindow[];
		focusedId: string | null;
		onactivate: (id: string) => void;
		onlauncher: () => void;
		oncloseall: () => void;
	} = $props();
</script>

<div
	data-desktop-taskbar
	aria-label={i18n.t('desktop.taskbarLabel')}
	role="group"
	class="{Z.dock} flex shrink-0 items-center gap-1 border-t border-border bg-background/70 px-2 py-1 backdrop-blur"
>
	<Button
		data-desktop-launcher-trigger
		variant="ghost"
		size="icon-sm"
		aria-label={i18n.t('desktop.launcherOpen')}
		onclick={onlauncher}
	>
		<LayoutGrid size={15} aria-hidden="true" />
	</Button>

	{#if windows.length === 0}
		<p class="px-1 text-xs text-muted-foreground">{i18n.t('desktop.emptyDesk')}</p>
	{:else}
		<ul class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
			{#each windows as win (win.id)}
				{@const title = windowTitle(win)}
				<li class="min-w-0">
					<Button
						variant={win.id === focusedId ? 'secondary' : 'ghost'}
						size="sm"
						data-taskbar-window={win.id}
						data-window-state={win.minimized ? 'minimized' : 'open'}
						aria-pressed={win.id === focusedId}
						onclick={() => onactivate(win.id)}
						class="max-w-48 justify-start"
					>
						<span class="truncate">{title}</span>
						{#if win.minimized}
							<span class="sr-only">{i18n.t('desktop.minimized')}</span>
						{/if}
					</Button>
				</li>
			{/each}
		</ul>
		<Button
			data-desktop-close-all
			variant="ghost"
			size="icon-sm"
			aria-label={i18n.t('desktop.closeAll')}
			onclick={oncloseall}
		>
			<X size={15} aria-hidden="true" />
		</Button>
	{/if}
</div>
