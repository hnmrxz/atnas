<script lang="ts">
	import { X } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import Drawer from '$lib/components/ui/drawer/drawer.svelte';
	import { desktopPageEntry, windowTitle } from '$lib/appRegistry';
	import type { DesktopWindow } from '$lib/desktop.svelte';
	import { CLASSIC_HOME } from '$lib/desktop-entry';
	import { i18n } from '$lib/i18n/i18n.svelte';

	/**
	 * The phone's app switcher — a bottom sheet over the running stack.
	 *
	 * ## Why a sheet, and why it is a Drawer
	 *
	 * A phone has no taskbar row to click and no dock-and-taskbar chrome wide
	 * enough to list running instances, so the stack needs a surface of its own.
	 * `ui/drawer` already owns everything that surface needs — a focus trap, body
	 * scroll lock, `role="dialog"` + `aria-modal="true"`, Escape transported
	 * through the dismiss stack, and focus restored to the trigger on close — so
	 * this is one more consumer of that primitive, not a fourth overlay. `side:
	 * 'bottom'` is its phone form (content-sized, safe-area padded), which is also
	 * where a thumb can reach.
	 *
	 * ## What it shows
	 *
	 * One row per OPEN INSTANCE (`windowId`, not page), newest first — the same
	 * per-instance identity the desktop taskbar uses, so two Files windows are two
	 * rows labelled with their own directories (`windowTitle()`).
	 *
	 *   title row   focuses that instance and closes the sheet
	 *   X           closes that instance (a real `Button`, labelled with the app)
	 *   footer      "Close all" (the taskbar's own action), the full application
	 *               list, and the way back to the classic console — the three
	 *               entry points the phone loses when the desktop top bar is not
	 *               rendered at this width.
	 *
	 * The classic entry carries the SAME `data-desktop-classic-mode` marker the
	 * desktop status bar carries (DESKTOP.md §3.5). The marker is the contract a
	 * browser gate reads to find "the way out of the desktop", so it has to exist
	 * at every width — the phone does not render the status strip, and before
	 * A1.1 that made the mode switch invisible to a gate (and to anything else
	 * reading the attribute) at 375px.
	 */
	let {
		open = $bindable(false),
		windows,
		focusedId,
		onfocus,
		onclose,
		oncloseall,
		onlauncher
	}: {
		open: boolean;
		/** Bottom → top, straight from the store (this component never re-sorts). */
		windows: DesktopWindow[];
		focusedId: string | null;
		onfocus: (windowId: string) => void;
		onclose: (windowId: string) => void;
		oncloseall: () => void;
		onlauncher: () => void;
	} = $props();

	/** Newest first: the stack's top is the app the operator just left. */
	const rows = $derived([...windows].reverse());

	function focus(windowId: string): void {
		onfocus(windowId);
		open = false;
	}

	function launchList(): void {
		open = false;
		onlauncher();
	}
</script>

<Drawer
	bind:open
	side="bottom"
	id="phone-app-switcher"
	title={i18n.t('desktop.phone.switcherTitle')}
	description={i18n.t('desktop.phone.switcherDescription')}
	class="md:max-w-md"
>
	{#if rows.length === 0}
		<p data-phone-switcher-empty class="py-6 text-center text-sm text-muted-foreground">
			{i18n.t('desktop.phone.switcherEmpty')}
		</p>
	{:else}
		<ul data-phone-switcher class="flex flex-col gap-1 pb-1">
			{#each rows as win (win.windowId)}
				{@const entry = desktopPageEntry(win.pageId)}
				{@const Icon = entry.icon}
				{@const title = windowTitle(win)}
				<li
					data-phone-switcher-item={win.windowId}
					data-phone-switcher-active={win.windowId === focusedId ? 'true' : 'false'}
					class="flex items-stretch gap-1"
				>
					<Button
						variant={win.windowId === focusedId ? 'secondary' : 'ghost'}
						data-phone-switcher-open={win.windowId}
						aria-pressed={win.windowId === focusedId}
						onclick={() => focus(win.windowId)}
						class="desk-touch h-auto min-w-0 flex-1 justify-start gap-2 py-2"
					>
						<Icon size={18} aria-hidden="true" />
						<span class="min-w-0 flex-1 truncate text-left text-sm font-medium">{title}</span>
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						class="desk-touch shrink-0 text-muted-foreground"
						data-phone-switcher-close={win.windowId}
						aria-label={i18n.t('desktop.windowClose', { title })}
						onclick={() => onclose(win.windowId)}
					>
						<X size={16} aria-hidden="true" />
					</Button>
				</li>
			{/each}
		</ul>
	{/if}
	{#snippet footer()}
		<div class="flex w-full flex-col gap-1">
			<Button
				variant="outline"
				class="desk-touch w-full justify-start gap-2"
				data-phone-switcher-apps
				onclick={launchList}
			>
				{i18n.t('desktop.phone.allApps')}
			</Button>
			<div class="flex flex-col-reverse gap-1 sm:flex-row">
				{#if rows.length > 0}
					<Button
						variant="ghost"
						class="desk-touch flex-1 justify-start gap-2 text-muted-foreground"
						data-phone-switcher-close-all
						onclick={() => {
							oncloseall();
							open = false;
						}}
					>
						{i18n.t('desktop.closeAll')}
					</Button>
				{/if}
				<Button
					variant="ghost"
					class="desk-touch flex-1 justify-start gap-2 text-muted-foreground"
					href={CLASSIC_HOME}
					data-desktop-classic-mode
					data-phone-switcher-classic
				>
					{i18n.t('desktop.classicMode')}
				</Button>
			</div>
		</div>
	{/snippet}
</Drawer>
