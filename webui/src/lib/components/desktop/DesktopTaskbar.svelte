<script lang="ts">
	import { LayoutGrid, X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { windowTitle } from '$lib/appRegistry';
	import type { DesktopWindow } from '$lib/desktop.svelte';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The taskbar: one button per open WINDOW INSTANCE (closing the gap a
	 * maximized window leaves — the window you are NOT looking at is still open),
	 * plus the application-list trigger and "close all".
	 *
	 * R2 makes this the per-instance surface: the key is `win.windowId`, not the
	 * page, so two `/files` windows appear as two entries. Their labels are
	 * disambiguated by `windowTitle()` from the instance's own `initial`
	 * (`Files — first/appdata`), because three buttons reading "Files" would be
	 * unusable. A minimized window stays listed (that is what "suspended, not
	 * closed" means, DESKTOP.md §4.7) and clicking it restores it.
	 */
	let { windows, focusedId, onactivate, onlauncher, oncloseall }: {
		/** Bottom → top, straight from the store (this component never re-sorts). */
		windows: DesktopWindow[];
		focusedId: string | null;
		onactivate: (windowId: string) => void;
		onlauncher: () => void;
		oncloseall: () => void;
	} = $props();
</script>

<div
	data-desktop-taskbar
	aria-label={i18n.t('desktop.taskbarLabel')}
	role="group"
	oncontextmenu={(event) => event.stopPropagation()}
	class="{Z.dock} flex h-9 shrink-0 items-center gap-1 border-t border-border/70 bg-background/85 px-2 backdrop-blur"
>
	<Button
		data-desktop-launcher-trigger
		variant="ghost"
		size="icon-sm"
		class="desk-touch"
		aria-label={i18n.t('desktop.launcherOpen')}
		onclick={onlauncher}
	>
		<LayoutGrid size={15} aria-hidden="true" />
	</Button>

	{#if windows.length === 0}
		<p class="px-1 text-xs text-muted-foreground">{i18n.t('desktop.emptyDesk')}</p>
	{:else}
		<ul class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
			{#each windows as win (win.windowId)}
				{@const title = windowTitle(win)}
				<li class="min-w-0">
					<Button
						variant={win.windowId === focusedId ? 'secondary' : 'ghost'}
						size="xs"
						data-taskbar-window={win.windowId}
						data-taskbar-app={win.appId}
						data-window-state={win.state}
						data-taskbar-active={win.windowId === focusedId ? 'true' : 'false'}
						aria-pressed={win.windowId === focusedId}
						onclick={() => onactivate(win.windowId)}
						class="desk-touch desktop-chip-enter max-w-48 justify-start"
					>
						<span class="truncate">{title}</span>
						{#if win.state === 'minimized'}
							<span class="size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true"
							></span>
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
			class="desk-touch"
			aria-label={i18n.t('desktop.closeAll')}
			onclick={oncloseall}
		>
			<X size={15} aria-hidden="true" />
		</Button>
	{/if}
</div>
