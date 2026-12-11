<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Folder as FolderIcon, X } from '@lucide/svelte';
	import type { DockItem } from '$lib/appRegistry';
	import {
		shortcutsInFolder,
		type DesktopShortcut
	} from '$lib/desktop-preferences';
	import { desktopPreferences } from './preferences.svelte';
	import { shortcutIcon, shortcutIsAvailable, shortcutLabel } from './items';
	import { i18n } from '$lib/i18n/i18n.svelte';
	import { Z } from '$lib/z';

	/**
	 * The folder panel: the shortcuts inside one desktop folder.
	 *
	 * A region, not a dialog, for the same reason the launcher and the wallpaper
	 * picker are (`DesktopLauncher.svelte`): the shell's Escape arbiter has no case
	 * for a desktop surface, and a surface that cannot be closed by Escape must not
	 * pretend to be modal (§4.4). It is closed by the backdrop and by its own close
	 * button, both `Button` primitives.
	 *
	 * The folder is a GROUPING, not a container with its own lifecycle: deleting it
	 * returns its members to the desktop (`deleteFolder`), and removing a member
	 * here only unpins that shortcut. The panel therefore lists members as ordinary
	 * launch buttons — the same tiles the strip renders — so "open the thing in the
	 * folder" is one click, not a menu.
	 */
	let { open, folderId, items, canOpen, onlaunch, onclose }: {
		open: boolean;
		folderId: string | null;
		items: DockItem[];
		canOpen: (pageId: string) => boolean;
		onlaunch: (shortcut: DesktopShortcut) => void;
		onclose: () => void;
	} = $props();

	const folder = $derived(
		folderId ? desktopPreferences.folders.find((entry) => entry.id === folderId) ?? null : null
	);

	const members = $derived(
		folder
			? shortcutsInFolder(desktopPreferences.current, folder.id).filter((shortcut) =>
					shortcutIsAvailable(shortcut, items, canOpen)
				)
			: []
	);
</script>

{#if open && folder}
	<div class="absolute inset-0 {Z.overlay}">
		<Button
			variant="ghost"
			aria-label={i18n.t('desktop.folderOpen', { name: folder.name })}
			onclick={onclose}
			class="absolute inset-0 h-full w-full rounded-none bg-foreground/20 hover:bg-foreground/25"
		></Button>
		<div
			data-desktop-folder-panel={folder.id}
			role="region"
			aria-label={folder.name}
			class="desktop-surface-enter absolute inset-x-3 bottom-3 top-10 overflow-auto rounded-xl border border-border bg-popover p-3 shadow-2xl"
		>
			<div class="mb-2 flex items-center justify-between gap-2">
				<h2 class="flex min-w-0 items-center gap-2 text-sm font-semibold">
					<FolderIcon size={14} aria-hidden="true" />
					<span class="truncate">{folder.name}</span>
				</h2>
				<Button variant="ghost" size="sm" onclick={onclose}>
					{i18n.t('common.close')}
				</Button>
			</div>
			{#if members.length === 0}
				<p class="p-2 text-sm text-muted-foreground">{i18n.t('desktop.folderEmpty')}</p>
			{:else}
				<ul class="grid grid-cols-1 gap-1 sm:grid-cols-2">
					{#each members as shortcut (shortcut.id)}
						{@const Icon = shortcutIcon(shortcut, items)}
						<li class="flex min-w-0 items-center gap-1">
							<Button
								variant="ghost"
								data-desktop-folder-member={shortcut.id}
								onclick={() => onlaunch(shortcut)}
								class="h-auto min-w-0 flex-1 justify-start gap-2 py-2"
							>
								<Icon size={16} aria-hidden="true" />
								<span class="min-w-0 flex-1 truncate text-left text-xs font-medium">
									{shortcutLabel(shortcut)}
								</span>
							</Button>
							<Button
								variant="ghost"
								size="icon-sm"
								data-desktop-folder-member-remove={shortcut.id}
								aria-label={i18n.t('desktop.menu.unpin')}
								onclick={() => desktopPreferences.removeShortcut(shortcut.id)}
							>
								<X size={14} aria-hidden="true" />
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>
{/if}
